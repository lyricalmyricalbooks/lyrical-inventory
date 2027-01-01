// Whether a receipt is for a cost that is already in the books.
// The existing expense a draft would duplicate (same date, amount, currency),
// or null. Used both to flag duplicates and to attach receipt files to an
// already-imported expense that has none yet.
import { shippoTxIdFromRef } from '../lib/carriers/shippo-invoices.js';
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
    if (!index.has(key)) index.set(key, e);
  }
  return index;
}

export function _findDuplicateExpense(draft, index) {
  // An unpriced draft's amount is a placeholder, not a real figure — two
  // different unread receipts from the same day would otherwise share a key
  // and read as duplicates of each other. At import time that would merge one
  // receipt's file onto the other's expense row instead of filing its own,
  // silently dropping a receipt rather than merely flagging it.
  if (draft?.amountUnknown) return null;
  const key = _duplicateExpenseKey(draft.date, draft.amount, draft.currency);
  const list = TAX_CENTER.businessExpenses || [];
  const match = index ? (index.get(key) || null) : (list.find(e => _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null);
  if (match && draft?.shippoMode === 'separate' && typeof shippoTxIdFromRef === 'function' && shippoTxIdFromRef(match.ref)) {
    return list.find(e => !shippoTxIdFromRef(e.ref) && _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null;
  }
  return match;
}

export function _isLikelyDuplicateExpense(draft, index) {
  return !!_findDuplicateExpense(draft, index);
}
