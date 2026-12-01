// "This month's money": one calm summary across every book of what came in,
// what was spent, and what is still owed either way. Each figure comes from the
// same rules its own screen uses, so the summary never disagrees with them:
//   - sold:      the Today strip's rule (lib/today-summary.js), for a month
//   - spent:     business expenses and book costs dated this month
//   - stores:    lib/money-totals.js storesOwedTotals
//   - invoices:  sent and not yet paid (what's left after part payments)
//   - authors:   lib/money-totals.js authorExpensesOwed
// Totals stay one per currency; nothing is converted. Pure and tested
// (tests/month-money.test.js).
import { normalizeCurrencyCode, roundCents } from './money.js';
import { salesInPeriod } from './today-summary.js';
import { authorExpensesOwed, storesOwedTotals } from './money-totals.js';
import { invoiceAmountOwed } from './invoice-payments.js';

function add(map, code, amount) {
  map.set(code, (map.get(code) || 0) + amount);
}

function list(map, first) {
  return [...map.entries()]
    .map(([code, amount]) => ({ code, amount: roundCents(amount) }))
    .filter(b => b.amount > 0)
    .sort((a, b) => (a.code === first ? -1 : b.code === first ? 1 : a.code.localeCompare(b.code)));
}

/**
 * @param {{ books: {id:string, title?:string, currency?:string, state?:object}[],
 *           businessExpenses?: object[], month: string, home?: string }} input
 *   month is "YYYY-MM"; home is the currency listed first (the publisher's own).
 */
export function monthMoney({ books = [], businessExpenses = [], month, home = 'CAD' }) {
  const first = normalizeCurrencyCode(home, 'CAD');
  const inMonth = (d) => typeof d === 'string' && d.slice(0, 7) === month;
  const real = (Array.isArray(books) ? books : []).filter(b => b && b.id && b.state);

  const soldRaw = salesInPeriod(real.map(b => ({ id: b.id, currency: b.currency, hist: b.state.hist })), h => inMonth(h.date));
  const soldMap = new Map();
  Object.entries(soldRaw.totals).forEach(([cur, amt]) => add(soldMap, normalizeCurrencyCode(cur, first), amt));

  const spentMap = new Map();
  let spentCount = 0;
  (Array.isArray(businessExpenses) ? businessExpenses : []).forEach((e) => {
    if (!e || e.deleted || e.voided || !inMonth(e.date)) return;
    const amt = Number(e.amount) || 0;
    if (amt <= 0) return;
    add(spentMap, normalizeCurrencyCode(e.currency, first), amt);
    spentCount += 1;
  });
  real.forEach((b) => (b.state.expenses || []).forEach((e) => {
    if (!e || e.voided || e.pendingAuth || !inMonth(e.date)) return;
    const amt = Number(e.amount) || 0;
    if (amt <= 0) return;
    add(spentMap, normalizeCurrencyCode(e.currency, normalizeCurrencyCode(b.currency, first)), amt);
    spentCount += 1;
  }));

  const stores = storesOwedTotals(real.map(b => ({ stores: b.state.stores, currency: b.currency })), first);
  const storeBooks = real.filter(b => (b.state.stores || []).some(st => (Number(st?.amountOwed) || 0) > 0.004)).map(b => b.id);

  const invMap = new Map();
  const unpaid = [];
  real.forEach((b) => (b.state.invoices || []).forEach((inv) => {
    if (!inv || (inv.status || 'draft') !== 'sent') return;
    const owed = invoiceAmountOwed(inv);
    if (!(owed > 0)) return;
    add(invMap, normalizeCurrencyCode(inv.currencyCode || inv.currency, normalizeCurrencyCode(b.currency, first)), owed);
    unpaid.push({ id: String(inv.id), bookId: b.id });
  }));

  const authorMap = new Map();
  let authorCount = 0;
  const authorBooks = [];
  real.forEach((b) => {
    const owed = authorExpensesOwed(b.state, b.currency);
    if (!owed.count) return;
    authorCount += owed.count;
    authorBooks.push(b.id);
    owed.byCurrency.forEach(x => add(authorMap, x.code, x.amount));
  });

  return {
    month,
    sold: { byCurrency: list(soldMap, first), sales: soldRaw.sales, units: soldRaw.units },
    spent: { byCurrency: list(spentMap, first), count: spentCount },
    stores: { byCurrency: stores.byCurrency, count: stores.count, books: storeBooks },
    invoices: { byCurrency: list(invMap, first), count: unpaid.length, items: unpaid },
    authors: { byCurrency: list(authorMap, first), count: authorCount, books: authorBooks },
  };
}
