// One search box — publisher only.
//
// Opened from the 🔍 button in the top bar, Ctrl/⌘ K, "/" (when not typing),
// or a `#search=<text>` link from the website admin. It finds this app's own
// books, its money records (expenses, invoices, sales) and, from what the app already holds, the website's books and website
// orders, each opening where it lives; the last row always searches the
// website itself (docs/website-link.md › "One search box"). Website rows open
// through the app switch (src/features/app-switch.js), reusing the website's
// tab, and say so when offline.
//
// The matching is pure and tested in src/lib/app-search.js. Nothing here runs
// at import time (tests/features-boundary.test.js).
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { openM, closeM } from '../lib/modal.js';
import { registerActions } from '../lib/actions.js';
import { WEBSITE_TAB_NAME, websiteAdmin } from '../lib/app-switch.js';
import { costIconHtml, coverHtml } from './bento.js';
import { pageOpenedBy } from '../lib/actions.js';
import { moreIconFor, moreIconHtml } from '../lib/more-icons.js';
import { cleanQuery, searchEverything } from '../lib/app-search.js';
import { searchMoneyRecords } from '../lib/money-search.js';
import { encodeMoneyRef, decodeMoneyRef } from '../lib/money-trail.js';
import { fmt } from '../lib/money.js';
import { BOOK_LIST, states } from '../core/store.js';
import { buildCustomerList, clearCustomerFilters, filterCustomers, switchCustomersSubTab } from './customers.js';
import { websiteSearchSources } from './website-link.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { isTestBook } from '../lib/test-book.js';

const MODAL = 'app-search';
let _wired = false;
let _active = -1;
// The buyers, gathered once each time the window opens.
let _customers = [];
// Business expenses are handed in at start so this window
// doesn't reach into the Tax Centre for them.
let _moneySources = () => ({ businessExpenses: [] });

const $ = (id) => document.getElementById(id);

function publisherHere() {
  return isPublisherSession() && !isAuthor();
}

function isOpen() {
  const el = $(`m-${MODAL}`);
  return !!el && el.style.display !== 'none' && !el.classList.contains('closing');
}

// Pages that open from Settings, so the side menu doesn't name them.
const SETTINGS_PAGES = [{ tab: 'booknet', title: 'BookNet' }, { tab: 'backups', title: 'Backups' }];

/** Every page in the side menu that this shop shows, under its own name, then the ones inside Settings. */
function menuPages() {
  return [...document.querySelectorAll('#pub-sidebar .snav')].flatMap((b) => {
    const tab = pageOpenedBy(b);
    return tab && b.style.display !== 'none' && (!b.hidden || b.dataset.menuMoney === 'old') ? [{ tab, title: b.querySelector('.snav-label')?.textContent }] : [];
  }).concat(SETTINGS_PAGES);
}

function results(text) {
  const sources = websiteSearchSources();
  const realBooks = BOOK_LIST.filter(b => b && !isTestBook(b));
  const found = searchEverything(text, {
    appBooks: realBooks,
    shopBooks: sources.shopBooks,
    orders: sources.orders,
    pages: menuPages(),
    customers: _customers,
    admin: websiteAdmin(),
  });
  let money = { expenses: [], invoices: [], sales: [] };
  try {
    money = searchMoneyRecords(text, {
      businessExpenses: _moneySources().businessExpenses || [],
      books: realBooks.map(b => ({ id: b.id, title: b.title, state: states[b.id] })),
      money: (amount, cur) => fmt(amount, cur || 'CAD'),
    });
  } catch (_) { /* money rows are extra; books and orders still show */ }
  return { ...found, money };
}

// What a row is, as a picture: a book's own cover, or a coloured icon.
const PICS = { expenses: ['receipt-doc', 'apricot'], invoices: ['mail', 'lilac'], sales: ['cart', 'mint'], order: ['truck', 'sky'], web: ['globe', 'sky'], agent: ['sparkles', 'lilac'], customer: ['customers', 'lilac'] };
function picHtml(pic, title) {
  // The website's copy of a book wears the same colour as this app's.
  if (pic === 'book') return coverHtml({ title }, BOOK_LIST.findIndex(b => b?.title === title));
  if (pic === 'expenses') { const icon = costIconHtml(title); if (!icon.includes('is-plain')) return icon; }
  if (pic.startsWith('page:')) return `<span class="bn-cost is-plain" aria-hidden="true">${moreIconHtml(moreIconFor(pic.slice(5)) || 'today')}</span>`;
  const [icon, tone] = PICS[pic] || PICS.web;
  return `<span class="bn-cost is-${tone}" aria-hidden="true">${moreIconHtml(icon)}</span>`;
}

let typed = '';
/** The words with what was typed in them marked. @param {string} words */
function marked(words) {
  const at = typed ? words.toLowerCase().indexOf(typed) : -1;
  if (at < 0) return escapeHtml(words);
  return `${escapeHtml(words.slice(0, at))}<mark>${escapeHtml(words.slice(at, at + typed.length))}</mark>${escapeHtml(words.slice(at + typed.length))}`;
}

function rowHtml({ id, kind, title, sub, href, bookId, ref, pic, tab, email }) {
  const inner = `${picHtml(pic, title)}<span class="as-row-copy"><span class="as-row-title">${marked(title)}</span>${sub ? `<span class="as-row-sub">${marked(sub)}</span>` : ''}</span>`;
  if (kind === 'money') {
    return `<li role="none"><button type="button" class="as-row" role="option" id="${id}" aria-selected="false" data-as-money="${escapeHtml(encodeMoneyRef(ref))}">${inner}<span class="as-row-go" aria-hidden="true">→</span></button></li>`;
  }
  if (kind === 'page' || kind === 'customer') {
    const to = kind === 'page' ? `data-as-page="${escapeHtml(tab)}"` : `data-as-customer="${escapeHtml(email)}"`;
    return `<li role="none"><button type="button" class="as-row" role="option" id="${id}" aria-selected="false" ${to}>${inner}<span class="as-row-go" aria-hidden="true">→</span></button></li>`;
  }
  if (kind === 'app') {
    return `<li role="none"><button type="button" class="as-row" role="option" id="${id}" aria-selected="false" data-as-book="${escapeHtml(bookId)}">${inner}<span class="as-row-go" aria-hidden="true">→</span></button></li>`;
  }
  return `<li role="none"><a class="as-row" role="option" id="${id}" aria-selected="false" href="${escapeHtml(href)}" target="${WEBSITE_TAB_NAME}" data-open-website="1">${inner}<span class="as-row-go" aria-hidden="true">↗</span></a></li>`;
}

function groupHtml(label, rows) {
  if (!rows.length) return '';
  return `<li role="presentation" class="as-group"><span class="as-group-label">${escapeHtml(label)}</span></li>${rows.map(rowHtml).join('')}`;
}

function render() {
  const input = $('as-input');
  const list = $('as-results');
  const note = $('as-note');
  if (!input || !list) return;
  typed = input.value.trim().toLowerCase();
  const r = results(input.value);
  let n = 0;
  const next = () => `as-opt-${n++}`;
  const pages = r.pages.map(p => ({ id: next(), kind: 'page', title: p.title, sub: '', tab: p.tab, pic: `page:${p.tab}` }));
  const mine = r.appBooks.map(b => ({ id: next(), kind: 'app', title: b.title, sub: b.sub, bookId: b.id, pic: 'book' }));
  const people = r.customers.map(c => ({ id: next(), kind: 'customer', title: c.name, sub: c.email === c.name ? '' : c.email, email: c.email, pic: 'customer' }));
  const theirs = r.websiteBooks.map(b => ({ id: next(), kind: 'web', title: b.title, sub: b.sub ? `On the website · ${b.sub}` : 'On the website', href: b.href, pic: 'book' }));
  const orders = r.orders.map(o => ({ id: next(), kind: 'web', title: `Website order ${o.number}`, sub: 'Opens it on the website', href: o.href, pic: 'order' }));
  const moneyRow = pic => m => ({ id: next(), kind: 'money', title: m.title, sub: m.sub, ref: m.ref, pic });
  const expenses = r.money.expenses.map(moneyRow('expenses'));
  const invoices = r.money.invoices.map(moneyRow('invoices'));
  const sales = r.money.sales.map(moneyRow('sales'));
  const last = r.websiteSearch
    ? [{ id: next(), kind: 'web', title: `Search the website for “${r.websiteSearch.text}”`, sub: '', href: r.websiteSearch.href, pic: 'web' }]
    : [];
  const agentRow = window.shopAgent?.open
    ? `<li role="none"><button type="button" class="as-row" role="option" id="${next()}" aria-selected="false" data-as-agent="1">${picHtml('agent', '')}<span class="as-row-copy"><span class="as-row-title">Open shop agent</span><span class="as-row-sub">Check stock, goals, receipts and approvals</span></span><span class="as-row-go" aria-hidden="true">→</span></button></li>`
    : '';
  draw(list, [
    groupHtml('Pages', pages),
    groupHtml('Books in this app', mine),
    groupHtml('Customers', people),
    groupHtml('Expenses', expenses),
    groupHtml('Invoices', invoices),
    groupHtml('Sales', sales),
    groupHtml('Books on the website', theirs),
    groupHtml('Website orders', orders),
    groupHtml('On the website', last),
    agentRow,
  ].join(''));
  list.hidden = !r.query && !agentRow;
  _active = n ? 0 : -1;
  markActive();
  if (note) {
    note.textContent = !r.query
      ? 'Type a page, a title, a customer, a shop, an order number, or an amount like 23.50.'
      : (n - last.length - (agentRow ? 1 : 0)) > 0
        ? `${n - last.length - (agentRow ? 1 : 0)} found. Use the arrow keys and Enter, or tap one.`
        : `Nothing here matches “${r.query}”. The website may still have it.`;
  }
}

function options() {
  const list = $('as-results');
  return list ? [...list.querySelectorAll('[role="option"]')] : [];
}

function markActive() {
  const opts = options();
  const input = $('as-input');
  opts.forEach((o, i) => {
    const on = i === _active;
    o.classList.toggle('is-active', on);
    o.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (input) {
    if (_active >= 0 && opts[_active]) input.setAttribute('aria-activedescendant', opts[_active].id);
    else input.removeAttribute('aria-activedescendant');
  }
  if (_active >= 0 && opts[_active]) { try { opts[_active].scrollIntoView({ block: 'nearest' }); } catch (_) { /* old browser */ } }
}

function close() {
  closeM(MODAL);
}

function openBook(bookId) {
  close();
  if (bookId) switchBook(bookId);
}

/** The Customers page, narrowed to one person. */
function openCustomer(email) {
  close();
  switchTab('customers');
  switchCustomersSubTab('audience');
  clearCustomerFilters(); // a filter left on would hide the very person that was picked
  const box = $('cust-search');
  if (box) box.value = email;
  filterCustomers(email);
}

function onKey(event) {
  const opts = options();
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!opts.length) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    _active = (_active + step + opts.length) % opts.length;
    markActive();
  } else if (event.key === 'Enter') {
    if (_active < 0 || !opts[_active]) return;
    event.preventDefault();
    opts[_active].click();
  }
}

function typingInField(target) {
  if (!target || !target.closest) return false;
  return !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

function wire() {
  if (_wired) return;
  const modal = $(`m-${MODAL}`);
  const input = $('as-input');
  if (!modal || !input) return;
  _wired = true;
  input.addEventListener('input', render);
  input.addEventListener('keydown', onKey);
  modal.addEventListener('click', (event) => {
    const t = event.target && event.target.closest ? event.target : null;
    const book = t && t.closest('[data-as-book]');
    if (book) { openBook(book.dataset.asBook); return; }
    const page = t && t.closest('[data-as-page]');
    if (page) { close(); switchTab(page.dataset.asPage); return; }
    const person = t && t.closest('[data-as-customer]');
    if (person) { openCustomer(person.dataset.asCustomer); return; }
    const money = t && t.closest('[data-as-money]');
    if (money) {
      const ref = decodeMoneyRef(money.dataset.asMoney);
      close();
      if (ref && typeof window.openMoneyRecord === 'function') window.openMoneyRecord(ref);
      return;
    }
    const agent = t && t.closest('[data-as-agent]');
    if (agent) {
      close();
      window.shopAgent?.open?.();
      return;
    }
    // A website row: the app switch's own click handler opens it (or lets the
    // link open by itself in an installed app); the window just gets out of the way.
    const web = t && t.closest('a[data-open-website]');
    if (web) setTimeout(close, 0);
  });
  modal.addEventListener('mousemove', (event) => {
    const opt = event.target && event.target.closest ? event.target.closest('[role="option"]') : null;
    if (!opt) return;
    const i = options().indexOf(opt);
    if (i >= 0 && i !== _active) { _active = i; markActive(); }
  });
}

/** Open the search, with `text` filled in (a `#search=` link) or empty. */
function openAppSearch(text = '') {
  if (!publisherHere()) return;
  wire();
  const input = $('as-input');
  if (!input) return;
  input.value = cleanQuery(text);
  try { _customers = buildCustomerList(); } catch (_) { _customers = []; }
  openM(MODAL);
  render();
  setTimeout(() => { try { input.focus(); input.select(); } catch (_) { /* fine */ } }, 0);
}

/** The top-bar button and the keyboard shortcuts. Once. */
function startAppSearch(/** @type {{ moneySources?: any }} */ { moneySources } = {}) {
  if (typeof document === 'undefined') return;
  if (typeof moneySources === 'function') _moneySources = moneySources;
  registerActions({ 'search.open': () => openAppSearch(''), 'search.close': () => close() });
  document.addEventListener('keydown', (event) => {
    if (!publisherHere() || isOpen() || event.defaultPrevented) return;
    const k = String(event.key || '').toLowerCase();
    const combo = k === 'k' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
    const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typingInField(event.target)
      && !document.querySelector('.overlay[id^="m-"][style*="flex"]');
    if (!combo && !slash) return;
    event.preventDefault();
    openAppSearch('');
  });
}

export { openAppSearch, startAppSearch };
