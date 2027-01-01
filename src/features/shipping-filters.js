// Which orders the postage page is showing: its filters, its search and its page number.
import { shipmentRegion } from '../lib/countries.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { $ } from '../lib/dom.js';
import { getWeightInKg, parseCarrierInfo } from '../lib/postage-facts.js';
import { screens } from '../core/screens.js';

export let shipAnalysisBookFilter = 'all';
export let shipAnalysisMarginFilter = 'all';
export let shipAnalysisCarrierFilter = 'all';
export let shipAnalysisRegionFilter = 'all';
export let shipAnalysisWeightFilter = 'all';
export let shipAnalysisSearchQuery = '';
export let shipAnalysisRecentlySavedOrderId = '';
export let shipAnalysisCurrentPage = 1;
export const SHIP_ANALYSIS_PAGE_SIZE = 10;

/** The row that was just changed is lit for a moment. */
export function markOrderJustSaved(orderIdentifier) {
  shipAnalysisRecentlySavedOrderId = orderIdentifier;
  setTimeout(() => {
    shipAnalysisRecentlySavedOrderId = '';
  }, 1500);
}

export function toggleShipAnalysisCarrierFilter(carrier) {
  shipAnalysisCarrierFilter = shipAnalysisCarrierFilter === carrier ? 'all' : carrier;
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

export function toggleShipAnalysisRegionFilter(region) {
  shipAnalysisRegionFilter = shipAnalysisRegionFilter === region ? 'all' : region;
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

export function toggleShipAnalysisWeightFilter(weightBand) {
  shipAnalysisWeightFilter = shipAnalysisWeightFilter === weightBand ? 'all' : weightBand;
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

export function clearAllShipAnalysisFilters() {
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
  screens.renderShippingAnalysisHub();
}

export function changeShipAnalysisPage(page) {
  shipAnalysisCurrentPage = page;
  screens.renderShippingAnalysisHub();
}

export function onShipAnalysisBookFilterChange() {
  const select = $('ship-analysis-book-filter');
  if (select) {
    shipAnalysisBookFilter = select.value;
  }
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

export function setShipAnalysisMarginFilter(val) {
  shipAnalysisMarginFilter = val;
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

export function onShipAnalysisSearch(val) {
  shipAnalysisSearchQuery = String(val || '').trim().toLowerCase();
  shipAnalysisCurrentPage = 1;
  screens.renderShippingAnalysisHub();
}

// The weight bucket an order falls in: the rows of the weight-band table and
// the values its weight filter toggles between.
export function shipAnalysisWeightBand(weightKg) {
  if (weightKg < 0.5) return 'Under 0.5 kg';
  if (weightKg <= 1) return '0.5 - 1 kg';
  if (weightKg <= 2) return '1 - 2 kg';
  return 'Over 2 kg';
}

// Whether one order passes the hub's margin, carrier, region and weight
// filters. The P&L cards, the ledger and its CSV export all apply these, so
// each screen counts the same orders. `linkedFor(orderNumber)` gives the
// order's matched postage, `bookFor(id)` its book.
export function passesShipAnalysisFilters(o, linkedFor, bookFor) {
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
