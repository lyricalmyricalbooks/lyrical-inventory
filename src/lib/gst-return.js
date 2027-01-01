// The GST/HST return: what was sold, the tax collected on it and the tax paid
// on costs, for one filing period. Pure sums over the app's own records, with
// no DOM and no saving. The screen is src/features/gst-return.js.
//
// The rules, as the CRA states them (RC4022, GI-065):
//   101  sales without the tax, exports included
//   103  the tax collected. The shop gives readers the provincial part of the
//        HST back at the till on printed books, so only the 5% is reported
//        here and nothing goes on line 107
//   106  GST and HST paid on costs, half of it for meals
//   109  103 less 106
import { deductibleRate } from './deductibility.js';
import { IN_PERSON_CHANNELS } from './channel-mix.js';
import { resolveCountryCode } from './countries.js';
import { getBookCurrencyCode, roundCents } from './money.js';
import { saleCadAmounts } from './sale-fx.js';

/** GST on a book sold in Canada, once the province's part is given back. */
export const BOOK_RATE = 0.05;
/** HST in Ontario, only ever used to suggest what an older receipt held. */
export const ONTARIO_HST = 0.13;
export const REGISTER_AT = 30000;

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const monthName = (m) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1];
const span = (year, first, months, label) => ({ id: `${year}-${pad(first)}-${months}`, from: `${year}-${pad(first)}-01`, to: `${year}-${pad(first + months - 1)}-${lastDay(year, first + months - 1)}`, label });

/** The periods a filer can pick from, newest first. */
export function periodsFor(often, today) {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  if (often === 'month') {
    return Array.from({ length: 13 }, (_, i) => {
      const at = year * 12 + month - 1 - i;
      const [y, m] = [Math.floor(at / 12), (at % 12) + 1];
      return span(y, m, 1, `${monthName(m)} ${y}`);
    });
  }
  if (often === 'quarter') {
    return Array.from({ length: 6 }, (_, i) => {
      const at = year * 4 + Math.floor((month - 1) / 3) - i;
      const [y, m] = [Math.floor(at / 4), (at % 4) * 3 + 1];
      return span(y, m, 3, `${monthName(m)} to ${monthName(m + 2)} ${y}`);
    });
  }
  return [0, 1, 2].map((i) => span(year - i, 1, 12, String(year - i)));
}

/** The period to open on: the one being filed now. A finished period stays first until its return is due. */
export function currentPeriod(periods, today) {
  const due = (p) => { const [y, m] = p.to.split('-').map(Number); const at = y * 12 + m - 1 + (p.id.endsWith('-12') ? 6 : 1); return `${Math.floor(at / 12)}-${pad((at % 12) + 1)}-31`; };
  return periods.find((p) => p.to < today && today <= due(p)) || periods[0];
}

/** @type {Array<[string, string, (chan: string) => boolean]>} */
const GROUPS = [
  ['website', 'Website', (c) => c === 'website' || c === 'big cartel'],
  ['person', 'Book fairs and in person', (c) => c === 'book fair' || IN_PERSON_CHANNELS.some((p) => p.toLowerCase() === c)],
  ['shops', 'Shops', (c) => ['consignment', 'sold through', 'retail', 'wholesale'].includes(c)],
];
const groupOf = (chan) => GROUPS.find(([, , is]) => is(String(chan || '').toLowerCase()))?.[0] || 'other';
export const GROUP_NAMES = { ...Object.fromEntries(GROUPS.map(([id, name]) => [id, name])), other: 'Other sales', abroad: 'Sold outside Canada', income: 'Other income' };

const isLiveInvoice = (inv) => inv && !['draft', 'cancelled', 'canceled', 'void'].includes(inv.status);

/** Every sale the Tax Centre counts, one entry per order: its CAD value and any tax the app has on record for it. */
export function salesOf(/** @type {{ books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, taxCenter?: any, rates?: Record<string, any>, skip?: (...args: any[]) => any }} */ { books, states, taxCenter, rates = {}, skip = () => false }) {
  const orders = new Map();
  for (const [bookId, book] of Object.entries(books)) {
    if (!book || skip(bookId, book)) continue;
    const s = states[bookId];
    const cur = getBookCurrencyCode(book);
    const invoices = new Map((s?.invoices || []).map((inv) => [inv.id, inv]));
    (s?.hist || []).forEach((h, i) => {
      if (!h || (h.artistPending && !h.voided)) return;
      const shared = h.webOrderId || (groupOf(h.chan) === 'website' && h.num) || '';
      const key = shared ? `order:${shared}` : `${bookId}:${i}`;
      const o = orders.get(key) || { key, date: '', num: '', chan: h.chan, titles: [], qty: 0, value: 0, recorded: 0, country: '', paidIn: '', invoiced: false, live: false, noRate: false };
      orders.set(key, o);
      // An order's tax and address sit on its first row, which may be a book that was sent back.
      const total = Number(h.totalPaid) || 0, back = Number(h.webRefundCAD) || 0;
      o.recorded = roundCents(o.recorded + (Number(h.taxPaid) || 0) * (back > 0 && total + back > 0 ? total / (total + back) : 1));
      o.country ||= h.shipCountry ? resolveCountryCode(h.shipCountry) || 'other' : '';
      o.num ||= h.num || '';
      if (h.voided) return;
      const fx = saleCadAmounts(h, cur, rates);
      o.live = true;
      o.date ||= String(h.date || '').slice(0, 10);
      o.noRate ||= fx.missing;
      o.value = roundCents(o.value + fx.merchandiseCad + fx.shippingCad);
      o.qty += Number(h.qty ?? 1) || 0;
      if (!o.titles.includes(book.title)) o.titles.push(book.title);
      o.paidIn ||= String(h.payment?.currency || cur).toUpperCase();
      const inv = h.consignmentLink && h.invoiceId ? invoices.get(h.invoiceId) : null;
      if (isLiveInvoice(inv) && Number(inv.tax) > 0) o.invoiced = true;
    });
  }
  const out = [...orders.values()].filter((o) => o.live && o.value !== 0).map((o) => {
    const abroad = o.country ? o.country !== 'CA' : o.paidIn !== 'CAD';
    return { ...o, recorded: abroad ? 0 : o.recorded, group: abroad ? 'abroad' : groupOf(o.chan) };
  });
  for (const inc of taxCenter?.businessIncome || []) {
    if (!inc || inc.voided) continue;
    const cad = String(inc.currency || 'CAD').toUpperCase() === 'CAD';
    const rate = cad ? 1 : Number(rates[`${String(inc.currency).toUpperCase()}_CAD`]) || 0;
    out.push({ key: `income:${inc.id}`, date: String(inc.date || '').slice(0, 10), num: '', titles: [inc.desc || 'Other income'], qty: 0, value: roundCents((Number(inc.amount) || 0) * rate), recorded: 0, group: 'income', noRate: !rate });
  }
  return out;
}

/** Tax billed on invoices, by the day of the invoice, in CAD. */
export function invoiceTaxOf(/** @type {{ books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, rates?: Record<string, any>, skip?: (...args: any[]) => any }} */ { books, states, rates = {}, skip = () => false }) {
  const out = [];
  for (const [bookId, book] of Object.entries(books)) {
    if (!book || skip(bookId, book)) continue;
    for (const inv of states[bookId]?.invoices || []) {
      if (!isLiveInvoice(inv) || !(Number(inv.tax) > 0)) continue;
      const cur = String(inv.currencyCode || getBookCurrencyCode({ currency: inv.currency })).toUpperCase();
      // Canadian tax is billed in Canadian dollars; a tax on a euro invoice is somebody else's.
      if (cur !== 'CAD') continue;
      out.push({ key: `invoice:${inv.id}`, date: String(inv.date || '').slice(0, 10), num: inv.num || '', titles: [`Invoice ${inv.num || ''}`.trim()], value: 0, tax: roundCents(Number(inv.tax)) });
    }
  }
  return out;
}

/**
 * Tax on one sale with none on record, by how that kind of sale is priced:
 * `in` the 5% is in the price, `on` it was added on top, `none` no tax.
 */
export function taxOnSale(sale, how) {
  if (sale.group === 'abroad' || sale.group === 'income') return { net: sale.value, tax: 0 };
  if (sale.recorded > 0) return { net: sale.value, tax: sale.recorded };
  if (sale.invoiced || how === 'none' || how === 'own') return { net: sale.value, tax: 0 };
  if (how === 'on') return { net: sale.value, tax: roundCents(sale.value * BOOK_RATE) };
  const tax = roundCents((sale.value * BOOK_RATE) / (1 + BOOK_RATE));
  return { net: roundCents(sale.value - tax), tax };
}

// Costs that never carry GST/HST, so the fill-in list doesn't ask about them.
const NO_GST = new Set(['Sales Processing Fees', 'Artist Royalties']);
const notABill = (e) => !!(e.simulated || e.comp || e.gratuity || e.inventoryAdjustment || e.affectsCashFlow === false);

/** The GST/HST one expense gives back, in CAD, and whether the app still has to ask. `e._cat` is its category. */
export function costTax(e) {
  const paidIn = String(e.origCurrency || e.currency || 'CAD').toUpperCase();
  const paid = Number(e.origAmount ?? e.amount) || 0;
  const cad = e.baseAmount != null ? Number(e.baseAmount) || 0 : paidIn === 'CAD' ? paid : 0;
  const read = e.gst != null ? Number(e.gst) : paidIn === 'CAD' && Number(e.tax) > 0 ? Number(e.tax) : null;
  const ask = read == null && paidIn === 'CAD' && cad > 0 && !NO_GST.has(e._cat) && !e.receiptExempt && !String(e.ref || '').startsWith('stripe-');
  if (!read || !paid || !cad) return { cad, gst: read ?? null, claim: 0, ask };
  const share = Math.min(1, Math.abs(read / paid));
  return { cad, gst: read, claim: roundCents(cad * share * deductibleRate(e._cat)), ask: false };
}

/** What 13% inside a total comes to: a suggestion for a receipt whose tax was never written down. */
export const suggestedGst = (amount) => roundCents((Number(amount) * ONTARIO_HST) / (1 + ONTARIO_HST));

/** The whole return for `period`. `settings` is TAX_CENTER.gst; `expenses` are allCanonicalExpenses(). */
export function buildReturn(/** @type {{ sales?: any, invoices?: any, expenses?: import('../types/ledger').ExpenseRow[], period?: any, settings?: Record<string, any> }} */ { sales, invoices, expenses, period, settings = {} }) {
  const from = settings.since && settings.since > period.from ? settings.since : period.from;
  const inside = (row) => { const day = String(row.date || '').slice(0, 10); return day >= from && day <= period.to; };
  const groups = new Map();
  const groupFor = (id) => { if (!groups.has(id)) groups.set(id, { id, name: GROUP_NAMES[id], how: settings.how?.[id] || 'in', net: 0, tax: 0, guessed: 0, rows: [] }); return groups.get(id); };
  for (const sale of sales) {
    if (!inside(sale)) continue;
    const g = groupFor(sale.group);
    const { net, tax } = taxOnSale(sale, g.how);
    g.net = roundCents(g.net + net);
    g.tax = roundCents(g.tax + tax);
    if (!sale.recorded && !sale.invoiced && !['abroad', 'income'].includes(sale.group)) g.guessed += 1;
    g.rows.push({ ...sale, net, tax });
  }
  for (const g of groups.values()) {
    if (g.how !== 'own' || !g.guessed) continue;
    const own = Number(settings.own?.[`${period.id}|${g.id}`]) || 0;
    g.own = own;
    g.tax = roundCents(g.tax + own);
    g.net = roundCents(g.net - own);
  }
  const billed = invoices.filter(inside);
  if (billed.length) {
    groups.set('invoices', { id: 'invoices', name: 'Tax on your invoices', how: 'in', net: 0, guessed: 0, tax: roundCents(billed.reduce((n, i) => n + i.tax, 0)), rows: billed.map((i) => ({ ...i, net: 0 })) });
  }
  const order = ['website', 'person', 'shops', 'other', 'invoices', 'income', 'abroad'];
  const list = order.map((id) => groups.get(id)).filter(Boolean);
  list.forEach((g) => g.rows.sort((a, b) => b.date.localeCompare(a.date)));

  const costs = expenses.filter((e) => inside(e) && !notABill(e)).map((e) => ({ e, ...costTax(e) }));
  const claimed = costs.filter((c) => c.claim).sort((a, b) => String(b.e.date).localeCompare(String(a.e.date)));
  const missing = costs.filter((c) => c.ask).sort((a, b) => b.cad - a.cad);
  const sum = (rows, key) => roundCents(rows.reduce((n, r) => n + r[key], 0));
  const l101 = sum(list, 'net'), l103 = sum(list, 'tax'), l106 = sum(claimed, 'claim');
  return {
    period, from, groups: list, claimed, missing, l101, l103, l106, l109: roundCents(l103 - l106),
    noRate: list.reduce((n, g) => n + g.rows.filter((r) => r.noRate).length, 0),
  };
}

const quarterOf = (day) => Number(day.slice(0, 4)) * 4 + Math.floor((Number(day.slice(5, 7)) - 1) / 3);

/**
 * How near an unregistered shop is to having to register: over $30,000 of
 * sales, at home and abroad, in one calendar quarter or in four in a row.
 * Looks back a year, so a run that ended last quarter isn't missed.
 */
export function smallSupplier(sales, today) {
  const now = quarterOf(today);
  const perQuarter = new Map();
  for (const s of sales) {
    if (s.group === 'income' || !/^\d{4}-\d{2}/.test(s.date) || s.date > today) continue;
    const q = quarterOf(s.date);
    perQuarter.set(q, roundCents((perQuarter.get(q) || 0) + s.value));
  }
  const four = (end) => roundCents([0, 1, 2, 3].reduce((n, i) => n + (perQuarter.get(end - i) || 0), 0));
  const quarters = [3, 2, 1, 0].map((i) => {
    const q = now - i, year = Math.floor(q / 4), first = (q % 4) * 3 + 1;
    return { label: `${monthName(first).slice(0, 3)} to ${monthName(first + 2).slice(0, 3)} ${year}`, total: perQuarter.get(q) || 0 };
  });
  const total = four(now);
  const over = [3, 2, 1, 0].some((i) => four(now - i) > REGISTER_AT || (perQuarter.get(now - i) || 0) > REGISTER_AT);
  return { total, quarters, over, left: roundCents(Math.max(0, REGISTER_AT - total)) };
}

/** Rows of the spreadsheet: the lines first, then everything behind them. */
export function returnCsvRows(r) {
  const n = (v) => v.toFixed(2);
  return [
    ['GST/HST return', r.period.label], ['From', r.from], ['To', r.period.to], [],
    ['Line', 'What it is', 'Amount (CAD)'],
    ['101', 'Sales', n(r.l101)], ['103', 'Tax you collected', n(r.l103)], ['106', 'Tax you paid', n(r.l106)], ['109', r.l109 < 0 ? 'You get back' : 'To pay', n(r.l109)], [],
    ['Sales', 'Date', 'Order', 'What', 'Sales without tax (CAD)', 'Tax (CAD)'],
    ...r.groups.flatMap((g) => [...g.rows.map((s) => [g.name, s.date, s.num, s.titles.join(', '), n(s.net), n(s.tax)]), ...(g.own ? [[g.name, '', '', 'Tax you typed in', n(-g.own), n(g.own)]] : [])]), [],
    ['Costs', 'Date', 'Category', 'What', 'Paid (CAD)', 'GST/HST you get back (CAD)'],
    ...r.claimed.map((c) => ['With tax', c.e.date, c.e._cat, c.e.desc, n(c.cad), n(c.claim)]),
    ...r.missing.map((c) => ['No tax filled in', c.e.date, c.e._cat, c.e.desc, n(c.cad), '']),
  ];
}
