// The shipping numbers and their charts: by carrier, by region and by weight.
import { BOOK_LIST } from '../core/store.js';
import { now, on } from '../lib/actions.js';
import { shipmentRegion } from '../lib/countries.js';
import { escapeHtml } from '../lib/html.js';
import { getWeightInKg, parseCarrierInfo } from '../lib/postage-facts.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import {
  passesShipAnalysisFilters, shipAnalysisCarrierFilter, shipAnalysisMarginFilter, shipAnalysisRegionFilter,
  shipAnalysisSearchQuery, shipAnalysisWeightBand, shipAnalysisWeightFilter,
} from './shipping-filters.js';
import { noneHtml } from '../lib/parts.js';

export function buildShippingPnLHtml(allOrders, relevantExpenses, shippoExpenses, bookFilterOptions, marginFilterOptions, isPub) {

  // ⚡ Bolt Optimization: Pre-compute expenses grouped by order number to avoid O(N*M) lookups
  const shippoExpensesByOrder = new Map();
  (shippoExpenses || []).forEach(e => {
    if (e.shippingMatchStatus === 'matched') {
      const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
      if (num) {
        if (!shippoExpensesByOrder.has(num)) shippoExpensesByOrder.set(num, []);
        shippoExpensesByOrder.get(num).push(e);
      }
    }
  });

  const relevantExpensesByOrder = new Map();
  (relevantExpenses || []).forEach(e => {
    if (e.shippingMatchStatus === 'matched') {
      const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
      if (num) {
        if (!relevantExpensesByOrder.has(num)) relevantExpensesByOrder.set(num, []);
        relevantExpensesByOrder.get(num).push(e);
      }
    }
  });

  // First book per id wins, as find() did.
  const booksById = new Map();
  for (const book of BOOK_LIST) if (!booksById.has(book.id)) booksById.set(book.id, book);
  const linkedExpensesFor = (orderNumber) => (orderNumber && shippoExpensesByOrder.get(orderNumber)) || [];
  const bookFor = (id) => booksById.get(id);

  // Calculate dynamic counts for Margin Health filters based on active Book Filter (using allOrders)
  let countAll = 0;
  let countLoss = 0;
  let countProfit = 0;
  let countMissing = 0;
  let countDismissed = 0;

  allOrders.forEach(o => {
    if (o.excludeFromShipping) {
      countDismissed++;
      return;
    }
    countAll++;

    const customerPaidBase = Number(o.shippingPaid) || 0;
    if (customerPaidBase === 0) {
      countMissing++;
    }

    const orderNumber = normalizeShippingOrderNumber(o.num);
    const linked = orderNumber ? (shippoExpensesByOrder.get(orderNumber) || []) : [];
    const hasPostage = linked.length > 0 || !!o.manualPostagePaid;
    if (hasPostage) {
      const postageCostCAD = o.manualPostagePaid
        ? (Number(o.postagePaid) || 0)
        : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);
      const margin = customerPaidBase - postageCostCAD;
      if (margin < 0) {
        countLoss++;
      } else {
        countProfit++;
      }
    }
  });

  // ── 1. Calculate P&L KPIs (Publisher view only) ──
  let pnlHtml = '';

  if (isPub) {
    const activeOrders = allOrders.filter(o => !o.excludeFromShipping);

    // Apply all interactive filters to compute current P&L totals
    const kpiOrders = activeOrders.filter(o => passesShipAnalysisFilters(o, linkedExpensesFor, bookFor));

    // ⚡ Bolt Optimization: Loop Fusion
    // Combined multiple passes over kpiOrders into a single imperative loop
    // to calculate totalShippingIncome, totalPostageCost, and markup stats simultaneously,
    // avoiding multiple intermediate closures and reduce operations.
    let totalShippingIncome = 0;
    let totalPostageCost = 0;
    let totalMarkupSum = 0;
    let markupCount = 0;

    const shippingTotalsResult = shippingTotals({ shippoExpenses, shippoExpensesByOrder, relevantExpensesByOrder, kpiOrders, totalShippingIncome, totalPostageCost, totalMarkupSum, markupCount });
    const { netMargin, marginClass, avgMarkupText, unmatchedCount } = shippingTotalsResult;
    ({ totalShippingIncome, totalPostageCost, totalMarkupSum, markupCount } = shippingTotalsResult);
    const linkedOrderCount = kpiOrders.length - unmatchedCount;

    pnlHtml = numbersBar({ bookFilterOptions, countAll, countLoss, countProfit, countMissing, countDismissed, pnlHtml, kpiOrders, totalShippingIncome, totalPostageCost, netMargin, marginClass, avgMarkupText, unmatchedCount, linkedOrderCount });
  } else {
    pnlHtml = `
      <div class="shipping-pnl-dashboard" style="margin-bottom: 24px; overflow: hidden;">
        <header class="shipping-pnl-header" style="padding: 24px 32px 20px;">
          <div>
            <span class="shipping-pnl-eyebrow" style="margin-bottom:4px;">Author finance</span>
            <h2 style="font-size: 1.8rem;">Shipping performance</h2>
          </div>
        </header>
        <div class="shipping-pnl-toolbar">
          <div class="toolbar-group">
            <span class="toolbar-label">Book filter</span>
            <div class="pill-select-wrapper">
              <select id="ship-analysis-book-filter" ${on.change('onShipAnalysisBookFilterChange')} class="pill-select-input">
                ${bookFilterOptions}
              </select>
              <span class="pill-select-arrow">▼</span>
            </div>
          </div>
          <div class="toolbar-group">
            <span class="toolbar-label">Margin health</span>
            <div class="filter-segmented-control">
              <button type="button" class="filter-segmented-pill ${shipAnalysisMarginFilter === 'all' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'all')}>
                All <span class="filter-pill-badge">${countAll}</span>
              </button>
              <button type="button" class="filter-segmented-pill loss ${shipAnalysisMarginFilter === 'loss' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'loss')}>
                Losses <span class="filter-pill-badge">${countLoss}</span>
              </button>
              <button type="button" class="filter-segmented-pill profit ${shipAnalysisMarginFilter === 'profit' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'profit')}>
                Profitable <span class="filter-pill-badge">${countProfit}</span>
              </button>
              <button type="button" class="filter-segmented-pill missing ${shipAnalysisMarginFilter === 'missing' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'missing')}>
                Missing <span class="filter-pill-badge">${countMissing}</span>
              </button>
              <button type="button" class="filter-segmented-pill dismissed ${shipAnalysisMarginFilter === 'dismissed' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'dismissed')}>
                Dismissed <span class="filter-pill-badge">${countDismissed}</span>
              </button>
            </div>
          </div>
          <div class="toolbar-group search-group">
            <span class="toolbar-label">Search</span>
            <div style="position:relative; display:inline-flex; align-items:center;">
              <input type="search" id="ship-analysis-search" placeholder="Order #, name..." value="${escapeHtml(shipAnalysisSearchQuery)}" ${on.input('onShipAnalysisSearch', now('value'))} class="pill-search-input">
            </div>
          </div>
        </div>
      </div>
    `;
  }

  return pnlHtml;
}

/** What customers paid for shipping against what it cost. */
function shippingTotals({ shippoExpenses, shippoExpensesByOrder, relevantExpensesByOrder, kpiOrders, totalShippingIncome, totalPostageCost, totalMarkupSum, markupCount }) {
  for (const o of kpiOrders) {
    const customerPaidBase = Number(o.shippingPaid) || 0;
    totalShippingIncome += customerPaidBase;

    const orderNumber = normalizeShippingOrderNumber(o.num);

    // Calculate postage cost (relevant expenses)
    const linkedRelevant = orderNumber ? (relevantExpensesByOrder.get(orderNumber) || []) : [];
    let costRelevant = 0;
    if (o.manualPostagePaid) {
      costRelevant = Number(o.postagePaid) || 0;
    } else {
      for (const e of linkedRelevant) {
        costRelevant += (Number(e.baseAmount) || Number(e.amount) || 0);
      }
    }
    totalPostageCost += costRelevant;

    // Calculate markup (shippo expenses)
    const linkedShippo = orderNumber ? (shippoExpensesByOrder.get(orderNumber) || []) : [];
    const hasPostageShippo = linkedShippo.length > 0 || !!o.manualPostagePaid;
    if (hasPostageShippo) {
      let costShippo = 0;
      if (o.manualPostagePaid) {
        costShippo = Number(o.postagePaid) || 0;
      } else {
        for (const e of linkedShippo) {
          costShippo += (Number(e.baseAmount) || Number(e.amount) || 0);
        }
      }
      if (costShippo > 0) {
        totalMarkupSum += ((customerPaidBase - costShippo) / costShippo) * 100;
        markupCount++;
      }
    }
  }

  const netMargin = totalShippingIncome - totalPostageCost;
  const marginClass = netMargin > 0 ? 'positive' : netMargin < 0 ? 'negative' : 'neutral';

  // Average markup calculation on linked orders
  const avgMarkup = markupCount > 0 ? (totalMarkupSum / markupCount) : 0;
  const avgMarkupText = markupCount > 0 ? `${avgMarkup > 0 ? '+' : ''}${avgMarkup.toFixed(1)}%` : '—';

  const matchedOrderNumbers = new Set(
    shippoExpenses
      .filter(e => e.shippingMatchStatus === 'matched')
      .map(e => normalizeShippingOrderNumber(e.shippingOrderNumber))
      .filter(Boolean)
  );
  const unmatchedCount = kpiOrders.filter(o => {
    if (o.manualPostagePaid) return false;
    return !matchedOrderNumbers.has(normalizeShippingOrderNumber(o.num));
  }).length;
  return { netMargin, marginClass, avgMarkupText, unmatchedCount, totalShippingIncome, totalPostageCost, totalMarkupSum, markupCount };
}

/** The figures at the top, with the filters. */
function numbersBar({ bookFilterOptions, countAll, countLoss, countProfit, countMissing, countDismissed, pnlHtml, kpiOrders, totalShippingIncome, totalPostageCost, netMargin, marginClass, avgMarkupText, unmatchedCount, linkedOrderCount }) {
  pnlHtml = `
      <section class="shipping-pnl-dashboard" aria-labelledby="shipping-pnl-title">
        <header class="shipping-pnl-header">
          <div>
            <p class="shipping-pnl-eyebrow">Publisher finance</p>
            <h2 id="shipping-pnl-title">Shipping performance</h2>
            <p class="shipping-pnl-intro">Understand recovered shipping costs and resolve outstanding postage records.</p>
          </div>
          <div style="display:flex; flex-direction:column; align-items:flex-end; gap:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <a class="shipping-pnl-action" href="#shipping-pnl-ledger">Review reconciliation</a>
            </div>
            <div class="shipping-pnl-header-meta" style="margin-top: 4px;">
              <span class="shipping-pnl-freshness">All recorded website orders</span>
            </div>
          </div>
        </header>
        <div class="shipping-pnl-toolbar">
          <div class="toolbar-group">
            <span class="toolbar-label">Book filter</span>
            <div class="pill-select-wrapper">
              <select id="ship-analysis-book-filter" ${on.change('onShipAnalysisBookFilterChange')} class="pill-select-input">
                ${bookFilterOptions}
              </select>
              <span class="pill-select-arrow">▼</span>
            </div>
          </div>
          <div class="toolbar-group">
            <span class="toolbar-label">Margin health</span>
            <div class="filter-segmented-control">
              <button type="button" class="filter-segmented-pill ${shipAnalysisMarginFilter === 'all' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'all')}>
                All <span class="filter-pill-badge">${countAll}</span>
              </button>
              <button type="button" class="filter-segmented-pill loss ${shipAnalysisMarginFilter === 'loss' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'loss')}>
                Losses <span class="filter-pill-badge">${countLoss}</span>
              </button>
              <button type="button" class="filter-segmented-pill profit ${shipAnalysisMarginFilter === 'profit' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'profit')}>
                Profitable <span class="filter-pill-badge">${countProfit}</span>
              </button>
              <button type="button" class="filter-segmented-pill missing ${shipAnalysisMarginFilter === 'missing' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'missing')}>
                Missing <span class="filter-pill-badge">${countMissing}</span>
              </button>
              <button type="button" class="filter-segmented-pill dismissed ${shipAnalysisMarginFilter === 'dismissed' ? 'active' : ''}" ${on.click('setShipAnalysisMarginFilter', 'dismissed')}>
                Dismissed <span class="filter-pill-badge">${countDismissed}</span>
              </button>
            </div>
          </div>
          <div class="toolbar-group search-group">
            <span class="toolbar-label">Search</span>
            <div style="position:relative; display:inline-flex; align-items:center;">
              <input type="search" id="ship-analysis-search" placeholder="Order #, name..." value="${escapeHtml(shipAnalysisSearchQuery)}" ${on.input('onShipAnalysisSearch', now('value'))} class="pill-search-input">
            </div>
          </div>
        </div>
        <div class="shipping-pnl-kpis">
          <article class="shipping-pnl-kpi">
            <span class="shipping-pnl-kpi-label">Shipping revenue</span>
            <strong>${totalShippingIncome.toFixed(2)} <small>CAD</small></strong>
            <span>Customer-paid shipping</span>
          </article>
          <article class="shipping-pnl-kpi">
            <span class="shipping-pnl-kpi-label">Postage cost</span>
            <strong>${totalPostageCost.toFixed(2)} <small>CAD</small></strong>
            <span>All imported Shippo labels</span>
          </article>
          <article class="shipping-pnl-kpi ${marginClass}">
            <span class="shipping-pnl-kpi-label">Net margin</span>
            <strong>${netMargin >= 0 ? '+' : ''}${netMargin.toFixed(2)} <small>CAD</small></strong>
            <span>Revenue less actual postage</span>
          </article>
          <article class="shipping-pnl-kpi">
            <span class="shipping-pnl-kpi-label">Link coverage</span>
            <strong>${linkedOrderCount} <small>/ ${kpiOrders.length} orders</small></strong>
            <span>${avgMarkupText} average markup on linked orders</span>
          </article>
        </div>
        <section class="shipping-pnl-attention" aria-labelledby="shipping-pnl-attention-title">
          <div>
            <p class="shipping-pnl-eyebrow">Needs you</p>
            <h3 id="shipping-pnl-attention-title">Keep margins trustworthy</h3>
          </div>
          <div class="shipping-pnl-attention-item">
            <strong>${unmatchedCount}</strong>
            <span>Postage not linked</span>
          </div>
          <p>Unlinked orders show no settled postage or margin until a Shippo expense is matched.</p>
          <a href="#shipping-pnl-ledger">View ledger</a>
        </section>
      </section>
    `;
  return pnlHtml;
}

export function buildShippingCarrierScorecardHtml(allOrders, relevantExpenses) {
  // ── 2. Carrier Efficiency Scorecard ──
  const carrierStats = {};

  // A. Process linked Shippo expenses
  relevantExpenses.forEach(e => {
    const { provider, service } = parseCarrierInfo(e.desc);
    const cost = Number(e.baseAmount) || Number(e.amount) || 0;
    if (!carrierStats[provider]) {
      carrierStats[provider] = { count: 0, totalCost: 0, services: {} };
    }
    carrierStats[provider].count++;
    carrierStats[provider].totalCost += cost;

    if (!carrierStats[provider].services[service]) {
      carrierStats[provider].services[service] = { count: 0, totalCost: 0 };
    }
    carrierStats[provider].services[service].count++;
    carrierStats[provider].services[service].totalCost += cost;
  });

  // B. Process manual entries from active/relevant orders
  allOrders.forEach(o => {
    if (o.manualPostagePaid && !o.excludeFromShipping) {
      const cost = Number(o.postagePaid) || 0;
      const provider = 'Manual Override';
      const service = 'Manual';
      if (!carrierStats[provider]) {
        carrierStats[provider] = { count: 0, totalCost: 0, services: {} };
      }
      carrierStats[provider].count++;
      carrierStats[provider].totalCost += cost;

      if (!carrierStats[provider].services[service]) {
        carrierStats[provider].services[service] = { count: 0, totalCost: 0 };
      }
      carrierStats[provider].services[service].count++;
      carrierStats[provider].services[service].totalCost += cost;
    }
  });

  let carrierRows = '';
  Object.keys(carrierStats).forEach(provider => {
    const data = carrierStats[provider];
    const avg = data.count > 0 ? (data.totalCost / data.count) : 0;
    const isActive = (shipAnalysisCarrierFilter === provider);
    const rowClass = isActive ? 'active-insight-row' : '';
    carrierRows += `
      <tr class="insight-clickable-row ${rowClass}" ${on.click('toggleShipAnalysisCarrierFilter', String(provider))} title="Click to filter ledger by ${escapeHtml(provider)}">
        <td style="font-weight:600; color:var(--os-second); display:flex; align-items:center; gap:8px;">
          ${isActive ? '<span class="insight-active-dot"></span>' : ''}
          ${escapeHtml(provider)}
        </td>
        <td style="text-align:center;">${data.count}</td>
        <td style="text-align:right;">${data.totalCost.toFixed(2)} CAD</td>
        <td style="text-align:right; font-weight:600;">${avg.toFixed(2)} CAD</td>
      </tr>
    `;
  });

  const carrierTableHtml = carrierRows
    ? `
      <table class="shipping-pnl-insight-table">
        <thead>
          <tr>
            <th style="text-align:left;">Carrier</th>
            <th style="text-align:center; width:80px;">Shipments</th>
            <th style="text-align:right; width:120px;">Total cost</th>
            <th style="text-align:right; width:120px;">Avg/Package</th>
          </tr>
        </thead>
        <tbody>
          ${carrierRows}
        </tbody>
      </table>
    `
    : noneHtml({ title: 'No parcels to compare yet' });

  return carrierTableHtml;
}

export function buildShippingRegionSplitHtml(allOrders, shippoExpenses) {
  // ── 3. Domestic vs. International Margin Split ──
  let caCount = 0, caRevenue = 0, caCost = 0;
  let usCount = 0, usRevenue = 0, usCost = 0;
  let intlCount = 0, intlRevenue = 0, intlCost = 0;

  allOrders.forEach(o => {
    if (o.excludeFromShipping) return;
    const revenue = Number(o.shippingPaid) || 0;

    const orderNumber = normalizeShippingOrderNumber(o.num);
    const linked = orderNumber ? shippoExpenses.filter(e =>
      e.shippingMatchStatus === 'matched' && normalizeShippingOrderNumber(e.shippingOrderNumber) === orderNumber
    ) : [];

    const cost = o.manualPostagePaid
      ? (Number(o.postagePaid) || 0)
      : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);

    const destRegion = shipmentRegion(o.shipCountry);

    if (destRegion === 'CA') {
      caCount++;
      caRevenue += revenue;
      caCost += cost;
    } else if (destRegion === 'US') {
      usCount++;
      usRevenue += revenue;
      usCost += cost;
    } else {
      intlCount++;
      intlRevenue += revenue;
      intlCost += cost;
    }
  });

  const caMargin = caRevenue - caCost;
  const usMargin = usRevenue - usCost;
  const intlMargin = intlRevenue - intlCost;

  const isCaActive = (shipAnalysisRegionFilter === 'CA');
  const isUsActive = (shipAnalysisRegionFilter === 'US');
  const isIntlActive = (shipAnalysisRegionFilter === 'intl');
  const caRowClass = isCaActive ? 'active-insight-row' : '';
  const usRowClass = isUsActive ? 'active-insight-row' : '';
  const intlRowClass = isIntlActive ? 'active-insight-row' : '';

  const splitTableHtml = `
    <table class="shipping-pnl-insight-table">
      <thead>
        <tr>
          <th style="text-align:left;">Region</th>
          <th style="text-align:center; width:70px;">Orders</th>
          <th style="text-align:right; width:100px;">Charged</th>
          <th style="text-align:right; width:100px;">Actual cost</th>
          <th style="text-align:right; width:100px;">Net margin</th>
        </tr>
      </thead>
      <tbody>
        <tr class="insight-clickable-row ${caRowClass}" ${on.click('toggleShipAnalysisRegionFilter', 'CA')} title="Click to filter ledger by Canadian">
          <td style="font-weight:600; color:var(--os-second); display:flex; align-items:center; gap:8px;">
            ${isCaActive ? '<span class="insight-active-dot"></span>' : ''}
            🇨🇦 Canadian
          </td>
          <td style="text-align:center;">${caCount}</td>
          <td style="text-align:right;">${caRevenue.toFixed(2)} CAD</td>
          <td style="text-align:right;">${caCost.toFixed(2)} CAD</td>
          <td style="text-align:right; font-weight:700; color:${caMargin >= 0 ? 'var(--os-text-good)' : 'var(--os-text-bad)'};">${caMargin >= 0 ? '+' : ''}${caMargin.toFixed(2)} CAD</td>
        </tr>
        <tr class="insight-clickable-row ${usRowClass}" ${on.click('toggleShipAnalysisRegionFilter', 'US')} title="Click to filter ledger by USA">
          <td style="font-weight:600; color:var(--os-second); display:flex; align-items:center; gap:8px;">
            ${isUsActive ? '<span class="insight-active-dot"></span>' : ''}
            🇺🇸 USA
          </td>
          <td style="text-align:center;">${usCount}</td>
          <td style="text-align:right;">${usRevenue.toFixed(2)} CAD</td>
          <td style="text-align:right;">${usCost.toFixed(2)} CAD</td>
          <td style="text-align:right; font-weight:700; color:${usMargin >= 0 ? 'var(--os-text-good)' : 'var(--os-text-bad)'};">${usMargin >= 0 ? '+' : ''}${usMargin.toFixed(2)} CAD</td>
        </tr>
        <tr class="insight-clickable-row ${intlRowClass}" ${on.click('toggleShipAnalysisRegionFilter', 'intl')} title="Click to filter ledger by International">
          <td style="font-weight:600; color:var(--os-second); display:flex; align-items:center; gap:8px;">
            ${isIntlActive ? '<span class="insight-active-dot"></span>' : ''}
            🌍 International
          </td>
          <td style="text-align:center;">${intlCount}</td>
          <td style="text-align:right;">${intlRevenue.toFixed(2)} CAD</td>
          <td style="text-align:right;">${intlCost.toFixed(2)} CAD</td>
          <td style="text-align:right; font-weight:700; color:${intlMargin >= 0 ? 'var(--os-text-good)' : 'var(--os-text-bad)'};">${intlMargin >= 0 ? '+' : ''}${intlMargin.toFixed(2)} CAD</td>
        </tr>
      </tbody>
    </table>
  `;

  return splitTableHtml;
}

export function buildShippingWeightBandHtml(allOrders, shippoExpenses) {
  // ── 4. Package Weight Band Cost Average ──
  const weightBands = {
    'Under 0.5 kg': { count: 0, totalCost: 0, totalRevenue: 0 },
    '0.5 - 1 kg': { count: 0, totalCost: 0, totalRevenue: 0 },
    '1 - 2 kg': { count: 0, totalCost: 0, totalRevenue: 0 },
    'Over 2 kg': { count: 0, totalCost: 0, totalRevenue: 0 }
  };

  // ⚡ Bolt Optimization: this ran BOOK_LIST.find() and a shippoExpenses.filter()
  // (each re-normalizing every expense's order number) once PER ORDER, i.e.
  // O(orders × books + orders × expenses). Both allOrders and shippoExpenses cover
  // the shop's full history and only grow over time, so building a book-by-id Map
  // and a matched-expenses-by-order-number Map once up front turns this into a
  // single O(orders + books + expenses) pass with O(1) lookups per order.
  const bookById = new Map(BOOK_LIST.map(b => [b.id, b]));
  const matchedExpensesByOrderNumber = new Map();
  for (const e of shippoExpenses) {
    if (e.shippingMatchStatus !== 'matched') continue;
    const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
    if (!num) continue;
    const bucket = matchedExpensesByOrderNumber.get(num);
    if (bucket) bucket.push(e);
    else matchedExpensesByOrderNumber.set(num, [e]);
  }

  allOrders.forEach(o => {
    if (o.excludeFromShipping) return;
    const book = bookById.get(o.bookId);
    const weightKg = getWeightInKg(o.qty || 1, book);

    const orderNumber = normalizeShippingOrderNumber(o.num);
    const linked = orderNumber ? (matchedExpensesByOrderNumber.get(orderNumber) || []) : [];

    const hasPostage = linked.length > 0 || !!o.manualPostagePaid;
    if (hasPostage) {
      const cost = o.manualPostagePaid
        ? (Number(o.postagePaid) || 0)
        : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);

      const revenue = Number(o.shippingPaid) || 0;

      const band = shipAnalysisWeightBand(weightKg);

      weightBands[band].count++;
      weightBands[band].totalCost += cost;
      weightBands[band].totalRevenue += revenue;
    }
  });

  let weightRows = '';
  Object.keys(weightBands).forEach(band => {
    const data = weightBands[band];
    const avg = data.count > 0 ? (data.totalCost / data.count) : 0;
    const margin = data.totalRevenue - data.totalCost;
    const isActive = (shipAnalysisWeightFilter === band);
    const rowClass = isActive ? 'active-insight-row' : '';
    weightRows += `
      <tr class="insight-clickable-row ${rowClass}" ${on.click('toggleShipAnalysisWeightFilter', String(band))} title="Click to filter ledger by ${band}">
        <td style="font-weight:600; color:var(--os-second); display:flex; align-items:center; gap:8px;">
          ${isActive ? '<span class="insight-active-dot"></span>' : ''}
          ${band}
        </td>
        <td style="text-align:center;">${data.count}</td>
        <td style="text-align:right;">${data.totalCost.toFixed(2)} CAD</td>
        <td style="text-align:right; font-weight:600;">${avg.toFixed(2)} CAD</td>
        <td style="text-align:right; font-weight:700; color:${margin >= 0 ? 'var(--os-text-good)' : 'var(--os-text-bad)'};">${margin >= 0 ? '+' : ''}
${margin.toFixed(2)} CAD</td>
      </tr>
    `;
  });

  const weightTableHtml = `
    <table class="shipping-pnl-insight-table">
      <thead>
        <tr>
          <th style="text-align:left;">Weight Band</th>
          <th style="text-align:center; width:65px;">Shipments</th>
          <th style="text-align:right; width:90px;">Total cost</th>
          <th style="text-align:right; width:90px;">Average cost</th>
          <th style="text-align:right; width:90px;">Net margin</th>
        </tr>
      </thead>
      <tbody>
        ${weightRows}
      </tbody>
    </table>
  `;

  return weightTableHtml;
}
