// What shipping cost against what the customer paid: the page itself and its file. Its charts and its corrections are in the shipping-costs-*.js files.
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { BOOK_LIST, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { REGION_LABELS, shipmentRegion } from '../lib/countries.js';
import { csvCell } from '../lib/csv.js';
import { $ } from '../lib/dom.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { getWeightInKg, parseCarrierInfo } from '../lib/postage-facts.js';
import { isPostageExpense } from '../lib/postage-matching.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { showToast } from '../lib/toast.js';
import {
  buildShippingCarrierScorecardHtml, buildShippingPnLHtml, buildShippingRegionSplitHtml, buildShippingWeightBandHtml,
} from './shipping-costs-charts.js';
import { applyAutoLocalPickups } from './shipping-costs-edit.js';
import {
  passesShipAnalysisFilters, shipAnalysisBookFilter, shipAnalysisCarrierFilter, shipAnalysisMarginFilter,
  shipAnalysisRegionFilter, shipAnalysisWeightFilter,
} from './shipping-filters.js';
import { buildShippingLedgerHtml } from './shipping-ledger.js';
import { buildShippingInsightsHtml } from './shipping-prices.js';

export {
  editPostageCost, unlinkManualPostage, dismissShippingAnalysisOrder, markShippingOrderLocalPickup,
  unmarkShippingOrderLocalPickup, restoreShippingAnalysisOrder, toggleAllShipAnalysisOrders,
  updateShipAnalysisBatchActionUI, batchDismissShippingAnalysisOrders, onInlinePostageChange,
  onInlineShippingPaidChange, unlinkManualShippingPaid, confirmSuggestedShippoLink, openManualShippoLinkModal,
  filterManualShippoLinkRows, doManualShippoLink, closeManualShippoLinkModal, unlinkShippoExpense,
} from './shipping-costs-edit.js';

export function renderShippingAnalysisHub() {
  const hub = $('ship-analysis-hub');
  if (!hub) return;

  const isPub = !isAuthor();

  // 1. Gather all website orders matching the selected analysis book filter
  const allOrders = [];
  Object.keys(states).forEach(bookId => {
    if (shipAnalysisBookFilter === 'all' || bookId === shipAnalysisBookFilter) {
      const s = states[bookId];
      if (s && Array.isArray(s.hist)) {
        s.hist.forEach(h => {
          if (h && h.chan === 'Website' && !h.voided) {
            const dateMs = h.date ? new Date(h.date).getTime() : 0;
            allOrders.push({ ...h, bookId, _dateMs: dateMs });
          }
        });
      }
    }
  });

  allOrders.sort((a, b) => b._dateMs - a._dateMs);
  applyAutoLocalPickups(allOrders);

  // 2. Gather every postage cost, whichever carrier it came from.
  //
  // This filter used to be `ref.startsWith('shippo:')`, which meant postage
  // bought at a Canada Post counter and entered by hand was invisible to the
  // whole hub: no cost against the order, a margin that read as pure profit,
  // and an order stuck on "Needs link" forever. Every panel below reads from
  // this one list, so widening it here is what lets a counter receipt appear
  // in the P&L, the carrier scorecard, the ledger and the insights at once.
  const shippoExpenses = (TAX_CENTER.businessExpenses || []).filter(isPostageExpense);
  const relevantExpenses = (shipAnalysisBookFilter === 'all')
    ? shippoExpenses
    : (() => {
        // ⚡ Bolt Optimization: Use Set instead of Array.prototype.some() for O(1) lookups
        const validOrderNumbers = new Set(allOrders.map(o => normalizeShippingOrderNumber(o.num)));
        return shippoExpenses.filter(e => {
          const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
          return num && validOrderNumbers.has(num);
        });
      })();

  // Build the book filter dropdown options
  let bookFilterOptions = `<option value="all" ${shipAnalysisBookFilter === 'all' ? 'selected' : ''}>— All Books —</option>`;
  BOOK_LIST.forEach(b => {
    bookFilterOptions += `<option value="${b.id}" ${shipAnalysisBookFilter === b.id ? 'selected' : ''}>${escapeHtml(b.title)}</option>`;
  });

  let marginFilterOptions = `
    <option value="all" ${shipAnalysisMarginFilter === 'all' ? 'selected' : ''}>— All Margins —</option>
    <option value="loss" ${shipAnalysisMarginFilter === 'loss' ? 'selected' : ''}>Undercharged (Losses)</option>
    <option value="profit" ${shipAnalysisMarginFilter === 'profit' ? 'selected' : ''}>Profitable</option>
    <option value="missing" ${shipAnalysisMarginFilter === 'missing' ? 'selected' : ''}>Missing Cust. Paid</option>
    <option value="dismissed" ${shipAnalysisMarginFilter === 'dismissed' ? 'selected' : ''}>Dismissed / Hidden</option>
  `;

  const pnlHtml = buildShippingPnLHtml(allOrders, relevantExpenses, shippoExpenses, bookFilterOptions, marginFilterOptions, isPub);
  const carrierTableHtml = buildShippingCarrierScorecardHtml(allOrders, relevantExpenses);
  const splitTableHtml = buildShippingRegionSplitHtml(allOrders, shippoExpenses);
  const weightTableHtml = buildShippingWeightBandHtml(allOrders, shippoExpenses);
  const { ledgerTableHtml, activeFiltersBannerHtml } = buildShippingLedgerHtml(allOrders, shippoExpenses);
  const { insightsHtml, statsHtml } = buildShippingInsightsHtml(allOrders, shippoExpenses, carrierTableHtml, splitTableHtml, weightTableHtml);

  draw(hub, `
    ${pnlHtml}
    ${statsHtml}
    <section class="postage-match" id="postage-match" aria-labelledby="postage-match-title">
      <header class="shipping-pnl-section-header">
        <div>
          <p class="shipping-pnl-eyebrow">Postage receipts</p>
          <h3 id="postage-match-title">Match a paid receipt to its order</h3>
          <p class="postage-match-sub">Postage you bought at a counter has the customer's name on the receipt and nowhere else. Put the name in and the matching order is found for you — the tracking number goes on the order at the same time.</p>
        </div>
        <div class="postage-match-head-actions">
          <span class="pill gray" id="postage-match-count">0 to match</span>
          <button class="btn sm" type="button" id="postage-match-scan-all" ${on.click('scanAllPostageReceipts')}>Read all receipts</button>
          <button class="btn sm gold" type="button" id="postage-match-auto" ${on.click('autoMatchPostageReceipts')}>Match by name</button>
        </div>
      </header>
      <div id="postage-match-list" aria-live="polite"></div>
    </section>
    <section class="shipping-pnl-ledger" id="shipping-pnl-ledger" aria-labelledby="shipping-pnl-ledger-title">
      <header class="shipping-pnl-section-header">
        <div>
          <p class="shipping-pnl-eyebrow">Reconciliation ledger</p>
          <h3 id="shipping-pnl-ledger-title">Every order, clearly accounted for</h3>
        </div>
        <div style="display:flex; flex-direction:column; align-items:flex-end; gap:6px;">
          <button class="btn sm gold" ${on.click('downloadFilteredShippingLedgerCSV')} style="font-size:12.5px; padding:4px 10px; font-weight:600; cursor:pointer;">
            📥 Export CSV
          </button>
          <p>Unlinked orders are kept distinct so zeroes never imply settled postage.</p>
        </div>
      </header>
      ${activeFiltersBannerHtml}
      ${ledgerTableHtml}
    </section>
    ${insightsHtml}
  `);

  // Rendered after the hub markup lands, because the worklist paints into a
  // container the template above just created.
  screens.renderPostageMatchWorklist();
  setTimeout(screens.updateShippingSimulation, 50);
}

export function downloadFilteredShippingLedgerCSV() {
  // Same postage set the on-screen ledger uses. When this said `shippo:` and
  // the hub said "every carrier", the exported CSV quietly disagreed with the
  // table it was exported from — the worst kind of wrong number, because it is
  // the one that gets sent to an accountant.
  const shippoExpenses = (TAX_CENTER.businessExpenses || []).filter(isPostageExpense);

  // ⚡ Bolt Optimization: Pre-compute shippoExpenses by order number for O(1) lookups
  // replacing repeated O(N) array traversals (filter) in the filter and aggregate loops below.
  const shippoExpensesByOrder = new Map();
  for (const e of shippoExpenses) {
    if (e.shippingMatchStatus === 'matched') {
      const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
      if (num) {
        if (!shippoExpensesByOrder.has(num)) {
          shippoExpensesByOrder.set(num, []);
        }
        shippoExpensesByOrder.get(num).push(e);
      }
    }
  }

  // Unmatched Shippo receipts that point at an order, and books by id, are
  // looked up once here instead of rescanning every business expense (a
  // regex each) and every book for each exported row. First book per id
  // wins, as find() did.
  const suggestedOrderNumbers = new Set();
  for (const e of (TAX_CENTER.businessExpenses || [])) {
    if (!String(e?.ref || '').startsWith('shippo:') || e.shippingMatchStatus === 'matched') continue;
    const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
    if (num) suggestedOrderNumbers.add(num);
  }
  const booksById = new Map();
  for (const book of BOOK_LIST) if (!booksById.has(book.id)) booksById.set(book.id, book);
  const linkedExpensesFor = (orderNumber) => (orderNumber && shippoExpensesByOrder.get(orderNumber)) || [];
  const bookFor = (id) => booksById.get(id);

  const allOrders = [];
  Object.keys(states).forEach(bookId => {
    if (shipAnalysisBookFilter === 'all' || bookId === shipAnalysisBookFilter) {
      const s = states[bookId];
      if (s && Array.isArray(s.hist)) {
        s.hist.forEach(h => {
          if (h && h.chan === 'Website' && !h.voided) {
            const dateMs = h.date ? new Date(h.date).getTime() : 0;
            allOrders.push({ ...h, bookId, _dateMs: dateMs });
          }
        });
      }
    }
  });

  allOrders.sort((a, b) => b._dateMs - a._dateMs);
  applyAutoLocalPickups(allOrders);

  const filteredOrders = allOrders.filter(o => {
    if (shipAnalysisMarginFilter === 'dismissed') return o.excludeFromShipping === true;
    if (o.excludeFromShipping) return false;

    return passesShipAnalysisFilters(o, linkedExpensesFor, bookFor);
  });

  if (filteredOrders.length === 0) {
    showToast('No orders matching the active filters to export.', 'warn');
    return;
  }

  let csv = 'Lyricalmyrical Book Shipping Reconciliation Report\n';
  csv += 'Generated on: ' + today() + '\n';
  csv += `Active Filters: Book: ${shipAnalysisBookFilter}, Margin: ${shipAnalysisMarginFilter}, Carrier: ${shipAnalysisCarrierFilter}, Region: ${shipAnalysisRegionFilter}, Weight Band: ${shipAnalysisWeightFilter}\n\n`;

  const esc = csvCell;

  csv += 'Order Number,Recipient,Book Title,Qty,Weight (kg),Status,Customer Paid (CAD),Postage Cost (CAD),Margin (CAD),Carrier,Region,Shippo Ref\n';

  filteredOrders.forEach(o => {
    const orderNumber = normalizeShippingOrderNumber(o.num);
    const linked = orderNumber ? (shippoExpensesByOrder.get(orderNumber) || []) : [];

    const postageCostCAD = o.manualPostagePaid
      ? (Number(o.postagePaid) || 0)
      : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);

    const customerPaidBase = (Number(o.shippingPaid) || 0);
    const margin = customerPaidBase - postageCostCAD;

    const isLinked = linked.length > 0;
    const isSuggested = !!orderNumber && suggestedOrderNumbers.has(orderNumber);
    const isUndercharged = isLinked && (margin < 0);

    const statusLabel = o.excludeFromShipping
      ? 'Dismissed'
      : o.localPickup
        ? 'Local pick-up'
      : o.manualPostagePaid
        ? 'Manual'
        : (!isLinked && !isSuggested
          ? 'Needs link'
          : isSuggested
            ? 'Suggested'
            : isUndercharged
              ? 'Undercharged'
              : 'Matched');

    const book = booksById.get(o.bookId);
    const weightKg = getWeightInKg(o.qty || 1, book);

    const carrier = o.manualPostagePaid
      ? 'Manual Override'
      : (linked.length > 0 ? parseCarrierInfo(linked[0].desc).provider : 'Unlinked');

    const region = REGION_LABELS[shipmentRegion(o.shipCountry)];
    const ref = linked.length > 0 ? linked[0].ref : (o.manualPostagePaid ? 'Manual Override' : 'Unlinked');

    csv += `${esc(o.num)},${esc(o.shipName || o.name || 'Anonymous')},${esc(book?.title || 'Unknown book')},${o.qty || 1},${weightKg.toFixed(3)},${esc(statusLabel)},${customerPaidBase.toFixed(2)},${postageCostCAD.toFixed(2)},${margin.toFixed(2)},${esc(carrier)},${esc(region)},${esc(ref)}\n`;
  });

  downloadCsv(csv, `Lyrical_Shipping_Ledger_${today()}.csv`);
  showToast('✓ Filtered shipping ledger CSV exported');
}
