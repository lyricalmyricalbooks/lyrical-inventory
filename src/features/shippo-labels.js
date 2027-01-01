// Buying a label through Shippo and recording it on the order and in expenses.
// Buying spends real money: one purchase at a time, and never a second label
// for an order without asking.
import { states } from '../core/store.js';
import { allOrderHistory } from './batch-shipping.js';
import { renderExpenses } from './book-expenses.js';
import { readShippoCustomsValue, resolveShippoIncoterm } from './customs.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { getShippingReconciliationOrders } from './shipping-orders.js';
import { ensureDestinationVerified } from './address-check.js';
import { saveShippoLabelLocally } from './postage-import.js';
import { nextOrderCardHtml } from './ship-queue.js';
import { checkNewPostageLosses } from './shipping-followups.js';
import { renderShippingWalkthroughSteps, setLastBoughtLabel } from './shipping-form.js';
import { shippingFormFingerprint } from './shippo-rates.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { isDeliverable } from '../lib/address-verification.js';
import { describeExistingLabel, findExistingLabel, websiteLabelWords } from '../lib/carriers/label-duplicate-guard.js';
import {
  clearPendingShippo, describePendingShippoTx, findMatchingShippoTransaction, findPendingShippoBlock,
  isAmbiguousShippoError, notePendingShippo,
} from '../lib/carriers/shippo-recovery.js';
import { shippoCarrierToken, shippoQuoteProblem } from '../lib/carriers/shippo-rules.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { normalizeTrackingNumber, trackingUrlFor } from '../lib/postage-matching.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import { findOrderInAnyBook } from '../lib/ship-queue.js';
import { enrichShippoExpense, normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { isShippoTestKey } from '../lib/website-link.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache, fetchHistoricalRate, fetchLiveRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { normalizeCountryCode } from '../lib/countries.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';
import { renderHist } from './history-page.js';

// Shippo weighs a customs line as quantity x net_weight and rejects the whole
// shipment with "Combined weight of all Customs Items on the Customs
// Declaration cannot be larger than the Parcel Weight" when that product is
// over the parcel's own weight. net_weight is therefore PER COPY, not the line
// total, so it is the parcel weight split across the copies in the box.
//
// The split is rounded DOWN to the two decimals Shippo stores. Rounding to
// nearest would let the rounded-up copies push the total back over the parcel
// weight (1.00 lb over 8 copies rounds 0.125 up to 0.13, and 8 x 0.13 = 1.04),
// which is the same 400 error by another route.
function shippoCustomsNetWeight(parcelWeight, quantity) {
  const weight = Math.max(0.01, parseFloat(parcelWeight) || 0.01);
  const qty = Math.max(1, parseInt(quantity, 10) || 1);
  const perUnit = Math.floor((weight / qty) * 100) / 100;
  // 0.01 is Shippo's smallest accepted net weight. Hitting this floor means the
  // parcel weight is too low to cover the copies inside it; the rate form warns
  // about that before we get here, so the declaration stays valid-shaped.
  return Math.max(0.01, perUnit).toFixed(2);
}

function buildShippoCustomsDeclaration({ sfName, sfCountryCode, stCountryCode, spWeight, spWeightUnit }) {
  const quantity = Math.max(1, parseInt($('sp-qty')?.value, 10) || 1);
  const description = readShippoCustomsValue('sp-customs-description', 'Printed books');
  // sp-customs-value is the value of a single copy; Shippo's items[].value_amount
  // is the line total (quantity x per-unit), while net_weight is per copy.
  const unitValue = Math.max(0.01, parseFloat(readShippoCustomsValue('sp-customs-value', '25')) || 25);
  const hsCode = readShippoCustomsValue('sp-customs-hs', '490199');
  const originCountry = normalizeCountryCode(sfCountryCode) || 'CA';

  return {
    certify: true,
    certify_signer: sfName,
    contents_type: 'MERCHANDISE',
    contents_explanation: 'Printed books',
    non_delivery_option: 'RETURN',
    incoterm: resolveShippoIncoterm(stCountryCode),
    eel_pfc: 'NOEEI_30_37_a',
    items: [{
      description,
      quantity,
      net_weight: shippoCustomsNetWeight(spWeight, quantity),
      mass_unit: spWeightUnit,
      value_amount: (unitValue * quantity).toFixed(2),
      value_currency: 'CAD',
      origin_country: originCountry,
      tariff_number: hsCode
    }]
  };
}

const SHIPPO_IGNORED_KEYS = new Set(['text', 'message', 'detail', 'error', 'source', 'carrier', 'provider', 'code']);

function collectShippoMessages(value, prefix = '') {
  const messages = [];
  if (!value) return messages;
  if (typeof value === 'string') return [prefix ? `${prefix}: ${value}` : value];

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const label = prefix && typeof item !== 'string' ? `${prefix} ${i + 1}` : prefix;
      messages.push(...collectShippoMessages(item, label));
    }
    return messages;
  }

  if (typeof value === 'object') {
    const direct = value.text || value.message || value.detail || value.error;
    if (direct && typeof direct !== 'object') {
      const source = value.source || value.carrier || value.provider || value.code || prefix;
      messages.push(source ? `${source}: ${direct}` : String(direct));
    }
    for (const [key, item] of Object.entries(value)) {
      if (SHIPPO_IGNORED_KEYS.has(key)) continue;
      messages.push(...collectShippoMessages(item, prefix ? `${prefix}.${key}` : key));
    }
  }
  return messages;
}

function renderShippoDiagnostics(data, fallbackMessage) {
  const rawMessages = [];
  if (data) {
    rawMessages.push(...collectShippoMessages(data.messages, 'message'));
    rawMessages.push(...collectShippoMessages(data.object_messages, 'message'));
    if (data.address_from) {
      rawMessages.push(...collectShippoMessages(data.address_from.messages, 'origin'));
    }
    if (data.address_to) {
      rawMessages.push(...collectShippoMessages(data.address_to.messages, 'destination'));
    }
    if (data.parcels && Array.isArray(data.parcels)) {
      const parcelMessages = data.parcels.map(p => p?.messages).filter(Boolean);
      rawMessages.push(...collectShippoMessages(parcelMessages, 'parcel'));
    }
  }

  const uniqueMessages = Array.from(new Set(rawMessages.filter(Boolean)));

  let detailsHtml = '';
  if (uniqueMessages.length > 0) {
    let listItemsHtml = '';
    for (let i = 0; i < Math.min(uniqueMessages.length, 8); i++) {
      listItemsHtml += `<li>${escapeHtml(uniqueMessages[i])}</li>`;
    }
    detailsHtml = `<ul style="margin:12px 0 0; padding-left:18px; text-align:left; line-height:1.55;">${listItemsHtml}</ul>`;
  } else {
    detailsHtml = `<div style="margin-top:12px; font-size:13px; line-height:1.55;">${escapeHtml(fallbackMessage)}</div>`;
  }

  return `
    <div style="text-align:center; padding:3rem 1rem; color:var(--os-muted);">
      <div style="font-size:32px; margin-bottom:12px;">⚠️</div>
      <div>No rates were returned by Shippo.</div>
      ${detailsHtml}
      <div style="margin-top:12px; font-size:13px; line-height:1.55; color:var(--os-muted);">The API key was accepted because Shippo created a shipment response; this usually points to address validation, unsupported origin/destination service, package specs, or missing/enabled carrier accounts rather than a bad key.</div>
    </div>`;
}

/**
 * Asks before buying a second label for an order that already has one.
 * Resolves true when the purchase should go ahead.
 */
async function confirmNoExistingLabel(orderNumber) {
  // Every book, not just the open one: a website order for another book, or
  // one the website already shipped, must be caught too.
  const found = findExistingLabel(orderNumber, {
    hist: allOrderHistory(),
    expenses: TAX_CENTER.businessExpenses || [],
  });
  if (!found) return true;
  return confirmDialog(
    found.fromWebsite
      ? `Order ${normalizeShippingOrderNumber(orderNumber)}: ${websiteLabelWords(found)} It also charges you again.`
      : `Order ${normalizeShippingOrderNumber(orderNumber)} already has a shipping label. `
        + 'Buying another charges you again for the same parcel.',
    {
      title: 'This order already has a label',
      details: describeExistingLabel(found),
      okLabel: 'Buy another anyway',
      cancelLabel: 'Go back',
      danger: true,
    },
  );
}

let _shippoPurchaseInFlight = false;

// The form as it was when the Shippo rates on screen were quoted, and when.
let _shippoRatesQuote = null;
const setShippoRatesQuote = (quote) => { _shippoRatesQuote = quote; };

/** The Shippo-only label options (signature, insurance, return) as picked on the form. */
function readShippoLabelOptions() {
  return {
    signature: !!$('so-signature')?.checked,
    isReturn: !!$('so-return')?.checked,
    insureAmount: parseFloat($('so-insure')?.value) || 0,
    content: ($('sp-customs-description')?.value || '').trim() || 'Printed books',
  };
}

/**
 * The shipping form plus the Shippo-only options. Kept apart from the shared
 * fingerprint so ticking a Shippo option never makes Canada Post or Chit Chats
 * prices look out of date.
 */
function shippoQuoteFingerprint() {
  const o = readShippoLabelOptions();
  return JSON.stringify([shippingFormFingerprint(), o.signature, o.isReturn, o.insureAmount]);
}

/**
 * True when the Shippo rates on screen can still be bought. A rate is Shippo's
 * price for the exact addresses and parcel it was asked about, so once the form
 * changes (or a week passes and Shippo expires it) the shown prices are cleared
 * and the publisher is asked for a fresh quote instead of buying the old one.
 */
function shippoQuoteStillGood() {
  const problem = shippoQuoteProblem(_shippoRatesQuote, { fingerprint: shippoQuoteFingerprint() });
  if (!problem) return true;
  _shippoRatesQuote = null;
  const list = $('ship-results-list');
  if (list) { list.innerHTML = ''; list.style.display = 'none'; }
  const placeholder = $('ship-results-placeholder');
  if (placeholder) placeholder.style.display = 'flex';
  showToast(problem === 'expired'
    ? '⚠ Those Shippo prices have expired. Get fresh rates before buying.'
    : '⚠ The address or parcel changed since these prices. Get fresh Shippo rates before buying.', 'warn', 6000);
  return false;
}

async function buyShippoLabel(rateId, provider, serviceName, amount, currency) {
  if (_shippoPurchaseInFlight) {
    showToast('A label purchase is already running — give it a moment', 'warn');
    return;
  }
  _shippoPurchaseInFlight = true;
  try {
    await buyShippoLabelOnce(rateId, provider, serviceName, amount, currency);
  } finally {
    _shippoPurchaseInFlight = false;
  }
}

function openUnifiedPostPurchaseLabel(url) {
  if (!url) {
    showToast('No label URL returned for this shipment', 'warn');
    return;
  }
  const win = window.open(url, '_blank', 'noopener');
  if (!win) {
    showToast('Your browser blocked the label pop-up — use the Download / Open button on the confirmation card.', 'warn', 7000);
  }
}

function renderUnifiedPostPurchasePanel({
  carrier = 'shippo',
  trackingNumber = '',
  labelUrl = '',
  shipmentId = '',
  amount = 0,
  currency = 'CAD',
  orderNumber = '',
  isTest = false,
  provider = '',
  serviceName = '',
  isReturn = false
} = {}) {
  const host = $('ship-post-purchase-panel');
  if (!host) return;
  setLastBoughtLabel({ carrier, trackingNumber, labelUrl, shipmentId, orderNumber });
  renderShippingWalkthroughSteps();

  const carrierTitle = carrier === 'chitchats' ? 'Chit Chats' : (provider || 'Shippo');
  const cleanTrack = String(trackingNumber || '').trim();
  const trackUrl = trackingUrlFor(cleanTrack, carrier === 'chitchats' ? 'Chit Chats' : provider);
  const priceText = Number(amount) > 0 ? `${Number(amount).toFixed(2)} ${escapeHtml(currency || 'CAD')}` : '';

  const openBtnHtml = carrier === 'chitchats'
    ? `<button class="btn gold sm" type="button" data-action="ship.openChitChatsLabel" data-shipment-id="${escapeHtml(shipmentId)}"><span aria-hidden="true">🖨️</span> Open &amp; Download PDF</button>`
    : (labelUrl
      ? `<a class="btn gold sm" href="${escapeHtml(labelUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;"><span aria-hidden="true">🖨️</span> Open &amp; Print Label</a>`
      : '');

  host.style.display = 'block';
  host.innerHTML = `
    <div class="ship-bought-card ${isTest ? 'is-test' : 'is-live'}">
      <div class="ship-bought-head">
        <div>
          <div class="ship-bought-title">
            ${isTest ? `Test ${escapeHtml(carrierTitle)} label created` : `${isReturn ? 'Return label' : 'Label'} purchased (${escapeHtml(carrierTitle)})`}
          </div>
          <div class="ship-bought-meta">
            ${serviceName ? `${escapeHtml(serviceName)} · ` : ''}Tracking: <strong class="tnum ship-bought-track">${escapeHtml(cleanTrack || '—')}</strong>${priceText ? ` · <span class="tnum">${priceText}</span>` : ''}
          </div>
        </div>
        <div class="ship-bought-actions">
          ${openBtnHtml}
          ${cleanTrack ? `<button class="btn sm tag" type="button" data-action="ship.copyTracking" data-tracking="${escapeHtml(cleanTrack)}">📋 Copy Tracking</button>` : ''}
          ${trackUrl ? `<a class="btn sm tag" href="${escapeHtml(trackUrl)}" target="_blank" rel="noopener noreferrer">🔍 Track</a>` : ''}
          <button class="card-x" type="button" data-action="ship.dismissPostPurchase" aria-label="Dismiss">✕</button>
        </div>
      </div>
      ${orderNumber ? `<p class="ship-bought-note">Order <strong>${escapeHtml(orderNumber)}</strong> marked shipped locally. Remember to paste the tracking number in Big Cartel if you notify buyers there.</p>` : ''}
      ${nextOrderCardHtml(orderNumber)}
    </div>
  `;
}

async function buyShippoLabelOnce(rateId, provider, serviceName, amount, currency) {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }
  const prefilledOrder = $('ship-prefill-dest')?.dataset.orderNumber || $('sp-order-num')?.value || '';
  const blocked = findPendingShippoBlock(TAX_CENTER.settings, prefilledOrder);
  if (blocked) {
    showToast(describePendingShippoTx(blocked), 'warn', 8000);
    return;
  }
  if (!shippoQuoteStillGood()) return;

  const { record: verification, error: verifyError } = await ensureDestinationVerified();
  if (verifyError) {
    const proceed = await confirmDialog(
      `Shippo could not check this address, so it has not been confirmed as real.\n\n${verifyError.message}\n\nBuy the label anyway?`,
      { title: 'Address not checked', okLabel: 'Buy anyway', cancelLabel: 'Go back' },
    );
    if (!proceed) return;
  }
  if (verification?.result && !isDeliverable(verification.result)) {
    const reason = verification.result.reasons[0]?.description || 'Shippo could not find this address.';
    const overridden = await confirmDialog(
      `Shippo says this destination is undeliverable.\n\n${reason}\n\nBuy the label anyway?`,
      { title: 'Undeliverable address', okLabel: 'Buy anyway', cancelLabel: 'Go back', danger: true },
    );
    if (!overridden) return;
  }

  const isReturn = !!_shippoRatesQuote?.isReturn;
  if (!isReturn && prefilledOrder && !(await confirmNoExistingLabel(prefilledOrder))) return;

  const isTest = isShippoTestKey(shippoKey);
  const kind = isReturn ? 'return label (customer → you)' : 'shipping label';
  const details = [
    ['Mode', isTest ? 'TEST KEY (no real postage billed)' : 'LIVE ACCOUNT (charges real money)'],
    ['Carrier', `${provider} · ${serviceName}`],
    ['Cost', `${Number(amount).toFixed(2)} ${currency}`],
  ];
  if (prefilledOrder) details.push(['Order', prefilledOrder]);

  const confirmed = await confirmDialog(
    isTest
      ? `This uses your Shippo TEST key for a ${kind}. No real postage is billed.`
      : `Confirm purchasing this ${kind}? This charges your live Shippo account.`,
    {
      title: isReturn ? 'Purchase Return Label' : 'Purchase Shipping Label',
      details,
      okLabel: isTest ? 'Create Test Label' : 'Purchase Label',
      cancelLabel: 'Cancel'
    }
  );
  if (!confirmed) return;
  if (!shippoQuoteStillGood()) return;

  showToast('⚡ Purchasing label from Shippo...');

  try {
    const { labelUrl, trackingNumber, transactionId } = await purchaseShippoRate({
      rateId, provider, serviceName, amount, currency,
      orderNumber: prefilledOrder,
      isReturn,
    });
    renderUnifiedPostPurchasePanel({
      carrier: 'shippo',
      trackingNumber,
      labelUrl,
      shipmentId: transactionId,
      amount,
      currency,
      orderNumber: prefilledOrder,
      isTest,
      provider,
      serviceName,
      isReturn
    });
    openUnifiedPostPurchaseLabel(labelUrl);
    showToast(`✓ ${isReturn ? 'Return label' : 'Label'} purchased! Tracking: ${trackingNumber || 'N/A'}`, 'ok', 6000);
  } catch (err) {
    console.error('Failed to buy Shippo label:', err);
    showToast(`❌ Purchase failed: ${err.message}`, 'err');
  }
}

/** The order history entry for an order number, in whichever book it was sold. */
function findOrderAcrossBooks(orderNumber) {
  const wanted = normalizeShippingOrderNumber(orderNumber);
  if (!wanted) return null;
  // A live copy of the order wins over a voided one, so a label, refund or
  // void lands on the sale that still counts. A voided copy is the fallback.
  const live = findOrderInAnyBook(states, wanted, normalizeShippingOrderNumber);
  if (live) return live;
  for (const [bookId, state] of Object.entries(states)) {
    const entry = (state?.hist || []).find(h => normalizeShippingOrderNumber(h?.num) === wanted);
    if (entry) return { bookId, entry };
  }
  return null;
}

/**
 * Buys one Shippo rate and records it: marks the order shipped, logs the
 * postage expense, links it to the order. No prompts — every caller confirms
 * with the publisher first. Throws when Shippo does not sell the label.
 */
async function purchaseShippoRate({ rateId, provider, serviceName, amount, currency, orderNumber = '', labelFileType = '', isReturn = false }) {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) throw new Error('No Shippo API key saved.');

  const blocked = findPendingShippoBlock(TAX_CENTER.settings, orderNumber);
  if (blocked) {
    throw new Error(describePendingShippoTx(blocked));
  }

  // Record durable intent BEFORE sending money-spending POST so a timeout or
  // dropped tab forces a lookup before another purchase can be attempted.
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  const intent = {
    objectId: '',
    status: 'pending',
    orderNumber: normalizeShippingOrderNumber(orderNumber),
    rateId,
    provider: provider || '',
    serviceName: serviceName || '',
    amount: Number(amount) || 0,
    currency: String(currency || 'CAD').toUpperCase(),
    isReturn: !!isReturn,
    at: new Date().toISOString(),
  };
  notePendingShippo(TAX_CENTER.settings, intent);
  await saveTaxCenter().catch(e => console.warn('Shippo pending intent save failed', e));

  const txSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(30000)
    : undefined;
  let resp;
  try {
    resp = await fetch('https://api.goshippo.com/transactions/', {
      method: 'POST',
      headers: {
        'Authorization': `ShippoToken ${shippoKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ rate: rateId, async: false, ...(labelFileType ? { label_file_type: labelFileType } : {}) }),
      ...(txSignal ? { signal: txSignal } : {})
    });
  } catch (err) {
    notePendingShippo(TAX_CENTER.settings, { ...intent, status: 'unknown', error: String(err?.message || err) });
    await saveTaxCenter().catch(() => {});
    throw new Error(`${describePendingShippoTx(intent)} (${err?.message || 'network interrupted'})`);
  }

  if (!resp.ok) {
    const err = await resp.json().catch(() => null);
    const httpErr = Object.assign(new Error(err ? JSON.stringify(err) : `API Error ${resp.status}`), { status: resp.status });
    if (isAmbiguousShippoError(httpErr)) {
      notePendingShippo(TAX_CENTER.settings, { ...intent, status: 'unknown', error: httpErr.message });
      await saveTaxCenter().catch(() => {});
      throw new Error(`${describePendingShippoTx(intent)} (${httpErr.message})`);
    }
    clearPendingShippo(TAX_CENTER.settings, intent);
    await saveTaxCenter().catch(() => {});
    throw httpErr;
  }

  let data = await resp.json();
  if (data.object_id) {
    notePendingShippo(TAX_CENTER.settings, { ...intent, objectId: data.object_id, status: data.status || 'pending' });
    await saveTaxCenter().catch(() => {});
  }
  if ((data.status === 'QUEUED' || data.status === 'WAITING') && data.object_id) {
    for (let poll = 0; poll < 5; poll++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      const pollResp = await fetch(`https://api.goshippo.com/transactions/${encodeURIComponent(data.object_id)}`, {
        headers: { 'Authorization': `ShippoToken ${shippoKey}` },
        ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(15000) } : {})
      });
      if (pollResp.ok) {
        data = await pollResp.json();
        if (data.status !== 'QUEUED' && data.status !== 'WAITING') break;
      }
    }
  }
  if (data.status === 'QUEUED' || data.status === 'WAITING') {
    notePendingShippo(TAX_CENTER.settings, { ...intent, objectId: data.object_id || intent.objectId, status: 'pending' });
    await saveTaxCenter().catch(() => {});
    throw new Error(`Shippo is still processing this label (transaction ${data.object_id || 'pending'}). Check the existing shipment before buying again so you aren't charged twice.`);
  }
  if (data.status !== 'SUCCESS') {
    clearPendingShippo(TAX_CENTER.settings, intent);
    await saveTaxCenter().catch(() => {});
    const msgs = (data.messages || []).map(m => m.text).join('; ') || 'Transaction failed.';
    throw new Error(`Shippo returned status ${data.status}: ${msgs}`);
  }

  const recorded = await recordShippoTransactionResult({
    data, provider, serviceName, amount, currency, orderNumber, isReturn, shippoKey,
  });
  clearPendingShippo(TAX_CENTER.settings, intent);
  await saveTaxCenter().catch(e => console.warn('Shippo pending clear failed', e));
  return recorded;
}

/** Asks Shippo what became of the unfinished purchase in the way of `orderNumber`. */
async function checkPendingShippoPurchase(orderNumber = '') {
  const pending = findPendingShippoBlock(TAX_CENTER.settings, orderNumber);
  if (!pending) {
    showToast('No unconfirmed Shippo purchase to check.', 'ok');
    return { status: 'clear' };
  }
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) throw new Error('No Shippo API key saved.');
  const headers = { 'Authorization': `ShippoToken ${shippoKey}` };
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(15000)
    : undefined;

  let tx = null;
  if (pending.objectId) {
    const resp = await fetch(`https://api.goshippo.com/transactions/${encodeURIComponent(pending.objectId)}`, {
      headers,
      ...(signal ? { signal } : {}),
    });
    if (!resp.ok) {
      if (resp.status === 404) tx = null;
      else throw new Error(`Could not verify Shippo transaction ${pending.objectId} (HTTP ${resp.status}).`);
    } else {
      tx = await resp.json();
    }
  } else {
    const query = pending.rateId ? `?rate=${encodeURIComponent(pending.rateId)}&results=25` : '?results=25';
    const resp = await fetch(`https://api.goshippo.com/transactions/${query}`, {
      headers,
      ...(signal ? { signal } : {}),
    });
    if (!resp.ok) throw new Error(`Could not look up recent Shippo transactions (HTTP ${resp.status}).`);
    const body = await resp.json();
    const list = Array.isArray(body?.results) ? body.results : (Array.isArray(body) ? body : []);
    tx = findMatchingShippoTransaction(list, pending);
  }

  if (!tx) {
    clearPendingShippo(TAX_CENTER.settings, pending);
    await saveTaxCenter().catch(() => {});
    showToast('Checked Shippo: no matching label was created. You can try buying again.', 'ok', 6000);
    return { status: 'not_found' };
  }
  if (tx.status === 'QUEUED' || tx.status === 'WAITING') {
    notePendingShippo(TAX_CENTER.settings, { ...pending, objectId: tx.object_id || pending.objectId, status: 'pending' });
    await saveTaxCenter().catch(() => {});
    showToast(`Shippo transaction ${tx.object_id || ''} is still processing. Check again shortly before buying another label.`, 'warn', 7000);
    return { status: 'pending', transactionId: tx.object_id || '' };
  }
  if (tx.status !== 'SUCCESS') {
    clearPendingShippo(TAX_CENTER.settings, pending);
    await saveTaxCenter().catch(() => {});
    const msgs = (tx.messages || []).map(m => m.text).join('; ') || tx.status;
    showToast(`Checked Shippo: previous attempt did not complete (${msgs}). You can try buying again.`, 'warn', 7000);
    return { status: 'failed', reason: msgs };
  }

  const recorded = await recordShippoTransactionResult({
    data: tx,
    provider: pending.provider || '',
    serviceName: pending.serviceName || '',
    amount: pending.amount,
    currency: pending.currency || 'CAD',
    orderNumber: pending.orderNumber || '',
    isReturn: !!pending.isReturn,
    shippoKey,
  });
  clearPendingShippo(TAX_CENTER.settings, pending);
  await saveTaxCenter().catch(e => console.warn('Shippo pending clear failed', e));
  renderUnifiedPostPurchasePanel({
    carrier: 'shippo',
    trackingNumber: recorded.trackingNumber,
    labelUrl: recorded.labelUrl,
    shipmentId: recorded.transactionId,
    amount: pending.amount,
    currency: pending.currency || 'CAD',
    orderNumber: pending.orderNumber || '',
    isTest: isShippoTestKey(shippoKey),
    provider: pending.provider || '',
    serviceName: pending.serviceName || '',
    isReturn: !!pending.isReturn,
  });
  showToast(`✓ Found existing Shippo label (${recorded.trackingNumber || recorded.transactionId}). Saved without buying a duplicate.`, 'ok', 7000);
  return { status: 'resolved', ...recorded };
}

async function recordShippoTransactionResult({ data, provider, serviceName, amount, currency, orderNumber = '', isReturn = false, shippoKey }) {
  const labelUrl = data.label_url;
  const trackingNumber = data.tracking_number;
  const transactionId = data.object_id;

  // Auto-mark the order as Shipped, in every book that sold an item on it.
  const selectedOrderNumber = normalizeShippingOrderNumber(orderNumber);
  const matchingOrders = [];
  if (selectedOrderNumber) {
    for (const [bookId, st] of Object.entries(states)) {
      for (const entry of (st?.hist || [])) {
        if (!entry?.voided && normalizeShippingOrderNumber(entry?.num) === selectedOrderNumber) {
          matchingOrders.push({ bookId, entry });
        }
      }
    }
  }
  if (matchingOrders.length && isReturn) {
    const touched = new Set();
    for (const { bookId, entry } of matchingOrders) {
      entry.returnTrackingNumber = trackingNumber || '';
      entry.returnLabelDate = today();
      if (shippoCarrierToken(provider)) entry.returnCarrier = shippoCarrierToken(provider);
      touched.add(bookId);
    }
    await Promise.all([...touched].map(bookId => saveState(bookId).catch(e => console.warn('Shippo return saveState failed', bookId, e))));
    renderHist();
  } else if (matchingOrders.length) {
    const touched = new Set();
    for (const { bookId, entry } of matchingOrders) {
      entry.shipped = true;
      entry.shippedDate = today();
      entry.trackingNumber = trackingNumber || '';
      if (shippoCarrierToken(provider)) entry.shippoCarrier = shippoCarrierToken(provider);
      if (isShippoTestKey(shippoKey)) entry.trackingSimulated = true;
      else delete entry.trackingSimulated;
      touched.add(bookId);
    }
    await Promise.all([...touched].map(bookId => saveState(bookId).catch(e => console.warn('Shippo saveState failed', bookId, e))));
    renderHist();
    if (String(currency || '').toUpperCase() === 'CAD') {
      checkNewPostageLosses({ justBought: { num: selectedOrderNumber, postage: Number(amount) || 0 } });
    }
  }
  // Auto-log as expense. This has to land in TAX_CENTER.businessExpenses with
  // the same shape processShippoTxToExpense produces: that is the only ledger
  // the shipping P&L, carrier scorecard and reconciliation worklist read, and
  // it is also what the Shippo API import dedupes against by `ref`. Writing
  // to the per-book state.expenses instead left every in-app purchase
  // invisible to the analysis hub until a later import re-added it as a
  // second, duplicate line for the same transaction.
  const ref = 'shippo:' + transactionId;
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  const alreadyLogged = TAX_CENTER.businessExpenses.some(e => String(e?.ref || '') === ref);

  if (!alreadyLogged) {
    const purchaseCurrency = String(currency || 'CAD').toUpperCase();
    const purchaseAmount = Number(amount);
    const date = today();

    let fxRate = purchaseCurrency === 'CAD' ? 1 : 0;
    if (purchaseCurrency !== 'CAD') {
      try { fxRate = (await fetchHistoricalRate(purchaseCurrency, 'CAD', date))?.rate || 0; } catch (_) { /* continue */ }
      if (!fxRate) {
        try { fxRate = (await fetchLiveRate(purchaseCurrency, 'CAD'))?.rate || 0; } catch (_) { /* continue */ }
      }
      if (!fxRate) fxRate = _fxRateCache[`${purchaseCurrency}_CAD`] || 0;
    }
    const fxMissing = !fxRate;

    const localReceipt = labelUrl
      ? await saveShippoLabelLocally(labelUrl, transactionId, {
        date,
        vendor: 'Shippo',
        desc: `Shippo label${trackingNumber ? ` #${trackingNumber}` : ''}`,
        cat: 'Shipping & Postage',
        amount: purchaseAmount,
        currency: purchaseCurrency,
      })
      : null;
    const labelRef = localReceipt || labelUrl;

    const expense = {
      id: Date.now(),
      // The "Shippo shipping label" prefix is what the carrier scorecard and
      // postage matching read, so a return says so at the end instead.
      desc: `Shippo shipping label${trackingNumber ? ` #${trackingNumber}` : ''} — ${provider} ${serviceName}${isReturn ? ' (return)' : ''}`,
      cat: 'Shipping & Postage',
      currency: purchaseCurrency,
      amount: purchaseAmount,
      origCurrency: purchaseCurrency,
      origAmount: purchaseAmount,
      fxRate: fxMissing ? null : fxRate,
      baseAmount: fxMissing ? null : roundCents(purchaseAmount * fxRate),
      fxMissing,
      date,
      ref,
      receipt: labelRef,
      supportingFiles: labelRef ? [labelRef] : [],
      ...(localReceipt && isOurCloudReceipt(localReceipt) ? { receiptCloudAt: new Date().toISOString() } : {}),
      labelCreatedAt: data.object_created || new Date().toISOString(),
      trackingNumber: normalizeTrackingNumber(trackingNumber),
      trackingUrl: data.tracking_url_provider || '',
      ...(shippoCarrierToken(provider) ? { shippoCarrier: shippoCarrierToken(provider) } : {}),
      trip: '',
    };

    // Reconcile against the order right here rather than waiting for the next
    // API import to link it. The transaction echoes the shipment metadata,
    // but the picker's own order number is the authoritative source, so pass
    // it through as the shipment metadata enrichShippoExpense reads.
    const shipmentContext = selectedOrderNumber ? { metadata: `order_number:${selectedOrderNumber}` } : {};
    TAX_CENTER.businessExpenses.unshift(
      enrichShippoExpense(expense, data, shipmentContext, {}, getShippingReconciliationOrders()),
    );
    TAX_CENTER.settings.shippoImportedObjectIds =
      Array.from(new Set([...(TAX_CENTER.settings.shippoImportedObjectIds || []), transactionId])).slice(-10000);
    await saveTaxCenter().catch(e => console.warn('Shippo label expense save failed', e));
    renderTaxCenter();
    renderShippingAnalysisHub();
  }
  renderExpenses();

  return { labelUrl, trackingNumber, transactionId };
}

export {
  setShippoRatesQuote,
  buildShippoCustomsDeclaration,
  buyShippoLabel,
  checkPendingShippoPurchase,
  collectShippoMessages,
  confirmNoExistingLabel,
  findOrderAcrossBooks,
  purchaseShippoRate,
  readShippoLabelOptions,
  renderShippoDiagnostics,
  renderUnifiedPostPurchasePanel,
  shippoCustomsNetWeight,
  shippoQuoteFingerprint,
};
