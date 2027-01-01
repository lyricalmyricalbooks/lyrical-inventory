// The page of Stripe fees: its cards, its chart and its table.
import { TAX_CENTER } from '../core/tax-book.js';
import { readJson, writeJson } from '../data/device.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import {
  busiestMonth, compareWithPriorYear, describeAge, effectiveRate, ledgerFilingStatus, ledgerRowsFromReport,
  REPORT_VERSION, SALES_TYPES,
} from '../lib/stripe-fees-report.js';
import { moneyLinkHtml } from './money-links.js';
import { reconcileStripeAgainstSales } from './stripe-fees-check.js';
import { _stripeFmtMoney, _stripeFriendlyType } from './stripe-fees-read.js';

/** What the page is showing. */
export const fees = {
  report: null,
  year: null,
  wired: false,
  keyEditing: false,
  compareOpen: false,
};

// ── The report on screen
//
// One year at a time, newest first, with "All years" as the overview: a long
// stack of every year and currency buried the year someone came to look at.
// The report is kept between visits (browser storage, never the tax document —
// it is a cache of what Stripe said, and it is rewritten on every fetch), so
// opening the Tax Centre offline still shows the last figures, dated.

export const STRIPE_FEES_REPORT_KEY = 'lm-stripe-fees-report';
const _SF_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function loadSavedStripeFeesReport() {
  const saved = readJson(STRIPE_FEES_REPORT_KEY, null);
  return saved && saved.version === REPORT_VERSION && Array.isArray(saved.years) ? saved : null;
}

export function saveStripeFeesReport(report) {
  writeJson(STRIPE_FEES_REPORT_KEY, report);
}

function _sfMoney(minor, cur) {
  return _stripeFmtMoney(_stripeMinorToMajor(minor, cur), cur);
}

const _SF_LEDGER_PILLS = {
  filed: '<span class="sp-pill is-green">✓ In your ledger</span>',
  stale: '<span class="sp-pill is-amber">↻ Ledger out of date</span>',
  missing: '<span class="sp-pill is-gray">○ Not filed</span>',
  none: '<span class="sp-pill is-gray">— Nothing to file</span>',
};

/** "2025", or "Jan–Oct 2025" when the year being compared is still running. */
function _sfPriorLabel(cmp) {
  return cmp.partial ? `${_SF_MONTHS[0].slice(0, 3)}–${_SF_MONTHS[cmp.throughMonth].slice(0, 3)} ${cmp.priorYear}` : String(cmp.priorYear);
}

/** Compare a running year only with the same months of the year before. */
function _sfCompare(report, year, cur, now = new Date()) {
  return compareWithPriorYear(report, year, cur, { throughMonth: year === now.getFullYear() ? now.getMonth() : 11 });
}

function _sfChangeLine(cmp) {
  if (!cmp) return 'First year on record';
  const up = cmp.feeChange > 0;
  const arrow = cmp.feeChange === 0 ? '＝' : up ? '▲' : '▼';
  const pct = cmp.feeChangePct == null ? '' : ` ${Math.abs(cmp.feeChangePct).toFixed(0)}%`;
  return `${arrow}${pct} vs ${_sfPriorLabel(cmp)}`;
}

function _sfRateLine(cmp) {
  if (!cmp) return 'of what customers paid';
  const pts = cmp.rateChange;
  if (Math.abs(pts) < 0.005) return `same as ${_sfPriorLabel(cmp)}`;
  return `${pts > 0 ? '▲' : '▼'} ${Math.abs(pts).toFixed(2)} pts vs ${_sfPriorLabel(cmp)}`;
}

/** "Open it in your ledger" for the year's filed fee row (and billing row). */
function _sfLedgerLink(year, cur) {
  const refs = [`stripe-fees:${year}:${cur}`, `stripe-billing:${year}:${cur}`];
  const row = (TAX_CENTER.businessExpenses || []).find(e => e && refs.includes(e.ref));
  return row ? moneyLinkHtml({ to: 'ledger', src: 'businessExpense', id: String(row.id) }, 'Open it in your ledger') : '';
}

function _sfLedgerNote(status, entry, cur, year) {
  const link = _sfLedgerLink(year, cur);
  if (status.state === 'filed') {
    return `<p class="sp-note">Filed in your expense ledger as one yearly expense. ${link}</p>`;
  }
  const what = entry.billing
    ? `${escapeHtml(_sfMoney(entry.sales.fee, cur))} in fees on sales plus ${escapeHtml(_sfMoney(entry.billing, cur))} of Stripe billing`
    : `${escapeHtml(_sfMoney(entry.sales.fee, cur))} in fees on sales`;
  if (status.state === 'stale') {
    return `<p class="sp-note is-warn">Your ledger holds ${escapeHtml(_stripeFmtMoney(status.ledgerAmount, cur))}; Stripe now says ${escapeHtml(_stripeFmtMoney(status.stripeAmount, cur))} (${what}). Filing again updates the same entries rather than adding new ones. ${link}</p>`;
  }
  if (status.state === 'missing') {
    return `<p class="sp-note">Not in your ledger yet: ${what}. File it to claim it as a business expense.</p>`;
  }
  return '';
}

function _sfMonthChart(entry, year, cur, now = new Date()) {
  const best = busiestMonth(entry.months);
  if (!best) return '';
  const max = best.fee;
  const lastMonth = year === now.getFullYear() ? now.getMonth() : 11;
  const bars = entry.months.map((m, i) => {
    const future = i > lastMonth;
    const h = future || !m.fee ? 0 : Math.max(4, Math.round((m.fee / max) * 100));
    const said = future
      ? `${_SF_MONTHS[i]}: still to come`
      : `${_SF_MONTHS[i]}: ${_sfMoney(m.fee, cur)} in fees on ${m.count} payment${m.count === 1 ? '' : 's'}`;
    return `<li class="sf-bar${future ? ' is-future' : ''}${i === best.month ? ' is-best' : ''}" title="${escapeHtml(said)}">
        <span class="sf-bar-track"><span class="sf-bar-fill" style="--sf-h:${h}%"></span></span>
        <span class="sf-bar-label" aria-hidden="true">${_SF_MONTHS[i].slice(0, 1)}</span>
        <span class="sr-only">${escapeHtml(said)}</span>
      </li>`;
  }).join('');
  return `
    <div class="sf-chart">
      <div class="sf-chart-head">
        <span class="sf-label">Fees by month</span>
        <span class="sf-chart-note">Busiest: ${_SF_MONTHS[best.month]}, ${escapeHtml(_sfMoney(best.fee, cur))}</span>
      </div>
      <ol class="sf-bars" aria-label="Stripe fees by month, ${year}, ${escapeHtml(cur)}">${bars}</ol>
    </div>`;
}

function _sfActivityTable(entry, cur) {
  const rows = [];
  const s = entry.sales;
  if (s.count > 0) {
    rows.push(`<tr class="sf-row-lead">
      <td><strong>Customer payments</strong><div class="sf-type">charge · payment</div></td>
      <td class="r">${s.count}</td>
      <td class="r">${_stripeFmtMoney(_stripeMinorToMajor(s.gross, cur), '')}</td>
      <td class="r sf-fee">${_stripeFmtMoney(_stripeMinorToMajor(s.fee, cur), '')}</td>
      <td class="r"><strong>${_stripeFmtMoney(_stripeMinorToMajor(s.net, cur), '')}</strong></td>
    </tr>`);
  }
  for (const t of Object.keys(entry.types).filter(t => !SALES_TYPES.has(t)).sort()) {
    const r = entry.types[t];
    const fee = _stripeMinorToMajor(r.fee, cur);
    rows.push(`<tr>
      <td>${escapeHtml(_stripeFriendlyType(t))}<div class="sf-type">${escapeHtml(t)}</div></td>
      <td class="r">${r.count}</td>
      <td class="r">${_stripeFmtMoney(_stripeMinorToMajor(r.gross, cur), '')}</td>
      <td class="r${fee !== 0 ? ' sf-fee' : ' sf-dim'}">${fee !== 0 ? _stripeFmtMoney(fee, '') : '—'}</td>
      <td class="r">${_stripeFmtMoney(_stripeMinorToMajor(r.net, cur), '')}</td>
    </tr>`);
  }
  const tot = entry.total;
  return `
    <details class="sf-details">
      <summary>All balance activity <span class="sf-count">${rows.length} line${rows.length === 1 ? '' : 's'}</span></summary>
      <div class="tbl-wrap">
        <table class="tbl">
          <thead><tr><th>Activity</th><th class="r">Count</th><th class="r">Amount</th><th class="r">Stripe fee</th><th class="r">Net</th></tr></thead>
          <tbody>${rows.join('')}</tbody>
          <tfoot><tr class="sf-row-total">
            <td>All activity<div class="sf-type">matches Stripe's Balance report</div></td>
            <td class="r">${tot.count}</td>
            <td class="r">${_stripeFmtMoney(_stripeMinorToMajor(tot.gross, cur), '')}</td>
            <td class="r sf-fee">${_stripeFmtMoney(_stripeMinorToMajor(tot.fee, cur), '')}</td>
            <td class="r">${_stripeFmtMoney(_stripeMinorToMajor(tot.net, cur), '')}</td>
          </tr></tfoot>
        </table>
      </div>
      <p class="sf-foot">"Customer payments" is the line that answers what Stripe takes from your sales. The rest (refunds, payouts, Stripe's own billing, adjustments) moves money in and out of your balance, and is listed so the total matches Stripe's Balance report.</p>
    </details>`;
}

function _sfCurrencySection(report, year, cur, ledger) {
  const entry = report.byYear[year][cur];
  const s = entry.sales;
  const status = ledgerFilingStatus(entry, year, cur, ledger);
  const cmp = _sfCompare(report, year, cur);
  const id = `sf-h-${year}-${String(cur).replace(/[^A-Za-z0-9]/g, '')}`;

  // One board: what Stripe took over its twelve months, then the rate and what was left.
  const kept = s.gross > 0 ? Math.max(0, Math.min(100, s.net / s.gross * 100)) : 0;
  const board = s.count > 0 ? `
    <div class="sf-board">
      <div class="sf-hero">
        <div class="sp-kpi is-lead">
          <div class="sp-kpi-l">Fees on sales</div>
          <div class="sp-kpi-v">${escapeHtml(_sfMoney(s.fee, cur))}</div>
          <div class="sp-kpi-s">on ${escapeHtml(_sfMoney(s.gross, cur))} from ${s.count} payment${s.count === 1 ? '' : 's'} · ${_sfChangeLine(cmp)}</div>
        </div>
        ${_sfMonthChart(entry, year, cur)}
      </div>
      <div class="sp-kpi is-kept">
        <div class="sp-kpi-l">You kept</div>
        <div class="sp-kpi-v">${escapeHtml(_sfMoney(s.net, cur))}</div>
        <div class="sf-share" aria-hidden="true"><i style="width:${kept.toFixed(1)}%"></i></div>
        <div class="sp-kpi-s">after Stripe’s cut${entry.billing ? ` · plus ${escapeHtml(_sfMoney(entry.billing, cur))} in Stripe billing` : ''}</div>
      </div>
      <div class="sp-kpi">
        <div class="sp-kpi-l">Effective rate</div>
        <div class="sp-kpi-v">${effectiveRate(s).toFixed(2)}%</div>
        <div class="sp-kpi-s">${_sfRateLine(cmp)}</div>
      </div>
    </div>` : '<p class="sp-note">No customer payments this year, only other balance activity (listed below).</p>';

  return `
    <section class="sf-cur" aria-labelledby="${id}">
      <div class="sp-year-head">
        <h2 class="sp-year-title" id="${id}">${year}</h2>
        <span class="sp-pill is-amber sp-cur-pill">${escapeHtml(cur)}</span>
        <span class="sp-grow"></span>
        ${_SF_LEDGER_PILLS[status.state]}
      </div>
      ${board}
      ${_sfLedgerNote(status, entry, cur, year)}
      ${_sfActivityTable(entry, cur)}
    </section>`;
}

// Ledger state as coloured words in the all-years table.
const _SF_LEDGER_WORDS = {
  filed: '<span class="sp-state is-ok">✓ In ledger</span>',
  stale: '<span class="sp-state is-warn">↻ Out of date</span>',
  missing: '<span class="sp-state">○ Not filed</span>',
  none: '<span class="sp-state">— Nothing to file</span>',
};

function _sfOverview(report, ledger) {
  const rows = [];
  const bare = (minor, cur) => _stripeFmtMoney(_stripeMinorToMajor(minor, cur), '');
  for (const year of report.years) {
    for (const cur of Object.keys(report.byYear[year]).sort()) {
      const entry = report.byYear[year][cur];
      const s = entry.sales;
      const status = ledgerFilingStatus(entry, year, cur, ledger);
      rows.push(`<tr>
        <td><button type="button" class="sf-year-link" data-sf-year="${year}" aria-label="Show ${year} in detail">${year}</button></td>
        <td>${escapeHtml(cur)}</td>
        <td class="r">${s.count}</td>
        <td class="r">${bare(s.gross, cur)}</td>
        <td class="r sf-fee">${bare(s.fee, cur)}</td>
        <td class="r">${s.count ? effectiveRate(s).toFixed(2) + '%' : '—'}</td>
        <td class="r">${_SF_LEDGER_WORDS[status.state]}</td>
      </tr>`);
    }
  }
  return `
    <div class="sp-table">
      <table class="sf-overview">
        <thead><tr><th>Year</th><th>Cur.</th><th class="r">Pmts</th><th class="r">Sales</th><th class="r">Fees</th><th class="r">Rate</th><th class="r">Ledger</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    </div>
    <section class="sp-compare" aria-labelledby="sf-recon-h">
      <div class="sp-compare-head">
        <h2 class="sp-compare-title" id="sf-recon-h">Stripe vs your recorded sales</h2>
        <button type="button" class="btn sp-secondary sp-sm" data-sf-compare aria-expanded="${fees.compareOpen}">${fees.compareOpen ? 'Hide comparison' : 'Compare with sales'}</button>
      </div>
      <div id="stripe-fees-reconcile-wrap"${fees.compareOpen ? '' : ' style="display:none;"'}></div>
    </section>`;
}

/**
 * The report's HTML for one year, or every year when year is 'all'.
 * Kept under its old name and export: the payments screen's helpers list it.
 */
export function renderStripeFeesCards(report, year, ledger = []) {
  const years = report?.years || [];
  if (!years.length) return { cardsHtml: '', years };
  const picker = [...years.map(y => String(y)), 'all'].map(y => {
    const on = String(year) === y;
    return `<button type="button" class="sp-seg-btn${on ? ' active' : ''}" data-sf-year="${y}" aria-pressed="${on}">${y === 'all' ? 'All years' : y}</button>`;
  }).join('');
  const body = year === 'all'
    ? _sfOverview(report, ledger)
    : Object.keys(report.byYear[year] || {}).sort().map(cur => _sfCurrencySection(report, year, cur, ledger)).join('');
  const fetched = report.fetchedAt ? new Date(report.fetchedAt) : null;
  const cardsHtml = `
    <div class="sf-report">
      <div class="sp-toolbar">
        <div class="sp-seg sf-years" role="group" aria-label="Show year">${picker}</div>
        ${fetched ? `<span class="sf-fresh" title="${escapeHtml(fetched.toLocaleString())}">From Stripe ${describeAge(report.fetchedAt)} · ${Number(report.txnCount || 0).toLocaleString()} transactions</span>` : ''}
      </div>
      ${body}
    </div>`;
  return { cardsHtml, years };
}

export function _sfSavedKey() {
  return String(TAX_CENTER.settings?.stripeKey || '').trim();
}

/** Paint the report (restoring the saved one if this visit hasn't fetched). */
export function renderStripeFeesReport() {
  const wrap = document.getElementById('stripe-fees-results-wrap');
  if (!wrap) return;
  if (!fees.report) {
    fees.report = loadSavedStripeFeesReport();
    if (fees.report && !(window._stripeFeesLedgerData || []).length) window._stripeFeesLedgerData = ledgerRowsFromReport(fees.report);
  }
  if (!fees.wired) {
    fees.wired = true;
    wrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-sf-compare]')) {
        fees.compareOpen = !fees.compareOpen;
        renderStripeFeesReport();
        if (fees.compareOpen) void reconcileStripeAgainstSales();
        return;
      }
      const btn = e.target.closest('[data-sf-year]');
      if (!btn) return;
      fees.year = btn.dataset.sfYear === 'all' ? 'all' : Number(btn.dataset.sfYear);
      renderStripeFeesReport();
      if (fees.year === 'all' && fees.compareOpen) void reconcileStripeAgainstSales();
      wrap.querySelector(`.sf-years [data-sf-year="${fees.year}"]`)?.focus();
    });
  }
  const report = fees.report;
  // Before the first fetch: the key and a dashed prompt. After it, the key
  // card steps aside (Change key brings it back).
  const keycard = document.getElementById('stripe-fees-keycard');
  const empty = document.getElementById('stripe-fees-empty');
  if (keycard) keycard.hidden = !!report && !!_sfSavedKey() && !fees.keyEditing;
  if (empty) empty.hidden = !!report;
  if (!report) { wrap.style.display = 'none'; _sfSyncActions(); return; }
  if (fees.year !== 'all' && !report.years.includes(fees.year)) fees.year = report.years[0] ?? 'all';

  const { cardsHtml } = renderStripeFeesCards(report, fees.year, TAX_CENTER.businessExpenses || []);
  draw(wrap, cardsHtml || `<div class="sp-empty sp-empty-short"><span>Stripe has no balance activity on this account yet.</span></div>`);
  wrap.style.display = '';
  _sfSyncActions();
}

/** "Change key": show the key field again over the report. */
export function stripeFeesEditKey() {
  fees.keyEditing = !fees.keyEditing;
  renderStripeFeesReport();
  if (fees.keyEditing) document.getElementById('stripe-fees-key')?.focus();
}

/** "Compare with sales" from a year: the all-years view with the comparison open. */
export function stripeFeesShowCompare() {
  fees.year = 'all';
  fees.compareOpen = true;
  renderStripeFeesReport();
  void reconcileStripeAgainstSales();
  document.getElementById('sf-recon-h')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** Has every currency of the years in view been filed, and is it up to date? */
function _sfScopeFiled() {
  const report = fees.report;
  if (!report?.years?.length) return false;
  const years = fees.year === 'all' ? report.years : [fees.year];
  const ledger = TAX_CENTER.businessExpenses || [];
  const states = years.flatMap(y => Object.keys(report.byYear[y] || {})
    .map(cur => ledgerFilingStatus(report.byYear[y][cur], y, cur, ledger).state));
  return states.length > 0 && states.every(st => st === 'filed' || st === 'none') && states.includes('filed');
}

/** The buttons under the report follow what it holds and which year is showing. */
export function _sfSyncActions() {
  const hasReport = !!fees.report?.years?.length;
  const ledgerRows = window._stripeFeesLedgerData || [];
  const yearRows = fees.year === 'all' ? ledgerRows : ledgerRows.filter(r => r.year === fees.year);
  const scope = fees.year === 'all' ? 'all years' : String(fees.year);
  const show = (id, on, label) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = on ? '' : 'none';
    if (label) el.textContent = label;
  };
  const filed = yearRows.length > 0 && _sfScopeFiled();
  show('stripe-fees-insert-btn', yearRows.length > 0, filed ? '✓ Filed in ledger' : `File ${scope} in ledger`);
  document.getElementById('stripe-fees-insert-btn')?.classList.toggle('is-done', filed);
  show('stripe-fees-reconcile-btn', ledgerRows.length > 0 && fees.year !== 'all');
  show('stripe-fees-download-btn', (window._stripeFeesAudit || []).length > 0,
    `Download ${fees.year === 'all' ? 'all' : fees.year} transactions (CSV)`);
  const keyHidden = !!document.getElementById('stripe-fees-keycard')?.hidden;
  show('stripe-fees-key-btn', hasReport && (keyHidden || fees.keyEditing), fees.keyEditing ? 'Hide key' : 'Change key');
  show('stripe-fees-clear-btn', hasReport || !!TAX_CENTER.settings?.stripeKey);
  const fetchBtn = document.getElementById('stripe-fees-btn');
  if (fetchBtn && !fetchBtn.disabled) fetchBtn.textContent = hasReport ? '↻ Refresh from Stripe' : '↻ Fetch Stripe fees';
}
