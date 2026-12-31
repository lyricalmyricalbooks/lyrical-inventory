// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, expect, test } from 'vitest';
import { copiesOnHand as copiesOnHandFn, salesForDay as salesForDayFn, unsentSalesForDay as unsentSalesForDayFn } from '../src/lib/today-summary.js';
import { PUBLISHER_ONLY_TABS } from '../src/lib/help-guide.js';
import { moreIconFor, moreIconHtml } from '../src/lib/more-icons.js';
import { storesOwedTotals, moneyTotalText } from '../src/lib/money-totals.js';
import { normalizeCurrencyCode } from '../src/lib/money.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const styles = readFileSync(path.join(__dirname, '../src/style.css'), 'utf8');
const mainJs = readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

// Run the real phone-nav block from main.js against the real markup, without
// booting the whole app (which needs Firebase).
const start = mainJs.indexOf('const MNAV_TABS');
const end = mainJs.indexOf('Object.assign(window, { openMoreSheet, closeMoreSheet });');
const block = mainJs.slice(start, end).replace(/export function/g, 'function');
// renderBookChips lives with the book switcher; the side menu only calls it.
const api = new Function('renderBookChips', 'moreIconFor', 'moreIconHtml', `${block}; return { openMoreSheet, closeMoreSheet, syncMoreNavState, refreshMoreDot };`);
let chipCalls = [];
const renderBookChips = (container, opts) => chipCalls.push({ container, opts });

let nav;
beforeEach(() => {
  document.body.innerHTML = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>')).replace(/^<body[^>]*>/, '');
  chipCalls = [];
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  nav = api(renderBookChips, moreIconFor, moreIconHtml);
});

const moreLabels = () => [...document.querySelectorAll('#more-sheet-body .snav:not([hidden]) .snav-label')].map((n) => n.textContent);

test('bottom bar has four everyday destinations plus More, with Sell raised in the middle', () => {
  const buttons = [...document.querySelectorAll('#mnav .mnav-btn')];
  expect(buttons.map((b) => b.querySelector('.mnav-label').textContent)).toEqual(['Today', 'History', 'Sell', 'Books', 'More']);
  expect(buttons[2].classList.contains('mnav-sell')).toBe(true);
});

test('More sheet lists every sidebar tool not already on the bottom bar', () => {
  nav.openMoreSheet();
  expect(document.getElementById('more-sheet').hasAttribute('open')).toBe(true);
  const labels = moreLabels();
  for (const tool of ['Dashboard', 'To-do', 'Tax Centre', 'Stripe', 'Receipts', 'Customers', 'Shipping', 'Settings', 'Manual entry', 'Expenses', 'Website orders']) {
    expect(labels).toContain(tool);
  }
  expect(labels).not.toContain('Backups');
  for (const onBar of ['Event POS', 'History']) {
    expect(labels).not.toContain(onBar);
  }
  // Cloned ids would duplicate the sidebar's (badges are looked up by id).
  expect(document.querySelectorAll('#more-sheet-body [id]').length).toBe(0);
});

test('every More tile draws a line icon from the sprite, not a letter stamp', () => {
  nav.openMoreSheet();
  const tiles = [...document.querySelectorAll('#more-sheet-body .snav')];
  expect(tiles.length).toBeGreaterThan(10);
  for (const tile of tiles) {
    const label = tile.querySelector('.snav-label').textContent;
    const href = tile.querySelector('.snav-ic use')?.getAttribute('href');
    expect(href, label).toMatch(/^#ic-[a-z]+$/);
    expect(document.querySelector(href), `${label} icon is in the sprite`).not.toBeNull();
    expect(tile.querySelector('.snav-ic').hasAttribute('data-ink'), label).toBe(false);
  }
});

test('reopening the sheet does not duplicate its contents', () => {
  nav.openMoreSheet();
  const first = moreLabels().length;
  nav.closeMoreSheet();
  nav.openMoreSheet();
  expect(moreLabels().length).toBe(first);
});

test('More lights up when the open screen lives inside it', () => {
  const more = document.getElementById('mnav-more');
  nav.syncMoreNavState('taxcenter');
  expect(more.classList.contains('active')).toBe(true);
  nav.syncMoreNavState('pos');
  expect(more.classList.contains('active')).toBe(false);
});

test('switchTab keeps the bottom bar in sync', () => {
  expect(mainJs).toMatch(/querySelectorAll\('[^']*\.mnav-btn'\)/);
  expect(mainJs).toMatch(/syncMoreNavState\(name\);/);
});

test('phone nav only replaces the pill strip for publishers', () => {
  expect(styles).toMatch(/\.pub-shell \.tab-bar\{display:none;\}/);
  expect(styles).toMatch(/\.mnav\{display:none;\}/);
});

test('Today on the bottom bar opens the Today page', () => {
  const home = document.querySelector('#mnav .mnav-btn');
  expect(home.dataset.action).toBe('nav.tab');
  expect(home.dataset.go).toBe('today');
  expect(document.getElementById('tab-today')).not.toBeNull();
  expect(mainJs).toMatch(/if \(name === 'today'\) renderTodayHub\(\);/);
});

test('Today gives selling, orders, tasks and receipt capture a real button', () => {
  const cards = [...document.querySelectorAll('#tab-today .today-card')];
  expect(cards.map((c) => c.querySelector('.today-card-name').textContent)).toEqual(['Sell', 'Log an order', 'Orders', 'To-do', 'Snap a receipt']);
  expect(cards.every((c) => c.tagName === 'BUTTON')).toBe(true);
  // The To-do count rides the same badge class the sidebar uses, so it stays live.
  expect(cards[3].querySelector('.todo-nav-badge')).not.toBeNull();
});

// Run the Today renderers from main.js against the real markup, with the app's
// own state stood in for.
function todayApi({ activeBook, renderOrders = () => {}, books = {}, states = {}, syncQueue = [], lastSavedHashes = {} }) {
  const start = mainJs.indexOf('// "Sold today · all books" on the phone home.');
  const end = mainJs.indexOf('// ── Phone "More" sheet');
  expect(start).toBeGreaterThan(-1);
  const src = mainJs.slice(start, end).replace('export function', 'function') + '; return { renderTodayHub, renderTodaySoFar };';
  const sync = [];
  const api = new Function('$', 'activeBook', 'renderOrders', 'BOOKS', 'states', 'getBookCurrencyCode', 'copiesOnHand', 'salesForDay', 'today', 'fairTotalsText', 'renderFairSyncPill', 'escapeHtml', 'isTestBook', 'fmtWhole', 'renderBookChips', 'unsentSalesForDay', 'syncQueue', 'lastSavedHashes', 'storesOwedTotals', 'moneyTotalText', 'renderTodayBento', 'taxDatesFeature', src)(
    (id) => document.getElementById(id), activeBook, renderOrders, books, states, (b) => normalizeCurrencyCode(b?.currency, 'CAD'),
    copiesOnHandFn, salesForDayFn, () => '2026-10-08', (t) => Object.entries(t).map(([c, a]) => `${c} ${a.toFixed(2)}`).join(' + '), () => sync.push(1), (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`),
    (b) => !!b?.isTest, (v, c) => `${c}${Math.round(v)}`, () => {}, unsentSalesForDayFn, syncQueue, lastSavedHashes, storesOwedTotals, moneyTotalText, () => {}, { module: () => null });
  return { ...api, sync };
}

test('Today shows the waiting-orders count from the Website orders panel', () => {
  const render = todayApi({ activeBook: 'book-a' }).renderTodayHub;
  document.querySelector('#web-orders-status .web-stat-value').textContent = '3';
  render();
  expect(document.getElementById('today-orders-count').hidden).toBe(false);
  expect(document.getElementById('today-orders-count').textContent).toBe('3');
  expect(document.getElementById('today-orders-sub').textContent).toBe('3 ready to apply');
  document.querySelector('#web-orders-status .web-stat-value').textContent = '0';
  render();
  expect(document.getElementById('today-orders-count').hidden).toBe(true);
  expect(document.getElementById('today-orders-sub').textContent).toBe('Review website orders');
});

test('authors never land on the publisher-only Today page', () => {
  expect(mainJs).toMatch(/if \(isAuthor\(\) && PUBLISHER_ONLY_TABS\.has\(name\)\) name = 'dashboard';/);
  expect(PUBLISHER_ONLY_TABS.has('today')).toBe(true);
});

test('manual entry lives under More and only one destination is announced', () => {
  nav.syncMoreNavState('manual');
  const selected = document.querySelectorAll('#mnav [aria-current="page"]');
  expect(selected).toHaveLength(1);
  expect(selected[0].textContent).toContain('More');
  // Still one tap away from Sell and from Today.
  expect(document.querySelector('#tab-pos .phone-sell-head [onclick="switchTab(\'manual\')"]')).not.toBeNull();
  expect(document.querySelector('#tab-today [data-action="nav.tab"][data-go="manual"]')).not.toBeNull();
});

test('Home in All books does not reuse another book’s order count', () => {
  const render = todayApi({ activeBook: 'all', renderOrders: () => { throw new Error('must not render a book-specific queue'); } }).renderTodayHub;
  document.querySelector('#web-orders-status .web-stat-value').textContent = '8';
  render();
  expect(document.getElementById('today-orders-count').hidden).toBe(true);
  expect(document.getElementById('today-orders-sub').textContent).toBe('Choose a book to review');
});

test('reopening a manual sale preserves its entered price; a different book gets its own price', () => {
  const start = mainJs.indexOf('function updateManualForm()');
  const end = mainJs.indexOf('// Keeps the live order-preview', start);
  let bookId = 'first';
  const make = () => new Function('$', 'getBook', 'activeBook', 'isAuthor', 'phint', mainJs.slice(start, end) + '; return updateManualForm;')((id) => document.getElementById(id), () => ({ title: bookId, listPrice: bookId === 'first' ? 20 : 30 }), bookId, () => false, () => {});
  make()();
  document.getElementById('m-price').value = '13.25';
  make()();
  expect(document.getElementById('m-price').value).toBe('13.25');
  bookId = 'second'; make()();
  expect(document.getElementById('m-price').value).toBe('30.00');
});

test('the More dot lights up as soon as a badge appears, without a screen change', async () => {
  const { observeSidebarBadges } = await import('../src/lib/phone-workspace.js');
  const observer = observeSidebarBadges(document.getElementById('pub-sidebar'), nav.refreshMoreDot);
  const dot = document.getElementById('mnav-more-dot');
  const more = document.getElementById('mnav-more');
  expect(dot.hidden).toBe(true);
  expect(more.hasAttribute('aria-label')).toBe(false);
  document.querySelector('#todo-sidebar-btn .nav-badge').hidden = false;
  await Promise.resolve();
  expect(dot.hidden).toBe(false);
  expect(more.getAttribute('aria-label')).toBe('More, something needs your attention');
  document.querySelector('#todo-sidebar-btn .nav-badge').hidden = true;
  await Promise.resolve();
  expect(dot.hidden).toBe(true);
  expect(more.hasAttribute('aria-label')).toBe(false);
  // Open Call's badge is shown through its inline style, not `hidden`.
  document.getElementById('oc-nav-badge').style.display = '';
  await Promise.resolve();
  expect(dot.hidden).toBe(false);
  observer.disconnect();
});

test('More says it is closed before it is ever opened', () => {
  expect(document.getElementById('mnav-more').getAttribute('aria-expanded')).toBe('false');
});

test('Today so far totals the day across every book and refreshes the upload pill', () => {
  const day = '2026-10-08';
  const { renderTodaySoFar, sync } = todayApi({
    activeBook: 'all',
    books: { a: {}, b: {} },
    states: {
      a: { hist: [{ num: 'S1', chan: 'In Person', qty: 2, price: 20, date: day }, { num: 'G', chan: 'Gratuity', qty: 1, price: 0, date: day, gratuity: true }] },
      b: { hist: [{ num: 'S2', chan: 'Website', qty: 1, price: 15, date: day }] },
    },
  });
  renderTodaySoFar();
  const sum = document.getElementById('today-sold-sum');
  expect(sum.getAttribute('aria-label')).toBe('2 sales · 3 books · CAD 55.00');
  expect([...sum.querySelectorAll('.today-sold-fig')].map(f => f.textContent)).toEqual(['2sales', '3books', 'CAD 55.00taken']);
  expect(sync).toHaveLength(1);
});

test('Today so far leaves the sandbox test book out', () => {
  const day = '2026-10-08';
  const { renderTodaySoFar } = todayApi({
    activeBook: 'all',
    books: { a: {}, t: { isTest: true } },
    states: {
      a: { hist: [{ num: 'S1', chan: 'In Person', qty: 1, price: 20, date: day }] },
      t: { hist: [{ num: 'T1', chan: 'In Person', qty: 1, price: 40, date: day }] },
    },
  });
  renderTodaySoFar();
  expect(document.getElementById('today-sold-sum').getAttribute('aria-label')).toBe('1 sale · 1 book · CAD 20.00');
});

test('Today so far says so when nothing has sold yet', () => {
  const { renderTodaySoFar } = todayApi({ activeBook: 'all', books: { a: {} }, states: { a: { hist: [] } } });
  renderTodaySoFar();
  const sum = document.getElementById('today-sold-sum');
  expect(sum.getAttribute('aria-label')).toBe('No sales yet today');
  expect([...sum.querySelectorAll('.today-sold-fig b')].map(f => f.textContent)).toEqual(['0', '0', '—']);
});


test('phone side menu: the top bar menu button opens it, with book chips and Today first', () => {
  window.matchMedia = (q) => ({ matches: q.includes('max-width: 768px'), media: q, addEventListener() {}, removeEventListener() {} });
  const button = document.getElementById('phone-menu-btn');
  expect(button.getAttribute('onclick')).toBe('openMoreSheet()');
  expect(button.getAttribute('aria-controls')).toBe('more-sheet');
  nav.openMoreSheet();
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(chipCalls).toHaveLength(1);
  expect(chipCalls[0].container.id).toBe('more-sheet-books');
  const labels = moreLabels();
  expect(labels[0]).toBe('Today');
  // On a computer there is no phone bar, so the menu keeps every screen.
  expect(labels).toContain('Event POS');
  expect(labels).toContain('Manual entry');
  nav.closeMoreSheet();
  expect(button.getAttribute('aria-expanded')).toBe('false');
});

test('the menu button carries the "something needs you" dot', () => {
  expect(mainJs).toMatch(/getElementById\('phone-menu-dot'\)/);
  expect(html).toMatch(/id="phone-menu-dot" hidden/);
});

test('the phone top bar mirrors the sync word and the side menu holds the account', () => {
  expect(html).toMatch(/id="phone-sync-dot"/);
  expect(html).toMatch(/id="sync-pill-text"/);
  expect(mainJs).toMatch(/\$\('phone-sync-dot'\)/);
  const foot = document.querySelector('#more-sheet .more-sheet-foot');
  expect(foot.querySelector('[onclick*="openReviewInbox"]')).not.toBeNull();
  expect(foot.querySelector('[onclick="toggleTheme()"]')).not.toBeNull();
  expect(foot.querySelector('[onclick="logout()"]')).not.toBeNull();
});

test('Today ledger: sold, taken, on hand and what stores owe, money kept per currency', () => {
  const books = { a: { currency: 'CA$' }, b: { currency: '€' }, t: { currency: 'CA$', isTest: true } };
  const states = {
    a: { stock: 40, hist: [], stores: [{ amountOwed: 20 }, { amountOwed: 0 }] },
    b: { stock: 5, hist: [], stores: [{ amountOwed: 12 }] },
    t: { stock: 999, hist: [], stores: [{ amountOwed: 500 }] },
  };
  todayApi({ activeBook: 'all', books, states }).renderTodayHub();
  const figs = [...document.querySelectorAll('#today-ledger .ledger-fig')];
  expect(figs.map((f) => f.querySelector('.ledger-label').textContent)).toEqual(['Sold today', 'Taken', 'On hand', 'Stores owe']);
  expect(figs[2].querySelector('.ledger-value').textContent).toBe('45');
  expect(figs[3].querySelector('.ledger-value').textContent).toBe('CA$20 + €12');
  expect(figs[3].querySelector('.ledger-sub').textContent).toBe('From 2 stores');
  // Two books owe, so the figure opens the all-books view, which lists both.
  expect(figs[3].getAttribute('onclick')).toBe("switchBook('all')");
});

test('Today ledger: a sale made offline says it is waiting to upload, until the cloud has it', () => {
  const sold = { chan: 'Book Fair', num: 'F-1', date: '2026-10-08', qty: 2, price: 10, sheetsId: 'evt-1' };
  const offline = { chan: 'Book Fair', num: 'F-2', date: '2026-10-08', qty: 1, price: 10, sheetsId: 'evt-2' };
  const books = { a: { currency: 'CA$' } };
  const states = { a: { stock: 5, hist: [sold, offline], stores: [] } };
  const saved = JSON.stringify({ hist: [sold] });
  todayApi({ activeBook: 'all', books, states, syncQueue: [{ bookId: 'a' }], lastSavedHashes: { a: saved } }).renderTodayHub();
  let fig = document.querySelector('#today-ledger .ledger-fig');
  expect(fig.classList.contains('is-waiting')).toBe(true);
  expect(fig.querySelector('.ledger-sub').textContent).toBe('1 sale waiting to upload');
  // Uploaded: nothing queued for the book, so the line goes back to the count.
  todayApi({ activeBook: 'all', books, states, syncQueue: [], lastSavedHashes: { a: saved } }).renderTodayHub();
  fig = document.querySelector('#today-ledger .ledger-fig');
  expect(fig.classList.contains('is-waiting')).toBe(false);
  expect(fig.querySelector('.ledger-sub').textContent).toBe('2 sales');
});
