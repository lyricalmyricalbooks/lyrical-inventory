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
import { askScript } from '../data/sheet-script.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { draw } from '../lib/draw.js';
import { HAND_LABEL_ORIENTATION_KEY, buildHandLabelDocument, returnLines, wireHandLabel } from '../lib/hand-label.js';
import { activeBook, BOOK_LIST, BOOKS, getAllStores, getBook, getState, states } from '../core/store.js';
import { _prefersReducedMotion, closeM, openM } from '../lib/modal.js';
import {
  extractBigCartelAddress,
  getBigCartelIncluded,
  getBigCartelOrders,
  refreshBigCartelOrdersIfDue,
} from './bigcartel.js';
import {
  countryIsUnrecognized,
  countryName,
} from '../lib/countries.js';
import { fmtD, roundCents } from '../lib/money.js';
import { bigCartelOrderLines } from '../lib/bigcartel-ledger-gap.js';
import { registerActions, registeredActions } from '../lib/actions.js';
import { storageRead } from '../data/device.js';
import { setOrderShipped } from './shipping-orders.js';
import { loadShippoIncotermPreference, updateShippoCustomsTotalHint } from './customs.js';
import { openChitChatsLabelHandler, recoverChitChatsRecords, requestChitChatsRefundHandler } from './chitchats.js';
import { closeCanadaPostLabelModal, transmitCanadaPostManifestHandler, voidCanadaPostLabelAction } from './canadapost-labels.js';
import { bindRateReadinessWatchers, renderShippoRateReadiness } from './shippo-rates.js';
import { setShippoBaseSpecs } from './parcel-size.js';
import {
  getRecentShippingOrders, recentOrderParcelLines, recentOrderShippingAddress, renderCustomShippoDestPicker, reopenShipQueueCard,
  storeShippingAddress, toggleShipQueueShowAll,
} from './ship-queue.js';
import { autoQuoteEnabled, onShippoPreFillDestChange, renderOrderPrefillSummary, setShippoAutoQuote } from './order-prefill.js';
import {
  bindAddressSuggestions, bindDestinationVerificationWatchers, renderDestinationVerification,
} from './address-check.js';
import {
  populateCountryDatalist, populateCountrySelect, renderShippingHealthStrip, renderShippingWalkthroughSteps, syncShipFolds,
} from './shipping-form.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { addLog } from '../lib/busy-button.js';
import { offerScreens, screens } from '../core/screens.js';
import { persistShippingOriginFromForm, savedShippingOrigin } from './ship-form-values.js';
import { renderPostageMatchWorklist } from './postage-match.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { updateShippingSimulation } from './shipping-prices.js';
import { checkPendingShippoPurchase } from './shippo-labels.js';

// Asked for by their buttons and by other screens through this file, which loads on demand.
export {
  confirmSaveBookPreset, getBookPresetSpecs, onShippoBookPresetChange, onShippoDimUnitChange, onShippoQuantityChange,
  onShippoWeightUnitChange, openSaveBookPresetModal, renderSaveBookPresetPreview, resolveBookPresetSpecs,
  saveBookParcel, scaleShippoSpecsForQty, updateShippoBaseSpecsFromInputs,
} from './parcel-size.js';
export {
  applyConfidentShippingLinks, autoLinkPostageForOrder, clearShippingReconciliationList,
  discardImportedPostageExpense, linkConfidentShippingMatchesNow, linkPostageToOrder, linkShippingExpense,
  onRecoverWebsiteOrderBookChange, openRecoverWebsiteOrder, recordRecoveredOrder, recoveredOrderProblem,
  saveRecoverWebsiteOrder, setAsideLabelFromReview,
} from './postage-links.js';
export {
  applyVerifiedAddressCorrections, destinationFilledInCode, dismissAddressVerification, ensureDestinationVerified,
  fetchShippoAddressVerification, readShippoDestinationAddress, renderDestinationVerification,
  verifyDestinationAddress,
} from './address-check.js';
export {
  ensureShippoLabelSavedLocally, fetchShippoContext, fetchShippoObject, fetchShippoTransactionsPageAPI,
  findShippoReceipts, getShippoTxCost, importShippoShippingFromApi, openPostageAmountEditor,
  openShippingReconciliationFromAlert, openShippoLabel, processShippoTxToExpense, refreshShippoLabelsIfDue,
  saveShippoLabelLocally, startShippoLabelWatch,
} from './postage-import.js';
export {
  _shippoDestMasterList, clearShippoDestSelection, closeShipQueueCard, filterShippoDestMenu, getRecentShippingOrders,
  hiddenQueueOrders, hideQueuedOrder, localPickupOrderNumbers, nextOrderCardHtml, renderBigCartelShipQueue,
  renderCustomShippoDestPicker, reopenShipQueueCard, selectShippoDestCustomItem, setShippoDestCategoryFilter,
  setShippoDestMenuOpenState, shipNextOrder, shipQueuedOrder, toggleShippoDestDropdown, toggleShipQueueHidden,
  toggleShipQueueShowAll, unhideQueuedOrder,
} from './ship-queue.js';
export {
  applyBigCartelTracking, startCanadaPostSweep, startShippingEmailSweep, sweepCanadaPostShipments,
  sweepShippingEmails,
} from './postage-sweeps.js';
export {
  applyOrderParcelPlan, applyOrderPrefill, autoQuoteEnabled, calculateAllShippingRates, onShippoAutoQuoteToggle,
  onShippoPreFillDestChange, renderOrderPrefillSummary, setShippoAutoQuote,
} from './order-prefill.js';
export { followShippedParcels, openShippingFromDeliveryAlert, startDeliveryWatch } from './parcel-watch.js';
export {
  checkNewPostageLosses, openShippingFromUnshippedAlert, openShippingPricesFromAlert, rateCoverageNoteHtml,
  rateCoverageTagHtml, repairInAppCanadaPostExpenses, selectedOrderShippingPaid, startOrderFollowups,
  websiteLedgerRows, websiteOrdersForPricing,
} from './shipping-followups.js';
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
  renderShippoDiagnostics, shippoCustomsNetWeight,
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
  batchDismissShippingAnalysisOrders, closeManualShippoLinkModal, confirmSuggestedShippoLink,
  dismissShippingAnalysisOrder, doManualShippoLink, downloadFilteredShippingLedgerCSV, editPostageCost,
  filterManualShippoLinkRows, markShippingOrderLocalPickup, onInlinePostageChange, onInlineShippingPaidChange,
  openManualShippoLinkModal, renderShippingAnalysisHub, restoreShippingAnalysisOrder, toggleAllShipAnalysisOrders,
  unlinkManualPostage, unlinkManualShippingPaid, unlinkShippoExpense, unmarkShippingOrderLocalPickup,
  updateShipAnalysisBatchActionUI,
} from './shipping-costs.js';
export { renderShippingWalkthroughSteps, setLastBoughtLabel } from './shipping-form.js';
export { persistShippingOriginFromForm, savedShippingOrigin } from './ship-form-values.js';
export { getWeightInKg, getWeightInLbs, parseCarrierInfo } from '../lib/postage-facts.js';
export { findOrderAcrossBooks } from '../core/order-lookup.js';
export {
  changeShipAnalysisPage, clearAllShipAnalysisFilters, onShipAnalysisBookFilterChange, onShipAnalysisSearch,
  setShipAnalysisMarginFilter, toggleShipAnalysisCarrierFilter, toggleShipAnalysisRegionFilter,
  toggleShipAnalysisWeightFilter,
} from './shipping-filters.js';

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
      parsed = await askScript(sheetsUrl, 'scanGmail', { daysBack });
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
  // Fills in what one book's orders are missing. `ok: false` leaves a book with nothing to add as it was.
  const fillBook = (st) => {
    const before = updated;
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
          if (!st.chStats.Website) st.chStats.Website = { txns: 0, units: 0, revenue: 0 };
          st.chStats.Website.revenue = roundCents((Number(st.chStats.Website.revenue) || 0) + delta);
          h.price = netPrice;
          changed = true;
        }
      }
      if (changed) {
        updated++;
      } else {
        stillMissing++;
      }
    }
    return { ok: updated > before };
  };
  await Promise.all(Object.keys(states).filter(bookId => Array.isArray(states[bookId]?.hist))
    .map(bookId => changeBook(bookId, 'Shipping details filled in from email', fillBook).saved));
  screens.renderHist();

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
    draw(status, `✓ Shipped${h.shippedDate ? ' on ' + fmtD(h.shippedDate) : ''}`);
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
  changeBook(activeBook, 'Address typed for a label', () => Object.assign(h, {
    shipName: $('sl-name').value.trim(),
    shipEmail: $('sl-email').value.trim(),
    shipAddr1: $('sl-addr1').value.trim(),
    shipAddr2: $('sl-addr2').value.trim(),
    shipCity: $('sl-city').value.trim(),
    shipProvince: $('sl-province').value.trim(),
    shipPostal: $('sl-postal').value.trim(),
    shipCountry: countryName($('sl-country').value.trim()),
  }));

  const origin = savedShippingOrigin();
  const fallbackFrom = [origin.name || 'Sender', origin.street1 || '', [origin.city, origin.state, origin.zip].filter(Boolean).join(' '), origin.country || 'Canada'].filter(Boolean);
  let orientation = 'portrait';
  orientation = storageRead(HAND_LABEL_ORIENTATION_KEY) || 'portrait';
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

  if (h.shipped) screens.renderHist(); else setOrderShipped(activeBook, h, true);

  win.document.write(doc);
  win.document.close();
  wireHandLabel(win);
  win.focus();
  closeM('shipping-label');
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
  exposeShippingActions();

  // Populate pre-fill dropdowns
  const bcGroup = $('ship-prefill-bc-group');
  const storesGroup = $('ship-prefill-stores-group');
  const ordersGroup = $('ship-prefill-orders-group');

  fillOrderPicker(bcGroup, storesGroup, ordersGroup);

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
  setShippoBaseSpecs({
    length: parseFloat($('sp-length').value) || 25,
    width: parseFloat($('sp-width').value) || 20,
    height: parseFloat($('sp-height').value) || 2.5,
    dim_unit: $('sp-dim-unit').value || 'cm',
    weight: parseFloat($('sp-weight').value) || 0.5,
    weight_unit: $('sp-weight-unit').value || 'kg'
  });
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

/** What the buttons on the page may call. */
function exposeShippingActions() {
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
      'ship.copyDeclaration': (el) => {
        navigator.clipboard.writeText(el.dataset.declaration);
        showToast('✓ Copied Declaration ID');
      },
      'ship.closeNext': (el) => el.closest('.cp-next-order').remove(),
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
}

/** The orders and stores a parcel can be for. */
function fillOrderPicker(bcGroup, storesGroup, ordersGroup) {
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
}

// The Shippo key is typed once, in Settings › Shipping, which the Tax Centre's
// postage import reads too. This screen only shows whether it is there.
function editShippoApiKey() {
  window.openSettingsSection?.('shipping', 'tc-shippo-key');
}

export {
  backfillShipping,
  _toggleShippingPanel,
  openLabelModal,
  renderLabelCountryHint,
  updateShippedStatusUI,
  toggleShipped,
  printShippingLabel,
  initShippingTab,
  editShippoApiKey,
};

// What other files may ask of these screens once they are loaded (see core/screens.js).
offerScreens({
  closeCanadaPostLabelModal, voidCanadaPostLabelAction, requestChitChatsRefundHandler, onShippoPreFillDestChange,
  renderOrderPrefillSummary, renderPostageMatchWorklist, renderCustomShippoDestPicker, renderShippingAnalysisHub,
  renderShippingWalkthroughSteps, updateShippingSimulation, checkPendingShippoPurchase, renderShippoRateReadiness,
});
