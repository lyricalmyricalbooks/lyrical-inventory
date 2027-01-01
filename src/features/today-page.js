// Today: what has sold so far, what is waiting to be sent to the cloud, and what bookshops owe.
import { lastSavedHashes } from '../core/cloud-copy.js';
import { taxDatesFeature } from '../core/lazy-screens.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { syncQueue } from '../core/waiting-changes.js';
import { renderTodayBento } from './bento.js';
import { renderBookChips } from './book-menu.js';
import { fairTotalsText } from './pos.js';
import { renderFairSyncPill } from './sync-status.js';
import { renderOrders } from './website-orders.js';
import { callList, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { moneyTotalText, storesOwedTotals } from '../lib/money-totals.js';
import { getBookCurrencyCode } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { copiesOnHand, salesForDay, unsentSalesForDay } from '../lib/today-summary.js';

// Fills in the date and the waiting-orders count. The count is read from the
// Website orders panel's own "Ready to apply" figure so the two never disagree;
// the To-do card's count is a .todo-nav-badge, kept current by updateTodoBadge.
// "Sold today · all books" on the phone home. Same rule as the Dashboard
// (see lib/today-summary.js), so it agrees with History for the day.
export function renderTodaySoFar() {
  const sum = $('today-sold-sum');
  if (!sum) return;
  const books = Object.keys(BOOKS).filter((id) => !isTestBook(BOOKS[id])).map((id) => ({ id, currency: getBookCurrencyCode(BOOKS[id]), hist: states[id]?.hist }));
  const day = salesForDay(books, today());
  // Three figures on the slip (sales, books, money taken), zeros included, so
  // the day's numbers fill in where you expect them. The sentence is kept as
  // the accessible name, which is what a screen reader reads out.
  const said = day.sales
    ? `${day.sales} ${day.sales === 1 ? 'sale' : 'sales'} · ${day.units} ${day.units === 1 ? 'book' : 'books'} · ${fairTotalsText(day.totals)}`
    : 'No sales yet today';
  const figs = [[day.sales, day.sales === 1 ? 'sale' : 'sales'], [day.units, day.units === 1 ? 'book' : 'books'], [day.sales ? fairTotalsText(day.totals) : '—', 'taken']];
  draw(sum, figs.map(([v, label]) => `<span class="today-sold-fig"><b>${escapeHtml(String(v))}</b><span>${label}</span></span>`).join(''));
  sum.setAttribute('aria-label', said);
  renderFairSyncPill();
}

// The books with a change still waiting to upload, each with its ledger as the
// cloud last confirmed it (lastSavedHashes). Parsed once per saved copy.
const _savedHistCache = new Map();

function todayUnsentBooks(books) {
  const waiting = new Set(syncQueue.map((item) => item.bookId));
  return books.filter((b) => waiting.has(b.id)).map((b) => {
    const json = lastSavedHashes[b.id];
    if (!json) return { ...b, savedHist: [] };
    let hit = _savedHistCache.get(b.id);
    if (!hit || hit.json !== json) {
      let hist = [];
      try { hist = JSON.parse(json).hist || []; } catch (_) { /* unreadable: treat every row as unsent */ }
      hit = { json, hist };
      _savedHistCache.set(b.id, hit);
    }
    return { ...b, savedHist: hit.hist };
  });
}

// The phone Today's ledger: four figures across every book, each a way in to
// the screen that explains it. Money is summed per currency, never across.
// What the stores owe across every real book, per currency ("CA$366 + €40"),
// and how many store accounts that is. Today's ledger and the phone's All
// Books strip both show it.
export function storesOwedSummary() {
  const owing = [];
  const books = Object.entries(states)
    .filter(([bid]) => BOOKS[bid] && !isTestBook(BOOKS[bid]))
    .map(([bid, s]) => {
      if ((s.stores || []).some(st => (Number(st?.amountOwed) || 0) > 0.004)) owing.push(bid);
      return { stores: s.stores, currency: getBookCurrencyCode(BOOKS[bid]) };
    });
  const totals = storesOwedTotals(books);
  return { text: moneyTotalText(totals.byCurrency, '', { whole: true }), storesOwing: totals.count, books: owing };
}

export function renderTodayLedger() {
  const el = $('today-ledger');
  if (!el) return;
  const books = Object.keys(BOOKS).filter((id) => !isTestBook(BOOKS[id])).map((id) => ({ id, currency: getBookCurrencyCode(BOOKS[id]), hist: states[id]?.hist }));
  const day = salesForDay(books, today());
  const stock = copiesOnHand(books, states);
  const titles = Object.values(BOOKS).filter((b) => !isTestBook(b)).length;
  const { text: owed, storesOwing, books: owingBooks } = storesOwedSummary();
  // One book owing: straight to its stores. Several: the all-books view, which
  // lists every store that owes.
  const owedGo = owingBooks.length === 1
    ? [['switchBook', String(owingBooks[0])], ['switchTab', 'consignment']]
    : owingBooks.length ? ['switchBook', 'all'] : ['switchTab', 'consignment'];
  const unsent = unsentSalesForDay(todayUnsentBooks(books), today()).sales;
  const soldSub = unsent
    ? `${unsent} ${unsent === 1 ? 'sale' : 'sales'} waiting to upload`
    : day.sales ? `${day.sales} ${day.sales === 1 ? 'sale' : 'sales'}` : 'No sales yet';
  const figs = [
    { label: 'Sold today', value: String(day.units), sub: soldSub, tab: 'history', tone: unsent ? 'waiting' : '' },
    { label: 'Taken', value: day.sales ? fairTotalsText(day.totals) : '—', sub: 'Cash and card', tab: 'history' },
    { label: 'On hand', value: String(stock), sub: `Across ${titles} ${titles === 1 ? 'title' : 'titles'}`, tab: 'dashboard' },
    { label: 'Stores owe', value: owed || '—', sub: storesOwing ? `From ${storesOwing} ${storesOwing === 1 ? 'store' : 'stores'}` : 'Nothing owed', go: owedGo, tone: owed ? 'owed' : '' },
  ];
  draw(el, figs.map((f) => `<button type="button" class="ledger-fig${f.tone ? ` is-${f.tone}` : ''}" ${on.click(...callList(f.go || ['switchTab', f.tab]))}>
    <span class="ledger-label">${f.label}</span><span class="ledger-value tnum">${escapeHtml(f.value)}</span><span class="ledger-sub">${escapeHtml(f.sub)}</span></button>`).join(''));
  renderTodayBento({ books, stock, stockOf: (id) => states[id]?.stock, titles, owed, storesOwing, owingBooks, totalsText: fairTotalsText });
}

export function renderTodayHub() {
  renderTodaySoFar();
  renderTodayLedger();
  renderBookChips($('today-books'));
  taxDatesFeature.module()?.renderTodayTax();
  if (activeBook !== 'all') renderOrders();
  const raw = activeBook === 'all' ? '' : document.querySelector('#web-orders-status .web-stat-value')?.textContent?.trim() ?? '';
  const waiting = Number.parseInt(raw, 10);
  const count = $('today-orders-count');
  const sub = $('today-orders-sub');
  const has = Number.isFinite(waiting) && waiting > 0;
  if (count) { count.hidden = !has; count.textContent = has ? (waiting > 99 ? '99+' : String(waiting)) : ''; }
  if (sub) sub.textContent = has ? `${waiting} ready to apply` : activeBook === 'all' ? 'Choose a book to review' : 'Review website orders';
}
