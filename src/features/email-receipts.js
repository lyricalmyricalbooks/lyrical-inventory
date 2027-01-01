/** The Email receipts window: pasting or dropping an email, the receipts waiting for a look, and filing them as expenses. */
import { hasBackend } from '../lib/cloud-api.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { mergeReceiptDrafts, needsReceiptAmount } from '../lib/receipt-drafts.js';
import { filterDismissedReceipts } from '../lib/receipt-dismissals.js';
import { PICKER_CURRENCIES, roundCents } from '../lib/money.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';
import { refreshRecurringCharges } from './tax-records.js';
import { subscriptionMatchLine } from '../lib/subscription-receipts.js';
import { backfillableGmailExpenses, gmailMessageIdOf, isOurCloudReceipt, writeReceiptRefs } from '../lib/receipt-storage.js';
import { describeDestination } from '../lib/receipt-naming.js';
import { attachLocalShippoFiles, isShippoInvoiceReceipt, matchShippoReceiptDraftToExpenses } from '../lib/carriers/shippo-invoices.js';
import { shippingScreen } from './shipping-door.js';
import { mountReceiptFinder, startReceiptFinder, stopReceiptFinder } from './receipt-finder.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { on } from '../lib/actions.js';
import { _fetchEmailContent, _hydrateSelectedAttachmentBytes } from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import { inferReceiptCategory, normalizeReceiptDate } from './receipt-ai.js';
import { saveReceiptToLocalFile, uploadReceiptToCloud, saveReceiptBestEffort } from './receipt-files.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import {
  _shippoMatchForReview, _subscriptionMatch, _subscriptionAnswer, _keepReceiptWithSubscription, _expenseHasReceipt, _subscriptionPickHtml,
  _shippoPickHtml,
} from './receipt-review.js';
import { today } from '../lib/calendar-day.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import {
  _clearResolvedSweepPending, _filterAlreadyImportedDrafts, readPersistedEmailReceiptDrafts, readReceiptSweepPending,
  writePersistedEmailReceiptDrafts,
} from './receipt-waiting.js';
import { _emailBodyToReceiptFile } from './email-parts.js';
import {
  _buildDuplicateExpenseIndex, _duplicateExpenseKey, _findDuplicateExpense, _isLikelyDuplicateExpense,
} from './receipt-duplicates.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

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
let _emailInboxSeen = null; // Set of seen ids; null until the first snapshot.

let _inOpenEmailReceiptModal = false;

export function openEmailReceiptImportModal({ review = false } = {}) {
  if (!window.IS_PUBLISHER || isAuthor()) { showToast('Publisher access required', 'warn'); return; }
  if (_inOpenEmailReceiptModal) return;
  _inOpenEmailReceiptModal = true;
  try {
    closeM('notifications');
    const notifications = $('m-notifications');
    if (notifications) notifications.style.display = 'none';
    switchTab('receipts');
    taxCentre.call('switchReceiptsSubTab', 'email-import');

    openM('email-receipt-import-modal');
    if ($('email-receipt-results')) $('email-receipt-results').innerHTML = '';

    if (!mail.drafts.length) {
      mail.drafts = readPersistedEmailReceiptDrafts();
    }
    mail.drafts = filterDismissedReceipts(_filterAlreadyImportedDrafts(mail.drafts));
    mail.drafts = mail.drafts.filter(d => d._inboxId || d._fromSweep);

    renderEmailReceiptDrafts(mail.drafts);
    writePersistedEmailReceiptDrafts(mail.drafts);
  mail.activeTab = 'gmail';
  mail.selectedIds = new Set();
  mail.archiveSelectedIds = new Set();
  mail.archiveFound = [];
  mail.archiveSearchMeta = null;
  mail.presetIdx = -1;
  mail.archivePresetIdx = -1;
  mail.excludedAttachments = {};
  mail.readCache = {};

  // Connection pill status. A saved Google Sheet address says nothing about
  // whether Gmail itself is connected, so claiming "Gmail Connected" off the
  // back of it was simply wrong. Start neutral; the finder sets the real state
  // from the live Gmail token as soon as it mounts, a few lines below.
  const pill = $('email-account-pill');
  if (pill) {
    pill.textContent = '○ Checking Gmail…';
    pill.className = 'pill gray email-connected-pill';
  }

  // Progressive category strip begins hidden until drafts exist
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = mail.drafts.length ? 'flex' : 'none';

  // A notification opens the actual review rows; ordinary entry opens them
  // whenever saved drafts are waiting, so they do not hide behind Gmail Finder.
  switchEmailImportTab(review || mail.drafts.length ? 'review' : 'gmail');

  // The preset chips, the default query and the results list all render into
  // #email-panel-gmail, which mountReceiptFinder() replaces wholesale a few
  // lines below — so building them here was work done and thrown away on every
  // single open, including a re-render of every previously fetched email. The
  // finder owns that panel now; these render paths stay for the tab's other
  // callers but are no longer run on open.

  _setupEmailPastePanel();
  screens._updateEmailExtractButtonLabel();

  // Surface anything the Gmail add-on has pushed in as ready-to-edit drafts.
    loadGmailInboxDrafts();
    mountReceiptFinder($('email-panel-gmail'), screens.receiptFinderDependencies()).catch(error => {
      console.error('[receipt-finder] Could not open', error);
      showToast('Could not open saved receipts: ' + error.message, 'err');
    });
  } finally {
    _inOpenEmailReceiptModal = false;
  }
}

// ── Paste & Upload panel ─────────────────────────────────────────────
// Files live on the hidden file input so the extraction path keeps reading
// them from one place. Dropping or pasting ADDS to what is already there —
// replacing it silently lost the first batch when a second file was dropped —
// and each file can be taken back out again from its chip.
function _setEmailReceiptFiles(files) {
  const input = $('email-receipt-files');
  if (!input || typeof DataTransfer === 'undefined') return;
  const seen = new Set();
  const transfer = new DataTransfer();
  for (const file of files) {
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transfer.items.add(file);
  }
  input.files = transfer.files;
  _renderEmailReceiptFiles();
}

function _renderEmailReceiptFiles() {
  const input = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  if (!input || !list) return;
  const files = Array.from(input.files || []);
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const icon = file => /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? '📄' : /^image\//.test(file.type) ? '🖼️' : '✉️';
  draw(list, files.map((file, index) => `<li class="email-file-chip">
      <span class="email-file-chip-icon" aria-hidden="true">${icon(file)}</span>
      <span class="email-file-chip-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
      <span class="email-file-chip-size">${size(file.size)}</span>
      <button type="button" class="email-file-chip-x" data-remove-file="${index}" aria-label="Remove ${escapeHtml(file.name)}">✕</button>
    </li>`).join(''));
  screens._updateEmailExtractButtonLabel();
}

function _renderEmailPasteMeta() {
  const source = $('email-receipt-source');
  const count = $('email-receipt-source-count');
  const clear = $('email-receipt-source-clear');
  const text = source?.value || '';
  if (clear) clear.hidden = !text;
  if (count) count.textContent = text.trim() ? `${text.trim().length.toLocaleString()} characters pasted` : '';
}

function _setupEmailPastePanel() {
  const fileInput = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  const dropzone = $('email-receipt-dropzone');
  const sourceInput = $('email-receipt-source');
  if (fileInput) {
    fileInput.value = '';
    // The picker replaces its own selection; fold what was already chosen back in.
    let before = [];
    fileInput.onclick = () => { before = Array.from(fileInput.files || []); };
    fileInput.onchange = () => {
      const picked = Array.from(fileInput.files || []);
      _setEmailReceiptFiles([...before, ...picked]);
      before = [];
    };
    // Some browsers empty the input when the picker is cancelled.
    fileInput.oncancel = () => {
      if (before.length && !(fileInput.files || []).length) _setEmailReceiptFiles(before);
      before = [];
    };
    _renderEmailReceiptFiles();
  }
  if (list) {
    list.onclick = event => {
      const button = event.target.closest('[data-remove-file]');
      if (!button || !fileInput) return;
      const files = Array.from(fileInput.files || []);
      files.splice(Number(button.dataset.removeFile), 1);
      _setEmailReceiptFiles(files);
      (list.querySelector('[data-remove-file]') || dropzone)?.focus();
    };
  }
  if (dropzone && fileInput) {
    dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('is-dragover'); };
    dropzone.ondragleave = () => dropzone.classList.remove('is-dragover');
    dropzone.ondrop = e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (dropped.length) _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...dropped]);
    };
  }
  if (sourceInput) {
    sourceInput.oninput = () => { _renderEmailPasteMeta(); screens._updateEmailExtractButtonLabel(); };
    // A screenshot pasted into the text box becomes a receipt file rather than
    // being dropped on the floor.
    sourceInput.onpaste = e => {
      const images = Array.from(e.clipboardData?.files || []).filter(file => /^image\//.test(file.type));
      if (!images.length || !fileInput) return;
      e.preventDefault();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
      const named = images.map((file, i) => new File([file], `pasted-receipt-${stamp}${images.length > 1 ? `-${i + 1}` : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: file.type }));
      _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...named]);
      showToast(images.length === 1 ? 'Screenshot added as a receipt file' : `${images.length} screenshots added as receipt files`, 'ok');
    };
  }
  const clear = $('email-receipt-source-clear');
  if (clear && sourceInput) {
    clear.onclick = () => {
      sourceInput.value = '';
      _renderEmailPasteMeta();
      screens._updateEmailExtractButtonLabel();
      sourceInput.focus();
    };
  }
  _renderEmailPasteMeta();
}

export function closeEmailReceiptImportModal() {
  // Closing the modal must actually stop an in-flight extraction — otherwise
  // it keeps hitting Apps Script and Gemini against a hidden, orphaned UI.
  if (mail.readAbort) mail.readAbort.abort();
  stopReceiptFinder();
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = 'none';
  closeM('email-receipt-import-modal');
}

// ── Gmail add-on inbox ───────────────────────────────────────────────
// The add-on writes draft expenses to Firestore `emailReceiptInbox`; we watch
// that collection live and feed items into the existing review/import flow.
export function startEmailInboxWatcher() {
  if (window.IS_PUBLISHER && !isAuthor()) {
    startReceiptFinder(screens.receiptFinderDependencies()).catch(error => console.error('[receipt-finder] Could not restore outbox', error));
  }
  if (isAuthor() || typeof cloud.watchEmailInbox !== 'function') return;
  cloud.watchEmailInbox(items => {
    mail.inboxItems = filterDismissedReceipts(Array.isArray(items) ? items : []);
    const ids = new Set(mail.inboxItems.map(i => i._inboxId));
    // Only toast for items that landed after the first snapshot, so we don't
    // shout on every page load about a backlog the user already knows about.
    if (_emailInboxSeen) {
      const fresh = mail.inboxItems.filter(i => !_emailInboxSeen.has(i._inboxId));
      if (fresh.length) {
        showToast(`📥 ${fresh.length} receipt${fresh.length > 1 ? 's' : ''} sent from Gmail — open Import from Email to review`, 'ok', 6000);
      }
    }
    _emailInboxSeen = ids;
    screens.updateEmailInboxBadge();
    // If the owner is already looking at the Email Receipt Import tab, refresh
    // the loaded drafts live.
    if (_emailImportTabVisible()) loadGmailInboxDrafts();
  });
}

// The Email Receipt Import page no longer hides itself when the owner
// switches to a different Tax Centre sub-tab (it's an inline page now, not a
// dialog that gets dismissed) — so the section's own display, not the
// workspace div inside it, is what says whether the owner is looking at it.
export function _emailImportTabVisible() {
  const sec = $('recp-sec-email-import');
  return !!sec && sec.style.display !== 'none';
}

// One count on the "Import from Email" button covers both auto sources — the
// Gmail add-on's staged queue and the background sweep's own finds — rather
// than two competing numbers on the same button.
/** How many receipts are waiting to be filed, and how many of those are complete. For the To-do list. */
export function receiptInboxCounts() {
  const sweepDrafts = (mail.drafts || []).filter(d => d._fromSweep).length;
  const persistedPending = sweepDrafts ? 0 : readReceiptSweepPending().length;
  return {
    waiting: mail.inboxItems.length + sweepDrafts + persistedPending,
    ready: (mail.sweepReadyRefs || []).length,
  };
}

// Map an inbox doc to the editable-draft shape the import table expects.
export function _inboxItemToDraft(item) {
  return {
    vendor: item.vendor || '',
    description: item.description || item.vendor || 'Email receipt',
    date: normalizeReceiptDate(item.date) || today(),
    amount: Number(item.amount || 0),
    currency: String(item.currency || 'CAD').toUpperCase().slice(0, 3),
    reference: item.reference || '',
    category: EXPENSE_CATEGORIES.includes(item.category)
      ? item.category
      : inferReceiptCategory(item.vendor, item.description),
    sourceSnippet: item.sourceSnippet || '',
    // The hourly check leaves an unread currency blank rather than guessing.
    // The table still needs one, so CAD is shown — but as a low-confidence
    // row, so it is checked before filing.
    confidence: !item.currency && item.source === 'hourly-sweep'
      ? Math.min(0.5, typeof item.confidence === 'number' ? item.confidence : 0.5)
      : (typeof item.confidence === 'number' ? item.confidence : 1),
    include: true,
    // Receipt file(s) the add-on uploaded to Firebase Storage.
    receipt: item.receipt || '',
    receiptUrls: Array.isArray(item.receiptUrls) ? item.receiptUrls : (item.receipt ? [item.receipt] : []),
    msgId: item.msgId || String(item.gmailMessageId || '').replace(/-\d+$/, ''),
    emailSubject: item.emailSubject || '',
    emailFrom: item.emailFrom || '',
    emailDate: item.emailDate || '',
    _inboxId: item._inboxId
  };
}

export function _emailDraftsHaveManualReview() {
  return mail.drafts.some(d => !d._inboxId && !d._fromSweep);
}

// Fold add-on receipts into the import modal's draft table. A live Firestore
// snapshot calls this on every change to the inbox queue — including while
// the owner is mid-review of a Gemini extraction. This used to unconditionally
// overwrite _emailReceiptDrafts, silently discarding any edits to a batch that
// didn't come from the inbox queue; merging instead of replacing makes that
// destructive case impossible, so the banner that used to defer to it is gone.
export function loadGmailInboxDrafts() {
  if (!mail.inboxItems.length) return;
  mail.drafts = mergeReceiptDrafts(mail.drafts, filterDismissedReceipts(mail.inboxItems.map(_inboxItemToDraft)));
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
    renderEmailReceiptDrafts(mail.drafts);
  }
  screens.updateEmailInboxBadge();
}

// Pull the receipt file(s) the Gmail add-on staged in Firebase Storage into the
// local receipts folder — the same place manually-attached email receipts go —
// and return EVERY file's reference, in order: the local:// path for each one
// that landed in the folder, and the cloud URL for any that couldn't (no folder
// connected, a failed download), so no staged file is ever dropped from the
// expense.
//
// The cloud staging copies of the files that did land locally are NOT deleted
// here: they are listed on item._cloudToDelete for the caller to remove once
// the expense that points at the local copies has been saved. Deleting first
// would leave nothing to retry from if that save failed.
export async function localizeInboxReceiptFiles(item, meta = null) {
  const urls = (Array.isArray(item.receiptUrls) && item.receiptUrls.length)
    ? item.receiptUrls
    : (item.receipt && /^https?:/i.test(item.receipt) ? [item.receipt] : []);
  if (!urls.length) return [];
  item._cloudToDelete = [];
  if (typeof saveReceiptToLocalFile !== 'function') return urls.slice();

  const downloadedFiles = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return { url, blob: null };
      const blob = await res.blob();
      // Filename from the Storage object path: …/o/receipts%2Femail-imports%2F<id>%2F<name>?…
      let name = decodeURIComponent((url.split('/o/')[1] || '').split('?')[0] || '').split('/').pop();
      name = (name || 'receipt').replace(/[^a-zA-Z0-9.\-_]/g, '') || 'receipt';
      return { url, blob, name };
    } catch (_) {
      return { url, blob: null };
    }
  }));

  const refs = [];
  for (const dl of downloadedFiles) {
    const { url, blob, name } = dl;
    if (!blob) { refs.push(url); continue; }
    try {
      const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
      const fileMeta = meta ? { ...meta, index: refs.length } : null;
      const local = await saveReceiptToLocalFile(file, 'email-imports', fileMeta);
      if (local) {
        refs.push(local);
        item._cloudToDelete.push(url);
        continue;
      }
    } catch (_) { /* keep the cloud link below */ }
    refs.push(url);
  }
  return refs;
}

export function switchEmailImportTab(tab) {
  mail.activeTab = tab;
  const tabReview = $('email-tab-review');
  const tabGmail = $('email-tab-gmail');
  const tabManual = $('email-tab-manual');
  const tabDirect = $('email-tab-direct');
  const panelGmail = $('email-panel-gmail');
  const panelReview = $('email-panel-review');
  const panelManual = $('email-panel-manual');
  const panelDirect = $('email-panel-direct');
  tabReview?.setAttribute('aria-selected', String(tab === 'review'));
  tabGmail?.setAttribute('aria-selected', String(tab === 'gmail'));
  tabManual?.setAttribute('aria-selected', String(tab === 'manual'));
  tabDirect?.setAttribute('aria-selected', String(tab === 'direct'));
  if ($('email-receipt-results')) $('email-receipt-results').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-bulk-category-bar')) $('email-bulk-category-bar').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-receipt-scan-btn')) $('email-receipt-scan-btn').hidden = tab !== 'manual' && tab !== 'direct';
  tabReview?.classList.toggle('active', tab === 'review');
  tabGmail?.classList.toggle('active', tab === 'gmail');
  tabManual?.classList.toggle('active', tab === 'manual');
  tabDirect?.classList.toggle('active', tab === 'direct');
  if (panelReview) panelReview.style.display = tab === 'review' ? 'block' : 'none';
  if (panelGmail) panelGmail.style.display = tab === 'gmail' ? 'block' : 'none';
  if (panelManual) panelManual.style.display = tab === 'manual' ? 'block' : 'none';
  if (panelDirect) panelDirect.style.display = tab === 'direct' ? 'block' : 'none';
  if (tab === 'direct' && !$('email-direct-chips')?.childElementCount) screens.renderDirectGmailChips();
  screens._updateEmailExtractButtonLabel();
}

/** Receipts › Bank check. Loaded on first use: most visits never open it. */
// A charge another page asked to open (a trail link). Picked out once the
// bank screen has loaded, then forgotten.
let _bankFocus = '';
export function openBankCheck() {
  const host = $('bank-check-host');
  if (!host) return;
  import('./bank-check.js').then(({ mountBankCheck, focusBankLine, focusBankMonth }) => mountBankCheck(host, {
    ...screens.receiptFinderDependencies(), confirm: confirmDialog,
  }).then(() => {
    if (!_bankFocus) return;
    const id = _bankFocus;
    _bankFocus = '';
    if (/^\d{4}-\d{2}$/.test(id)) { focusBankMonth(id); return; }
    const done = focusBankLine(id);
    if (!done) showToast('That bank charge is no longer on the Bank check.', 'warn');
  })).catch(error => {
    console.error('[bank-check] Could not open', error);
    showToast('Could not open the bank check: ' + error.message, 'err');
  });
}

/** New bank lines came in while another page is open: does what the owner lets the app do. */
export function doBankForYou() {
  import('./bank-check.js').then(m => m.doForYouQuietly({ ...screens.receiptFinderDependencies(), confirm: confirmDialog }))
    .catch(error => console.warn('[bank-check] by itself', error));
}

/** Receipts › Bank check on one charge, from a link on another page. */
export function openBankCheckAt(id, month = '') {
  _bankFocus = String(id || month || '');
  switchTab('receipts');
  taxCentre.call('switchReceiptsSubTab', 'bank');
  return true;
}

export function renderEmailReceiptDrafts(receipts) {
  const wrap = $('email-receipt-results');
  const bulkCatBar = $('email-bulk-category-bar');
  if (typeof screens._updateReviewTabBadge === 'function') screens._updateReviewTabBadge(Array.isArray(receipts) ? receipts.length : 0);
  if (!wrap) return;
  if (!Array.isArray(receipts) || !receipts.length) {
    wrap.innerHTML = '<div class="empty-state" style="padding:14px;font-size:13px;color:var(--os-muted);">No receipts waiting for review.</div>';
    if (bulkCatBar) bulkCatBar.style.display = 'none';
    return;
  }
  if (bulkCatBar) bulkCatBar.style.display = 'flex';
  const esc = escapeHtml;
  // The two option lists are identical on every row — build each once and set
  // the chosen value on the element afterwards, instead of re-serialising 28
  // <option>s per draft. Twelve drafts used to mean 336 option strings.
  const catOptionsHtml = EXPENSE_CATEGORIES.map(c => `<option>${esc(c)}</option>`).join('');
  const curOptionsHtml = PICKER_CURRENCIES.map(c => `<option>${esc(c)}</option>`).join('');

  // One index over the ledger for the whole render. Duplicate state used to be
  // recomputed by a full scan of every expense, twice per draft — once for the
  // header count and once for the row.
  const dupIndex = _buildDuplicateExpenseIndex();
  const subByRow = receipts.map(r => subscriptionMatchLine(_subscriptionMatch(r)));
  const shippoByRow = receipts.map((r, i) => {
    if (subByRow[i]) return null;
    if (r?.shippoMode === 'separate' && isShippoInvoiceReceipt(r, mail.contents[r.msgId || r.messageId])) {
      return { status: 'separate', expenses: [] };
    }
    return _shippoMatchForReview(r);
  });
  // A receipt kept with its subscription charge or Shippo label is not a duplicate to untick:
  // filing it adds nothing, so it isn't counted or flagged as one.
  const dupByRow = receipts.map((r, i) => !subByRow[i] && (!shippoByRow[i] || shippoByRow[i].status === 'separate') && _isLikelyDuplicateExpense(r, dupIndex));
  const dupCount = dupByRow.filter(Boolean).length;

  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
      <div style="font-size:13px;color:var(--os-second);">${receipts.length} draft${receipts.length > 1 ? 's' : ''} extracted${dupCount ? ` · <span style="color:var(--os-text-warn);font-weight:600;">${dupCount} possible duplicate${dupCount > 1 ? 's' : ''}</span>` : ''}. Edit any field, deselect rows you don't want.</div>
      <div style="display:flex;gap:6px;">
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', true)}>Select all</button>
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', false)}>Select none</button>
        ${dupCount ? `<button class="btn sm" type="button" ${on.click('deselectDuplicateEmailDrafts')}>Deselect duplicates</button>` : ''}
      </div>
    </div>
    <div class="tbl-wrap erd-table-wrap">
      <table class="tbl erd-table">
        <thead><tr>
          <th></th><th>Date</th><th>Vendor / Description</th><th>Category</th><th>Ref</th>
          <th class="r" style="min-width:130px;">Amount</th><th></th>
        </tr></thead>
        <tbody>
        ${receipts.map((r, i) => {
    const dup = dupByRow[i];
    const shippo = shippoByRow[i];
    const lowConf = (r.confidence ?? 1) < 0.5;
    return `<tr data-erd-row="${i}" style="${dup ? 'background:rgba(220,170,40,.06);' : ''}">
            <td><input type="checkbox" data-erd-include="${i}" ${r.include !== false ? 'checked' : ''}></td>
            <td><input type="date" data-erd-field="date" data-erd-i="${i}" value="${esc(r.date)}" style="font-size:13px;font-family:var(--os-font);font-feature-settings:'tnum' 1;"></td>
            <td>
              <input type="text" data-erd-field="vendor" data-erd-i="${i}" value="${esc(r.vendor)}" placeholder="Vendor" style="font-size:13px;width:100%;margin-bottom:2px;">
              <input type="text" data-erd-field="description" data-erd-i="${i}" value="${esc(r.description)}" placeholder="Description" style="font-size:12.5px;width:100%;color:var(--os-second);">
              ${dup ? `<div style="font-size:12.5px;color:var(--os-text-warn);margin-top:2px;font-weight:600;">⚠ matches an existing expense</div>` : ''}
              ${subByRow[i] ? `<div style="font-size:12.5px;color:var(${subByRow[i].tone === 'warn' ? '--amber' : '--blue'});margin-top:2px;font-weight:600;">🔁 ${esc(subByRow[i].text)}</div>` : ''}
              ${_subscriptionPickHtml(r, i)}
              ${!subByRow[i] && shippo ? `<div style="font-size:12.5px;color:var(${shippo.status === 'matched' || shippo.status === 'already-attached' || shippo.status === 'separate' ? '--blue' : '--amber'});margin-top:2px;font-weight:600;">${shippo.status === 'matched' ? `📦 Matches Shippo label (${esc(shippo.expenses.map(e => e.label).join(', '))})` : shippo.status === 'already-attached' ? '📦 Already kept on Shippo label' : shippo.status === 'separate' ? '📦 Marked as a separate Shippo charge — will file on its own' : '⚠ Shippo label not matched — pick a label or mark separate'}</div>` : ''}
              ${!subByRow[i] ? _shippoPickHtml(r, i) : ''}
              ${r._attachError ? `<div style="font-size:12.5px;color:var(--os-text-bad);margin-top:2px;font-weight:600;">⚠ ${esc(r._attachError)}</div>` : ''}
              ${r.amountUnknown ? `<div style="font-size:12.5px;color:var(--os-text-warn);margin-top:2px;font-weight:600;">⚠ no confident amount — check before importing</div>` : ''}
              ${lowConf ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">low confidence (${(r.confidence * 100 | 0)}%)</div>` : ''}
              ${r.msgId
        ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">${(r.selectedAtts && r.selectedAtts.length) ? `📎 ${r.selectedAtts.length} file${r.selectedAtts.length > 1 ? 's' : ''} + email` : `📄 email`} → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>`
        : (!r._inboxId ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">📄 receipt copy → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>` : '')}
              ${(r.sourceSnippet || r.emailSubject || r.emailFrom || r.emailDate || r.selectedAtts?.length || r.receiptUrls?.length || r.receipt)
        ? `<details class="email-receipt-source"><summary>View source details</summary>
                    ${r.emailSubject ? `<div><strong>Subject:</strong> ${esc(r.emailSubject)}</div>` : ''}
                    ${r.emailFrom ? `<div><strong>From:</strong> ${esc(r.emailFrom)}</div>` : ''}
                    ${r.emailDate ? `<div><strong>Email date:</strong> ${esc(r.emailDate)}</div>` : ''}
                    ${r.sourceSnippet ? `<div><strong>Receipt text:</strong> ${esc(r.sourceSnippet)}</div>` : ''}
                    ${(r.selectedAtts || []).map(att => `<div><strong>Attachment:</strong> ${esc(att.name || 'Receipt file')}</div>`).join('')}
                    ${(Array.isArray(r.receiptUrls) && r.receiptUrls.length ? r.receiptUrls : [r.receipt]).filter(url => /^https?:/i.test(String(url || ''))).map((url, fileIndex) => `<div><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open original receipt${fileIndex ? ` ${fileIndex + 1}` : ''}</a></div>`).join('')}
                  </details>` : ''}
            </td>
            <td><select data-erd-field="category" data-erd-i="${i}" style="font-size:13px;">${catOptionsHtml}</select></td>
            <td><input type="text" data-erd-field="reference" data-erd-i="${i}" value="${esc(r.reference)}" placeholder="—" style="font-size:13px;"></td>
            <td class="r">
              <div style="display:flex;gap:4px;align-items:center;justify-content:flex-end;">
                <select data-erd-field="currency" data-erd-i="${i}" style="font-size:13px;font-family:var(--os-font);">${curOptionsHtml}</select>
                <input type="number" step="0.01" data-erd-field="amount" data-erd-i="${i}" value="${r.amountUnknown ? '' : Number(r.amount).toFixed(2)}" placeholder="${r.amountUnknown ? 'amount?' : ''}" style="font-size:13px;text-align:right;font-family:var(--os-font);font-feature-settings:'tnum' 1;${r.amountUnknown ? 'border-color:var(--os-text-warn);' : ''}">
              </div>
            </td>
            <td>
              ${(r._fromSweep || r._inboxId) ? `<button class="btn sm" type="button" title="Discard this receipt" aria-label="Discard this receipt" ${on.click('dismissEmailReceiptDraft', i)}>Discard</button>` : ''}
            </td>
          </tr>`;
  }).join('')}
        </tbody>
      </table>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center;justify-content:flex-end;">
      <span style="font-size:12.5px;color:var(--os-muted);font-family:var(--os-font);">FX rates auto-fetched at import</span>
      <button class="btn gold" type="button" ${on.click('importEmailReceiptDrafts')}>File selected receipts</button>
    </div>
  `;

  // Selects carry the shared option markup, so their current value is applied
  // here rather than baked into the string.
  wrap.querySelectorAll('select[data-erd-field="category"], select[data-erd-field="currency"]').forEach(sel => {
    const i = Number(sel.getAttribute('data-erd-i'));
    const r = receipts[i];
    if (!r) return;
    sel.value = sel.getAttribute('data-erd-field') === 'category' ? r.category : r.currency;
    // An unrecognised value leaves selectedIndex at -1, which paints an empty
    // control; fall back to the first option, as the old markup did.
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  });

  // One delegated listener for the whole table instead of two per field. A
  // twelve-draft table was wiring up ~84 listeners on every re-render. Guarded
  // because `wrap` itself survives the innerHTML replacement — an unguarded
  // addEventListener here would stack a fresh copy on every render.
  if (wrap.dataset.erdWired === '1') return;
  wrap.dataset.erdWired = '1';
  watchDraftFields(wrap);
}

/** Keeps each draft in step with what is typed. */
function watchDraftFields(wrap) {
  wrap.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el || !el.getAttribute) return;
    const includeAttr = el.getAttribute('data-erd-include');
    if (includeAttr !== null) {
      const i = Number(includeAttr);
      if (mail.drafts[i]) mail.drafts[i].include = !!el.checked;
      writePersistedEmailReceiptDrafts(mail.drafts);
      return;
    }
    const f = el.getAttribute('data-erd-field');
    if (!f) return;
    const i = Number(el.getAttribute('data-erd-i'));
    if (!mail.drafts[i]) return;
    let v = el.value;
    if (f === 'subscriptionPick') {
      // Stored as the same answers the Review inbox stores, then redrawn: the
      // row's note and choices depend on them.
      const d = mail.drafts[i];
      delete d._attachError;
      d.notSubscription = v === 'separate';
      const [, subId, answer] = /^sub:(.+):(keep|receipt)$/.exec(v) || [];
      if (subId) { d.subscriptionId = subId; d.subscriptionAmount = answer; }
      else delete d.subscriptionAmount;
      writePersistedEmailReceiptDrafts(mail.drafts);
      renderEmailReceiptDrafts(mail.drafts);
      return;
    }
    if (f === 'shippoPick') {
      const d = mail.drafts[i];
      delete d._attachError;
      if (v === 'separate') {
        d.shippoMode = 'separate';
        delete d.shippoTargetRefs;
      } else if (v && v.startsWith('ref:')) {
        d.shippoMode = 'attach';
        d.shippoTargetRefs = [v.slice(4)];
      } else if (v !== 'manual-multi') {
        delete d.shippoMode;
        delete d.shippoTargetRefs;
      }
      writePersistedEmailReceiptDrafts(mail.drafts);
      renderEmailReceiptDrafts(mail.drafts);
      return;
    }
    delete mail.drafts[i]._attachError;
    if (f === 'amount') v = Number(v) || 0;
    if (f === 'currency') v = String(v).toUpperCase();
    if (f === 'date') v = normalizeReceiptDate(v) || v;
    mail.drafts[i][f] = v;
    if (f === 'amount') {
      // A hand-typed figure resolves the flag the same way a confident Gemini
      // read would have — re-derived from the live value rather than just
      // cleared, so blanking the field back out puts the warning back too.
      mail.drafts[i].amountUnknown = needsReceiptAmount(mail.drafts[i]);
    }
    writePersistedEmailReceiptDrafts(mail.drafts);
  });
}

export function toggleAllEmailDrafts(on) {
  mail.drafts.forEach(d => { d.include = !!on; });
  writePersistedEmailReceiptDrafts(mail.drafts);
  document.querySelectorAll('[data-erd-include]').forEach(cb => { cb.checked = !!on; });
}

// The one bulk action a re-import overlap actually calls for: untick every
// row that already matches an existing expense, in one click instead of
// hunting each ⚠ row individually.
export function deselectDuplicateEmailDrafts() {
  let n = 0;
  const dupIndex = _buildDuplicateExpenseIndex();
  mail.drafts.forEach((d, i) => {
    if (!_subscriptionMatch(d) && !_shippoMatchForReview(d) && _isLikelyDuplicateExpense(d, dupIndex)) {
      d.include = false;
      n++;
      const cb = document.querySelector(`[data-erd-include="${i}"]`);
      if (cb) cb.checked = false;
    }
  });
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (n) showToast(`Deselected ${n} duplicate${n > 1 ? 's' : ''}`);
}

// Repurposes the (previously dead — every draft's category was already
// guaranteed valid, so its "fallback" branch was unreachable) category
// dropdown into a bulk-apply: fixing 10 miscategorised rows was previously
// 10 separate dropdown interactions.
export function applyBulkCategoryToEmailDrafts() {
  const cat = $('email-receipt-default-cat')?.value;
  if (!cat) return;
  let n = 0;
  mail.drafts.forEach((d, i) => {
    if (d.include === false) return;
    d.category = cat;
    n++;
    const sel = document.querySelector(`[data-erd-field="category"][data-erd-i="${i}"]`);
    if (sel) sel.value = cat;
  });
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (n) showToast(`Set category on ${n} selected draft${n > 1 ? 's' : ''}`);
  else showToast('No drafts selected', 'warn');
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

  // Text-only Paste & Upload receipt (or metadata-only inbox item without URLs/msgId):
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
            <button type="button" class="btn sm" data-erd-done="gmail">Check Gmail Finder</button>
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
    if (!dupIndex.has(key)) dupIndex.set(key, newExpense);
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
