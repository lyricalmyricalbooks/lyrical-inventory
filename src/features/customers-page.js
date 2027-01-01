// Customers: the page: its three tabs, the table of buyers, and the filters as they are pressed.
import { screens } from '../core/screens.js';
import { on } from '../lib/actions.js';
import { joinFilterLabels } from '../lib/customer-segment.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { fmtD } from '../lib/money.js';
import { coverStackHtml, personHtml, renderCustomerTiles } from './bento.js';
import { _custSpendStr, buildCustomerList } from './customers-buyers.js';
import {
  _custActiveFilters, _custApplyFilter, _custSyncBookFilterOptions, _renderCustFilterBar, _renderCustFilterToggle,
  custFilters,
} from './customers-filters.js';
import { _mailingAutoSync, mailingListHas, renderMailingList } from './customers-mailing.js';
import { renderCampaigns } from './customers-newsletters.js';
import { _isCustomerSuppressed } from './customers-unsubscribed.js';

let activeCustomersSubTab = 'audience';

export function switchCustomersSubTab(subTabName) {
  activeCustomersSubTab = subTabName;
  const subTabs = ['audience', 'mailing', 'campaign'];
  subTabs.forEach(tab => {
    const btn = document.getElementById('btn-custtab-' + tab);
    const sec = document.getElementById('cust-sec-' + tab);
    if (btn && sec) {
      if (tab === subTabName) {
        btn.classList.add('active');
        sec.style.display = 'block';
      } else {
        btn.classList.remove('active');
        sec.style.display = 'none';
      }
    }
  });

  if (subTabName === 'audience') {
    renderCustomersAudience();
  } else if (subTabName === 'mailing') {
    renderMailingList();
  } else if (subTabName === 'campaign') {
    renderCampaigns();
  }
}

export function renderCustomers() {
  switchCustomersSubTab(activeCustomersSubTab);
}

export function setCustomerBookFilter(v) { custFilters.bookId = v || ''; renderCustomers(); }
export function setCustomerChannelFilter(v) { custFilters.channel = v || ''; renderCustomers(); }
export function setCustomerSpendFilter(v) { custFilters.spend = v || ''; renderCustomers(); }
export function setCustomerOrdersFilter(v) { custFilters.orders = v || ''; renderCustomers(); }

// Drop one filter by the id describeCustomerFilters() stamped on its chip.
export function clearCustomerFilter(id) {
  if (id === 'search') {
    custFilters.search = '';
    const box = $('cust-search');
    if (box) box.value = '';
  } else if (id === 'book') { custFilters.bookId = ''; }
  else if (id === 'channel') { custFilters.channel = ''; }
  else if (id === 'spend') { custFilters.spend = ''; }
  else if (id === 'orders') { custFilters.orders = ''; }
  else { return; }
  renderCustomers();
}

// Back to everyone. The selects are re-synced from state by the renderer, but
// the search box is an uncontrolled input, so it has to be cleared by hand.
export function clearCustomerFilters() {
  Object.assign(custFilters, { search: '', bookId: '', channel: '', spend: '', orders: '' });
  const box = $('cust-search');
  if (box) box.value = '';
  renderCustomers();
}

// ⚡ Bolt Optimization: Debounce the buyer-search re-render. Each keystroke was
// synchronously re-running buildCustomerList() — a full scan of every book's
// order history, unapplied website orders, and the Stripe pull cache — plus a
// full innerHTML rebuild of the buyer table. Typing a short name (e.g. "sarah")
// fired that whole pipeline 5 times; waiting for a short pause in typing runs
// it once instead, with no change to the final filtered result.
let _custFilterDebounceTimer = null;
export function filterCustomers(v) {
  custFilters.search = v || '';
  clearTimeout(_custFilterDebounceTimer);
  _custFilterDebounceTimer = setTimeout(renderCustomers, 180);
}

export function renderCustomersAudience() {
  const body = $('cust-body');
  if (!body) return;
  _custSyncBookFilterOptions();

  const chanSel = $('cust-channel-filter');
  if (chanSel) chanSel.value = custFilters.channel;
  const spendSel = $('cust-spend-filter');
  if (spendSel) spendSel.value = custFilters.spend;
  const ordersSel = $('cust-orders-filter');
  if (ordersSel) ordersSel.value = custFilters.orders;

  const all = buildCustomerList();
  screens.renderCustomersStat(all);
  renderCustomerTiles(all, mailingListHas);
  _mailingAutoSync(all);
  const list = _custApplyFilter(all);
  // Use imperative counting to eliminate array allocation and reduce GC pressure
  let suppressedShown = 0;
  for (const r of list) {
    if (_isCustomerSuppressed(r.email)) suppressedShown++;
  }

  const activeFilters = _custActiveFilters();
  _renderCustFilterBar(list.length, all.length, activeFilters);
  _renderCustFilterToggle(activeFilters.length);

  const summary = $('cust-summary');
  if (summary) {
    const srcSet = new Set();
    all.forEach(r => r.sources.forEach(s => srcSet.add(s)));
    const srcStr = Array.from(srcSet).sort().join(', ') || '—';
    const filtered = activeFilters.length;
    summary.textContent = `${all.length} customer${all.length === 1 ? '' : 's'} with email`
      + (filtered ? ` · ${list.length} shown` : '')
      + (suppressedShown ? ` · ${suppressedShown} unsubscribed (excluded from export)` : '')
      + (all._noEmail ? ` · ${all._noEmail} order${all._noEmail === 1 ? '' : 's'} had no email` : '')
      + ` · from ${srcStr}`;
  }

  // The look sheets lay a table with buyers in it out as rows. A class, not
  // `:has(.cust-actions-cell)`: that made the browser restyle every screen.
  body.closest('table')?.classList.toggle('cust-tbl', list.length > 0);
  const rows = list.length
    ? list.map(r => {
      const sup = _isCustomerSuppressed(r.email);
      const emailCell = sup
        ? `<span style="text-decoration:line-through;color:var(--os-muted);">${escapeHtml(r.email)}</span> <span class="pill gray" style="font-size:12.5px;">unsubscribed</span>`
        : `<a href="mailto:${escapeHtml(r.email)}" style="color:var(--os-ink-hover);">${escapeHtml(r.email)}</a>`;
      const onList = mailingListHas(r.email);
      const listBtn = sup
        ? ''
        : (onList
          ? `<button class="btn sm cust-action-btn" disabled title="Already on your newsletter list" style="opacity:.55;">✓ On list</button>`
          : `<button class="btn sm cust-action-btn" ${on.click('addBuyerToMailingList', String(encodeURIComponent(r.email)))} title="Add to your newsletter list">＋ Newsletter</button>`);
      const supBtn = `<button class="btn sm cust-action-btn is-quiet" ${on.click('toggleCustomerSuppress', String(encodeURIComponent(r.email)))} title="${sup ? 'Allow emailing this buyer again' : 'Exclude from Copy emails & CSV export'}">${sup ? 'Re-subscribe' : 'Unsubscribe'}</button>`;
      return `<tr${sup ? ' style="opacity:.55;"' : ''}>
        <td class="lead-cell"><span class="ppl">${personHtml(r.name || r.email)}<span>${escapeHtml(r.name) || '<span style="color:var(--os-muted);/* faint-ok: em-dash placeholder */">—</span>'}${r.orders > 1 ? ' <span class="cust-again">Came back</span>' : ''}</span></span></td>
        <td>${emailCell}</td>
        <td class="r">${r.orders}</td>
        <td class="r">${r.units || '—'}</td>
        <td class="text-cell"><span class="bn-titled">${coverStackHtml([...r.bookIds])}<span>${escapeHtml(Array.from(r.books).join(', ')) || '—'}</span></span></td>
        <td class="r money-cell">${_custSpendStr(r.spend) || '—'}</td>
        <td class="date-cell">${r.last ? fmtD(r.last) : '—'}</td>
        <td>${Array.from(r.sources).map(s => `<span class="pill gray" style="font-size:12.5px;">${escapeHtml(s)}</span>`).join(' ')}</td>
        <td class="cust-actions-cell"><div class="cust-actions">${listBtn}${supBtn}</div></td>
      </tr>`;
    }).join('')
    : `<tr class="sys-empty-row"><td colspan="9">${_custEmptyHtml(all.length, activeFilters)}</td></tr>`;
  draw(body, rows);
}

/**
 * What the buyer table shows when it has no rows. Two genuinely different
 * situations, and telling them apart is the whole point:
 *
 *   • Filters are on → the buyers exist, they are just hidden. Naming the
 *     filters and offering one button back is the difference between a dead end
 *     and a two-second recovery — and it warns that Copy/Export/Email would
 *     reach nobody at all right now.
 *   • Nothing on record → an onboarding moment, so it points at the two ways
 *     buyers actually arrive rather than restating that the table is empty.
 */
export function _custEmptyHtml(total, activeFilters) {
  const active = Array.isArray(activeFilters) ? activeFilters : [];
  if (active.length) {
    const clause = escapeHtml(joinFilterLabels(active));
    const n = Number(total) || 0;
    return `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">🔍</div>
      <strong>No buyers match these filters</strong>
      <span>You have <strong class="mono-num">${n}</strong> buyer${n === 1 ? '' : 's'} on record, but none of them match ${clause}. Copy, export and email would reach nobody until you widen this.</span>
      <div class="sys-empty-actions">
        <button class="btn gold lg" ${on.click('clearCustomerFilters')}>✕ Show all buyers</button>
      </div>
    </div>`;
  }
  return `<div class="empty-state sys-empty">
    <div class="e-icon" aria-hidden="true">👥</div>
    <strong>No buyers with an email yet</strong>
    <span>Everyone who buys from you lands here the moment an email address is attached — apply a website order, take a checkout with an email on it, or pull your past buyers across from Stripe.</span>
    <div class="sys-empty-actions">
      <button class="btn gold lg" ${on.click('customerPullStripe')}>↻ Update from Stripe</button>
      <button class="btn lg" ${on.click('switchTab', 'pos')}>💳 Open checkout</button>
    </div>
  </div>`;
}
