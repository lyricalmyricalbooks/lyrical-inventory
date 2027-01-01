// When an expense the agent saved can still be taken back off the books.
import { expensesRepaidBySettlement, receiptRefsOf } from '../lib/receipt-storage.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import { normalizeCurrencyCode } from '../lib/money.js';

const sorted = (refs) => [...refs].sort().join('\n');

/**
 * The saved row an approved expense operation may remove. Throws, in words the
 * publisher can act on, if the row is gone or anything has happened to it since:
 * an undo must only take back what the agent itself did.
 */
export function expenseToUndo(op, /** @type {{ state?: import('../types/ledger').BookState, bankData?: any }} */ { state, bankData } = {}) {
  if (op?.expenseStatus !== 'verified') throw Error('Check the saved records first.');
  if (!state || state._loadFailed) throw Error('The book is not loaded. Refresh and try again.');
  const row = (state.expenses || []).find((e) => e && e.operationId === op.operationId);
  if (!row) throw Error('That expense is no longer on the book.');
  if (row.received || row.artistSettlementId || expensesRepaidBySettlement(state.artistPayouts).has(String(row.id))) {
    throw Error('That expense has been paid back. Undo the payment first.');
  }
  const v = op.approvedValues;
  if (
    String(row.desc) !== String(v.desc) ||
    String(row.cat) !== String(v.cat) ||
    String(row.date || '').slice(0, 10) !== v.date ||
    normalizeCurrencyCode(row.currency, op.bookCurrency) !== v.currency ||
    Math.abs((Number(row.amount) || 0) - v.amount) >= 0.005 ||
    (row.bankLine || '') !== (v.bankLine || '') ||
    sorted(receiptRefsOf(row)) !== sorted(op.receiptRefs || [])
  ) {
    throw Error('That expense was edited since. Remove it from the Expenses tab if you still want it gone.');
  }
  const locked = lockedBankPeriodFor(row, bankData);
  if (locked) throw Error(locked.reason);
  return row;
}
