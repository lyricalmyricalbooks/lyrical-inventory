// A book's History: every sale and consignment movement in date order, searched, filtered and checked against the book's totals.
import { switchBook, switchTab, visibleTabName } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { BOOKS, activeBook, getBook, getState } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { trailMenuHtml } from './money-links.js';
import { renderImportNotice } from './sales-import.js';
import { linkablePostageExpenses, renderOrderShippingSummary } from './shipping-orders.js';
import { exposeToPage, on } from '../lib/actions.js';
import { openOnWebsiteHtml } from '../lib/app-switch.js';
import { chanLabel, channelColor } from '../lib/channel-colors.js';
import { IN_PERSON_CHANNELS } from '../lib/channel-mix.js';
import { reconcileConsignmentMirrors } from '../lib/consignment.js';
import { bookCurrencyCode, detectCurrencyMismatch } from '../lib/currency-migration.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { buildOrderTimeline, inventoryBreakdown, isVoidStale } from '../lib/inventory.js';
import { saleTrail } from '../lib/money-trail.js';
import { fmt, fmtD, getSym, normalizeCurrencyCode, paymentSummary } from '../lib/money.js';
import { describeHistorySearch, filterHistoryRows, historySearchIsActive } from '../lib/order-history-search.js';
import { plural } from '../lib/plural.js';
import { bookFeeTotals } from '../lib/stripe-sale-fee.js';
import { isWebsiteFulfilled } from '../lib/website-link.js';

// Active channel drill-down filter for the history tab. Set by tapping a
// channel row in the All-books analytics legend; cleared via the chip's ✕,
// or automatically once the active book no longer matches.
let histChanFilter = null; // { bookId, chan } | null

function drillToChannel(bookId, chan) {
  histChanFilter = { bookId, chan };
  switchBook(bookId);
  switchTab('history');
}

function clearHistChanFilter() { histChanFilter = null; renderHist(); }

// Order History pagination — render in pages so books with hundreds of orders
// stay snappy. The window resets when the book or active filter changes.
const HIST_PAGE = 50;
let _histLimit = HIST_PAGE;
let _histPageSig = null;

export function showMoreHist() { _histLimit += HIST_PAGE; renderHist(); }

export function showAllHist() { _histLimit = Infinity; renderHist(); }

// A voided row's clock keeps ticking even if nothing else changes, so unlike
// every other part of this table nothing forces a repaint when one quietly
// crosses the hide threshold. Kept ticking only while History is the tab on
// screen and only while a voided row is still waiting to age out.
let _histVoidSweepTimer = null;

// ── Order History search ───────────────────────────────────────────────────
// A book at its third print run has hundreds of rows here, paged fifty at a
// time, and no way to reach one of them except "Show all" and the browser's
// find bar. The search narrows which rows are painted; the timeline itself,
// and the running Stock After it stamps on each row, are untouched.
// The pure matching and copy live in src/lib/order-history-search.js.
/** Rows below this and the search costs more attention than it saves. */
const HIST_SEARCH_MIN = 8;
let _histSearch = '';

/** Which book `_histSearch` belongs to, so it can't leak across a book switch. */
let _histSearchBook = null;
let _histSearchTimer = null;

/**
 * Debounced at the same 200ms as the tax ledger's search: History repaints a
 * fifty-row table plus its reconciliation strip, which is more work than is
 * worth doing between two keystrokes.
 */
function histSearchInput(v) {
  _histSearch = v || '';
  _histSearchBook = activeBook;
  clearTimeout(_histSearchTimer);
  _histSearchTimer = setTimeout(() => { renderHist(); }, 200);
}

/**
 * Open one book's History already searched for `query` (an order number), the
 * landing spot for a link from the website to one of its orders.
 */
export function showHistoryOrder(bookId, query) {
  if (!BOOKS[bookId]) return;
  if (activeBook !== bookId) switchBook(bookId);
  clearTimeout(_histSearchTimer);
  _histSearchTimer = null;
  _histSearch = String(query || '');
  _histSearchBook = bookId;
  histChanFilter = null;
  const input = $('hist-search');
  if (input) input.value = _histSearch;
  switchTab('history');
}

/** Clear and hand focus back, so the next search starts where the last ended. */
function clearHistSearch() {
  clearTimeout(_histSearchTimer);
  _histSearchTimer = null;
  _histSearch = '';
  const input = $('hist-search');
  if (input) input.value = '';
  renderHist();
  if (input && typeof input.focus === 'function') input.focus({ preventScroll: true });
}

/**
 * Paint the search bar's variable parts. The input and the status node are
 * permanent markup — only their contents move — so typing never loses the
 * caret and the live region survives each render.
 */
function renderHistSearchBar({ visible, described, query }) {
  const bar = $('hist-search-bar');
  if (!bar) return;
  bar.hidden = !visible;
  if (!visible) return;

  const input = $('hist-search');
  // Only write the field when it disagrees, so a render triggered while the
  // publisher is mid-word can't reset what they have typed.
  if (input && input.value !== query) input.value = query;

  const clear = $('hist-search-clear');
  if (clear) clear.hidden = !described.active;

  const status = $('hist-search-status');
  if (status) {
    draw(status, `<strong class="mono-num">${escapeHtml(described.headline)}</strong> <span class="ledger-filter-detail">${escapeHtml(described.detail)}</span>`);
  }
}

// The table has rows, but not for what was typed. Says what is doing the hiding
// and offers the way back, rather than reading like a book with no history.
function histNoSearchMatchHtml(described) {
  return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">🔍</div>
      <strong>No orders match your search</strong>
      <span>${escapeHtml(described.detail)}</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('clearHistSearch')}>✕ Clear search</button>
      </div>
    </div>`;
}

// Read-only Order-History row for a consignment movement (shipment out / return
// back). These live in the ledger, but showing them inline — with the same
// running Stock After as every sale — makes it visible that consigned copies
// left on-hand: they're sitting at the store, not lost.
export function renderConsignHistRow(e, after) {
  const store = escapeHtml(e.storeName || 'store');
  const restocked = e.type === 'Return' && e.status === 'restocked';
  // phoneQty / phoneSub: the phone row shows the copies where a sale shows its
  // amount ("+3 copies" over "to stock"), so returns line up with sales.
  let badge, qtyCell, label, phoneQty, phoneSub, kind;
  if (e.type === 'Shipment') {
    badge = `<span class="ch-badge ch-store" style="font-size:12.5px;" data-phone-label="Sent"><span class="ch-icon">📦</span> Consignment</span> <span class="hist-who">→ ${store}</span>`;
    qtyCell = `-${e.qty}`;            // left your on-hand for the store
    label = 'SENT';
    phoneQty = `−${copiesLabel(e.qty)}`; phoneSub = 'to the store'; kind = 'is-sent';
  } else if (restocked) {
    badge = `<span class="ch-badge ch-pos ch-return" style="font-size:12.5px;" data-phone-label="Return"><span class="ch-icon">↩</span> Consignment return</span> <span class="hist-who">← ${store}</span>`;
    qtyCell = `+${e.qty}`;            // came back into on-hand
    label = 'RETURN';
    phoneQty = `+${copiesLabel(e.qty)}`; phoneSub = 'to stock'; kind = 'is-return';
  } else {
    badge = `<span class="chip-status amber" style="font-size:12.5px;" data-phone-label="Written off">↩ Return · written off</span> <span class="hist-who">← ${store}</span>`;
    qtyCell = '0';                    // off the store's books, not back on your shelf
    label = 'RETURN';
    phoneQty = copiesLabel(e.qty); phoneSub = 'written off'; kind = 'is-return';
  }
  const voided = e.voided ? ' voided' : '';
  const voidPill = e.voided ? '<span class="void-badge">Void</span>' : '';
  const manageBtn = `<button class="edit-btn" ${on.click('switchTab', 'consignment')} title="Manage in the Consignment tab" aria-label="Manage in Consignment">→</button>`;
  return `<tr class="hist-row hist-consign ${kind}${voided}"><td class="mono mono-num" style="color:var(--os-muted);">${label}</td><td>${badge}</td><td class="r mono-num" data-phone-qty="${escapeHtml(phoneQty)}" data-phone-sub="${phoneSub}">${e.voided ? '' : qtyCell}</td><td class="r mono-num"><span style="color:var(--os-muted);font-size:12.5px;/* faint-ok: em-dash placeholder */">—</span></td><td class="r mono-num"><span style="color:var(--os-muted);font-size:12.5px;/* faint-ok: em-dash placeholder */">—</span></td><td class="r mono-num">${after}</td><td style="font-size:13px;color:var(--os-muted);">${escapeHtml(e.notes) || '—'}</td><td style="font-size:13px;color:var(--os-muted);"><span class="chip-status gray">Consignment</span></td><td style="font-size:13px;color:var(--os-muted);">${fmtD(e.date)} ${voidPill}</td><td>${manageBtn}</td></tr>`;
}

// Order History is a whole tab, not a nested list, so an empty one gets the
// rich treatment from UX_PATTERNS.md § Empty states — icon, conversational
// context and a real way forward — instead of the dead one-liner it used to
// show. Two genuinely different dead ends land here and they need different
// exits: a book with nothing recorded wants a way to record something, while a
// channel filter that matched nothing wants the filter cleared, because the
// orders it is looking for already exist one click away.
function histEmptyStateHtml(chanFilter, totalCount) {
  if (chanFilter !== null && chanFilter !== undefined) {
    const label = escapeHtml(chanLabel(chanFilter));
    const others = Number.isFinite(totalCount) ? totalCount : 0;
    // Naming the number is the whole point: it tells the publisher the book is
    // not empty, only this slice of it is, which is the difference between
    // "nothing sold" and "nothing sold HERE".
    const copy = others > 0
      ? `This book has <strong class="mono-num">${others}</strong> order${others === 1 ? '' : 's'} on record — none of them came through ${label}.`
      : `Nothing has been recorded through ${label} for this book yet.`;
    return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">🔍</div>
      <strong>No ${label} orders for this book</strong>
      <span>${copy}</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('clearHistChanFilter')}>✕ Show all orders</button>
      </div>
    </div>`;
  }
  // Import is publisher-only everywhere else in the app (#import-btn is hidden
  // for authors), so offering it here would dead-end an author on a control
  // they cannot see.
  const importBtn = window.IS_PUBLISHER
    ? `<button class="btn lg" ${on.click('$press', 'import-file-input')}>⬆ Import from spreadsheet</button>`
    : '';
  return `<div class="empty-state sys-empty">
    <div class="e-icon" aria-hidden="true">📖</div>
    <strong>No orders recorded for this book yet</strong>
    <span>Every copy you sell, send to a store or give away is listed here, with the stock count it left behind.</span>
    <div class="sys-empty-actions">
      <button class="btn gold lg" ${on.click('switchTab', 'manual')}>✎ Record a sale</button>
      <button class="btn lg" ${on.click('switchTab', 'pos')}>💳 Open checkout</button>
      ${importBtn}
    </div>
  </div>`;
}

// Highlights the active channel filter above the table, with a one-click way
// back to the unfiltered view. Self-contained like renderHistSearchBar above.
function renderHistFilterBar(chanFilter, matchCount) {
  const filterBar = $('hist-filter-bar');
  if (!filterBar) return;
  if (chanFilter !== null) {
    filterBar.style.display = '';
    draw(filterBar, `<div class="hist-filter-chip"><span class="ch-dot" style="background:${channelColor(chanFilter)}"></span>Showing <strong>${escapeHtml(chanLabel(chanFilter))}</strong> orders · ${matchCount} found<button ${on.click('clearHistChanFilter')} title="Clear filter" aria-label="Clear filter">✕ Clear</button></div>`);
  } else {
    filterBar.style.display = 'none';
    filterBar.innerHTML = '';
  }
}

// Printed / on-hand / distributed KPI strip above the table. Reads off
// `inScope`, not the searched set: the three figures describe the whole print
// run, so a search that matches nothing must not make the book's
// reconciliation strip vanish as though the stock went with it.
function renderHistReconciliationPanel(s, book, chanFilter, inScope, bookCode) {
  const recon = $('hist-recon');
  if (!recon) return;
  // Read off `inScope`, not the searched set: the three figures describe the
  // whole print run, so a search that matches nothing must not make the
  // book's reconciliation strip vanish as though the stock went with it.
  if (chanFilter === null && inScope.length) {
    const bd = inventoryBreakdown(s, book);
    const printedCount = bd.printed || 0;
    const onHandCount = bd.onHand || 0;
    const distributedCount = printedCount - onHandCount;

    const warn = bd.unaccounted
      ? `<div style="font-size:12.5px; font-weight:700; color:var(--os-text-bad); margin-top:6px;">⚠️ ${Math.abs(bd.unaccounted)} unaccounted copies in reconciliation</div>`
      : '';

    // History stranded in a previous currency makes every total below it a
    // sum of two different currencies. Surface it where the numbers are read,
    // with the one-click way out.
    const mm = detectCurrencyMismatch(s, book);
    const mmNoun = mm.source === 'payment' ? 'sale' : 'amount';
    const curWarn = mm.mismatched
      ? `<div class="hist-currency-warn">
           <span><strong>${mm.mismatched} ${escapeHtml(mmNoun)}${mm.mismatched === 1 ? '' : 's'}</strong> ${mm.mismatched === 1 ? 'was' : 'were'} recorded in ${escapeHtml(mm.code)}, but this book is now priced in ${escapeHtml(bookCode)} — so those figures are being shown and summed as ${escapeHtml(bookCode)} without ever being converted.</span>
           <button class="btn sm" ${on.click('restateBookCurrency')}>Restate into ${escapeHtml(bookCode)}</button>
         </div>`
      : '';

    recon.style.display = '';
    draw(recon, `
      <ul class="count-pills" aria-label="Where this book's copies are">
        <li class="count-pill"><b>${distributedCount}</b> Sold or sent out</li>
        <li class="count-pill"><b>${printedCount}</b> Printed</li>
        <li class="count-pill"><b>${onHandCount}</b> Here now</li>
      </ul>
      ${warn}
      ${curWarn}
      ${histFeeNoteHtml(s)}
    `);
  } else {
    recon.style.display = 'none';
    recon.innerHTML = '';
  }
}

// What Stripe kept on this book's card sales, for the publisher only. The fee
// is already in the yearly Stripe fee expense, and the author's share is on
// the full price, so this line only tells the publisher what the book really
// brought in.
function histFeeNoteHtml(s) {
  if (!window.IS_PUBLISHER || isAuthor()) return '';
  const totals = Object.entries(bookFeeTotals(s?.hist));
  if (!totals.length) return '';
  const list = totals.map(([cur, amt]) => fmt(amt, cur)).join(' + ');
  return `<p class="hist-fee-note">Stripe kept <strong class="mono-num">${escapeHtml(list)}</strong> in card fees on this book's sales. It's already in your yearly Stripe fee expense, and the author's share is worked out on the full price.</p>`;
}

// Keeps a slow tick running only while a voided row is still waiting to age
// out of view AND History is the tab actually on screen — same trick as the
// sync chip's "last synced N min ago" (renderSyncChip, above). Nothing else
// in the app re-renders History on wall-clock time alone, so without this a
// stale row would only disappear whenever some unrelated action happened to
// repaint the tab next.
function scheduleHistVoidSweep(fullTimeline) {
  clearInterval(_histVoidSweepTimer);
  _histVoidSweepTimer = null;
  const hasPendingVoidSweep = fullTimeline.some(r => {
    const entry = r.type === 'consign' ? r.e : r.h;
    return entry?.voided && entry.voidedAt && !isVoidStale(entry);
  });
  if (!hasPendingVoidSweep) return;
  _histVoidSweepTimer = setInterval(() => {
    if (visibleTabName() !== 'history') {
      clearInterval(_histVoidSweepTimer);
      _histVoidSweepTimer = null;
      return;
    }
    renderHist();
  }, 60_000);
}

// One row of the Order History table: a pending artist submission awaiting
// publisher approval, or a settled sale/void. Split out of renderHist() so
// that function reads as "gather rows, then render them" instead of burying
// this row-by-row branching (pending vs. gratuity vs. foreign-currency vs.
// shipped-website-order) inside the .map() call.
// "1 copy" / "4 copies": the count a phone's order row shows under its amount.
function copiesLabel(n) {
  return `${n} ${plural(Number(n), 'copy', 'copies')}`;
}

function stripeFeeExpenseId(year, cur) {
  const row = (TAX_CENTER.businessExpenses || []).find(e => e && e.ref === `stripe-fees:${year}:${cur}`);
  return row ? String(row.id) : '';
}

/** A sale's ⋯ menu: paid by card, card fee filed, open it in the Tax Centre. */
function histTrailHtml(h) {
  const publisher = !!window.IS_PUBLISHER && !isAuthor();
  return trailMenuHtml(saleTrail(h, { bookId: activeBook, publisher, feeExpenseId: stripeFeeExpenseId, inLedger: publisher }), `hist-more-${h.id || h.num || ''}`, `More about ${h.num || 'this sale'}`);
}

/** Draw a book's whole history: no search, no channel filter, every row. @param {string} bookId */
export function showWholeHistory(bookId) {
  histChanFilter = null;
  _histSearch = '';
  _histSearchBook = bookId;
  _histLimit = Infinity;
  _histPageSig = `${bookId}||`;
  renderHist();
}

/** Search the history that is showing, without touching the box it is typed in. @param {string} words */
export function searchOpenHistory(words) {
  _histSearch = words;
  renderHist();
}

function renderHistRowHtml(row, { cur, bookCode, book, formatChannelBadge, postage }) {
  if (row.type === 'consign') return renderConsignHistRow(row.e, row._after ?? row.after ?? '—');
  const h = row.h, i = row.i;
  if (h.pendingAuth) {
    const actionCell = window.IS_PUBLISHER
      ? `<div class="approval-actions"><button class="appr-btn approve" ${on.click('approveSubmission', 'sales', String(h._subKey))} aria-label="Approve submission"><span class="ico">✓</span>Approve</button><button class="appr-btn reject" ${on.click('rejectSubmission', 'sales', String(h._subKey))} title="Reject submission" aria-label="Reject submission">✕</button></div>`
      : `<span class="chip-status amber">Waiting for the publisher</span>`;
    return `<tr class="hist-row is-awaiting"><td class="mono mono-num">${escapeHtml(h.num)}</td><td>${formatChannelBadge(h.chan)} <span class="chip-status amber">Submitted</span></td><td class="r mono-num" data-phone-qty="${escapeHtml(copiesLabel(h.qty))}">-${h.qty}</td><td class="r mono-num">${fmt(h.price, cur)}</td><td class="r mono-num money-cell">${fmt(h.qty * h.price, cur)}</td><td class="r mono-num">?</td><td style="font-size:13px;color:var(--os-muted);">${escapeHtml(h.notes) || '—'}</td><td style="font-size:13px;color:var(--os-muted);"><span class="chip-status gray">Artist</span></td><td style="font-size:13px;color:var(--os-muted);">${fmtD(h.date)}</td><td>${actionCell}</td></tr>`;
  }
  const voided = h.voided ? ' voided' : '';
  const voidPill = h.voided ? '<span class="void-badge">Void</span>' : '';
  const editBtn = `<button class="edit-btn" ${on.click('openEditHist', i)} title="Edit entry" aria-label="Edit entry">✎</button>`;
  const isGrat = h.gratuity || h.chan === 'Gratuity';
  const isPending = h.artistPending;

  const chanCell = isGrat ? `<span class="ch-badge">🎁 Gratuity</span>` : isPending ? `${formatChannelBadge(h.chan)} <span class="chip-status amber">Waiting for the artist</span>` : formatChannelBadge(h.chan);
  // A row's amounts belong to the currency it was RECORDED in, not the one
  // the book carries today. Formatting a €32 sale with the book's current
  // CA$ makes it read as CA$32 — same digits, ~50% wrong. Rows stamped with
  // another currency render in that currency and get a badge, so stranded
  // history is visible instead of silently mixed into CAD totals.
  const rowCode = h.cur ? normalizeCurrencyCode(h.cur, bookCode) : bookCode;
  const rowCur = rowCode === bookCode ? cur : getSym(rowCode);
  const foreignPill = rowCode !== bookCode
    ? ` <span class="chip-status amber" title="Recorded in ${escapeHtml(rowCode)} — not yet restated into ${escapeHtml(bookCode)}">${escapeHtml(rowCode)}</span>`
    : '';
  const priceCell = isGrat ? '<span style="color:var(--os-muted);font-size:12.5px;">gifted</span>' : fmt(h.price, rowCur) + foreignPill;
  const totalCell = isGrat ? '—' : fmt(h.qty * h.price, rowCur);
  const rowStyle = isGrat ? ' style="font-style:italic;"' : '';
  const isWebsite = (h.chan === 'Website' || h.chan === 'Big Cartel') && !isGrat && !h.voided;
  const labelBtn = isWebsite
    ? (h.shipped
      ? `<button class="btn-hist-action shipped" ${on.click('openLabelModal', i)} title="Shipped${h.shippedDate ? ' on ' + fmtD(h.shippedDate) : ''}">✓ Shipped</button>`
      : isWebsiteFulfilled(h)
        ? `<button class="btn-hist-action ship" ${on.click('openLabelModal', i)} title="Packed on your website. Open this only if you are sending this one from here.">🌐 On website</button>`
        : `<button class="btn-hist-action ship" ${on.click('openLabelModal', i)} title="Print shipping label">📦 Ship</button>`)
    : '';

  const feeInfo = h.payment?.feeCurrency && Number(h.payment.fee) > 0 && !h.voided && window.IS_PUBLISHER && !isAuthor()
    ? `Stripe kept ${fmt(h.payment.fee, h.payment.feeCurrency)}` : '';
  const paymentInfo = [paymentSummary(h.payment, book, h), feeInfo].filter(Boolean).join(' · ');
  const shippingInfo = isWebsite ? renderOrderShippingSummary(h, postage()) : '';
  const notesText = escapeHtml(h.notes) || '<span class="hist-none">—</span>';
  // The publisher can open a website sale's order on the website itself.
  const websiteLink = h.webOrderId && window.IS_PUBLISHER && !isAuthor() ? openOnWebsiteHtml(h.webOrderId) : '';
  const notesCell = [
    notesText,
    paymentInfo ? `<span style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(paymentInfo)}</span>` : '',
    shippingInfo,
    websiteLink,
  ].filter(Boolean).join('<br>');
  const enteredBy = h.enteredBy || (h.artistPending ? 'Artist' : 'Publisher');
  const enteredByPill = `<span class="chip-status gray">${escapeHtml(enteredBy)}</span>`;
  const stockAfterVal = row._after ?? row.after ?? '—';
  return `<tr class="hist-row ${voided}"${rowStyle} data-sale-key="${escapeHtml(String(h.id || h.num || ''))}"><td class="mono mono-num">${escapeHtml(h.num)}${editBtn}</td><td>${chanCell}</td><td class="r mono-num" data-phone-qty="${escapeHtml(copiesLabel(h.qty))}">${h.voided ? '' : '-'}${h.qty}</td><td class="r mono-num">${priceCell}</td><td class="r mono-num money-cell">${totalCell}</td><td class="r mono-num">${stockAfterVal}</td><td style="font-size:13px;color:var(--os-muted);">${notesCell || '—'}</td><td style="font-size:13px;color:var(--os-muted);">${enteredByPill}</td><td style="font-size:13px;color:var(--os-muted);">${fmtD(h.date)} ${voidPill}</td><td>${labelBtn}${histTrailHtml(h)}</td></tr>`;
}

export function renderHist() {
  const s = getState(), book = getBook(), cur = book.currency;
  const bookCode = bookCurrencyCode(book);
  reconcileConsignmentMirrors(s);

  const pbSales = window.authorSubmissions[activeBook]?.sales || {};
  const pendingSales = Object.keys(pbSales).map(k => {
    const raw = JSON.parse(pbSales[k].data);
    return { ...raw, _subKey: k, pendingAuth: true, after: '?' };
  });

  if (histChanFilter && histChanFilter.bookId !== activeBook) histChanFilter = null;
  const chanFilter = histChanFilter ? histChanFilter.chan : null;

  // A search belongs to the book it was typed on. Carrying it across a book
  // switch would open the next book on a table that looks empty for no visible
  // reason.
  if (_histSearchBook !== activeBook) { _histSearch = ''; _histSearchBook = activeBook; }
  const searchQuery = _histSearch;
  const searchOn = historySearchIsActive(searchQuery);

  const fullTimeline = buildOrderTimeline(s, book);
  // A voided row drops out of the default view once it's stale, so old voids
  // don't pile up here forever — but a search is a deliberate lookup (an order
  // number, or even the word "void" itself), so it still runs over every row,
  // stale or not.
  const timeline = searchOn
    ? fullTimeline
    : fullTimeline.filter(r => !isVoidStale(r.type === 'consign' ? r.e : r.h));

  const rows = chanFilter !== null
    ? timeline.filter(r => r.type === 'hist' && (r.h.chan || '') === chanFilter)
    : timeline;
  let pend = pendingSales.map(h => ({ type: 'pending', h }));
  if (chanFilter !== null) pend = pend.filter(r => (r.h.chan || '') === chanFilter);
  const matchCount = rows.length + pend.length;
  const inScope = [...pend, ...rows];

  // The search runs over rows the channel filter has already narrowed, so the
  // two compose and the status line's count is honest about which slice it is
  // counting. Row descriptors are passed through untouched, so every row keeps
  // the index openEditHist() is keyed on.
  const combined = searchOn ? filterHistoryRows(inScope, searchQuery) : inScope;

  const describedSearch = describeHistorySearch(searchQuery, {
    shown: combined.length,
    total: inScope.length,
    scope: chanFilter !== null ? chanLabel(chanFilter) : '',
  });
  // Below the threshold the table is faster to read than to filter — but a
  // search that is already on always keeps its box, or clearing it would be
  // impossible.
  renderHistSearchBar({
    visible: searchOn || inScope.length >= HIST_SEARCH_MIN,
    described: describedSearch,
    query: searchQuery,
  });

  renderHistFilterBar(chanFilter, matchCount);
  renderImportNotice(s);
  renderHistReconciliationPanel(s, book, chanFilter, inScope, bookCode);

  const formatChannelBadge = (chanName) => {
    if (!chanName) return '<span class="ch-badge">—</span>';
    const c = String(chanName).trim();
    // The same colour as on the charts. Stripe's is the ink, too dark behind words, so it stays plain.
    const inColour = c === 'Stripe' ? '' : `style="--chan:${channelColor(IN_PERSON_CHANNELS.includes(c) ? 'In person' : c)}"`;
    if (c === 'Website' || c === 'Big Cartel') return `<span class="ch-badge ch-bc" ${inColour}><span class="ch-icon">🌐</span> Website</span>`;
    if (IN_PERSON_CHANNELS.includes(c)) return `<span class="ch-badge ch-pos" ${inColour}><span class="ch-icon">💳</span> In Person</span>`;
    if (c === 'Consignment' || c === 'Store') return `<span class="ch-badge ch-store" ${inColour}><span class="ch-icon">🏬</span> Store</span>`;
    if (c === 'Direct') return `<span class="ch-badge ch-direct" ${inColour}>Direct</span>`;
    return `<span class="ch-badge" ${inColour}>${escapeHtml(c)}</span>`;
  };

  // The query is part of the signature so a new search opens at the first page
  // rather than inheriting "showing 200 of 200" from the last one.
  // Built on the first website row that needs it, then shared by the rest.
  let postageList = null;
  const postage = () => (postageList ??= linkablePostageExpenses());

  const pageSig = `${activeBook}|${chanFilter ?? ''}|${searchQuery}`;
  if (_histPageSig !== pageSig) { _histLimit = HIST_PAGE; _histPageSig = pageSig; }
  const shownRows = combined.slice(0, _histLimit);
  const moreCount = combined.length - shownRows.length;
  const moreRow = moreCount > 0
    ? `<tr class="hist-more-row"><td colspan="10" style="text-align:center;padding:.9rem;"><button class="btn sm" ${on.click('showMoreHist')}>Show ${Math.min(HIST_PAGE, moreCount)} more</button> <button class="btn sm" ${on.click('showAllHist')}>Show all ${combined.length}</button> <span style="color:var(--os-muted);font-size:13px;margin-left:8px;">showing ${shownRows.length} of ${combined.length}</span></td></tr>`
    : '';

  draw($('hist-body'), combined.length
    ? shownRows.map((row) => renderHistRowHtml(row, { cur, bookCode, book, formatChannelBadge, postage })).join('') + moreRow
    : searchOn
      ? `<tr class="hist-empty-row"><td colspan="10">${histNoSearchMatchHtml(describedSearch)}</td></tr>`
      // Counted off the unfiltered timeline, not the stale-void-hidden one — a
      // book whose only orders are old voids still has orders on record, so it
      // must not be told this is a brand-new, never-sold book.
      : `<tr class="hist-empty-row"><td colspan="10">${histEmptyStateHtml(chanFilter, fullTimeline.length + pendingSales.length)}</td></tr>`);

  scheduleHistVoidSweep(fullTimeline);
}

/** Let the page's buttons reach this. */
export function startHistoryPage() {
  exposeToPage({ drillToChannel, clearHistChanFilter, histSearchInput, clearHistSearch, showMoreHist, showAllHist });
}
