// Pure, DOM-free HTML renderers for Enterprise Bank Check screens:
// Account cards, search/filter/sort toolbar, sticky bulk bar, Money-In deposits,
// sortable All Register table, Statement-Cycle Reconciliation workspace,
// Multi-Condition Priority Rules builder, 3-tab Details/Split/Match drawer,
// and Audit Log drawer.
// Uses Folio tokens only and delegated data-bank-* attributes (zero inline handlers).

import { escapeHtml as esc } from './html.js';
import { bankDay } from './bank-day.js';
import { prettyShop } from './bank-names.js';
import { letterHtml } from './letter-tile.js';
import { toCents, fromCents } from './cents.js';
import { accountOf } from './bank-combine.js';
import {
  BANK_RULE_FIELDS,
  BANK_RULE_TEXT_OPS,
  BANK_RULE_AMOUNT_OPS,
  orderedBankRules,
  describeBankRule,
} from './bank-rules.js';
import { OTHER_INCOME_CATEGORIES, sumDeposits } from './bank-deposits.js';
import { nothingEntered } from './bank-reconcile.js';

const money = (amount, currency = 'CAD') => {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat('en-CA', { style: 'currency', currency: currency || 'CAD' }).format(n);
  } catch {
    return `${currency || 'CAD'} ${n.toFixed(2)}`;
  }
};

const shortDay = iso => (iso ? bankDay(iso) : '—');

/** The bank's own words, only when they say more than the shop's name. */
export const bankWords = (raw, payee) => (raw && !String(raw).toLowerCase().startsWith(String(payee || '').toLowerCase()) ? String(raw) : '');

const statusTone = status => (/filed|matched|ledger|done|reconciled/i.test(status || '') ? 'emerald' : /review|missing/i.test(status || '') ? 'amber' : 'gray');

const shortTime = ms => {
  const d = new Date(Number(ms) || 0);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} ${d.toTimeString().slice(0, 5)}`;
};

/**
 * Scrollable account balance & status cards row.
 */
export function renderAccountCards({
  accounts = [],
  selectedAccount = '',
  openingEditFor = '',
  accountMeta = {},
  currency = 'CAD',
}) {
  if (!accounts.length) return '';
  const totalUnreviewed = accounts.reduce((s, a) => s + (a.unreviewedCount || 0), 0);
  const totalLines = accounts.reduce((s, a) => s + (a.totalLines || 0), 0);
  const netCashCents = accounts.reduce((s, a) => {
    const c = toCents(a.registerBalance);
    return s + (a.accountKind === 'credit' ? -c : c);
  }, 0);

  const allCard = `<div class="bank-account-card ${selectedAccount === '' ? 'is-active' : ''}">
    <button type="button" class="bank-account-card-hit" data-bank-account-card="" aria-pressed="${selectedAccount === ''}">
      <span class="bank-account-card-top">
        <strong>All accounts</strong>
        <span class="chip-status sm">${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}</span>
      </span>
      <span class="bank-account-card-bal">${esc(money(fromCents(netCashCents), currency))}</span>
      <span class="bank-account-card-meta">${totalUnreviewed} to review · ${totalLines} total lines</span>
    </button>
  </div>`;

  const cards = accounts.map(acc => {
    const active = selectedAccount === acc.account;
    const isCredit = acc.accountKind === 'credit';
    const meta = accountMeta?.[acc.account] || {};
    const reconNote = acc.lastLockedRecon
      ? `Reconciled ${shortDay(acc.lastLockedRecon.statementDate)}`
      : (acc.hasAnchor ? `Opening ${money(acc.openingBalance, currency)}` : 'Set opening balance');

    const editForm = openingEditFor === acc.account
      ? `<div class="bank-opening-form">
          <label class="bank-rule-field"><span>Opening balance</span><input type="number" inputmode="decimal" step="0.01" data-bank-opening-balance value="${esc(String(meta.openingBalance ?? acc.openingBalance ?? 0))}"></label>
          <label class="bank-rule-field"><span>As of date</span><input type="date" data-bank-opening-date value="${esc(String(meta.openingDate || acc.openingDate || ''))}"></label>
          <label class="bank-rule-field"><span>Account type</span><select data-bank-opening-kind>
            <option value="checking" ${!isCredit ? 'selected' : ''}>Checking / Bank</option>
            <option value="credit" ${isCredit ? 'selected' : ''}>Credit Card</option>
          </select></label>
          <div class="bank-opening-actions">
            <button type="button" class="btn sm gold" data-bank-opening-save="${esc(acc.account)}">Save</button>
            <button type="button" class="btn sm quiet" data-bank-opening-cancel>Cancel</button>
          </div>
        </div>`
      : '';

    return `<div class="bank-account-card ${active ? 'is-active' : ''}">
      <button type="button" class="bank-account-card-hit" data-bank-account-card="${esc(acc.account)}" aria-pressed="${active}">
        <span class="bank-account-card-top">
          <strong>${esc(acc.account)}</strong>
          <span class="chip-status sm ${isCredit ? 'amber' : 'emerald'}">${isCredit ? 'Credit Card' : 'Bank'}</span>
        </span>
        <span class="bank-account-card-bal">${esc(money(acc.registerBalance, currency))}</span>
        <span class="bank-account-card-meta">${acc.unreviewedCount ? `${acc.unreviewedCount} to review` : 'All sorted'} · ${esc(reconNote)}</span>
      </button>
      <div class="bank-account-card-foot">
        <button type="button" class="btn sm quiet" data-bank-opening-open="${esc(acc.account)}">Opening balance</button>
        <button type="button" class="btn sm quiet" data-bank-recon-jump="${esc(acc.account)}">Reconcile</button>
      </div>
      ${editForm}
    </div>`;
  }).join('');

  return `<section class="bank-accounts" aria-label="Accounts summary">
    <div class="bank-accounts-grid">${allCard}${cards}</div>
  </section>`;
}

/**
 * Slim account filter chip strip shown above sorting views.
 */
export function renderAccountChips({
  accounts = [],
  selectedAccount = '',
}) {
  if (!accounts.length || accounts.length < 2) return '';
  const totalUnreviewed = accounts.reduce((s, a) => s + (a.unreviewedCount || 0), 0);
  const allChip = `<button type="button" class="bank-acct-chip" data-bank-account-card="" aria-pressed="${selectedAccount === ''}">
    <span>All accounts</span>${totalUnreviewed ? `<span class="bank-count">${totalUnreviewed}</span>` : ''}
  </button>`;
  const chips = accounts.map(acc => {
    const active = selectedAccount === acc.account;
    const isCredit = acc.accountKind === 'credit';
    return `<button type="button" class="bank-acct-chip${isCredit ? ' is-credit' : ''}" data-bank-account-card="${esc(acc.account)}" aria-pressed="${active}">
      <span>${esc(acc.account)}</span>${acc.unreviewedCount ? `<span class="bank-count">${acc.unreviewedCount}</span>` : ''}
    </button>`;
  }).join('');
  return `<div class="bank-account-chips" role="group" aria-label="Filter by account">${allChip}${chips}</div>`;
}

/**
 * Search, sort, optional Group shops toggle, and collapsible Filters panel
 * (direction, status, min/max $, Reset, Export CSV, Audit log).
 */
export function renderEnterpriseToolbar(/** @type {{ filters?: Record<string, any>, sort?: Record<string, any>, auditCount?: number, showAudit?: boolean, filtersOpen?: boolean, groupShops?: boolean, showGroupToggle?: boolean, hidePersonal?: boolean, showHidePersonal?: boolean, accountChips?: string }} */ {
  filters = {},
  sort = { col: 'date', dir: 'desc' },
  auditCount = 0,
  showAudit = false,
  filtersOpen = false,
  groupShops = true,
  showGroupToggle = false,
  hidePersonal = false,
  showHidePersonal = false,
  accountChips = '',
}) {
  const sortVal = `${sort.col || 'date'}-${sort.dir || 'desc'}`;
  const activeFilterCount = [
    filters.dir && filters.dir !== 'all',
    filters.status && filters.status !== 'all',
    filters.minAmt !== '' && filters.minAmt != null,
    filters.maxAmt !== '' && filters.maxAmt != null,
    showHidePersonal && hidePersonal,
  ].filter(Boolean).length;
  const hasFilters = Boolean(filters.search || activeFilterCount);

  return `<section class="bank-ent-toolbar" aria-label="Search and filter bank transactions">
    <div class="bank-ent-primary">
      <label class="bank-ent-search">
        <span class="sr-only">Search transactions</span>
        <input type="search" data-bank-search value="${esc(filters.search || '')}" placeholder="Search shop, memo, or $amount…" autocomplete="off">
      </label>
      ${accountChips}
      <div class="bank-ent-quick">
        <label class="bank-ent-ctl">
          <span class="sr-only">Sort order</span>
          <select data-bank-sort aria-label="Sort order">
            <option value="date-desc" ${sortVal === 'date-desc' ? 'selected' : ''}>Newest first</option>
            <option value="date-asc" ${sortVal === 'date-asc' ? 'selected' : ''}>Oldest first</option>
            <option value="amount-desc" ${sortVal === 'amount-desc' ? 'selected' : ''}>Largest first</option>
            <option value="amount-asc" ${sortVal === 'amount-asc' ? 'selected' : ''}>Smallest first</option>
            <option value="payee-asc" ${sortVal === 'payee-asc' ? 'selected' : ''}>Payee A–Z</option>
            <option value="count-desc" ${sortVal === 'count-desc' ? 'selected' : ''}>Most charges</option>
            <option value="account-asc" ${sortVal === 'account-asc' ? 'selected' : ''}>Account A–Z</option>
          </select>
        </label>
        ${showGroupToggle ? `<button type="button" class="btn sm bank-toggle-btn" data-bank-group-toggle aria-pressed="${groupShops}">Group shops</button>` : ''}
        <button type="button" class="btn sm bank-toggle-btn" data-bank-filters-toggle aria-expanded="${filtersOpen}">Filters${activeFilterCount ? ` <span class="bank-count">${activeFilterCount}</span>` : ''}</button>
        ${hasFilters ? '<button type="button" class="btn sm quiet" data-bank-filter-clear>Reset</button>' : ''}
      </div>
    </div>
    ${filtersOpen ? `<div class="bank-ent-filters-panel">
      <label class="bank-ent-ctl">
        <span class="bank-ent-lbl">Money</span>
        <select data-bank-filter-dir aria-label="Money direction">
          <option value="all" ${(!filters.dir || filters.dir === 'all') ? 'selected' : ''}>All money</option>
          <option value="out" ${filters.dir === 'out' ? 'selected' : ''}>Money out</option>
          <option value="in" ${filters.dir === 'in' ? 'selected' : ''}>Money in</option>
        </select>
      </label>
      <label class="bank-ent-ctl">
        <span class="bank-ent-lbl">Status</span>
        <select data-bank-filter-status aria-label="Status filter">
          <option value="all" ${(!filters.status || filters.status === 'all') ? 'selected' : ''}>All statuses</option>
          <option value="unreviewed" ${filters.status === 'unreviewed' ? 'selected' : ''}>Needs review</option>
          <option value="matched" ${filters.status === 'matched' ? 'selected' : ''}>Matched / Filed</option>
          <option value="reconciled" ${filters.status === 'reconciled' ? 'selected' : ''}>Reconciled (R)</option>
          <option value="unreconciled" ${filters.status === 'unreconciled' ? 'selected' : ''}>Unreconciled</option>
          <option value="missing-receipt" ${filters.status === 'missing-receipt' ? 'selected' : ''}>Missing receipt</option>
        </select>
      </label>
      <label class="bank-ent-amt">
        <span class="bank-ent-lbl">Min $</span>
        <input type="number" inputmode="decimal" step="0.01" data-bank-filter-min value="${esc(filters.minAmt || '')}" placeholder="0" aria-label="Minimum amount">
      </label>
      <label class="bank-ent-amt">
        <span class="bank-ent-lbl">Max $</span>
        <input type="number" inputmode="decimal" step="0.01" data-bank-filter-max value="${esc(filters.maxAmt || '')}" placeholder="Any" aria-label="Maximum amount">
      </label>
      ${showHidePersonal ? `<label class="bank-ent-check"><input type="checkbox" data-bank-hide-personal ${hidePersonal ? 'checked' : ''}><span>Hide personal</span></label>` : ''}
      <div class="bank-ent-panel-actions">
        <button type="button" class="btn sm quiet" data-bank-export-csv>Export CSV</button>
        <button type="button" class="btn sm quiet" data-bank-audit-toggle aria-expanded="${showAudit}">Audit log <span class="bank-count">${auditCount}</span></button>
      </div>
    </div>` : ''}
  </section>`;
}

/**
 * Sticky batch action bar when one or more rows are checked.
 */
export function renderBulkBar({
  selectedIds = new Set(),
  selectedTotal = 0,
  categories = [],
  currency = 'CAD',
}) {
  if (!selectedIds || !selectedIds.size) return '';
  return `<div class="bank-bulk-bar" role="region" aria-label="Batch actions">
    <div class="bank-bulk-summary">
      <strong>${selectedIds.size} selected</strong>
      <span class="bank-meta">${esc(money(selectedTotal, currency))} total</span>
      <button type="button" class="btn sm quiet" data-bank-select-all>Select visible</button>
      <button type="button" class="btn sm quiet" data-bank-select-clear>Clear</button>
    </div>
    <div class="bank-bulk-actions">
      <button type="button" class="btn sm gold" data-bank-bulk="personal">Personal</button>
      <select data-bank-bulk-cat aria-label="Batch business category">
        <option value="">Category (optional)…</option>
        ${categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
      </select>
      <button type="button" class="btn sm" data-bank-bulk="business">File as Business</button>
      <button type="button" class="btn sm" data-bank-bulk="transfer">Transfer</button>
      <button type="button" class="btn sm quiet" data-bank-bulk="back">Move back</button>
      <button type="button" class="btn sm quiet" data-bank-export-selected>Export CSV</button>
    </div>
  </div>`;
}

/** Whether the deposit's own name already says how it was paid ("Stripe Payout"). */
const saysSo = (payee, proc) => String(payee || '').toLowerCase().replace(/[^a-z]/g, '').includes(proc.processor);

/**
 * Money In (Deposits, Payouts, Consignment Payments, Other Income) tab view.
 */
export function renderDepositsView({
  deposits = { ready: [], review: [], matched: [], filedIncome: [], transferIn: [], ownerContrib: [], skipped: [], all: [] },
  currency = 'CAD',
  memos = {},
  depositCats = {},
  reconciledMap = new Map(),
  selectedIds = new Set(),
  openMenuId = '',
  activeLineId = '',
}) {
  const totalIn = sumDeposits(deposits.all);
  const matchedCnt = deposits.matched.length + deposits.filedIncome.length;
  const summary = `<p class="bank-dep-summary" role="status">
    <strong>${esc(money(totalIn, currency))}</strong> money in
    <span class="bank-meta">· ${deposits.all.length} deposit${deposits.all.length === 1 ? '' : 's'} · ${deposits.ready.length} ready · ${deposits.review.length} to review · ${matchedCnt} matched</span>
  </p>`;

  if (!deposits.all.length) {
    return `${summary}<div class="bank-empty"><p class="bank-hello-title">No money-in transactions in this view</p><p class="finder-note">Deposits, Stripe/Big Cartel payouts, consignment payments, author repayments, and vendor refunds show up here once imported.</p></div>`;
  }

  const rowHtml = (row, mode) => {
    const l = row.line;
    const lockedRecon = reconciledMap.get(String(l.id));
    const memoVal = typeof memos?.[l.id] === 'string' ? memos[l.id] : (memos?.[l.id]?.value || '');
    const catVal = (typeof depositCats?.[l.id] === 'string' ? depositCats[l.id] : depositCats?.[l.id]?.value) || row.hint?.cat || 'Other Business Income';
    const rawDesc = l.bankText || l.description || '';
    const subParts = [shortDay(l.date), row.account || accountOf(l).name];
    if (bankWords(rawDesc, row.payee)) subParts.push(rawDesc);

    const matchNote = row.bestMatch
      ? `<div class="bank-note bank-guess"><span class="chip-status emerald sm">Match</span><span class="bank-guess-as">${esc(row.bestMatch.label)}</span><span class="bank-why">${esc(row.bestMatch.sublabel || '')}${toCents(row.bestMatch.amount) === toCents(row.amount) ? '' : `${row.bestMatch.sublabel ? ' · ' : ''}${esc(money(row.bestMatch.amount, l.currency || currency))}`}</span></div>`
      : (mode === 'open' && row.hint
        ? `<div class="bank-note bank-guess"><span class="chip-status sm">Looks like</span><span class="bank-guess-as">${esc(row.hint.label)}</span><span class="bank-why">${esc(row.hint.why)}</span></div>`
        : '');
    const procChip = row.proc && !saysSo(row.payee, row.proc) ? `<span class="chip-status gray sm">${esc(row.proc.label)}</span>` : '';
    const reconChip = lockedRecon ? '<span class="chip-status emerald sm bank-recon-badge" title="Locked in reconciliation">R</span>' : '';
    const menuOpen = openMenuId === l.id;
    const kbCls = activeLineId === l.id ? ' is-kb-focus' : '';

    let controls = '';
    if (mode === 'open') {
      const moreMenu = `<span class="bank-menu-wrap">
        <button type="button" class="btn sm quiet bank-menu-trigger" data-bank-menu-toggle="${esc(l.id)}" aria-expanded="${menuOpen}" aria-haspopup="menu" aria-label="More actions for ${esc(row.payee || 'deposit')}">⋯</button>
        ${menuOpen ? `<div class="bank-more-menu" role="menu" aria-label="More deposit actions">
          ${row.bestMatch || row.hint ? `<button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="payout" data-line="${esc(l.id)}">Sales payout</button>` : ''}
          <button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="consignment" data-line="${esc(l.id)}">Consignment payment</button>
          <button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="debt_repayment" data-line="${esc(l.id)}">Author debt repayment</button>
          <div class="bank-menu-cat">
            <label><span>Other income category</span>
              <select data-bank-dep-cat="${esc(l.id)}" aria-label="Other income category">${OTHER_INCOME_CATEGORIES.map(c => `<option value="${esc(c)}" ${c === catVal ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
            </label>
            <button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="other_income" data-line="${esc(l.id)}">File as other income</button>
          </div>
          <button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="transfer_in" data-line="${esc(l.id)}">Transfer in</button>
          <button type="button" class="bank-menu-item" role="menuitem" data-bank-dep-answer="owner_contrib" data-line="${esc(l.id)}">Owner funds (non-taxable)</button>
          <button type="button" class="bank-menu-item bank-menu-sep" role="menuitem" data-bank-inspect="${esc(l.id)}">Find match / Memo…</button>
        </div>` : ''}
      </span>`;

      if (row.bestMatch) {
        controls = `<div class="bank-actions bank-actions-pick">
          <button type="button" class="btn sm gold" data-bank-dep-accept="${esc(l.id)}" data-match-answer="${esc(row.bestMatch.answer || 'payout')}" data-match-id="${esc(row.bestMatch.id)}">Accept match</button>
          <button type="button" class="btn sm" data-bank-dep-answer="skip" data-line="${esc(l.id)}">Personal</button>
          ${moreMenu}
        </div>`;
      } else if (row.hint) {
        controls = `<div class="bank-actions bank-actions-pick">
          <button type="button" class="btn sm gold" data-bank-dep-yes="${esc(l.id)}" aria-label="Yes, ${esc(row.payee)} is: ${esc(row.hint.label)}">Yes</button>
          ${row.hint.answer === 'skip' ? '' : `<button type="button" class="btn sm" data-bank-dep-answer="skip" data-line="${esc(l.id)}">Personal</button>`}
          ${moreMenu}
        </div>`;
      } else {
        controls = `<div class="bank-actions">
          <span class="bank-answers bank-seg" role="group" aria-label="Classify ${esc(row.payee || 'deposit')}">
            <button type="button" class="bank-seg-btn" data-bank-dep-answer="skip" data-line="${esc(l.id)}">Personal</button>
            <button type="button" class="bank-seg-btn" data-bank-dep-answer="payout" data-line="${esc(l.id)}">Sales payout</button>
          </span>
          ${moreMenu}
        </div>`;
      }
    } else {
      const statusLabel = row.isFiledIncome
        ? `Filed in Other Income (${catVal})`
        : (row.ans === 'payout' ? 'Sales payout match'
          : row.ans === 'consignment' ? 'Consignment payment match'
          : row.ans === 'debt_repayment' ? 'Author debt repayment'
          : row.ans === 'refund' || row.refundChargeId ? 'Expense refund'
          : row.ans === 'transfer_in' || (!row.ans && !row.linked) ? 'Transfer between your accounts'
          : row.ans === 'owner_contrib' ? 'Owner contribution (non-taxable)'
          : 'Personal / Ignored');
      controls = `<div class="bank-note"><span class="chip-status sm">${esc(statusLabel)}</span>${row.linked ? ` · ${esc(row.linkedLabel)}` : ''}</div>
        <div class="bank-actions bank-actions-quiet">
          <button type="button" class="btn sm quiet" data-bank-inspect="${esc(l.id)}">Details</button>
          <button type="button" class="btn sm quiet" data-bank-dep-back="${esc(l.id)}">Move back</button>
        </div>`;
    }

    return `<li class="bank-row ${mode === 'open' ? 'bank-row-review' : ''}${kbCls}" data-bank-line="${esc(l.id)}">
      <div class="bank-line has-letter"><input type="checkbox" class="bank-row-chk" data-bank-select="${esc(l.id)}" aria-label="Select ${esc(row.payee)}" ${selectedIds.has(l.id) ? 'checked' : ''}>${letterHtml(row.payee || 'Deposit')}
        <strong class="bank-shop">
          <span class="bank-shop-text">${esc(row.payee || 'Deposit')} ${procChip}${reconChip}</span>
        </strong>
        <span class="bank-meta">${esc(subParts.filter(Boolean).join(' · '))}${memoVal ? ` · Memo: ${esc(memoVal)}` : ''}</span>
      </div>
      <span class="bank-amount bank-amount-in">+${esc(money(row.amount, l.currency || currency))}</span>
      ${matchNote}
      ${controls}
    </li>`;
  };

  const sec = (title, sub, list, mode, headAction = '') => (!list.length ? '' : `<section class="bank-section">
    <div class="bank-section-head${headAction ? ' bank-section-head-cta' : ''}">
      <div class="bank-ready-head-copy"><h4>${esc(title)} <span class="bank-count">${list.length}</span></h4><p>${esc(sub)}</p></div>
      ${headAction}
    </div>
    <ul class="bank-rows">${list.map(r => rowHtml(r, mode)).join('')}</ul>
  </section>`);

  const depSweepBtn = deposits.review.length > 1
    ? `<button type="button" class="btn sm" data-bank-dep-sweep-personal>Mark these ${deposits.review.length} as Personal</button>`
    : '';

  return `${summary}
    ${sec('Ready for your yes', 'The app has worked out what these look like. Check, then say yes.', deposits.ready, 'open')}
    ${sec('What are these?', 'Nothing in your books matches them. Other kinds of income are under ⋯.', deposits.review, 'open', depSweepBtn)}
    ${sec('Matched & filed income', 'Linked to payouts, consignment payments, or Tax Centre Other Income.', [...deposits.matched, ...deposits.filedIncome], 'done')}
    ${sec('Transfers & owner funds', 'Excluded from taxable revenue.', [...deposits.transferIn, ...deposits.ownerContrib], 'done')}
    ${deposits.skipped.length ? `<details class="finder-failures bank-list"><summary><span class="finder-failures-sum">Personal &amp; ignored deposits <span class="bank-count">${deposits.skipped.length}</span></span></summary><ul class="bank-rows">${deposits.skipped.map(r => rowHtml(r, 'done')).join('')}</ul></details>` : ''}`;
}

/**
 * Full sortable Bank Register table view across all filtered transactions.
 */
export function renderRegisterView({
  rows = [],
  sort = { col: 'date', dir: 'desc' },
  selectedIds = new Set(),
  currency = 'CAD',
}) {
  if (!rows.length) {
    return '<div class="bank-empty"><p class="bank-hello-title">No transactions match these filters</p><p class="finder-note">Try clearing a filter or widening the date range.</p></div>';
  }

  const ariaSort = col => (sort.col === col ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
  const arrow = col => (sort.col === col ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '');

  const trs = rows.map(r => {
    const l = r.line;
    const isIn = r.direction === 'in';
    const amtText = `${isIn ? '+' : '−'}${money(Math.abs(Number(l.amount) || 0), l.currency || currency)}`;
    const subParts = [bankWords(r.rawBankText, r.payee), r.memo ? `Memo: ${r.memo}` : ''].filter(Boolean);
    return `<tr data-bank-line="${esc(l.id)}">
      <td><input type="checkbox" class="bank-row-chk" data-bank-select="${esc(l.id)}" aria-label="Select ${esc(r.payee)}" ${selectedIds.has(l.id) ? 'checked' : ''}></td>
      <td class="bank-td-nowrap">${esc(shortDay(l.date))}</td>
      <td>${esc(r.account)}</td>
      <td>
        <div class="bank-td-payee">${esc(r.payee)}</div>
        ${subParts.length ? `<div class="bank-meta">${esc(subParts.join(' · '))}</div>` : ''}
      </td>
      <td><span class="chip-status ${statusTone(r.status)} sm">${esc(r.status)}</span>${r.category ? ` <span class="bank-meta">${esc(r.category)}</span>` : ''}${r.bookTitle ? ` <span class="chip-status sm">${esc(r.bookTitle)}</span>` : ''}</td>
      <td class="r bank-td-num ${isIn ? 'bank-amount-in' : ''}">${esc(amtText)}</td>
      <td>${r.receiptStatus ? `<span class="chip-status emerald sm">${esc(r.receiptStatus)}</span>` : '<span class="bank-meta">—</span>'}</td>
      <td>${r.reconciled ? '<span class="chip-status emerald sm bank-recon-badge">R</span>' : '<span class="bank-meta">—</span>'}</td>
      <td class="r"><button type="button" class="btn sm quiet" data-bank-inspect="${esc(l.id)}">Details</button></td>
    </tr>`;
  }).join('');

  return `<div class="bank-section bank-table-wrap">
    <table class="bank-table is-register">
      <thead>
        <tr>
          <th><input type="checkbox" data-bank-select-all aria-label="Select all visible transactions"></th>
          <th scope="col" aria-sort="${ariaSort('date')}"><button type="button" class="bank-sort-btn" data-bank-sort-col="date">Date${arrow('date')}</button></th>
          <th scope="col">Account</th>
          <th scope="col" aria-sort="${ariaSort('payee')}"><button type="button" class="bank-sort-btn" data-bank-sort-col="payee">Shop${arrow('payee')}</button></th>
          <th scope="col">Status / Category</th>
          <th scope="col" class="r" aria-sort="${ariaSort('amount')}"><button type="button" class="bank-sort-btn" data-bank-sort-col="amount">Amount${arrow('amount')}</button></th>
          <th scope="col">Receipt</th>
          <th scope="col">Locked</th>
          <th scope="col"><span class="sr-only">Details</span></th>
        </tr>
      </thead>
      <tbody>${trs}</tbody>
    </table>
  </div>`;
}

/**
 * Full Statement-Cycle Reconciliation Workspace with live $0.00 balance equation,
 * discrepancy diagnostics, period lock guard, CSV/print export, and history.
 */
export function renderReconcileView(/** @type {{ accounts?: any[], activeRecon?: Record<string, any>, reconRows?: any[], reconSummary?: Record<string, any>, diagnostics?: any[], history?: any[], reconFilters?: Record<string, any>, currency?: string }} */ {
  accounts = [],
  activeRecon = {},
  reconRows = [],
  reconSummary = {},
  diagnostics = [],
  history = [],
  reconFilters = {},
  currency = 'CAD',
}) {
  const isCredit = reconSummary.accountKind === 'credit';
  const clearedSet = new Set((activeRecon.clearedIds || []).map(String));
  const diffCents = reconSummary.differenceCents || 0;
  const untouched = nothingEntered(reconSummary);
  const balanced = Boolean(reconSummary.isBalanced) && !untouched && Boolean(activeRecon.account) && Boolean(activeRecon.statementDate);

  const setupHtml = `<section class="bank-section bank-recon-setup">
    <div class="bank-section-head">
      <h4>Check a statement</h4>
      <p>Tick what’s on your statement until the difference is zero, then lock it.</p>
    </div>
    <div class="bank-recon-form">
      <label class="bank-rule-field"><span>Account</span>
        <select data-bank-recon-account>
          ${accounts.length ? accounts.map(a => `<option value="${esc(a.account)}" ${a.account === activeRecon.account ? 'selected' : ''}>${esc(a.account)}</option>`).join('') : '<option value="">No accounts yet</option>'}
        </select>
      </label>
      <label class="bank-rule-field"><span>Type</span>
        <select data-bank-recon-kind>
          <option value="checking" ${!isCredit ? 'selected' : ''}>Checking / Bank</option>
          <option value="credit" ${isCredit ? 'selected' : ''}>Credit Card</option>
        </select>
      </label>
      <label class="bank-rule-field"><span>Statement date</span>
        <input type="date" data-bank-recon-date value="${esc(activeRecon.statementDate || '')}">
      </label>
      <label class="bank-rule-field"><span>Opening balance</span>
        <input type="number" inputmode="decimal" step="0.01" data-bank-recon-opening value="${esc(String(activeRecon.openingBalance ?? 0))}">
      </label>
      <label class="bank-rule-field"><span>Statement balance</span>
        <input type="number" inputmode="decimal" step="0.01" data-bank-recon-ending value="${esc(String(activeRecon.endingBalance ?? 0))}">
      </label>
      <div class="bank-recon-setup-btns">
        <button type="button" class="btn sm" data-bank-recon-select-all>Select to date</button>
        <button type="button" class="btn sm quiet" data-bank-recon-clear-all>Clear checks</button>
      </div>
    </div>
  </section>`;

  const eqHtml = `<section class="bank-recon-eq" aria-live="polite">
    <div class="bank-recon-eq-grid">
      <div class="bank-recon-stat"><span>Opening balance</span><strong>${esc(money(reconSummary.openingBalance, currency))}</strong></div>
      <div class="bank-recon-stat"><span>${isCredit ? 'Payments ticked' : 'Money in ticked'}</span><strong>+${esc(money(reconSummary.clearedInflows, currency))}</strong></div>
      <div class="bank-recon-stat"><span>${isCredit ? 'Charges ticked' : 'Money out ticked'}</span><strong>${isCredit ? '+' : '−'}${esc(money(reconSummary.clearedOutflows, currency))}</strong></div>
      <div class="bank-recon-stat"><span>Balance so far</span><strong>${esc(money(reconSummary.clearedBalance, currency))}</strong></div>
      <div class="bank-recon-stat"><span>Statement balance</span><strong>${esc(money(reconSummary.endingBalance, currency))}</strong></div>
      <div class="bank-recon-stat bank-recon-diff ${balanced ? 'is-ok' : untouched ? '' : 'is-off'}">
        <span>Difference</span>
        <strong>${esc(money(reconSummary.difference, currency))}</strong>
        <small>${balanced ? 'Ready to lock' : untouched ? 'Type in your balances first' : `${reconSummary.clearedCount || 0} cleared · ${reconSummary.unclearedCount || 0} uncleared`}</small>
      </div>
    </div>
    <div class="bank-recon-cta">
      <button type="button" class="btn gold" data-bank-recon-lock ${balanced ? '' : 'disabled'}>Finish and lock</button>
      <button type="button" class="btn sm quiet" data-bank-recon-csv>Spreadsheet</button>
      <button type="button" class="btn sm quiet" data-bank-recon-print>Print</button>
    </div>
  </section>`;

  const diagHtml = !balanced && diffCents !== 0 && diagnostics.length
    ? `<div class="bank-recon-hints">
        <strong>Help finding the ${esc(money(reconSummary.difference, currency))} difference</strong>
        <ul>${diagnostics.map(h => `<li>${esc(h.message)}</li>`).join('')}</ul>
      </div>`
    : '';

  const filterMode = reconFilters.mode || 'all';
  const searchQ = String(reconFilters.search || '').trim().toLowerCase();
  const visibleRows = reconRows.filter(({ line }) => {
    const isIn = Number(line.amount) < 0;
    const isCleared = clearedSet.has(String(line.id));
    if (filterMode === 'out' && isIn) return false;
    if (filterMode === 'in' && !isIn) return false;
    if (filterMode === 'uncleared' && isCleared) return false;
    if (searchQ) {
      const hay = `${line.description || ''} ${prettyShop(line.description)} ${line.date || ''} ${Math.abs(Number(line.amount) || 0).toFixed(2)}`.toLowerCase();
      if (!hay.includes(searchQ)) return false;
    }
    return true;
  });

  const checklistHtml = `<section class="bank-section">
    <div class="bank-section-head">
      <h4>Transactions to ${esc(shortDay(activeRecon.statementDate))} <span class="bank-count">${reconSummary.clearedCount || 0}/${reconRows.length}</span></h4>
      <div class="bank-recon-filters">
        <div class="finder-period" role="group" aria-label="Filter statement lines">
          ${[['all', 'All'], ['out', 'Out'], ['in', 'In'], ['uncleared', 'Not ticked']].map(([k, lbl]) => `<button type="button" class="finder-period-btn" data-bank-recon-filter="${k}" aria-pressed="${filterMode === k}">${lbl}</button>`).join('')}
        </div>
        <input type="search" class="bank-recon-search" data-bank-recon-search value="${esc(reconFilters.search || '')}" placeholder="Filter lines…">
      </div>
    </div>
    ${visibleRows.length ? `<div class="bank-table-wrap"><table class="bank-table is-recon">
      <thead><tr><th><span class="sr-only">On the statement</span></th><th>Date</th><th>Shop</th><th class="r">Out</th><th class="r">In</th></tr></thead>
      <tbody>${visibleRows.map(({ line }) => {
        const isIn = Number(line.amount) < 0;
        const checked = clearedSet.has(String(line.id));
        const amt = money(Math.abs(Number(line.amount) || 0), line.currency || currency);
        return `<tr>
          <td><input type="checkbox" data-bank-recon-toggle="${esc(line.id)}" ${checked ? 'checked' : ''} aria-label="Clear ${esc(prettyShop(line.description) || line.description)}"></td>
          <td class="bank-td-nowrap">${esc(shortDay(line.date))}</td>
          <td><div class="bank-td-payee">${esc(line.shop || prettyShop(line.description) || line.description || '')}</div>${bankWords(line.description, line.shop || prettyShop(line.description)) ? `<div class="bank-meta">${esc(line.description)}</div>` : ''}</td>
          <td class="r bank-td-num">${!isIn ? esc(amt) : ''}</td>
          <td class="r bank-td-num bank-amount-in">${isIn ? esc(amt) : ''}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>` : '<p class="finder-note bank-list-note">No charges up to this date.</p>'}
  </section>`;

  const historyHtml = `<section class="bank-section">
    <div class="bank-section-head"><h4>Locked statements <span class="bank-count">${history.length}</span></h4><p>These can’t be changed by accident.</p></div>
    ${history.length ? `<ul class="bank-rows">${history.map(h => `<li class="bank-row">
      <div class="bank-line">
        <strong class="bank-shop"><span>${esc(h.account)} · ${esc(shortDay(h.statementDate))}</span><span class="chip-status emerald sm bank-recon-badge">${h.status === 'locked' ? 'R · Locked' : 'Reopened'}</span></strong>
        <span class="bank-meta">Ending ${esc(money(h.endingBalance, currency))} · ${h.clearedCount ?? (h.clearedIds?.length || 0)} cleared${h.lockedAt ? ` · Locked ${shortTime(h.lockedAt)}` : ''}</span>
      </div>
      <div class="bank-actions bank-actions-quiet">
        <button type="button" class="btn sm quiet" data-bank-recon-hist-csv="${esc(h.id)}">CSV</button>
        <button type="button" class="btn sm quiet" data-bank-recon-hist-print="${esc(h.id)}">Print</button>
        ${h.status === 'locked' ? `<button type="button" class="btn sm quiet" data-bank-recon-reopen="${esc(h.id)}">Reopen period</button>` : ''}
      </div>
    </li>`).join('')}</ul>` : '<p class="finder-note bank-list-note">No statement locked yet.</p>'}
  </section>`;

  return `<div class="bank-recon-wrap">${setupHtml}${eqHtml}${diagHtml}${checklistHtml}${historyHtml}</div>`;
}

/**
 * Priority multi-condition rules engine UI + percentage split template builder + Test preview.
 */
export function renderEnterpriseRulesView(/** @type {{ rules?: any[], draft?: Record<string, any>, preview?: any, categories?: any[], books?: Record<string, any>, currency?: string }} */ {
  rules = [],
  draft = {},
  preview = null,
  categories = [],
  books = {},
  currency = 'CAD',
}) {
  const ordered = orderedBankRules(rules);
  const conds = Array.isArray(draft.conditions) && draft.conditions.length
    ? draft.conditions
    : [{ field: 'description', op: 'contains', value: '' }];
  const splits = Array.isArray(draft.splitTemplate) ? draft.splitTemplate : [];
  const pctTotal = Math.round(splits.reduce((s, r) => s + (Number(r.pct) || 0), 0) * 100) / 100;
  const bookEntries = Object.entries(books || {}).filter(([, b]) => b && !b.archived);

  const listHtml = `<section class="bank-section">
    <div class="bank-section-head"><h4>Your rules <span class="bank-count">${ordered.length}</span></h4><p>The first rule that fits is used.</p></div>
    ${ordered.length ? `<ul class="bank-rows">${ordered.map((r, idx) => {
      const splitBadge = r.splitTemplate?.length ? `<span class="chip-status sm">${r.splitTemplate.length}-way auto split</span>` : '';
      return `<li class="bank-row">
        <div class="bank-line">
          <strong class="bank-shop">
            <span class="chip-status sm">#${idx + 1}</span>
            <span>${esc(r.name || r.match || 'Rule')}</span>
            <span class="chip-status sm ${r.enabled === false ? 'amber' : 'emerald'}">${r.enabled === false ? 'Paused' : 'Active'}</span>
            ${splitBadge}
          </strong>
          <span class="bank-meta">${esc(describeBankRule(r))} → ${esc(r.as)}${r.cat ? ` (${esc(r.cat)})` : ''}${r.payee ? ` · Payee: ${esc(r.payee)}` : ''} · ${r.auto ? 'Auto-files' : 'Suggests'}</span>
        </div>
        <div class="bank-actions bank-actions-quiet">
          <button type="button" class="btn sm quiet" data-bank-erule-move="${esc(r.id)}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>Up</button>
          <button type="button" class="btn sm quiet" data-bank-erule-move="${esc(r.id)}" data-dir="1" ${idx === ordered.length - 1 ? 'disabled' : ''}>Down</button>
          <button type="button" class="btn sm quiet" data-bank-erule-toggle="${esc(r.id)}">${r.enabled === false ? 'Enable' : 'Pause'}</button>
          <button type="button" class="btn sm quiet" data-bank-erule-auto="${esc(r.id)}">${r.auto ? 'Suggest only' : 'Auto-file'}</button>
          <button type="button" class="btn sm quiet" data-bank-erule-edit="${esc(r.id)}">Edit</button>
          <button type="button" class="btn sm quiet" data-bank-erule-remove="${esc(r.id)}">Remove</button>
        </div>
      </li>`;
    }).join('')}</ul>` : '<p class="finder-note bank-list-note">No rules yet. Create one below and test it against your transactions.</p>'}
  </section>`;

  const condRowsHtml = conds.map((c, idx) => {
    const ops = c.field === 'amount' ? BANK_RULE_AMOUNT_OPS : BANK_RULE_TEXT_OPS;
    const isDir = c.field === 'direction';
    return `<div class="bank-erule-cond">
      <select data-bank-erule-cfield="${idx}" aria-label="Rule condition field">
        ${BANK_RULE_FIELDS.map(f => `<option value="${esc(f.id)}" ${f.id === c.field ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
      </select>
      ${isDir
        ? `<select data-bank-erule-cval="${idx}" aria-label="Money direction value">
            <option value="out" ${c.value !== 'in' ? 'selected' : ''}>Money out (Expense)</option>
            <option value="in" ${c.value === 'in' ? 'selected' : ''}>Money in (Deposit)</option>
          </select>`
        : `<select data-bank-erule-cop="${idx}" aria-label="Rule condition operator">
            ${ops.map(o => `<option value="${esc(o.id)}" ${o.id === c.op ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
          <input type="${c.field === 'amount' ? 'number' : 'text'}" ${c.field === 'amount' ? 'inputmode="decimal" step="0.01"' : ''} data-bank-erule-cval="${idx}" value="${esc(String(c.value ?? ''))}" placeholder="${c.field === 'amount' ? '0.00' : 'Value to match…'}">
          ${c.field === 'amount' && c.op === 'between' ? `<input type="number" inputmode="decimal" step="0.01" data-bank-erule-cval2="${idx}" value="${esc(String(c.value2 ?? ''))}" placeholder="Max">` : ''}`}
      ${conds.length > 1 ? `<button type="button" class="btn sm quiet" data-bank-erule-cdel="${idx}">×</button>` : ''}
    </div>`;
  }).join('');

  const splitRowsHtml = splits.map((sp, idx) => `<div class="bank-erule-split">
    <input type="number" inputmode="decimal" step="0.1" min="0" max="100" data-bank-erule-spct="${idx}" value="${esc(String(sp.pct ?? ''))}" placeholder="%">
    <select data-bank-erule-scat="${idx}" aria-label="Split category">
      <option value="">Category…</option>
      ${categories.map(c => `<option value="${esc(c)}" ${c === sp.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
    </select>
    <select data-bank-erule-sbook="${idx}" aria-label="Split book (optional)">
      <option value="">All business (General)</option>
      ${bookEntries.map(([bid, b]) => `<option value="${esc(bid)}" ${bid === sp.bookId ? 'selected' : ''}>${esc(b.title || bid)}</option>`).join('')}
    </select>
    <button type="button" class="btn sm quiet" data-bank-erule-sdel="${idx}">×</button>
  </div>`).join('');

  const previewHtml = preview
    ? `<div class="bank-erule-preview">
        <strong>Preview: matches ${preview.matchCount} transaction${preview.matchCount === 1 ? '' : 's'} (${esc(money(preview.totalAmount, currency))})</strong>
        ${preview.sampleLines.length ? `<ul>${preview.sampleLines.slice(0, 6).map(l => `<li>${esc(shortDay(l.date))} · ${esc(prettyShop(l.description) || l.description || '')} · ${esc(money(Math.abs(Number(l.amount) || 0), l.currency || currency))}</li>`).join('')}</ul>` : ''}
      </div>`
    : '';

  const builderHtml = `<section class="bank-section bank-erule-builder">
    <div class="bank-section-head"><h4>${draft.id ? 'Edit rule' : 'New rule'}</h4><p></p></div>
    <div class="bank-erule-form">
      <div class="bank-erule-row">
        <label class="bank-rule-field"><span>Rule name</span><input type="text" data-bank-erule-name value="${esc(draft.name || '')}" placeholder="e.g. Cloud Hosting 50/50 split"></label>
        <label class="bank-rule-field"><span>Applies to</span><select data-bank-erule-dir>
          <option value="out" ${(!draft.direction || draft.direction === 'out') ? 'selected' : ''}>Money out (Expenses)</option>
          <option value="in" ${draft.direction === 'in' ? 'selected' : ''}>Money in (Deposits)</option>
          <option value="both" ${draft.direction === 'both' ? 'selected' : ''}>Both directions</option>
        </select></label>
        <label class="bank-rule-field"><span>Conditions match</span><select data-bank-erule-logic>
          <option value="all" ${draft.logic !== 'any' ? 'selected' : ''}>All of these</option>
          <option value="any" ${draft.logic === 'any' ? 'selected' : ''}>Any of these</option>
        </select></label>
      </div>
      <div class="bank-erule-block">
        <div class="bank-erule-block-head"><strong>Conditions</strong><button type="button" class="btn sm quiet" data-bank-erule-cadd>+ Add condition</button></div>
        ${condRowsHtml}
      </div>
      <div class="bank-erule-row">
        <label class="bank-rule-field"><span>Then file as</span><select data-bank-erule-as>
          <option value="business" ${(!draft.as || draft.as === 'business') ? 'selected' : ''}>Business expense</option>
          <option value="personal" ${draft.as === 'personal' ? 'selected' : ''}>Personal</option>
          <option value="transfer" ${draft.as === 'transfer' ? 'selected' : ''}>Transfer</option>
          <option value="payout" ${draft.as === 'payout' ? 'selected' : ''}>Sales payout deposit</option>
          <option value="other_income" ${draft.as === 'other_income' ? 'selected' : ''}>Other business income</option>
          <option value="owner_contrib" ${draft.as === 'owner_contrib' ? 'selected' : ''}>Owner contribution</option>
        </select></label>
        <label class="bank-rule-field"><span>Category</span><select data-bank-erule-cat>
          <option value="">Auto / none…</option>
          ${[...categories, ...OTHER_INCOME_CATEGORIES].map(c => `<option value="${esc(c)}" ${c === draft.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select></label>
        <label class="bank-rule-field"><span>Book (optional)</span><select data-bank-erule-book>
          <option value="">General publisher ledger</option>
          ${bookEntries.map(([bid, b]) => `<option value="${esc(bid)}" ${bid === draft.bookId ? 'selected' : ''}>${esc(b.title || bid)}</option>`).join('')}
        </select></label>
      </div>
      <div class="bank-erule-row">
        <label class="bank-rule-field"><span>Rename payee (optional)</span><input type="text" data-bank-erule-payee value="${esc(draft.payee || '')}" placeholder="Clean vendor name"></label>
        <label class="bank-rule-field"><span>Default memo (optional)</span><input type="text" data-bank-erule-memo value="${esc(draft.memo || '')}" placeholder="Note attached to ledger entry"></label>
        <label class="bank-rule-check"><input type="checkbox" data-bank-erule-auto-input ${draft.auto ? 'checked' : ''}><span>Auto-file without confirmation</span></label>
      </div>
      <div class="bank-erule-block">
        <div class="bank-erule-block-head"><strong>Split by percentage (optional${splits.length ? ` · Total ${pctTotal}%` : ''})</strong><button type="button" class="btn sm quiet" data-bank-erule-sadd>+ Add split %</button></div>
        ${splitRowsHtml}
      </div>
      ${previewHtml}
      <div class="bank-erule-foot">
        <button type="button" class="btn sm" data-bank-erule-test>Test rule</button>
        <button type="button" class="btn gold" data-bank-erule-save>${draft.id ? 'Update rule' : 'Save rule'}</button>
        ${draft.id ? '<button type="button" class="btn sm quiet" data-bank-erule-reset>Cancel edit</button>' : ''}
      </div>
    </div>
  </section>`;

  return `<div class="bank-erules-wrap">${listHtml}${builderHtml}</div>`;
}

/**
 * 3-tab Transaction Inspector Drawer: Details / Multi-Split / Find Match.
 */
export function renderInspectorDrawer(/** @type {{ line?: any, tab?: string, isLocked?: boolean, lockRecon?: any, details?: Record<string, any>, splitDraft?: any[], matchQuery?: string, matchCandidates?: any[], selectedMatchIds?: Set<any>, categories?: any[], books?: Record<string, any>, currency?: string, isMoneyIn?: boolean }} */ {
  line,
  tab = 'details',
  isLocked = false,
  lockRecon = null,
  details = {},
  splitDraft = [],
  matchQuery = '',
  matchCandidates = [],
  selectedMatchIds = new Set(),
  categories = [],
  books = {},
  currency = 'CAD',
  isMoneyIn = false,
}) {
  if (!line) return '';
  const targetCents = Math.abs(toCents(line.amount));
  const title = details.payee || prettyShop(line.description) || line.description || 'Transaction';
  const bookEntries = Object.entries(books || {}).filter(([, b]) => b && !b.archived);

  const lockBanner = isLocked
    ? `<div class="bank-drawer-lock">Locked in reconciliation (${esc(lockRecon?.account || '')} · ${esc(shortDay(lockRecon?.statementDate))}). Reopen that period in Reconcile to edit classification or splits.</div>`
    : '';

  let bodyHtml = '';
  if (tab === 'split') {
    const rows = splitDraft.length ? splitDraft : [{ cat: details.cat || 'Other', bookId: '', tripId: '', memo: '', amount: (targetCents / 100).toFixed(2) }];
    const allocCents = rows.reduce((s, r) => s + Math.max(0, toCents(r.amount)), 0);
    const leftCents = targetCents - allocCents;
    const validSave = !isLocked && rows.length >= 2 && leftCents === 0 && rows.every(r => toCents(r.amount) > 0);

    bodyHtml = `<div class="bank-drawer-panel">
      <div class="bank-erule-block-head">
        <span>Target: <strong>${esc(money(fromCents(targetCents), line.currency || currency))}</strong></span>
        <span>Remaining: <strong class="${leftCents === 0 ? 'bank-amount-in' : ''}">${esc(money(fromCents(leftCents), line.currency || currency))}</strong></span>
      </div>
      <div class="bank-multisplit-rows">
        ${rows.map((r, idx) => `<div class="bank-multisplit-row">
          <select data-bank-ms-cat="${idx}" ${isLocked ? 'disabled' : ''}>
            <option value="">Category…</option>
            ${categories.map(c => `<option value="${esc(c)}" ${c === r.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
          <select data-bank-ms-book="${idx}" ${isLocked ? 'disabled' : ''}>
            <option value="">General publisher</option>
            ${bookEntries.map(([bid, b]) => `<option value="${esc(bid)}" ${bid === r.bookId ? 'selected' : ''}>${esc(b.title || bid)}</option>`).join('')}
          </select>
          <input type="text" data-bank-ms-trip="${idx}" value="${esc(r.tripId || '')}" placeholder="Trip (opt)" ${isLocked ? 'disabled' : ''}>
          <input type="text" data-bank-ms-memo="${idx}" value="${esc(r.memo || '')}" placeholder="Line memo" ${isLocked ? 'disabled' : ''}>
          <input type="number" inputmode="decimal" step="0.01" data-bank-ms-amt="${idx}" value="${esc(String(r.amount ?? ''))}" placeholder="0.00" ${isLocked ? 'disabled' : ''}>
          ${rows.length > 2 ? `<button type="button" class="btn sm quiet" data-bank-ms-del="${idx}" ${isLocked ? 'disabled' : ''}>×</button>` : ''}
        </div>`).join('')}
      </div>
      <div class="bank-erule-foot">
        <button type="button" class="btn sm quiet" data-bank-ms-even ${isLocked ? 'disabled' : ''}>Split 50/50</button>
        <button type="button" class="btn sm quiet" data-bank-ms-add ${isLocked ? 'disabled' : ''}>+ Add line</button>
        <button type="button" class="btn gold" data-bank-ms-save="${esc(line.id)}" ${validSave ? '' : 'disabled'}>Save multi-split</button>
      </div>
    </div>`;
  } else if (tab === 'match') {
    const selectedTotalCents = matchCandidates
      .filter(c => selectedMatchIds.has(String(c.id)))
      .reduce((s, c) => s + Math.abs(toCents(c.matchAmount ?? c.amount)), 0);

    bodyHtml = `<div class="bank-drawer-panel">
      <div class="bank-drawer-match-head">
        <input type="search" data-bank-match-query value="${esc(matchQuery)}" placeholder="Search receipts, book costs, payouts, or invoices…">
        <span class="bank-meta">Selected: <strong>${esc(money(fromCents(selectedTotalCents), line.currency || currency))}</strong> / ${esc(money(fromCents(targetCents), line.currency || currency))}</span>
      </div>
      ${matchCandidates.length ? `<ul class="bank-rows">${matchCandidates.map(c => {
        const picked = selectedMatchIds.has(String(c.id));
        const amt = Number(c.matchAmount ?? c.amount ?? 0);
        return `<li class="bank-row">
          <div class="bank-line">
            <strong class="bank-shop">
              <input type="checkbox" data-bank-match-pick="${esc(c.id)}" ${picked ? 'checked' : ''} ${isLocked ? 'disabled' : ''}>
              <span>${esc(c.desc || c.label || c.storeName || 'Record')}</span>
              ${c.bookTitle ? `<span class="chip-status sm">${esc(c.bookTitle)}</span>` : ''}
            </strong>
            <span class="bank-meta">${esc(shortDay(c.date))} · ${esc(c.cat || c.sublabel || c.kind || '')}</span>
          </div>
          <span class="bank-amount">${esc(money(amt, c.currency || line.currency || currency))}</span>
        </li>`;
      }).join('')}</ul>` : '<p class="finder-note">No matching open records found. Try typing a vendor, book title, or amount above.</p>'}
      <div class="bank-erule-foot">
        <button type="button" class="btn gold" data-bank-match-apply="${esc(line.id)}" ${(isLocked || !selectedMatchIds.size) ? 'disabled' : ''}>Link selected match</button>
      </div>
    </div>`;
  } else {
    const catList = isMoneyIn ? OTHER_INCOME_CATEGORIES : categories;
    bodyHtml = `<div class="bank-drawer-panel">
      <div class="bank-erule-row">
        <label class="bank-rule-field"><span>Memo / note</span><input type="text" data-bank-memo-input value="${esc(details.memo || '')}" placeholder="What was this for?" ${isLocked ? 'disabled' : ''}></label>
        <label class="bank-rule-field"><span>Category</span><select data-bank-details-cat ${isLocked ? 'disabled' : ''}>
          <option value="">Choose category…</option>
          ${catList.map(c => `<option value="${esc(c)}" ${c === details.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select></label>
        <label class="bank-rule-field"><span>Book / Project</span><select data-bank-details-book ${isLocked ? 'disabled' : ''}>
          <option value="">General publisher ledger</option>
          ${bookEntries.map(([bid, b]) => `<option value="${esc(bid)}" ${bid === details.bookId ? 'selected' : ''}>${esc(b.title || bid)}</option>`).join('')}
        </select></label>
        <label class="bank-rule-field"><span>Trip tag</span><input type="text" data-bank-details-trip value="${esc(details.trip || '')}" placeholder="e.g. TCAF 2026" ${isLocked ? 'disabled' : ''}></label>
      </div>
      <div class="bank-erule-foot">
        <button type="button" class="btn gold" data-bank-details-save="${esc(line.id)}" ${isLocked ? 'disabled' : ''}>Save details</button>
        ${!isMoneyIn ? `<label class="btn sm quiet bank-file-btn"><input type="file" accept="image/*,.pdf" data-bank-attach-receipt="${esc(line.id)}" hidden>Attach receipt</label>` : ''}
        <button type="button" class="btn sm quiet" data-bank-find="${esc(line.id)}">Find receipt in Gmail</button>
      </div>
    </div>`;
  }

  return `<dialog class="bank-drawer-backdrop" data-bank-drawer-backdrop aria-label="Transaction details">
    <aside class="bank-drawer">
      <div class="bank-drawer-head">
        <div>
          <h4>${esc(title)} ${isLocked ? '<span class="chip-status emerald sm bank-recon-badge">R</span>' : ''}</h4>
          <p class="bank-meta">${esc(shortDay(line.date))} · ${esc(accountOf(line).name)} · <strong>${esc(money(Math.abs(Number(line.amount) || 0), line.currency || currency))}</strong></p>
        </div>
        <button type="button" class="btn sm quiet" data-bank-inspect-close>Close</button>
      </div>
      ${lockBanner}
      <div class="finder-period bank-drawer-tabs" role="tablist">
        <button type="button" class="finder-period-btn" data-bank-inspect-tab="details" role="tab" aria-selected="${tab === 'details'}">Details</button>
        ${!isMoneyIn ? `<button type="button" class="finder-period-btn" data-bank-inspect-tab="split" role="tab" aria-selected="${tab === 'split'}">Multi-Split</button>` : ''}
        <button type="button" class="finder-period-btn" data-bank-inspect-tab="match" role="tab" aria-selected="${tab === 'match'}">Find Match</button>
      </div>
      ${bodyHtml}
    </aside>
  </dialog>`;
}

/**
 * Audit Log history drawer listing recent bookkeeping actions.
 */
export function renderAuditDrawer({ auditLog = [], open = false }) {
  if (!open) return '';
  return `<section class="bank-section bank-audit-drawer" aria-label="Audit log">
    <div class="bank-section-head">
      <h4>Bank Check Audit Log <span class="bank-count">${auditLog.length}</span></h4>
      <button type="button" class="btn sm quiet" data-bank-audit-toggle>Close</button>
    </div>
    ${auditLog.length ? `<ul class="bank-rows">${auditLog.slice(0, 60).map(a => `<li class="bank-row">
      <div class="bank-line">
        <strong class="bank-shop"><span class="chip-status sm">${esc(a.action || 'action')}</span><span>${esc(a.summary || '')}</span></strong>
        <span class="bank-meta">${esc(shortTime(a.at))}${a.account ? ` · ${esc(a.account)}` : ''}${a.detail ? ` · ${esc(a.detail)}` : ''}</span>
      </div>
    </li>`).join('')}</ul>` : '<p class="finder-note bank-list-note">No audit activity recorded yet.</p>'}
  </section>`;
}
