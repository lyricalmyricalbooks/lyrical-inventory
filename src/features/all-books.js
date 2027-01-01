// The All books page: every book at a glance, on a computer and on a phone.
import { isAuthor } from '../core/session.js';
import { BOOK_LIST, defaultState, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import { renderCombinedChannelAnalytics } from './channel-chart.js';
import { renderCombinedConsignmentSummary } from './consignment-table.js';
import { recognizedRevenueOf } from './dashboard.js';
import { storesOwedSummary } from './today-page.js';
import { renderOverviewRail } from './todo-screens.js';
import { exposeToPage, on } from '../lib/actions.js';
import { calculateBreakEven } from '../lib/breakeven.js';
import { sumMoney } from '../lib/cents.js';
import { chanLabel, channelColor } from '../lib/channel-colors.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { moneyTotalText, storesOwedTotals } from '../lib/money-totals.js';
import { fmtWhole } from '../lib/money.js';
import { nextPhoneBooksSort, phoneBooksHtml } from '../lib/phone-books.js';
import { storageGet, storageSet } from '../data/device.js';
import { isTestBook } from '../lib/test-book.js';
import { promisedPreorders } from '../lib/website-link.js';

// The all-books overview is the app's landing screen and it is visible from
// first paint, but updateAllOverview() only runs once loadAllBooks() has pulled
// every book back from Firestore. Until then the publisher looked at three
// section headings over nothing — indistinguishable, on a slow connection or a
// cold PWA start, from an app that had lost their catalogue.
//
// Placeholder strips instead, built on the real .book-strip so the padding, the
// rail width and the row height are the genuine ones and nothing jumps when the
// data arrives. Per the old design guide this is a shimmer skeleton matching the real
// content's dimensions, never a spinner.
function catalogueSkeletonHtml(rows = 3) {
  const kpi = `<div class="bsk"><div class="skeleton-line sk-kpi-val"></div><div class="skeleton-line sk-kpi-label"></div></div>`;
  const bar = `<div class="skeleton-line sk-bar-label"></div><div class="skeleton-line sk-bar"></div>`;
  const strip = `<div class="book-strip is-skeleton" aria-hidden="true">
      <div class="book-cover-3d"></div>
      <div class="book-strip-info">
        <div class="skeleton-line sk-title"></div>
        <div class="skeleton-line sk-meta"></div>
        ${bar}${bar}
      </div>
      <div class="book-strip-kpis">${kpi.repeat(4)}</div>
      <div class="book-strip-actions"><div class="skeleton-line sk-action"></div></div>
    </div>`;
  const count = Number.isFinite(Number(rows)) ? Math.min(6, Math.max(1, Math.trunc(Number(rows)))) : 3;
  // aria-hidden on the strips and one live region carrying the actual status —
  // a screen reader should hear "loading", not four columns of empty boxes.
  return `<div class="sr-only" role="status" aria-live="polite">Loading your books\u2026</div>${strip.repeat(count)}`;
}

// Loaded, and there genuinely are no books. Distinct from the skeleton above:
// one says "wait", this one says "there is nothing here and here is what to do".
function catalogueEmptyHtml() {
  return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">\ud83d\udcda</div>
      <strong>No books in your catalogue yet</strong>
      <span>Every title you add gets its own stock count, sales history and consignment ledger, and they all roll up onto this screen.</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('switchTab', 'sheets')}>\u2699 Open settings to add a book</button>
      </div>
    </div>`;
}

// Painted immediately at boot so the landing screen is never blank. Safe to call
// before Firestore has answered, and a no-op once real strips are in place.
export function showCatalogueSkeleton() {
  const list = $('all-books-list');
  if (!list || list.dataset.loaded === '1') return;
  draw(list, catalogueSkeletonHtml());
}

// ── ALL BOOKS OVERVIEW
export function updateAllOverview() {
  const allBooksVisible = BOOK_LIST.filter(b => !isTestBook(b));
  renderAllBooksStrips(allBooksVisible);
  renderCombinedChannelAnalytics(allBooksVisible);
  // After the channel figures: the phone list ranks books by their revenue.
  renderPhoneBooks(allBooksVisible);
  renderCombinedConsignmentSummary(allBooksVisible);
  renderOverviewRail();
}

// The phone's All Books (lib/phone-books.js): revenue, sold and owed in one
// strip, where the catalogue sells as one bar, then the books ranked. The sort
// is remembered on this device; the full channel table folds under the list.
const PHONE_BOOKS_SORT_KEY = 'lm-phone-books-sort';
let phoneChannelsOpen = false;

export function renderPhoneBooks(allBooksVisible) {
  const el = $('all-books-phone');
  if (!el) return;
  const byCur = window._allChData || {};
  const revenueById = new Map();
  const revenueByCur = new Map();
  for (const [cur, cd] of Object.entries(byCur)) {
    for (const b of cd.books || []) {
      revenueById.set(b.id, b.total || 0);
      revenueByCur.set(cur, (revenueByCur.get(cur) || 0) + (b.total || 0));
    }
  }
  let sold = 0;
  const books = allBooksVisible.map((book) => {
    const s = states[book.id] || defaultState(book);
    const cost = book.productionCost || 0;
    const brokeEven = cost > 0 && calculateBreakEven({ cost, recognizedRev: recognizedRevenueOf(s), listPrice: book.listPrice, sold: s.sold, stock: s.stock, currency: book.currency }).broken;
    const revenue = revenueById.get(book.id) || 0;
    sold += s.sold || 0;
    return {
      id: book.id, title: book.title, revenue, revenueText: revenue > 0 ? fmtWhole(revenue, book.currency) : '—',
      sold: s.sold || 0, onHand: s.stock || 0, threshold: book.threshold || 0, brokeEven,
    };
  });
  // Shares are only comparable within one currency: the bar follows the
  // currency the channel table below is showing.
  const cd = byCur[window._allChCur];
  let mix = [];
  if (cd) {
    let grand = 0;
    for (const t of Object.values(cd.channelTotals)) grand += t.revenue || 0;
    mix = Object.entries(cd.channelTotals)
      .map(([chan, t]) => ({ name: chanLabel(chan), pct: grand > 0 ? Math.round((t.revenue || 0) / grand * 100) : 0, color: channelColor(chan), rev: t.revenue || 0 }))
      .sort((x, y) => y.rev - x.rev);
  }
  draw(el, phoneBooksHtml({
    books,
    totals: {
      revenueText: [...revenueByCur].filter(([, v]) => v > 0).map(([c, v]) => fmtWhole(v, c)).join(' + '),
      sold,
      owedText: storesOwedSummary().text,
    },
    mix,
    sort: storageGet(PHONE_BOOKS_SORT_KEY, 'revenue'),
    channelsOpen: phoneChannelsOpen,
  }));
}

export function cyclePhoneBooksSort() {
  storageSet(PHONE_BOOKS_SORT_KEY, nextPhoneBooksSort(storageGet(PHONE_BOOKS_SORT_KEY, 'revenue')));
  renderPhoneBooks(BOOK_LIST.filter(b => !isTestBook(b)));
  $('all-books-phone')?.querySelector('.phone-sort-btn')?.focus();
}

export function togglePhoneChannels() {
  phoneChannelsOpen = !phoneChannelsOpen;
  $('tab-all-overview')?.classList.toggle('show-channels', phoneChannelsOpen);
  renderPhoneBooks(BOOK_LIST.filter(b => !isTestBook(b)));
  $('all-books-phone')?.querySelector('.phone-mix-more')?.focus();
}

// Book strips on the combined "All Books" overview.
function renderAllBooksStrips(allBooksVisible) {
  const list = $('all-books-list');
  // Stamped so showCatalogueSkeleton() can never paint over real content if a
  // later boot step calls it again.
  list.dataset.loaded = '1';
  if (!allBooksVisible.length) {
    draw(list, catalogueEmptyHtml());
  } else {
    draw(list, allBooksVisible.map(book => {
    const s = states[book.id] || defaultState(book);
    const owedNow = storesOwedTotals([{ stores: s.stores, currency: book.currency }], book.currency);
    const owed = owedNow.byCurrency.reduce((n, b) => n + b.amount, 0);
    const low = s.stock <= book.threshold;

    // Amounts can arrive as text from a Sheet; sumMoney reads them as numbers.
    const expTotal = sumMoney(s.expenses || [], e => e.amount);

    // Every one of these reaches innerHTML. book.id, book.currency and
    // book.accent are stored verbatim from the Add-book form's inputs
    // ($('nb-id'), $('nb-cur'), $('nb-accent')), so they are DOM text on a
    // round trip through Firestore — CodeQL flags the path as
    // js/xss-through-dom, and it is right to. The numeric fields go through
    // parseInt/parseFloat upstream and cannot carry markup, but escaping them
    // costs nothing and stops this template needing a per-field audit again.
    const accent = escapeHtml(book.accent);
    const promised = promisedPreorders(s.hist);
    return `<div class="book-strip" style="--accent-color: ${accent};">
      <div class="book-cover-3d" aria-hidden="true">${coverHtml(book, BOOK_LIST.indexOf(book))}</div>
      <div class="book-strip-info">
        <div class="book-strip-title">${escapeHtml(book.title)}</div>
        <div class="book-strip-meta">
          <span>${escapeHtml(book.author) || '—'}</span>
          <span>${escapeHtml(book.currency)}${escapeHtml(book.listPrice)}</span>
          ${!isAuthor() && s.authorStock > 0 ? `<span>${escapeHtml(s.authorStock)} with the author</span>` : ''}
          ${promised.copies > 0 ? `<span title="Ordered on your website before it is out, and not sent yet. These copies are already taken off what is here.">${escapeHtml(promised.copies)} ordered ahead</span>` : ''}
        </div>
      </div>
      <dl class="book-strip-kpis">
        <div class="bsk${low ? ' is-low' : ''}"><dt>Here</dt><dd>${escapeHtml(s.stock)}</dd></div>
        <div class="bsk"><dt>Sold</dt><dd>${escapeHtml(s.sold)}</dd></div>
        <div class="bsk"><dt>Stores owe you</dt><dd>${owed > 0 ? escapeHtml(moneyTotalText(owedNow.byCurrency, '', { whole: true })) : '—'}</dd></div>
        <div class="bsk"><dt>Spent on it</dt><dd>${expTotal > 0 ? fmtWhole(expTotal, book.currency) : '—'}</dd></div>
      </dl>
      <div class="book-strip-actions">
        <button class="btn sm manage-btn" ${on.click('switchBook', String(book.id))}>
          <span>Open</span>        </button>
      </div>
    </div>`;
    }).join(''));
  }
}

/** Let the page's buttons reach this. */
export function startAllBooks() {
  exposeToPage({ cyclePhoneBooksSort, togglePhoneChannels });
}
