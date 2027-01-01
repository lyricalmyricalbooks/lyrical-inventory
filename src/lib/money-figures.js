// The sums on the Money page: who owes you, what came in each day, what was spent and on what, what to pay next, and which
// costs have no receipt. Pure: the page hands over the records, and every rule about a single record stays in its own file.
import { localDayPlus } from './calendar-day.js';
import { fromCents, toCents } from './cents.js';
import { daysBetween } from './fair-plan.js';
import { onlyOnPaper } from './income-tax.js';
import { allocate, invoiceBookSplit } from './invoices.js';
import { roundCents } from './money.js';
import { expenseMissingReceipt } from './receipt-storage.js';
import { datedCadRate, saleCadAmounts } from './sale-fx.js';
import { isTestBookEntry } from './test-book.js';

/** @typedef {Record<string, number>} Sums an amount for each currency, never added together */

/** @param {Sums} sums @param {string} code @param {number} amount */
export function addTo(sums, code, amount) {
  sums[code] = fromCents(toCents(sums[code] || 0) + toCents(amount));
  return sums;
}

/**
 * A cost in Canadian dollars, by the Tax Centre's own rule, or null when its day's rate isn't known yet.
 * @param {any} e @param {Record<string, any>} rates
 */
export function costInCad(e, rates) {
  if (e.baseAmount != null) return roundCents(Number(e.baseAmount) || 0);
  const fx = datedCadRate(e.currency || 'CAD', e.date, rates);
  return fx.missing || (e.fxMissing && fx.estimated) ? null : roundCents((Number(e.amount) || 0) * fx.rate);
}

/** The costs with nothing behind them, newest first: the one count every page shows. What never has a receipt (Stripe's own fees,
 * a settle-up, stock written off) isn't missing one. @param {any[]} costs */
export const costsWithoutReceipt = (costs) => costs.filter((e) => expenseMissingReceipt(e) && !onlyOnPaper(e) && !e.settlementId && !String(e.ref || '').startsWith('stripe-')).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

/**
 * What a month cost, split by kind, the largest first. Anything past the fourth kind is gathered.
 * @param {any[]} costs rows of allCanonicalExpenses() @param {string} month YYYY-MM @param {Record<string, any>} rates
 */
export function spentIn(costs, month, rates) {
  const kinds = new Map();
  let total = 0, unknown = 0, count = 0;
  for (const e of costs) {
    if (!String(e.date || '').startsWith(month) || e.affectsCashFlow === false) continue;
    const cad = costInCad(e, rates);
    if (cad == null) { unknown++; continue; }
    total += toCents(cad); count++;
    kinds.set(e._cat || 'Other', (kinds.get(e._cat || 'Other') || 0) + toCents(cad));
  }
  const ranked = [...kinds].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const shown = ranked.length > 5 ? [...ranked.slice(0, 4), ['Everything else', ranked.slice(4).reduce((n, [, c]) => n + c, 0)]] : ranked;
  const all = shown.reduce((n, [, c]) => n + c, 0) || 1;
  return { total: fromCents(total), count, unknown, kinds: shown.map(([name, c]) => ({ name, amount: fromCents(c), part: c / all * 100 })) };
}

/**
 * The sales of a month, day by day, in Canadian dollars at each sale's own rate.
 * @param {{ books: Record<string, any>, states: Record<string, any>, rates: Record<string, any>, currencyOf: (book: any) => string }} from
 * @param {string} month YYYY-MM
 */
export function cameInEachDay({ books, states, rates, currencyOf }, month) {
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const days = Array.from({ length: last }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, '0')}`, cents: 0, sales: 0 }));
  for (const [id, state] of Object.entries(states || {})) {
    if (!books[id] || isTestBookEntry(id, books[id])) continue;
    for (const h of state?.hist || []) {
      if (!h || h.voided || h.gratuity || h.artistPending || !String(h.date || '').startsWith(month)) continue;
      const day = days[Number(String(h.date).slice(8, 10)) - 1];
      if (!day) continue;
      const cad = saleCadAmounts(h, currencyOf(books[id]), rates);
      day.cents += toCents(cad.merchandiseCad) + toCents(cad.shippingCad);
      day.sales++;
    }
  }
  return {
    days: days.map(({ date, cents, sales }) => ({ date, amount: fromCents(cents), sales })),
    total: fromCents(days.reduce((n, d) => n + d.cents, 0)), sales: days.reduce((n, d) => n + d.sales, 0),
  };
}

/**
 * Everyone who owes you, the late ones first. A shop's balance and its invoices are two records of the same debt, so for each
 * book and currency the larger of the two counts, never both. An invoice for several books is shared out between them first.
 * @param {{ shops: any[], invoices: any[], artists: any[], codeOf: (bookId: string) => string, codeOn: (inv: any) => string, today: string, books?: any[] }} from
 */
export function whoOwes({ shops, invoices, artists, codeOf, codeOn, today, books: titles = [] }) {
  const open = invoices.filter((r) => (r.state === 'late' || r.state === 'open') && r.left > 0.004);
  const used = new Set();
  /** @type {any[]} */
  const rows = [];
  for (const shop of shops) {
    /** @type {Sums} */
    const owed = {};
    /** @type {Sums} */
    const late = {};
    const mine = [], books = new Set();
    /** @type {Map<string, Sums>} */
    const billedFor = new Map();
    for (const r of open) {
      if (!shop.parts.some((/** @type {any} */ p) => r.bookId === p.bookId && r.inv.storeId != null && String(r.inv.storeId) === String(p.st.id))) continue;
      used.add(r); mine.push(r);
      if (r.state === 'late') addTo(late, codeOn(r.inv), r.left);
      const split = invoiceBookSplit(r.inv, r.bookId, titles), on = split.length ? split : [{ bookId: r.bookId, total: 1 }];
      allocate(r.left, on.map((x) => toCents(x.total))).forEach((part, i) => billedFor.set(on[i].bookId, addTo(billedFor.get(on[i].bookId) || {}, codeOn(r.inv), part)));
    }
    /** @type {Map<string, number>} */
    const balances = new Map();
    for (const { bookId, st } of shop.parts) balances.set(bookId, (balances.get(bookId) || 0) + (Number(st.amountOwed) || 0));
    for (const bookId of new Set([...balances.keys(), ...billedFor.keys()])) {
      const code = codeOf(bookId), billed = billedFor.get(bookId) || {};
      for (const c of new Set([...Object.keys(billed), code])) {
        const sum = Math.max(billed[c] || 0, c === code ? balances.get(bookId) || 0 : 0);
        if (sum > 0.004) { addTo(owed, c, sum); books.add(bookId); }
      }
    }
    if (!Object.keys(owed).length) continue;
    mine.sort((a, b) => String(a.inv.dueDate || '9').localeCompare(String(b.inv.dueDate || '9')));
    const due = mine.find((r) => r.inv.dueDate)?.inv.dueDate || '';
    rows.push({ kind: 'shop', key: shop.key, name: shop.name, email: shop.email || mine.find((r) => r.inv.storeEmail)?.inv.storeEmail || '', owed, late, due, books: [...books], invoice: mine[0]?.inv || null, last: shop.last });
  }
  for (const r of open) {
    if (used.has(r)) continue;
    const code = codeOn(r.inv);
    rows.push({ kind: 'invoice', key: `invoice:${r.inv.id}`, name: r.inv.storeName || r.inv.num || 'An invoice', email: r.inv.storeEmail || '', owed: addTo({}, code, r.left), late: r.state === 'late' ? addTo({}, code, r.left) : {}, due: r.inv.dueDate || '', books: [r.bookId], invoice: r.inv, last: '' });
  }
  for (const a of artists) if (a.back > 0.004) rows.push({ kind: 'artist', key: `artist:${a.id}`, name: a.name, email: '', owed: addTo({}, a.code, a.back), late: {}, due: '', books: [a.id], invoice: null, last: '' });
  const most = (/** @type {Sums} */ s) => Math.max(0, ...Object.values(s));
  for (const r of rows) r.daysLate = Object.keys(r.late).length && r.due ? Math.max(0, daysBetween(r.due, today)) : 0;
  return rows.sort((a, b) => b.daysLate - a.daysLate || Number(!!b.due) - Number(!!a.due) || String(a.due).localeCompare(String(b.due)) || most(b.owed) - most(a.owed));
}

/** @param {{ owed: Sums }[]} rows @param {'owed' | 'late'} [which] */
export function sumsOf(rows, which = 'owed') {
  /** @type {Sums} */
  const out = {};
  for (const r of rows) for (const [code, n] of Object.entries(/** @type {any} */ (r)[which] || {})) addTo(out, code, Number(n));
  return out;
}

/**
 * What you will pay next: each artist's share, bills that came without a price, and subscriptions due in the coming weeks.
 * @param {{ artists: any[], subscriptions: { id: string, name: string, date: string, amount: number, currency: string }[], today: string, days?: number }} from
 */
export function payNext({ artists, subscriptions, today, days = 31 }) {
  const until = localDayPlus(days, new Date(`${today}T12:00:00`));
  return [
    ...artists.filter((a) => a.pay > 0.004).sort((a, b) => b.pay - a.pay).map((a) => ({ kind: 'artist', id: a.id, name: a.name, amount: a.pay, currency: a.code, date: '' })),
    ...subscriptions.filter((s) => s.date && s.date <= until && s.amount > 0).sort((a, b) => a.date.localeCompare(b.date)).map((s) => ({ kind: 'subscription', ...s })),
  ];
}

/**
 * The newest sales on their way to the bank: sold, paid, arrived. Only what the records say: a sale with no line from the
 * bank yet stays at "paid".
 * @param {{ id: string, name: string, date: string, amount: number, currency: string, book?: string, inBank?: boolean, paid?: boolean }[]} sales @param {number} [most]
 */
export const saleTracks = (sales, most = 5) => [...sales].sort((a, b) => b.date.localeCompare(a.date)).slice(0, most)
  .map((s) => ({ ...s, step: s.inBank ? 3 : s.paid ? 2 : 1, said: s.inBank ? 'In your bank' : s.paid ? 'Paid, on its way' : 'Sold, not paid yet' }));
