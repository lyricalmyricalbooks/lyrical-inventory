// What the phone screens read out of the books: the titles, the shops across every book, and a month's money. Only reading, and
// every rule about a figure stays where it was: the counts on the book, the sums in lib/.
import { inventoryBreakdown } from '../../lib/inventory.js';
import { BOOKS, states } from '../../core/store.js';
import { shops } from '../../features/money-sums.js';

export { artists, codeOf, monthMoney, owedByAll, shops, titles } from '../../features/money-sums.js';
/** @typedef {import('../../features/money-sums.js').Shop} Shop */

/** @param {any} x */
const num = (x) => Number(x) || 0;
/** @param {string} id how many are here, in shops and sold */
export function counts(id) {
  const s = states[id] || {}, b = /** @type {any} */ (BOOKS[id] || {});
  const inShops = (s.stores || []).reduce((n, st) => n + num(st.outstanding), 0);
  const here = Math.max(0, num(s.stock)), low = here > 0 && here <= (Number(b.threshold) || 0);
  return { here, inShops, sold: num(s.sold), low, run: Number(b.maxPrint) || 0 };
}
/** @param {string} id */
export const whereCopiesWent = (id) => inventoryBreakdown(states[id], BOOKS[id]);

/** @param {string} key */
export const shopOf = (key) => shops().find((s) => s.key === key) || null;
/** This shop's sales it hasn't paid for. @param {Shop} shop @returns {{ bookId: string, e: any }[]} */
export const unpaidSales = (shop) => shop.parts.flatMap(({ bookId, st }) => (states[bookId].ledger || [])
  .filter((e) => e.type === 'Sale' && e.storeId === st.id && !e.voided && e.status === 'pending').map((e) => ({ bookId, e })))
  .sort((a, b) => String(a.e.date).localeCompare(String(b.e.date)));
/** What happened with this shop lately, newest first. @param {Shop} shop @param {number} [most] */
export const lately = (shop, most = 6) => shop.parts.flatMap(({ bookId, st }) => (states[bookId].ledger || []).filter((e) => e.storeId === st.id && !e.voided).map((e) => ({ bookId, e })))
  .sort((a, b) => String(b.e.date).localeCompare(String(a.e.date)) || Number(b.e.id || 0) - Number(a.e.id || 0)).slice(0, most);

