// Whether a receipt is for a cost that is already in the books.
// The existing expense a draft would duplicate (same date, amount, currency),
// or null. Used both to flag duplicates and to attach receipt files to an
// already-imported expense that has none yet.
import { shippoTxIdFromRef } from '../lib/carriers/shippo-invoices.js';
import { normalizeVendorKey } from '../lib/receipt-scan-checks.js';
import { TAX_CENTER } from '../core/tax-book.js';

export function _duplicateExpenseKey(date, amount, currency) {
  return `${date}|${Number(amount).toFixed(2)}|${String(currency || 'CAD').toUpperCase()}`;
}

// One pass over the ledger, keyed by the same date+amount+currency triple the
// linear scan compared. Rebuilt per render rather than cached: the drafts
// screen is opened against whatever the ledger holds right now.
export function _buildDuplicateExpenseIndex() {
  const index = new Map();
  for (const e of (TAX_CENTER.businessExpenses || [])) {
    const key = _duplicateExpenseKey(e.date, e.amount, e.currency);
    if (index.has(key)) index.get(key).push(e); else index.set(key, [e]);
  }
  return index;
}

/**
 * Whether an expense filed from an emailed receipt is a different purchase from
 * this draft, though the day and price agree: another row of the same email, or
 * a receipt from another shop. Two emails from one shop stay a likely copy (an
 * order confirmation, then its receipt), and so does anything typed by hand,
 * which doesn't say what it was filed from.
 */
export function _isAnotherReceipt(draft, e) {
  const mine = String(draft.ref || ''), theirs = String(e.ref || '');
  if (!mine.startsWith('receipt-email:') || !theirs.startsWith('receipt-email:') || mine === theirs) return false;
  if (draft.msgId && draft.msgId === e.emailMsgId) {
    // Rows are numbered only when an email held several. An email read again can
    // come back with a different count, so a numbered row and the plain email
    // may be the same receipt: only two numbered rows are surely two.
    const plain = `receipt-email:${draft.msgId}`;
    if (mine !== plain && theirs !== plain) return true;
  }
  const shop = normalizeVendorKey(draft.vendor), otherShop = normalizeVendorKey(e.vendor);
  return !!shop && !!otherShop && shop !== otherShop;
}

export function _findDuplicateExpense(draft, index) {
  // An unpriced draft's amount is a placeholder, not a real figure — two
  // different unread receipts from the same day would otherwise share a key
  // and read as duplicates of each other. At import time that would merge one
  // receipt's file onto the other's expense row instead of filing its own,
  // silently dropping a receipt rather than merely flagging it.
  if (draft?.amountUnknown) return null;
  const key = _duplicateExpenseKey(draft.date, draft.amount, draft.currency);
  const sameDayAndPrice = index
    ? index.get(key) || []
    : (TAX_CENTER.businessExpenses || []).filter(e => _duplicateExpenseKey(e.date, e.amount, e.currency) === key);
  const match = sameDayAndPrice.find(e => !_isAnotherReceipt(draft, e)) || null;
  // A receipt the owner said is not a Shippo label is never one of the labels.
  if (match && draft?.shippoMode === 'separate' && shippoTxIdFromRef(match.ref)) {
    return sameDayAndPrice.find(e => !shippoTxIdFromRef(e.ref) && !_isAnotherReceipt(draft, e)) || null;
  }
  return match;
}

export function _isLikelyDuplicateExpense(draft, index) {
  return !!_findDuplicateExpense(draft, index);
}
