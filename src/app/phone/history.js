// Every sale, a day at a time, across all the books: one row for one customer, however many books they took.
import { BOOKS, states } from '../../core/store.js';
import { today, localDayPlus } from '../../lib/calendar-day.js';
import { on } from '../../lib/actions.js';
import { eventTime, methodLabel, saleMethod } from '../../lib/fair-mode.js';
import { getBookCurrencyCode, salePayment } from '../../lib/money.js';
import { fairVoidSale } from '../../features/pos.js';
import { S, btn, chips, clock, coverOf, esc, list, longDate, many, money, moneys, note, pageTop, row, sec, tool, weekday, sheet } from './kit.js';
import { titles } from './shelf.js';

/**
 * @typedef {{ key: string, num: string, chan: string, date: string, at: number, how: string, lines: { bookId: string, qty: number, amount: number, cur: string }[], totals: Record<string, number>, voided: boolean, free: boolean, who: string }} Sale
 */
const CHANNEL = { 'Book Fair': 'At the table', Consignment: 'A bookshop', Website: 'The website', Gratuity: 'Gift' };
const nameOf = (/** @type {string} */ chan) => CHANNEL[chan] || chan || 'A sale';

/** @param {(row: any) => boolean} wanted @returns {Sale[]} newest first */
export function salesWhere(wanted) {
  /** @type {Map<string, Sale>} */
  const by = new Map();
  for (const { id } of titles()) {
    const code = getBookCurrencyCode(BOOKS[id]);
    (states[id].hist || []).forEach((h, i) => {
      if (!h || !wanted(h)) return;
      const key = h.num ? `${h.chan}|${h.num}|${h.date}` : `row|${id}|${i}`;
      let sale = by.get(key);
      if (!sale) { sale = { key, num: String(h.num || ''), chan: h.chan || '', date: String(h.date || ''), at: 0, how: '', lines: [], totals: {}, voided: true, free: true, who: String(h.shipName || '') }; by.set(key, sale); }
      const qty = Number(h.qty) || 0, paid = h.chan === 'Book Fair' ? salePayment(h) : null;
      const took = !!paid?.currency && Number(paid.amount) > 0;
      const amount = took ? Number(paid.amount) : qty * (Number(h.price) || 0), cur = took ? paid.currency : h.cur || code;
      sale.at = Math.max(sale.at, eventTime(h.sheetsId));
      if (h.chan === 'Book Fair') sale.how = methodLabel(saleMethod(h.notes)); else if (h.chan === 'Consignment') sale.how = String(h.notes || '');
      sale.lines.push({ bookId: id, qty, amount, cur });
      if (!h.voided) { sale.voided = false; if (!h.gratuity && h.chan !== 'Gratuity') { sale.free = false; sale.totals[cur] = (sale.totals[cur] || 0) + amount; } }
    });
  }
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at);
}
/** @param {Sale} s */
const what = (s) => s.lines.map((l) => `${l.qty > 1 ? `${l.qty} × ` : ''}${BOOKS[l.bookId]?.title || 'A book'}`).join(', ');
/** @param {Sale} s @param {string} [under] in place of how it was paid and when */
export function saleRow(s, under = '') {
  const said = [s.voided ? 'Taken back' : under || s.how || nameOf(s.chan), s.at && !under ? clock(s.at) : ''].filter(Boolean).join(', ');
  const sum = s.free && !s.voided ? 'Free' : esc(moneys(s.voided ? Object.fromEntries(s.lines.map((l) => [l.cur, l.amount])) : s.totals, money(0, s.lines[0]?.cur || 'CAD')));
  return row({ t: what(s), d: said, pic: coverOf(s.lines[0].bookId, 'th'), end: s.voided ? `<s>${sum}</s>` : sum, act: sheet('sale', s.key) }).replace(/<svg class="ic g".*?<\/svg>/, '');
}

const PAGE = 40;
const KINDS = /** @type {[string, string][]} */ ([['all', 'Everything'], ['Book Fair', 'At the table'], ['Website', 'Website'], ['Consignment', 'Bookshops'], ['Gratuity', 'Gifts']]);

/** @returns {import('./kit.js').Screen} */
export function history() {
  const kind = S.pick.hist || 'all', most = Number(S.pick.histMost) || PAGE;
  const all = salesWhere((h) => kind === 'all' || h.chan === kind || (kind === 'Gratuity' && h.gratuity));
  const some = all.slice(0, most), day = today(), before = localDayPlus(-1);
  /** @type {Map<string, Sale[]>} */
  const days = new Map();
  for (const s of some) days.set(s.date, [...(days.get(s.date) || []), s]);
  const name = (/** @type {string} */ d) => (d === day ? 'Today' : d === before ? 'Yesterday' : d ? `${weekday(d)}, ${longDate(d)}` : 'No date');
  const sumOf = (/** @type {Sale[]} */ list) => { /** @type {Record<string, number>} */ const t = {}; for (const s of list) for (const [c, n] of Object.entries(s.totals)) t[c] = (t[c] || 0) + n; return moneys(t); };
  return {
    hd: pageTop('History'),
    bd: `${chips('hist', KINDS, 'all')}${[...days].map(([d, sales]) => `${sec(name(d), `<span class="sm">${esc(sumOf(sales))}</span>`)}<div class="list">${sales.map((s) => saleRow(s)).join('')}</div>`).join('') || note('No sales here yet.')}
      ${all.length > some.length ? `<div class="acts">${btn('Show older sales', on.click('showPhoneChoice', 'histMost', String(most + PAGE)), 'w')}</div>` : ''}`,
  };
}

/** @param {string} key @returns {import('./kit.js').Sheet} */
export function saleSheet(key) {
  const [chan, num, date] = key.split('|');
  const s = salesWhere((h) => (key.startsWith('row|') ? true : h.chan === chan && String(h.num) === num && h.date === date)).find((x) => x.key === key);
  if (!s) return { t: 'Sale', b: note('This sale isn’t here any more.') };
  const live = !s.voided && s.chan === 'Book Fair' && s.date === today();
  const where = tool('history', s.lines[0].bookId, s.num || BOOKS[s.lines[0].bookId]?.title || '');
  return {
    t: s.voided ? 'Taken back' : s.free ? 'Gift' : esc(moneys(s.totals, money(0, s.lines[0].cur))),
    b: `<p class="sm under">${esc([s.num, nameOf(s.chan), s.how, s.date ? `${longDate(s.date)}${s.at ? `, ${clock(s.at)}` : ''}` : ''].filter(Boolean).join(', '))}</p>
      ${list(s.lines.map((l) => row({ t: BOOKS[l.bookId]?.title || 'A book', d: l.qty > 1 ? many(l.qty, 'copy', 'copies') : '', pic: coverOf(l.bookId, 'th'), end: s.free ? '' : esc(money(l.amount, l.cur)) })))}`,
    f: live ? btn('Take it back', on.click('phoneVoidSale', s.num), 'i w') + btn('Open it', where) : btn('Open it in the book’s history', where),
  };
}
/** Asks first, in the app's own words, then puts the books back. @param {string} num */
export const takeBack = (num) => fairVoidSale(num);
