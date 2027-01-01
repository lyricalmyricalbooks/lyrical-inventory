// Who owes the publisher, what a month brought in and cost, and where each artist stands, read out of the books. The Money page
// and the phone app show the same figures from here. Only reading: every rule about a sum stays in lib/ and on the book.
import { _fxRateCache } from '../core/exchange-rates.js';
import { BOOKS, BOOK_LIST, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { planArtistSettlement } from '../lib/artist-settlement.js';
import { today } from '../lib/calendar-day.js';
import { computeCashFlowMetrics } from '../lib/cashflow.js';
import { calcArtistEarnings } from '../lib/earnings.js';
import { invoiceAmountOwed, invoiceCurrencyCode } from '../lib/invoice-payments.js';
import { invoicesForBook } from '../lib/invoices.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { getConsignmentStoresAcrossBooks } from './bookshops.js';

/** @param {any} x */
const num = (x) => Number(x) || 0;
/** The titles the publisher really publishes, in the app's own order. */
export const titles = () => BOOK_LIST.filter((b) => !isTestBook(b) && states[b.id]);
/** @param {string} id */
export const codeOf = (id) => getBookCurrencyCode(BOOKS[id]);
/**
 * One shop, in every book it carries. The records stay one to a book, as the rest of the app keeps them.
 * @typedef {{ key: string, name: string, city: string, email: string, phone: string, address: string, rate: number, parts: { bookId: string, st: any }[],
 *   copies: number, owed: Record<string, number>, owes: boolean, due: string, late: boolean, last: string }} Shop
 */
/** @returns {Shop[]} */
export function shops() {
  /** @type {Map<string, Shop>} */
  const by = new Map();
  const day = today();
  for (const all of /** @type {any[]} */ (getConsignmentStoresAcrossBooks())) {
    const key = all.name.toLowerCase();
    by.set(key, { key, name: all.name, city: [all.city, all.country].filter(Boolean).join(', '), email: all.email, phone: all.phone, address: [all.address, all.city, all.region, all.postal, all.country].filter(Boolean).join(', '),
      rate: all.rate, parts: [], copies: 0, owed: {}, owes: false, due: '', late: false, last: '' });
  }
  for (const { id } of titles()) {
    const due = new Map();
    for (const { inv } of invoicesForBook(states, BOOK_LIST, id, isTestBookId)) {
      if (inv.status === 'sent' && inv.dueDate && inv.storeId != null) { const k = String(inv.storeId); if (!due.has(k) || inv.dueDate < due.get(k)) due.set(k, inv.dueDate); }
    }
    for (const st of states[id].stores || []) {
      const shop = by.get(String(st?.name || '').trim().toLowerCase());
      if (!shop) continue;
      shop.parts.push({ bookId: id, st });
      shop.copies += num(st.outstanding);
      const owed = num(st.amountOwed), code = codeOf(id);
      if (owed > 0.004) { shop.owed[code] = roundCents((shop.owed[code] || 0) + owed); shop.owes = true; }
      const when = due.get(String(st.id));
      if (when && owed > 0.004 && (!shop.due || when < shop.due)) shop.due = when;
    }
    for (const e of states[id].ledger || []) {
      const shop = !e.voided && e.storeName && by.get(String(e.storeName).trim().toLowerCase());
      if (shop && e.date > shop.last) shop.last = e.date;
    }
  }
  // A shop only in a practice book is not one of the publisher's.
  const list = [...by.values()].filter((s) => s.parts.length);
  for (const s of list) s.late = !!s.due && s.due < day;
  return list;
}
/** What all the shops owe, by currency. @param {Shop[]} list */
export function owedByAll(list) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const s of list) for (const [code, n] of Object.entries(s.owed)) out[code] = roundCents((out[code] || 0) + n);
  return out;
}
/** One month's money in Canadian dollars, by the Tax Centre's own rules. @param {string} month YYYY-MM */
export function monthMoney(month) {
  const inMonth = (/** @type {any} */ x) => String(x?.date || '').startsWith(month);
  const only = Object.fromEntries(Object.keys(BOOKS).filter((id) => states[id]).map((id) => {
    const s = states[id];
    return [id, { hist: (s.hist || []).filter(inMonth), expenses: (s.expenses || []).filter(inMonth), artistPayouts: (s.artistPayouts || []).filter(inMonth) }];
  }));
  const m = computeCashFlowMetrics({ books: BOOKS, states: only, taxCenter: { businessExpenses: (TAX_CENTER.businessExpenses || []).filter(inMonth) }, fxRateCache: _fxRateCache }, 'all');
  const out = roundCents(m.operatingExpenses + m.artistPayouts);
  return { in: m.grossSales, out, costs: m.operatingExpenses, artists: m.artistPayouts, left: roundCents(m.grossSales - out + (m.artistDebtRecovered || 0) + (m.artistSettlementCashAdjustment || 0)), units: m.unitsSold };
}
/**
 * Where each artist and the publisher stand once everything between them is netted: their earnings, what they hold from sales of
 * their own, debts, and costs they paid. The sums are the settle-up's own (lib/artist-settlement.js). `pay` goes to them, `back`
 * comes from them; `set` is false for a book with no share agreed yet.
 */
export const artists = () => titles().map((b) => {
  const set = !!calcArtistEarnings(b, states[b.id]), { direction, amount } = set ? planArtistSettlement(b, states[b.id]).balance : { direction: 'settled', amount: 0 };
  return { id: b.id, name: b.author || b.title, code: codeOf(b.id), set, pay: direction === 'to-artist' ? amount : 0, back: direction === 'to-publisher' ? amount : 0 };
});

/** Every invoice of every book, newest first. @returns {{ bookId: string, inv: any, left: number, state: 'draft' | 'late' | 'open' | 'paid' | 'off' }[]} */
export function invoices() {
  const day = today();
  return Object.keys(states).filter((id) => BOOKS[id] && !isTestBookId(id)).flatMap((bookId) => (states[bookId].invoices || []).filter(Boolean).map((inv) => {
    const left = invoiceAmountOwed(inv);
    const state = /** @type {'draft' | 'late' | 'open' | 'paid' | 'off'} */ (inv.status === 'paid' ? 'paid' : inv.status === 'cancelled' ? 'off' : inv.status === 'draft' ? 'draft' : inv.dueDate && inv.dueDate < day ? 'late' : 'open');
    return { bookId, inv, left, state };
  })).sort((a, b) => String(b.inv.date || '').localeCompare(String(a.inv.date || '')));
}
export const codeOn = (/** @type {any} */ inv) => invoiceCurrencyCode(inv) || 'CAD';
