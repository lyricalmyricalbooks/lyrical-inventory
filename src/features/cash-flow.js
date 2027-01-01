/** The cash-flow chart and the month picked on it. */
import { on } from '../lib/actions.js';
import { BOOKS, states } from '../core/store.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { buildCashFlowBuckets, cashFlowDelta, computeCashFlowMetrics } from '../lib/cashflow.js';
import { moneyLinkHtml } from './money-links.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';

function _tcDeltaChip(delta, prevYear, goodWhenUp) {
  if (!delta) return '';
  if (delta.kind === 'new') {
    return `<span class="cf-chip-new" title="No activity in ${prevYear}">new</span>`;
  }
  const up = delta.dir === 'up';
  const flat = delta.dir === 'flat';
  const arrow = flat ? '→' : up ? '▲' : '▼';
  // For income/net: up = good (green). For expenses: up = bad (red).
  const good = flat ? null : (goodWhenUp ? up : !up);
  const cls = good === null ? 'cf-chip-flat' : good ? 'cf-chip-up' : 'cf-chip-down';
  const pct = Math.abs(delta.pct);
  const pctStr = pct >= 100 ? Math.round(pct) : pct.toFixed(pct < 10 ? 1 : 0);
  return `<span class="${cls}" title="vs ${prevYear}">${arrow} ${pctStr}% <span class="cf-chip-vs">vs ${prevYear}</span></span>`;
}

function _tcRenderCashFlowSummary(ctx) {
  const { selectedYear, baseCurrency, allLedger,
    totalGrossSales, totalOperatingExpenses, netCashFlow } = ctx;

  // ---- Headline values + colours -----------------------------------------
  const salesEl = $('tc-sales');
  const expEl = $('tc-expenses');
  const netEl = $('tc-net');
  if (salesEl) salesEl.textContent = fmt(totalGrossSales, baseCurrency);
  if (expEl) expEl.textContent = fmt(totalOperatingExpenses, baseCurrency);
  if (netEl) netEl.textContent = fmt(netCashFlow, baseCurrency);

  // Net is green when in the black, red when underwater (previously always green).
  const netCard = $('tc-net-card');
  if (netCard) {
    netCard.classList.remove('cf-income', 'cf-expense');
    netCard.classList.add(netCashFlow >= 0 ? 'cf-income' : 'cf-expense');
  }

  // ---- Secondary KPI metrics for the selected period ----------------------
  const sources = { books: BOOKS, states, taxCenter: TAX_CENTER, fxRateCache: _fxRateCache };
  const cur = computeCashFlowMetrics(sources, selectedYear);
  const artistPayouts = cur.artistPayouts;
  const netAfterPayouts = netCashFlow - artistPayouts + (cur.artistDebtRecovered || 0) + (cur.artistSettlementCashAdjustment || 0);
  const profitMargin = totalGrossSales > 0 ? (netCashFlow / totalGrossSales) * 100 : null;
  const avgSale = cur.txnCount > 0 ? totalGrossSales / cur.txnCount : null;

  // ---- Period-over-period deltas (single year only) -----------------------
  const salesDeltaEl = $('tc-sales-delta');
  const expDeltaEl = $('tc-expenses-delta');
  const netDeltaEl = $('tc-net-delta');
  if (selectedYear !== 'all' && /^\d{4}$/.test(selectedYear)) {
    const prevYear = String(Number(selectedYear) - 1);
    const prev = computeCashFlowMetrics(sources, prevYear);
    const prevNet = prev.grossSales - prev.operatingExpenses;
    if (salesDeltaEl) salesDeltaEl.innerHTML = _tcDeltaChip(cashFlowDelta(cur.grossSales, prev.grossSales), prevYear, true);
    if (expDeltaEl) expDeltaEl.innerHTML = _tcDeltaChip(cashFlowDelta(cur.operatingExpenses, prev.operatingExpenses), prevYear, false);
    if (netDeltaEl) netDeltaEl.innerHTML = _tcDeltaChip(cashFlowDelta(netCashFlow, prevNet), prevYear, true);
  } else {
    if (salesDeltaEl) salesDeltaEl.innerHTML = '';
    if (expDeltaEl) expDeltaEl.innerHTML = '';
    if (netDeltaEl) netDeltaEl.innerHTML = '';
  }

  // ---- Secondary KPI chips row --------------------------------------------
  const kpisEl = $('tc-cf-kpis');
  if (kpisEl) {
    const marginCls = profitMargin == null ? '' : profitMargin >= 0 ? 'cf-kpi-good' : 'cf-kpi-bad';
    const napCls = netAfterPayouts >= 0 ? 'cf-kpi-good' : 'cf-kpi-bad';
    const chip = (label, value, valCls = '', title = '') =>
      `<div class="cf-kpi"${title ? ` title="${escapeHtml(title)}"` : ''}>
        <div class="cf-kpi-val ${valCls}">${value}</div>
        <div class="cf-kpi-label">${label}</div>
      </div>`;
    kpisEl.innerHTML = [
      chip('Profit Margin', profitMargin == null ? '—' : `${profitMargin.toFixed(1)}%`, marginCls, 'Net cash flow ÷ gross sales'),
      chip('Transactions', String(cur.txnCount), '', 'Number of sales in this period'),
      chip('Avg Sale', avgSale == null ? '—' : fmt(avgSale, baseCurrency), '', 'Gross sales ÷ transactions'),
      chip('Artist Payouts', fmt(artistPayouts, baseCurrency), 'cf-kpi-muted', 'Earnings paid or retained by artists — excluded from operating expenses'),
      ...(cur.artistDebtRecovered ? [chip('Author debt recovered', fmt(cur.artistDebtRecovered, baseCurrency), 'cf-kpi-muted', 'Debt cleared by combined payments — kept separate from new sales')] : []),
      chip('Net After Payouts', fmt(netAfterPayouts, baseCurrency), napCls, 'After artist payouts and debt repayments; combined payments count on their payment date'),
    ].join('');
  }

  // ---- FX rate-staleness banner -------------------------------------------
  const fxEl = $('tc-fx-warning');
  if (fxEl) {
    const stale = (allLedger || []).filter(r => r.hasRateError).length;
    const estimated = (allLedger || []).filter(r => r.rateEstimated).length;
    if (stale > 0) {
      fxEl.innerHTML =
        `<div class="cf-fx-warn" role="status">
          <span class="cf-fx-ic" aria-hidden="true">⚠</span>
          <span>${stale} transaction${stale === 1 ? '' : 's'} used a fallback exchange rate (1.0) — totals may be inaccurate. Refresh FX rates and reload.</span>
        </div>`;
    } else if (estimated > 0) {
      fxEl.innerHTML =
        `<div class="cf-fx-warn" role="status">
          <span class="cf-fx-ic" aria-hidden="true">⚠</span>
          <span>${estimated} foreign-currency sale${estimated === 1 ? ' is' : 's are'} shown at today's exchange rate for now. The rate from each sale's own date downloads the next time you're online, and the totals update then.</span>
        </div>`;
    } else {
      fxEl.innerHTML = '';
    }
  }

  // ---- Monthly / yearly mini bar chart (inline SVG) -----------------------
  const chartEl = $('tc-cf-chart');
  if (chartEl) {
    chartEl.innerHTML = _tcBuildCashFlowChart(allLedger, selectedYear, baseCurrency);
    _tcRenderSelectedCashFlowBucket();
  }
}

function _tcCashFlowBucketRows(key) {
  const data = window._tcCashFlowChartDetail || {};
  const monthly = data.selectedYear !== 'all' && data.selectedYear;
  return (data.ledger || []).filter((item) => {
    if (item.sourceType === 'artistPayout' || item.sourceType === 'artistDebtRecovery') return false;
    if (item.affectsCashFlow === false) return false;
    const date = item.date || '';
    const itemKey = monthly ? date.substring(0, 7) : date.substring(0, 4);
    return itemKey === key;
  });
}

function _tcRenderSelectedCashFlowBucket() {
  const data = window._tcCashFlowChartDetail || {};
  const detailEl = $('tc-cf-chart-detail');
  if (!detailEl) return;
  const buckets = data.buckets || [];
  const key = data.selectedKey || '';
  const bucket = buckets.find((b) => b.key === key);
  if (!bucket) {
    detailEl.innerHTML = '<div class="cf-chart-hint">Click a month or year to see its income and expense breakdown.</div>';
    return;
  }

  const rows = _tcCashFlowBucketRows(key).sort((a, b) => {
    // ⚡ Bolt Optimization: Replace slow localeCompare with string inequality for ISO dates
    const dA = a.date || '';
    const dB = b.date || '';
    return dA < dB ? -1 : (dA > dB ? 1 : 0);
  });
  const expenseRows = rows.filter((r) => !r.isIncome);
  const incomeRows = rows.filter((r) => r.isIncome);
  const activeType = data.detailType === 'income' || data.detailType === 'expenses' ? data.detailType : 'all';
  const visibleRows = activeType === 'income'
    ? incomeRows
    : activeType === 'expenses'
      ? expenseRows
      : rows;
  const total = (items) => items.reduce((sum, item) => sum + (Number(item.baseAmount) || 0), 0);
  const fmtSigned = (item) => `${item.isIncome ? '+' : '-'}${fmt(item.baseAmount || 0, data.baseCurrency || 'CAD')}`;
  const typeButton = (type, label, count) => `
    <button
      class="cf-detail-filter ${activeType === type ? 'is-active' : ''}"
      type="button"
      aria-pressed="${activeType === type ? 'true' : 'false'}"
      ${on.click('tcSetCashFlowDetailType', String(type))}>
      ${escapeHtml(label)} <span>${count}</span>
    </button>`;
  const rowHtml = (item) => `
    <tr>
      <td>${escapeHtml(item.date || '—')}</td>
      <td>${item.itemId != null && item.itemId !== ''
    ? moneyLinkHtml({ to: 'ledger', src: item.sourceType, book: item.sourceId || '', id: String(item.itemId) }, item.desc || item.type || 'Transaction')
    : escapeHtml(item.desc || item.type || 'Transaction')}</td>
      <td>${escapeHtml(item.cat || (item.isIncome ? 'Income' : 'Expense'))}</td>
      <td class="r ${item.isIncome ? 'cf-detail-income' : 'cf-detail-expense'}">${escapeHtml(fmtSigned(item))}</td>
    </tr>`;
  const label = data.selectedYear === 'all' ? bucket.label : `${bucket.label} ${data.selectedYear}`;
  detailEl.innerHTML = `
    <div class="cf-detail-card">
      <div class="cf-detail-head">
        <div>
          <div class="cf-detail-kicker">Selected period</div>
          <strong>${escapeHtml(label)}</strong>
        </div>
        <button class="btn tiny ghost" type="button" ${on.click('tcClearCashFlowBucket')}>Clear</button>
      </div>
      <div class="cf-detail-totals">
        <span><b>Income</b>${escapeHtml(fmt(total(incomeRows), data.baseCurrency || 'CAD'))}</span>
        <span><b>Expenses</b>${escapeHtml(fmt(total(expenseRows), data.baseCurrency || 'CAD'))}</span>
        <span><b>Net</b>${escapeHtml(fmt((bucket.income || 0) - (bucket.expense || 0), data.baseCurrency || 'CAD'))}</span>
      </div>
      <div class="cf-detail-filters" aria-label="Filter selected period transactions">
        ${typeButton('all', 'All', rows.length)}
        ${typeButton('income', 'Income only', incomeRows.length)}
        ${typeButton('expenses', 'Expenses only', expenseRows.length)}
      </div>
      <table class="cf-detail-table">
        <thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="r">Amount</th></tr></thead>
        <tbody>${visibleRows.length ? visibleRows.map(rowHtml).join('') : '<tr><td colspan="4">No transactions match this filter.</td></tr>'}</tbody>
      </table>
    </div>`;
}

function tcSelectCashFlowBucket(key) {
  if (!window._tcCashFlowChartDetail) return;
  window._tcCashFlowChartDetail.selectedKey = key;
  window._tcCashFlowChartDetail.detailType = 'all';
  _tcRenderSelectedCashFlowBucket();
}

function tcSetCashFlowDetailType(type) {
  if (!window._tcCashFlowChartDetail) return;
  window._tcCashFlowChartDetail.detailType = type === 'income' || type === 'expenses' ? type : 'all';
  _tcRenderSelectedCashFlowBucket();
}

function tcClearCashFlowBucket() {
  if (!window._tcCashFlowChartDetail) return;
  window._tcCashFlowChartDetail.selectedKey = '';
  window._tcCashFlowChartDetail.detailType = 'all';
  _tcRenderSelectedCashFlowBucket();
}

function _tcBuildCashFlowChart(allLedger, selectedYear, baseCurrency) {
  const buckets = buildCashFlowBuckets(allLedger, selectedYear);
  const hasData = buckets.some(b => b.income > 0 || b.expense > 0);
  if (!buckets.length || !hasData) return '';

  const max = Math.max(1, ...buckets.map(b => Math.max(b.income, b.expense)));

  window._tcCashFlowChartDetail = {
    ledger: allLedger || [],
    buckets,
    selectedYear,
    baseCurrency,
    selectedKey: window._tcCashFlowChartDetail?.selectedKey || '',
    detailType: window._tcCashFlowChartDetail?.detailType || 'all',
  };
  if (!buckets.some((b) => b.key === window._tcCashFlowChartDetail.selectedKey)) {
    window._tcCashFlowChartDetail.selectedKey = '';
  }

  // Bars are flat boxes sized against the tallest figure. They are HTML rather
  // than an SVG so the year label and the printed totals are never stretched.
  const cols = buckets.map((b) => {
    const label = escapeHtml(b.label);
    const openKey = `${on.click('tcSelectCashFlowBucket', String(b.key))} data-keys`;
    const bar = (kind, word, value) => {
      const text = escapeHtml(fmt(value, baseCurrency));
      return `<div class="cf-chart-bar is-${kind}" tabindex="0" role="button" aria-label="View ${label} cash flow details" ${openKey} style="--cf-v:${((value / max) * 100).toFixed(2)}%" title="${label} ${word}: ${text}"><span class="cf-chart-val">${text}</span></div>`;
    };
    const incBar = b.income > 0 ? bar('income', 'income', b.income) : '';
    const expBar = b.expense > 0 ? bar('expense', 'expenses', b.expense) : '';
    return `<div class="cf-chart-col"><div class="cf-chart-lane">${incBar}${expBar}</div><span class="cf-chart-axis">${label}</span></div>`;
  }).join('');

  const title = selectedYear === 'all' ? 'Income vs expenses by year' : `Income vs expenses by month — ${selectedYear}`;
  return `
    <div class="cf-chart-head">
      <span class="cf-chart-title">${escapeHtml(title)}</span>
      <span class="cf-legend">
        <span class="cf-legend-item"><span class="cf-legend-dot is-income"></span>Income</span>
        <span class="cf-legend-item"><span class="cf-legend-dot is-expense"></span>Expenses</span>
      </span>
    </div>
    <div class="cf-chart-plot" role="group" aria-label="${escapeHtml(title)}">${cols}</div>
    <div id="tc-cf-chart-detail" class="cf-chart-detail" aria-live="polite"></div>`;
}

export {
  _tcBuildCashFlowChart, _tcCashFlowBucketRows, _tcDeltaChip, _tcRenderCashFlowSummary,
  _tcRenderSelectedCashFlowBucket, tcClearCashFlowBucket, tcSelectCashFlowBucket, tcSetCashFlowDetailType,
};
