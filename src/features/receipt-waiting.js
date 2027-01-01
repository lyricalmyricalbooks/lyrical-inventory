// Receipts found in email that are waiting to be looked at, kept on this device until they are.
import { mail } from './email-receipt-state.js';
import { TAX_CENTER } from '../core/tax-book.js';

const RECEIPT_SWEEP_PENDING_KEY = 'lm-receipt-sweep-pending';

// Every message the sweep has drafted at least one row from that is not yet
// imported or dismissed. This is what receiptSweepWindowStart reads to make
// sure the search window never closes past a receipt still waiting for
// review — the drafts themselves live only in memory, so this persisted list
// is the one thing standing between a reload and losing one for good.
export function readReceiptSweepPending() {
  try { return JSON.parse(localStorage.getItem(RECEIPT_SWEEP_PENDING_KEY) || '[]'); } catch (_) { return []; }
}

export function writeReceiptSweepPending(list) {
  try { localStorage.setItem(RECEIPT_SWEEP_PENDING_KEY, JSON.stringify(list || [])); } catch (_) { /* private mode */ }
}

// Drop every resolved draft's msgId from the pending list, once anything has
// happened to it that the sweep no longer needs to remember — imported,
// relinked, skipped as a settled duplicate, or dismissed outright.
export function _clearResolvedSweepPending(resolvedDrafts) {
  const resolvedMsgIds = new Set((resolvedDrafts || []).map(d => d.msgId).filter(Boolean));
  if (!resolvedMsgIds.size) return;
  const stillWaiting = new Set(mail.drafts.map(d => d.msgId).filter(Boolean));
  const remaining = readReceiptSweepPending().filter(p => !resolvedMsgIds.has(p.msgId) || stillWaiting.has(p.msgId));
  writeReceiptSweepPending(remaining);
}

// ── EMAIL RECEIPT IMPORT
// Module-level draft store so we don't smuggle JSON through the markup.
const EMAIL_RECEIPT_DRAFTS_KEY = 'lm-email-receipt-drafts';

export function readPersistedEmailReceiptDrafts() {
  try {
    const raw = localStorage.getItem(EMAIL_RECEIPT_DRAFTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

export function writePersistedEmailReceiptDrafts(drafts) {
  try {
    if (!drafts || !drafts.length) {
      localStorage.removeItem(EMAIL_RECEIPT_DRAFTS_KEY);
    } else {
      localStorage.setItem(EMAIL_RECEIPT_DRAFTS_KEY, JSON.stringify(drafts));
    }
  } catch (_) {
    /* private mode / quota */
  }
}

export function _filterAlreadyImportedDrafts(drafts) {
  if (!Array.isArray(drafts) || !drafts.length) return [];
  const expenses = (typeof TAX_CENTER !== 'undefined' && TAX_CENTER.businessExpenses) || [];
  // A receipt kept as a subscription charge's proof sits on that charge under
  // receiptRef, since the charge's own ref says where the charge came from.
  const importedRefs = new Set(expenses.flatMap(e => [e.ref, e.receiptRef]).filter(Boolean));
  const importedMsgIds = new Set(expenses.map(e => e.emailMsgId).filter(Boolean));
  return drafts.filter(d => {
    if (d.ref && importedRefs.has(d.ref)) return false;
    if (d.msgId && importedMsgIds.has(d.msgId)) return false;
    return true;
  });
}

// A hand-driven review sitting in the table right now — a row that came from
// neither the Gmail add-on's live feed nor the background sweep, so it can
// only be there because the owner ran an extraction herself. Both auto
// sources gate their own live re-render on this, so neither one yanks focus
// or a half-typed edit out from under her.
// Put a hand-run extraction's rows in the table WITHOUT discarding the rows the
// Gmail add-on and the background sweep have waiting (and any edits made to
// them): those stay, and the new rows follow. A freshly-read Gmail row for an
// email the sweep already drafted is dropped, so nothing is listed twice.
// Recomputed from the live list each call, so rows an auto source adds while a
// slow extraction runs are kept too.
export function _setManualDrafts(manualDrafts) {
  const waiting = (mail.drafts || []).filter(d => d._inboxId || d._fromSweep);
  const waitingRefs = new Set(waiting.filter(d => d.msgId && d.ref).map(d => d.ref));
  const fresh = (manualDrafts || []).filter(d => !(d.msgId && d.ref && waitingRefs.has(d.ref)));
  mail.drafts = [...waiting, ...fresh];
  return mail.drafts;
}
