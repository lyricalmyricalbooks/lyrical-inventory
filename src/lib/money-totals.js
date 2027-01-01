// The one place each repeated money total is worked out, so every screen that
// shows it shows the same number:
//
//  - authorExpensesOwed: receipts the author paid for a book and hasn't been
//    paid back for (dashboard tile and banner, the author's own banner, the
//    To-do item). Same rows the Settle up counts (lib/artist-settlement.js).
//  - storesOwedTotals: what stores owe for copies they sold (dashboard tile,
//    Today ledger, phone books strip, the stores list header, the To-do item).
//
// Amounts are kept one total per currency, never added across currencies and
// never converted here: an exchange rate belongs to the day the money moved.
// Pure and tested (tests/money-totals.test.js).
import { fmt, fmtWhole, normalizeCurrencyCode, roundCents } from './money.js';
import { expensesWithSettlements, isGratuityExpense } from './receipt-storage.js';

/** An expense still waiting to be paid back to the author. */
export function isOpenAuthorExpense(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.received || e.voided || e.pendingAuth || e.amountUnknown || isGratuityExpense(e)) return false;
  return (Number(e.amount) || 0) > 0;
}

function bucketsOf(map, firstCode) {
  return [...map.entries()]
    .map(([code, amount]) => ({ code, amount: roundCents(amount) }))
    .filter(b => b.amount > 0)
    .sort((a, b) => (a.code === firstCode ? -1 : b.code === firstCode ? 1 : a.code.localeCompare(b.code)));
}

/**
 * Receipts not yet paid back on one book.
 * @returns {{ rows: import('../types/ledger').ExpenseRow[], count: number, byCurrency: {code:string, amount:number}[] }}
 */
export function authorExpensesOwed(state, bookCode) {
  const fallback = normalizeCurrencyCode(bookCode, 'CAD');
  const rows = expensesWithSettlements(state || {}).filter(isOpenAuthorExpense);
  const sums = new Map();
  rows.forEach((e) => {
    const code = normalizeCurrencyCode(e.currency, fallback);
    sums.set(code, (sums.get(code) || 0) + Number(e.amount));
  });
  return { rows, count: rows.length, byCurrency: bucketsOf(sums, fallback) };
}

/**
 * What stores owe on one book, or several: `[{ stores, currency }]`.
 * A store in credit (owed less than nothing) doesn't cancel another's debt.
 * @returns {{ count: number, byCurrency: {code:string, amount:number}[] }}
 */
export function storesOwedTotals(books, firstCode = 'CAD') {
  const sums = new Map();
  let count = 0;
  (Array.isArray(books) ? books : []).forEach(({ stores, currency } = {}) => {
    const code = normalizeCurrencyCode(currency, 'CAD');
    (Array.isArray(stores) ? stores : []).forEach((st) => {
      const owed = Number(st && st.amountOwed) || 0;
      if (owed <= 0.004) return;
      count += 1;
      sums.set(code, (sums.get(code) || 0) + owed);
    });
  });
  return { count, byCurrency: bucketsOf(sums, normalizeCurrencyCode(firstCode, 'CAD')) };
}

/**
 * "CA$12.50 + US$3.00", or `none` when nothing is owed. `whole` rounds to the
 * dollar for the small tiles ("CA$13"), where every total is whole.
 */
export function moneyTotalText(byCurrency, none = '', { whole = false } = {}) {
  const list = (byCurrency || []).filter(b => b && b.amount > 0);
  const one = whole ? fmtWhole : fmt;
  return list.length ? list.map(b => one(b.amount, b.code)).join(' + ') : none;
}
