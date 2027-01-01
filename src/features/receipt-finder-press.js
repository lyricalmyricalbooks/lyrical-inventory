// What each button and field of the page does.
import { localDayPlus } from '../lib/calendar-day.js';
import { downloadBlob } from '../lib/download.js';
import { decodeGmailBase64 } from '../lib/receipt-finder-client.js';
import { receiptMoney, receiptProblems } from '../lib/receipt-finder.js';
import { setAsideEmails } from './receipt-finder-aside.js';
import { announce, report } from './receipt-finder-connection.js';
import { shippoInfoFor, shippoNeedsChoice } from './receipt-finder-draft.js';
import { resumeReceiptImports } from './receipt-finder-file.js';
import { rereadSetAside, retryFailedEmails, scan, scanOneDay } from './receipt-finder-scan.js';
import { clearRecordedFailures, setDailySweep, setSenderRule, testReader, toggleConnection, useSheetsScript } from './receipt-finder-setup.js';
import { active, finder, persist, statusOf, tokenLive, withStatusCache } from './receipt-finder-state.js';
import { clearSetAside, markPeriod, render, setView, syncSheet, visibleDrafts } from './receipt-finder-view.js';

export async function onChange(event) {
  try {
    if (!active()) return;
    const el = event.target;
    if (el.hasAttribute('data-daily-toggle')) { await setDailySweep(el.checked); return; }
    if (el.hasAttribute('data-select-all')) {
      withStatusCache(() => visibleDrafts().forEach(draft => {
        if (statusOf(draft) === 'ready' && !shippoNeedsChoice(draft, shippoInfoFor(draft))) {
          draft.selected = el.checked;
          draft.updatedAt = Date.now();
        }
      }));
    } else {
      const id = el.closest('[data-draft]')?.dataset.draft;
      const draft = finder.state.drafts.find(row => row.id === id);
      if (!draft) return;
      if (['queued', 'imported', 'ignored'].includes(draft.status)) return;
      draft.updatedAt = Date.now();
      if (el.hasAttribute('data-shippo-target')) {
        const ref = el.value.trim();
        if (ref) {
          draft.shippoMode = 'attach';
          draft.shippoTargetRefs = [ref];
        } else {
          delete draft.shippoMode;
          delete draft.shippoTargetRefs;
        }
        draft.error = '';
      }
      if (el.hasAttribute('data-select')) draft.selected = el.checked;
      if (el.hasAttribute('data-reviewed')) { draft.reviewed = el.checked; draft.selected = el.checked; }
      if (el.dataset.field) {
        const key = el.dataset.field;
        let value = el.value;
        if (['amount', 'subtotal', 'tax', 'shipping'].includes(key)) value = receiptMoney(value);
        if (key === 'currency') value = value.trim().toUpperCase();
        if (key === 'lineItems') {
          value = JSON.parse(value);
          if (!Array.isArray(value) || value.some(item => !item || typeof item.description !== 'string'
            || ['quantity', 'unitPrice', 'amount'].some(k => item[k] != null && (typeof item[k] !== 'number' || !Number.isFinite(item[k]))))) {
            throw new Error('Line items must be an array with descriptions and numeric quantities / amounts');
          }
        }
        if (JSON.stringify(draft[key] ?? null) !== JSON.stringify(value ?? null)) noteEdit(draft, key, draft[key], value);
        draft[key] = value;
      }
      if (el.dataset.lineField) {
        const item = draft.lineItems[Number(el.closest('[data-line]').dataset.line)];
        const key = el.dataset.lineField;
        const value = key === 'description' ? el.value : key === 'quantity'
          ? (el.value === '' ? null : Number(el.value)) : receiptMoney(el.value);
        if (item[key] !== value) noteEdit(draft, 'lineItems', item[key], value);
        item[key] = value;
      }
    }
    await persist(); render();
  } catch (error) { report(error); }
}

// Who changed what, kept on the receipt: the record of a correction, and how
// a spot check knows whether the reader had it right.
function noteEdit(draft, field, from, to) {
  draft.editedFields = [...new Set([...(draft.editedFields || []), field])];
  draft.history = [...(draft.history || []), { at: new Date().toISOString(), field, from: from ?? null, to: to ?? null }].slice(-50);
}

function applyPreset(preset) {
  markPeriod(preset);
  if (preset === 'custom') {
    // The exact dates live in the "Sender and exact dates" drawer; picking
    // them opens it and puts the cursor where the typing starts.
    const more = finder.host.querySelector('[data-more-filters]');
    more.open = true;
    finder.host.querySelector('#finder-from').focus();
    return;
  }
  finder.host.querySelector('#finder-from').value = localDayPlus(-Number(preset));
  finder.host.querySelector('#finder-to').value = '';
}

export function onToggle(event) {
  const row = event.target;
  if (row instanceof HTMLElement && row.matches('details[data-aside]')) { finder.asideOpen = row.open; return; }
  if (!(row instanceof HTMLElement) || !row.matches('details[data-draft]')) return;
  const empty = finder.host?.querySelector('[data-rf-pane-empty]');
  syncSheet(row);
  if (row.open) { if (empty) empty.hidden = true; return; }
  if (!finder.host.querySelector('details[data-draft][open]')) {
    finder.autoPick = false;
    if (empty) empty.hidden = !finder.host.querySelector('details[data-draft]');
  }
}

export async function onClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  try {
    if (!active()) throw new Error('Publisher access required');
    if (button.dataset.status) { finder.filter = button.dataset.status; finder.autoPick = true; render(); return; }
    if (button.dataset.rfViewBtn) {
      setView(finder.view === 'settings' && button.dataset.rfViewBtn === 'settings' ? 'inbox' : button.dataset.rfViewBtn);
      render(); finder.host.querySelector('[data-rf-title]')?.focus?.(); return;
    }
    if (button.hasAttribute('data-rf-bank')) { window.switchEmailImportTab?.('bank'); return; }
    if (button.hasAttribute('data-rf-close')) {
      const row = button.closest('details[data-draft]');
      if (row) { row.open = false; finder.autoPick = false; row.querySelector('summary')?.focus(); }
      return;
    }
    if (button.dataset.preset) {
      applyPreset(button.dataset.preset);
      if (button.dataset.preset !== 'custom' && tokenLive()) setView('inbox');
      // A period button is a scan button: picking "7 days" means "look through
      // the last 7 days". Before Gmail is connected it only sets the period.
      if (button.dataset.preset !== 'custom' && tokenLive()) { await scan(false); return; }
      return;
    }
    if (button.dataset.toggle) {
      const pressed = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(pressed)); button.classList.toggle('active', pressed); return;
    }
    const draft = finder.state.drafts.find(row => row.id === button.closest('[data-draft]')?.dataset.draft);
    if (draft && button.hasAttribute('data-restore')) { draft.status = 'draft'; draft.updatedAt = Date.now(); await persist(); render(); return; }
    if (draft && button.hasAttribute('data-unqueue') && draft.status === 'queued') {
      draft.status = 'draft'; draft.error = ''; draft.updatedAt = Date.now();
      await persist(); render();
      announce('Moved back to review so you can edit or dismiss it.');
      return;
    }
    if (draft && button.dataset.joinEmail) {
      const ok = await finder.deps.linkEmail(button.dataset.joinEmail, {
        emailMsgId: draft.messageId,
        emailAccount: draft.account,
        emailUrl: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(draft.account)}#all/${encodeURIComponent(draft.messageId)}`,
      });
      if (!ok) { finder.deps.toast('Could not add the email. Try again when you are connected.', 'warn'); return; }
      draft.status = 'imported'; draft.joinedTo = button.dataset.joinEmail; draft.selected = false; draft.updatedAt = Date.now();
      await persist(); render();
      announce('Added. That expense now opens this email, and the receipt is filed.');
      return;
    }
    if (draft && button.hasAttribute('data-not-duplicate')) {
      draft.notDuplicate = true; draft.updatedAt = Date.now(); await persist(); render();
      announce('Kept as a separate purchase. It now waits with your other receipts.'); return;
    }
    if (draft && button.hasAttribute('data-shippo-separate')) {
      draft.shippoMode = 'separate';
      delete draft.shippoTargetRefs;
      draft.error = '';
      draft.updatedAt = Date.now();
      await persist(); render();
      announce('Marked as a separate Shippo charge. Ready to file on its own.');
      return;
    }
    if (draft && button.hasAttribute('data-shippo-unsplit')) {
      delete draft.shippoMode;
      delete draft.shippoTargetRefs;
      draft.error = '';
      draft.updatedAt = Date.now();
      await persist(); render();
      announce('Matching against your Shippo shipping labels.');
      return;
    }
    if (draft && button.hasAttribute('data-shippo-separate-retry')) {
      draft.shippoMode = 'separate';
      delete draft.shippoTargetRefs;
      draft.error = '';
      draft.updatedAt = Date.now();
      await persist(); render();
      await finder.deps.prepareFolder?.().catch(() => false);
      await resumeReceiptImports();
      return;
    }
    if (button.hasAttribute('data-shippo-sync')) {
      const res = await finder.deps.syncShippo?.();
      if (res?.ok) finder.deps.toast?.(res.imported ? `Synced ${res.imported} Shippo label${res.imported === 1 ? '' : 's'}.` : 'Shippo labels are up to date.', 'ok');
      else finder.deps.toast?.('Could not sync Shippo labels right now. You can still file as a separate Shippo charge.', 'warn');
      render();
      return;
    }
    if (button.dataset.never) {
      // From an open receipt it also sets this one aside, which is what
      // "never read this shop" means for the receipt in front of you.
      if (draft && !['queued', 'imported', 'ignored'].includes(draft.status)) { draft.status = 'ignored'; draft.selected = false; draft.updatedAt = Date.now(); finder.autoPick = true; await persist(); }
      await setSenderRule(button.dataset.never, 'never'); render(); return;
    }
    if (draft && button.hasAttribute('data-file-one')) { await fileOne(draft); return; }
    if (button.dataset.forgetSender) { await setSenderRule(button.dataset.forgetSender, ''); return; }
    if (button.dataset.linkDone) {
      finder.state.linksDone = [...new Set([...(finder.state.linksDone || []), button.dataset.linkDone])].slice(-200);
      await persist(); render(); return;
    }
    if (draft && !['queued', 'imported', 'ignored'].includes(draft.status)) {
      if (button.hasAttribute('data-add-line')) { draft.lineItems.push({ description: '', quantity: null, unitPrice: null, amount: null }); draft.updatedAt = Date.now(); await persist(); render(); return; }
      if (button.hasAttribute('data-remove-line')) { draft.lineItems.splice(Number(button.closest('[data-line]').dataset.line), 1); draft.updatedAt = Date.now(); await persist(); render(); return; }
    }
    if (button.hasAttribute('data-download') && draft) {
      const file = finder.state.emails[`${draft.account}:${draft.messageId}`]?.fileParts[Number(button.dataset.download)];
      if (!file?.base64) throw new Error('Attachment is not saved. Scan this email again.');
      downloadBlob(new Blob([decodeGmailBase64(file.base64)], { type: file.mime }), file.name); return;
    }
    if (button.hasAttribute('data-dismiss') && draft) {
      // The button lives inside the row's <summary> now, so a plain click
      // would also toggle the row open — this is the one place that has to
      // be stopped explicitly.
      event.preventDefault();
      draft.status = 'ignored'; draft.selected = false; draft.updatedAt = Date.now(); finder.autoPick = true; await persist(); render(); return;
    }
    if (button.dataset.reread) { await rereadSetAside(button.dataset.reread); return; }
    if (button.dataset.asideClear) { await clearSetAside([button.dataset.asideClear]); return; }
    if (button.hasAttribute('data-aside-more')) { finder.asideAll = !finder.asideAll; render(); return; }
    if (button.hasAttribute('data-aside-clear-all')) {
      const keys = setAsideEmails().map(row => row.key);
      if (finder.deps.confirm && !(await finder.deps.confirm(`Remove all ${keys.length} emails from this list? They stay in Gmail and are never read again. Your receipts are not touched.`))) return;
      await clearSetAside(keys); return;
    }
    if (button.dataset.retryReason) { await retryFailedEmails(button.dataset.retryReason); return; }
    switch (button.dataset.action) {
      case 'connect': await toggleConnection(); break;
      case 'use-sheets': await useSheetsScript(); break;
      case 'clear-failures': await clearRecordedFailures(); break;
      case 'scan': setView('inbox'); await scan(false); break;
      case 'test-reader': await testReader(); break;
      case 'scan-day': await scanOneDay(-1); break;
      case 'next': await scan(true); break;
      case 'cancel': finder.controller?.abort(); break;
      case 'retry':
        await finder.deps.prepareFolder?.().catch(() => false);
        await resumeReceiptImports(); break;
      case 'retry-failed': await retryFailedEmails(); break;
      case 'import':
        await finder.deps.prepareFolder?.().catch(() => false);
        withStatusCache(() => finder.state.drafts.forEach(draft => {
          if (draft.selected && statusOf(draft) === 'ready' && !shippoNeedsChoice(draft, shippoInfoFor(draft))) {
            draft.status = 'queued'; draft.selected = false; draft.updatedAt = Date.now();
          }
        }));
        await persist(); render(); announce('Selected receipts saved for import. They will sync when connected.');
        await resumeReceiptImports(); break;
      case 'show-all': finder.filter = 'auto'; finder.resultQuery = ''; finder.host.querySelector('[data-result-search]').value = ''; render(); break;
    }
  } catch (error) { report(error); }
}

// "Looks right, file it": the publisher has checked this one receipt, so it
// counts as reviewed and goes straight to filing, and the panel moves on to
// the next receipt in the pile.
async function fileOne(draft) {
  if (['queued', 'imported', 'ignored'].includes(draft.status)) return;
  if (shippoNeedsChoice(draft, shippoInfoFor(draft))) {
    throw new Error('Choose a Shippo label or “File as a separate Shippo charge” first.');
  }
  draft.reviewed = true; draft.updatedAt = Date.now();
  if (statusOf(draft) !== 'ready') {
    await persist(); render();
    throw new Error(receiptProblems(draft)[0] || 'This receipt can’t be filed yet. Check what is listed on it.');
  }
  await finder.deps.prepareFolder?.().catch(() => false);
  draft.status = 'queued'; draft.selected = false; finder.autoPick = true;
  await persist(); render();
  announce(`${draft.vendor || 'Receipt'} saved for filing. It syncs when you are connected.`);
  await resumeReceiptImports();
}
