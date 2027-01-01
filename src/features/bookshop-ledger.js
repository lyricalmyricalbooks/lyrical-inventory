// The consignment ledger under the bookshops: the table, its filter, its totals
// and its spreadsheet, and the Stores / Invoices / Ledger tabs a phone shows.
import { activeBook, getBook, getState } from '../core/store.js';
import { updateReturnPreview } from './bookshop-sales.js';
import { consignmentLedgerTotals, reconcileConsignmentMirrors } from '../lib/consignment.js';
import { consignmentFxSummary } from '../lib/consignment-fx.js';
import {
  LEDGER_TYPE_FILTERS, describeLedgerFilter, emptyLedgerFilter, filterLedgerEntries, ledgerFilterIsActive,
  ledgerStoreOptions, ledgerTotalsScope, ledgerTypeCounts,
} from '../lib/consignment-ledger-filter.js';
import { toCsv } from '../lib/csv.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { downloadCsv } from '../lib/download.js';
import { escapeHtml } from '../lib/html.js';
import { _prefersReducedMotion } from '../lib/modal.js';
import { fmt, fmtD, getBookCurrencyCode, getSym, normalizeCurrencyCode } from '../lib/money.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';

// A small clickable badge linking a ledger row back to its invoice; '' when
// unlinked. viewInvoice is global.
function invoiceBadgeHTML(invoiceId, invoiceNum) {
  if (!invoiceId || !invoiceNum) return '';
  return `<button class="pill gray" style="font-size:12.5px;cursor:pointer;margin-left:6px;" ${on.click('viewInvoice', String(invoiceId))}>🧾 ${escapeHtml(invoiceNum)}</button>`;
}

// The ledger sits directly under the Stores and Invoices panels, both of which
// already offer an icon, a sentence and a way forward when empty — this one
// said "No entries." and stopped, which read as unfinished next to them. The
// two routes into the ledger are shipping stock out and recording what sold,
// so those are the exits offered.
function consignmentLedgerEmptyHtml() {
  return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">📒</div>
      <strong>Nothing in the consignment ledger yet</strong>
      <span>Every shipment you send a store, every copy they sell and every book that comes back is recorded here, with what each sale still owes you.</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('openM', 'add-store')}>+ Add a store</button>
        <button class="btn lg" ${on.click('openBulkSend')}>📦 Send books out</button>
      </div>
    </div>`;
}

// The total the table never had. One row per currency the ledger was recorded
// in — deliberately not one combined figure, because adding CA$ to € would
// produce a number that is wrong in both.
function consignmentLedgerFootHtml(totals, scope = '') {
  if (!totals || !totals.length) return '';
  // When the table has been narrowed to one store, the totals underneath are
  // that store's — saying so inline is the difference between "the shops owe me
  // €84" and "this shop owes me €84", which are very different sentences to act
  // on.
  const scopeTag = scope ? ` <span class="ledger-total-scope">${escapeHtml(scope)}</span>` : '';
  return totals.map((t) => {
    const owed = t.outstanding ?? 0;
    const settled = t.paid ?? 0;
    const sym = getSym(t.code);
    const unpaid = t.outstandingCount ?? 0;
    const settledNote = settled > 0
      ? `${sym}${settled.toFixed(2)} settled`
      : 'nothing settled yet';
    // All-clear is worth stating outright: it is the answer to "is anyone
    // behind on paying me?", and a bare 0.00 does not read as reassurance.
    const label = owed > 0
      ? `Still owed to you${scopeTag}<span class="ledger-total-sub">${unpaid} unpaid sale${unpaid === 1 ? '' : 's'} · ${escapeHtml(settledNote)}</span>`
      : `All settled${scopeTag}<span class="ledger-total-sub">no unpaid sales · ${escapeHtml(settledNote)}</span>`;
    const valueClass = owed > 0 ? 'ledger-total-val is-owed' : 'ledger-total-val is-clear';
    const codeTag = totals.length > 1
      ? ` <span class="chip-status gray">${escapeHtml(t.code)}</span>`
      : '';
    return `<tr class="ledger-total-row">
        <td colspan="5" class="ledger-total-label">${label}</td>
        <td class="r mono-num ${valueClass}">${sym}${owed.toFixed(2)}</td>
        <td colspan="2">${owed > 0 ? '<span class="pill amber">● Outstanding</span>' : '<span class="pill green">✓ Clear</span>'}${codeTag}</td>
      </tr>`;
  }).join('');
}

// ── CONSIGNMENT LEDGER FILTER ───────────────────────────────────────────
// Which slice of the ledger is on screen. Carries the book it was set on for
// the same reason `histChanFilter` does: switching books must not leave a
// filter pointing at a store that belongs to a different title, which would
// render an empty table with no obvious cause.
let conLedgerFilter = { ...emptyLedgerFilter(), bookId: null };

function activeConLedgerFilter() {
  if (conLedgerFilter.bookId !== activeBook) conLedgerFilter = { ...emptyLedgerFilter(), bookId: activeBook };
  return conLedgerFilter;
}

function setConLedgerFilter(patch) {
  conLedgerFilter = { ...activeConLedgerFilter(), ...patch, bookId: activeBook };
  renderLedger();
}

function setConLedgerStore(storeId) {
  setConLedgerFilter({ storeId: storeId ? String(storeId) : null });
}

// Type chips and the unpaid chip are toggles, not a radio set: pressing the one
// that is already on clears it, which is what the ✕ the pressed state grows is
// promising.
function toggleConLedgerType(type) {
  const cur = activeConLedgerFilter();
  setConLedgerFilter({ type: cur.type === type ? null : type });
}

function toggleConLedgerUnpaid() {
  setConLedgerFilter({ unpaidOnly: !activeConLedgerFilter().unpaidOnly });
}

function clearConLedgerFilter() {
  conLedgerFilter = { ...emptyLedgerFilter(), bookId: activeBook };
  renderLedger();
}

// Jump from a store card straight to that store's rows. This is the whole point
// of the filter: the card says a shop owes you money, and this is the one click
// that shows which sales that is.
function showStoreLedger(storeId) {
  setConLedgerFilter({ storeId: storeId ? String(storeId) : null, type: null, unpaidOnly: false });
  // On a phone the ledger is its own section and its filter starts folded, so
  // open both before scrolling, or the jump lands on a hidden control.
  setConSection('ledger');
  setConLedgerFilterOpen(true);
  const wrap = $('con-ledger-filter');
  if (wrap && typeof wrap.scrollIntoView === 'function') {
    wrap.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }
  const sel = $('con-ledger-store');
  if (sel && typeof sel.focus === 'function') sel.focus({ preventScroll: true });
}

// ── Consignment sections on a phone ─────────────────────────────────────
// Stores, Invoices and Ledger take turns on a phone (the tab row is in
// index.html). Above 768px the CSS shows all three and this state is unused.
// The choice is remembered for the session, so a reload comes back to it. An
// Invoices choice falls back to Stores while the bills are not shown (non-
// publisher, or no single title open), and comes back once they are.
const CON_SECTIONS = ['stores', 'invoices', 'ledger'];
const CON_SECTION_KEY = 'lm-con-section';
function readConSectionChoice() {
  try {
    const v = sessionStorage.getItem(CON_SECTION_KEY);
    return CON_SECTIONS.includes(v) ? v : 'stores';
  } catch (_) {
    return 'stores';
  }
}
let conSectionChoice = null; // read from the session the first time it is needed
function applyConSection() {
  const panel = $('tab-consignment');
  if (!panel) return;
  conSectionChoice ??= readConSectionChoice();
  const invoicesSec = $('invoices-section');
  const invoicesShown = !!invoicesSec && invoicesSec.style.display !== 'none';
  const invoicesTab = $('con-tab-invoices');
  if (invoicesTab) invoicesTab.hidden = !invoicesShown;
  const active = conSectionChoice === 'invoices' && !invoicesShown ? 'stores' : conSectionChoice;
  panel.dataset.conActive = active;
  panel.querySelectorAll('[role="tab"][data-con-tab]').forEach((tab) => {
    const on = tab.dataset.conTab === active;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  });
}
function setConSection(name) {
  conSectionChoice = CON_SECTIONS.includes(name) ? name : 'stores';
  try { sessionStorage.setItem(CON_SECTION_KEY, conSectionChoice); } catch (_) { /* blocked: the choice lasts this visit */ }
  applyConSection();
}
// Arrow keys move between the tabs, as a tablist does; the focused tab opens.
function onConSectionTabKey(e) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')].filter((t) => !t.hidden);
  const at = tabs.indexOf(e.target);
  if (at < 0) return;
  const to = e.key === 'Home' ? 0
    : e.key === 'End' ? tabs.length - 1
      : (at + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  e.preventDefault();
  tabs[to].focus();
  setConSection(tabs[to].dataset.conTab);
}
// The count on each tab is the length the screen has just rendered, so it
// cannot disagree with the list under it. Empty when there is nothing to say.
function setConTabCount(name, n) {
  const el = document.querySelector(`[data-con-count="${name}"]`);
  if (el) el.textContent = Number.isFinite(n) && n > 0 ? String(n) : '';
}
// Phone: the ledger's filter controls start folded. The status line stays
// outside the fold so its live region keeps announcing.
function setConLedgerFilterOpen(open) {
  const bar = $('con-ledger-filter');
  if (!bar) return;
  bar.classList.toggle('is-open', !!open);
  $('con-ledger-filter-toggle')?.setAttribute('aria-expanded', String(!!open));
}
function toggleConLedgerFilter() {
  setConLedgerFilterOpen(!$('con-ledger-filter')?.classList.contains('is-open'));
}

// Run once by main.js at start-up: opens the remembered section and wires the
// two controls that are already on the page.
function initBookshops() {
  applyConSection();
  $('con-section-tabs')?.addEventListener('keydown', onConSectionTabKey);
  $('m-return')?.addEventListener('input', updateReturnPreview); // the number typed and the condition picked
}

/**
 * The controls above the ledger. Rebuilt on every ledger render so the store
 * picker and the chip counts can never describe a ledger that has since changed
 * underneath them.
 */
function renderLedgerFilterBar(entries, filter, stores, described) {
  const bar = $('con-ledger-filter');
  const controls = $('con-ledger-controls');
  const status = $('con-ledger-status');
  if (!bar || !controls || !status) return;
  // Nothing to narrow: one store and a handful of rows is faster to read than
  // to filter, and an inert control bar over an empty table reads as broken.
  // A filter that is already on always keeps the bar — hiding the only way to
  // clear it would strand the owner on a table they can't widen again.
  if (!described.active && (!entries.length || (stores.length < 2 && entries.length < 8))) {
    controls.innerHTML = '';
    status.innerHTML = '';
    bar.hidden = true;
    return;
  }
  bar.hidden = false;

  // Phone: the controls fold behind a button that says how many filters are on.
  const activeFilters = (filter.storeId ? 1 : 0) + (filter.type ? 1 : 0) + (filter.unpaidOnly ? 1 : 0);
  const toggle = $('con-ledger-filter-toggle');
  if (toggle) toggle.textContent = activeFilters ? `Filter · ${activeFilters} active` : 'Filter';

  const counts = ledgerTypeCounts(entries, { ...filter, type: null });
  const storeOpts = stores.map((st) => {
    const selected = filter.storeId && String(st.id) === String(filter.storeId) ? ' selected' : '';
    return `<option value="${escapeHtml(String(st.id))}"${selected}>${escapeHtml(st.name)} (${st.count})</option>`;
  }).join('');

  const typeChips = LEDGER_TYPE_FILTERS.map((t) => {
    const isOn = filter.type === t.key;
    const n = counts[t.key] ?? 0;
    // A type with no rows left under the current store is disabled rather than
    // hidden, so the row of chips keeps the same shape as you move between
    // stores instead of shuffling under the cursor.
    const dead = n === 0 && !isOn;
    return `<button type="button" class="ledger-toggle-btn${isOn ? ' is-on' : ''}" aria-pressed="${isOn ? 'true' : 'false'}"${dead ? ' disabled' : ''} ${on.click('toggleConLedgerType', String(t.key))} title="${isOn ? 'Showing only these — click to show every kind of entry again' : `Show only what was ${escapeHtml(t.label.toLowerCase())}`}"><span class="con-group-toggle-icon" aria-hidden="true">${t.glyph}</span>${escapeHtml(t.label)} <span class="ledger-chip-count mono-num">${n}</span></button>`;
  }).join('');

  const unpaidOn = !!filter.unpaidOnly;
  const unpaidCount = counts.unpaid ?? 0;
  const unpaidChip = (unpaidCount > 0 || unpaidOn)
    ? `<button type="button" class="ledger-toggle-btn is-alert${unpaidOn ? ' is-on' : ''}" aria-pressed="${unpaidOn ? 'true' : 'false'}" ${on.click('toggleConLedgerUnpaid')} title="${unpaidOn ? 'Showing only sales that have not been paid for — click to show every entry again' : 'Show only the sales a store still owes you for'}"><span class="con-group-toggle-icon" aria-hidden="true">⚠</span>Still unpaid <span class="ledger-chip-count mono-num">${unpaidCount}</span></button>`
    : '';

  const clearBtn = described.active
    ? `<button type="button" class="btn sm" ${on.click('clearConLedgerFilter')}>✕ Show everything</button>`
    : '';

  const chipParts = described.parts.length
    ? ` <span class="ledger-filter-scope">${described.parts.map((p) => escapeHtml(p)).join(' · ')}</span>`
    : '';

  controls.innerHTML = `<label class="ledger-filter-field">
        <span class="ledger-filter-label">Store</span>
        <select id="con-ledger-store" class="ledger-filter-select" ${on.change('setConLedgerStore', now('value'))}>
          <option value=""${filter.storeId ? '' : ' selected'}>All stores (${entries.length})</option>
          ${storeOpts}
        </select>
      </label>
      <div class="ledger-filter-chips">${typeChips}${unpaidChip}${clearBtn}</div>`;
  status.innerHTML = `<strong class="mono-num">${escapeHtml(described.headline)}</strong>${chipParts} <span class="ledger-filter-detail">${escapeHtml(described.detail)}</span>`;
}

// The ledger has rows, but not for what was asked. Says which filter is doing
// the hiding and offers the way back, rather than reading like a book with no
// consignment history at all.
function consignmentLedgerNoMatchHtml(described) {
  return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">🔍</div>
      <strong>No entries match this filter</strong>
      <span>${escapeHtml(described.detail)}</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('clearConLedgerFilter')}>✕ Show everything</button>
      </div>
    </div>`;
}

// Notes cell for a ledger row, with the shop's own currency and what was
// actually received underneath when either differs from the book's.
function consignNotesCell(e) {
  const fx = consignmentFxSummary(e, bookCurrencyCode(getBook()));
  const notes = escapeHtml(e.notes || '');
  if (!fx) return notes || '<span class="con-no-note">—</span>';
  return `${notes ? notes + '<br>' : ''}<span class="mono-num" style="font-size:12.5px;">${escapeHtml(fx)}</span>`;
}
function renderLedger() {
  const s = getState(), book = getBook(), cur = book.currency, b = $('ledger-body');
  const ledgerBookCode = bookCurrencyCode(book);
  // Same rule as the History table: an amount renders in the currency its row
  // was recorded in, so a pre-change entry can't masquerade as the new one.
  const ledgerCur = e => (e.cur && normalizeCurrencyCode(e.cur, ledgerBookCode) !== ledgerBookCode) ? getSym(e.cur) : cur;
  const foot = $('ledger-foot');
  setConTabCount('ledger', s.ledger.length);
  if (!s.ledger.length) {
    const bar = $('con-ledger-filter');
    if (bar) { bar.innerHTML = ''; bar.hidden = true; }
    b.innerHTML = `<tr class="ledger-empty-row"><td colspan="8">${consignmentLedgerEmptyHtml()}</td></tr>`;
    if (foot) foot.innerHTML = '';
    return;
  }

  // The filter narrows which rows are painted and which rows the totals are
  // taken over. It never re-orders, re-tallies or mutates the ledger — the loop
  // below still walks `s.ledger` itself, so every row keeps the index
  // `openEditLedger()` needs.
  const filter = activeConLedgerFilter();
  const stores = ledgerStoreOptions(s.ledger);
  const matched = filterLedgerEntries(s.ledger, filter);
  const visible = ledgerFilterIsActive(filter) ? new Set(matched) : null;
  const storeName = filter.storeId
    ? (stores.find((st) => String(st.id) === String(filter.storeId))?.name ?? '')
    : '';
  const described = describeLedgerFilter(filter, { shown: matched.length, total: s.ledger.length, storeName });
  renderLedgerFilterBar(s.ledger, filter, stores, described);

  if (!matched.length) {
    b.innerHTML = `<tr class="ledger-empty-row"><td colspan="8">${consignmentLedgerNoMatchHtml(described)}</td></tr>`;
    if (foot) foot.innerHTML = '';
    return;
  }

  const pill = e => {
    if (e.voided) return '<span class="void-badge">Void</span>';
    if (e.type === 'Shipment') return '<span class="pill blue">Sent</span>';
    if (e.status === 'paid') return '<span class="pill green">Paid</span>';
    if (e.status === 'pending') return '<span class="pill amber">Pending</span>';
    if (e.status === 'restocked') return '<span class="pill green">Restocked</span>';
    if (e.status === 'written off') return '<span class="pill red">Written off</span>';
    return `<span class="pill gray">${e.status}</span>`;
  };
  // ⚡ Bolt Optimization: Use backward loop to avoid multiple array allocations from .map().reverse().map()
  let html = '';
  for (let i = s.ledger.length - 1; i >= 0; i--) {
    const e = s.ledger[i];
    if (visible && !visible.has(e)) continue;
    const voided = e.voided ? ' voided' : '';
    const editBtn = `<button class="edit-btn" ${on.click('openEditLedger', i)} title="Edit entry" aria-label="Edit entry">✎</button>`;
    // Cross-link Sale rows back to the invoice that bills them (absent id → '').
    const invBadge = e.type === 'Sale' ? invoiceBadgeHTML(e.invoiceId, e.invoiceNum) : '';
    html += `<tr class="${voided}"><td class="mono-num" style="font-size:13px;color:var(--os-muted);">${fmtD(e.date)}</td><td style="font-weight:600;">${escapeHtml(e.storeName)}${editBtn}</td><td>${escapeHtml(e.type)}</td><td class="r">${e.qty}</td><td class="r">${e.type === 'Sale' ? e.rate + '%' : '—'}</td><td class="r" style="font-weight:600;">${e.amountDue > 0 ? fmt(e.amountDue, ledgerCur(e)) : '—'}</td><td style="font-size:13px;color:var(--os-muted);">${consignNotesCell(e)}</td><td>${pill(e)}${e.status === 'pending' && !e.voided ? ` <button class="btn sm" style="margin-left:6px;" ${on.click('markPaid', e.id)}>Mark paid</button>` : ''}${invBadge}</td></tr>`;
  }
  b.innerHTML = html;
  if (foot) foot.innerHTML = consignmentLedgerFootHtml(consignmentLedgerTotals(matched, ledgerBookCode), ledgerTotalsScope(filter, storeName));
}

// Export the current book's consignment ledger (shipments, sales, returns) as a
// CSV for accounting — independent of the full Google Sheets sync so it works
// offline and without a connected sheet.
function exportConsignmentLedgerCSV() {
  const s = getState(), book = getBook(), rows = s.ledger || [];
  if (!rows.length) { showToast('No ledger entries to export', 'warn'); return; }
  // Refresh each Sale's invoice number from its live invoice before exporting so
  // accountants reconciling the CSV see which invoice billed each sale.
  reconcileConsignmentMirrors(s);
  const curCode = getBookCurrencyCode(book);
  const header = ['Date', 'Store', 'Type', 'Qty', 'Commission %', 'Due to you', 'Currency', 'Status', 'Voided', 'Invoice', 'Notes'];
  // Chronological order (the on-screen table shows newest first; a CSV reads
  // better oldest→newest for a running statement).
  const sorted = [...rows].sort((a, b) => { const da = a.date || '', db = b.date || ''; return da < db ? -1 : da > db ? 1 : 0; });
  const out = [header];
  for (const e of sorted) {
    out.push([
      e.date || '',
      e.storeName || '',
      e.type || '',
      e.qty ?? '',
      e.type === 'Sale' ? (e.rate ?? '') : '',
      e.amountDue ? Number(e.amountDue).toFixed(2) : '',
      normalizeCurrencyCode(e.cur, curCode),
      e.voided ? 'VOID' : (e.status || ''),
      e.voided ? 'YES' : '',
      e.invoiceNum || '',
      e.notes || ''
    ]);
  }
  const slug = String(book.id || book.title || 'book').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  downloadCsv(toCsv(out), `consignment-ledger-${slug}-${today()}.csv`);
  showToast('✓ Consignment ledger exported');
}

export {
  applyConSection,
  clearConLedgerFilter,
  exportConsignmentLedgerCSV,
  initBookshops,
  invoiceBadgeHTML,
  renderLedger,
  setConLedgerStore,
  setConSection,
  setConTabCount,
  showStoreLedger,
  toggleConLedgerFilter,
  toggleConLedgerType,
  toggleConLedgerUnpaid,
};
