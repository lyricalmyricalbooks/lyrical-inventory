// Money out: what a month cost and on what, the costs with no receipt, what to pay next, and every cost of every book and the
// press in one list. A cost is changed where it is kept: the expense ledger, or its book's own Expenses page.
import { _fxRateCache } from '../core/exchange-rates.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { BOOKS, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { costInCad, costsWithoutReceipt, payNext, spentIn, sumsOf } from '../lib/money-figures.js';
import { amountOnDate, nextRecurringDate } from '../lib/recurring.js';
import { openMoneyRecord } from './money-links.js';
import { M } from './money-state.js';
import { act, bookCoverHtml, btn, esc, longDate, many, money, moneys, monthPicker, row, sheetHtml, shortDate, square, titleOf } from './money-parts.js';
import { artists, titles } from './money-sums.js';
import { receipts } from './receipts-door.js';
import { taxCentre } from './taxcentre-door.js';

const TONES = ['apricot', 'mint', 'sky', 'lilac', 'other', 'pale'];
/** Every cost that counts: the press's own and each real book's. */
export const costsNow = () => allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => !e._bookId || (BOOKS[e._bookId] && !isTestBookId(e._bookId)));
const sumOf = (/** @type {any} */ e) => money(Number(e.amount) || 0, String(e.currency || 'CAD').toUpperCase());
const nameOf = (/** @type {any} */ e) => e.vendor || e.desc || 'A cost';

function spentTile(/** @type {any[]} */ costs) {
  const s = spentIn(costs, M.month, _fxRateCache);
  return `<section class="mp-tile"><div class="mp-head"><h3>Spent</h3>${monthPicker()}</div><p class="mp-big">${esc(money(s.total))}</p>
    ${s.kinds.length ? `<div class="mp-split" aria-hidden="true">${s.kinds.map((k, i) => `<i class="is-${TONES[i]}" style="--w:${Math.max(3, k.part).toFixed(1)}" title="${esc(k.name)}"></i>`).join('')}</div>
    <ul class="mp-kinds">${s.kinds.map((k, i) => `<li><i class="is-${TONES[i]}" aria-hidden="true"></i><span>${esc(k.name)}</span><b>${esc(money(k.amount))}</b></li>`).join('')}</ul>` : '<p>No costs in this month yet.</p>'}
    ${s.unknown ? `<p class="mp-small">${many(s.unknown, 'cost')} in another currency ${s.unknown === 1 ? 'waits' : 'wait'} for that day’s rate.</p>` : ''}</section>`;
}

function missingTile(/** @type {any[]} */ costs) {
  const list = costsWithoutReceipt(costs);
  if (!list.length) return '<section class="mp-tile is-mint mp-missing"><h3>Receipts missing</h3><p class="mp-big">None</p><p>Every cost has one.</p></section>';
  const cad = list.reduce((n, e) => n + (costInCad(e, _fxRateCache) || 0), 0);
  return `<section class="mp-tile is-apricot mp-missing"><h3>Receipts missing</h3><div class="mp-two" aria-hidden="true"><i></i><i></i></div><div class="mp-head is-end"><div><p class="mp-big">${list.length}</p><p>${esc(money(cad))} of costs</p></div>${btn('Find them', act('findReceipts'), 'mp-white sm')}</div></section>`;
}

function nextTile() {
  const subs = (TAX_CENTER.recurring || []).filter((/** @type {any} */ s) => s && !s.paused).map((/** @type {any} */ s) => { const date = nextRecurringDate(s) || ''; return { id: String(s.id), name: s.desc || 'A bill', date, amount: date ? Number(amountOnDate(s, date)) || 0 : 0, currency: String(s.currency || 'CAD').toUpperCase() }; });
  const list = payNext({ artists: artists(), subscriptions: subs, today: today() }), waiting = (TAX_CENTER.pendingExpenses || []).length;
  const sum = sumsOf(list.map((x) => ({ owed: { [x.currency]: x.amount } })));
  return `<section class="mp-tile is-ink mp-pay"><h3>To pay next</h3>${list.length ? `<ul class="mp-list">${list.slice(0, 4).map((x) => row({ name: x.name, line: x.kind === 'artist' ? `Share of ${titleOf(x.id)}` : longDate(x.date), end: money(x.amount, x.currency), does: act('pay', x.kind, x.id) })).join('')}</ul><div><p class="mp-mid">${esc(moneys(sum))}</p><p class="mp-small">${[list.length > 4 ? `${list.length} in all` : 'In the next month', waiting ? `${many(waiting, 'bill')} still waiting for a price` : ''].filter(Boolean).join(', ')}</p></div>` : `<p class="mp-mid">Nothing</p><p class="mp-small">${waiting ? `${many(waiting, 'bill')} still waiting for a price` : 'No artist’s share or bill in the next month.'}</p>`}</section>`;
}

function costRow(/** @type {any} */ e) {
  const none = costsWithoutReceipt([e]).length > 0, where = e._bookId ? 'bookExpense' : 'businessExpense';
  return `<li class="mp-cost"><button type="button" class="mp-row-press" ${act('cost', e._bookId || '', String(e.id))}>${sheetHtml(!none)}<span class="mp-row-txt"><b>${esc(nameOf(e))}</b><small>${shortDate(e.date)}</small></span><span class="mp-kind">${esc(e._cat)}</span>
    <span class="mp-for">${e._bookId ? `${bookCoverHtml(e._bookId, 'chip')}<span>${esc(titleOf(e._bookId))}</span>` : '<span>The press</span>'}</span></button>
    ${none ? `<button type="button" class="mp-link" ${act('addReceipt', where, e._bookId || '', String(e.id))} aria-label="Add a receipt to ${esc(nameOf(e))}">Add receipt</button>` : '<span class="mp-has">Receipt kept</span>'}<span class="mp-sum">${esc(sumOf(e))}</span></li>`;
}

function costsTile(/** @type {any[]} */ costs) {
  const mine = costs.filter((e) => (M.book === 'press' ? !e._bookId : !M.book || e._bookId === M.book)).filter((e) => !M.noReceipt || costsWithoutReceipt([e]).length).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const some = mine.slice(0, M.most);
  return `<section class="mp-tile"><div class="mp-head"><h3>Every cost</h3><div class="mp-tools"><select aria-label="Whose costs" ${on.change('moneyPress', 'whose', now('value'))}><option value="">Every book and the press</option><option value="press"${M.book === 'press' ? ' selected' : ''}>The press</option>${titles().map((b) => `<option value="${esc(b.id)}"${M.book === b.id ? ' selected' : ''}>${esc(b.title)}</option>`).join('')}</select>
    <button type="button" class="btn sm" aria-pressed="${!!M.noReceipt}" ${act('noReceipt')}>No receipt</button>${M.book && M.book !== 'press' ? btn('Its own page', act('bookCosts', M.book), 'sm') : ''}${btn('Add a cost', act('addCost'), 'gold sm')}</div></div>
    ${some.length ? `<ul class="mp-list">${some.map(costRow).join('')}</ul>${mine.length > some.length ? `<button type="button" class="mp-link" ${act('more')}>Show more of the ${mine.length}</button>` : ''}` : `<div class="mp-empty">${square('receipt-doc', 'lilac')}<p>${M.noReceipt ? 'Every cost here has its receipt' : 'No costs here yet'}</p></div>`}</section>`;
}

export function outHtml() {
  const costs = costsNow();
  return `<div class="mp-grid is-out">${spentTile(costs)}${missingTile(costs)}${nextTile()}</div>${costsTile(costs)}`;
}

/** @type {Record<string, (...args: any[]) => any>} */
export const OUT_LOOKS = {
  cost(bookId, id) { void openMoneyRecord(bookId ? { to: 'bookExpense', book: bookId, id } : { to: 'ledger', src: 'businessExpense', id }); },
  addReceipt(kind, bookId, id) { void receipts.call('attachReceiptToExpenseRow', kind, bookId, id); },
  findReceipts() {
    switchTab('receipts');
    void Promise.resolve(taxCentre.call('switchReceiptsSubTab', 'email-import')).then(() => receipts.call('switchEmailImportTab', 'gmail'));
  },
  pay(kind, id) { if (kind === 'artist') switchBook(id); else void taxCentre.call('openRecurringEditor', id); },
  whose(id) { M.book = id; M.most = 12; },
  noReceipt() { M.noReceipt = !M.noReceipt; M.most = 12; },
  bookCosts(id) { switchBook(id); switchTab('expenses'); },
  addCost() { void receipts.call('openBatchExpenseModal', M.book && M.book !== 'press' ? M.book : 'business'); },
  more() { M.most += 30; },
};
