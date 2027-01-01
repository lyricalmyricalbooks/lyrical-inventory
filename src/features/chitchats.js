// Chit Chats: prices, buying a label, bringing in labels bought on their site,
// and asking for a refund.
import { states } from '../core/store.js';
import { markLabelRefundArrived, notRefunded, requestLabelRefund } from './label-refunds.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { persistShippingOriginFromForm, renderShippingWalkthroughSteps } from './shipping-form.js';
import { findOrderAcrossBooks, renderUnifiedPostPurchasePanel } from './shippo-labels.js';
import { setCarrierTilePrice, shippingFormFingerprint } from './shippo-rates.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { localDay, localDayPlus, today } from '../lib/calendar-day.js';
import { normalizeStateOrProvince } from '../lib/carriers/canadapost.js';
import { readChitChatsState, safeChitChatsRecord, saveChitChatsState } from '../lib/carriers/chitchats-state.js';
import {
  buildChitChatsShipment, buyChitChatsLabel, chitChatsCharge, deleteChitChatsDraft, fetchChitChatsLabelArtifact,
  getChitChatsRates, listChitChatsShipments, normalizeChitChatsShipment, refundChitChatsShipment,
} from '../lib/carriers/chitchats.js';
import { deleteCachedLabelPdf } from '../lib/carriers/label-cache.js';
import { describeExistingLabel, findExistingLabel } from '../lib/carriers/label-duplicate-guard.js';
import { refundState, unshipOrderForRefund } from '../lib/carriers/label-refunds.js';
import { carrierQuoteDisclosure } from '../lib/carriers/quote-disclosure.js';
import { resolveCountryCode } from '../lib/countries.js';
import { downloadBlob } from '../lib/download.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { normalizeShippingOrderNumber, writeShippingLink } from '../lib/shipping-reconciliation.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

/**
 * Calculate Direct Canada Post Rates for the current shipment form
 */
/**
 * Calculate Direct Canada Post Rates for the current shipment form
 */

async function calculateChitChatsRatesHandler() {
  const card = $('chitchats-rates-card');
  if (!card || isAuthor() || _ccBusy) return;
  persistShippingOriginFromForm();
  const account = chitChatsAccount();
  card.style.display = 'block';
  const placeholder = $('ship-results-placeholder');
  if (placeholder) placeholder.style.display = 'none';
  if (!account.clientId || !account.token || TAX_CENTER.settings?.ccEnabled === false) {
    renderChitChatsPortal('Connect and turn on Chit Chats in Settings › Shipping first.'); return;
  }
  if (!navigator.onLine) { renderChitChatsPortal('You are offline. Saved labels remain available; rates and purchases need a connection.'); return; }
  _ccBusy = true;
  renderChitChatsPortal('Getting Chit Chats rates…');
  try {
    const payload = chitChatsFormPayload();
    const fingerprint = JSON.stringify(payload);
    const quotedFor = shippingFormFingerprint();
    const state = readChitChatsState(account);
    const sameDraft = state.draft?.fingerprint === fingerprint && state.draft?.clientId === account.clientId;
    const replaced = sameDraft ? '' : state.draft?.id;
    if (!sameDraft && typeof confirmDialog === 'function') {
      const disc = carrierQuoteDisclosure('chitchats');
      const proceed = await confirmDialog(disc.message, {
        title: disc.title,
        okLabel: 'Create draft & get rates',
        cancelLabel: 'Cancel',
      });
      if (!proceed) {
        renderChitChatsPortal('Cancelled — no temporary Chit Chats draft was created.');
        return;
      }
    }
    let result;
    try { result = await getChitChatsRates({ ...account, payload, shipmentId: sameDraft ? state.draft.id : '' }); }
    catch (error) {
      if (error.alreadyBought) { delete state.draft; saveChitChatsState(account, state); }
      throw error;
    }
    state.draft = { id: result.shipment.id, clientId: account.clientId, fingerprint, payload, rates: result.rates, quotedAt: Date.now() };
    saveChitChatsState(account, state);
    setCarrierTilePrice('chitchats', result.rates.map(rate => rate.totalPrice), { fingerprint: quotedFor });
    renderChitChatsPortal(result.rates.length ? '' : 'Chit Chats offered no services for this parcel. Check its address, size, weight, and customs details.');
    renderShippingWalkthroughSteps();
    if (replaced && replaced !== result.shipment.id && !state.purchases?.[replaced]) {
      deleteChitChatsDraft({ ...account, shipmentId: replaced }).catch(() => {});
    }
  } catch (error) { renderChitChatsPortal(error.message); }
  finally { _ccBusy = false; }
}

let _ccBusy = false;
let _ccImportBusy = false;
const CHITCHATS_QUOTE_TTL_MS = 60 * 60 * 1000;

function chitChatsAccount() {
  const settings = TAX_CENTER.settings || {};
  return { clientId: String(settings.ccClientId || '').trim(), token: String(settings.ccToken || '').trim(), isTest: !!settings.ccTestMode };
}

// Chit Chats takes today or a date up to a week ahead, on the owner's own
// calendar (the app's today() is UTC, a day ahead on Canadian evenings).
function chitChatsShipDateRange(now = new Date()) {
  return { first: localDay(now), last: localDayPlus(7, now) };
}

function limitChitChatsShipDate() {
  const input = $('cc-ship-date'); if (!input) return;
  const { first, last } = chitChatsShipDateRange();
  input.min = first; input.max = last;
}

function chitChatsFormPayload() {
  const value = id => String($(id)?.value || '').trim();
  const quantity = Number(value('sp-qty'));
  const unitValue = Number(value('sp-customs-value'));
  if (!Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitValue) || unitValue <= 0) throw new Error('Check the number of copies and the declared value per copy.');
  const weight = Number(value('sp-weight'));
  const weightUnit = value('sp-weight-unit');
  const country = resolveCountryCode(value('st-country'));
  if (!country) throw new Error('Choose the recipient’s country before requesting rates.');
  const description = value('sp-customs-description');
  const { first, last } = chitChatsShipDateRange();
  const pickedDate = value('cc-ship-date');
  if (pickedDate && (!/^\d{4}-\d{2}-\d{2}$/.test(pickedDate) || pickedDate < first || pickedDate > last)) {
    throw new Error('Set the drop-off date to today or a day within the next week.');
  }
  const shipDate = !pickedDate || pickedDate === first ? 'today' : pickedDate;
  if (['CA', 'US'].includes(country) && (!value('st-state') || !value('st-zip'))) {
    throw new Error(`Fill in the ${country === 'US' ? 'state and ZIP code' : 'province and postal code'} before requesting rates.`);
  }
  const payload = {
    name: value('st-name'), address_1: value('st-street1'), address_2: value('st-street2'), city: value('st-city'),
    province_code: normalizeStateOrProvince(value('st-state'), country), postal_code: value('st-zip'), country_code: country, phone: value('st-phone'),
    package_contents: 'merchandise', description, value: roundCents(unitValue * quantity).toFixed(2), value_currency: 'cad',
    order_id: normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber || value('sp-order-num')),
    package_type: 'parcel', weight, weight_unit: weightUnit, size_x: Number(value('sp-length')), size_y: Number(value('sp-width')),
    size_z: Number(value('sp-height')), size_unit: value('sp-dim-unit'), ship_date: shipDate,
  };
  if (country !== 'CA') {
    const hs = value('sp-customs-hs').replace(/\./g, '');
    const origin = value('cc-origin-country').toUpperCase();
    if (!/^\d{6,10}$/.test(hs) || !/^[A-Z]{2}$/.test(origin)) throw new Error('Check the customs tariff code and enter the country where the books were printed.');
    // One line per copy avoids ambiguity between per-item and line-total value.
    if (quantity > 100) throw new Error('Chit Chats customs supports up to 100 copies in this form. Split this order into parcels.');
    payload.line_items = Array.from({ length: quantity }, () => ({ quantity: 1, description, value_amount: unitValue.toFixed(2),
      currency_code: 'cad', hs_tariff_code: hs, origin_country: origin }));
  }
  return buildChitChatsShipment(payload);
}

function renderChitChatsPortal(message = '') {
  const card = $('chitchats-rates-card');
  if (!card || isAuthor()) return;
  const account = chitChatsAccount();
  const state = readChitChatsState(account);
  const draft = state.draft;
  card.style.display = 'block';
  card.hidden = false;
  if ($('cc-portal-status')) $('cc-portal-status').textContent = message;
  limitChitChatsShipDate();
  let matches = false;
  try { matches = draft?.fingerprint === JSON.stringify(chitChatsFormPayload()); } catch (_) { /* incomplete form */ }
  const pending = Object.values(state.purchases || {}).filter(item => item.status === 'pending');
  const stale = matches && !(Date.now() - Number(draft.quotedAt) < CHITCHATS_QUOTE_TTL_MS);
  const rates = matches && !stale ? draft.rates || [] : [];
  const archive = Object.values(state.shipments || {}).slice(-30).reverse();
  const statusMsg = message || (rates.length ? 'Choose a service below. Buying a label charges your Chit Chats balance.'
    : stale ? 'Those prices are over an hour old. Choose the Chit Chats button again for today’s prices.' : 'Use the Chit Chats button to quote the address and parcel above.');
  const isErrMsg = !!message && !/^(Getting|✓)/.test(message);
  card.innerHTML = `<div class="cp-rate-header">
      <div class="cp-brand-badge">
        <span class="cp-flag-icon" aria-hidden="true">💬</span>
        <div>
          <strong>Chit Chats rates &amp; labels</strong>
          <div class="ship-rate-subhead">${rates.length ? `${rates.length} service${rates.length === 1 ? '' : 's'} available` : 'Drop-off rates &amp; PDF labels'}</div>
        </div>
      </div>
      <span class="pill ${account.isTest ? 'amber' : 'blue'}">${account.isTest ? '● Staging — not mailable' : '● Live account'}</span>
    </div>
    <p class="${isErrMsg ? 'ship-inline-alert' : 'ship-cc-intro'}">${escapeHtml(statusMsg)}</p>
    ${pending.map(item => `<div class="cp-buy-blocked"><span>● Purchase ${escapeHtml(item.id)} needs checking. Do not buy another label for this parcel.</span><button class="btn sm" type="button" data-cc-check="${escapeHtml(item.id)}">Check purchase</button></div>`).join('')}
    <div class="cp-rates-list">${rates.map((rate, index) => `<div class="cp-rate-row">
      <div class="ship-rate-info">
        <div class="ship-rate-title">${escapeHtml(rate.serviceName)}</div>
        <div class="ship-rate-meta">${escapeHtml([rate.delivery, rate.tracking].filter(Boolean).join(' · ') || 'Chit Chats')}</div>
      </div>
      <div class="ship-rate-cta">
        <strong class="ship-rate-price tnum">${rate.totalPrice.toFixed(2)} CAD</strong>
        <button class="btn gold sm cp-buy-btn" type="button" data-cc-buy="${index}" ${pending.length ? 'disabled' : ''}><span aria-hidden="true">🏷️</span><span>Buy Label</span></button>
      </div>
    </div>`).join('')}</div>
    ${archive.length ? '<div class="sect ship-cc-archive-hed">Saved Chit Chats shipments — PDFs reprint offline</div>' : ''}
    <div class="cp-rates-list">${archive.map(shipment => {
      const expense = normalizeChitChatsShipment(shipment, account);
      const row = (TAX_CENTER.businessExpenses || []).find(item => item.ref === expense?.ref);
      const refund = row && refundState(row, TAX_CENTER.businessExpenses);
      return `<div class="cp-rate-row">
        <div class="ship-rate-info">
          <div class="ship-rate-title">${escapeHtml(shipment.to_name || shipment.id)}</div>
          <div class="ship-rate-meta">${escapeHtml(shipment.carrier_tracking_code || shipment.id)} · ${escapeHtml(shipment.status)}${expense?.trackingUrl ? ` · <a href="${escapeHtml(expense.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track parcel</a>` : ''}</div>
        </div>
        <div class="ship-rate-cta">
          <button class="btn sm outline" type="button" data-cc-label="${escapeHtml(shipment.id)}">Download PDF</button>
          ${row && refund === 'none' && !row.simulated && shipment.status !== 'voided' ? `<button class="btn sm" type="button" data-cc-refund="${escapeHtml(row.ref)}">Request refund</button>` : ''}
          ${row && refund === 'requested' ? `<span class="pill amber">● Refund requested</span><button class="btn sm" type="button" data-cc-credit="${escapeHtml(row.ref)}">Refund arrived</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
  card.querySelectorAll('[data-cc-buy]').forEach(button => button.addEventListener('click', () => buyChitChatsLabelHandler(Number(button.dataset.ccBuy))));
  card.querySelectorAll('[data-cc-check]').forEach(button => button.addEventListener('click', () => checkChitChatsPurchaseHandler(button.dataset.ccCheck)));
  card.querySelectorAll('[data-cc-label]').forEach(button => button.addEventListener('click', () => openChitChatsLabelHandler(button.dataset.ccLabel)));
  card.querySelectorAll('[data-cc-refund]').forEach(button => button.addEventListener('click', () => requestLabelRefund(button.dataset.ccRefund)));
  card.querySelectorAll('[data-cc-credit]').forEach(button => button.addEventListener('click', async () => { await markLabelRefundArrived(button.dataset.ccCredit); renderChitChatsPortal(); }));
}

async function applyChitChatsShipment(shipment, account, orderNumber = '') {
  const quoted = readChitChatsState(account).purchases?.[shipment.id]?.quotedTotal;
  const expense = normalizeChitChatsShipment(shipment, { ...account, quoted });
  if (!expense || account.isTest) return;
  const expenses = TAX_CENTER.businessExpenses ||= [];
  let existing = expenses.find(item => item.ref === expense.ref || (expense.trackingNumber && !item.simulated && item.trackingNumber === expense.trackingNumber));
  if (!existing) { expenses.unshift(expense); existing = expense; }
  else {
    // Retain receipt links, refund history, and a manual order match.
    const receipt = existing.receipt; const link = existing.shippingOrderNumber;
    if (expense.amountUnknown && !existing.amountUnknown) {
      for (const field of ['amount', 'baseAmount', 'origAmount', 'amountUnknown', 'amountConfirmed']) expense[field] = existing[field];
    }
    Object.assign(existing, expense, { id: existing.id, receipt: receipt || '', shippingOrderNumber: link || '' });
  }
  const local = readChitChatsState(account);
  if (!existing.refundRequest && local.refundRequests?.[shipment.id]) existing.refundRequest = local.refundRequests[shipment.id];
  for (const credit of Object.values(local.credits || {})) {
    if (!expenses.some(row => row.ref === credit.ref)) expenses.unshift(credit);
  }
  const wanted = normalizeShippingOrderNumber(orderNumber || shipment.order_id);
  const found = wanted ? findOrderAcrossBooks(wanted) : null;
  if (found && !existing.shippingOrderNumber) writeShippingLink(existing, wanted, 'label');
  // A label voided or refunded on the Chit Chats site must put its order back
  // in the to-ship pile, as the in-app refund button does — but only when the
  // order still carries THIS label's tracking number, so a replacement label or
  // a hand-marked shipment is left alone.
  if (['voided', 'canceled'].includes(shipment.status)) {
    const voidedFor = found || (existing.shippingOrderNumber ? findOrderAcrossBooks(normalizeShippingOrderNumber(existing.shippingOrderNumber)) : null);
    const labelTracking = expense.trackingNumber || shipment.id;
    if (voidedFor && String(voidedFor.entry.trackingNumber || '').trim()
      && unshipOrderForRefund(voidedFor.entry, labelTracking)) {
      await saveState(voidedFor.bookId);
    }
  }
  if (found && !['voided', 'canceled'].includes(shipment.status) && refundState(existing, expenses) === 'none') {
    const oldTracking = String(found.entry.trackingNumber || '');
    if (!oldTracking || oldTracking === expense.trackingNumber) {
      found.entry.shipped = true; found.entry.shippedDate ||= shipment.ship_date || today();
      found.entry.trackingNumber = expense.trackingNumber || shipment.id; found.entry.carrier = 'chitchats';
      if (!expense.amountUnknown) found.entry.postagePaid = expense.amount;
      await saveState(found.bookId);
    }
  }
}

async function finishChitChatsPurchase(shipment, account) {
  const state = readChitChatsState(account);
  const intent = state.purchases?.[shipment.id];
  (state.shipments ||= {})[shipment.id] = safeChitChatsRecord(shipment);
  if (intent) intent.status = 'complete';
  if (state.draft?.id === shipment.id) delete state.draft;
  saveChitChatsState(account, state);
  await applyChitChatsShipment(shipment, account, intent?.orderNumber);
  if (navigator.onLine) await saveTaxCenter().catch(e => console.warn('Chit Chats expense save failed', e));
  // Say so when the charge differs from the confirmed quote; the books keep
  // what Chit Chats actually charged.
  const charged = chitChatsCharge(shipment); const quoted = Number(intent?.quotedTotal);
  const priceNote = charged && quoted > 0 && Math.abs(charged - quoted) >= 0.01
    ? ` Chit Chats charged ${charged.toFixed(2)} CAD (quoted ${quoted.toFixed(2)}); your books use the charged amount.` : '';
  screens.renderHist(); renderTaxCenter(); renderShippingAnalysisHub(); renderChitChatsPortal(`✓ Label purchased. Open / print PDF below and take the parcel to Chit Chats.${priceNote}`);
  renderUnifiedPostPurchasePanel({
    carrier: 'chitchats',
    trackingNumber: shipment.tracking_code || shipment.id,
    shipmentId: shipment.id,
    amount: charged || quoted || 0,
    currency: 'CAD',
    orderNumber: intent?.orderNumber || '',
    isTest: !!account.isTest
  });
  // Fetch immediately so a later printer jam or disconnect can use the cache.
  fetchChitChatsLabelArtifact({ ...account, shipmentId: shipment.id }).catch(() => {});
}

async function buyChitChatsLabelHandler(index) {
  if (_ccBusy || isAuthor()) return;
  _ccBusy = true;
  const account = chitChatsAccount();
  try {
    if (!navigator.onLine || TAX_CENTER.settings?.ccEnabled === false) throw new Error('Connect to the internet and enable Chit Chats before buying.');
    const state = readChitChatsState(account); const draft = state.draft; const rate = draft?.rates?.[index];
    if (!rate || draft.fingerprint !== JSON.stringify(chitChatsFormPayload())) throw new Error('The parcel changed. Get fresh Chit Chats rates before buying.');
    // Chit Chats charges today's price, not the one on screen.
    if (!(Date.now() - Number(draft.quotedAt) < CHITCHATS_QUOTE_TTL_MS)) throw new Error('These prices are over an hour old. Choose the Chit Chats button again before buying.');
    if (Object.values(state.purchases || {}).some(item => item.status === 'pending')) throw new Error('Check the previous purchase before buying another label.');
    const orderNumber = draft.payload.order_id;
    if (!account.isTest && orderNumber) {
      const found = findExistingLabel(orderNumber, { hist: Object.values(states).flatMap(s => s.hist || []), expenses: TAX_CENTER.businessExpenses || [] });
      if (found && !(await confirmDialog('This order already has a label. Buying another charges you again.', { title: 'Another label?', details: describeExistingLabel(found), okLabel: 'Buy another', cancelLabel: 'Go back', danger: true }))) return;
    }
    if (!(await confirmDialog(account.isTest ? 'This creates a staging label. It cannot be mailed and will not enter your accounts.' : 'This charges your Chit Chats account. Only buy when the parcel details are correct.', {
      title: 'Buy this Chit Chats label?', details: [['Service', rate.serviceName], ['Recipient', draft.payload.name], ['Address', `${draft.payload.address_1}, ${draft.payload.city}, ${draft.payload.postal_code}`], ['Price', `${rate.totalPrice.toFixed(2)} CAD`]], okLabel: 'Buy label', cancelLabel: 'Cancel' }))) return;
    // Recheck after the confirmation: another tab/device may have changed the form.
    if (draft.fingerprint !== JSON.stringify(chitChatsFormPayload())) throw new Error('The parcel changed while confirming. Get fresh rates.');
    const shipment = await buyChitChatsLabel({ ...account, shipmentId: draft.id, postageType: rate.postageType, onIntent: () => {
      const fresh = readChitChatsState(account);
      if (Object.values(fresh.purchases || {}).some(item => item.status === 'pending')) throw new Error('A purchase is already waiting to be checked.');
      (fresh.purchases ||= {})[draft.id] = { id: draft.id, status: 'pending', orderNumber, at: new Date().toISOString(), quotedTotal: rate.totalPrice };
      saveChitChatsState(account, fresh);
    } });
    await finishChitChatsPurchase(shipment, account);
  } catch (error) {
    if (error.purchaseFailed) clearFailedChitChatsPurchase(account);
    renderChitChatsPortal(error.message); showToast(error.message, 'warn', 9000);
  }
  finally { _ccBusy = false; }
}

async function checkChitChatsPurchaseHandler(shipmentId) {
  if (_ccBusy || isAuthor()) return;
  _ccBusy = true; const account = chitChatsAccount();
  try { await finishChitChatsPurchase(await buyChitChatsLabel({ ...account, shipmentId, resume: true }), account); }
  catch (error) {
    if (error.purchaseFailed) clearFailedChitChatsPurchase(account, shipmentId);
    renderChitChatsPortal(error.message);
  }
  finally { _ccBusy = false; }
}

async function openChitChatsLabelHandler(shipmentId) {
  if (isAuthor()) return;
  try {
    const blob = await fetchChitChatsLabelArtifact({ ...chitChatsAccount(), shipmentId });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank', 'noopener');
    if (!win) {
      downloadBlob(blob, `chitchats-${shipmentId}.pdf`);
      showToast('Label downloaded (pop-up was blocked — open the PDF to print)', 'warn', 6000);
    }
  } catch (error) { showToast(error.message, 'err', 9000); }
}

// Keeps the unpaid draft, so topping up the balance and choosing Buy label
// again reuses it instead of leaving an orphan in the Chit Chats account.
function clearFailedChitChatsPurchase(account, shipmentId = '') {
  const state = readChitChatsState(account);
  for (const item of Object.values(state.purchases || {})) {
    if (item.status === 'pending' && (!shipmentId || item.id === shipmentId)) item.status = 'failed';
  }
  saveChitChatsState(account, state);
}

// After one full import, Refresh shipments only reads the last few months:
// newer labels, and older ones whose status (voided, delivered) changed late.
// Import paid shipments in Tax Centre always reads the whole account.
const CHITCHATS_REFRESH_DAYS = 120;

async function importChitChatsShippingHandler({ full = false } = {}) {
  if (_ccImportBusy || isAuthor()) return;
  _ccImportBusy = true; const account = chitChatsAccount(); const status = $('tc-cc-status');
  const button = $('tc-cc-import-btn'); if (button) button.disabled = true;
  if (status) status.textContent = 'Reading Chit Chats shipments…';
  try {
    if (TAX_CENTER.settings?.ccEnabled === false) throw new Error('Enable Chit Chats and save its settings first.');
    const before = readChitChatsState(account);
    const recentOnly = !full && !!before.fullImportAt;
    const since = new Date(); since.setDate(since.getDate() - CHITCHATS_REFRESH_DAYS);
    const shipments = await listChitChatsShipments({ ...account, fromDate: recentOnly ? since.toISOString().slice(0, 10) : '' });
    const state = readChitChatsState(account); let count = 0;
    if (!recentOnly) state.fullImportAt = new Date().toISOString();
    for (const shipment of shipments) {
      if (!normalizeChitChatsShipment(shipment, account)) continue;
      (state.shipments ||= {})[shipment.id] = safeChitChatsRecord(shipment); count++;
    }
    saveChitChatsState(account, state);
    for (const shipment of Object.values(state.shipments || {})) await applyChitChatsShipment(shipment, account);
    if (!account.isTest) await saveTaxCenter();
    const summary = `✓ ${count} paid ${account.isTest ? 'staging shipments saved for practice; no expenses filed' : 'shipments checked; existing expenses kept without duplicates'}${recentOnly ? ` (last ${CHITCHATS_REFRESH_DAYS} days — use Import paid shipments in Tax Centre for older ones)` : ''}.`;
    screens.renderHist(); renderTaxCenter(); renderShippingAnalysisHub(); renderChitChatsPortal(summary);
    if (status) status.textContent = summary;
    return { count, practice: !!account.isTest };
  } catch (error) {
    if (status) status.textContent = error.message;
    renderChitChatsPortal(error.message); showToast(error.message, 'err');
    return { problem: error.message };
  }
  finally { _ccImportBusy = false; if (button) button.disabled = false; }
}

async function recoverChitChatsRecords() {
  if (isAuthor()) return;
  const account = chitChatsAccount(); if (!account.clientId) return;
  const state = readChitChatsState(account);
  for (const shipment of Object.values(state.shipments || {})) await applyChitChatsShipment(shipment, account, state.purchases?.[shipment.id]?.orderNumber);
  if (navigator.onLine && !account.isTest && Object.keys(state.shipments || {}).length) await saveTaxCenter();
  renderChitChatsPortal();
}

async function requestChitChatsRefundHandler(expense, { asked = false } = {}) {
  if (isAuthor() || _ccBusy) return notRefunded('Chit Chats is busy. Try again in a moment.');
  const account = chitChatsAccount();
  if (account.clientId !== expense.ccClientId || account.isTest !== expense.ccTestMode) {
    showToast('Switch back to the Chit Chats account that bought this label before requesting a refund.', 'warn'); return notRefunded('That label was bought with another Chit Chats account.');
  }
  if (!navigator.onLine) { showToast('Connect to the internet before requesting a refund.', 'warn'); return notRefunded('You are offline.'); }
  _ccBusy = true;
  try {
    if (!asked && !(await confirmDialog('Use this only for a label you will not mail. Chit Chats may take up to two weeks to return the money. The cost stays in your books until you confirm the refund arrived.', {
      title: 'Refund this Chit Chats label?', details: [['Label', expense.desc], ['Cost', `${Number(expense.amount).toFixed(2)} CAD`]], okLabel: 'Request refund', cancelLabel: 'Keep label', danger: true }))) return notRefunded('');
    const state = readChitChatsState(account);
    if (state.refundRequests?.[expense.ccShipmentId]) throw new Error('A refund request was already sent or needs checking in Chit Chats.');
    const intent = { id: expense.ccShipmentId, status: 'CHECK_REQUIRED', at: new Date().toISOString() };
    (state.refundRequests ||= {})[expense.ccShipmentId] = intent;
    saveChitChatsState(account, state);
    expense.refundRequest = intent;
    await refundChitChatsShipment({ ...account, shipmentId: expense.ccShipmentId });
    intent.status = 'REQUESTED';
    saveChitChatsState(account, state);
    await deleteCachedLabelPdf(`chitchats:${account.isTest ? 'test:' : ''}${account.clientId}:${expense.ccShipmentId}`).catch(() => {});
    const found = findOrderAcrossBooks(expense.shippingOrderNumber);
    if (found && unshipOrderForRefund(found.entry, expense.trackingNumber || expense.ccShipmentId)) await saveState(found.bookId);
    await saveTaxCenter(); screens.renderHist(); renderTaxCenter(); renderShippingAnalysisHub();
    renderChitChatsPortal('✓ Refund requested. Confirm Refund arrived only after the credit appears in Chit Chats.');
    return { ok: true };
  } catch (error) {
    renderChitChatsPortal(`${error.message} Check the refund in Chit Chats before sending another request.`);
    if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
      const state = readChitChatsState(account);
      delete state.refundRequests?.[expense.ccShipmentId];
      saveChitChatsState(account, state);
      delete expense.refundRequest;
    }
    showToast(error.message, 'warn');
    // The request is marked before it is sent, so one still marked may have gone through.
    return { ok: false, error: error.message, unsure: expense.refundRequest?.status === 'CHECK_REQUIRED' };
  } finally { _ccBusy = false; }
}

export {
  buyChitChatsLabelHandler,
  calculateChitChatsRatesHandler,
  checkChitChatsPurchaseHandler,
  chitChatsAccount,
  importChitChatsShippingHandler,
  openChitChatsLabelHandler,
  recoverChitChatsRecords,
  requestChitChatsRefundHandler,
};
