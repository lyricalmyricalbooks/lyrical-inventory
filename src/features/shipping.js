// Shipping — the shipping form, the orders to ship, and keeping postage and orders in
// step. The shipping costs page is in shipping-costs.js, shipping-prices.js and
// shipping-ledger.js, and matching counter receipts in postage-match.js.
// Each carrier, customs, buying, batches and refunds have files of their own too.
//
// Lifted out of src/main.js as one unit, the same way Open Call was. The
// reconciliation rules already lived in lib/shipping-reconciliation.js; this is
// the API calls, the DOM and the state around them.
//
// Deliberately NOT included, because they belong to the Big Cartel integration
// rather than to shipping: prefillShippingFromBigCartelOrder,
// hydrateShippingDestinationPhone, syncBigCartelShippingPaid and
// triggerBigCartelShippingSync. Shipping should not own a storefront's fetch
// logic. getAllStores stays in main.js for the same reason in reverse — it is a
// consignment concept that shipping merely reads.
//
// The cycle with main.js is safe for the reason set out in
// tests/features-boundary.test.js: nothing here runs at module-evaluation
// time. eslint's no-undef, an error in CI, keeps the import list below honest.
import { withAutoLocalPickup } from '../lib/local-pickup.js';
import { folioIconFor } from '../lib/folio-icons.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { notifyDevice } from '../lib/device-notify.js';
import {
  bigCartelShipQueue,
  nextOrderToShip,
  ordersStillToShip,
  queueCardClosed,
  shippedOrderNumbers,
  storefrontSaysShipped,
  waitingPhrase,
} from '../lib/ship-queue.js';
import { storeReversal } from '../lib/store-reversals.js';
import { HAND_LABEL_ORIENTATION_KEY, buildHandLabelDocument, returnLines } from '../lib/hand-label.js';
import { bigCartelTrackingByOrder, shipmentDate, trackingToStamp } from '../lib/bigcartel-tracking.js';
import {
  $,
  TAX_CENTER,
  _fxRateCache,
  addLog,
  fetchHistoricalRate,
  fetchLiveRate,
  getAllStores,
  isAuthor,
  normalizeCountryCode,
  renderHist,
  saveCatalogWithDeletions,
  saveState,
  sheetsUrl,
  showToast,
  switchTab,
  today,
} from '../main.js';
import { BOOKS, BOOK_LIST, states, activeBook, getState, getBook } from '../core/store.js';
import { saveReceiptToLocalFile, uploadReceiptToCloud } from './receipts.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import { openReviewInbox } from './review-inbox.js';
import { commitRecoveredWebsiteOrder, orders, renderOrders } from './website-orders.js';
import { readShippoTrack } from '../lib/carriers/shippo-rules.js';
import { isShippoTestKey, isWebsiteFulfilled } from '../lib/website-link.js';
import { refundCredit, refundState, unshipOrderForRefund } from '../lib/carriers/label-refunds.js';
import { _prefersReducedMotion, clearFieldErrors, closeM, confirmDialog, fieldError, openM } from '../lib/modal.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import {
  integrationBackoffMs,
  noteIntegrationFailure,
  noteIntegrationSuccess,
} from '../lib/integration-watch.js';
import {
  extractBigCartelAddress,
  getBigCartelIncluded,
  getBigCartelOrders,
  hydrateShippingDestinationPhone,
  refreshBigCartelOrdersIfDue,
} from './bigcartel.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { saveTaxCenter } from './tax-records.js';
import { escapeHtml, jsArg } from '../lib/html.js';
import {
  countryIsUnrecognized,
  countryName,
  countryOptions,
  resolveCountryCode,
  shipmentRegion,
} from '../lib/countries.js';
import { fmt, fmtD, roundCents, getBookCurrencyCode } from '../lib/money.js';
import { localDay } from '../lib/calendar-day.js';
import {
  buildRecoveredOrderEntry,
  recoveredOrderPrefill,
  validateRecoveredOrder,
} from '../lib/manual-website-order.js';
import {
  describeParcelPlan,
  orderParcelPlan,
  parcelLinesFromLedgerEntry,
} from '../lib/order-parcel-prefill.js';
import { bigCartelOrderLines, bigCartelOrderNumber } from '../lib/bigcartel-ledger-gap.js';
import {
  isPostageExpense,
  normalizeTrackingNumber,
} from '../lib/postage-matching.js';
import {
  applyShippoExpenseEnrichments,
  autoLinkConfidentShippingMatches,
  enrichShippoExpense,
  isUnresolvedShippoPostage,
  needsAmountAttention,
  linkedShippingSummary,
  normalizeShippingOrderNumber,
  persistManualShippingLink,
  reconcileShippingExpense,
  stageShippoExpenseEnrichment,
  writeShippingLink,
} from '../lib/shipping-reconciliation.js';
import {
  describeImportedLabels,
  dueForShippoCheck,
} from '../lib/carriers/shippo-watch.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import {
  describePostageReport,
  describeUnshipped,
  destinationLabel,
  postageReport,
  previousMonth,
  unshippedOrders,
} from '../lib/order-followups.js';
import {
  describePostageLosses,
  describeRatesAgainstPaid,
  describeShippingPriceCheck,
  newPostageLosses,
  rateAgainstPaid,
  shippingPriceCheck,
} from '../lib/shipping-price-check.js';
import {
  describeDeliveryNews,
  isDeliveryNews,
  readDelivery,
  shipmentsToFollow,
} from '../lib/delivery-watch.js';
import {
  SHIPPO_RECEIPT_EMAIL_QUERY,
  attachEmailReceipts,
  attachInvoiceReceipts,
  describeInvoiceAvailability,
  invoiceIndexByTransaction,
  isLabelUrlExpired,
  isSettledRefund,
  parseInvoiceItem,
  parseRefund,
  parseShippoReceiptEmail,
  shippoInvoicePageUrl,
  shippoTxIdFromRef,
} from '../lib/carriers/shippo-invoices.js';
import {
  ADDRESS_FIELD_LABELS,
  AUTO_VERIFY_DELAY_MS,
  SHIPPO_ADDRESSES_V1_URL,
  SHIPPO_VALIDATE_V2_URL,
  addressSignature,
  addressValidationBlocker,
  buildAddressValidationQuery,
  buildLegacyValidationPayload,
  describeShippoError,
  normalizeAddressVerification,
  shouldAutoVerify,
  verificationVerdict,
} from '../lib/address-verification.js';
import { registerActions, registeredActions } from '../lib/actions.js';
import {
  SUGGEST_DELAY_MS,
  buildSuggestUrl,
  parseSuggestions,
  shouldSuggest,
} from '../lib/address-suggest.js';
import {
  verifyCanadaPostTrackingPin,
  resolveCanadaPostEnvironment,
  resolveCanadaPostCredentials,
  executeCanadaPostProxy,
} from '../lib/carriers/canadapost.js';
import {
  resolveListShipmentsEndpoint,
  resolveShipmentDetailsEndpoint,
  resolveShipmentPriceEndpoint,
  resolveShipmentReceiptEndpoint,
} from '../lib/carriers/canadapost-endpoints.js';
import {
  absorbDuplicatePostage,
  buildPostageExpense,
  duplicatePostageRows,
  mergePostageCandidates,
  needsAmount,
  normalizeCanadaPostShipment,
  normalizeShippingEmail,
  postageCandidateRef,
  postageRowSource,
  postageTrackingIndex,
} from '../lib/postage-intake.js';
import { parseShippingEmail, shippingEmailQuery, trackingEmailQuery } from '../lib/shipping-email.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import {
  getFallbackShippingPhone, getShippingReconciliationOrders, postageExpenses, renderShippingReconciliationWorklist,
  setOrderShipped,
} from './shipping-orders.js';
import { renderPostageMatchWorklist } from './postage-match.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import {
  loadShippoIncotermPreference, onShippoDestCountryChange, renderShippoIncotermHint, renderZonosDutyCard,
  updateShippoCustomsTotalHint,
} from './customs.js';
import { calculateChitChatsRatesHandler, openChitChatsLabelHandler, recoverChitChatsRecords } from './chitchats.js';
import { calculateCanadaPostRatesHandler, hideCanadaPostRatesCard } from './canadapost-rates.js';
import { closeCanadaPostLabelModal, transmitCanadaPostManifestHandler } from './canadapost-labels.js';
import {
  _carrierTilePrices, bindRateReadinessWatchers, calculateShippoRates, carrierConnections, renderShippoRateReadiness,
  shippingFormFingerprint, shippoRateFormState,
} from './shippo-rates.js';

// Asked for by their buttons and by other screens through this file, which loads on demand.
export {
  buyBatchLabels, buyQuotedLabels, checkBatchOrders, openBatchRowInForm, openBatchShipping, openOrderInShippingForm,
  ordersToShip, printBatchLabels, quotedLabelProblem, quoteOrderLabels, toggleAllBatchRows, toggleBatchRow,
} from './batch-shipping.js';
export {
  calculateZonosDutiesHandler, checkLiveShippingReadinessHandler, closeLiveReadinessChecklist,
  closePurchasedLabelPanel, isInternationalShipment, loadShippoIncotermPreference, onShippoDestCountryChange,
  onShippoIncotermChange, onZonosDeclarationIdInput, openZonosPrepayAppHandler, pasteZonosDeclarationId,
  readShippoCustomsValue, renderLiveReadinessChecklist, renderShippoIncotermHint, renderZonosAccountKeyHint,
  renderZonosDutyCard, resolveShippoIncoterm, saveShippoIncotermPreference, updateShippoCustomsTotalHint,
} from './customs.js';
export {
  buyCanadaPostLabelHandler, closeCanadaPostLabelModal, copyCanadaPostPin, downloadCanadaPostLabelModal,
  openCanadaPostPurchasedLabel, printCanadaPostLabelModal, reprintArchivedCanadaPostLabel,
  retryFetchCanadaPostLabelArtifact, showArchivedCanadaPostLabels, showCanadaPostLabelModal,
  transmitCanadaPostManifestHandler, voidCanadaPostLabelAction,
} from './canadapost-labels.js';
export {
  buildShippingChargePrediction, calculateShippoRates, isCanadaPostRate, moneyAmount, renderCarrierTiles,
  renderShippingChargePrediction, roundShippingCharge, setCarrierTilePrice,
} from './shippo-rates.js';
export {
  buildShippoCustomsDeclaration, buyShippoLabel, checkPendingShippoPurchase, collectShippoMessages,
  findOrderAcrossBooks, renderShippoDiagnostics, shippoCustomsNetWeight,
} from './shippo-labels.js';
export { labelRefundControlHtml, markLabelRefundArrived, requestLabelRefund } from './label-refunds.js';
export { checkCanadaPostAccountAndPinHandler, verifyShippedTrackingPinsHandler } from './tracking-check.js';
export { calculateCanadaPostRatesHandler, renderCanadaPostRatesCard } from './canadapost-rates.js';
export {
  buyChitChatsLabelHandler, calculateChitChatsRatesHandler, checkChitChatsPurchaseHandler,
  importChitChatsShippingHandler, recoverChitChatsRecords,
} from './chitchats.js';
export {
  applySmartShippingRates, bookShippingRates, getFallbackRates, getMean, getPercentile, getShipRecoMode,
  getShipRecoPercentile, getShipWeightOverride, getSmartShippingRecommendations, onShipInsightsToggle,
  onShipRecoCustomWeightChange, onShipRecoModeChange, onShipRecoPercentileChange, onShipRecoWeightSelectChange,
  setShipRecoPercentile, updateManualShippingRates, updateShippingSimulation,
} from './shipping-prices.js';
export {
  autoMatchPostageReceipts, dismissPostageExpense, linkPostageExpense, onPostageRecipientInput, postageNameMatches,
  promptLedgerTracking, renderPostageMatchWorklist, savePostageLink, savePostageTracking, scanAllPostageReceipts,
  scanPostageReceipt, unlinkedPostageExpenses,
} from './postage-match.js';
export {
  applyLedgerAddressCorrections, batchVerifyLedgerAddresses, ledgerOrderAddress, renderLedgerVerifyCell,
  verifyLedgerOrderAddress, verifyOrderAddressRecord,
} from './shipping-ledger.js';
export {
  batchDismissShippingAnalysisOrders, changeShipAnalysisPage, clearAllShipAnalysisFilters, closeManualShippoLinkModal,
  confirmSuggestedShippoLink, dismissShippingAnalysisOrder, doManualShippoLink, downloadFilteredShippingLedgerCSV,
  editPostageCost, filterManualShippoLinkRows, getWeightInKg, getWeightInLbs, markShippingOrderLocalPickup,
  onInlinePostageChange, onInlineShippingPaidChange, onShipAnalysisBookFilterChange, onShipAnalysisSearch,
  openManualShippoLinkModal, parseCarrierInfo, renderShippingAnalysisHub, restoreShippingAnalysisOrder,
  setShipAnalysisMarginFilter, toggleAllShipAnalysisOrders, toggleShipAnalysisCarrierFilter,
  toggleShipAnalysisRegionFilter, toggleShipAnalysisWeightFilter, unlinkManualPostage, unlinkManualShippingPaid,
  unlinkShippoExpense, unmarkShippingOrderLocalPickup, updateShipAnalysisBatchActionUI,
} from './shipping-costs.js';

/**
 * The return address as last saved on the shipping form.
 *
 * Read from storage rather than the DOM because the go-live checklist can be
 * run from the Tax Centre, where the shipping form has not been populated yet —
 * and an empty input there is "this tab has not been opened", not "this
 * publisher has no address". Reporting the latter would send someone off to fix
 * an address that is already saved.
 */
function savedShippingOrigin() {
  const read = (key) => {
    try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
  };
  return {
    name: read('lm-shippo-origin-name'),
    company: read('lm-shippo-origin-company'),
    phone: read('lm-shippo-origin-phone'),
    street1: read('lm-shippo-origin-street1'),
    street2: read('lm-shippo-origin-street2'),
    city: read('lm-shippo-origin-city'),
    state: read('lm-shippo-origin-state'),
    zip: read('lm-shippo-origin-zip'),
    country: read('lm-shippo-origin-country') || 'CA'
  };
}

async function backfillShipping() {
  const log = 'log-web';
  const btn = $('backfill-shipping-btn');
  if (!hasBackend('gmail', sheetsUrl)) {
    showToast('Connect Google Sheets first to scan Gmail', 'warn');
    return;
  }
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Scanning…'; }
  addLog(log, '🔁 Re-scanning Gmail for missing shipping info…', 'ok');

  const daysBack = parseInt(storageRead('lm-scan-days') || '30');
  let parsed = null;
  try {
    if (isCloudRoute('gmail')) {
      parsed = await callCloud('gmail', 'scangmail', { daysBack });
    } else {
      const destUrl = sheetsUrl + (sheetsUrl.includes('?') ? '&' : '?') + 'action=scanGmail&daysBack=' + daysBack;
      const res = await fetch(destUrl, { method: 'GET', mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      parsed = await res.json();
    }
    if (!parsed || !parsed.ok) throw new Error(parsed?.error || 'Server returned failure');
  } catch (e) {
    addLog(log, `❌ Backfill scan failed: ${e.message}`, 'err');
    if (btn) { btn.disabled = false; btn.textContent = 'Backfill shipping info'; }
    return;
  }

  const norm = (v) => {
    const raw = String(v || '').trim();
    if (!raw) return '';
    const hit = raw.match(/#?[a-z0-9]+-[a-z0-9-]+/i);
    if (hit) {
      const upper = hit[0].toUpperCase();
      return upper.startsWith('#') ? upper : `#${upper}`;
    }
    return raw.toUpperCase();
  };

  const lookup = new Map();
  for (const o of (parsed.orders || [])) {
    const key = norm(o.orderNum);
    if (key && !lookup.has(key)) lookup.set(key, o);
  }

  const fields = ['shipName', 'shipEmail', 'shipAddr1', 'shipAddr2',
    'shipCity', 'shipProvince', 'shipPostal', 'shipCountry'];
  let updated = 0;
  let stillMissing = 0;
  const touchedBooks = new Set();

  for (const bookId of Object.keys(states)) {
    const st = states[bookId];
    if (!st || !Array.isArray(st.hist)) continue;
    for (const h of st.hist) {
      if (h.chan !== 'Website' || h.voided) continue;
      const incompleteAddress = !h.shipName || !h.shipAddr1 || !h.shipCity || !h.shipPostal;
      const incompleteFinancials = !Number(h.shippingPaid || 0) || !Number(h.totalPaid || 0);
      const incomplete = incompleteAddress || incompleteFinancials;
      if (!incomplete) continue;
      const match = lookup.get(norm(h.num));
      if (!match) { stillMissing++; continue; }
      let changed = false;
      for (const f of fields) {
        const incoming = (match[f] || (f === 'shipName' ? match.customer : '') || (f === 'shipEmail' ? match.email : '') || '').trim();
        if (incoming && !h[f]) { h[f] = incoming; changed = true; }
      }
      const financialFields = ['subtotal', 'discountCode', 'discountAmount', 'discountSource',
        'merchandisePaid', 'shippingMethod', 'shippingPaid', 'taxPaid', 'totalPaid'];
      for (const f of financialFields) {
        if (match[f] === undefined || match[f] === null) continue;
        const incoming = f === 'discountCode' || f === 'discountSource' || f === 'shippingMethod'
          ? String(match[f] || '')
          : Number(match[f]) || 0;
        if (h[f] !== incoming) { h[f] = incoming; changed = true; }
      }
      if (match.merchandisePaid !== undefined && Number(h.qty) > 0) {
        const netPrice = Math.round((Number(match.merchandisePaid) / Number(h.qty)) * 100) / 100;
        if (h.price !== netPrice) {
          // Revenue was booked at qty × the old price, so move it by the
          // difference (as Reapply does) — otherwise totals drift from history
          // and a later void would subtract an amount that was never added.
          const delta = roundCents(Number(h.qty) * (netPrice - (Number(h.price) || 0)));
          st.revenue = roundCents((Number(st.revenue) || 0) + delta);
          if (!st.chStats) st.chStats = {};
          if (!st.chStats.Website) st.chStats.Website = { txns: 0, units: 0, revenue: 0 };
          st.chStats.Website.revenue = roundCents((Number(st.chStats.Website.revenue) || 0) + delta);
          h.price = netPrice;
          changed = true;
        }
      }
      if (changed) {
        updated++;
        touchedBooks.add(bookId);
      } else {
        stillMissing++;
      }
    }
  }

  await Promise.all(Array.from(touchedBooks).map(bookId => saveState(bookId)));
  renderHist();

  if (updated > 0) {
    addLog(log, `✓ Backfilled shipping info on ${updated} order(s).`, 'ok');
    showToast(`✓ Updated ${updated} order${updated === 1 ? '' : 's'}`);
  } else {
    addLog(log, `📭 No orders updated. ${stillMissing} order(s) still missing info — Gmail email may be older than the ${daysBack}-day scan window or has no parseable address.`, 'warn');
    showToast('No orders updated', 'warn');
  }

  if (btn) { btn.disabled = false; btn.textContent = 'Backfill shipping info'; }
}

function _toggleShippingPanel() { }  // no-op, kept for safety

let _labelOrderIndex = null;

function openLabelModal(histIndex) {
  _labelOrderIndex = histIndex;
  const h = getState().hist[histIndex];
  const book = getBook();
  $('shipping-label-order-info').textContent = `${h.num} · ${book.title} × ${h.qty} · ${fmtD(h.date)}`;
  $('sl-name').value = h.shipName || '';
  $('sl-email').value = h.shipEmail || '';
  $('sl-addr1').value = h.shipAddr1 || '';
  $('sl-addr2').value = h.shipAddr2 || '';
  $('sl-city').value = h.shipCity || '';
  $('sl-province').value = h.shipProvince || '';
  $('sl-postal').value = h.shipPostal || '';
  populateCountryDatalist('sl-country-options');
  $('sl-country').value = h.shipCountry || 'Canada';
  renderLabelCountryHint();
  updateShippedStatusUI(h);
  openM('shipping-label');
}

/**
 * Warns, on the label form itself, when the typed country is not one this app
 * can place on a map.
 *
 * An unrecognized country used to be invisible: the order saved fine, no label
 * could ever be bought for it, and every report counted it as a US sale. The
 * warning is the moment the mistake is cheapest to fix — while the order is
 * open in front of whoever typed it.
 */
function renderLabelCountryHint() {
  const hint = $('sl-country-hint');
  if (!hint) return;
  const typed = $('sl-country')?.value.trim() || '';
  if (!typed || !countryIsUnrecognized(typed)) {
    hint.hidden = true;
    hint.textContent = '';
    return;
  }
  hint.hidden = false;
  hint.textContent = `“${typed}” isn’t a country we recognize — pick one from the list so this order is counted and shipped correctly.`;
}

function updateShippedStatusUI(h) {
  const status = $('sl-shipped-status');
  const toggleBtn = $('sl-toggle-shipped-btn');
  if (!status || !toggleBtn) return;
  if (h.shipped) {
    status.style.display = '';
    status.innerHTML = `✓ Shipped${h.shippedDate ? ' on ' + fmtD(h.shippedDate) : ''}`;
    toggleBtn.style.display = '';
    toggleBtn.textContent = 'Mark as not shipped';
  } else {
    status.style.display = 'none';
    toggleBtn.style.display = '';
    toggleBtn.textContent = 'Mark as shipped';
  }
}

function toggleShipped() {
  if (_labelOrderIndex == null) return;
  const h = getState().hist[_labelOrderIndex];
  setOrderShipped(activeBook, h, !h.shipped);
  updateShippedStatusUI(h);
}
function printShippingLabel() {
  const h = getState().hist[_labelOrderIndex];

  // Save address to history entry so it's remembered next time
  h.shipName = $('sl-name').value.trim();
  h.shipEmail = $('sl-email').value.trim();
  h.shipAddr1 = $('sl-addr1').value.trim();
  h.shipAddr2 = $('sl-addr2').value.trim();
  h.shipCity = $('sl-city').value.trim();
  h.shipProvince = $('sl-province').value.trim();
  h.shipPostal = $('sl-postal').value.trim();
  h.shipCountry = countryName($('sl-country').value.trim());

  const origin = savedShippingOrigin();
  const fallbackFrom = [origin.name || 'Sender', origin.street1 || '', [origin.city, origin.state, origin.zip].filter(Boolean).join(' '), origin.country || 'Canada'].filter(Boolean);
  let orientation = 'portrait';
  try { orientation = localStorage.getItem(HAND_LABEL_ORIENTATION_KEY) || 'portrait'; } catch (_) { /* private mode */ }
  const doc = buildHandLabelDocument({
    to: {
      name: h.shipName, addr1: h.shipAddr1, addr2: h.shipAddr2, city: h.shipCity,
      province: h.shipProvince, postal: h.shipPostal, country: h.shipCountry,
    },
    from: returnLines(origin, fallbackFrom),
    orderNum: h.num || '',
    orientation,
  });

  const win = window.open('', '_blank', 'width=760,height=820');
  if (!win) { showToast('Allow pop-ups for this site to print the label', 'warn'); return; }

  if (!h.shipped) {
    h.shipped = true;
    h.shippedDate = today();
  }
  saveState(activeBook);
  renderHist();

  win.document.write(doc);
  win.document.close();
  win.focus();
  closeM('shipping-label');
}

const _rateCostCache = new Map();

async function getShippoTxCost(tx, token) {
  if (tx.rate && typeof tx.rate === 'object') {
    return { amount: parseFloat(tx.rate.amount), currency: String(tx.rate.currency || 'USD').toUpperCase() };
  }
  if (tx.rate_amount != null || tx.amount != null) {
    return {
      amount: parseFloat(tx.rate_amount != null ? tx.rate_amount : tx.amount),
      currency: String(tx.rate_currency || tx.currency || 'USD').toUpperCase()
    };
  }
  if (tx.rate && typeof tx.rate === 'string') {
    if (_rateCostCache.has(tx.rate)) return _rateCostCache.get(tx.rate);
    try {
      const r = await fetch(`https://api.goshippo.com/rates/${tx.rate}`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' }
      });
      if (r.ok) {
        const rate = await r.json();
        const out = { amount: parseFloat(rate.amount), currency: String(rate.currency || 'USD').toUpperCase() };
        _rateCostCache.set(tx.rate, out);
        return out;
      }
    } catch (_) { /* fall through to NaN */ }
  }
  return { amount: NaN, currency: 'USD' };
}

/**
 * Open a Shippo label by minting a fresh signed link.
 *
 * The stored `label_url` is signed and expires a year after the label was
 * created, so a link kept in the ledger stops working on its own — silently,
 * and long before records stop being needed. The transaction id is on the
 * expense already (`ref: "shippo:<id>"`), so asking Shippo for the transaction
 * again returns a newly signed URL that works today.
 */
async function openShippoLabel(ref) {
  const txId = shippoTxIdFromRef(ref);
  if (!txId) { showToast('⚠ No Shippo reference on this expense', 'warn'); return; }

  const token = (TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) { showToast('⚠ Add your Shippo API token in Config first', 'err', 5000); return; }

  showToast('Getting a fresh link from Shippo…');
  try {
    const tx = await fetchShippoObject(token, 'transactions', txId);
    const url = tx?.label_url;
    if (!url) {
      showToast('⚠ Shippo has no label for this shipment any more', 'warn', 5000);
      return;
    }
    window.open(url, '_blank', 'noopener');
  } catch (e) {
    console.error('Could not refresh Shippo label', e);
    // describeShippoError takes (status, bodyText). Passing the Error itself as
    // the status produced "Shippo validation failed (Error: Shippo transactions
    // lookup 401: …)" — the raw throw echoed back at the publisher inside a
    // sentence about address validation. Now that the throw carries its status,
    // both arguments can be what the function actually expects.
    showToast(`⚠ Could not get the label from Shippo — ${describeShippoError(e?.status || 0, e?.message || '')}`, 'err', 6000);
  }
}

async function saveShippoLabelLocally(labelUrl, txId, meta = null) {
  if (!labelUrl || typeof saveReceiptToLocalFile !== 'function') return null;
  try {
    const r = await fetch(labelUrl);
    if (!r.ok) return null;
    const blob = await r.blob();
    const ext = (blob.type && blob.type.includes('png')) ? 'png'
      : (/\.png(\?|$)/i.test(labelUrl) ? 'png' : 'pdf');
    const file = new File([blob], `shippo-label_${txId}.${ext}`, { type: blob.type || 'application/pdf' });
    const fileMeta = meta
      ? { ...meta, vendor: meta.vendor || 'Shippo', cat: meta.cat || 'Shipping & Postage', desc: meta.desc || 'Shippo label' }
      : null;
    const localRef = await saveReceiptToLocalFile(file, 'Shippo', fileMeta, { promptOnError: false });
    if (localRef) return localRef;
    if (typeof uploadReceiptToCloud === 'function') {
      try {
        return await uploadReceiptToCloud(file, 'email-imports');
      } catch (cloudErr) {
        console.warn('Cloud fallback for Shippo label failed', cloudErr);
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Ensure a `shippo:<txId>` expense has its shipping label PDF/PNG physically
 * saved in the local receipts folder (or cloud fallback), minting a fresh
 * signed Shippo link first if the stored one expired.
 */
async function ensureShippoLabelSavedLocally(expense) {
  const txId = shippoTxIdFromRef(expense?.ref);
  if (!txId) return '';
  const files = Array.isArray(expense.receiptFiles) && expense.receiptFiles.length
    ? expense.receiptFiles.filter(r => typeof r === 'string' && r)
    : (expense.receipt ? [expense.receipt] : []);
  const support = Array.isArray(expense.supportingFiles)
    ? expense.supportingFiles.filter(r => typeof r === 'string' && r)
    : [];

  const existingLocal = support.find(r => r.startsWith('local://'))
    || files.find(r => r.startsWith('local://') && /shippo[-_]?label|shippo_[a-f0-9]{16,}/i.test(r));
  if (existingLocal) return existingLocal;

  let labelUrl = [...support, ...files].find(r => /deliver\.goshippo\.com/i.test(String(r || ''))) || '';
  if (!labelUrl || isLabelUrlExpired(labelUrl)) {
    const token = (TAX_CENTER.settings?.shippoKey || '').trim();
    if (token) {
      try {
        const tx = await fetchShippoObject(token, 'transactions', txId);
        if (tx?.label_url) labelUrl = tx.label_url;
      } catch (err) {
        console.warn('Could not refresh Shippo label URL for local save', err);
      }
    }
  }
  if (!labelUrl) return '';
  const saved = await saveShippoLabelLocally(labelUrl, txId, {
    date: expense.date || today(),
    vendor: 'Shippo',
    desc: expense.desc || 'Shippo label',
    cat: expense.cat || 'Shipping & Postage',
    amount: expense.origAmount ?? expense.amount ?? 0,
    currency: expense.origCurrency || expense.currency || 'CAD',
  });
  return saved || '';
}

async function fetchShippoTransactionsPageAPI(token, page) {
  const url = `https://api.goshippo.com/transactions/?page=${page}&results=100&expand[]=rate`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `ShippoToken ${token}`,
      'Content-Type': 'application/json'
    }
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    // Carried as a property too, so a caller can tell a refused token from an
    // outage without parsing the sentence. `status: 0` is this file's existing
    // convention for "could not reach it" — see fetchShippoInvoiceItems.
    const apiError = new Error(`Shippo API error ${resp.status}${txt ? `: ${txt.slice(0, 140)}` : ''}`);
    apiError.status = resp.status;
    throw apiError;
  }
  return resp.json();
}

/**
 * Read the invoices behind the labels — the documents that actually prove
 * payment. Beta endpoint, so this is best-effort by design: any failure returns
 * an empty index plus a reason, and the caller carries on importing labels.
 */
async function fetchShippoInvoiceItems(token) {
  const items = [];
  let page = 1;
  try {
    while (page <= 50) {
      // Documented path is /invoice-items. The app used to ask for
      // /invoices/items/, which does not exist, so every lookup came back
      // "unavailable" and Find receipt never reached Shippo's own records.
      const resp = await fetch(`https://api.goshippo.com/invoice-items?page=${page}&results=100`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
      });
      if (!resp.ok) {
        return { index: new Map(), unavailable: describeInvoiceAvailability(resp.status), status: resp.status };
      }
      const json = await resp.json();
      const rows = Array.isArray(json?.results) ? json.results : [];
      rows.forEach(r => { const it = parseInvoiceItem(r); if (it) items.push(it); });
      if (!json?.next || !rows.length) break;
      page++;
    }
  } catch (e) {
    console.warn('Shippo invoice items unavailable', e);
    return { index: new Map(), unavailable: describeInvoiceAvailability(0), status: 0 };
  }
  return { index: invoiceIndexByTransaction(items), unavailable: '', status: 200, count: items.length };
}

/** Every "Your Shippo Invoice Receipt" email from the last ~13 months, parsed. */
async function fetchShippoReceiptEmails() {
  const found = await gmailJson('listReceiptEmails', `limit=100&q=${encodeURIComponent(`${SHIPPO_RECEIPT_EMAIL_QUERY} newer_than:400d`)}`);
  const ids = (found.emails || []).map(e => e?.id).filter(Boolean);
  const receipts = [];
  // The batch reader takes twelve messages per call.
  for (let i = 0; i < ids.length; i += 12) {
    const batch = await gmailJson('getEmailContents', `ids=${encodeURIComponent(ids.slice(i, i + 12).join(','))}`);
    (batch.emails || []).forEach(email => {
      const r = email && parseShippoReceiptEmail({ id: email.id, body: email.body || '', date: email.date || '' });
      if (r) receipts.push(r);
    });
  }
  return receipts;
}

/**
 * When each unreceipted label was bought, read back from Shippo.
 *
 * Emailed receipts are matched to labels by purchase time, and expenses
 * imported before that time was kept only have a day. Returns how many
 * expenses gained a time, so the caller knows there is something to save.
 */
async function backfillLabelPurchaseTimes(token, expenses) {
  const missing = (expenses || []).filter(e => shippoTxIdFromRef(e?.ref) && !e.invoiceId && !e.labelCreatedAt);
  let filled = 0;
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(missing.slice(i, i + 5).map(async e => {
      try {
        const tx = await fetchShippoObject(token, 'transactions', shippoTxIdFromRef(e.ref));
        if (tx?.object_created) { e.labelCreatedAt = tx.object_created; filled++; }
      } catch (err) {
        console.warn('Could not read when a Shippo label was bought', err);
      }
    }));
  }
  return filled;
}

/**
 * "Find the real receipts" for postage: attach each label's Shippo invoice as
 * the receipt of record, keeping the label behind it. Asks Shippo's invoice
 * records first, then Shippo's receipt emails. Runs from the Receipts card's
 * "Shipping label only" notice and from a single row's "Find receipt" link,
 * which carries that row's ref so the answer can be about that row.
 */
async function findShippoReceipts(btn) {
  const token = (TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) { showToast('Connect Shippo in Settings first, then try again.', 'warn'); return; }
  if (!navigator.onLine) { showToast('You’re offline — connect to the internet to fetch Shippo receipts.', 'warn'); return; }
  // The row link is an <a>, which `disabled` doesn't stop, so guard a second click here.
  if (btn?.dataset?.busy) return;
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.dataset.busy = '1'; btn.textContent = 'Looking up Shippo receipts…'; }
  const expenses = TAX_CENTER.businessExpenses || [];
  const rowRef = btn?.dataset?.ref || '';
  let found = null;
  const row = rowRef ? expenses.find(e => e?.ref === rowRef) : null;
  try {
    const items = await fetchShippoInvoiceItems(token);
    const unavailable = items.unavailable;
    const { changed, noInvoice } = attachInvoiceReceipts(expenses, items.index);
    let timesFilled = 0;
    // Shippo emails a receipt for every payment, so when its invoice list can't
    // be read (or hasn't caught up), the emails fill the gap.
    if ((unavailable || noInvoice) && sheetsUrl) {
      if (btn) btn.textContent = 'Checking your email for Shippo receipts…';
      try {
        timesFilled = await backfillLabelPurchaseTimes(token, expenses);
        const fromEmail = attachEmailReceipts(expenses, await fetchShippoReceiptEmails());
        changed.push(...fromEmail.changed);
      } catch (e) {
        console.warn('Shippo receipt emails unavailable', e);
      }
    }
    if (changed.length || timesFilled) {
      await saveTaxCenter({ rethrow: true });
      renderTaxCenter();
    }
    found = { attached: changed.length, waiting: noInvoice, problem: unavailable && !changed.length && !sheetsUrl ? unavailable : '' };
    if (row && changed.includes(row)) {
      showToast(changed.length === 1
        ? '✓ Found the Shippo receipt for this label and attached it.'
        : `✓ Found the Shippo receipt for this label, and ${changed.length - 1} other${changed.length === 2 ? '' : 's'}.`);
    } else if (row && !unavailable) {
      showToast(sheetsUrl
        ? 'Couldn’t find Shippo’s receipt for this label yet. Shippo emails one when it charges you — try again once it’s in your inbox.'
        : 'Shippo hasn’t listed a receipt for this label yet. Connect your Google Sheet in Settings so the app can also read the receipt Shippo emails you.', 'warn', 7000);
    } else if (changed.length) {
      showToast(`✓ Attached the Shippo receipt to ${changed.length} postage expense${changed.length === 1 ? '' : 's'}.`);
    } else if (unavailable) {
      showToast(sheetsUrl
        ? 'No matching Shippo receipt emails were found in your Gmail yet. Shippo emails one after each payment — try again once it arrives.'
        : `${unavailable} Connect your Google Sheet in Settings and the app can read Shippo's receipt emails instead.`, 'warn');
    } else {
      showToast(noInvoice
        ? `Shippo hasn’t issued a receipt yet for ${noInvoice} label${noInvoice === 1 ? '' : 's'} — try again once Shippo has charged you for ${noInvoice === 1 ? 'it' : 'them'}.`
        : 'Every postage expense already has its Shippo receipt.');
    }
  } catch (e) {
    console.warn('Finding Shippo receipts failed', e);
    showToast('Couldn’t save the Shippo receipts — nothing was changed. Try again.', 'error');
  } finally {
    // The re-render may already have replaced the link; restoring a detached one is harmless.
    if (btn) { btn.disabled = false; delete btn.dataset.busy; btn.textContent = label; }
  }
  return found;
}

/**
 * Refunds, so a refunded label stops being counted as postage.
 *
 * Nothing read these before, which meant a label refunded after import stayed
 * in the ledger at full price indefinitely.
 */
async function fetchShippoRefunds(token) {
  const refunds = [];
  let page = 1;
  try {
    while (page <= 50) {
      const resp = await fetch(`https://api.goshippo.com/refunds/?page=${page}&results=100`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
      });
      if (!resp.ok) return { refunds: [], unavailable: `Refunds could not be read (${resp.status}).` };
      const json = await resp.json();
      const rows = Array.isArray(json?.results) ? json.results : [];
      rows.forEach(r => { const rf = parseRefund(r); if (rf && isSettledRefund(rf)) refunds.push(rf); });
      if (!json?.next || !rows.length) break;
      page++;
    }
  } catch (e) {
    console.warn('Shippo refunds unavailable', e);
    return { refunds: [], unavailable: 'Refunds could not be read just now.' };
  }
  return { refunds, unavailable: '' };
}

async function fetchShippoObject(token, resource, id) {
  if (!id) return {};
  const resp = await fetch(`https://api.goshippo.com/${resource}/${encodeURIComponent(id)}`, {
    headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const lookupError = new Error(`Shippo ${resource} lookup ${resp.status}${text ? `: ${text.slice(0, 140)}` : ''}`);
    lookupError.status = resp.status;
    throw lookupError;
  }
  return resp.json();
}

async function fetchShippoContext(token, tx) {
  let shipment = tx.shipment && typeof tx.shipment === 'object' ? tx.shipment : {};
  const shipmentId = typeof tx.shipment === 'string' ? tx.shipment : shipment.object_id;
  if (shipmentId && !shipment.address_to) {
    shipment = await fetchShippoObject(token, 'shipments', shipmentId);
  }

  // Shippo sometimes returns address_to as a string ID
  if (typeof shipment.address_to === 'string') {
    try {
      shipment.address_to = await fetchShippoObject(token, 'addresses', shipment.address_to);
    } catch (e) {
      console.warn('Failed to fetch shipment.address_to', e);
    }
  }

  let shippoOrder = tx.order && typeof tx.order === 'object' ? tx.order : {};
  const orderId = typeof tx.order === 'string' ? tx.order : (shippoOrder.object_id || shipment.order);
  if (orderId && !shippoOrder.order_number) {
    shippoOrder = await fetchShippoObject(token, 'orders', orderId);
  }

  // Shippo sometimes returns to_address as a string ID
  if (typeof shippoOrder.to_address === 'string') {
    try {
      shippoOrder.to_address = await fetchShippoObject(token, 'addresses', shippoOrder.to_address);
    } catch (e) {
      console.warn('Failed to fetch shippoOrder.to_address', e);
    }
  }

  return { shipment, shippoOrder };
}

function openPostageAmountEditor(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item =>
    String(item.ref) === String(ref) && needsAmountAttention(item));
  if (!expense) {
    renderShippingReconciliationWorklist();
    showToast('This label no longer needs an amount.', 'ok');
    return;
  }
  window.openEditExpense('businessExpense', '', expense.id);
  const amount = $('edit-exp-amount');
  if (amount) {
    amount.value = '';
    amount.focus();
  }
}

function knownImportedPostageRefs() {
  return new Set([
    ...(TAX_CENTER.businessExpenses || []).map(expense => cpText(expense?.ref)),
    ...(TAX_CENTER.discardedPostageRefs || []),
  ].filter(Boolean));
}

/**
 * Remove second copies of a label (same tracking number, filed again from an
 * email or receipt) and fold their order link and receipt into the row that
 * stays. Returns how many were removed. The removed refs are remembered so a
 * later sweep doesn't file them again.
 */
function dropDuplicatePostage() {
  const list = TAX_CENTER.businessExpenses || [];
  const pairs = duplicatePostageRows(list);
  if (!pairs.length) return 0;
  const dropped = new Set();
  pairs.forEach(({ keep, drop }) => {
    absorbDuplicatePostage(keep, drop);
    dropped.add(drop);
  });
  TAX_CENTER.businessExpenses = list.filter(expense => !dropped.has(expense));
  // What was removed, so it can be checked later (Tax Centre has no undo for it).
  const at = new Date().toISOString();
  TAX_CENTER.removedDuplicatePostage = [
    ...pairs.map(({ keep, drop }) => ({
      id: `dup-${cpText(drop.ref) || drop.id}-${at}`,
      ref: cpText(drop.ref), desc: cpText(drop.desc), amount: Number(drop.amount) || 0, currency: cpText(drop.currency) || 'CAD',
      date: cpText(drop.date), keptRef: cpText(keep.ref), removedAt: at,
    })),
    ...(TAX_CENTER.removedDuplicatePostage || []),
  ].slice(0, 100);
  const total = pairs.reduce((sum, { drop }) => sum + (Number(drop.baseAmount ?? drop.amount) || 0), 0);
  pushAppAlert({
    id: 'postage-duplicates-removed',
    icon: '📮',
    title: `${pairs.length} shipping cost${pairs.length === 1 ? ' was' : 's were'} counted twice`,
    detail: `The same label had been filed twice (from an email, or by two devices at once). The extra cost${pairs.length === 1 ? '' : 's'} (${total.toFixed(2)} CAD in all) ${pairs.length === 1 ? 'was' : 'were'} removed; the Shippo or Canada Post record stays, with its order link and receipt.`,
  });
  TAX_CENTER.discardedPostageRefs = [...new Set([
    ...(TAX_CENTER.discardedPostageRefs || []),
    ...[...dropped].map(expense => cpText(expense.ref)).filter(Boolean),
  ])];
  return dropped.size;
}

async function discardImportedPostageExpense(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item =>
    String(item.ref) === String(ref) && needsAmountAttention(item));
  if (!expense) {
    renderShippingReconciliationWorklist();
    showToast('This label is no longer waiting for review.', 'warn');
    return;
  }
  const accepted = await confirmDialog(
    `Discard "${expense.desc || 'shipping label'}"?\n\nThis removes its expense from Shipping & Postage and prevents this label from being imported again. Tracking already saved on an order will remain.`,
    { title: 'Discard imported label', okLabel: 'Discard label', danger: true },
  );
  if (!accepted) return;

  const priorExpenses = TAX_CENTER.businessExpenses;
  const priorDiscarded = TAX_CENTER.discardedPostageRefs;
  TAX_CENTER.businessExpenses = priorExpenses.filter(item => item !== expense);
  TAX_CENTER.discardedPostageRefs = [...new Set([...(priorDiscarded || []), String(expense.ref)])];
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    TAX_CENTER.businessExpenses = priorExpenses;
    TAX_CENTER.discardedPostageRefs = priorDiscarded;
    console.error('Imported postage discard failed', error);
    showToast('Could not discard that label. Please try again.', 'err');
    return;
  }
  dismissAppAlert(`postage-sweep-${expense.postageSource === 'email' ? 'your-email' : 'canada-post'}`);
  renderTaxCenter();
  renderShippingAnalysisHub();
  renderPostageMatchWorklist();
  showToast('Imported label discarded and removed from Shipping & Postage', 'ok');
}

async function clearShippingReconciliationList() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!expenses.length) {
    showToast('The reconciliation list is already clear', 'warn');
    return;
  }
  const accepted = await confirmDialog(
    `Dismiss ${expenses.length} unmatched Shippo postage item${expenses.length === 1 ? '' : 's'} from this list?\n\n` +
    'The expenses will stay in your Shipping & Postage ledger.',
    { title: 'Clear shipping reconciliation list', okLabel: 'Clear list' },
  );
  if (!accepted) return;
  const priorStatuses = expenses.map(expense => ({ expense, hadStatus: Object.prototype.hasOwnProperty.call(expense, 'shippingMatchStatus'), status: expense.shippingMatchStatus }));
  expenses.forEach(expense => { expense.shippingMatchStatus = 'dismissed'; });
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    priorStatuses.forEach(({ expense, hadStatus, status }) => {
      if (hadStatus) expense.shippingMatchStatus = status;
      else delete expense.shippingMatchStatus;
    });
    console.error('Shipping reconciliation clear failed', error);
    showToast('Could not clear the reconciliation list. Please try again.', 'err');
    return;
  }
  renderShippingReconciliationWorklist();
  showToast(`Cleared ${expenses.length} reconciliation item${expenses.length === 1 ? '' : 's'}`);
}

// ── RECOVERING A MISSING WEBSITE ORDER ──────────────────────────────────
//
// The reconciliation worklist can only offer orders the app already knows
// about. When the Gmail scan missed the confirmation email, there is nothing to
// offer and the postage is stuck: the customer exists on the label and nowhere
// else. These three functions turn the label back into the order — prefilled
// from the recipient Shippo already gave us, written to the ledger through the
// same path a scanned order takes, and linked to its postage on the way out.

// The worklist row that opened the intake form, so the save can find its way
// back to the expense without threading the ref through the DOM.
let _recoverOrderRef = '';

/**
 * Every order number the app already holds, across all books and both the
 * applied ledger and the not-yet-applied Gmail queue. Re-using one of these
 * would double-count a sale, so the recovery form refuses it. Built here from
 * state this module already reads rather than crossing back into main.js for
 * one more name.
 */
function ledgerOrderNumbers() {
  const nums = new Set();
  Object.values(states).forEach(state => (state?.hist || []).forEach(entry => {
    if (entry?.num) nums.add(String(entry.num));
  }));
  (orders || []).forEach(order => { if (order?.orderNum) nums.add(String(order.orderNum)); });
  return Array.from(nums);
}

function findShippoExpense(ref) {
  return (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
}

function openRecoverWebsiteOrder(ref) {
  const expense = findShippoExpense(ref);
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  if (!BOOK_LIST.length) { showToast('Add a book to your catalogue first', 'warn'); return; }
  _recoverOrderRef = String(ref);

  const prefill = recoveredOrderPrefill(expense);
  const bookId = BOOKS[activeBook] ? activeBook : (BOOK_LIST[0]?.id || '');
  const bookOptions = BOOK_LIST.map(b =>
    `<option value="${escapeHtml(b.id)}"${b.id === bookId ? ' selected' : ''}>${escapeHtml(b.title)}</option>`
  ).join('');
  const bookSelect = $('rwo-book');
  if (bookSelect) bookSelect.innerHTML = bookOptions;

  const set = (id, value) => { const el = $(id); if (el) el.value = value ?? ''; };
  set('rwo-num', prefill.orderNumber);
  set('rwo-date', prefill.date || today());
  set('rwo-customer', prefill.customer);
  set('rwo-email', prefill.email);
  set('rwo-addr1', prefill.addr1);
  set('rwo-addr2', prefill.addr2);
  set('rwo-city', prefill.city);
  set('rwo-province', prefill.province);
  set('rwo-postal', prefill.postal);
  set('rwo-country', prefill.country);
  set('rwo-qty', 1);
  set('rwo-shipping-paid', '0.00');
  onRecoverWebsiteOrderBookChange();

  const summary = $('rwo-postage-summary');
  if (summary) {
    const tracking = expense.trackingUrl ? ' · tracking saved' : '';
    summary.textContent = `${fmt(expense.amount || 0, expense.currency || 'CAD')} postage paid ${fmtD(expense.date) || 'on an unknown date'}${tracking}. Saving links it to this order.`;
  }
  openM('recover-website-order');
}

// The price field follows whichever book is selected, so the publisher is
// correcting a real list price rather than typing one from memory.
function onRecoverWebsiteOrderBookChange() {
  const bookId = $('rwo-book')?.value || '';
  const book = BOOKS[bookId];
  const priceEl = $('rwo-price');
  const symEl = $('rwo-price-sym');
  if (book && priceEl) priceEl.value = Number(book.listPrice || 0).toFixed(2);
  if (book && symEl) symEl.textContent = getBookCurrencyCode(book);
  const stockEl = $('rwo-stock-hint');
  if (stockEl) {
    const stock = Number(getState(bookId)?.stock ?? 0);
    const qty = Math.max(1, parseInt($('rwo-qty')?.value || '1', 10) || 1);
    stockEl.textContent = book
      ? `${book.title} stock ${stock} → ${Math.max(0, stock - qty)} after saving`
      : '';
  }
}

const commitRecovered = (form) => commitRecoveredWebsiteOrder(form.bookId, form, ({ stockAfter }) => buildRecoveredOrderEntry(form, { stockAfter }));
/** Write down a website order the app never saw, and tie its postage to it. False when only the link did not save. */
async function recordRecoveredOrder(expense, form) {
  const entry = commitRecovered(form);
  let linked = true;
  try {
    await persistManualShippingLink(expense, entry.num, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed after recovery', error);
    linked = false;
  }
  renderShippingReconciliationWorklist();
  renderOrders();
  renderHist();
  renderTaxCenter();
  return linked;
}
const recoveredOrderProblem = (form) => validateRecoveredOrder(form, { takenOrderNumbers: ledgerOrderNumbers() })[0]?.message || '';

async function saveRecoverWebsiteOrder() {
  const expense = findShippoExpense(_recoverOrderRef);
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  const overlay = $('m-recover-website-order');
  clearFieldErrors(overlay || document);

  const form = {
    orderNumber: ($('rwo-num')?.value || '').trim(),
    bookId: $('rwo-book')?.value || '',
    date: ($('rwo-date')?.value || '').trim(),
    qty: parseInt($('rwo-qty')?.value || '1', 10),
    price: parseFloat($('rwo-price')?.value || '0'),
    shippingPaid: parseFloat($('rwo-shipping-paid')?.value || '0'),
    customer: ($('rwo-customer')?.value || '').trim(),
    email: ($('rwo-email')?.value || '').trim(),
    addr1: ($('rwo-addr1')?.value || '').trim(),
    addr2: ($('rwo-addr2')?.value || '').trim(),
    city: ($('rwo-city')?.value || '').trim(),
    province: ($('rwo-province')?.value || '').trim(),
    postal: ($('rwo-postal')?.value || '').trim(),
    country: ($('rwo-country')?.value || '').trim(),
    phone: '',
  };

  const errors = validateRecoveredOrder(form, { takenOrderNumbers: ledgerOrderNumbers() });
  if (errors.length) {
    const fieldIds = {
      orderNumber: 'rwo-num', bookId: 'rwo-book', qty: 'rwo-qty', price: 'rwo-price',
      shippingPaid: 'rwo-shipping-paid', date: 'rwo-date', customer: 'rwo-customer',
    };
    errors.forEach(error => fieldError(fieldIds[error.field] || 'rwo-num', error.message));
    showToast(errors[0].message, 'warn');
    return;
  }

  const btn = $('rwo-save-btn');
  if (btn) btn.disabled = true;
  let entry;
  try {
    entry = commitRecovered(form);
  } catch (error) {
    console.error('Recovered order save failed', error);
    if (btn) btn.disabled = false;
    showToast('Could not save that order. Please try again.', 'err');
    return;
  }

  // The order exists now, so the postage has something to point at. A failure
  // here leaves the order in the ledger and the label in the worklist — the
  // publisher can retry the link, and nothing is double-counted.
  try {
    await persistManualShippingLink(expense, entry.num, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed after recovery', error);
    if (btn) btn.disabled = false;
    closeM('recover-website-order');
    renderShippingReconciliationWorklist();
    renderOrders();
    renderHist();
    showToast(`${entry.num} was added, but linking the postage failed. Try Link postage again.`, 'warn');
    return;
  }

  if (btn) btn.disabled = false;
  closeM('recover-website-order');
  _recoverOrderRef = '';
  renderShippingReconciliationWorklist();
  renderOrders();
  renderHist();
  renderTaxCenter();
  showToast(`✓ ${entry.num} added and postage linked`);
}

/**
 * Link any stranded postage to an order that has just been added to the ledger.
 *
 * When a website order was missing, its paid label sat in the reconciliation
 * worklist as "unmatched" — there was literally nothing to match it to. The
 * moment the order exists, that label usually has an unambiguous home: the
 * order number is in the label's own metadata, or the recipient and date line
 * up. Rather than making the publisher go back to the worklist and re-link by
 * hand, this runs the same matcher the import uses, restricted to the one new
 * order, and links whatever it is confident about.
 *
 * Only exact metadata matches and single-candidate recipient matches are taken.
 * An ambiguous label is left in the worklist for a human, because attaching the
 * wrong postage to an order quietly misstates that sale's margin.
 *
 * Returns the number of labels linked. Never throws: this is a convenience on
 * top of a save that has already succeeded, and a failure here must not read as
 * the order failing to save.
 */
async function autoLinkPostageForOrder(order) {
  if (!order || !order.num) return 0;
  const candidates = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!candidates.length) return 0;

  let linked = 0;
  for (const expense of candidates) {
    const verdict = reconcileShippingExpense({
      sourceOrderNumber: expense.sourceOrderNumber || expense.shippingOrderNumber,
      sourceOrderMethod: expense.sourceOrderMethod,
      recipientEmail: expense.recipientEmail,
      recipientName: expense.recipientName,
      recipientPostal: expense.recipientPostal,
      date: expense.date,
    }, [order]);
    const match = verdict.shippingOrderNumber || verdict.shippingSuggestedOrderNumber;
    if (!match) continue;
    try {
      await persistManualShippingLink(expense, match, () => saveTaxCenter({ rethrow: true }));
      linked++;
    } catch (error) {
      console.warn('Could not auto-link postage to ' + order.num, error);
    }
  }
  if (linked) renderShippingReconciliationWorklist();
  return linked;
}

async function linkShippingExpense(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  const domId = String(expense.ref).replace(/[^A-Za-z0-9_-]/g, '-');
  await linkPostageToOrder(ref, $(domId)?.value);
}

/**
 * Link one label's postage to an order. Shared by the Tax Centre worklist
 * (which reads the order from its dropdown) and the review inbox (which reads
 * it from its own), so the two can never link differently.
 */
async function linkPostageToOrder(ref, orderNumber) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense) { showToast('Shipping expense was not found', 'err'); return false; }
  const number = normalizeShippingOrderNumber(orderNumber);
  if (!number) { showToast('Choose an order before linking postage', 'warn'); return false; }
  try {
    await persistManualShippingLink(expense, number, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed', error);
    renderShippingReconciliationWorklist();
    showToast('Could not save the shipping link. Please try again.', 'err');
    return false;
  }
  renderShippingReconciliationWorklist();
  renderOrders();
  renderHist();
  renderTaxCenter();
  showToast(`Postage linked to ${number}`);
  return true;
}

/**
 * Stop asking about one label's order without touching its cost.
 *
 * For a label that was never for a website order — a hand sale, a personal
 * parcel. The expense stays in Shipping & Postage exactly as it was; only the
 * "needs an order" flag is set aside, the same mark the worklist's Clear list
 * button puts on many at once.
 */
async function setAsideLabelFromReview(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense || !isUnresolvedShippoPostage(expense)) return false;
  const hadStatus = Object.prototype.hasOwnProperty.call(expense, 'shippingMatchStatus');
  const prior = expense.shippingMatchStatus;
  expense.shippingMatchStatus = 'dismissed';
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    if (hadStatus) expense.shippingMatchStatus = prior;
    else delete expense.shippingMatchStatus;
    console.error('Setting a label aside failed', error);
    showToast('Could not save that. Please try again.', 'err');
    return false;
  }
  renderShippingReconciliationWorklist();
  renderTaxCenter();
  showToast('Done. The cost stays in your books; it just stops asking for an order.', 'ok');
  return true;
}

async function processShippoTxToExpense(tx, token, txId, ref, importedCount, context, knownOrders, invoiceIndex = null) {
  const { amount, currency } = await getShippoTxCost(tx, token);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const dateRaw = tx.object_created || tx.object_updated || '';
  const date = localDay(dateRaw) || today();

  let fxRate = currency === 'CAD' ? 1 : 0;
  if (currency !== 'CAD') {
    try { const historical = await fetchHistoricalRate(currency, 'CAD', date); fxRate = historical?.rate || 0; } catch (_) { /* continue */ }
    if (!fxRate) {
      try { const live = await fetchLiveRate(currency, 'CAD'); fxRate = live?.rate || 0; } catch (_) { /* continue */ }
    }
    if (!fxRate) fxRate = _fxRateCache[`${currency}_CAD`] || 0;
  }
  const fxMissing = !fxRate;

  const labelUrl = tx.label_url || '';
  const localReceipt = labelUrl
    ? await saveShippoLabelLocally(labelUrl, txId, {
      date,
      vendor: 'Shippo',
      desc: `Shippo label${tx.tracking_number ? ` #${tx.tracking_number}` : ''}`,
      cat: 'Shipping & Postage',
      amount,
      currency,
    })
    : null;
  const label = localReceipt || labelUrl;

  // The label is supporting evidence, not the receipt of record. The invoice is
  // what proves the money left the account, so when we know which invoice
  // billed this label, that reference goes first and the label follows.
  const invoiceItem = invoiceIndex ? invoiceIndex.get(txId) : null;
  const invoiceUrl = shippoInvoicePageUrl(invoiceItem?.invoiceId);

  const expense = {
    id: Date.now() + importedCount + 1,
    desc: `Shippo shipping label${tx.tracking_number ? ` #${tx.tracking_number}` : ''}`,
    cat: 'Shipping & Postage',
    currency,
    amount,
    origCurrency: currency,
    origAmount: amount,
    fxRate: fxMissing ? null : fxRate,
    baseAmount: fxMissing ? null : roundCents(amount * fxRate),
    fxMissing,
    date,
    ref,
    receipt: invoiceUrl || label,
    ...(invoiceUrl ? { receiptFiles: label ? [invoiceUrl, label] : [invoiceUrl] } : {}),
    // Kept separate so the ledger can show what each document actually is.
    supportingFiles: label ? [label] : [],
    ...(localReceipt && isOurCloudReceipt(localReceipt) ? { receiptCloudAt: new Date().toISOString() } : {}),
    invoiceId: invoiceItem?.invoiceId || '',
    // To the second, so the receipt Shippo emails moments later can be matched to it.
    labelCreatedAt: tx.object_created || '',
    trackingUrl: tx.tracking_url_provider || '',
    // The parcel's identity across every road postage arrives by (emails, the
    // Canada Post sweep): without it the same label was filed twice.
    trackingNumber: normalizeTrackingNumber(tx.tracking_number),
    trip: '',
  };
  return enrichShippoExpense(expense, tx, context.shipment, context.shippoOrder, knownOrders);
}

/**
 * Add a cancelling entry for every refunded label that doesn't already have one.
 *
 * Deliberately additive rather than editing or deleting the original expense:
 * the original charge did happen, and an audit trail that shows the charge and
 * the credit is the honest record. It also makes the operation idempotent —
 * re-running the import cannot double-credit, because each refund carries its
 * own reference.
 */
function applyShippoRefunds(refunds) {
  if (!Array.isArray(refunds) || !refunds.length) return 0;

  const expenses = TAX_CENTER.businessExpenses || [];
  const byRef = new Map(expenses
    .filter(e => String(e?.ref || '').startsWith('shippo:'))
    .map(e => [String(e.ref), e]));
  const alreadyCredited = new Set(expenses
    .map(e => String(e?.ref || ''))
    .filter(r => r.startsWith('shippo-refund:')));

  let added = 0;
  const touchedBooks = new Set();
  refunds.forEach((refund, i) => {
    if (alreadyCredited.has(`shippo-refund:${refund.id}`)) return;
    const original = byRef.get(`shippo:${refund.transactionId}`);
    if (!original) return; // never imported the label, so nothing to reverse
    if (refundState(original, expenses) === 'refunded') {
      original.refundRequest = { ...(original.refundRequest || {}), id: refund.id, status: 'SUCCESS' };
      return;
    }
    const entry = refundCredit(original, { refundId: refund.id, date: refund.date || original.date }, Date.now() + 500000 + i);
    if (!entry) return;
    original.refundRequest = { ...(original.refundRequest || {}), id: refund.id, status: 'SUCCESS' };
    expenses.unshift(entry);
    added++;
    const orderNum = normalizeShippingOrderNumber(original.shippingOrderNumber);
    const tracking = original.trackingNumber || '';
    if (orderNum) {
      for (const [bookId, st] of Object.entries(states)) {
        for (const h of (st?.hist || [])) {
          if (normalizeShippingOrderNumber(h?.num) === orderNum && unshipOrderForRefund(h, tracking)) {
            touchedBooks.add(bookId);
          }
        }
      }
    }
  });
  for (const bookId of touchedBooks) {
    saveState(bookId).catch(e => console.warn('Refund unship save failed', bookId, e));
  }
  return added;
}

function reconciliationBacklog() {
  return (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage).length;
}

/**
 * Link every label whose order is beyond reasonable doubt, and report how many.
 *
 * In-memory only. Both callers save immediately afterwards — the importer once
 * for everything it wrote, the worklist button once for the batch — and a link
 * that persisted itself here would turn one write into a dozen.
 *
 * Run over the whole ledger rather than one import's batch, because the guard
 * that matters (no two labels claiming one order) cannot be judged from a batch
 * alone, and because a label imported last week whose order only turned up
 * today has exactly as much claim on being linked as one bought a minute ago.
 */
function applyConfidentShippingLinks() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!expenses.length) return 0;
  const links = autoLinkConfidentShippingMatches(expenses, getShippingReconciliationOrders());
  links.forEach(({ expense, orderNumber }) => writeShippingLink(expense, orderNumber, 'recipient-auto'));
  return links.length;
}

/**
 * Link the confident matches sitting in the worklist right now.
 *
 * The list already had a clear-all, which dismisses rows rather than resolving
 * them — useful for a backlog of labels that will never have an order, useless
 * for the ordinary case where most of them plainly do. This is its counterpart:
 * one press for everything the app would have linked on its own had it been
 * watching at the time.
 */
async function linkConfidentShippingMatchesNow() {
  const linked = applyConfidentShippingLinks();
  if (!linked) {
    showToast('Nothing here is a certain enough match to link on its own', 'warn');
    return;
  }
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    console.error('Saving automatic postage links failed', error);
    showToast('Could not save those links — please try again', 'err');
    return;
  }
  renderTaxCenter();
  renderShippingAnalysisHub();
  const left = reconciliationBacklog();
  showToast(`✓ Linked ${linked} label${linked === 1 ? '' : 's'}${left ? ` — ${left} still need${left === 1 ? 's' : ''} you` : ''}`);
}

// ─── Watching for labels bought somewhere else ────────────────────────────
//
// A label bought on Shippo's website was invisible here until somebody went and
// fetched it: four clicks into the Tax Centre, then two more per label in the
// worklist, and nothing anywhere to say there was something to fetch. Postage
// that is not in the ledger is money missing from the shipping P&L, so the cost
// of not noticing is real.
//
// Same three triggers as the storefront order watch, for the same reasons, and
// the same gates on when a request would be wasted. The rules live in
// lib/carriers/shippo-watch.js; this is the timer and the card.

// ─── Canada Post: asking what was bought, rather than being told ──────────
//
// A label bought on canadapost.ca used to reach this app only by being typed
// into it — the amount, the date, the category, then a separate trip to link it
// to whoever it was posted to. But it was bought on the same business account
// whose credentials the app already holds, which means the app can simply ask.
//
// What comes back is the carrier's own record: `/details` for who it went to,
// `/receipt` for what was actually charged. Nothing is read off a photograph
// and nothing is inferred from a rate table, so this is the most trustworthy of
// the three ways postage reaches the ledger.
//
// Two things it deliberately does not do. It never guesses an amount: a
// contract shipment has no card receipt, and when the price endpoint is also
// silent the expense is filed with the figure blank and flagged rather than
// plausible and wrong. And it only ever reads — GET, no create, no void, no
// manifest transmit — because a Canada Post call that is not a read spends real
// money, and a background sweep is the last place that should be possible.
//
// It also cannot see everything. Get Shipments answers for shipments on this
// customer number, so a counter purchase paid at a till is not in it. That is
// not a gap to apologise for; it is why the email path exists beside this one.

const CP_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
// How far back a sweep reaches when there is no record of a previous one. Long
// enough to catch the week a publisher installs this, short enough that a first
// run does not walk the whole account history.
const CP_SWEEP_COLD_START_DAYS = 14;
const CP_SWEEP_LIMIT = 50;
const CP_SWEEP_LAST_KEY = 'lm-cp-sweep-last';

const cpText = (value) => String(value ?? '').trim();

let _cpSweepStarted = false;
let _cpSweeping = false;

function readCpSweepStamp() {
  try { return Number(localStorage.getItem(CP_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeCpSweepStamp(at) {
  try { localStorage.setItem(CP_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

/** `YYYYMMDD`, the only date format Get Shipments accepts. */
// Set when Big Cartel names a tracking number older than the normal look-back,
// so the next sweep reaches back far enough to find that label. Cleared after.
let _cpSweepReachBackTo = 0;
const CP_SWEEP_MAX_REACH_DAYS = 60;

function cpSweepFromDate() {
  if (_cpSweepReachBackTo) {
    const floor = Date.now() - CP_SWEEP_MAX_REACH_DAYS * 86400000;
    return new Date(Math.max(floor, _cpSweepReachBackTo - 86400000)).toISOString().slice(0, 10).replace(/-/g, '');
  }
  const last = readCpSweepStamp();
  const from = last
    // A day of overlap, because a shipment created just before the last sweep
    // can be dated to it; a duplicate is caught by tracking number anyway,
    // whereas a missed label is silent.
    ? new Date(last - 86400000)
    : new Date(Date.now() - CP_SWEEP_COLD_START_DAYS * 86400000);
  return from.toISOString().slice(0, 10).replace(/-/g, '');
}

/** One read through the Canada Post proxy. GET only — no payload, ever. */
async function cpRead(endpoint, credentials, isTest) {
  if (!endpoint) return null;
  const res = await executeCanadaPostProxy({
    targetEndpoint: endpoint,
    // No jsonPayload is what makes this a GET, in the proxy and in the backend.
    jsonPayload: '',
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
    customerNumber: credentials.customerNumber,
    isTest,
    // Both explicit. `isShipment` is otherwise inferred from the word
    // "shipments" in the path, which is in every one of these read endpoints —
    // and with it comes sandbox simulation, which could answer a read with a
    // fabricated shipment. A read must never invent its own data.
    isShipment: false,
    allowSimulation: false,
    scope: 'shipping',
  });
  const raw = res?.json || null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (_) { return null; }
  }
  return raw;
}

/** The shipment ids in a Get Shipments response, however it nests them. */
function cpShipmentIdsFrom(payload) {
  const links = payload?.shipments?.link || payload?.shipments || payload?.link || [];
  const list = Array.isArray(links) ? links : [links];
  return list.map(entry => {
    // The spec returns each shipment as a link whose href doubles as the Get
    // Shipment endpoint, so the id is read out of the path rather than expected
    // as its own field.
    const href = cpText(entry?.href);
    const fromHref = href.match(/\/shipments\/([^/?#]+)/);
    if (fromHref) return fromHref[1];
    return cpText(entry?.shipmentId || entry?.['shipment-id'] || (typeof entry === 'string' ? entry : ''));
  }).filter(Boolean);
}

/**
 * Ask Canada Post what has been bought since the last time, and file it.
 *
 * Returns a count of what landed and what still needs a figure, so the caller
 * can say so once rather than per shipment.
 */
async function sweepCanadaPostShipments({ force = false, pins = [] } = {}) {
  const settings = TAX_CENTER.settings || {};
  const credentials = resolveCanadaPostCredentials(settings);
  const isTest = !!settings.cpTestMode;
  const configured = !!(credentials.apiKey && credentials.apiSecret && credentials.customerNumber);
  const { online, visible } = browserWatchState();

  const due = force
    ? configured && online && !_cpSweeping
    : dueForCheck({
      lastCheckedAt: readCpSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        CP_SWEEP_INTERVAL_MS,
        integrationBackoffMs('canadapost', CP_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _cpSweeping,
    });
  if (!due) return null;

  _cpSweeping = true;
  try {
    const listed = await cpRead(resolveListShipmentsEndpoint({
      customerNumber: credentials.customerNumber,
      mobo: credentials.customerNumber,
      date: cpSweepFromDate(),
      limit: CP_SWEEP_LIMIT,
    }), credentials, isTest);

    const ids = cpShipmentIdsFrom(listed);
    // Tracking numbers Big Cartel knows about but the dated listing didn't
    // return: ask for each by number too. A website label that the list leaves
    // out can still be found this way, and it costs only a read.
    for (const pin of pins.slice(0, 10)) {
      const one = await cpRead(resolveListShipmentsEndpoint({
        customerNumber: credentials.customerNumber,
        mobo: credentials.customerNumber,
        trackingPin: pin,
      }), credentials, isTest).catch(() => null);
      cpShipmentIdsFrom(one).forEach(id => { if (!ids.includes(id)) ids.push(id); });
    }
    const known = knownImportedPostageRefs();
    // A label already filed under another road (a Shippo label on this account).
    const tracked = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
    const knownOrders = getShippingReconciliationOrders();

    let filed = 0;
    let blank = 0;
    const filedRefs = new Set();
    for (const shipmentId of ids) {
      const args = {
        customerNumber: credentials.customerNumber,
        mobo: credentials.customerNumber,
        shipmentId,
      };
      // Details first: it carries the tracking number the ref is keyed on, so a
      // shipment already in the ledger costs one read rather than three.
      const details = await cpRead(resolveShipmentDetailsEndpoint(args), credentials, isTest).catch(err => {
        console.warn('Canada Post shipment details read failed', shipmentId, err);
        return null;
      });
      if (!details) continue;
      let candidate = normalizeCanadaPostShipment({ shipmentId }, details, {}, {});
      if (!candidate.trackingNumber || known.has(postageCandidateRef(candidate)) || tracked.has(candidate.trackingNumber)) continue;

      const receipt = await cpRead(resolveShipmentReceiptEndpoint(args), credentials, isTest)
        .catch(() => null);
      const price = receipt?.ccReceiptDetails
        ? null
        : await cpRead(resolveShipmentPriceEndpoint(args), credentials, isTest).catch(() => null);
      candidate = mergePostageCandidates(
        candidate,
        normalizeCanadaPostShipment({ shipmentId }, details, receipt || {}, price || {}),
      );

      const ref = postageCandidateRef(candidate);
      // Read again after the network calls: the Shippo watch may have filed it meanwhile.
      if (!ref || known.has(ref) || TAX_CENTER.discardedPostageRefs?.includes(ref) || tracked.has(candidate.trackingNumber)
        || postageTrackingIndex(TAX_CENTER.businessExpenses || []).has(candidate.trackingNumber)) continue;
      known.add(ref);
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];

      // Graded as it is filed. Without this the expense arrives with no match
      // status at all, which is neither 'suggested' nor 'matched' — so the
      // auto-linker would skip it and every one of these would sit in the
      // worklist waiting for a human, which is the whole thing this is meant to
      // remove.
      const expense = buildPostageExpense(candidate);
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, knownOrders));
      TAX_CENTER.businessExpenses.unshift(expense);
      filedRefs.add(ref);
      filed++;
      if (needsAmount(candidate)) blank++;
    }

    noteIntegrationSuccess('canadapost');

    if (filed) {
      const linked = applyConfidentShippingLinks();
      // The tracking number belongs on the order too, not only on the expense.
      const stamped = writeTrackingBackToOrders(TAX_CENTER.businessExpenses || []);
      let savedOk = true;
      await saveTaxCenter().catch(e => { savedOk = false; console.warn('Canada Post sweep save failed', e); });
      if (savedOk) {
        writeCpSweepStamp(Date.now());
        _cpSweepReachBackTo = 0;
      }
      renderTaxCenter();
      renderShippingAnalysisHub();
      const needsReview = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && isUnresolvedShippoPostage(expense)).length;
      const linkedNow = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && expense.shippingMatchStatus === 'matched').length;
      showPostageSweepAlert({ filed, linked: linkedNow, blank, needsReview });
      return { filed, linked, blank, stamped };
    }
    writeCpSweepStamp(Date.now());
    _cpSweepReachBackTo = 0;
    return { filed: 0, linked: 0, blank: 0, stamped: 0 };
  } catch (error) {
    console.warn('Canada Post shipment sweep failed', error);
    noteIntegrationFailure('canadapost', error, { online, configured });
    return null;
  } finally {
    _cpSweeping = false;
  }
}

/**
 * Put the tracking number on the order the postage was linked to.
 *
 * This is the half of the job that is not bookkeeping. buyCanadaPostLabel and
 * buyShippoLabel already stamp `trackingNumber` and `shipped` onto the history
 * row when a label is bought in the app, so an order shipped that way carries
 * its own tracking. A label bought on canadapost.ca could not — the app never
 * saw it — and the publisher typed the number onto the order by hand, or more
 * often did not, and the order sat looking unshipped.
 *
 * Now that the postage is linked, the number it carries belongs on the order,
 * and the "shipped" flag with it.
 *
 * Only ever fills a blank. An order that already names a tracking number was
 * shipped by some route this does not know about, and overwriting that with a
 * later label's number would replace a true record with a plausible one.
 */
function writeTrackingBackToOrders(expenses = []) {
  let stamped = 0;
  const wanted = new Map();
  expenses.forEach(expense => {
    const orderNumber = normalizeShippingOrderNumber(expense?.shippingOrderNumber);
    const tracking = cpText(expense?.trackingNumber);
    // A test-mode label's number never scans; it must not mark an order sent.
    // A refunded (or refund-requested) label no longer ships anything: its
    // number must not put an order the refund put back on the to-ship list
    // back to "sent".
    if (orderNumber && tracking && expense.shippingMatchStatus === 'matched' && !expense.simulated
      && !expense.refundRequest && refundState(expense, expenses) === 'none') {
      wanted.set(orderNumber, { tracking, date: cpText(expense.date) });
    }
  });
  if (!wanted.size) return 0;

  Object.entries(states).forEach(([bookId, state]) => {
    if (!state || !Array.isArray(state.hist)) return;
    let touched = false;
    state.hist.forEach(entry => {
      if (!entry || entry.voided) return;
      const found = wanted.get(normalizeShippingOrderNumber(entry.num));
      if (!found || cpText(entry.trackingNumber)) return;
      entry.trackingNumber = found.tracking;
      if (!entry.shipped) {
        entry.shipped = true;
        entry.shippedDate = found.date || entry.shippedDate || today();
      }
      touched = true;
      stamped++;
    });
    if (touched) saveState(bookId);
  });

  if (stamped) renderHist();
  return stamped;
}

/**
 * Tracking numbers the owner typed into Big Cartel, put onto the matching
 * orders here.
 *
 * A label bought on canadapost.ca is found by the Canada Post sweep, but the
 * sweep could only guess its order from the name and postal code. The owner
 * types the tracking number into Big Cartel every time, so once it is on the
 * order the sweep matches the label on that number exactly, and the postage
 * cost links itself.
 *
 * Same rules as writeTrackingBackToOrders: fills a blank only, never a voided
 * row. Postage already filed but unlinked is re-checked against the new
 * numbers, and anything still not found asks Canada Post straight away.
 */
const _bcTrackingChased = new Set();
async function applyBigCartelTracking(orders = [], included = []) {
  const byOrder = bigCartelTrackingByOrder(orders, included);
  if (!byOrder.size) return { stamped: 0, linked: 0 };

  const changes = trackingToStamp(websiteLedgerRows(), byOrder, normalizeShippingOrderNumber);
  const touchedBooks = new Set();
  changes.forEach(({ bookId, entry, shipment }) => {
    entry.trackingNumber = shipment.tracking;
    // Lets Recent Activity say where the number came from.
    entry.trackingSource = 'bigcartel';
    if (shipment.trackingUrl && !entry.trackingUrl) entry.trackingUrl = shipment.trackingUrl;
    if (!entry.shipped) {
      entry.shipped = true;
      entry.shippedDate = shipmentDate(shipment) || entry.shippedDate || today();
    }
    touchedBooks.add(bookId);
  });
  touchedBooks.forEach(bookId => saveState(bookId));
  if (changes.length) renderHist();

  // Re-check postage already filed against the new numbers: a label that sat
  // in "needs review" because the name didn't match now has an exact key.
  const fresh = new Set(changes.map(c => c.shipment.tracking));
  let linked = 0;
  if (fresh.size) {
    const orders = getShippingReconciliationOrders();
    postageExpenses().forEach(expense => {
      if (!isUnresolvedShippoPostage(expense)) return;
      if (!fresh.has(normalizeTrackingNumber(expense.trackingNumber))) return;
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, orders));
    });
    linked = applyConfidentShippingLinks();
    if (linked) {
      await saveTaxCenter().catch(e => console.warn('Big Cartel tracking link save failed', e));
      renderShippingAnalysisHub();
    }
  }

  // Any number with no postage behind it yet: ask Canada Post now rather than
  // in up to half an hour, reaching back to the oldest one.
  const filedTracking = new Set(postageExpenses().map(e => normalizeTrackingNumber(e.trackingNumber)).filter(Boolean));
  // Each number is chased once per visit, so a parcel sent another way (not on
  // this Canada Post account) doesn't trigger a Canada Post check every refresh.
  const missing = changes.filter(c => !filedTracking.has(c.shipment.tracking) && !_bcTrackingChased.has(c.shipment.tracking));
  missing.forEach(c => _bcTrackingChased.add(c.shipment.tracking));
  if (missing.length) {
    const oldest = Math.min(...missing.map(c => Date.parse(c.shipment.shippedAt) || Date.now()));
    _cpSweepReachBackTo = oldest;
    const pins = missing.map(c => c.shipment.tracking);
    // Two independent places to find the cost: Canada Post's record of the
    // label, and its receipt email. Whichever answers first files it; the other
    // sees the tracking number already on the books and skips it.
    sweepCanadaPostShipments({ force: true, pins })
      .finally(() => sweepShippingEmails({ force: true, pins }))
      .catch(() => {});
  }

  if (changes.length) {
    renderCustomShippoDestPicker();
    const n = changes.length;
    const title = `${n} order${n === 1 ? '' : 's'} marked shipped from Big Cartel`;
    const detail = linked
      ? `Tracking added, and ${linked} postage cost${linked === 1 ? '' : 's'} matched to ${linked === 1 ? 'its order' : 'their orders'}.`
      : 'Tracking added. The postage cost is added once Canada Post reports the label.';
    pushAppAlert({ id: 'bigcartel-tracking', icon: '📦', title, detail });
    notifyDeviceShipping(title, detail, 'lm-bc-tracking');
  }
  return { stamped: changes.length, linked };
}

/**
 * The same news as a phone or desktop notification, for when the app is in a
 * background tab. Uses the switch that already exists for new-order
 * notifications, so there is one setting, not two. Best-effort: a browser that
 * blocks notifications changes nothing here.
 */
function notifyDeviceShipping(title, body, tag, open = { to: 'tab', tab: 'shipping' }) {
  notifyDevice({ kind: 'orders', title, body, tag, open });
}

/** The card announcing labels bought elsewhere that filed themselves. */
function showPostageSweepAlert({ filed, linked, blank, needsReview, source = 'Canada Post' }) {
  const labels = `${filed} label${filed === 1 ? '' : 's'}`;
  const parts = [];
  if (linked > 0) parts.push(`${linked} matched to ${linked === 1 ? 'its order' : 'their orders'}`);
  if (blank > 0) parts.push(`${blank} ${blank === 1 ? 'needs' : 'need'} a postage amount`);
  if (needsReview > 0) parts.push(`${needsReview} ${needsReview === 1 ? 'needs' : 'need'} an order link`);

  const detail = parts.length
    ? `Added to Shipping & Postage from ${source}; ${parts.join(', ')}. Press Review to finish them.`
    : `Found in ${source} and added to Shipping & Postage.`;
  notifyDeviceShipping(`${labels} found in ${source}`, detail, 'lm-postage-sweep',
    { to: 'labels', source: source === 'your email' ? 'email' : 'canadapost' });
  pushAppAlert({
    // Keyed per source, so a Canada Post sweep and an email sweep finding
    // labels minutes apart do not overwrite each other's news.
    id: `postage-sweep-${source.replace(/[^a-z]+/gi, '-').toLowerCase()}`,
    icon: '📮',
    title: `${labels} found in ${source}`,
    detail,
    actionLabel: (blank || needsReview) ? 'Review labels' : '',
    action: (blank || needsReview)
      ? `openShippingReconciliationFromAlert(event, '${source === 'your email' ? 'email' : 'canadapost'}')` : '',
  });
}

function startCanadaPostSweep() {
  if (_cpSweepStarted || typeof window === 'undefined') return;
  _cpSweepStarted = true;
  startWatch(() => { sweepCanadaPostShipments(); }, { intervalMs: CP_SWEEP_INTERVAL_MS });
}

// ─── The carrier email, for everything Canada Post cannot be asked about ──
//
// The sweep above covers labels on the Canada Post account. Another courier's
// website is not on it, and neither is a Canada Post purchase made outside that
// customer number. What those leave is an email.
//
// This reuses the receipt scanner's Gmail pipeline wholesale — the search, the
// batched body fetch, both already built and both already talking to an Apps
// Script endpoint that takes a client-supplied query. Nothing new crosses to
// the script, so there is no version bump and nothing to redeploy.
//
// Reading is deterministic: lib/shipping-email.js finds the tracking number and
// the labelled total with regexes, and an email it cannot crack is left for the
// scanner's AI path rather than half-read. That keeps a five-minute background
// job free of per-email AI cost, makes the same email parse the same way every
// time, and means no figure in the ledger was ever invented by a model.

const EMAIL_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const EMAIL_SWEEP_COLD_START_DAYS = 14;
const EMAIL_SWEEP_LAST_KEY = 'lm-shipping-email-sweep-last';

let _emailSweepStarted = false;
let _emailSweeping = false;

function readEmailSweepStamp() {
  try { return Number(localStorage.getItem(EMAIL_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeEmailSweepStamp(at) {
  try { localStorage.setItem(EMAIL_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

async function gmailJson(action, params) {
  if (isCloudRoute('gmail')) {
    const sp = new URLSearchParams(params || '');
    const op = String(action || '').toLowerCase();
    const payload = op === 'listreceiptemails'
      ? { q: sp.get('q') || '', limit: Number(sp.get('limit')) || 50 }
      : op === 'getemailcontents'
        ? { ids: (sp.get('ids') || '').split(',').filter(Boolean) }
        : Object.fromEntries(sp.entries());
    const data = await callCloud('gmail', op, payload);
    if (data && data.error) throw new Error(String(data.error));
    return data || {};
  }
  const url = `${sheetsUrl}${sheetsUrl.includes('?') ? '&' : '?'}action=${action}&${params}`;
  const res = await fetch(url, { method: 'GET', mode: 'cors' });
  if (!res.ok) {
    const err = new Error(`Gmail search failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  // Apps Script reports its own failures as HTTP 200 plus {error}, so a bad
  // query or a stale deployment arrives looking like a success.
  if (data && data.error) throw new Error(String(data.error));
  return data || {};
}

/**
 * Look for labels a carrier emailed about, and file the ones it can read.
 *
 * Only emails carrying a verifiable tracking number are filed, and only ones
 * not already in the ledger under that number — which is also what stops this
 * and the Canada Post sweep filing the same Canada Post label twice.
 */
async function sweepShippingEmails({ force = false, pins = [] } = {}) {
  const configured = hasBackend('gmail', sheetsUrl);
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_emailSweeping
    : dueForCheck({
      lastCheckedAt: readEmailSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        EMAIL_SWEEP_INTERVAL_MS,
        integrationBackoffMs('shipping-email', EMAIL_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _emailSweeping,
    });
  if (!due) return null;

  _emailSweeping = true;
  try {
    const last = readEmailSweepStamp();
    const since = new Date(last
      // A day of overlap: an email can arrive between a sweep starting and
      // finishing, and a duplicate is caught by tracking number anyway whereas
      // a missed label is silent.
      ? last - 86400000
      : Date.now() - EMAIL_SWEEP_COLD_START_DAYS * 86400000).toISOString().slice(0, 10);

    // With tracking numbers to chase, search for those numbers in any mail
    // from the last 60 days: the label's receipt, whoever sent it. This is a
    // targeted look, so it leaves the regular sweep's clock alone.
    const byPin = pins.length > 0;
    const query = byPin
      ? trackingEmailQuery(pins, { since: new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10) })
      : shippingEmailQuery({ since });
    const found = await gmailJson('listReceiptEmails', `limit=25&q=${encodeURIComponent(query)}`);
    const ids = (found.emails || []).map(email => cpText(email?.id)).filter(Boolean);
    if (!ids.length) {
      if (!byPin) writeEmailSweepStamp(Date.now());
      noteIntegrationSuccess('shipping-email');
      return { filed: 0, linked: 0, blank: 0, stamped: 0 };
    }

    const bodies = await gmailJson('getEmailContents', `ids=${encodeURIComponent(ids.join(','))}`);
    const known = knownImportedPostageRefs();
    // The website's Shippo labels are already in the ledger as `shippo:` rows:
    // an email about the same parcel is the same cost, not a second one.
    const tracked = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
    const knownOrders = getShippingReconciliationOrders();

    let filed = 0;
    let blank = 0;
    const filedRefs = new Set();
    (bodies.emails || []).forEach(email => {
      if (!email) return;
      const parsed = parseShippingEmail({
        subject: email.subject || '',
        body: email.body || email.plainBody || '',
        date: email.date || '',
        from: email.from || '',
      });
      // Null means no verifiable tracking number — newsletters, delivery
      // notices, the storefront's own order mail. Left alone rather than filed
      // half-read; the scanner's AI path is where a stubborn one goes.
      if (!parsed) return;

      const candidate = normalizeShippingEmail(parsed, { messageId: email.id });
      const ref = postageCandidateRef(candidate);
      if (!ref || known.has(ref) || tracked.has(candidate.trackingNumber)) return;
      known.add(ref);

      const expense = buildPostageExpense(candidate);
      expense.postageEmailFrom = cpText(email.from);
      expense.postageEmailSubject = cpText(email.subject);
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, knownOrders));
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
      TAX_CENTER.businessExpenses.unshift(expense);
      filedRefs.add(ref);
      filed++;
      if (needsAmount(candidate)) blank++;
    });

    if (!byPin) writeEmailSweepStamp(Date.now());
    noteIntegrationSuccess('shipping-email');

    if (filed) {
      const linked = applyConfidentShippingLinks();
      // The tracking number belongs on the order too, not only on the expense.
      const stamped = writeTrackingBackToOrders(TAX_CENTER.businessExpenses || []);
      await saveTaxCenter().catch(e => console.warn('Shipping email sweep save failed', e));
      renderTaxCenter();
      renderShippingAnalysisHub();
      const linkedNow = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && expense.shippingMatchStatus === 'matched').length;
      showPostageSweepAlert({
        filed, linked: linkedNow, blank,
        needsReview: TAX_CENTER.businessExpenses
          .filter(expense => filedRefs.has(expense.ref) && isUnresolvedShippoPostage(expense)).length,
        source: 'your email',
      });
      return { filed, linked, blank, stamped };
    }
    return { filed: 0, linked: 0, blank: 0, stamped: 0 };
  } catch (error) {
    console.warn('Shipping email sweep failed', error);
    noteIntegrationFailure('shipping-email', error, { online, configured });
    return null;
  } finally {
    _emailSweeping = false;
  }
}

function startShippingEmailSweep() {
  if (_emailSweepStarted || typeof window === 'undefined') return;
  _emailSweepStarted = true;
  startWatch(() => { sweepShippingEmails(); }, { intervalMs: EMAIL_SWEEP_INTERVAL_MS });
}

// ── Following parcels to the door ─────────────────────────────────────────
//
// Once a label was bought the app forgot the parcel. It could already ask
// Canada Post about a tracking number — the audit button above does exactly
// that — but only when someone pressed it. This asks on its own, a few parcels
// at a time, writes what it hears onto the order, and says something only when
// the news changes: delivered, waiting at a post office, on its way back, or
// not moving. The rules live in lib/delivery-watch.js.

const DELIVERY_WATCH_INTERVAL_MS = 60 * 60 * 1000;
const DELIVERY_WATCH_LAST_KEY = 'lm-delivery-watch-last';

let _deliveryWatchStarted = false;
let _deliveryChecking = false;

function readDeliveryWatchStamp() {
  try { return Number(localStorage.getItem(DELIVERY_WATCH_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeDeliveryWatchStamp(at) {
  try { localStorage.setItem(DELIVERY_WATCH_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

/** Every shipped ledger row, with the book it lives in so the answer can be saved back. */
function shippedLedgerRows() {
  const rows = [];
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => {
      if (entry && entry.shipped) rows.push({ bookId, entry });
    });
  });
  return rows;
}

/**
 * Shippo's carrier for a shipped order, for tracking it through Shippo: the one
 * saved when the label was bought here, or the one on the Shippo label expense
 * carrying the same tracking number (labels bought on Shippo's website).
 */
function shippoCarrierLookup() {
  const byTracking = new Map();
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const num = String(e?.trackingNumber || '').replace(/[\s-]/g, '').toUpperCase();
    if (num && e.shippoCarrier) byTracking.set(num, e.shippoCarrier);
  });
  return (entry) => entry.shippoCarrier
    || byTracking.get(String(entry.trackingNumber || entry.trackingPin || '').replace(/[\s-]/g, '').toUpperCase())
    || '';
}

/** Shippo's tracking for one parcel, read into the delivery watch's shape. */
async function fetchShippoTracking(token, carrier, trackingNumber) {
  const resp = await fetch(`https://api.goshippo.com/tracks/${encodeURIComponent(carrier)}/${encodeURIComponent(trackingNumber)}`, {
    headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(describeShippoError(resp.status, text));
  }
  return readShippoTrack(await resp.json());
}

async function followShippedParcels({ force = false } = {}) {
  if (isAuthor()) return null;
  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const canadaPostReady = !!(apiKey && apiSecret);
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  // A Shippo test key tracks nothing real, so it never follows parcels.
  const shippoReady = !!shippoKey && !isShippoTestKey(shippoKey);
  const configured = canadaPostReady || shippoReady;
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_deliveryChecking
    : dueForCheck({
      lastCheckedAt: readDeliveryWatchStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        DELIVERY_WATCH_INTERVAL_MS,
        integrationBackoffMs('canadapost-tracking', DELIVERY_WATCH_INTERVAL_MS),
      ),
      online, configured, visible, busy: _deliveryChecking,
    });
  if (!due) return null;

  _deliveryChecking = true;
  try {
    const now = Date.now();
    const todo = shipmentsToFollow(shippedLedgerRows(), {
      now,
      canadaPost: canadaPostReady,
      shippoCarrierFor: shippoReady ? shippoCarrierLookup() : null,
    });
    const isTest = !!TAX_CENTER.settings?.cpTestMode;
    const touched = new Set();
    const news = [];
    let answered = 0;
    let lastError = null;

    for (const item of todo) {
      let result = null;
      try {
        result = item.source === 'shippo'
          ? await fetchShippoTracking(shippoKey, item.carrier, item.pin)
          : await verifyCanadaPostTrackingPin({ pin: item.pin, apiKey, apiSecret, isTest });
        answered++;
      } catch (error) {
        // "No such parcel" is the tracking audit's business, not this watch's —
        // and a network failure says nothing about the parcel at all. Either
        // way the row is left exactly as it was, to be asked again later.
        lastError = error;
        continue;
      }
      const entry = item.entry;
      const reading = readDelivery(result, { now, shippedDate: entry.shippedDate || entry.date });
      entry.deliveryCheckedAt = new Date(now).toISOString();
      touched.add(item.bookId);
      if (!reading) continue;

      const previous = entry.deliveryState || '';
      entry.deliveryState = reading.state;
      entry.deliveryStatus = reading.status;
      if (reading.eventDate) entry.deliveryEventDate = reading.eventDate;
      if (reading.state === 'delivered') entry.deliveredDate = reading.deliveredDate;
      if (isDeliveryNews(previous, reading)) {
        news.push({
          state: reading.state,
          place: reading.place,
          num: entry.num || '',
          customer: entry.shipName || '',
        });
      }
    }

    // One save per book that changed, not one per parcel.
    for (const bookId of touched) saveState(bookId);
    writeDeliveryWatchStamp(Date.now());

    if (todo.length && !answered && lastError) {
      noteIntegrationFailure('canadapost-tracking', lastError, { online, configured });
    } else {
      noteIntegrationSuccess('canadapost-tracking');
    }

    if (news.length) showDeliveryAlert(news);
    return { asked: todo.length, answered, news: news.length };
  } catch (error) {
    console.warn('Delivery watch failed', error);
    noteIntegrationFailure('canadapost-tracking', error, { online, configured });
    return null;
  } finally {
    _deliveryChecking = false;
  }
}

function showDeliveryAlert(news) {
  const said = describeDeliveryNews(news);
  if (!said.count) return;
  pushAppAlert({
    id: 'delivery-watch',
    icon: said.needsYou ? '📮' : '📬',
    title: said.title,
    detail: said.detail,
    tone: said.needsYou ? SYNC_TONES.PENDING : '',
    actionLabel: said.needsYou ? 'Open Shipping' : '',
    action: said.needsYou ? 'openShippingFromDeliveryAlert(event)' : '',
  });
}

function openShippingFromDeliveryAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('delivery-watch');
  switchTab('shipping');
}

// ── After an order is recorded ────────────────────────────────────────────
//
// Two follow-ups the automatic recording made worth having: a paid order that
// has sat unsent for days, and a month where postage cost more than
// customers paid for it. Rules in lib/order-followups.js.

const UNSHIPPED_ALERT_DAY_KEY = 'lm-unshipped-alert-day';
const POSTAGE_REPORT_MONTH_KEY = 'lm-postage-report-month';
const ORDER_FOLLOWUP_INTERVAL_MS = 60 * 60 * 1000;
let _orderFollowupsStarted = false;

function websiteLedgerRows() {
  const rows = [];
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => {
      if (entry && entry.chan === 'Website') rows.push({ bookId, entry, bookTitle: BOOKS[bookId]?.title || '' });
    });
  });
  return rows;
}

function readStamp(key) {
  try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
}

function writeStamp(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* storage blocked */ }
}

/** Once a day: the paid orders still waiting to go out. */
function remindUnshippedOrders() {
  const day = today();
  if (readStamp(UNSHIPPED_ALERT_DAY_KEY) === day) return null;
  const expenses = postageExpenses();
  const rows = websiteLedgerRows();
  // An order with a label matched to it has been sent, whatever its flag says.
  const labelled = new Set(rows
    .filter(({ entry }) => linkedShippingSummary(entry, expenses, 1).linkedCount > 0)
    .map(({ entry }) => entry.num));
  const waiting = unshippedOrders(rows, { labelled });
  writeStamp(UNSHIPPED_ALERT_DAY_KEY, day);
  const said = describeUnshipped(waiting);
  if (!said.count) { dismissAppAlert('unshipped-orders'); return waiting; }
  pushAppAlert({
    id: 'unshipped-orders',
    icon: '📦',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.PENDING,
    actionLabel: 'Open Shipping',
    action: 'openShippingFromUnshippedAlert(event)',
  });
  return waiting;
}

function openShippingFromUnshippedAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('unshipped-orders');
  switchTab('shipping');
}

/** Once a month: whether last month's shipping paid for itself. */
function reportPostageLosses() {
  const month = previousMonth(today());
  if (!month || readStamp(POSTAGE_REPORT_MONTH_KEY) === month) return null;
  const expenses = postageExpenses();
  // An order for two books is two ledger rows sharing one order number. It is
  // one parcel, so it is one item: the postage is already summed per order, and
  // the customer's shipping charge is the largest on any row, never the sum.
  const orders = new Map();
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (entry.voided || entry.excludeFromShipping || String(entry.date || '').slice(0, 7) !== month) return;
    // Compared in dollars only: mixing a euro-priced book's shipping into a
    // Canadian-dollar postage total would invent a loss or hide one.
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') return;
    const key = normalizeShippingOrderNumber(entry.num) || `row:${bookId}:${orders.size}`;
    const order = orders.get(key);
    if (!order) {
      orders.set(key, { entry, shippingPaid: Number(entry.shippingPaid) || 0 });
    } else {
      order.shippingPaid = Math.max(order.shippingPaid, Number(entry.shippingPaid) || 0);
    }
  });
  const items = [];
  orders.forEach(({ entry, shippingPaid }) => {
    const summary = linkedShippingSummary({ ...entry, shippingPaid }, expenses, 1);
    if (summary.postageBase == null || summary.customerBase == null) return;
    items.push({
      date: entry.date,
      num: entry.num,
      destination: destinationLabel(entry),
      paid: summary.customerBase,
      postage: summary.postageBase,
    });
  });
  const report = postageReport(items, month);
  writeStamp(POSTAGE_REPORT_MONTH_KEY, month);
  const said = describePostageReport(report);
  if (said.count) {
    pushAppAlert({
      id: 'postage-report',
      icon: '📮',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
    });
  }
  return report;
}

// ─── Is shipping paying for itself? ────────────────────────────────────────

const POSTAGE_LOSS_SEEN_KEY = 'lm-postage-loss-seen';
const SHIP_PRICE_CHECK_MONTH_KEY = 'lm-ship-price-check-month';

/**
 * Whether a ledger row ships to Ontario. Rows store the province as
 * `shipProvince` (label modal, Big Cartel, manual orders); `shipState` is the
 * older spelling and is still honoured so neither shape lands in the wrong bucket.
 */
function isOntarioOrder(entry = {}) {
  const province = String(entry.shipProvince || entry.shipState || '').trim().toUpperCase();
  return province === 'ON' || province === 'ONTARIO';
}

/** The pricing region an order's address falls in, the same four the Shipping page recommends for. */
function pricingRegion(entry = {}) {
  const bucket = shipmentRegion(entry.shipCountry);
  if (bucket === 'CA') {
    return isOntarioOrder(entry) ? 'ON' : 'CA';
  }
  return bucket === 'US' ? 'US' : 'intl';
}

/**
 * Website orders as one row per order, in Canadian dollars, with what the
 * customer paid for shipping and what the postage cost.
 *
 * An order for two books is two ledger rows sharing one order number, and
 * the shipping charge can sit on either or both — so the charge is the
 * largest on any row, never the sum, and the quantities add up.
 */
function websiteOrdersForPricing() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isPostageExpense);
  const postageByOrder = new Map();
  expenses.forEach(e => {
    if (e.shippingMatchStatus !== 'matched') return;
    const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
    if (!num) return;
    postageByOrder.set(num, roundCents((postageByOrder.get(num) || 0) + (Number(e.baseAmount) || Number(e.amount) || 0)));
  });
  const orders = new Map();
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (entry.voided || entry.excludeFromShipping) return;
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') return;
    const num = normalizeShippingOrderNumber(entry.num);
    if (!num) return;
    const order = orders.get(num) || {
      num, date: entry.date, region: pricingRegion(entry), destination: destinationLabel(entry),
      qty: 0, paid: 0, manualPostage: 0,
    };
    order.qty += Math.max(1, Number(entry.qty) || 1);
    order.paid = Math.max(order.paid, Number(entry.shippingPaid) || 0);
    if (entry.manualPostagePaid) order.manualPostage = Math.max(order.manualPostage, Number(entry.postagePaid) || 0);
    orders.set(num, order);
  });
  return [...orders.values()].map(o => ({
    ...o,
    postage: postageByOrder.has(o.num) ? postageByOrder.get(o.num) : (o.manualPostage || 0),
  }));
}

/** What the customer paid for shipping on the order the Shipping form is filled in for, if known. */
function selectedOrderShippingPaid() {
  const num = normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber);
  if (!num) return 0;
  let paid = 0;
  let foreign = false;
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (normalizeShippingOrderNumber(entry.num) !== num) return;
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') foreign = true;
    paid = Math.max(paid, Number(entry.shippingPaid) || 0);
  });
  return foreign ? 0 : paid;
}

/** The small tag beside one rate, saying whether the customer's shipping charge covers it. */
function rateCoverageTagHtml(price, paid, currency = 'CAD') {
  if (String(currency || 'CAD').toUpperCase() !== 'CAD') return '';
  const verdict = rateAgainstPaid(price, paid);
  if (!verdict) return '';
  return `<span class="pill ${verdict.losing ? 'red' : 'green'} sm rate-coverage-tag">${verdict.losing ? '▲ ' : '✓ '}${escapeHtml(verdict.text)}</span>`;
}

/** The line above a list of rates, or nothing when there is no order to compare with. */
function rateCoverageNoteHtml(prices, paid) {
  const text = describeRatesAgainstPaid(prices, paid);
  return text ? `<div class="rate-coverage-note" role="note">${escapeHtml(text)}</div>` : '';
}

/**
 * Orders whose postage has come in over what the customer paid, said once
 * each. `justBought` covers a label bought in the app a moment ago, which may
 * not be linked to its order yet: `{ num, postage }`.
 */
function checkNewPostageLosses({ justBought = null } = {}) {
  if (isAuthor()) return null;
  let orders = websiteOrdersForPricing();
  if (justBought && justBought.num) {
    const num = normalizeShippingOrderNumber(justBought.num);
    const known = orders.find(o => o.num === num);
    if (known) known.postage = Math.max(Number(known.postage) || 0, Number(justBought.postage) || 0);
  }
  let seen = null;
  try { const raw = JSON.parse(localStorage.getItem(POSTAGE_LOSS_SEEN_KEY) || 'null'); seen = Array.isArray(raw) ? raw : null; } catch (_) { seen = null; }
  // A label bought in the app is news even on a device that has never
  // checked before — that is exactly the moment worth speaking up — but the
  // older losers it would find alongside it are not.
  if (!seen && justBought) {
    const num = normalizeShippingOrderNumber(justBought.num);
    seen = newPostageLosses(orders, null, { today: today() }).remember.filter(id => id !== num);
  }
  const { fresh, remember } = newPostageLosses(orders, seen, { today: today() });
  try { localStorage.setItem(POSTAGE_LOSS_SEEN_KEY, JSON.stringify(remember)); } catch (_) { /* storage blocked */ }
  const said = describePostageLosses(fresh);
  if (said.count) {
    pushAppAlert({
      id: 'postage-loss',
      icon: '📮',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
      actionLabel: 'See suggested prices',
      action: 'openShippingPricesFromAlert(event)',
    });
  }
  return fresh;
}

/** Once a month: whether the website's shipping prices still cover postage, per destination. */
function checkShippingPrices() {
  if (isAuthor()) return null;
  const month = String(today()).slice(0, 7);
  if (!month || readStamp(SHIP_PRICE_CHECK_MONTH_KEY) === month) return null;
  const results = shippingPriceCheck(websiteOrdersForPricing(), { today: today() });
  writeStamp(SHIP_PRICE_CHECK_MONTH_KEY, month);
  const said = describeShippingPriceCheck(results);
  if (said.count) {
    pushAppAlert({
      id: 'shipping-price-check',
      icon: '🏷️',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
      actionLabel: 'See suggested prices',
      action: 'openShippingPricesFromAlert(event)',
    });
  }
  return results;
}

/** Open the Shipping page at its price recommendations. */
function openShippingPricesFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('postage-loss');
  dismissAppAlert('shipping-price-check');
  switchTab('shipping');
  setTimeout(() => {
    const details = document.querySelector('.shipping-pnl-insights');
    if (details) details.open = true;
    const target = document.querySelector('.shipping-reco-container') || details;
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
  }, 120);
}

/**
 * Canada Post labels bought in the app before the fix above: give them the
 * postage category and dollar amount every reader looks for, and tie each to
 * the order that carries its tracking number. Practice labels are left alone.
 * Returns how many were repaired; safe to run any number of times.
 */
function repairInAppCanadaPostExpenses() {
  const expenses = TAX_CENTER.businessExpenses || [];
  const targets = expenses.filter(e => e && String(e.ref || '').startsWith('canadapost:')
    && !e.cat && e.category === 'Shipping & Postage' && !e.simulated);
  if (!targets.length) return 0;
  const orderByPin = new Map();
  websiteLedgerRows().forEach(({ entry }) => {
    const pin = String(entry.trackingNumber || '').replace(/\s+/g, '');
    if (pin && entry.num) orderByPin.set(pin, entry.num);
  });
  targets.forEach(e => {
    e.cat = 'Shipping & Postage';
    if (e.baseAmount == null && String(e.currency || 'CAD').toUpperCase() === 'CAD') {
      e.baseAmount = roundCents(Number(e.amount) || 0);
      e.fxRate = 1;
      e.fxMissing = false;
    }
    const pin = String(e.trackingPin || '').replace(/\s+/g, '');
    if (e.shippingMatchStatus !== 'matched' && pin && orderByPin.has(pin)) {
      writeShippingLink(e, orderByPin.get(pin), 'label');
    }
  });
  saveTaxCenter().catch(() => { /* retried by the next save */ });
  return targets.length;
}

function startOrderFollowups() {
  if (_orderFollowupsStarted || typeof window === 'undefined' || isAuthor()) return;
  _orderFollowupsStarted = true;
  try { repairInAppCanadaPostExpenses(); } catch (_) { /* never block the checks */ }
  // Hourly, so an app left open overnight still says it on the new day; each
  // check itself runs at most once a day (orders) or once a month (postage
  // and prices). Losing labels are said as soon as they are linked.
  startWatch(() => {
    remindUnshippedOrders();
    reportPostageLosses();
    checkNewPostageLosses();
    checkShippingPrices();
  }, { intervalMs: ORDER_FOLLOWUP_INTERVAL_MS });
}

function startDeliveryWatch() {
  if (_deliveryWatchStarted || typeof window === 'undefined') return;
  _deliveryWatchStarted = true;
  startWatch(() => { followShippedParcels(); }, { intervalMs: DELIVERY_WATCH_INTERVAL_MS });
}

const SHIPPO_WATCH_INTERVAL_MS = 5 * 60 * 1000;

let _shippoWatchStarted = false;
let _shippoLastCheckAt = 0;
let _shippoChecking = false;

/**
 * Ask Shippo whether anything new has been bought, and file it if so.
 *
 * Reads page one only. Shippo returns transactions newest-first and the
 * ledger's own refs are the dedupe surface, so in the steady state — nothing
 * new since last time — this is a single request that writes nothing.
 */
async function refreshShippoLabelsIfDue({ force = false } = {}) {
  const { online, visible } = browserWatchState();
  const configured = !!TAX_CENTER.settings?.shippoKey;
  const due = force
    ? configured && online && !_shippoChecking
    : dueForShippoCheck({
      lastCheckedAt: _shippoLastCheckAt,
      now: Date.now(),
      // Widened once Shippo has refused twice running, so a dead endpoint is
      // not asked every five minutes for the rest of the day.
      intervalMs: effectiveInterval(SHIPPO_WATCH_INTERVAL_MS, integrationBackoffMs('shippo', SHIPPO_WATCH_INTERVAL_MS)),
      online,
      configured,
      visible,
      busy: _shippoChecking,
    });
  if (!due) return null;

  _shippoChecking = true;
  _shippoLastCheckAt = Date.now();
  try {
    const result = await importShippoShippingFromApi({
      silent: true, maxPages: 1, skipInvoices: true, skipRefunds: true,
    });
    noteIntegrationSuccess('shippo');
    if (result?.imported) showShippoLabelAlert(result);
    return result;
  } catch (error) {
    // The failure is recorded rather than swallowed. This used to end at
    // console.warn on the belief that the sync chip already reported a dead
    // connection — it does not; that chip reports the Firestore write queue,
    // so a refused Shippo token read exactly like a day with no labels.
    console.warn('Shippo label watch failed', error);
    noteIntegrationFailure('shippo', error, {
      online,
      configured,
    });
    return null;
  } finally {
    _shippoChecking = false;
  }
}

/** The card announcing labels that filed themselves. */
function showShippoLabelAlert(result) {
  const said = describeImportedLabels({
    imported: result?.imported || 0,
    linked: result?.autoLinked || 0,
    needsReview: result?.needsReview || 0,
  });
  if (!said.count) return;
  pushAppAlert({
    id: 'shippo-labels',
    icon: '🏷️',
    title: said.title,
    detail: said.detail,
    actionLabel: said.needsReview ? `Review ${said.needsReview} label${said.needsReview === 1 ? '' : 's'}` : '',
    action: said.needsReview ? 'openShippingReconciliationFromAlert(event)' : '',
  });
}

/**
 * The card's Review button: open the review inbox on the labels, wherever the
 * publisher happens to be. The inbox is a window over whatever screen is open,
 * so unlike the Tax Centre worklist it needs no navigation to be seen.
 */
function openShippingReconciliationFromAlert(event, source = '') {
  if (event) event.stopPropagation();
  dismissAppAlert('shippo-labels');
  if (source) dismissAppAlert(`postage-sweep-${source === 'email' ? 'your-email' : 'canada-post'}`);
  openReviewInbox({ filter: 'label' });
}

/**
 * Start watching. Three triggers, because a PWA is used three ways: left open
 * on a desk (the timer), switched back to from another app (visibility), and
 * picked up again once the signal returns (online).
 */
function startShippoLabelWatch() {
  if (_shippoWatchStarted || typeof window === 'undefined') return;
  _shippoWatchStarted = true;
  // Seeded from the last real import rather than from now, so an app opening
  // on a week-old answer checks straight away instead of sitting on it.
  const last = Date.parse(TAX_CENTER.settings?.shippoLastImportAt || '');
  _shippoLastCheckAt = Number.isFinite(last) ? last : 0;

  // Timer, return-to-app and reconnect, from the shared scheduler rather than
  // wired by hand here — the same three triggers the storefront watch and the
  // postage sweep use, so there is one place they can be reasoned about.
  startWatch(() => { refreshShippoLabelsIfDue(); }, { intervalMs: SHIPPO_WATCH_INTERVAL_MS });
}

/**
 * Bring labels bought outside this app into the ledger.
 *
 * One body, two callers. The Tax Centre button runs it the way it always has —
 * the full sweep, invoices and refunds included, nothing written until the
 * publisher confirms a summary. The background watch runs the same code with
 * `{ silent: true, maxPages: 1 }`, which is what makes a label bought on
 * Shippo's website turn up here on its own instead of waiting four clicks deep
 * in a screen nobody had a reason to open.
 *
 * Two things had to change for the second caller to be possible at all, and
 * both were latent bugs rather than new requirements: the token was read only
 * from a DOM input, and `btn.disabled` was written unguarded — so any call made
 * before the Tax Centre had ever rendered threw on the first line that touched
 * the page.
 */
async function importShippoShippingFromApi({
  silent = false,
  maxPages = 200,
  skipInvoices = false,
  skipRefunds = false,
  token: tokenOverride = '',
} = {}) {
  const keyEl = $('tc-shippo-key');
  const statusEl = silent ? null : $('tc-shippo-status');
  const btn = silent ? null : $('tc-shippo-btn');
  // The saved key is the fallback, not the input: the watch runs with no Tax
  // Centre on screen and so no input to read.
  const token = String(tokenOverride || keyEl?.value || TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) {
    if (!silent) showToast('⚠ Enter your Shippo API token first', 'warn');
    return null;
  }

  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  if (TAX_CENTER.settings.shippoKey !== token) {
    TAX_CENTER.settings.shippoKey = token;
    saveTaxCenter().catch(e => console.warn('Shippo key save failed', e));
  }

  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = 'Fetching Shippo transactions…';

  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const existingExpensesByRef = new Map((TAX_CENTER.businessExpenses || [])
    .filter(expense => String(expense?.ref || '').startsWith('shippo:'))
    .map(expense => [String(expense.ref), expense]));
  const importedIds = new Set(Array.from(existingExpensesByRef.keys())
    .map(ref => ref.replace(/^shippo:/, ''))
    .filter(Boolean));
  const fetchedIds = new Set();
  const pendingExpenses = [];
  const stagedExistingEnrichments = [];
  const knownOrders = getShippingReconciliationOrders();
  // Labels already filed by another road, by tracking number.
  const trackedPostage = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
  let enrichedCount = 0;
  let contextFailureCount = 0;
  let amountsFilled = 0;

  let imported = 0;
  let skipped = 0;
  let alreadyImported = 0; // already in the ledger from a prior run (deduped)
  let totalUsd = 0;
  let page = 1;
  let hasMore = true;

  // Pull the money records first so each label can be tied to the invoice that
  // billed it. Both are best-effort: an unavailable beta endpoint must not stop
  // the postage import that already worked.
  // The background check skips both. They are two extra paged sweeps for
  // reconciliation completeness, not for noticing that a label exists, and
  // running them every few minutes would turn a one-request check into three.
  // The Tax Centre sweep still does the whole job.
  if (statusEl) statusEl.textContent = 'Fetching Shippo invoices…';
  const invoiceResult = skipInvoices
    ? { index: new Map(), count: 0, unavailable: '' }
    : await fetchShippoInvoiceItems(token);
  const invoiceIndex = invoiceResult.index;
  if (statusEl) statusEl.textContent = 'Fetching Shippo refunds…';
  const refundResult = skipRefunds ? { refunds: [] } : await fetchShippoRefunds(token);

  try {
    while (hasMore && page <= maxPages) {
      // Shippo list transactions endpoint:
      //   GET /transactions with optional filters (rate, object_status,
      //   tracking_status, page, results). We intentionally avoid status
      //   query filters here so valid paid labels in non-default states
      //   still appear and can be imported.
      const json = await fetchShippoTransactionsPageAPI(token, page);
      const rows = json.results || [];
      const CHUNK_SIZE = 10;
      for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
        const chunk = rows.slice(i, i + CHUNK_SIZE);

        const chunkResults = await Promise.all(chunk.map(async (tx, chunkIdx) => {
          const result = { skipped: false, alreadyImported: false, staged: null, expense: null, txId: null, contextFailure: false, ref: null };
          const status = String(tx?.status || '').toUpperCase();
          if (!tx || status === 'REFUNDED' || status === 'ERROR' || status === 'INVALID') { result.skipped = true; return result; }
          const txId = String(tx.object_id || '').trim();
          if (!txId) { result.skipped = true; return result; }
          const ref = `shippo:${txId}`;
          result.txId = txId;
          result.ref = ref;

          if (fetchedIds.has(txId)) { result.alreadyImported = true; return result; }
          fetchedIds.add(txId);

          const existingExpense = existingExpensesByRef.get(ref);
          // The Canada Post sweep already filed this parcel from the carrier's own
          // record: that is the cost of record, so Shippo's copy isn't a second one.
          // (A copy read off an email gives way to this label instead, below.)
          const sameLabel = !existingExpense && trackedPostage.get(normalizeTrackingNumber(tx.tracking_number));
          if (sameLabel && postageRowSource(sameLabel) === 'canadapost') {
            // Canada Post gave no price for it: Shippo's is the figure we have.
            if (sameLabel.amountUnknown) {
              const cost = await getShippoTxCost(tx, token).catch(() => null);
              if (cost && cost.currency === 'CAD' && Number.isFinite(cost.amount) && cost.amount > 0) {
                Object.assign(sameLabel, {
                  amount: cost.amount, origAmount: cost.amount, baseAmount: roundCents(cost.amount),
                  currency: 'CAD', origCurrency: 'CAD', amountUnknown: false,
                });
                if (!cpText(sameLabel.receipt) && tx.label_url) sameLabel.receipt = tx.label_url;
                result.filledAmount = true;
              }
            }
            result.alreadyImported = true;
            return result;
          }
          // A dismissed label was set aside on purpose (hand sale, personal parcel):
          // re-enriching it would wipe that and could auto-link it to an order.
          if (existingExpense && (existingExpense.shippingMatchStatus === 'matched' || existingExpense.shippingMatchStatus === 'dismissed')) {
            result.alreadyImported = true;
            return result;
          }

          let context = { shipment: {}, shippoOrder: {} };
          let contextLoaded = true;
          try {
            context = await fetchShippoContext(token, tx);
          } catch (error) {
            console.warn(`Shippo context lookup failed for ${txId}`, error);
            result.contextFailure = true;
            contextLoaded = false;
          }

          if (existingExpense) {
            const staged = stageShippoExpenseEnrichment(
              existingExpense, tx, context.shipment, context.shippoOrder, knownOrders, contextLoaded,
            );
            if (staged) result.staged = staged;
            result.alreadyImported = true;
            return result;
          }

          const expense = await processShippoTxToExpense(
            tx, token, txId, ref, imported + i + chunkIdx, context, knownOrders, invoiceIndex,
          );

          if (!expense) {
            result.skipped = true;
            return result;
          }

          result.expense = expense;
          return result;
        }));

        for (const res of chunkResults) {
          if (res.contextFailure) contextFailureCount++;
          if (res.filledAmount) amountsFilled++;
          if (res.skipped) { skipped++; continue; }
          if (res.alreadyImported) {
            alreadyImported++;
            if (res.staged) {
              const staged = res.staged;
              stagedExistingEnrichments.push(staged);
              enrichedCount++;
            }
            continue;
          }
          if (res.expense) {
            pendingExpenses.push(res.expense);
            existingExpensesByRef.set(res.ref, res.expense);
            importedIds.add(res.txId);
            imported++;
            if (res.expense.currency === 'USD') totalUsd += res.expense.amount;
          }
        }
      }
      hasMore = Boolean(json.next);
      page += 1;
      if (statusEl) statusEl.textContent = `Fetched ${imported + skipped} transactions…`;
    }

    // The confirmation is the publisher's gate on writing to their own ledger,
    // and the background check does not get to skip it by pretending to be one.
    // It is skipped because there is nobody at the screen to ask, and what it
    // guards is affordable without asking: only GET requests were made, no money
    // was spent, and the summary card afterwards reports every line that landed.
    if (imported > 0 && !silent) {
      // Build a cost breakdown so the confirmation reflects what will actually
      // be written: total CAD, original amounts per currency, and date range.
      const totalCad = pendingExpenses.reduce((s, e) => s + (e.baseAmount || 0), 0);
      const byCur = {};
      for (const e of pendingExpenses) byCur[e.currency] = (byCur[e.currency] || 0) + (e.amount || 0);
      const curLines = Object.keys(byCur).sort()
        .map(c => `  • ${byCur[c].toFixed(2)} ${c}`).join('\n');
      let minDate = '', maxDate = '';
      for (let i = 0; i < pendingExpenses.length; i++) {
        const d = pendingExpenses[i].date;
        if (!d) continue;
        if (!minDate || d < minDate) minDate = d;
        if (!maxDate || d > maxDate) maxDate = d;
      }
      const range = minDate ? `${minDate} → ${maxDate}` : '—';

      const accept = await confirmDialog(
        `Add ${imported} new Shippo shipping cost${imported === 1 ? '' : 's'} to your master ledger?\n\n` +
        `Total: ${totalCad.toFixed(2)} CAD\n` +
        `Original amounts:\n${curLines}\n` +
        `Dates: ${range}\n` +
        (alreadyImported ? `Already in ledger (skipped): ${alreadyImported}\n` : '') +
        `\nOnly new labels are listed above — nothing is written until you confirm.`,
        { title: 'Import Shippo shipping costs', okLabel: 'Add to ledger' }
      );
      if (!accept) {
        if (stagedExistingEnrichments.length) {
          applyShippoExpenseEnrichments(stagedExistingEnrichments);
          TAX_CENTER.settings.shippoImportedObjectIds = Array.from(importedIds).slice(-10000);
          TAX_CENTER.settings.shippoLastImportAt = new Date().toISOString();
          await saveTaxCenter();
          renderTaxCenter();
        }
        if (statusEl) statusEl.textContent = `Found ${imported} new Shippo transactions (${totalCad.toFixed(2)} CAD). Import cancelled before ledger insertion.`;
        showToast(
          enrichedCount
            ? `New Shippo expense import cancelled; ${enrichedCount} existing expense${enrichedCount === 1 ? '' : 's'} reconciled`
            : 'Shippo import cancelled before insertion',
          enrichedCount ? 'ok' : 'warn',
        );
        return;
      }
    }

    applyShippoExpenseEnrichments(stagedExistingEnrichments);
    if (pendingExpenses.length > 0) TAX_CENTER.businessExpenses.unshift(...pendingExpenses.reverse());
    // An email or receipt that described one of these labels was filed as its
    // own cost; it gives way to the Shippo record (its order link carried over),
    // which also lets the label below link to its order on its own.
    const duplicatesRemoved = dropDuplicatePostage();

    // Link what is exact enough to link without asking. Runs over the whole
    // ledger rather than just this batch, because the guard that matters —
    // no two labels claiming one order — cannot be judged from a batch alone,
    // and because a label imported last week whose order only arrived today
    // deserves the same treatment as one that arrived a moment ago.
    const autoLinked = applyConfidentShippingLinks();

    // Cancel out anything Shippo refunded. A refunded label that was imported
    // before the refund happened stayed in the ledger at full price, which
    // overstates postage and understates profit for as long as nobody notices.
    const refundsAdded = applyShippoRefunds(refundResult.refunds);

    // A check that changed nothing must not write anything. The background
    // watch runs every few minutes, and the two settings stamps below always
    // differ from last time — so saving unconditionally would push the whole
    // tax document to Firestore roughly a hundred times a working day to record
    // that nothing had happened, costing quota, battery and sync churn for no
    // information. The manual sweep still always stamps, because a publisher who
    // pressed the button is owed a "last synced" time either way.
    const changed = imported > 0 || enrichedCount > 0 || autoLinked > 0 || refundsAdded > 0 || duplicatesRemoved > 0 || amountsFilled > 0;
    if (!silent || changed) {
      TAX_CENTER.settings.shippoImportedObjectIds = Array.from(importedIds).slice(-10000);
      TAX_CENTER.settings.shippoLastImportAt = new Date().toISOString();
      await saveTaxCenter();
      renderTaxCenter();
    }
    const dupNote = alreadyImported ? ` ${alreadyImported} already imported.` : '';
    const enrichNote = enrichedCount ? ` ${enrichedCount} existing expense${enrichedCount === 1 ? '' : 's'} reconciled.` : '';
    const contextNote = contextFailureCount ? ` ${contextFailureCount} label${contextFailureCount === 1 ? '' : 's'} still need review because Shippo details could not load.` : '';
    const refundNote = refundsAdded ? ` ${refundsAdded} refund${refundsAdded === 1 ? '' : 's'} credited back.` : '';
    // Say plainly when the money receipts could not be read, rather than
    // leaving the owner to assume the labels are proof of payment.
    const invoiceNote = invoiceResult.unavailable
      ? ` ${invoiceResult.unavailable}`
      : (invoiceResult.count ? ` Matched ${invoiceResult.count} invoice line${invoiceResult.count === 1 ? '' : 's'}.` : '');
    const duplicateNote = duplicatesRemoved ? ` ${duplicatesRemoved} label${duplicatesRemoved === 1 ? ' was' : 's were'} counted twice (also filed from an email) — the extra cost${duplicatesRemoved === 1 ? '' : 's'} removed.` : '';
    const reconciliationNote = `${enrichNote}${contextNote}${refundNote}${duplicateNote}${invoiceNote}`;
    if (statusEl) statusEl.textContent = imported
      ? `Imported ${imported} new Shippo transactions.${dupNote}${skipped ? ` ${skipped} skipped.` : ''}${totalUsd ? ` USD imported: ${totalUsd.toFixed(2)}.` : ''}${reconciliationNote}`
      : `No new Shippo transactions to import.${dupNote}${skipped ? ` ${skipped} skipped.` : ''}${reconciliationNote}`;
    if (!silent) {
      showToast(
        (imported
          ? `Imported ${imported} new Shippo expense${imported === 1 ? '' : 's'}`
          : (alreadyImported ? `No new Shippo expenses (${alreadyImported} already imported)` : 'No new Shippo expenses to import')) + reconciliationNote,
        imported || enrichedCount ? 'ok' : 'warn',
      );
    }
    return { imported, alreadyImported, skipped, enrichedCount, autoLinked, needsReview: reconciliationBacklog() };
  } catch (e) {
    console.error(e);
    if (statusEl) statusEl.textContent = `Error: ${e.message || e}`;
    if (!silent) showToast('⚠ Shippo import failed', 'err');
    // A background check that failed must say so to its caller rather than
    // resolving as though it found nothing — "nothing new" and "could not ask"
    // are different answers and only one of them is reassuring.
    if (silent) throw e;
  } finally {
    if (btn) btn.disabled = false;
  }
}

let shippoBaseSpecs = { length: 25, width: 20, height: 2.5, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' };

const GENERIC_SHIP_SPECS = { length: 25, width: 20, height: 2.5, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' };

// Measured specs for the catalog's own titles, keyed by book id. Keyed by id
// rather than matched against the title, because a rename used to drop a book
// silently back onto GENERIC_SHIP_SPECS and mis-rate every quote for it with no
// visible sign. Anything saved on the book record itself still wins over this;
// this is only the fallback for books whose ship fields were never filled in.
const BOOK_SHIP_PRESETS = {
  altrove: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' },
  hound: { length: 30.5, width: 22.9, height: 3, dim_unit: 'cm', weight: 1, weight_unit: 'kg' },
  archaeology: { length: 22.9, width: 17.8, height: 1.5, dim_unit: 'cm', weight: 0.4, weight_unit: 'kg' },
  sistema: { length: 20.3, width: 15.2, height: 1.3, dim_unit: 'cm', weight: 0.3, weight_unit: 'kg' },
  nobody: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.45, weight_unit: 'kg' },
  collective: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.55, weight_unit: 'kg' },
};

// Legacy title matching, kept only as a tertiary hop so a book copied to a new
// id under a known title still rates correctly. Never the reason a rename works.
const LEGACY_TITLE_PRESET_IDS = ['altrove', 'hound', 'archaeology', 'sistema', 'nobody', 'collective'];

// Returns the specs plus where they came from, so callers can tell the user when
// a quote is running on generic numbers rather than this book's real dimensions.
function resolveBookPresetSpecs(book) {
  if (!book) return { specs: { ...GENERIC_SHIP_SPECS }, source: 'generic' };

  // Prioritize custom specifications saved on the book
  if (book.shipLength && book.shipWidth && book.shipHeight && book.shipWeight) {
    return {
      source: 'book',
      specs: {
        length: book.shipLength,
        width: book.shipWidth,
        height: book.shipHeight,
        dim_unit: book.shipDimUnit || 'cm',
        weight: book.shipWeight,
        weight_unit: book.shipWeightUnit || 'kg'
      },
    };
  }

  const byId = BOOK_SHIP_PRESETS[book.id];
  if (byId) return { specs: { ...byId }, source: 'preset' };

  const title = (book.title || '').toLowerCase();
  const legacyId = LEGACY_TITLE_PRESET_IDS.find(id => title.includes(id));
  if (legacyId) return { specs: { ...BOOK_SHIP_PRESETS[legacyId] }, source: 'preset' };

  return { specs: { ...GENERIC_SHIP_SPECS }, source: 'generic' };
}

function getBookPresetSpecs(book) {
  return resolveBookPresetSpecs(book).specs;
}

/**
 * Fills a country <select> from the full ISO list, keeping whatever was already
 * chosen.
 *
 * The markup used to hard-code about forty countries, which is how a Serbian
 * customer ended up unshippable and then mis-filed as a US sale. Building the
 * list from the shared table means a destination nobody anticipated is
 * selectable the first time it comes up.
 */
function populateCountrySelect(selectId) {
  const select = $(selectId);
  if (!select) return;
  const previous = select.value;
  if (select.dataset.isoPopulated !== '1') {
    const frag = document.createDocumentFragment();
    countryOptions().forEach((country, index) => {
      // Canada and the United States stay pinned above a separator, as before.
      if (index === 2) {
        const divider = document.createElement('option');
        divider.disabled = true;
        divider.textContent = '─'.repeat(10);
        frag.appendChild(divider);
      }
      const opt = document.createElement('option');
      opt.value = country.code;
      opt.textContent = country.name;
      frag.appendChild(opt);
    });
    select.replaceChildren(frag);
    select.dataset.isoPopulated = '1';
  }
  if (previous && Array.from(select.options).some(o => o.value === previous)) {
    select.value = previous;
  }
}

/** Fills the label modal's country suggestion list with every ISO name. */
function populateCountryDatalist(listId) {
  const list = $(listId);
  if (!list || list.dataset.isoPopulated === '1') return;
  const frag = document.createDocumentFragment();
  countryOptions().forEach(country => {
    const opt = document.createElement('option');
    opt.value = country.name;
    frag.appendChild(opt);
  });
  list.replaceChildren(frag);
  list.dataset.isoPopulated = '1';
}

// Phone: the sender address folds to one summary line once it is filled in, and
// the pricing preferences fold under "More options". Presentation only: these
// functions read the sender fields and set the folds' open state; they never
// write a field's value, id or name, and never touch what is sent to a carrier.
const SHIP_SENDER_REQUIRED_IDS = ['sf-name', 'sf-phone', 'sf-street1', 'sf-city', 'sf-state', 'sf-zip', 'sf-country'];
const SHIP_DESKTOP_QUERY = '(min-width: 769px)';
let shipFoldsWired = false;

function shipFieldValue(id) {
  return String(document.getElementById(id)?.value ?? '').trim();
}

function shipSenderHasEmpty() {
  return SHIP_SENDER_REQUIRED_IDS.some((id) => !shipFieldValue(id));
}

function paintShipSenderLine() {
  const line = document.getElementById('ship-sender-fold-line');
  if (!line) return;
  const name = shipFieldValue('sf-name');
  const city = shipFieldValue('sf-city');
  line.textContent = name || city
    ? `From: ${[name, city].filter(Boolean).join(', ')}`
    : 'From: add your sender address';
}

// Typing in the sender fields only ever opens the fold (never closes it under the thumb).
function onShipSenderEdit() {
  paintShipSenderLine();
  const senderFold = document.getElementById('ship-sender-fold');
  if (senderFold && shipSenderHasEmpty()) senderFold.open = true;
}

function syncShipFolds() {
  const senderFold = document.getElementById('ship-sender-fold');
  const moreFold = document.getElementById('ship-more-options');
  const desktop = window.matchMedia(SHIP_DESKTOP_QUERY).matches;
  if (!shipFoldsWired && senderFold) {
    shipFoldsWired = true;
    senderFold.addEventListener('input', onShipSenderEdit);
    senderFold.addEventListener('change', onShipSenderEdit);
    window.matchMedia(SHIP_DESKTOP_QUERY).addEventListener('change', syncShipFolds);
  }
  paintShipSenderLine();
  // Desktop always shows the sender fields; on phone the fold opens only while a required field is empty.
  if (senderFold) senderFold.open = desktop || shipSenderHasEmpty();
  // Desktop always shows the pricing preferences; on phone they stay as the owner left them.
  if (moreFold && desktop) moreFold.open = true;
}

function persistShippingOriginFromForm() {
  if (!$('ship-save-origin')?.checked) return;
  const sfCountryCode = normalizeCountryCode($('sf-country')?.value || 'CA') || 'CA';
  storageSet('lm-shippo-origin-name', ($('sf-name')?.value || '').trim());
  storageSet('lm-shippo-origin-company', ($('sf-company')?.value || '').trim());
  storageSet('lm-shippo-origin-phone', ($('sf-phone')?.value || '').trim());
  storageSet('lm-shippo-origin-street1', ($('sf-street1')?.value || '').trim());
  storageSet('lm-shippo-origin-street2', ($('sf-street2')?.value || '').trim());
  storageSet('lm-shippo-origin-city', ($('sf-city')?.value || '').trim());
  storageSet('lm-shippo-origin-state', ($('sf-state')?.value || '').trim());
  storageSet('lm-shippo-origin-zip', ($('sf-zip')?.value || '').trim());
  storageSet('lm-shippo-origin-country', sfCountryCode);
}

function renderShippingHealthStrip() {
  const settings = TAX_CENTER.settings || {};
  const connected = carrierConnections(settings);
  const shippoKey = String(settings.shippoKey || '').trim();
  const zonosKey = String(settings.zonosApiKey || '').trim();
  const hasSheets = !!sheetsUrl && !String(sheetsUrl).includes('mock-test');

  const indicator = $('ship-key-indicator');
  const statusText = $('ship-key-status-text');
  const setupGroup = $('ship-key-setup-group');
  const activeGroup = $('ship-key-active-group');
  const maskedEl = $('ship-key-masked');
  const strip = $('ship-api-health-strip');

  const anyCarrier = connected.canadapost || connected.shippo || connected.chitchats;
  if (indicator) indicator.style.background = anyCarrier ? 'var(--os-text-good)' : 'var(--os-text-bad)';
  if (statusText) {
    statusText.textContent = anyCarrier
      ? 'Shipping Connections Configured'
      : 'Connect a carrier in Settings › Shipping';
  }
  if (setupGroup) setupGroup.style.display = shippoKey ? 'none' : 'flex';
  if (activeGroup) activeGroup.style.display = shippoKey ? 'flex' : 'none';
  if (maskedEl && shippoKey) {
    maskedEl.textContent = shippoKey.length > 8 ? shippoKey.slice(0, 4) + '…' + shippoKey.slice(-4) : '••••••••';
  }

  if (strip) {
    const cpEnv = resolveCanadaPostEnvironment({ isTest: !!settings.cpTestMode });
    const shippoLabel = !connected.shippo ? 'Shippo: Off' : (isShippoTestKey(shippoKey) ? 'Shippo: Test' : 'Shippo: Live');
    const cpLabel = !connected.canadapost ? 'Canada Post: Off' : (cpEnv.isTest ? 'Canada Post: Sandbox' : 'Canada Post: Live');
    const ccLabel = !connected.chitchats ? 'Chit Chats: Off' : (settings.ccTestMode ? 'Chit Chats: Staging' : 'Chit Chats: Live');
    const zonosLabel = zonosKey ? 'Zonos: Ready' : 'Zonos: Off';
    const relayLabel = hasSheets ? 'Sheets Relay: Connected' : 'Sheets Relay: Off';

    const pill = (ok, text, toneIfOk = 'green', glyphIfOk = '✓') =>
      `<span class="pill ${ok ? toneIfOk : 'gray'} sm">${ok ? glyphIfOk : '○'} ${escapeHtml(text)}</span>`;

    strip.innerHTML = [
      pill(connected.canadapost, cpLabel, cpEnv.isTest ? 'gold' : 'green', cpEnv.isTest ? '●' : '✓'),
      pill(connected.shippo, shippoLabel, isShippoTestKey(shippoKey) ? 'gold' : 'green', isShippoTestKey(shippoKey) ? '●' : '✓'),
      pill(connected.chitchats, ccLabel, settings.ccTestMode ? 'gold' : 'green', settings.ccTestMode ? '●' : '✓'),
      pill(!!zonosKey, zonosLabel, 'green', '✓'),
      pill(hasSheets, relayLabel, 'green', '✓'),
    ].join('');
  }
}

let _lastBoughtLabelState = null;
const setLastBoughtLabel = (label) => { _lastBoughtLabelState = label; };

function renderShippingWalkthroughSteps() {
  const host = $('ship-walkthrough-steps');
  if (!host) return;
  const city = ($('st-city')?.value || '').trim();
  const destReady = !!($('st-name')?.value.trim() && $('st-street1')?.value.trim() && city && $('st-zip')?.value.trim());
  const weightVal = parseFloat($('sp-weight')?.value);
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const qtyVal = Math.max(1, parseInt($('sp-qty')?.value, 10) || 1);
  const parcelReady = (parseFloat($('sp-length')?.value) > 0 && parseFloat($('sp-width')?.value) > 0 && parseFloat($('sp-height')?.value) > 0 && weightVal > 0);
  const fingerprint = shippingFormFingerprint();
  const hasRates = Object.values(_carrierTilePrices).some(p => p && p.fingerprint === fingerprint)
    || ($('ship-results-list')?.style.display === 'flex')
    || ($('canadapost-rates-card')?.style.display === 'block' && $('canadapost-rates-card')?.querySelector('.cp-rate-row'))
    || ($('chitchats-rates-card')?.style.display === 'block' && $('chitchats-rates-card')?.querySelector('[data-cc-buy]'));
  const bought = !!_lastBoughtLabelState;

  const steps = [
    { num: 1, label: 'Order & Address', sub: destReady ? city : 'Pick order or type address', done: destReady },
    { num: 2, label: 'Box & Weight', sub: parcelReady ? `${qtyVal}× · ${weightVal} ${weightUnit}` : 'Set size & weight', done: parcelReady },
    { num: 3, label: 'Get Rates', sub: hasRates ? 'Rates loaded' : 'Compare carriers', done: hasRates },
    { num: 4, label: 'Buy & Print', sub: bought ? (_lastBoughtLabelState.trackingNumber || 'Label ready') : 'Select a rate', done: bought },
  ];
  const currentIdx = steps.findIndex(s => !s.done);
  host.innerHTML = steps.map((s, i) => {
    const cls = s.done ? 'is-done' : (i === currentIdx ? 'is-active' : '');
    return `<button type="button" class="ship-step ${cls}" data-action="ship.jumpStep" data-step="${s.num}">
      <span class="ship-step-num tnum">${s.done ? '✓' : s.num}</span>
      <span class="ship-step-copy">
        <span class="ship-step-label">${escapeHtml(s.label)}</span>
        <span class="ship-step-sub">${escapeHtml(s.sub)}</span>
      </span>
    </button>`;
  }).join('');
}

function initShippingTab() {
  populateCountrySelect('sf-country');
  populateCountrySelect('st-country');
  renderShippingHealthStrip();

  // Load Saved Origin from localStorage
  const savedOrigin = savedShippingOrigin();

  $('sf-name').value = savedOrigin.name || '';
  $('sf-company').value = savedOrigin.company || '';
  $('sf-phone').value = savedOrigin.phone || '';
  $('sf-street1').value = savedOrigin.street1 || '';
  $('sf-street2').value = savedOrigin.street2 || '';
  $('sf-city').value = savedOrigin.city || '';
  $('sf-state').value = savedOrigin.state || '';
  $('sf-zip').value = savedOrigin.zip || '';
  $('sf-country').value = savedOrigin.country || 'CA';
  syncShipFolds();
  renderShippingWalkthroughSteps();

  const originScope = $('ship-sender-fold');
  if (originScope && originScope.dataset.originSaveBound !== 'true') {
    originScope.dataset.originSaveBound = 'true';
    originScope.addEventListener('change', persistShippingOriginFromForm);
  }
  const orderNumEl = $('sp-order-num');
  if (orderNumEl && orderNumEl.dataset.walkthroughBound !== 'true') {
    orderNumEl.dataset.walkthroughBound = 'true';
    orderNumEl.addEventListener('input', renderShippingWalkthroughSteps);
  }
  if (!registeredActions().includes('ship.reopenQueue')) {
    registerActions({
      'ship.reopenQueue': () => reopenShipQueueCard(),
      'ship.toggleQueueAll': () => toggleShipQueueShowAll(),
      'ship.transmitManifest': () => transmitCanadaPostManifestHandler(),
      'ship.openChitChatsLabel': (el) => openChitChatsLabelHandler(el.dataset.shipmentId),
      'ship.copyTracking': (el) => {
        const track = el.dataset.tracking || '';
        if (track) navigator.clipboard?.writeText(track);
        showToast('✓ Tracking copied');
      },
      'ship.dismissPostPurchase': () => {
        const p = $('ship-post-purchase-panel');
        if (p) { p.innerHTML = ''; p.style.display = 'none'; }
      },
      'ship.jumpStep': (el) => {
        const step = Number(el.dataset.step);
        const target = step === 1 ? ($('st-name') || $('custom-ship-dest-trigger'))
          : step === 2 ? ($('sp-weight') || $('sp-length'))
          : step === 3 ? $('ship-get-all-rates-btn')
          : ($('ship-post-purchase-panel')?.style.display === 'block' ? $('ship-post-purchase-panel') : ($('canadapost-rates-card')?.style.display === 'block' ? $('canadapost-rates-card') : $('ship-results-list')));
        if (target?.scrollIntoView) {
          target.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        }
      },
    });
  }

  // Populate pre-fill dropdowns
  const bcGroup = $('ship-prefill-bc-group');
  const storesGroup = $('ship-prefill-stores-group');
  const ordersGroup = $('ship-prefill-orders-group');

  if (bcGroup) {
    bcGroup.innerHTML = '';
    const bcOrders = getBigCartelOrders();

    if (bcOrders.length === 0) {
      const opt = document.createElement('option');
      opt.disabled = true;
      opt.textContent = 'No Big Cartel orders found';
      bcGroup.appendChild(opt);
    } else {
      // Read once, not per order: without the Big Cartel tab opened first this
      // re-parsed the whole saved order cache twice for every order listed.
      const bcIncluded = getBigCartelIncluded();
      bcOrders.forEach(o => {
        // Pass the whole order: dropping `relationships` hides the included
        // customer/shipping_address resources that carry the phone number.
        const addrObj = extractBigCartelAddress(o, o.id, bcIncluded);
        const opt = document.createElement('option');
        // What was bought rides along with where it is going, so choosing this
        // option fills the box as well as the address.
        opt.value = JSON.stringify({
          ...addrObj,
          parcelLines: bigCartelOrderLines(o, bcIncluded, BOOKS),
        });
        opt.textContent = `Order #${o.id} - ${addrObj.name} (${addrObj.city || 'Local'}, ${addrObj.country})`;
        bcGroup.appendChild(opt);
      });
    }
  }

  if (storesGroup) {
    storesGroup.innerHTML = '';
    const stores = getAllStores();
    if (stores.length === 0) {
      const opt = document.createElement('option');
      opt.disabled = true;
      opt.textContent = 'No consignment stores found';
      storesGroup.appendChild(opt);
    } else {
      stores.forEach(st => {
        const addrObj = storeShippingAddress(st);
        const opt = document.createElement('option');
        opt.value = JSON.stringify(addrObj);
        opt.textContent = `${st.name} (${st.city || ''}, ${st.country || ''})`;
        storesGroup.appendChild(opt);
      });
    }
  }

  if (ordersGroup) {
    ordersGroup.innerHTML = '';
    const orders = getRecentShippingOrders();
    if (orders.length === 0) {
      const opt = document.createElement('option');
      opt.disabled = true;
      opt.textContent = 'No recent website orders found';
      ordersGroup.appendChild(opt);
    } else {
      orders.slice(0, 20).forEach(h => {
        const addrObj = recentOrderShippingAddress(h, recentOrderParcelLines(h));
        const opt = document.createElement('option');
        opt.value = JSON.stringify(addrObj);
        opt.textContent = `${h.shipName} (${h.shipCity || ''}, ${h.shipCountry || ''}) - ${h.date || ''}`;
        ordersGroup.appendChild(opt);
      });
    }
  }

  // Populate book preset dropdown
  const presetSelect = $('ship-preset-book');
  if (presetSelect) {
    presetSelect.innerHTML = '<option value="">— Select book preset —</option>';
    BOOK_LIST.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.title;
      presetSelect.appendChild(opt);
    });
  }

  // Reset quantity and load base specifications from current inputs
  const qtyInput = $('sp-qty');
  if (qtyInput) qtyInput.value = '1';
  shippoBaseSpecs = {
    length: parseFloat($('sp-length').value) || 25,
    width: parseFloat($('sp-width').value) || 20,
    height: parseFloat($('sp-height').value) || 2.5,
    dim_unit: $('sp-dim-unit').value || 'cm',
    weight: parseFloat($('sp-weight').value) || 0.5,
    weight_unit: $('sp-weight-unit').value || 'kg'
  };
  renderCustomShippoDestPicker();
  // Ask Big Cartel for anything new so the "Ready to ship" queue is current.
  // Skipped quietly offline or when it was checked a moment ago.
  refreshBigCartelOrdersIfDue()
    .then(fetched => { if (fetched) renderCustomShippoDestPicker(); })
    .catch(() => {});
  bindDestinationVerificationWatchers();
  renderDestinationVerification();
  bindAddressSuggestions();
  bindRateReadinessWatchers();
  renderShippoRateReadiness();
  setShippoAutoQuote(autoQuoteEnabled());
  loadShippoIncotermPreference($('st-country')?.value || '');
  updateShippoCustomsTotalHint();
  renderShippingAnalysisHub();
  recoverChitChatsRecords().catch(() => {});
  if (!window._ccRecoveryWired) {
    window._ccRecoveryWired = true;
    window.addEventListener('online', () => { recoverChitChatsRecords().catch(() => {}); });
  }
}

// The ship-to address for a consignment store, shared by the destination
// dropdown and the searchable picker so both fill the form the same way.
function storeShippingAddress(st) {
  const rawPhone = st.phone || st.contactPhone || st.mobile || st.telephone || '';
  return {
    name: st.contact || st.name,
    company: st.name,
    phone: getFallbackShippingPhone(rawPhone),
    street1: st.address || '',
    street2: '',
    city: st.city || '',
    state: st.region || '',
    zip: st.postal || '',
    country: st.country ? resolveCountryCode(st.country) : 'CA',
    countryRaw: st.country || '',
  };
}

// The ship-to address for a recent ledger order, with the books it carries,
// shared by the destination dropdown and the searchable picker.
function recentOrderShippingAddress(h, parcelLines) {
  const rawPhone = h.shipPhone || h.phone || h.contactPhone || h.buyerPhone || '';
  return {
    orderNumber: h.num,
    parcelLines,
    name: h.shipName,
    company: '',
    phone: getFallbackShippingPhone(rawPhone),
    street1: h.shipAddr1,
    street2: h.shipAddr2 || '',
    city: h.shipCity,
    state: h.shipProvince,
    zip: h.shipPostal,
    country: h.shipCountry ? resolveCountryCode(h.shipCountry) : 'CA',
    countryRaw: h.shipCountry || '',
  };
}

let _shippoDestMasterList = [];
let _shippoDestActiveCat = 'all';

function renderCustomShippoDestPicker() {
  const wrapper = $('custom-ship-dest-wrapper');
  if (!wrapper) return;

  const items = [];

  // 1. Big Cartel Orders
  const bcOrders = getBigCartelOrders();

  const bcIncluded = getBigCartelIncluded();

  bcOrders.forEach(o => {
    const addrObj = extractBigCartelAddress(o, o.id, bcIncluded);
    // The order's books travel with its address, so one pick fills the whole
    // form rather than just the half of it that says where the parcel goes.
    const parcelLines = bigCartelOrderLines(o, bcIncluded, BOOKS);

    items.push({
      category: 'bc',
      catLabel: 'Big Cartel',
      icon: '🛒',
      title: `Order #${o.id} · ${addrObj.name}`,
      sub: `${addrObj.street1 ? addrObj.street1 + ', ' : ''}${addrObj.city || 'Local'}${addrObj.state ? ', ' + addrObj.state : ''} ${addrObj.country}`,
      parcelSummary: describeParcelPlan(orderParcelPlan(parcelLines, BOOKS)),
      value: JSON.stringify({ ...addrObj, parcelLines }),
      orderNumber: o.id,
      placedAt: Date.parse(o.attributes?.created_at || '') || 0,
      storefrontShipped: storefrontSaysShipped(o),
      // Cancelled or refunded in the store: nothing to send.
      skipQueue: Boolean(storeReversal(o)),
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `order #${o.id} ${addrObj.name} ${addrObj.city} ${addrObj.state} ${addrObj.country} ${addrObj.street1}`.toLowerCase()
    });
  });

  // 2. Consignment Stores
  const stores = typeof getAllStores === 'function' ? getAllStores() : [];
  stores.forEach(st => {
    const addrObj = storeShippingAddress(st);

    items.push({
      category: 'stores',
      catLabel: 'Store',
      icon: '🏬',
      title: st.name,
      sub: `${st.address ? st.address + ', ' : ''}${st.city || ''} ${st.country || ''}`,
      value: JSON.stringify(addrObj),
      orderNumber: '',
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `${st.name} ${st.contact || ''} ${st.city || ''} ${st.region || ''} ${st.country || ''}`.toLowerCase()
    });
  });

  // 3. Ledger Orders
  const recentOrders = typeof getRecentShippingOrders === 'function' ? getRecentShippingOrders() : [];
  recentOrders.slice(0, 20).forEach(h => {
    const parcelLines = recentOrderParcelLines(h);
    const addrObj = recentOrderShippingAddress(h, parcelLines);

    // A website order stays pickable — the owner sometimes buys its postage
    // here — but it is the website's to pack, so it never counts as waiting.
    const websiteOrder = isWebsiteFulfilled(h);
    items.push({
      category: 'orders',
      catLabel: websiteOrder ? 'Website order' : 'Order',
      icon: '📦',
      title: `${h.num ? 'Order #' + h.num + ' · ' : ''}${h.shipName}`,
      sub: `${h.shipAddr1 ? h.shipAddr1 + ', ' : ''}${h.shipCity || ''} ${h.shipCountry || ''}`,
      parcelSummary: describeParcelPlan(orderParcelPlan(parcelLines, BOOKS)),
      value: JSON.stringify(addrObj),
      orderNumber: h.num,
      websiteOrder,
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `${h.num || ''} ${h.shipName} ${h.shipCity || ''} ${h.shipCountry || ''}${websiteOrder ? ' website' : ''}`.toLowerCase()
    });
  });

  // Orders already sent sink below the ones still waiting, and say so, so the
  // top of the list is always the next parcel to pack.
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const pickups = localPickupOrderNumbers();
  const hiddenNums = hiddenQueueOrders();
  items.forEach(item => {
    const num = normalizeShippingOrderNumber(item.orderNumber);
    item.shipped = Boolean(item.storefrontShipped || (num && shipped.has(num)));
    if (num && (pickups.has(num) || hiddenNums.has(num))) item.skipQueue = true;
    if (item.websiteOrder) item.skipQueue = true;
  });
  // Big Cartel orders waiting to ship come first, oldest at the top, so the
  // picker and "Ship next order" follow the same queue as the Ready to ship card.
  const rank = item => {
    if (item.shipped || item.skipQueue) return 3;
    if (item.category === 'bc') return 0;
    return item.orderNumber ? 1 : 2;
  };
  items.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? (a.placedAt || Infinity) - (b.placedAt || Infinity) : 0));

  _shippoDestMasterList = items;

  const countBadge = $('ship-dest-count-badge');
  const waiting = ordersStillToShip(items.filter(i => !i.shipped && !i.skipQueue), shipped, normalizeShippingOrderNumber).length;
  if (countBadge) {
    countBadge.textContent = waiting
      ? `${waiting} order${waiting === 1 ? '' : 's'} to ship`
      : `${items.length} destination${items.length === 1 ? '' : 's'}`;
  }

  filterShippoDestMenu();
  renderBigCartelShipQueue();
}

/** Ledger orders marked (or recognised) as picked up in person — no parcel. */
function localPickupOrderNumbers() {
  const out = new Set();
  websiteLedgerRows().forEach(({ entry }) => {
    const num = normalizeShippingOrderNumber(entry.num);
    if (num && withAutoLocalPickup(entry)?.localPickup) out.add(num);
  });
  return out;
}

/** Big Cartel orders still waiting for a parcel, oldest first. */
function getBigCartelShipQueue() {
  return bigCartelShipQueue(getBigCartelOrders(), {
    shipped: shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber),
    pickups: localPickupOrderNumbers(),
    orderNumber: order => normalizeShippingOrderNumber(order.id) || bigCartelOrderNumber(order),
    reversed: order => Boolean(storeReversal(order)),
    normalize: normalizeShippingOrderNumber,
    hidden: hiddenQueueOrders(),
  });
}

// Orders the owner removed from "Ready to ship" (sent some other way, or not
// being sent). Kept in settings so it follows them to every device.
function hiddenQueueOrders() {
  return new Set(Object.keys(TAX_CENTER.settings?.shipQueueHidden || {}));
}

function saveShipQueueSettings() {
  saveTaxCenter().catch(e => console.warn('Could not save the shipping queue choice', e));
}

/** The X on one order: take it out of the queue (it can be put back). */
function hideQueuedOrder(orderNumber) {
  const num = normalizeShippingOrderNumber(orderNumber);
  if (!num) return;
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueHidden = { ...(TAX_CENTER.settings.shipQueueHidden || {}), [num]: today() };
  saveShipQueueSettings();
  renderCustomShippoDestPicker();
  showToast(`Removed ${num} from Ready to ship — "Show removed" puts it back`);
}

/** Undo for the X: put one removed order back in the queue. */
function unhideQueuedOrder(orderNumber) {
  const num = normalizeShippingOrderNumber(orderNumber);
  const hidden = { ...(TAX_CENTER.settings?.shipQueueHidden || {}) };
  delete hidden[num];
  TAX_CENTER.settings.shipQueueHidden = hidden;
  saveShipQueueSettings();
  _shipQueueShowHidden = Object.keys(hidden).length > 0 && _shipQueueShowHidden;
  renderCustomShippoDestPicker();
}

let _shipQueueShowAll = false;
function toggleShipQueueShowAll() {
  _shipQueueShowAll = !_shipQueueShowAll;
  renderBigCartelShipQueue();
}

function reopenShipQueueCard() {
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueClosedFor = null;
  saveShipQueueSettings();
  renderBigCartelShipQueue();
}

/** The X on the whole card: close it until a new order comes in. */
function closeShipQueueCard() {
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueClosedFor = getBigCartelShipQueue().map(q => q.orderNumber);
  saveShipQueueSettings();
  renderBigCartelShipQueue();
}

let _shipQueueShowHidden = false;
function toggleShipQueueHidden() {
  _shipQueueShowHidden = !_shipQueueShowHidden;
  renderBigCartelShipQueue();
}

function shipQueueCloseButton() {
  return `<button class="ship-queue-x" type="button" onclick="closeShipQueueCard()" aria-label="Close Ready to ship" title="Close — comes back when a new order arrives">✕</button>`;
}

/** The "Show removed (n)" link and, when open, each removed order with Put back. */
function shipQueueHiddenHtml() {
  const hidden = Object.keys(TAX_CENTER.settings?.shipQueueHidden || {});
  if (!hidden.length) return '';
  const list = _shipQueueShowHidden ? `
    <ul class="ship-queue-hidden-list">
      ${hidden.map(num => `
        <li><span>${escapeHtml(num)}</span>
          <button class="btn sm tag" type="button" onclick="unhideQueuedOrder(${jsArg(num)})">Put back</button></li>`).join('')}
    </ul>` : '';
  return `
    <button class="ship-queue-hidden-toggle" type="button" onclick="toggleShipQueueHidden()" aria-expanded="${_shipQueueShowHidden}">
      ${_shipQueueShowHidden ? 'Hide removed' : `Show removed (${hidden.length})`}
    </button>${list}`;
}

/**
 * The "Ready to ship" card at the top of the Shipping tab: every Big Cartel
 * order still waiting for a parcel, oldest first, one tap each to load it.
 */
function renderBigCartelShipQueue() {
  const host = $('ship-bc-queue');
  if (!host) return;
  const queue = getBigCartelShipQueue();
  if (queueCardClosed(queue.map(q => q.orderNumber), TAX_CENTER.settings?.shipQueueClosedFor ?? null)) {
    host.innerHTML = queue.length
      ? `<div style="margin-bottom:0.75rem;"><button class="btn sm outline" type="button" data-action="ship.reopenQueue">Show Ready to ship (${queue.length})</button></div>`
      : '';
    return;
  }
  if (!queue.length) {
    // Only worth saying once the store is connected and has orders at all.
    host.innerHTML = getBigCartelOrders().length ? `
      <div class="card ship-queue-card is-empty" role="status">
        <span aria-hidden="true">✓</span>
        <span class="ship-queue-empty-text"><strong>All caught up.</strong> No Big Cartel orders are waiting to ship. ${shipQueueHiddenHtml()}</span>
        ${shipQueueCloseButton()}
      </div>` : '';
    return;
  }
  const included = getBigCartelIncluded();
  const MAX_ROWS = 8;
  const visibleRows = _shipQueueShowAll ? queue : queue.slice(0, MAX_ROWS);
  const rows = visibleRows.map(({ order, orderNumber, daysWaiting }) => {
    const addr = extractBigCartelAddress(order, order.id, included);
    const parcel = describeParcelPlan(orderParcelPlan(bigCartelOrderLines(order, included, BOOKS), BOOKS));
    const place = [addr.city, addr.state || addr.country].filter(Boolean).join(', ');
    const late = daysWaiting !== null && daysWaiting >= 3;
    return `
      <li class="ship-queue-row">
        <div class="ship-queue-main">
          <strong class="ship-queue-name">${escapeHtml(addr.name || 'Customer')}</strong>
          <span class="ship-queue-meta">${escapeHtml(orderNumber)}${place ? ` · ${escapeHtml(place)}` : ''}</span>
          ${parcel ? `<span class="ship-queue-meta">📦 ${escapeHtml(parcel)}</span>` : ''}
        </div>
        ${daysWaiting !== null ? `<span class="ship-queue-wait${late ? ' is-late' : ''}">${daysWaiting <= 0 ? 'Ordered today' : `Waiting ${escapeHtml(waitingPhrase(daysWaiting))}`}</span>` : ''}
        <button class="btn sm outline ship-queue-btn" type="button" onclick="shipQueuedOrder(${jsArg(orderNumber)})">Ship</button>
        <button class="ship-queue-x" type="button" onclick="hideQueuedOrder(${jsArg(orderNumber)})" aria-label="Remove ${escapeHtml(orderNumber)} from Ready to ship" title="Already sent or not shipping — remove from this list">✕</button>
      </li>`;
  }).join('');
  const more = queue.length - MAX_ROWS;
  host.innerHTML = `
    <section class="card ship-queue-card" aria-labelledby="ship-queue-title">
      <div class="ship-queue-head">
        <div>
          <h3 id="ship-queue-title" class="ship-queue-title">Ready to ship</h3>
          <p class="ship-queue-sub">${queue.length} Big Cartel order${queue.length === 1 ? ' is' : 's are'} waiting for a parcel. Oldest first.</p>
        </div>
        <div class="ship-queue-head-actions">
          <button class="btn gold ship-queue-start" type="button" onclick="shipQueuedOrder(${jsArg(queue[0].orderNumber)})">
            Start with the oldest <span aria-hidden="true">→</span>
          </button>
          ${shipQueueCloseButton()}
        </div>
      </div>
      <ul class="ship-queue-list">${rows}</ul>
      ${more > 0 ? `<p class="ship-queue-more"><button class="btn sm outline" type="button" data-action="ship.toggleQueueAll">${_shipQueueShowAll ? 'Show fewer' : `Show all ${queue.length} orders`}</button></p>` : ''}
      <div class="ship-queue-foot">${shipQueueHiddenHtml()}</div>
    </section>`;
}

/** Loads one queued Big Cartel order into the form: address, box and rates. */
async function shipQueuedOrder(orderNumber) {
  const key = normalizeShippingOrderNumber(orderNumber);
  const idx = _shippoDestMasterList.findIndex(item => item.category === 'bc'
    && normalizeShippingOrderNumber(item.orderNumber) === key);
  if (idx < 0) { showToast('That order is no longer in the list — refresh Big Cartel and try again', 'warn'); return; }
  const panel = $('cp-purchased-label-panel');
  if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
  const postPanel = $('ship-post-purchase-panel');
  if (postPanel) { postPanel.innerHTML = ''; postPanel.style.display = 'none'; }
  _lastBoughtLabelState = null;
  $('custom-ship-dest-trigger')?.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  await selectShippoDestCustomItem(idx);
}

function setShippoDestMenuOpenState(isOpen) {
  const menu = $('custom-ship-dest-menu');
  const trigger = $('custom-ship-dest-trigger');
  const arrow = $('custom-ship-dest-arrow');
  const wrapper = $('custom-ship-dest-wrapper');
  const card = wrapper?.closest('.card');

  if (isOpen) {
    if (menu) menu.style.display = 'flex';
    if (trigger) {
      trigger.classList.add('active');
      trigger.setAttribute('aria-expanded', 'true');
    }
    if (arrow) arrow.style.transform = 'rotate(180deg)';
    if (card) {
      card.style.position = 'relative';
      card.style.zIndex = '9999';
    }
    if (wrapper) wrapper.style.zIndex = '10000';
    const searchInput = $('custom-ship-dest-search');
    if (searchInput) searchInput.focus();
  } else {
    if (menu) menu.style.display = 'none';
    if (trigger) {
      trigger.classList.remove('active');
      trigger.setAttribute('aria-expanded', 'false');
    }
    if (arrow) arrow.style.transform = 'rotate(0deg)';
    if (card) card.style.zIndex = '10';
    if (wrapper) wrapper.style.zIndex = '1000';
  }
}

function toggleShippoDestDropdown(e) {
  if (e) e.stopPropagation();
  const menu = $('custom-ship-dest-menu');
  if (!menu) return;
  const isOpen = menu.style.display === 'flex' || menu.style.display === 'block';
  setShippoDestMenuOpenState(!isOpen);
}

function setShippoDestCategoryFilter(cat, e) {
  if (e) e.stopPropagation();
  _shippoDestActiveCat = cat;
  const chips = document.querySelectorAll('#custom-ship-dest-chips .dest-chip');
  chips.forEach(chip => {
    if (chip.dataset.cat === cat) chip.classList.add('active');
    else chip.classList.remove('active');
  });
  filterShippoDestMenu();
}

function filterShippoDestMenu() {
  const searchInput = $('custom-ship-dest-search');
  const query = (searchInput?.value || '').toLowerCase().trim();
  const listContainer = $('custom-ship-dest-list');
  if (!listContainer) return;

  const filtered = _shippoDestMasterList.filter(item => {
    if (_shippoDestActiveCat !== 'all' && item.category !== _shippoDestActiveCat) return false;
    if (query && !item.searchText.includes(query)) return false;
    return true;
  });

  if (filtered.length === 0) {
    listContainer.innerHTML = `
      <div style="padding:16px;text-align:center;color:var(--os-muted);font-size:13px;">
        No matching addresses found.
      </div>`;
    return;
  }

  const selectedVal = $('ship-prefill-dest')?.value || '';
  const originCountry = normalizeCountryCode(storageRead('lm-shippo-origin-country') || 'CA');

  listContainer.innerHTML = filtered.map(item => {
    const isSelected = selectedVal === item.value;
    const masterIdx = _shippoDestMasterList.indexOf(item);
    // Carriers reject international labels without a recipient phone, so flag those rows up front.
    let destCountry = '';
    let destCountryRaw = '';
    try {
      const parsed = JSON.parse(item.value);
      destCountry = parsed.country || '';
      destCountryRaw = parsed.countryRaw || '';
    } catch (_) { destCountry = ''; }
    const phoneWarning = (item.missingPhone && destCountry && destCountry !== originCountry)
      ? '<span class="custom-dest-item-warn" title="No recipient phone on file — required for international labels">⚠ no phone</span>'
      : '';
    // No country means no label. Said here, in the picker, rather than at the
    // rate call — the row is where someone is choosing who to ship to.
    const countryWarning = (!destCountry && destCountryRaw)
      ? `<span class="custom-dest-item-warn" title="${escapeHtml(destCountryRaw)} is not a country we recognize — set the destination country before buying a label">⚠ check country</span>`
      : '';
    return `
      <div class="custom-dest-item ${isSelected ? 'selected' : ''}${item.shipped ? ' is-shipped' : ''}" onclick="selectShippoDestCustomItem(${masterIdx}, event)">
        <div class="custom-dest-item-header">
          <span class="custom-dest-item-title">${item.icon} ${escapeHtml(item.title)}</span>
          <span class="custom-dest-item-badge ${item.category}">${escapeHtml(item.catLabel)}</span>
        </div>
        <div class="custom-dest-item-sub">${escapeHtml(item.sub)}${item.shipped ? '<span class="custom-dest-item-done">✓ shipped</span>' : ''}${countryWarning}${phoneWarning}</div>
        ${item.parcelSummary ? `<div class="custom-dest-item-parcel">📦 ${escapeHtml(item.parcelSummary)}</div>` : ''}
      </div>`;
  }).join('');
}

/**
 * The "next order" card shown once a label is bought, so a stack of orders is
 * one click each instead of reopening the picker every time.
 */
function nextOrderCardHtml(justShipped) {
  // Rebuilt first so the order that was just labelled drops out of the queue.
  renderCustomShippoDestPicker();
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const left = ordersStillToShip(_shippoDestMasterList.filter(i => !i.shipped && !i.skipQueue), shipped, normalizeShippingOrderNumber)
    .filter(item => normalizeShippingOrderNumber(item.orderNumber) !== normalizeShippingOrderNumber(justShipped));
  const next = left[0];
  if (!next) {
    return `
      <div class="cp-next-order is-done" role="status">
        <span aria-hidden="true">🎉</span>
        <span><strong>That's every order.</strong> Nothing else is waiting to ship.</span>
        <button class="ship-queue-x cp-next-order-x" type="button" onclick="this.closest('.cp-next-order').remove()" aria-label="Close">✕</button>
      </div>`;
  }
  return `
    <div class="cp-next-order">
      <div class="cp-next-order-text">
        <span class="cp-next-order-kicker">Up next · ${left.length} order${left.length === 1 ? '' : 's'} left</span>
        <strong>${escapeHtml(next.title)}</strong>
        ${next.parcelSummary ? `<span class="cp-next-order-sub">📦 ${escapeHtml(next.parcelSummary)}</span>` : ''}
      </div>
      <button class="btn gold cp-label-action-btn" type="button" onclick="shipNextOrder(${jsArg(justShipped || '')})">
        <span>Ship next order</span><span aria-hidden="true">→</span>
      </button>
      <button class="ship-queue-x cp-next-order-x" type="button" onclick="this.closest('.cp-next-order').remove()" aria-label="Close Up next">✕</button>
    </div>`;
}

/** Loads the next unsent order into the form and scrolls back up to it. */
async function shipNextOrder(justShipped = '') {
  closeCanadaPostLabelModal();
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const next = nextOrderToShip(_shippoDestMasterList.filter(i => !i.shipped && !i.skipQueue), shipped, justShipped, normalizeShippingOrderNumber);
  if (!next) {
    showToast("✓ That's every order — nothing left to ship");
    return;
  }
  const panel = $('cp-purchased-label-panel');
  if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
  const trigger = $('custom-ship-dest-trigger');
  trigger?.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  await selectShippoDestCustomItem(_shippoDestMasterList.indexOf(next));
}

function selectShippoDestCustomItem(idx, e) {
  if (e) e.stopPropagation();
  const item = _shippoDestMasterList[idx];
  if (!item) return;

  const nativeSelect = $('ship-prefill-dest');
  if (nativeSelect) {
    nativeSelect.value = item.value;
    nativeSelect.dataset.orderNumber = normalizeShippingOrderNumber(item.orderNumber);
  }

  const label = $('custom-ship-dest-label');
  const icon = $('custom-ship-dest-icon');
  const clearBtn = $('custom-ship-dest-clear');

  if (label) {
    label.textContent = item.title;
    label.style.color = 'var(--os-ink)';
    label.style.fontWeight = '600';
  }
  if (icon) {
    const icName = folioIconFor(item.icon);
    icon.innerHTML = icName ? `<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-${icName}"/></svg>` : '';
    if (!icName) icon.textContent = item.icon;
  }
  if (clearBtn) clearBtn.style.display = 'inline-block';

  // Close the dropdown first: the fill that follows reaches out for rates, and
  // an open menu sitting over the results for the length of that call reads as
  // the click not having registered.
  setShippoDestMenuOpenState(false);

  return onShippoPreFillDestChange();
}

function clearShippoDestSelection(e) {
  if (e) e.stopPropagation();
  const nativeSelect = $('ship-prefill-dest');
  if (nativeSelect) {
    nativeSelect.value = '';
    nativeSelect.dataset.orderNumber = '';
  }

  const label = $('custom-ship-dest-label');
  const icon = $('custom-ship-dest-icon');
  const clearBtn = $('custom-ship-dest-clear');

  if (label) {
    label.textContent = '— Search or select an address —';
    label.style.color = 'var(--os-muted)';
    label.style.fontWeight = 'normal';
  }
  if (icon) icon.innerHTML = '<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-search"/></svg>';
  if (clearBtn) clearBtn.style.display = 'none';

  // Clear inputs
  $('st-name').value = '';
  $('st-company').value = '';
  $('st-phone').value = '';
  $('st-street1').value = '';
  $('st-street2').value = '';
  $('st-city').value = '';
  $('st-state').value = '';
  $('st-zip').value = '';
  if ($('sp-order-num')) $('sp-order-num').value = '';
  $('st-country').value = 'CA';
  renderZonosDutyCard();
  renderShippoIncotermHint();
  dismissAddressVerification();
  renderOrderPrefillSummary(null);
  renderShippoRateReadiness();
  renderShippingWalkthroughSteps();
}

/** Every title on a picker order, as parcel lines (the first row plus any other rows of the same order). */
function recentOrderParcelLines(h) {
  return [
    ...parcelLinesFromLedgerEntry(h, h._bookId, BOOKS),
    ...(h._otherRows || []).flatMap(({ bookId, entry }) => parcelLinesFromLedgerEntry(entry, bookId, BOOKS)),
  ];
}

/**
 * Recent website orders for the picker, one per ORDER. A customer who orders
 * twice has two orders; a two-book order is two ledger rows with one order
 * number. Rows without an order number fall back to name + street.
 */
function getRecentShippingOrders() {
  const orders = [];
  const byKey = new Map();
  Object.entries(states).forEach(([bookId, s]) => {
    if (s && Array.isArray(s.hist)) {
      s.hist.forEach(h => {
        if (h && h.shipName && h.shipAddr1 && !h.voided) {
          const num = normalizeShippingOrderNumber(h.num);
          const key = num
            ? `order:${num}`
            : `${h.shipName.trim()}|${h.shipAddr1.trim()}`.toLowerCase();
          const existing = byKey.get(key);
          if (existing) {
            // Another title on the same order: carried so the parcel is sized
            // for everything in it, not just the first book.
            existing._otherRows.push({ bookId, entry: h });
            return;
          }
          // A history row does not record which book it sold — the book is
          // the state it is filed under — so the id is carried alongside it
          // for the parcel prefill. A shallow copy rather than a tag on the
          // stored row, so nothing here can write into saved ledger state.
          const copy = { ...h, _bookId: bookId, _otherRows: [] };
          byKey.set(key, copy);
          orders.push(copy);
        }
      });
    }
  });
  orders.sort((a, b) => {
    const da = a.date ? new Date(a.date) : new Date(0);
    const db = b.date ? new Date(b.date) : new Date(0);
    return db - da;
  });
  return orders;
}

// The Shippo key is typed once, in Settings › Shipping, which the Tax Centre's
// postage import reads too. This screen only shows whether it is there.
function editShippoApiKey() {
  window.openSettingsSection?.('shipping', 'tc-shippo-key');
}

// ─── One-touch order → parcel → quote ─────────────────────────────────────
//
// A web order already states everything the shipping form asks for. Picking one
// as the destination used to fill in the address and then leave the publisher
// to restate the rest by hand: open the package dropdown, find the book, set
// the quantity, correct the customs value, press Calculate. Every one of those
// answers was sitting in the order.
//
// So the order fills the whole form. The address, the box, the count and the
// declared value all land together, and — unless the publisher has switched it
// off — the rates are fetched straight away, so the quotes are on screen by the
// time they look up. Buying is untouched: that spends real money and stays a
// deliberate press.

const AUTO_QUOTE_PREF_KEY = 'lm-ship-auto-quote';

/** Whether an order should pull its own rates. On unless switched off. */
function autoQuoteEnabled() {
  try { return localStorage.getItem(AUTO_QUOTE_PREF_KEY) !== 'off'; } catch (_) { return true; }
}

function setShippoAutoQuote(enabled) {
  try { localStorage.setItem(AUTO_QUOTE_PREF_KEY, enabled ? 'on' : 'off'); } catch (_) { /* private mode */ }
  const box = $('ship-auto-quote-toggle');
  if (box) box.checked = enabled;
}

function onShippoAutoQuoteToggle() {
  const enabled = !!$('ship-auto-quote-toggle')?.checked;
  setShippoAutoQuote(enabled);
  showToast(enabled
    ? '✓ Orders will fetch their own rates from now on'
    : '✓ Rates will wait for you to press Calculate');
}

/**
 * Write a parcel plan into the box fields.
 *
 * The preset supplies the per-copy dimensions, the order supplies the count,
 * and the two are combined the same way a publisher stacking copies by hand
 * would: load the box, then scale it. Everything is silent here — the caller
 * describes the whole prefill in one message.
 */
function applyOrderParcelPlan(plan) {
  if (!plan || !plan.presetBookId || !BOOKS[plan.presetBookId]) return null;
  const presetSelect = $('ship-preset-book');
  if (!presetSelect) return null;
  // The preset list is built from the catalogue; a book missing from it means
  // the tab has not finished rendering, and writing a value the select cannot
  // hold would leave the box fields describing nothing.
  if (!Array.from(presetSelect.options).some(opt => opt.value === plan.presetBookId)) return null;

  presetSelect.value = plan.presetBookId;
  const source = onShippoBookPresetChange({ silent: true });

  const qtyInput = $('sp-qty');
  const qty = Math.max(1, plan.totalQty || 1);
  if (qtyInput) qtyInput.value = String(qty);
  scaleShippoSpecsForQty(qty);

  const customsValue = $('sp-customs-value');
  if (customsValue && plan.customsUnitValue > 0) {
    customsValue.value = plan.customsUnitValue.toFixed(2);
  }
  const customsDescription = $('sp-customs-description');
  if (customsDescription && plan.customsDescription) {
    customsDescription.value = plan.customsDescription;
  }
  updateShippoCustomsTotalHint();
  renderShippoRateReadiness();
  return { source, qty };
}

/**
 * The line under the pre-fills saying what the order filled in and what still
 * wants a human eye. It is the receipt for work the publisher did not watch
 * happen — without it, a box silently sized on the wrong book is invisible.
 */
function renderOrderPrefillSummary(state) {
  const host = $('ship-order-prefill-summary');
  if (!host) return;
  if (!state) { host.innerHTML = ''; host.style.display = 'none'; return; }

  const { orderNumber, plan, quoting, presetSource } = state;
  const pills = [];
  const label = orderNumber ? `Order ${orderNumber}` : 'Destination';

  if (!plan || !plan.presetBookId) {
    pills.push('<span class="pill amber">● Pick the package</span>');
    pills.push('<span class="ship-readiness-note">Address filled in. This order didn’t name a book we recognise, so choose the package yourself.</span>');
  } else {
    const warn = plan.confidence !== 'exact' || presetSource === 'generic';
    pills.push(warn
      ? '<span class="pill amber">● Check the weight</span>'
      : '<span class="pill green">✓ Address &amp; package filled in</span>');
    let note = describeParcelPlan(plan);
    if (presetSource === 'generic' && plan.confidence === 'exact') {
      note += ' — no saved box for this book, so a standard one was used';
    }
    pills.push(`<span class="ship-readiness-note">${escapeHtml(note)}</span>`);
  }

  if (quoting) pills.push('<span class="pill">Fetching rates…</span>');

  host.innerHTML = `<span class="ship-prefill-order">${escapeHtml(label)}</span>${pills.join('')}`;
  host.style.display = 'flex';
}

/**
 * Fetch rates now, if the form has everything and the publisher has left the
 * setting on. Quoting only reads prices, so nothing is spent and nothing is
 * committed — the worst case is a wasted call, and the best case is that the
 * rates are already waiting.
 */
async function calculateAllShippingRates() {
  const connected = carrierConnections();
  const tasks = [];
  if (connected.shippo) tasks.push(calculateShippoRates());
  if (connected.canadapost) tasks.push(calculateCanadaPostRatesHandler());
  if (connected.chitchats) tasks.push(calculateChitChatsRatesHandler());
  if (!tasks.length) {
    tasks.push(calculateCanadaPostRatesHandler());
  }
  await Promise.allSettled(tasks);
  renderShippingWalkthroughSteps();
}

async function maybeAutoQuoteRates(state) {
  if (!autoQuoteEnabled()) return false;
  const hasCarrier = typeof carrierConnections === 'function'
    ? Object.values(carrierConnections()).some(Boolean)
    : !!TAX_CENTER.settings?.shippoKey;
  if (!hasCarrier) return false;
  if (shippoRateFormState().missing.length) return false;
  renderOrderPrefillSummary({ ...state, quoting: true });
  try {
    if (typeof calculateAllShippingRates === 'function') await calculateAllShippingRates();
    else await calculateShippoRates();
  } catch (error) {
    console.warn('Auto rate quote failed', error);
  } finally {
    renderOrderPrefillSummary({ ...state, quoting: false });
  }
  return true;
}

/**
 * Everything that happens once an order has been chosen as the destination:
 * the box gets filled from what was bought, the summary line explains it, and
 * the rates go and fetch themselves.
 *
 * Split from onShippoPreFillDestChange so the storefront's "Ship" button can
 * reach the same finish from its own start.
 */
async function applyOrderPrefill({ orderNumber = '', parcelLines = [] } = {}) {
  const plan = orderParcelPlan(parcelLines, BOOKS);
  const applied = applyOrderParcelPlan(plan);
  const state = { orderNumber, plan, presetSource: applied?.source || '', quoting: false };
  renderOrderPrefillSummary(state);
  const quoted = await maybeAutoQuoteRates(state);
  return { plan, applied, quoted };
}

async function onShippoPreFillDestChange() {
  const select = $('ship-prefill-dest');
  if (!select) return;
  if (!select.value) {
    select.dataset.orderNumber = '';
    renderOrderPrefillSummary(null);
    return;
  }

  try {
    const addr = JSON.parse(select.value);
    select.dataset.orderNumber = normalizeShippingOrderNumber(addr.orderNumber);
    $('st-name').value = addr.name || '';
    $('st-company').value = addr.company || '';
    $('st-phone').value = getFallbackShippingPhone(addr.phone);
    $('st-street1').value = addr.street1 || '';
    $('st-street2').value = addr.street2 || '';
    $('st-city').value = addr.city || '';
    $('st-state').value = addr.state || '';
    $('st-zip').value = addr.zip || '';
    // An order whose country is missing or unreadable stays blank, so the
    // readiness line asks for it — defaulting to the US quoted and bought a US
    // label for a parcel bound somewhere else.
    $('st-country').value = resolveCountryCode(addr.country) || '';
    onShippoDestCountryChange();
    // A verdict belongs to one address; loading a different one retires it,
    // and the new one is checked straight away (code-filled fields fire no
    // input event, so the watchers would never notice it).
    destinationFilledInCode();
    // Canada Post prices on screen were quoted for the previous destination.
    hideCanadaPostRatesCard();
    // Fields written in code fire no input event, so the readiness line has to
    // be told the destination just filled itself in.
    renderShippoRateReadiness();

    // Older cached orders were fetched without the contact resources, so the phone
    // can still be missing here — ask Big Cartel for it directly.
    if (!$('st-phone').value && select.dataset.orderNumber) {
      hydrateShippingDestinationPhone(select.dataset.orderNumber);
    }

    // A store address is a destination and nothing more; an order also says
    // what is in the box, so it fills that in too and goes for the rates.
    const parcelLines = Array.isArray(addr.parcelLines) ? addr.parcelLines : [];
    if (!parcelLines.length) {
      renderOrderPrefillSummary(null);
      showToast('✓ Destination populated');
      return;
    }

    const { plan, quoted } = await applyOrderPrefill({
      orderNumber: select.dataset.orderNumber || String(addr.orderNumber || ''),
      parcelLines,
    });
    const parcelNote = describeParcelPlan(plan);
    showToast(parcelNote
      ? `✓ Address and package ready — ${parcelNote}${quoted ? '. Rates below.' : ''}`
      : '✓ Destination populated — choose the package below');
  } catch (e) {
    console.error('Failed to parse pre-fill address', e);
  }
}

// ─── Destination address verifier ─────────────────────────────────────────
//
// Backed by Shippo's address validation (the `ValidateAddress` operation in
// Shippo's MCP tool catalogue). It answers a graded verdict rather than a
// yes/no, so the UI shows the verdict, the reasons behind it, and the
// standardized address as an *offer* the publisher applies — Shippo's
// recommendation is authoritative about postal formatting, not about which
// apartment the buyer actually lives in, so it is never written silently.
//
// The parsing lives in lib/address-verification.js; what is here is the call,
// the DOM and the freshness rule.

// Last verdict, tied to the exact address text it was produced from. Anything
// that reads it must compare signatures first: a verdict for an address the
// publisher has since edited is worse than no verdict, because it vouches for
// text Shippo never saw.
let _destVerification = null;

// The pending auto-check (see scheduleAutoVerify) and a counter that tags each
// check, so an answer that comes back after a newer check started — or after
// the address was cleared — is dropped instead of overwriting the newer state.
let _autoVerifyTimer = null;
let _verifyRun = 0;

/** Reads the destination form into the field names the verifier speaks. */
function readShippoDestinationAddress() {
  return {
    name: $('st-name')?.value.trim() || '',
    company: $('st-company')?.value.trim() || '',
    street1: $('st-street1')?.value.trim() || '',
    street2: $('st-street2')?.value.trim() || '',
    city: $('st-city')?.value.trim() || '',
    state: $('st-state')?.value.trim() || '',
    zip: $('st-zip')?.value.trim() || '',
    country: normalizeCountryCode($('st-country')?.value || '') || ($('st-country')?.value.trim() || ''),
  };
}

/** The cached verdict, but only while it still describes what is in the form. */
function currentDestinationVerification() {
  if (!_destVerification) return null;
  return _destVerification.signature === addressSignature(readShippoDestinationAddress())
    ? _destVerification
    : null;
}

/**
 * Calls Shippo's v2 validator and falls back to the legacy endpoint.
 *
 * v2 is the richer answer and the one worth having, but not every Shippo token
 * can reach it, and a verifier that simply fails on those accounts is a verifier
 * the publisher stops trusting. The legacy `/addresses/` endpoint with
 * `validate: true` has been answering for this app all along, so it is the
 * fallback rather than the error path — normalizeAddressVerification flattens
 * both into one shape, and the panel reports which one answered.
 */
async function fetchShippoAddressVerification(token, address) {
  const headers = { 'Authorization': `ShippoToken ${token}`, 'Content-Type': 'application/json' };
  const query = new URLSearchParams(buildAddressValidationQuery(address)).toString();
  let v2Note = '';
  // Held rather than thrown: a throw here would be caught by this function's
  // own catch and turn an outage into a second request against the same
  // service. It is rethrown below, past the fallback.
  let outage = null;

  try {
    const resp = await fetch(`${SHIPPO_VALIDATE_V2_URL}?${query}`, { headers });
    if (resp.ok) return normalizeAddressVerification(await resp.json(), address);
    const text = await resp.text().catch(() => '');
    // 401/403 = token not entitled to v2, 404/405 = endpoint not on this
    // account's API version, 400/501 = v2 rejected the shape. Each of those is
    // worth a second opinion from v1. Anything else (429, 5xx) is Shippo
    // rate-limiting or down, and v1 is the same service behind the same
    // limiter — retrying it would add load and report the outage twice.
    if ([400, 401, 403, 404, 405, 422, 501].includes(resp.status)) {
      // 422 included: v2's enum validation is stricter than v1's, so an input
      // v2 rejects outright is exactly the case worth a legacy second opinion.
      v2Note = describeShippoError(resp.status, text);
    } else {
      outage = new Error(describeShippoError(resp.status, text));
    }
  } catch (error) {
    v2Note = error.message || 'v2 validator unreachable';
  }
  if (outage) throw outage;

  const legacyResp = await fetch(SHIPPO_ADDRESSES_V1_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildLegacyValidationPayload(address)),
  });
  if (!legacyResp.ok) {
    const text = await legacyResp.text().catch(() => '');
    throw new Error(`${v2Note}; legacy validator also failed — ${describeShippoError(legacyResp.status, text)}`);
  }
  return normalizeAddressVerification(await legacyResp.json(), address);
}

const VERIFY_TONE_CLASS = {
  ok: 'ok',
  warn: 'warn',
  err: 'err',
};

function renderVerificationReasons(reasons) {
  if (!reasons.length) return '';
  const REASON_TONE = { error: 'err', warning: 'warn', correction: 'note' };
  return `<ul class="addr-verify-reasons">${reasons.map(reason => {
    const tone = REASON_TONE[reason.type] || 'info';
    return `<li class="addr-verify-reason ${tone}">
      <span class="addr-verify-reason-tag">${escapeHtml(reason.type || 'info')}</span>
      <span>${escapeHtml(reason.description)}</span>
    </li>`;
  }).join('')}</ul>`;
}

function renderVerificationCorrections(corrections) {
  if (!corrections.length) return '';
  return `<div class="addr-verify-corrections">
    <div class="addr-verify-corrections-head">
      <span>Shippo standardized ${corrections.length} field${corrections.length === 1 ? '' : 's'}</span>
      <button type="button" class="btn gold sm" onclick="applyVerifiedAddressCorrections()">Apply corrections</button>
    </div>
    <ul>${corrections.map(correction => `<li>
      <span class="addr-verify-field">${escapeHtml(correction.label)}</span>
      <span class="addr-verify-from">${escapeHtml(correction.from || '—')}</span>
      <span class="addr-verify-arrow" aria-hidden="true">→</span>
      <span class="addr-verify-to">${escapeHtml(correction.to)}</span>
    </li>`).join('')}</ul>
  </div>`;
}

/**
 * Draws whatever the verifier currently knows. Staleness is recomputed from the
 * live form on every call rather than tracked with a flag, so there is no way
 * for the panel to sit there claiming an edited address is deliverable.
 */
function renderDestinationVerification() {
  const panel = $('ship-dest-verify-panel');
  if (!panel) return;

  if (!_destVerification) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }

  if (_destVerification.pending) {
    panel.hidden = false;
    panel.className = 'addr-verify pending';
    panel.innerHTML = `<div class="addr-verify-skeleton" role="status" aria-live="polite">
      <span class="sr-only">Checking this address with Shippo…</span>
      <span class="addr-verify-skeleton-bar wide"></span>
      <span class="addr-verify-skeleton-bar"></span>
      <span class="addr-verify-skeleton-bar narrow"></span>
    </div>`;
    return;
  }

  const { result } = _destVerification;
  const verdict = verificationVerdict(result.status);
  const tone = VERIFY_TONE_CLASS[verdict.tone] || 'warn';
  const stale = _destVerification.signature !== addressSignature(readShippoDestinationAddress());

  const meta = [
    result.confidence?.score ? `${result.confidence.score} confidence` : '',
    result.addressType && result.addressType !== 'unknown' ? result.addressType : '',
    // Which validator answered matters when the verdicts differ in detail:
    // the legacy endpoint cannot report confidence or address type at all.
    result.source === 'v2' ? 'Shippo v2' : 'Shippo legacy',
  ].filter(Boolean).join(' · ');

  panel.hidden = false;
  panel.className = `addr-verify ${tone}${stale ? ' stale' : ''}`;
  panel.innerHTML = `
    <div class="addr-verify-head">
      <span class="addr-verify-badge ${tone}">${escapeHtml(verdict.icon)} ${escapeHtml(verdict.label)}</span>
      <span class="addr-verify-meta">${escapeHtml(meta)}</span>
      <button type="button" class="addr-verify-dismiss" onclick="dismissAddressVerification()" aria-label="Dismiss address check">×</button>
    </div>
    ${stale ? `<div class="addr-verify-stale-note">${autoVerifyCanRun(readShippoDestinationAddress())
    ? 'Address changed — checking it again in a moment.'
    : 'You have edited the address since this check — verify again before buying a label.'}</div>` : ''}
    <p class="addr-verify-summary">${escapeHtml(verdict.summary)}</p>
    ${renderVerificationReasons(result.reasons)}
    ${stale ? '' : renderVerificationCorrections(result.corrections)}
  `;
}

/** Re-renders so an edit flips the panel to its stale state as it is typed. */
function markDestinationVerificationStale() {
  if (_destVerification) renderDestinationVerification();
}

/** Whether the form's current address would be checked on its own right now. */
function autoVerifyCanRun(address) {
  return shouldAutoVerify({
    address,
    hasKey: Boolean(TAX_CENTER.settings?.shippoKey),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    lastSignature: _destVerification?.signature || '',
  });
}

/**
 * Checks the address a moment after the publisher stops typing, so a verdict
 * is waiting by the time they reach the rates — no button to remember. Each
 * edit restarts the wait; an incomplete or already-checked address sends
 * nothing.
 */
function scheduleAutoVerify() {
  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = setTimeout(() => {
    _autoVerifyTimer = null;
    const address = readShippoDestinationAddress();
    if (autoVerifyCanRun(address)) {
      runDestinationVerification(address, { quiet: true }).catch(() => {});
    }
  }, AUTO_VERIFY_DELAY_MS);
}

/** An edit to any destination field: retire the old verdict, queue a new one. */
function onDestinationFieldEdited() {
  markDestinationVerificationStale();
  scheduleAutoVerify();
}

/**
 * Watches the destination fields so the panel can never outlive its address.
 * Bound once per element — initShippingTab runs on every visit to the tab.
 */
function bindDestinationVerificationWatchers() {
  ADDRESS_FIELD_LABELS.forEach(([field]) => {
    // The form's ids are the field names verbatim: st-name, st-street1, st-zip…
    const input = $(`st-${field}`);
    if (!input || input.dataset.verifyWatch === 'true') return;
    input.dataset.verifyWatch = 'true';
    input.addEventListener('input', onDestinationFieldEdited);
    input.addEventListener('change', onDestinationFieldEdited);
  });
}

/**
 * For code that writes a whole new address into the form (an order prefill):
 * those writes fire no input event, so the watchers never see them. Retires the
 * old verdict and checks the new address.
 */
function destinationFilledInCode() {
  dismissAddressVerification();
  scheduleAutoVerify();
}

/** Clears the panel — used by the dismiss button and by destination changes. */
function dismissAddressVerification() {
  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  _verifyRun += 1; // an answer still on its way belongs to the old address
  _destVerification = null;
  renderDestinationVerification();
}

/**
 * Asks Shippo about one address and pins the verdict to it.
 *
 * Shared by the button, the automatic check and the pre-purchase check.
 * `quiet` is for the two the publisher did not click: the panel is the answer,
 * so no toast, and a failure clears the panel instead of shouting. Resolves to
 * the new verdict record, or null when a newer check overtook this one.
 * Rejects when Shippo could not be asked.
 */
async function runDestinationVerification(address, { quiet = false } = {}) {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  const run = ++_verifyRun;
  const signature = addressSignature(address);
  _destVerification = { signature, pending: true, result: null };
  renderDestinationVerification();

  let result;
  try {
    result = await fetchShippoAddressVerification(shippoKey, address);
  } catch (error) {
    if (run === _verifyRun) {
      _destVerification = null;
      renderDestinationVerification();
    }
    throw error;
  }
  if (run !== _verifyRun) return null;

  _destVerification = { signature, pending: false, result, address, at: new Date().toISOString() };
  renderDestinationVerification();

  if (!quiet) {
    const verdict = verificationVerdict(result.status);
    const correctionNote = result.corrections.length
      ? ` — ${result.corrections.length} suggested correction${result.corrections.length === 1 ? '' : 's'}`
      : '';
    showToast(
      `${verdict.icon} ${verdict.label}${correctionNote}`,
      verdict.tone,
      result.status === 'valid' ? 4000 : 7000,
    );
  }
  return _destVerification;
}

async function verifyDestinationAddress() {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }

  const address = readShippoDestinationAddress();
  const blocker = addressValidationBlocker(address);
  if (blocker) {
    showToast(`⚠️ ${blocker}`, 'warn');
    return;
  }

  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  const button = $('ship-verify-btn');
  const priorLabel = button?.innerHTML;
  if (button) { button.disabled = true; button.innerHTML = 'Checking…'; }

  try {
    await runDestinationVerification(address);
  } catch (error) {
    console.error('Shippo address verification failed', error);
    showToast(`❌ Could not verify the address: ${error.message}`, 'err', 7000);
  } finally {
    if (button) { button.disabled = false; button.innerHTML = priorLabel ?? '🔍 Verify Address'; }
  }
}

/**
 * The verdict for the address in the form, checking it first if nothing has.
 *
 * Called just before a label is bought, so a label never goes out against an
 * address nobody checked — even if the publisher clicked Buy within a second of
 * typing. Answers `{ record }` with the verdict, `{ error }` when Shippo could
 * not be asked, or `{}` when the address cannot be checked at all (incomplete,
 * or offline — the purchase itself needs the network and will say so).
 */
async function ensureDestinationVerified() {
  const current = currentDestinationVerification();
  if (current?.result) return { record: current };

  const address = readShippoDestinationAddress();
  if (addressValidationBlocker(address)) return {};
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return {};

  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  try {
    const record = await runDestinationVerification(address, { quiet: true });
    return record ? { record } : {};
  } catch (error) {
    console.warn('Pre-purchase address check failed', error);
    return { error };
  }
}

/**
 * Writes Shippo's standardized fields into the destination form.
 *
 * Only the fields Shippo actually changed are touched, and only while the form
 * still holds the address that was verified — between rendering the panel and
 * clicking the button the publisher may have typed something, and overwriting
 * that with a stale recommendation would be a silent data loss.
 */
function applyVerifiedAddressCorrections() {
  const record = currentDestinationVerification();
  if (!record?.result?.corrections?.length) {
    showToast('That address check is out of date — verify again', 'warn');
    renderDestinationVerification();
    return;
  }

  const applied = [];
  record.result.corrections.forEach(correction => {
    const input = $(`st-${correction.field}`);
    if (!input) return;
    input.value = correction.to;
    applied.push(correction.label);
  });

  if (!applied.length) {
    showToast('No fields to update on this form', 'warn');
    return;
  }

  // The form now holds Shippo's own text, which is by definition what Shippo
  // recommended — so the verdict is re-pinned to it and the corrections list
  // collapses instead of offering the same changes a second time.
  const updated = readShippoDestinationAddress();
  _destVerification = {
    ...record,
    signature: addressSignature(updated),
    address: updated,
    result: { ...record.result, corrections: [], recommended: null },
  };
  onShippoDestCountryChange();
  renderDestinationVerification();
  renderShippoRateReadiness();
  showToast(`✓ Applied Shippo's standardized ${applied.length === 1 ? 'field' : 'fields'}: ${applied.join(', ')}`);
}

// ─── Street-address suggestions ───────────────────────────────────────────
//
// Shippo checks an address but cannot suggest one, so the street box asks
// Photon, a free OpenStreetMap search with no key (see lib/address-suggest.js).
// Picking a suggestion fills street, city, state, postcode and country in one
// go, then hands over to the Shippo check above, which runs on the filled
// address. Offline, nothing is sent and the box is a plain text field.

let _suggestTimer = null;
let _suggestAbort = null;
let _suggestions = [];
let _suggestActive = -1;

function addressSuggestBox() {
  return $('st-street1-suggest');
}

function closeAddressSuggestions() {
  clearTimeout(_suggestTimer);
  _suggestTimer = null;
  _suggestAbort?.abort();
  _suggestAbort = null;
  _suggestions = [];
  _suggestActive = -1;
  const box = addressSuggestBox();
  if (box) { box.hidden = true; box.innerHTML = ''; }
  const input = $('st-street1');
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
}

function renderAddressSuggestions() {
  const box = addressSuggestBox();
  const input = $('st-street1');
  if (!box || !input) return;
  if (!_suggestions.length) { closeAddressSuggestions(); return; }
  box.innerHTML = `${_suggestions.map((item, index) => `
    <div class="addr-suggest-item${index === _suggestActive ? ' is-active' : ''}" role="option" id="st-street1-opt-${index}"
      aria-selected="${index === _suggestActive}" data-action="ship.pickSuggestion" data-index="${index}">
      <span class="addr-suggest-line">${escapeHtml(item.label)}${item.hasNumber ? '' : ' <span class="addr-suggest-hint">add the house number</span>'}</span>
      <span class="addr-suggest-detail">${escapeHtml(item.detail)}</span>
    </div>`).join('')}
    <div class="addr-suggest-credit" aria-hidden="true">Suggestions from OpenStreetMap — check the house number</div>`;
  box.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (_suggestActive >= 0) input.setAttribute('aria-activedescendant', `st-street1-opt-${_suggestActive}`);
  else input.removeAttribute('aria-activedescendant');
}

async function fetchAddressSuggestions(text) {
  _suggestAbort?.abort();
  const controller = new AbortController();
  _suggestAbort = controller;
  let resp;
  try {
    resp = await fetch(buildSuggestUrl({ text }), { signal: controller.signal });
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn('Address suggestions unreachable', error);
    return;
  }
  if (controller !== _suggestAbort) return; // a newer keystroke owns the box now
  if (!resp.ok) {
    // Quiet on purpose: suggestions are a convenience, and typing the address
    // by hand still works (and is still checked by Shippo).
    console.warn('Address suggestions unavailable', resp.status);
    closeAddressSuggestions();
    return;
  }
  const payload = await resp.json().catch(() => null);
  if (controller !== _suggestAbort) return;
  // The box may have changed while the answer was on its way.
  if (($('st-street1')?.value || '').trim() !== String(text).trim()) return;
  _suggestions = parseSuggestions(payload);
  _suggestActive = -1;
  renderAddressSuggestions();
}

function onStreetInputForSuggestions() {
  clearTimeout(_suggestTimer);
  const text = $('st-street1')?.value || '';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!online || !shouldSuggest(text)) {
    closeAddressSuggestions();
    return;
  }
  _suggestTimer = setTimeout(() => {
    _suggestTimer = null;
    fetchAddressSuggestions(text).catch(() => {});
  }, SUGGEST_DELAY_MS);
}

function onStreetKeydownForSuggestions(event) {
  if (!_suggestions.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    _suggestActive = (_suggestActive + step + _suggestions.length + 1) % (_suggestions.length + 1);
    if (_suggestActive === _suggestions.length) _suggestActive = -1;
    renderAddressSuggestions();
  } else if (event.key === 'Enter' && _suggestActive >= 0) {
    event.preventDefault();
    pickAddressSuggestion(_suggestActive);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeAddressSuggestions();
  }
}

/**
 * Fills the destination from one suggestion. Apt/Suite is left alone (the
 * lookup never knows it), and so is the recipient. The country is only set
 * when the dropdown has it, so an odd code never blanks the select.
 */
function pickAddressSuggestion(index) {
  const item = _suggestions[index];
  if (!item) return;
  const { address } = item;
  $('st-street1').value = address.street1;
  if ($('st-city')) $('st-city').value = address.city;
  if ($('st-state')) $('st-state').value = address.state;
  if ($('st-zip')) $('st-zip').value = address.zip;
  const countrySelect = $('st-country');
  if (countrySelect && address.country
    && Array.from(countrySelect.options).some(opt => opt.value === address.country)) {
    countrySelect.value = address.country;
    onShippoDestCountryChange();
  }
  closeAddressSuggestions();
  // Written in code, so no input event: tell the Shippo check and the rates
  // form directly.
  onDestinationFieldEdited();
  renderShippoRateReadiness();
  const input = $('st-street1');
  input?.focus();
  // A street with no house number is a street, not an address: put the caret
  // at the start so the number can go straight in.
  if (input && !item.hasNumber) input.setSelectionRange(0, 0);
}

/** Wires the street box once; initShippingTab runs on every tab visit. */
function bindAddressSuggestions() {
  const input = $('st-street1');
  if (!input || input.dataset.suggestWatch === 'true') return;
  input.dataset.suggestWatch = 'true';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'st-street1-suggest');
  input.setAttribute('aria-expanded', 'false');
  input.addEventListener('input', onStreetInputForSuggestions);
  input.addEventListener('keydown', onStreetKeydownForSuggestions);
  input.addEventListener('blur', () => setTimeout(closeAddressSuggestions, 120));
  // Pressing a row would blur the box (and close the list) before the click
  // lands; keeping focus in the box is what lets the click through.
  addressSuggestBox()?.addEventListener('mousedown', event => event.preventDefault());
  if (!registeredActions().includes('ship.pickSuggestion')) {
    registerActions({ 'ship.pickSuggestion': el => pickAddressSuggestion(Number(el.dataset.index)) });
  }
}

/**
 * Load a book's saved box into the parcel fields.
 *
 * `silent` is for the automated path: when an order fills the whole form in
 * one go, this fires alongside the address and the quantity, and three toasts
 * stacking on top of each other reads as noise rather than confirmation. The
 * caller then says the one thing worth saying. The return value tells it
 * whether the box came from real saved dimensions or the generic fallback, so
 * a guessed weight can still be called out in that single message.
 */
function onShippoBookPresetChange({ silent = false } = {}) {
  const select = $('ship-preset-book');
  if (!select || !select.value) return '';

  const book = BOOKS[select.value];
  if (!book) return '';

  const { specs, source } = resolveBookPresetSpecs(book);

  // Set quantity back to 1
  const qtyInput = $('sp-qty');
  if (qtyInput) qtyInput.value = '1';

  // Update inputs
  $('sp-length').value = specs.length;
  $('sp-width').value = specs.width;
  $('sp-height').value = specs.height;
  $('sp-dim-unit').value = specs.dim_unit;
  $('sp-weight').value = specs.weight;
  $('sp-weight-unit').value = specs.weight_unit;
  const customsValue = $('sp-customs-value');
  if (customsValue) {
    customsValue.value = (book.shipCustomsVal != null)
      ? parseFloat(book.shipCustomsVal).toFixed(2)
      : Math.max(1, parseFloat(book.listPrice || book.price || customsValue.value || 25)).toFixed(2);
  }
  const customsDescription = $('sp-customs-description');
  if (customsDescription) {
    customsDescription.value = book.shipCustomsDesc || `${book.title || 'Printed books'} - printed books`.slice(0, 80);
  }
  const customsHs = $('sp-customs-hs');
  if (customsHs) {
    customsHs.value = book.shipHsCode || '490199';
  }
  if (book.shipIncoterm && $('sp-incoterm')) {
    $('sp-incoterm').value = book.shipIncoterm;
  }

  // Update base specifications cache
  shippoBaseSpecs = {
    length: specs.length,
    width: specs.width,
    height: specs.height,
    dim_unit: specs.dim_unit,
    weight: specs.weight,
    weight_unit: specs.weight_unit
  };

  updateShippoCustomsTotalHint();
  renderShippoRateReadiness();

  if (!silent) {
    if (source === 'generic') {
      showToast(`⚠ ${book.title} has no shipping specs — quoting on generic 25×20×2.5 cm / 0.5 kg. Set its dimensions in the book editor or click "Save to Book Preset".`, 'warn', 6000);
    } else {
      showToast(`✓ Package preset loaded: ${book.title}`);
    }
  }
  return source;
}

/**
 * Open modal to save the current parcel and customs specifications to a book preset in the catalog.
 */
function openSaveBookPresetModal() {
  const select = $('sbp-target-book');
  if (!select) return;

  const currentPresetVal = $('ship-preset-book')?.value || activeBook || (BOOK_LIST[0]?.id || '');
  select.innerHTML = '<option value="">— Select a catalogue book to update —</option>' +
    BOOK_LIST.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === currentPresetVal ? 'selected' : ''}>${escapeHtml(b.title)} (${escapeHtml(b.id)})</option>`).join('');

  renderSaveBookPresetPreview();
  openM('save-book-preset');
}

/**
 * Render the live preview of dimensions, weight, and customs values to be saved to the book preset.
 */
function renderSaveBookPresetPreview() {
  const preview = $('sbp-specs-preview');
  if (!preview) return;

  const qty = Math.max(1, parseInt($('sp-qty')?.value || '1', 10));
  const length = parseFloat($('sp-length')?.value || '0');
  const width = parseFloat($('sp-width')?.value || '0');
  const totalHeight = parseFloat($('sp-height')?.value || '0');
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const totalWeight = parseFloat($('sp-weight')?.value || '0');
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const customsVal = parseFloat($('sp-customs-value')?.value || '0');
  const customsDesc = $('sp-customs-description')?.value?.trim() || '';
  const hsCode = $('sp-customs-hs')?.value?.trim() || '';
  const incoterm = $('sp-incoterm')?.value || 'auto';

  const singleHeight = totalHeight > 0 ? (totalHeight / qty) : 0;
  const singleWeight = totalWeight > 0 ? (totalWeight / qty) : 0;

  const formattedHeight = singleHeight ? (Math.round(singleHeight * 100) / 100) : '—';
  const formattedWeight = singleWeight ? (singleWeight >= 10 ? (Math.round(singleWeight * 100) / 100) : (Math.round(singleWeight * 10000) / 10000)) : '—';

  const scalingNote = qty > 1
    ? `<div class="sbp-scale-note" style="margin-top:10px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-ink);line-height:1.45;">ℹ Automatically normalized per copy from total quantity of <strong>${qty}</strong>: single-copy height is <strong>${formattedHeight} ${escapeHtml(dimUnit)}</strong> and weight is <strong>${formattedWeight} ${escapeHtml(weightUnit)}</strong>.</div>`
    : '';

  preview.innerHTML = `
    <div class="sbp-spec-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-field);padding:10px 12px;">
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Dimensions (Per Copy)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${length} × ${width} × ${formattedHeight} ${escapeHtml(dimUnit)}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Weight (Per Copy)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${formattedWeight} ${escapeHtml(weightUnit)}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Customs Value (CAD)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${customsVal ? customsVal.toFixed(2) + ' CAD' : '—'}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">HS Tariff Code</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${escapeHtml(hsCode || '—')}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Default Incoterm</label>
        <span style="font-size:13px;font-weight:600;color:var(--os-ink);">${escapeHtml(incoterm || 'Auto')}</span>
      </div>
      <div class="sbp-spec-item" style="grid-column:1 / -1;display:flex;flex-direction:column;gap:2px;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;margin-top:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Customs Description</label>
        <span style="font-size:13px;color:var(--os-second);font-weight:500;">${escapeHtml(customsDesc || 'Printed books')}</span>
      </div>
    </div>
    ${scalingNote}
  `;
}

/**
 * Confirm and save the current specifications to the selected book record in the catalog.
 */
async function confirmSaveBookPreset() {
  const targetId = $('sbp-target-book')?.value;
  if (!targetId || !BOOKS[targetId]) {
    showToast('Please select a book to save these specifications to', 'warn');
    return;
  }

  const book = BOOKS[targetId];
  const qty = Math.max(1, parseInt($('sp-qty')?.value || '1', 10));
  const length = parseFloat($('sp-length')?.value || '0');
  const width = parseFloat($('sp-width')?.value || '0');
  const totalHeight = parseFloat($('sp-height')?.value || '0');
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const totalWeight = parseFloat($('sp-weight')?.value || '0');
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const customsVal = parseFloat($('sp-customs-value')?.value || '0');
  const customsDesc = $('sp-customs-description')?.value?.trim() || '';
  const hsCode = $('sp-customs-hs')?.value?.trim() || '';
  const incoterm = $('sp-incoterm')?.value || 'auto';

  if (!length || !width || !totalHeight || !totalWeight) {
    showToast('Please specify valid length, width, height, and weight values', 'warn');
    return;
  }

  await saveBookParcel(targetId, {
    length, width, dimUnit, weightUnit, hsCode, customsDesc, customsVal, incoterm,
    height: Math.round((totalHeight / qty) * 100) / 100, weight: Math.round((totalWeight / qty) * 10000) / 10000,
  });

  // Update book preset dropdown selection
  const presetSelect = $('ship-preset-book');
  if (presetSelect) presetSelect.value = targetId;

  closeM('save-book-preset');
  showToast(`✓ Saved shipping preset to ${book.title}`, 'ok');
}

/** Keep what one copy of a book measures and weighs, packed. */
async function saveBookParcel(bookId, { length, width, height: singleHeight, weight: singleWeight, dimUnit = 'cm', weightUnit = 'kg', hsCode = '', customsDesc = '', customsVal = 0, incoterm = '' }) {
  const book = BOOKS[bookId];
  book.shipLength = length;
  book.shipWidth = width;
  book.shipHeight = singleHeight;
  book.shipDimUnit = dimUnit;
  book.shipWeight = singleWeight;
  book.shipWeightUnit = weightUnit;
  if (hsCode) book.shipHsCode = hsCode;
  if (customsDesc) book.shipCustomsDesc = customsDesc;
  if (customsVal) book.shipCustomsVal = customsVal;
  if (incoterm) book.shipIncoterm = incoterm;

  // Update base specifications cache
  shippoBaseSpecs = {
    length,
    width,
    height: singleHeight,
    dim_unit: dimUnit,
    weight: singleWeight,
    weight_unit: weightUnit
  };

  // Sync with Firestore & localStorage
  try {
    await saveCatalogWithDeletions();
    localStorage.setItem('lm-catalog-backup', JSON.stringify(BOOKS));
  } catch (err) {
    console.error('Error saving book preset:', err);
  }
}

function updateShippoBaseSpecsFromInputs() {
  shippoBaseSpecs.length = parseFloat($('sp-length').value) || 0;
  shippoBaseSpecs.width = parseFloat($('sp-width').value) || 0;
  shippoBaseSpecs.dim_unit = $('sp-dim-unit').value;
  shippoBaseSpecs.weight_unit = $('sp-weight-unit').value;

  const qty = Math.max(1, parseInt($('sp-qty').value) || 1);
  const currentHeight = parseFloat($('sp-height').value) || 0;
  const currentWeight = parseFloat($('sp-weight').value) || 0;

  shippoBaseSpecs.height = currentHeight / qty;
  shippoBaseSpecs.weight = currentWeight / qty;
}

/**
 * Restack the box for `qty` copies: height and weight are per-copy figures held
 * in shippoBaseSpecs and multiplied here, so the parcel grows with the order.
 *
 * Split out of onShippoQuantityChange so the automated prefill can set a
 * quantity read off an order without also firing the toast that belongs to a
 * publisher typing in the box themselves.
 */
function scaleShippoSpecsForQty(qty) {
  const copies = Math.max(1, parseInt(qty, 10) || 1);
  const heightInput = $('sp-height');
  const weightInput = $('sp-weight');
  if (heightInput) heightInput.value = parseFloat((shippoBaseSpecs.height * copies).toFixed(2));
  if (weightInput) weightInput.value = parseFloat((shippoBaseSpecs.weight * copies).toFixed(2));
  updateShippoCustomsTotalHint();
  return copies;
}

const WEIGHT_TO_G = { g: 1, kg: 1000, lb: 453.59237, oz: 28.349523125 };

function onShippoWeightUnitChange(selectEl) {
  const newUnit = selectEl?.value || 'kg';
  const prevUnit = selectEl?.dataset?.prevUnit || shippoBaseSpecs.weight_unit || 'kg';
  const input = $('sp-weight');
  if (input && prevUnit !== newUnit && WEIGHT_TO_G[prevUnit] && WEIGHT_TO_G[newUnit]) {
    const val = parseFloat(input.value);
    if (Number.isFinite(val) && val > 0) {
      const converted = (val * WEIGHT_TO_G[prevUnit]) / WEIGHT_TO_G[newUnit];
      input.value = String(parseFloat(converted.toFixed(newUnit === 'g' ? 0 : 2)));
    }
  }
  if (selectEl) selectEl.dataset.prevUnit = newUnit;
  updateShippoBaseSpecsFromInputs();
}

function onShippoDimUnitChange(selectEl) {
  const newUnit = selectEl?.value || 'cm';
  const prevUnit = selectEl?.dataset?.prevUnit || shippoBaseSpecs.dim_unit || 'cm';
  if (prevUnit !== newUnit) {
    const factor = prevUnit === 'cm' && newUnit === 'in' ? 1 / 2.54 : (prevUnit === 'in' && newUnit === 'cm' ? 2.54 : 1);
    for (const id of ['sp-length', 'sp-width', 'sp-height']) {
      const el = $(id);
      const val = parseFloat(el?.value);
      if (el && Number.isFinite(val) && val > 0) {
        el.value = String(parseFloat((val * factor).toFixed(2)));
      }
    }
  }
  if (selectEl) selectEl.dataset.prevUnit = newUnit;
  updateShippoBaseSpecsFromInputs();
}

function onShippoQuantityChange() {
  if (($('sp-qty')?.value || '').trim() === '') return;
  const qty = scaleShippoSpecsForQty($('sp-qty')?.value);
  showToast(`✓ Scaled specs for ${qty} ${qty === 1 ? 'copy' : 'copies'}`);
}

export {
  saveBookParcel,
  recordRecoveredOrder,
  recoveredOrderProblem,
  destinationFilledInCode,
  setAsideLabelFromReview,
  linkPostageToOrder,
  findShippoReceipts,
  _shippoDestMasterList,
  backfillShipping,
  _toggleShippingPanel,
  openLabelModal,
  renderLabelCountryHint,
  updateShippedStatusUI,
  toggleShipped,
  printShippingLabel,
  getShippoTxCost,
  saveShippoLabelLocally,
  ensureShippoLabelSavedLocally,
  fetchShippoTransactionsPageAPI,
  fetchShippoObject,
  fetchShippoContext,
  autoLinkPostageForOrder,
  clearShippingReconciliationList,
  linkShippingExpense,
  openRecoverWebsiteOrder,
  onRecoverWebsiteOrderBookChange,
  saveRecoverWebsiteOrder,
  processShippoTxToExpense,
  importShippoShippingFromApi,
  openShippoLabel,
  getBookPresetSpecs,
  initShippingTab,
  renderCustomShippoDestPicker,
  setShippoDestMenuOpenState,
  toggleShippoDestDropdown,
  setShippoDestCategoryFilter,
  filterShippoDestMenu,
  selectShippoDestCustomItem,
  shipNextOrder,
  applyBigCartelTracking,
  shipQueuedOrder,
  renderBigCartelShipQueue,
  hideQueuedOrder,
  unhideQueuedOrder,
  closeShipQueueCard,
  reopenShipQueueCard,
  toggleShipQueueShowAll,
  toggleShipQueueHidden,
  renderShippingHealthStrip,
  renderShippingWalkthroughSteps,
  onShippoWeightUnitChange,
  onShippoDimUnitChange,
  calculateAllShippingRates,
  clearShippoDestSelection,
  getRecentShippingOrders,
  editShippoApiKey,
  onShippoPreFillDestChange,
  onShippoBookPresetChange,
  applyConfidentShippingLinks,
  linkConfidentShippingMatchesNow,
  openShippingReconciliationFromAlert,
  openPostageAmountEditor,
  discardImportedPostageExpense,
  refreshShippoLabelsIfDue,
  startShippoLabelWatch,
  sweepCanadaPostShipments,
  startCanadaPostSweep,
  sweepShippingEmails,
  startShippingEmailSweep,
  startDeliveryWatch,
  startOrderFollowups,
  openShippingFromUnshippedAlert,
  openShippingPricesFromAlert,
  checkNewPostageLosses,
  checkShippingPrices,
  websiteOrdersForPricing,
  repairInAppCanadaPostExpenses,
  openShippingFromDeliveryAlert,
  reconciliationBacklog,
  applyOrderPrefill,
  applyOrderParcelPlan,
  autoQuoteEnabled,
  setShippoAutoQuote,
  onShippoAutoQuoteToggle,
  renderOrderPrefillSummary,
  scaleShippoSpecsForQty,
  openSaveBookPresetModal,
  confirmSaveBookPreset,
  renderSaveBookPresetPreview,
  resolveBookPresetSpecs,
  followShippedParcels,
  updateShippoBaseSpecsFromInputs,
  onShippoQuantityChange,
  verifyDestinationAddress,
  applyVerifiedAddressCorrections,
  dismissAddressVerification,
  readShippoDestinationAddress,
  renderDestinationVerification,
  fetchShippoAddressVerification,
  selectedOrderShippingPaid,
  rateCoverageTagHtml,
  rateCoverageNoteHtml,
  persistShippingOriginFromForm,
  savedShippingOrigin,
  websiteLedgerRows,
  setLastBoughtLabel,
  nextOrderCardHtml,
  ensureDestinationVerified,
  localPickupOrderNumbers,
  hiddenQueueOrders,
};
