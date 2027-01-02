// Money in: what you are owed and by whom, what came in each day of a month, and where each sale's money is on its way to the
// bank. The sums are in lib/money-figures.js; reminding, billing and opening an invoice are the invoice screens' own.
import { switchBook, switchTab } from '../core/navigation.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { screens } from '../core/screens.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { localDayPlus, today } from '../lib/calendar-day.js';
import { cameInEachDay, saleTracks, sumsOf, whoOwes } from '../lib/money-figures.js';
import { getBookCurrencyCode, salePayment } from '../lib/money.js';
import { saleCadAmounts } from '../lib/sale-fx.js';
import { M, bankReady } from './money-state.js';
import { act, bookCoverHtml, btn, esc, longDate, many, money, moneys, monthBefore, monthPicker, monthShown, row, shortDate, square, tallBars, titleOf } from './money-parts.js';
import { artists, codeOf, codeOn, invoices, shops, titles } from './money-sums.js';
import { remindInvoiceFromList } from './payment-reminders.js';

const MOST = 6, TRACKS = 6, BACK = 45;
/** @type {any[]} */
let owing = [];
export const readOwing = () => (owing = whoOwes({ shops: shops(), invoices: invoices(), artists: artists(), codeOf, codeOn, today: today(), books: titles() }));

function owedTile() {
  const owed = sumsOf(owing), late = sumsOf(owing, 'late'), books = [...new Set(owing.flatMap((r) => r.books))].slice(0, 3);
  if (!owing.length) return '<section class="mp-tile is-mint mp-owed"><h3>Owed to you</h3><p class="mp-big">Nothing</p><p>Every bill is paid.</p></section>';
  const [first, ...others] = Object.entries(owed).sort((a, b) => b[1] - a[1]).map(([code, n]) => money(n, code));
  return `<section class="mp-tile is-apricot mp-owed"><h3>Owed to you</h3><div class="mp-fan" aria-hidden="true">${books.map((id) => bookCoverHtml(id, 'large')).join('')}</div>
    <p class="mp-big">${esc(first)}</p>${others.length ? `<p class="mp-mid">${esc(others.join(' and '))}</p>` : ''}<p>${Object.keys(late).length ? `${esc(moneys(late))} of it is late` : 'None of it is late'}</p></section>`;
}

function cameInTile() {
  const inMonth = (/** @type {string} */ v) => cameInEachDay({ books: BOOKS, states, rates: _fxRateCache, currencyOf: getBookCurrencyCode }, v);
  const month = monthShown((v) => inMonth(v).sales > 0), m = inMonth(month), than = monthBefore(month, m.total, (v) => inMonth(v).total), most = Math.max(1, ...m.days.map((d) => d.amount));
  const last = m.days[m.days.length - 1];
  return `<section class="mp-tile"><div class="mp-head"><h3>Came in</h3>${monthPicker(month)}</div><p class="mp-big">${esc(money(m.total))}</p><p class="mp-small">${esc([m.sales ? many(m.sales, 'sale') : 'No sales in this month', than].filter(Boolean).join(', '))}</p>
    ${tallBars(m.days.map((d) => ({ part: d.amount / most * 100, tip: `${longDate(d.date)}: ${d.sales ? `${money(d.amount)}, ${many(d.sales, 'sale')}` : 'nothing'}` })), `Sales for each day, ${money(m.total)} in all`)}
    <p class="mp-ends"><span>${shortDate(m.days[0].date)}</span><span>${shortDate(last.date)}</span></p></section>`;
}

/** What one debt is about. */
function why(/** @type {any} */ r) {
  const number = r.invoice?.num ? `invoice ${r.invoice.num}` : '';
  if (r.daysLate) return [`${many(r.daysLate, 'day')} late`, number].filter(Boolean).join(', ');
  if (r.kind === 'artist') return 'Took payment for your sales';
  const on = r.books.length > 1 ? many(r.books.length, 'book') : titleOf(r.books[0]);
  return [r.due ? `Due ${shortDate(r.due)}` : number ? '' : 'Not billed yet', number || on].filter(Boolean).join(', ');
}
function owingRow(/** @type {any} */ r, /** @type {number} */ i) {
  const first = owing.findIndex((x) => x.daysLate && x.invoice) === i;
  const remind = r.daysLate && r.invoice ? btn('Remind', act('remind', String(r.invoice.id)), `sm${first ? ' gold' : ''}`, `id="inv-chase-${esc(r.invoice.id)}"${M.busy ? ' disabled' : ''}`) : '';
  return row({ pic: `<span class="mp-pic">${bookCoverHtml(r.books[0], 'small')}</span>`, name: r.name, line: why(r), end: moneys(r.owed), more: remind, cls: r.daysLate ? 'is-late' : '', does: act('owing', r.key) });
}
function owingTile() {
  const some = M.all ? owing : owing.slice(0, MOST);
  return `<section class="mp-tile"><div class="mp-head"><h3>Who owes you</h3>${btn('New invoice', act('newInvoice'), 'sm')}</div>
    ${owing.length ? `<ul class="mp-list">${some.map(owingRow).join('')}</ul>${owing.length > some.length ? `<button type="button" class="mp-link" ${act('all')}>See all ${owing.length}</button>` : ''}` : `<div class="mp-empty">${square('check', 'mint')}<p>Nobody owes you anything</p></div>`}</section>`;
}

/** What the customer paid, in their own money where the sale kept it. */
function saleSum(/** @type {any} */ h, /** @type {string} */ code) {
  const pay = salePayment(h);
  return pay && Number(pay.amount) > 0 ? { amount: Number(pay.amount), currency: String(pay.currency) } : { amount: saleCadAmounts(h, code).merchandise, currency: code };
}

/** Sales paid by card and not at the bank yet, and the payments that arrived. */
function tracks() {
  const lines = M.hand ? M.hand.lines().filter((/** @type {any} */ l) => !l.out && l.place === 'done' && (l.as === 'payout' || l.as === 'consignment')) : [], from = localDayPlus(-BACK);
  const last = lines.filter((/** @type {any} */ l) => l.as === 'payout').reduce((/** @type {string} */ d, /** @type {any} */ l) => (l.date > d ? l.date : d), ''), since = [last, localDayPlus(-14)].sort().pop() || '';
  const paid = titles().flatMap((b) => (states[b.id].hist || []).filter((h) => h && !h.voided && String(h.sheetsId || '').startsWith('stripe-') && String(h.date) > since).map((h) => ({ id: `sale:${b.id}:${h.sheetsId}`, book: b.id, name: b.title, date: String(h.date), ...saleSum(h, codeOf(b.id)), paid: true })));
  return saleTracks([...paid, ...lines.filter((/** @type {any} */ l) => l.date >= from).map((/** @type {any} */ l) => ({ id: `line:${l.id}`, book: '', name: l.with || l.name, date: l.date, amount: l.amount, currency: l.currency, inBank: true }))], TRACKS);
}
const dots = (/** @type {number} */ step) => `<span class="mp-dots is-${step}" aria-hidden="true"><i></i><i></i><i></i></span>`;
function tracksTile() {
  bankReady();
  const list = tracks();
  return `<section class="mp-tile${list.length ? '' : ' is-slim'}"><div class="mp-head"><h3>From sale to bank</h3><span class="mp-small">Sold, paid, in the bank</span></div>
    ${list.length ? `<ul class="mp-list">${list.map((s) => row({ pic: s.book ? `<span class="mp-pic">${bookCoverHtml(s.book, 'small')}</span>` : square('bank', 'mint'), name: s.name, line: s.step === 3 ? `Arrived ${shortDate(s.date)}` : `Sold ${shortDate(s.date)}, on its way`, end: money(s.amount, s.currency), more: dots(s.step) })).join('')}</ul>`
      : `<div class="mp-empty">${square('bank', 'sky')}<p>${M.asking ? 'Looking at your bank lines' : 'Card sales and bank deposits of the last weeks show here'}</p></div>`}</section>`;
}

export function inHtml() {
  readOwing();
  return `<div class="mp-grid is-in">${owedTile()}${cameInTile()}</div><div class="mp-grid is-half">${owingTile()}${tracksTile()}</div>`;
}

/** @type {Record<string, (...args: any[]) => any>} */
export const IN_SAVES = { remind: (id) => remindInvoiceFromList(id) };
/** @type {Record<string, (...args: any[]) => any>} */
export const IN_LOOKS = {
  owing(key) {
    const r = owing.find((x) => x.key === key);
    if (!r) return;
    if (r.invoice) screens.viewInvoice(r.invoice.id);
    else if (r.kind === 'artist') switchBook(r.books[0]);
    else switchTab('consignment');
  },
  newInvoice() {
    if (activeBook === 'all') { switchTab('consignment'); return; }
    screens.openCreateInvoice();
  },
};
