// The shipping costs page: what customers paid for shipping against what postage
// cost, its filters, the by-hand fixes to an order's postage, and the profit,
// carrier, region and weight tables. Loads with shipping.js, its owner.
import { BOOK_LIST, states } from '../core/store.js';
import { renderPostageMatchWorklist } from './postage-match.js';
import { buildShippingLedgerHtml } from './shipping-ledger.js';
import { findShippingLedgerOrder, getShippingReconciliationOrders } from './shipping-orders.js';
import { buildShippingInsightsHtml, updateShippingSimulation } from './shipping-prices.js';
import { REGION_LABELS, shipmentRegion } from '../lib/countries.js';
import { csvCell } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { escapeHtml } from '../lib/html.js';
import { withAutoLocalPickup } from '../lib/local-pickup.js';
import { confirmDialog, promptDialog } from '../lib/modal.js';
import {
  carrierFromTracking, findPostageByKey, isPostageExpense, isPostageLinked, postageExpenseKey, postageRecipientName,
  suggestPostageMatches,
} from '../lib/postage-matching.js';
import { normalizeShippingOrderNumber, persistManualShippingLink } from '../lib/shipping-reconciliation.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';

async function editPostageCost(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  const current = h.postagePaid || 0;
  const input = await promptDialog(`What did you pay to ship order ${h.num}, in Canadian dollars?`, current, { title: 'Postage paid', okLabel: 'Save', inputType: 'number' });
  if (input === null) return;

  const val = Number(input);
  if (isNaN(val) || val < 0) {
    showToast('Invalid postage cost amount', 'err');
    return;
  }

  h.postagePaid = val;
  h.manualPostagePaid = true;
  await window.saveState(bookId);
  showToast('Postage cost updated', 'ok');
  renderShippingAnalysisHub();
}

async function unlinkManualPostage(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  delete h.postagePaid;
  delete h.manualPostagePaid;
  delete h.localPickup;
  await window.saveState(bookId);
  showToast('Manual postage cleared', 'ok');
  renderShippingAnalysisHub();
}

async function dismissShippingAnalysisOrder(bookId, orderIdentifier, { asked = false } = {}) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  const ok = asked || await confirmDialog(`Are you sure you want to dismiss order "${h.num}" from the shipping ledger and calculations? It will be hidden.`, {
    danger: false,
    okLabel: 'Dismiss Order'
  });
  if (!ok) return;

  h.excludeFromShipping = true;
  await window.saveState(bookId);
  showToast('Order dismissed from shipping', 'ok');
  renderShippingAnalysisHub();
}

// A local pick-up order never gets a label: the customer collects it in
// person, so there is no postage to link. Recording it as a $0 manual postage
// keeps every total and margin that already understands manual postage
// correct, and the flag lets the row say *why* it is zero.
async function markShippingOrderLocalPickup(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  h.localPickup = true;
  delete h.pickupDeclined;
  h.manualPostagePaid = true;
  h.postagePaid = 0;
  await window.saveState(bookId);
  showToast(`Order ${h.num} marked as local pick-up`, 'ok');
  renderShippingAnalysisHub();
}

// Orders whose checkout option says pick-up are treated as $0-postage
// pick-ups in the hub without the owner clicking anything. Derived on the
// in-memory copies, never saved, so an owner's own choice always wins.
function applyAutoLocalPickups(orders) {
  const linkedNumbers = new Set((TAX_CENTER.businessExpenses || [])
    .filter(e => isPostageExpense(e) && e.shippingMatchStatus === 'matched')
    .map(e => normalizeShippingOrderNumber(e.shippingOrderNumber))
    .filter(Boolean));
  orders.forEach((o, i) => {
    orders[i] = withAutoLocalPickup(o, linkedNumbers.has(normalizeShippingOrderNumber(o.num)));
  });
}

async function unmarkShippingOrderLocalPickup(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  delete h.localPickup;
  if (h.manualPostagePaid && !Number(h.postagePaid)) {
    delete h.postagePaid;
    delete h.manualPostagePaid;
  }
  // Remembered so an order whose checkout option says pick-up is not
  // re-recognised as one the next time the ledger draws.
  h.pickupDeclined = true;
  await window.saveState(bookId);
  showToast(`Order ${h.num} is no longer a local pick-up`, 'ok');
  renderShippingAnalysisHub();
}

async function restoreShippingAnalysisOrder(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  delete h.excludeFromShipping;
  await window.saveState(bookId);
  showToast('Order restored to shipping ledger', 'ok');
  renderShippingAnalysisHub();
}

function toggleAllShipAnalysisOrders(checked) {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox');
  checkboxes.forEach(cb => cb.checked = checked);
  updateShipAnalysisBatchActionUI();
}

function updateShipAnalysisBatchActionUI() {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox:checked');
  const batchActions = $('ship-analysis-batch-actions');
  if (!batchActions) return;
  if (checkboxes.length > 0) {
    batchActions.style.display = 'flex';
    $('ship-analysis-batch-count').textContent = checkboxes.length;
  } else {
    batchActions.style.display = 'none';
    $('selectAllShipOrders').checked = false;
  }
}

async function batchDismissShippingAnalysisOrders() {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox:checked');
  if (checkboxes.length === 0) return;

  const ok = await confirmDialog(`Are you sure you want to dismiss ${checkboxes.length} selected orders from the calculations?`, {
    danger: false,
    okLabel: 'Dismiss Selected'
  });
  if (!ok) return;

  const updatesByBook = {};
  checkboxes.forEach(cb => {
    const [bookId, orderIdentifier] = cb.value.split('|');
    const h = findShippingLedgerOrder(bookId, orderIdentifier);
    if (h) {
      h.excludeFromShipping = true;
      updatesByBook[bookId] = true;
    }
  });

  const promises = Object.keys(updatesByBook).map(bookId => window.saveState(bookId));
  await Promise.all(promises);

  showToast(`Dismissed ${checkboxes.length} orders`, 'ok');
  renderShippingAnalysisHub();
}

let shipAnalysisBookFilter = 'all';
let shipAnalysisMarginFilter = 'all';
let shipAnalysisCarrierFilter = 'all';
let shipAnalysisRegionFilter = 'all';
let shipAnalysisWeightFilter = 'all';
let shipAnalysisSearchQuery = '';
let shipAnalysisRecentlySavedOrderId = '';
let shipAnalysisCurrentPage = 1;
const SHIP_ANALYSIS_PAGE_SIZE = 10;

function toggleShipAnalysisCarrierFilter(carrier) {
  shipAnalysisCarrierFilter = shipAnalysisCarrierFilter === carrier ? 'all' : carrier;
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

function toggleShipAnalysisRegionFilter(region) {
  shipAnalysisRegionFilter = shipAnalysisRegionFilter === region ? 'all' : region;
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

function toggleShipAnalysisWeightFilter(weightBand) {
  shipAnalysisWeightFilter = shipAnalysisWeightFilter === weightBand ? 'all' : weightBand;
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

function clearAllShipAnalysisFilters() {
  shipAnalysisCarrierFilter = 'all';
  shipAnalysisRegionFilter = 'all';
  shipAnalysisWeightFilter = 'all';
  shipAnalysisBookFilter = 'all';
  shipAnalysisMarginFilter = 'all';
  shipAnalysisSearchQuery = '';
  shipAnalysisCurrentPage = 1;
  const bSel = $('ship-analysis-book-filter');
  if (bSel) bSel.value = 'all';
  const sInput = $('ship-analysis-search');
  if (sInput) sInput.value = '';
  renderShippingAnalysisHub();
}

function changeShipAnalysisPage(page) {
  shipAnalysisCurrentPage = page;
  renderShippingAnalysisHub();
}

function onShipAnalysisBookFilterChange() {
  const select = $('ship-analysis-book-filter');
  if (select) {
    shipAnalysisBookFilter = select.value;
  }
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

function setShipAnalysisMarginFilter(val) {
  shipAnalysisMarginFilter = val;
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

function onShipAnalysisSearch(val) {
  shipAnalysisSearchQuery = String(val || '').trim().toLowerCase();
  shipAnalysisCurrentPage = 1;
  renderShippingAnalysisHub();
}

async function onInlinePostageChange(inputEl) {
  const bookId = inputEl.dataset.bookId;
  const orderIdentifier = inputEl.dataset.orderId;
  const val = parseFloat(inputEl.value);

  if (isNaN(val) || val < 0) {
    showToast('Invalid postage cost amount', 'err');
    // Restore previous value
    renderShippingAnalysisHub();
    return;
  }

  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  h.postagePaid = val;
  h.manualPostagePaid = true;
  await window.saveState(bookId);

  shipAnalysisRecentlySavedOrderId = orderIdentifier;
  showToast(`Postage cost updated for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  renderShippingAnalysisHub();

  setTimeout(() => {
    shipAnalysisRecentlySavedOrderId = '';
  }, 1500);
}

async function onInlineShippingPaidChange(inputEl) {
  const bookId = inputEl.dataset.bookId;
  const orderIdentifier = inputEl.dataset.orderId;
  const val = parseFloat(inputEl.value);

  if (isNaN(val) || val < 0) {
    showToast('Invalid shipping paid amount', 'err');
    renderShippingAnalysisHub();
    return;
  }

  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  h.shippingPaid = val;
  h.manualShippingPaid = true;
  await window.saveState(bookId);

  shipAnalysisRecentlySavedOrderId = orderIdentifier;
  showToast(`Customer paid amount updated for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  renderShippingAnalysisHub();

  setTimeout(() => {
    shipAnalysisRecentlySavedOrderId = '';
  }, 1500);
}

async function unlinkManualShippingPaid(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  delete h.manualShippingPaid;
  await window.saveState(bookId);

  showToast(`Cleared manual customer paid amount for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  renderShippingAnalysisHub();
}

async function confirmSuggestedShippoLink(orderNum, expenseKey) {
  // By identity, not `ref`: the suggestion pool now includes counter receipts,
  // which are created with a blank ref.
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('That postage receipt was not found. Try re-syncing Shippo.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';
  try {
    await persistManualShippingLink(expense, orderNum, () => saveTaxCenter());
    showToast(`Linked ${orderNum} to ${label} ✓`);
    renderShippingAnalysisHub();

    const row = document.getElementById(`shipping-ledger-row-${escapeHtml(orderNum)}`);
    if (row) {
      row.classList.add('flash-highlight');
      setTimeout(() => row.classList.remove('flash-highlight'), 2000);
    }
  } catch (err) {
    console.error('confirmSuggestedShippoLink failed', err);
    showToast('Could not save link. Please try again.', 'err');
  }
}

function openManualShippoLinkModal(orderNum) {
  // Any unlinked postage receipt, not only a Shippo one. A counter receipt is
  // the same kind of evidence and belongs in the same picker.
  const unlinkedExpenses = (TAX_CENTER.businessExpenses || []).filter(e =>
    isPostageExpense(e) && !isPostageLinked(e) && e.shippingMatchStatus !== 'dismissed'
  );
  // Best-first, so the surname the owner is looking for is usually the top row
  // rather than something to hunt for in date order.
  const order = getShippingReconciliationOrders().find(o =>
    normalizeShippingOrderNumber(o.num) === normalizeShippingOrderNumber(orderNum));
  const ranked = order
    ? unlinkedExpenses
      .map(e => ({ e, score: (suggestPostageMatches(e, [order], { limit: 1 })[0]?.score) ?? -1 }))
      .sort((a, b) => b.score - a.score)
    : unlinkedExpenses.map(e => ({ e, score: -1 }));

  const rows = ranked.map(({ e, score }) => {
    const reference = String(e.ref || '').replace(/^shippo:/, '') || 'No reference';
    const amount = (Number(e.baseAmount) || Number(e.amount) || 0).toFixed(2);
    const recipientRaw = postageRecipientName(e);
    const recipient = escapeHtml(recipientRaw || 'Unknown recipient');
    const date = escapeHtml(e.date || '—');
    const hint = score >= 100
      ? '<span class="manual-link-hint strong">Likely match</span>'
      : score >= 65
        ? '<span class="manual-link-hint">Possible match</span>'
        : '';
    return `
      <tr class="shippo-link-row" data-key="${escapeHtml(postageExpenseKey(e))}" data-name="${escapeHtml(recipientRaw.toLowerCase())}">
        <td class="mono">${escapeHtml(reference.slice(0, 20))}${reference.length > 20 ? '…' : ''}</td>
        <td>${recipient}${hint}</td>
        <td>${date}</td>
        <td style="text-align:right; font-weight:600;">CA$${amount}</td>
        <td style="text-align:right; width:60px;">
          <button class="manual-link-btn" ${on.click('doManualShippoLink', String(orderNum), String(postageExpenseKey(e)))}>Link</button>
        </td>
      </tr>`;
  }).join('');

  const modalHtml = `
    <div id="manual-link-modal-backdrop" class="manual-link-backdrop" ${on.click(['$self'], ['closeManualShippoLinkModal'])}>
      <div class="manual-link-modal">
        <div class="manual-link-header">
          <div>
            <div class="manual-link-eyebrow">Link postage</div>
            <div class="manual-link-title">Attach a paid receipt → <span>${escapeHtml(orderNum)}</span></div>
          </div>
          <button class="manual-link-close" ${on.click('closeManualShippoLinkModal')} aria-label="Close">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="manual-link-body">
          <input type="text" class="manual-link-search" placeholder="Search by recipient surname…" ${on.input('filterManualShippoLinkRows', now('value'))} />
          ${rows ? `
            <div class="manual-link-table-container">
              <table class="manual-link-table">
                <thead>
                  <tr>
                    <th>Shippo ID</th>
                    <th>Recipient</th>
                    <th>Date</th>
                    <th style="text-align:right;">Amount</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody id="manual-link-modal-rows">
                  ${rows}
                </tbody>
              </table>
            </div>` : `<div class="manual-link-empty">Every postage receipt in your ledger is already linked to an order. Import from Shippo, or log a counter receipt in the Tax Centre, to see more here.</div>`}
        </div>
      </div>
    </div>`;

  const backdrop = document.createElement('div');
  backdrop.innerHTML = modalHtml;
  document.body.appendChild(backdrop.firstElementChild);
}

function filterManualShippoLinkRows(query) {
  const tbody = $('manual-link-modal-rows');
  if (!tbody) return;
  const q = (query || '').toLowerCase().trim();
  tbody.querySelectorAll('.shippo-link-row').forEach(row => {
    const name = (row.dataset.name || '').toLowerCase();
    row.style.display = (!q || name.includes(q)) ? '' : 'none';
  });
}

async function doManualShippoLink(orderNum, expenseKey) {
  // Keyed by identity, not by `ref`: a counter receipt is created with an
  // empty ref, so `e.ref === txRef` matched whichever ref-less expense came
  // first — and linked that one's money to this order.
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('Expense not found.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';
  try {
    await persistManualShippingLink(expense, orderNum, () => saveTaxCenter());
    showToast(`Linked ${orderNum} to ${label} ✓`);
    closeManualShippoLinkModal();
    renderShippingAnalysisHub();

    const row = document.getElementById(`shipping-ledger-row-${escapeHtml(orderNum)}`);
    if (row) {
      row.classList.add('flash-highlight');
      setTimeout(() => row.classList.remove('flash-highlight'), 2000);
    }
  } catch (err) {
    console.error('doManualShippoLink failed', err);
    showToast('Could not save link. Please try again.', 'err');
  }
}

function closeManualShippoLinkModal() {
  const el = $('manual-link-modal-backdrop');
  if (el) el.remove();
}

async function unlinkShippoExpense(expenseKey) {
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('Expense not found.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';

  delete expense.shippingOrderNumber;
  delete expense.shippingMatchMethod;
  expense.shippingMatchStatus = 'unmatched';

  try {
    await saveTaxCenter();
    showToast(`Unlinked ${label}`, 'ok');
    renderShippingAnalysisHub();
    return true;
  } catch (err) {
    console.error('unlinkShippoExpense failed', err);
    showToast('Could not unlink. Please try again.', 'err');
  }
}

// The weight bucket an order falls in: the rows of the weight-band table and
// the values its weight filter toggles between.
function shipAnalysisWeightBand(weightKg) {
  if (weightKg < 0.5) return 'Under 0.5 kg';
  if (weightKg <= 1) return '0.5 - 1 kg';
  if (weightKg <= 2) return '1 - 2 kg';
  return 'Over 2 kg';
}

// Whether one order passes the hub's margin, carrier, region and weight
// filters. The P&L cards, the ledger and its CSV export all apply these, so
// each screen counts the same orders. `linkedFor(orderNumber)` gives the
// order's matched postage, `bookFor(id)` its book.
function passesShipAnalysisFilters(o, linkedFor, bookFor) {
  if (shipAnalysisMarginFilter !== 'all') {
    const customerPaidBase = Number(o.shippingPaid) || 0;
    const linked = linkedFor(normalizeShippingOrderNumber(o.num));

    if (shipAnalysisMarginFilter === 'missing') {
      if (customerPaidBase !== 0) return false;
    } else {
      const hasPostage = linked.length > 0 || !!o.manualPostagePaid;
      if (!hasPostage) return false;

      const postageCostCAD = o.manualPostagePaid
        ? (Number(o.postagePaid) || 0)
        : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);
      const margin = customerPaidBase - postageCostCAD;

      if (shipAnalysisMarginFilter === 'loss' && margin >= 0) return false;
      if (shipAnalysisMarginFilter === 'profit' && margin < 0) return false;
    }
  }

  if (shipAnalysisCarrierFilter !== 'all') {
    const linked = linkedFor(normalizeShippingOrderNumber(o.num));
    const carrier = o.manualPostagePaid
      ? 'Manual Override'
      : (linked.length > 0 ? parseCarrierInfo(linked[0].desc).provider : 'Unlinked');
    if (carrier !== shipAnalysisCarrierFilter) return false;
  }

  if (shipAnalysisRegionFilter !== 'all') {
    if (shipmentRegion(o.shipCountry) !== shipAnalysisRegionFilter) return false;
  }

  if (shipAnalysisWeightFilter !== 'all') {
    const weightKg = getWeightInKg(o.qty || 1, bookFor(o.bookId));
    if (shipAnalysisWeightBand(weightKg) !== shipAnalysisWeightFilter) return false;
  }

  return true;
}

function buildShippingPnLHtml(allOrders, relevantExpenses, shippoExpenses, bookFilterOptions, marginFilterOptions, isPub) {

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
    const linkedOrderCount = kpiOrders.length - unmatchedCount;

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
              <button class="btn" id="ship-bc-sync-btn" ${on.click('triggerBigCartelShippingSync')}>
                <span>🔄</span> Sync Big Cartel Shipping
              </button>
              <a class="shipping-pnl-action" href="#shipping-pnl-ledger">Review reconciliation</a>
            </div>
            <div class="shipping-pnl-header-meta" style="margin-top: 4px;">
              <span class="shipping-pnl-freshness">All recorded website orders</span>
            </div>
          </div>
        </header>
        <div class="shipping-pnl-toolbar">
          <div class="toolbar-group">
            <span class="toolbar-label">Book Filter</span>
            <div class="pill-select-wrapper">
              <select id="ship-analysis-book-filter" ${on.change('onShipAnalysisBookFilterChange')} class="pill-select-input">
                ${bookFilterOptions}
              </select>
              <span class="pill-select-arrow">▼</span>
            </div>
          </div>
          <div class="toolbar-group">
            <span class="toolbar-label">Margin Health</span>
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
            <span class="toolbar-label">Book Filter</span>
            <div class="pill-select-wrapper">
              <select id="ship-analysis-book-filter" ${on.change('onShipAnalysisBookFilterChange')} class="pill-select-input">
                ${bookFilterOptions}
              </select>
              <span class="pill-select-arrow">▼</span>
            </div>
          </div>
          <div class="toolbar-group">
            <span class="toolbar-label">Margin Health</span>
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

function buildShippingCarrierScorecardHtml(allOrders, relevantExpenses) {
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
            <th style="text-align:right; width:120px;">Total Cost</th>
            <th style="text-align:right; width:120px;">Avg/Package</th>
          </tr>
        </thead>
        <tbody>
          ${carrierRows}
        </tbody>
      </table>
    `
    : `<div class="empty-state" style="padding:1rem;">No carrier data logged.</div>`;


  return carrierTableHtml;
}

function buildShippingRegionSplitHtml(allOrders, shippoExpenses) {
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
          <th style="text-align:right; width:100px;">Actual Cost</th>
          <th style="text-align:right; width:100px;">Net Margin</th>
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

function buildShippingWeightBandHtml(allOrders, shippoExpenses) {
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
          <th style="text-align:right; width:90px;">Total Cost</th>
          <th style="text-align:right; width:90px;">Avg Cost</th>
          <th style="text-align:right; width:90px;">Net Margin</th>
        </tr>
      </thead>
      <tbody>
        ${weightRows}
      </tbody>
    </table>
  `;


  return weightTableHtml;
}

function renderShippingAnalysisHub() {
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

  hub.innerHTML = `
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
  `;

  // Rendered after the hub markup lands, because the worklist paints into a
  // container the template above just created.
  renderPostageMatchWorklist();
  setTimeout(updateShippingSimulation, 50);
}

function downloadFilteredShippingLedgerCSV() {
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

function parseCarrierInfo(desc) {
  if (!desc || !desc.startsWith('Shipping Label:')) {
    if (desc && desc.startsWith('Shippo shipping label')) {
      return { provider: 'Shippo', service: 'Postage' };
    }
    // A carrier the owner typed into a counter-receipt description. Checked
    // before the "Unknown" bail-out so hand-entered postage reaches the
    // scorecard under its real carrier instead of being lumped in with
    // everything unrecognised. Kept inline rather than in a shared helper
    // because tests/shipping-analysis-hub.test.js extracts this function's
    // source and evaluates it on its own.
    const haystack = ` ${String(desc).toLowerCase()} `;
    const named = [
      ['canada post', 'Canada Post'], ['postes canada', 'Canada Post'], ['canadapost', 'Canada Post'],
      ['purolator', 'Purolator'], ['fedex', 'FedEx'], ['usps', 'USPS'], ['dhl', 'DHL'],
      ['ups ', 'UPS'], ['stallion', 'Stallion Express'], ['chit chats', 'Chit Chats'],
    ].find(([needle]) => haystack.includes(needle));
    if (named) return { provider: named[1], service: 'Postage' };
    return { provider: 'Unknown', service: 'Unknown' };
  }
  const content = desc.replace('Shipping Label:', '').trim();
  const lastParen = content.lastIndexOf('(');
  const providerService = lastParen !== -1 ? content.slice(0, lastParen).trim() : content;
  const spaceIdx = providerService.indexOf(' ');
  if (spaceIdx === -1) return { provider: providerService, service: 'Standard' };
  const provider = providerService.slice(0, spaceIdx).trim();
  const service = providerService.slice(spaceIdx).trim();
  return { provider, service };
}

function parseTrackingNumber(desc) {
  if (!desc) return '';
  const match = desc.match(/#([A-Za-z0-9\-_]+)/);
  return match ? match[1] : '';
}

function guessCarrier(trackingNumber, trackingUrl, parsedCarrier) {
  if (parsedCarrier && parsedCarrier !== 'Unknown' && parsedCarrier !== 'Shippo') {
    return parsedCarrier;
  }
  try {
    const host = new URL(String(trackingUrl || '')).hostname.toLowerCase();
    const matchesHost = (domain) => host === domain || host.endsWith('.' + domain);
    if (matchesHost('canadapost-postescanada.ca') || matchesHost('canadapost.ca')) return 'Canada Post';
    if (matchesHost('ups.com')) return 'UPS';
    if (matchesHost('fedex.com')) return 'FedEx';
    if (matchesHost('usps.com')) return 'USPS';
    if (matchesHost('dhl.com')) return 'DHL';
  } catch { /* ignore non-URL values */ }

  // The number's own shape, via the shared detector, so a Canada Post
  // "LE 055 214 725 CA" is not reported as Shippo just because it arrived
  // through a counter receipt rather than the API.
  const byShape = carrierFromTracking(trackingNumber);
  if (byShape) return byShape;

  return parsedCarrier || 'Shippo';
}

function getWeightInLbs(qty, book) {
  if (!book || !book.shipWeight) return 1.2 * qty;
  const w = parseFloat(book.shipWeight) || 0;
  const unit = (book.shipWeightUnit || 'kg').toLowerCase();
  let weightInLbs = w * qty;
  if (unit === 'oz') weightInLbs = weightInLbs / 16;
  else if (unit === 'kg') weightInLbs = weightInLbs * 2.20462;
  else if (unit === 'g') weightInLbs = weightInLbs / 453.592;
  return weightInLbs;
}

function getWeightInKg(qty, book) {
  const lbs = getWeightInLbs(qty, book);
  return lbs * 0.45359237;
}

export {
  batchDismissShippingAnalysisOrders,
  changeShipAnalysisPage,
  clearAllShipAnalysisFilters,
  closeManualShippoLinkModal,
  confirmSuggestedShippoLink,
  dismissShippingAnalysisOrder,
  doManualShippoLink,
  downloadFilteredShippingLedgerCSV,
  editPostageCost,
  filterManualShippoLinkRows,
  getWeightInKg,
  getWeightInLbs,
  guessCarrier,
  markShippingOrderLocalPickup,
  onInlinePostageChange,
  onInlineShippingPaidChange,
  onShipAnalysisBookFilterChange,
  onShipAnalysisSearch,
  openManualShippoLinkModal,
  parseCarrierInfo,
  parseTrackingNumber,
  passesShipAnalysisFilters,
  renderShippingAnalysisHub,
  restoreShippingAnalysisOrder,
  setShipAnalysisMarginFilter,
  SHIP_ANALYSIS_PAGE_SIZE,
  shipAnalysisBookFilter,
  shipAnalysisCarrierFilter,
  shipAnalysisCurrentPage,
  shipAnalysisMarginFilter,
  shipAnalysisRecentlySavedOrderId,
  shipAnalysisRegionFilter,
  shipAnalysisSearchQuery,
  shipAnalysisWeightFilter,
  toggleAllShipAnalysisOrders,
  toggleShipAnalysisCarrierFilter,
  toggleShipAnalysisRegionFilter,
  toggleShipAnalysisWeightFilter,
  unlinkManualPostage,
  unlinkManualShippingPaid,
  unlinkShippoExpense,
  unmarkShippingOrderLocalPickup,
  updateShipAnalysisBatchActionUI,
};
