// Filing the checked receipts as costs, each with its files, and never twice.
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { switchTab } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { cloud } from '../data/cloud.js';
import { today } from '../lib/calendar-day.js';
import { attachLocalShippoFiles, isShippoInvoiceReceipt, matchShippoReceiptDraftToExpenses } from '../lib/carriers/shippo-invoices.js';
import { hasBackend } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { roundCents } from '../lib/money.js';
import { backfillableGmailExpenses, gmailMessageIdOf, isOurCloudReceipt, writeReceiptRefs } from '../lib/receipt-storage.js';
import { showToast } from '../lib/toast.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { _emailBodyToReceiptFile } from './email-parts.js';
import { _fetchEmailContent, _hydrateSelectedAttachmentBytes } from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import { _renderEmailPasteMeta, _renderEmailReceiptFiles, renderEmailReceiptDrafts } from './email-receipts-drafts.js';
import { localizeInboxReceiptFiles } from './email-receipts-inbox.js';
import { switchEmailImportTab } from './email-receipts-tabs.js';
import { _buildDuplicateExpenseIndex, _duplicateExpenseKey, _findDuplicateExpense } from './receipt-duplicates.js';
import { saveReceiptBestEffort, saveReceiptToLocalFile, uploadReceiptToCloud } from './receipt-files.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import { _expenseHasReceipt, _keepReceiptWithSubscription, _subscriptionAnswer, _subscriptionMatch } from './receipt-review.js';
import { _clearResolvedSweepPending, writePersistedEmailReceiptDrafts } from './receipt-waiting.js';
import { shippingScreen } from './shipping-door.js';
import { refreshRecurringCharges } from './tax-records.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';

export async function _attachShippoEmailToMatchedExpenses(matchedExpenses, receiptFiles, { invoiceId = '', msgId = '' } = {}) {
  const cleanFiles = (Array.isArray(receiptFiles) ? receiptFiles : []).filter(Boolean);
  const hasCloudReceipt = cleanFiles.some(isOurCloudReceipt);
  for (const exp of matchedExpenses || []) {
    let labelFile = '';
    try {
      labelFile = await shippingScreen.call('ensureShippoLabelSavedLocally', exp) || '';
    } catch (err) {
      console.warn('Could not save Shippo label locally while attaching receipt', err);
    }
    const hasCloud = hasCloudReceipt || (!!labelFile && isOurCloudReceipt(labelFile));
    attachLocalShippoFiles(exp, {
      receiptFiles: cleanFiles,
      labelFile,
      invoiceId,
      msgId,
      hasCloud,
    });
  }
}

// Save every receipt file for one draft into the local folder and return their
// local:// paths. For a Gmail Search receipt that's the email body AND each
// selected attachment, ordered PDF → email body → image (so the primary link
// is the most receipt-like file). Saved once per source email via the shared
// gmailSavedByMsg cache. Falls back to the add-on copy, a cloud URL, or a
// manually-attached file when there are no Gmail files.
// The slot in the attached-files list that a pasted/uploaded draft belongs to:
// its row number in the AI's answer. Gmail, sweep and add-on drafts have their
// own sources, so they have no slot.
function _pastedDraftFileIndex(item) {
  if (!item || item.msgId || item._inboxId || item._fromSweep) return null;
  return Number.isInteger(item.rowIndex) ? item.rowIndex : null;
}

export async function _saveDraftReceiptFiles(item, ctx) {
  // Filed once and taken back: its files are kept already.
  if (item.savedFiles?.length) return item.savedFiles.slice();
  const { gmailSavedByMsg, savedReceiptPaths, draftIdx, meta = null, pastedText = '' } = ctx;
  const canSaveLocal = typeof saveReceiptToLocalFile === 'function';
  const canSaveCloud = typeof window !== 'undefined' && typeof cloud.uploadReceipt === 'function' && typeof uploadReceiptToCloud === 'function';
  const metaFor = idx => (meta ? { ...meta, index: idx } : null);

  const saveFileWithFallback = async (localFile, cloudFile, idx) => {
    let savedRef = canSaveLocal ? await saveReceiptToLocalFile(localFile, 'email-imports', metaFor(idx)) : null;
    if (!savedRef && cloudFile && canSaveCloud) {
      try {
        savedRef = await uploadReceiptToCloud(cloudFile, 'email-imports');
      } catch (cloudErr) {
        console.warn('Cloud fallback for email receipt file failed', cloudErr);
      }
    }
    return savedRef || '';
  };

  const buildBodyFiles = (email) => {
    const localFile = _emailBodyToReceiptFile(email, item);
    if (!localFile) return null;
    // storage.rules permits text/plain|image/*|application/pdf under
    // receipts/email-imports/ (not text/html), so the cloud fallback
    // archives a plain-text copy.
    const plainName = localFile.name.replace(/\.html?$/i, '') + '.txt';
    const plainBody = [
      email.from ? `From: ${email.from}` : '',
      email.subject ? `Subject: ${email.subject}` : '',
      email.date ? `Date: ${email.date}` : '',
      item.reference ? `Reference: ${item.reference}` : '',
      '',
      email.body || '',
    ].filter((line, idx) => idx < 4 ? Boolean(line) : true).join('\n');
    return { localFile, cloudFile: new File([plainBody], plainName, { type: 'text/plain' }) };
  };

  let addonFiles = [];
  if (item._inboxId) addonFiles = await localizeInboxReceiptFiles(item, meta);
  // Every file the add-on staged stays on the expense, already localized when a
  // folder is connected; when an hourly-sweep draft has no staged URLs, fall
  // through to hydrate directly from Gmail via item.msgId.
  if (addonFiles.length) return addonFiles.slice();

  let emailFiles = [];
  if (item.msgId && (canSaveLocal || canSaveCloud)) {
    if (gmailSavedByMsg[item.msgId] !== undefined) {
      emailFiles = gmailSavedByMsg[item.msgId];
    } else {
      let email = mail.contents[item.msgId];
      if (!email && hasBackend('gmail', typeof sheetsUrl === 'string' ? sheetsUrl : '') && typeof _fetchEmailContent === 'function' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
          email = await _fetchEmailContent(item.msgId, signal);
        } catch (_) { /* best-effort hydration; fall back to draft metadata below */ }
      }
      if (!email && (item.emailSubject || item.emailFrom || item.emailDate || item.sourceSnippet || item.description || item.vendor)) {
        email = {
          subject: item.emailSubject || item.description || item.vendor || 'Email receipt',
          from: item.emailFrom || '',
          date: item.emailDate || item.date || '',
          body: item.sourceSnippet || '',
        };
      }
      let atts = Array.isArray(item.selectedAtts) && item.selectedAtts.length
        ? item.selectedAtts
        : ((email && Array.isArray(email.fileParts)) ? email.fileParts : []);
      if (atts.some(a => a && !a.base64 && a.attachmentId) && typeof _hydrateSelectedAttachmentBytes === 'function') {
        try { await _hydrateSelectedAttachmentBytes(item.msgId, atts); } catch (_) { /* keep whatever bytes exist */ }
      }
      const isPdf = a => /pdf/i.test(a.mime || '') || /\.pdf$/i.test(a.name || '');
      // PDF/image attachments first as primary proof, followed by the formatted email record.
      const ordered = [...atts.filter(isPdf), ...atts.filter(a => !isPdf(a)), '__BODY__'];
      const paths = [];
      for (const entry of ordered) {
        try {
          if (entry === '__BODY__') {
            if (email && (email.body || email.subject)) {
              const pair = buildBodyFiles(email);
              if (!pair) continue;
              const savedRef = await saveFileWithFallback(pair.localFile, pair.cloudFile, paths.length);
              if (savedRef) paths.push(savedRef);
            }
          } else if (entry?.base64) {
            const byteChars = atob(entry.base64.replace(/\s/g, ''));
            const byteArray = new Uint8Array(byteChars.length);
            for (let i = 0; i < byteChars.length; i++) byteArray[i] = byteChars.charCodeAt(i);
            const bareMime = String(entry.mime || '').split(';')[0].trim();
            const localFile = new File([byteArray], entry.name, { type: bareMime || entry.mime });
            const cloudFile = /^(text\/plain|image\/|application\/pdf)$/i.test(bareMime) ? localFile : null;
            const savedRef = await saveFileWithFallback(localFile, cloudFile, paths.length);
            if (savedRef) paths.push(savedRef);
          }
        } catch (err) {
          console.error('Failed to save receipt file', err);
        }
      }
      emailFiles = paths;
      gmailSavedByMsg[item.msgId] = paths;
    }
  }

  if (emailFiles.length) return emailFiles.slice();
  // A pasted/uploaded draft is paired with its own file by the row's stable
  // index (rowIndex), not by its position among the rows still ticked — so
  // unticking a row or a failed save can't hand a draft its neighbour's file.
  // A draft whose own file failed to save gets no receipt (it is flagged so the
  // owner can attach it) — never a neighbour's. Only a draft numbered past the
  // end of the list (one PDF holding several receipts) shares the first file.
  const own = _pastedDraftFileIndex(item);
  let paired;
  if (own == null) paired = savedReceiptPaths[draftIdx] || savedReceiptPaths.find(Boolean);
  else if (own < savedReceiptPaths.length) paired = savedReceiptPaths[own];
  else paired = savedReceiptPaths.find(Boolean);
  const fallback = item.receipt || paired || '';
  if (fallback) return [fallback];

  // Text-only Paste or upload receipt (or metadata-only inbox item without URLs/msgId):
  // save a formatted HTML record (or plain text in cloud) so the expense still owns a file,
  // while never masking a pasted row whose own attached file failed to save.
  const hasMetadataBody = Boolean(pastedText || item.emailSubject || item.emailFrom || item.sourceSnippet || item.description || item.vendor);
  const canSynthesizeBody = !item.msgId && (own != null ? (!savedReceiptPaths.length || !!pastedText) : (!!item._inboxId || !savedReceiptPaths.length));
  if (canSynthesizeBody && (canSaveLocal || canSaveCloud) && hasMetadataBody) {
    const pair = buildBodyFiles({
      subject: item.emailSubject || item.description || item.vendor || 'Receipt',
      from: item.emailFrom || '',
      date: item.emailDate || item.date || '',
      body: pastedText || item.sourceSnippet || item.description || '',
    });
    if (pair) {
      const savedRef = await saveFileWithFallback(pair.localFile, pair.cloudFile, 0);
      if (savedRef) return [savedRef];
    }
  }
  return [];
}

let _importingEmailDrafts = false;

export async function importEmailReceiptDrafts() {
  if (_importingEmailDrafts) return;
  const drafts = (mail.drafts || []).filter(r => r.include !== false);
  if (!drafts.length) { showToast('No drafts selected', 'warn'); return; }

  _importingEmailDrafts = true;
  const btn = document.querySelector('#email-receipt-results .btn.gold');
  if (btn) { btn.disabled = true; btn.textContent = 'Importing…'; }

  try {
    await ensureReceiptFolderPermission().catch(() => false);
    const filedBefore = new Set((TAX_CENTER.businessExpenses || []).map(e => String(e?.id)));
    const counts = await _fileReceiptDrafts(drafts, {
      fallbackCat: $('email-receipt-default-cat')?.value || 'Other',
      attachedFiles: Array.from($('email-receipt-files')?.files || []),
      pastedText: ($('email-receipt-source')?.value || '').trim(),
    });
    const { imported, importedNeedsAmount, relinked, skippedDup, attachedLost, saved, attached, shippoAttached = 0, countedEarly, held, attachFailed = 0 } = counts;
    const subAttached = Math.max(0, attached - shippoAttached);

    const msgParts = [];
    if (imported) msgParts.push(`✓ Imported ${imported} expense${imported > 1 ? 's' : ''}`);
    if (importedNeedsAmount) msgParts.push(`${importedNeedsAmount} need${importedNeedsAmount > 1 ? '' : 's'} an amount`);
    if (relinked) msgParts.push(`📎 ${relinked} receipt${relinked > 1 ? 's' : ''} linked to existing`);
    if (subAttached) msgParts.push(`🔁 ${subAttached} kept as proof for subscription charges already counted`);
    if (shippoAttached) msgParts.push(`📦 ${shippoAttached} kept as proof on Shippo shipping label${shippoAttached > 1 ? 's' : ''}`);
    if (countedEarly) msgParts.push(`🔁 ${countedEarly} subscription charge${countedEarly > 1 ? 's' : ''} counted now`);
    if (skippedDup) msgParts.push(`${skippedDup} duplicate${skippedDup > 1 ? 's' : ''} skipped`);
    if (attachFailed) msgParts.push(`⚠ ${attachFailed} held — receipt file could not be saved locally or to cloud`);
    else if (held) {
      const heldReason = held === 1 ? (mail.drafts || []).find(d => d && d._attachError)?._attachError : '';
      msgParts.push(heldReason || `${held} left waiting — choose what ${held > 1 ? 'each one is' : 'it is'} in the list`);
    }
    if (attachedLost) msgParts.push(`⚠ ${attachedLost} attached file${attachedLost > 1 ? 's' : ''} could not be saved — attach from the ledger row`);
    if (saved === false) msgParts.push('⚠ could not save — nothing was cleared, try again');
    const filedAny = imported || relinked || attached || countedEarly;
    showToast(msgParts.join(' · ') || 'Nothing imported', filedAny && !attachedLost && !held && !attachFailed && saved !== false ? 'ok' : 'warn');

    if (saved === false) {
      if (btn) { btn.disabled = false; btn.textContent = 'File selected receipts'; }
      return;
    }

    renderEmailReceiptDrafts(mail.drafts);
    if ((filedAny || skippedDup) && !held && mail.drafts.length === 0) {
      const fileInput = $('email-receipt-files');
      if (fileInput) { fileInput.value = ''; _renderEmailReceiptFiles(); }
      const sourceInput = $('email-receipt-source');
      if (sourceInput && sourceInput.value) { sourceInput.value = ''; _renderEmailPasteMeta(); }
      const wrap = $('email-receipt-results');
      if (wrap) {
        const summary = msgParts.join(' · ') || 'Receipts filed.';
        wrap.innerHTML = `<div class="empty-state" style="padding:18px 16px;">
          <div style="font-weight:700;font-size:14px;color:var(--os-ink);margin-bottom:4px;">${filedAny ? '✓ Filed to your expenses' : 'Already in your expenses'}</div>
          <div style="font-size:13px;color:var(--os-second);margin-bottom:12px;">${escapeHtml(summary)}</div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn gold sm" data-erd-done="ledger">${filedAny ? 'Open in your ledger' : 'View in Tax Centre Ledger'}</button>
            <button type="button" class="btn sm" data-erd-done="gmail">Check Gmail finder</button>
          </div>
        </div>`;
        // Lands on the receipt just filed (the newest, when several were),
        // not the top of the ledger.
        const filedNow = (TAX_CENTER.businessExpenses || []).filter(e => e && !filedBefore.has(String(e.id)));
        wrap.querySelector('[data-erd-done="ledger"]')?.addEventListener('click', async () => {
          if (filedNow.length && await window.openMoneyRecord?.({ to: 'ledger', src: 'businessExpense', id: String(filedNow[0].id) })) return;
          switchTab('taxcenter');
          taxCentre.call('switchTaxCenterSubTab', 'ledger');
        });
        wrap.querySelector('[data-erd-done="gmail"]')?.addEventListener('click', () => {
          switchEmailImportTab('gmail');
        });
      }
    }
  } catch (err) {
    console.error('[importEmailReceiptDrafts]', err);
    showToast('Could not import receipts — ' + (err?.message || 'please try again'), 'err');
    const currentBtn = document.querySelector('#email-receipt-results .btn.gold');
    if (currentBtn) { currentBtn.disabled = false; currentBtn.textContent = 'File selected receipts'; }
  } finally {
    _importingEmailDrafts = false;
  }
}

/**
 * File these drafted receipts as expenses, and report what happened.
 *
 * The whole of what Import used to do, minus the screen: shared by the Import
 * button (which passes whatever files are attached in the modal) and the
 * inbox alert's one-tap File button (which passes none, because nothing in the
 * modal belongs to those receipts).
 */
export async function _fileReceiptDrafts(drafts, { fallbackCat = 'Other', attachedFiles = [], pastedText = '' } = {}) {
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const baseCur = TAX_CENTER.settings?.baseCurrency || 'CAD';

  // Save attached files best-effort (folder, else cloud). One slot per attached
  // file, left blank when a save fails, so a slot number always means the same
  // file and a failure doesn't shift every later draft onto its neighbour's.
  const { savedReceiptPaths, attachedLost } = await saveAttachedFiles({ drafts, fallbackCat, attachedFiles, baseCur });

  // Look up each foreign draft's rate for ITS OWN date up front (in parallel,
  // once per distinct currency+date) — an emailed invoice is usually weeks old,
  // and the CAD value belongs to the day it was spent, as on the manual form.
  const { datedRates, rateKeyOf } = await ratesForDrafts(drafts);

  // Bring the books up to date first — another device may have posted (or
  // counted early) a subscription charge since this one last looked, and the
  // auto-poster run on a stale copy would post it again — then post anything
  // due, so a receipt for it is kept with that charge below.
  await refreshRecurringCharges();
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const expensesBefore = JSON.parse(JSON.stringify(TAX_CENTER.businessExpenses || []));
  const recurringBefore = Array.isArray(TAX_CENTER.recurring) ? JSON.parse(JSON.stringify(TAX_CENTER.recurring)) : undefined;

  const run = { imported: 0, skippedDup: 0, relinked: 0, importedNeedsAmount: 0, attached: 0, shippoAttached: 0, countedEarly: 0, attachFailed: 0, draftIdx: 0 };
  // Receipts that fit two subscriptions equally well wait for the owner to
  // say which — filing either way could count a cost twice or not at all.
  const held = [];
  const gmailSavedByMsg = {}; // msgId → [saved local:// paths] for that email
  // ⚡ Bolt Optimization: build the ledger index once instead of letting
  // _findDuplicateExpense fall back to an O(businessExpenses) linear scan on
  // every draft. Kept in sync as drafts are imported below (new expenses are
  // unshifted mid-loop) so a duplicate pair within the same import batch is
  // still caught, matching the old per-item full-rescan behavior exactly.
  const dupIndex = _buildDuplicateExpenseIndex();
  for (const item of drafts) {
    const currency = (item.currency || baseCur).toUpperCase();
    const amount = Number(item.amount || 0);
    // A checked row with no amount is a deliberate choice — the publisher
    // owns filing it and pricing it later, the same way a Canada Post label
    // filed with a blank amount gets flagged rather than skipped. Silently
    // no-op'ing here would be the exact "vanished with no trace" failure this
    // whole change exists to remove, just relocated from extraction to import.
    if (!amount && !item.amountUnknown) continue;

    const category = EXPENSE_CATEGORIES.includes(item.category) ? item.category : fallbackCat;
    const meta = {
      date: item.date || today(),
      vendor: item.vendor || '',
      desc: item.description || item.vendor || 'Email receipt',
      cat: category,
      amount,
      currency,
    };

    if (await fileShippoInvoice({ pastedText, baseCur, savedReceiptPaths, datedRates, rateKeyOf, run, held, gmailSavedByMsg, item, currency, meta })) continue;

    // A receipt for a charge a subscription already counts is that charge's
    // proof, not an expense of its own. A paused subscription's receipt is
    // filed as usual: nothing in the books counts it.
    if (await fileSubscriptionReceipt({ pastedText, savedReceiptPaths, run, held, gmailSavedByMsg, item, currency, amount, meta })) continue;

    // If this draft matches an existing expense that already has a receipt,
    // there's nothing to do. If it matches one that has NO receipt yet, fall
    // through and attach the files we're about to save instead of skipping —
    // this is how a previously-imported expense gets its "View Local" link.
    const dup = _findDuplicateExpense({ ...item, currency }, dupIndex);
    if (dup && _expenseHasReceipt(dup)) {
      run.skippedDup++;
      run.draftIdx++;
      continue;
    }

    const receiptFiles = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths, draftIdx: run.draftIdx, meta, pastedText });
    const receiptPath = receiptFiles[0] || '';
    run.draftIdx++;

    if (!receiptFiles.length) {
      item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
      held.push(item);
      run.attachFailed++;
      continue;
    }
    delete item._attachError;

    if (dup) {
      // Existing receiptless expense — attach what we just saved.
      dup.receipt = receiptPath;
      dup.receiptFiles = receiptFiles;
      if (receiptFiles.some(isOurCloudReceipt)) dup.receiptCloudAt = new Date().toISOString();
      if (item.msgId && !dup.emailMsgId) dup.emailMsgId = item.msgId;
      run.relinked++;
      continue;
    }

    // Rates were warmed for the whole import above. None at all leaves the
    // converted value empty and flagged for the Tax Centre to fill in once
    // online, rather than booking a foreign amount 1:1.
    addReceiptCost({ baseCur, datedRates, rateKeyOf, run, dupIndex, item, currency, amount, category, receiptFiles, receiptPath });
  }

  const saved = (await saveTaxCenter()) !== false;
  if (!saved) {
    TAX_CENTER.businessExpenses = expensesBefore;
    if (recurringBefore !== undefined) TAX_CENTER.recurring = recurringBefore;
  }
  // A held receipt is still waiting, so everything below leaves it alone.
  const done = drafts.filter(d => !held.includes(d));

  // Drafts that came from the Gmail add-on carry an _inboxId — remove those
  // Firestore docs now that they've been reviewed so the queue stays clean.
  // Only once the expenses are saved: until then the staged cloud files and the
  // inbox item are the only copy, and a failed save must leave them to retry.
  if (saved) {
    for (const d of done) {
      for (const url of (d._cloudToDelete || [])) {
        try { await cloud.deleteReceipt(url); } catch (_) { /* a stray staging file is harmless */ }
      }
      delete d._cloudToDelete;
    }
  }
  const inboxIds = saved ? done.map(d => d._inboxId).filter(Boolean) : [];
  if (inboxIds.length && typeof cloud.deleteInboxItem === 'function') {
    await Promise.all(inboxIds.map(id => cloud.deleteInboxItem(id)));
    // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
    const inboxIdsSet = new Set(inboxIds);
    mail.inboxItems = mail.inboxItems.filter(i => !inboxIdsSet.has(i._inboxId));
  }

  // Every processed row — imported, relinked, or skipped as a settled
  // duplicate — is done with, whichever source found it. Left in place, a
  // just-imported sweep-found row would sit in _emailReceiptDrafts as a stale
  // duplicate of the real ledger entry the next time the modal opens, since
  // reopening now preserves auto-sourced rows instead of clearing everything.
  // (After a failed save the rows stay, so nothing is lost and Import can be retried.)
  const processed = new Set(saved ? done : []);
  mail.drafts = mail.drafts.filter(d => !processed.has(d));
  if (saved) _clearResolvedSweepPending(done);
  writePersistedEmailReceiptDrafts(mail.drafts);
  screens.updateEmailInboxBadge();

  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return { imported: run.imported, importedNeedsAmount: run.importedNeedsAmount, relinked: run.relinked, skippedDup: run.skippedDup, attachedLost, saved, attached: run.attached, shippoAttached: run.shippoAttached, countedEarly: run.countedEarly, held: held.length, attachFailed: run.attachFailed };
}

/** Keeps each attached file, in the folder or else in the cloud. */
async function saveAttachedFiles({ drafts, fallbackCat, attachedFiles, baseCur }) {
  const savedReceiptPaths = attachedFiles.map(() => '');
  for (let i = 0; i < attachedFiles.length; i++) {
    try {
      const ownerDraft = drafts.find(d => _pastedDraftFileIndex(d) === i) || drafts[i] || drafts[0];
      const fileMeta = ownerDraft ? {
        date: ownerDraft.date || today(),
        vendor: ownerDraft.vendor || '',
        desc: ownerDraft.description || ownerDraft.vendor || 'Email receipt',
        cat: EXPENSE_CATEGORIES.includes(ownerDraft.category) ? ownerDraft.category : fallbackCat,
        amount: Number(ownerDraft.amount || 0),
        currency: (ownerDraft.currency || baseCur).toUpperCase(),
        index: i,
      } : null;
      const saved = await saveReceiptBestEffort(attachedFiles[i], 'email-imports', fileMeta);
      savedReceiptPaths[i] = saved.ref || '';
    } catch (_) { /* leave this slot blank */ }
  }
  const attachedLost = attachedFiles.length - savedReceiptPaths.filter(Boolean).length;
  return { savedReceiptPaths, attachedLost };
}

/** The exchange rate for each draft's own day. */
async function ratesForDrafts(drafts) {
  const baseCurUp = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const datedRates = new Map();
  const rateKeyOf = (cur, date) => `${cur}|${date}`;
  const ratePairs = new Map();
  drafts.forEach(d => {
    const cur = (d.currency || baseCurUp).toUpperCase();
    if (cur === baseCurUp) return;
    const date = d.date || today();
    ratePairs.set(rateKeyOf(cur, date), [cur, date]);
  });
  if (ratePairs.size) {
    await Promise.all([...ratePairs].map(async ([key, [cur, date]]) => {
      datedRates.set(key, await resolveExpenseRate(cur, date, baseCurUp).catch(() => 0));
    }));
  }
  return { datedRates, rateKeyOf };
}

/** A Shippo invoice goes onto the labels it paid for, not in as a new cost. True when it was one. */
async function fileShippoInvoice({ pastedText, baseCur, savedReceiptPaths, datedRates, rateKeyOf, run, held, gmailSavedByMsg, item, currency, meta }) {
  let cachedEmail = (item.msgId && typeof mail.contents !== 'undefined') ? mail.contents[item.msgId] : null;
  if (typeof isShippoInvoiceReceipt === 'function' && isShippoInvoiceReceipt(item, cachedEmail) && item.shippoMode !== 'separate') {
    if (!cachedEmail && item.msgId && hasBackend('gmail', typeof sheetsUrl === 'string' ? sheetsUrl : '') && typeof _fetchEmailContent === 'function' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      try {
        const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
        cachedEmail = await _fetchEmailContent(item.msgId, signal);
        if (cachedEmail?.date && !item.emailDate) item.emailDate = cachedEmail.date;
      } catch (_) { /* best-effort hydration for Shippo matching */ }
    }
    const fxForMatch = currency === baseCur
      ? 1
      : (datedRates.get(rateKeyOf(currency, item.date || today())) || 0);
    const match = matchShippoReceiptDraftToExpenses(TAX_CENTER.businessExpenses || [], item, cachedEmail, { fxRate: fxForMatch });
    if (match.kind === 'already-attached') {
      run.skippedDup++;
      run.draftIdx++;
      return true;
    }
    if (match.kind === 'hold') {
      item._attachError = match.reason === 'ambiguous'
        ? 'This Shippo receipt could match more than one shipping label from around that day. Pick the label(s) below or choose “A separate Shippo charge”.'
        : match.reason === 'amount-mismatch'
          ? 'This Shippo receipt amount does not match the shipping label(s) from around that day. Pick the label(s) below or choose “A separate Shippo charge”.'
          : 'No matching Shippo shipping label was found in your books yet. Sync Shippo labels, pick a label, or choose “A separate Shippo charge”.';
      held.push(item);
      return true;
    }
    const receiptFiles = await _saveDraftReceiptFiles(item, {
      gmailSavedByMsg,
      savedReceiptPaths,
      draftIdx: run.draftIdx,
      meta: { ...meta, vendor: 'Shippo', cat: 'Shipping & Postage' },
      pastedText,
    });
    run.draftIdx++;
    if (!receiptFiles.length) {
      item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
      held.push(item);
      run.attachFailed++;
      return true;
    }
    delete item._attachError;
    await _attachShippoEmailToMatchedExpenses(match.expenses, receiptFiles, match);
    run.attached++;
    run.shippoAttached++;
    return true;
  }
  return false;
}

/** A receipt for a charge a subscription already counts stays with that charge. True when it was one. */
async function fileSubscriptionReceipt({ pastedText, savedReceiptPaths, run, held, gmailSavedByMsg, item, currency, amount, meta }) {
  const subMatch = _subscriptionMatch({ ...item, currency });
  if (subMatch && !subMatch.match.paused) {
    if (subMatch.match.covered) { run.skippedDup++; run.draftIdx++; return true; }
    // Which subscription, and what the receipt is, are the owner's to say.
    const choice = subMatch.ambiguous ? '' : _subscriptionAnswer(item, subMatch.match, amount);
    if (!choice) { held.push(item); return true; }
    const receiptFiles = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths, draftIdx: run.draftIdx, meta, pastedText });
    run.draftIdx++;
    if (!receiptFiles.length) {
      item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
      held.push(item);
      run.attachFailed++;
      return true;
    }
    delete item._attachError;
    const kept = _keepReceiptWithSubscription(item, subMatch.match, { currency, amount, receiptFiles, choice });
    if (kept === 'attached') { run.attached++; return true; }
    if (kept === 'counted') { run.countedEarly++; return true; }
    // The charge changed while the files were saving (a sync landed). Leave
    // the receipt waiting rather than guess: the next look matches it afresh.
    held.push(item);
    return true;
  }
  return false;
}

/** A new cost, with its receipt. */
function addReceiptCost({ baseCur, datedRates, rateKeyOf, run, dupIndex, item, currency, amount, category, receiptFiles, receiptPath }) {
  const fxRate = currency === baseCur ? 1 : (datedRates.get(rateKeyOf(currency, item.date || today())) || 0);

  /** @type {import('../types/ledger').ExpenseRow} */
  const newExpense = {
    id: Date.now() + Math.floor(Math.random() * 100000),
    desc: item.description || item.vendor || 'Email receipt',
    vendor: item.vendor || '',
    cat: category,
    currency,
    amount,
    amountUnknown: !!item.amountUnknown,
    origCurrency: currency,
    origAmount: amount,
    fxRate: fxRate || null,
    baseAmount: fxRate ? roundCents(amount * fxRate) : null,
    ...(fxRate ? {} : { fxMissing: true }),
    date: item.date || today(),
    // The stable receipt-email:<id> ref computed at extraction time, not
    // Gemini's free-text reference guess — see receipt-drafts.js.
    ref: item.ref || item.reference || 'email-import',
    receipt: receiptPath,
    receiptFiles,
    emailMsgId: item.msgId || '',
    sourceSnippet: item.sourceSnippet || '',
    importedFromEmail: true,
    importedAt: new Date().toISOString(),
    // The owner said it is separate from the subscription it resembles, so
    // it is never raised as that charge counted twice.
    ...(item.notSubscription ? { notSubscriptionDouble: true } : {}),
    ...(item.shippoMode === 'separate' ? { notShippoLabelMatch: true } : {}),
  };
  // A receipt that could only be kept in the cloud is stamped so the Tax
  // Centre counts it as waiting to come down into the folder.
  if (receiptFiles.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();
  TAX_CENTER.businessExpenses.unshift(newExpense);
  // Keep the index in step so a later draft in this same batch that matches
  // this brand-new expense is still recognized as a duplicate.
  if (!newExpense.amountUnknown) {
    const key = _duplicateExpenseKey(newExpense.date, newExpense.amount, newExpense.currency);
    if (dupIndex.has(key)) dupIndex.get(key).push(newExpense); else dupIndex.set(key, [newExpense]);
  }
  run.imported++;
  if (item.amountUnknown) run.importedNeedsAmount++;
}

/**
 * Fetch and physically attach receipt files (PDF/image + formatted HTML email,
 * or cloud fallback) for Gmail-imported expenses already in the ledger that
 * have no receipt file yet.
 */
export async function backfillMissingGmailReceipts() {
  if (!window.IS_PUBLISHER || isAuthor()) { showToast('Publisher access required', 'warn'); return { attached: 0, failed: 0 }; }
  await ensureReceiptFolderPermission().catch(() => false);
  const missing = backfillableGmailExpenses(TAX_CENTER.businessExpenses || []);
  if (!missing.length) {
    showToast('✓ All Gmail expenses already have receipt files attached', 'ok');
    return { attached: 0, failed: 0 };
  }
  const gmailSavedByMsg = {};
  let attached = 0;
  let failed = 0;
  for (const exp of missing) {
    const msgId = gmailMessageIdOf(exp);
    const item = {
      msgId,
      vendor: exp.vendor || '',
      description: exp.desc || exp.vendor || 'Email receipt',
      date: exp.date || today(),
      reference: exp.ref || '',
      sourceSnippet: exp.sourceSnippet || '',
      emailSubject: exp.desc || '',
      selectedAtts: [],
    };
    const meta = {
      date: exp.date || today(),
      vendor: exp.vendor || '',
      desc: exp.desc || exp.vendor || 'Email receipt',
      cat: exp.cat || 'Other',
      amount: exp.origAmount ?? exp.amount ?? 0,
      currency: exp.origCurrency || exp.currency || (TAX_CENTER.settings?.baseCurrency || 'CAD'),
    };
    try {
      const files = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths: [], draftIdx: 0, meta });
      if (files.length) {
        writeReceiptRefs(exp, files);
        if (files.some(isOurCloudReceipt)) exp.receiptCloudAt = new Date().toISOString();
        else delete exp.receiptCloudAt;
        if (msgId && !exp.emailMsgId) exp.emailMsgId = msgId;
        attached++;
      } else {
        failed++;
      }
    } catch (_) {
      failed++;
    }
  }
  if (attached > 0) {
    const saved = (await saveTaxCenter()) !== false;
    if (!saved) {
      showToast('Attached files locally, but could not save Tax Centre — try again', 'err');
      return { attached: 0, failed: missing.length };
    }
    if (typeof renderTaxCenter === 'function') renderTaxCenter();
  }
  showToast(
    attached
      ? `✓ Attached receipt files to ${attached} Gmail expense${attached === 1 ? '' : 's'}${failed ? ` (${failed} could not be fetched)` : ''}`
      : 'Could not fetch receipt files for those Gmail expenses',
    attached ? 'ok' : 'warn'
  );
  return { attached, failed };
}
