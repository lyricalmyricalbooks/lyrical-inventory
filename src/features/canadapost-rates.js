// Canada Post prices for the parcel in the form, and the card they show on.
import { currentLiveReadiness } from './customs.js';
import { rateCoverageNoteHtml, rateCoverageTagHtml, selectedOrderShippingPaid } from './shipping-followups.js';
import { setCarrierTilePrice } from './shippo-rates.js';
import {
  estimateOfflineCanadaPostRates, getCanadaPostRates, resolveCanadaPostCredentials, resolveCanadaPostEnvironment,
  validateCanadaPostAccount,
} from '../lib/carriers/canadapost.js';
import { resolveCountryCode } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { now, on } from '../lib/actions.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { persistShippingOriginFromForm, savedShippingOrigin, shippingFormFingerprint } from './ship-form-values.js';

async function calculateCanadaPostRatesHandler() {
  const card = $('canadapost-rates-card');
  if (!card) return;
  persistShippingOriginFromForm();
  const placeholder = $('ship-results-placeholder');
  if (placeholder) placeholder.style.display = 'none';

  // The form first, then the saved return address — never an invented one: a
  // quote for a made-up postal code is a wrong price that looks right.
  const sfZip = $('sf-zip')?.value?.trim() || savedShippingOrigin().zip || '';
  const stCountryCode = resolveCountryCode($('st-country')?.value);
  const stZip = $('st-zip')?.value?.trim() || '';
  if (!stCountryCode) {
    hideCanadaPostRatesCard();
    showToast('⚠ Choose the recipient’s country before getting Canada Post rates', 'warn');
    $('st-country')?.focus();
    return;
  }
  if ((stCountryCode === 'CA' || stCountryCode === 'US') && !stZip) {
    hideCanadaPostRatesCard();
    showToast(`⚠ Add the recipient’s ${stCountryCode === 'US' ? 'ZIP' : 'postal'} code before getting Canada Post rates`, 'warn');
    $('st-zip')?.focus();
    return;
  }
  if (!sfZip) {
    hideCanadaPostRatesCard();
    showToast('⚠ Add your return postal code before getting Canada Post rates', 'warn');
    $('sf-zip')?.focus();
    return;
  }

  const length = Math.max(0.1, parseFloat($('sp-length')?.value) || 20);
  const width = Math.max(0.1, parseFloat($('sp-width')?.value) || 15);
  const height = Math.max(0.1, parseFloat($('sp-height')?.value) || 2);
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const rawWeight = parseFloat($('sp-weight')?.value) || 0.5;
  const weightUnit = $('sp-weight-unit')?.value || 'kg';

  // Normalize dimensions to cm and weight to kg
  const lengthCm = dimUnit === 'in' ? length * 2.54 : length;
  const widthCm = dimUnit === 'in' ? width * 2.54 : width;
  const heightCm = dimUnit === 'in' ? height * 2.54 : height;
  let weightKg = rawWeight;
  if (weightUnit === 'lb') weightKg = rawWeight * 0.45359237;
  else if (weightUnit === 'oz') weightKg = rawWeight * 0.0283495;
  else if (weightUnit === 'g') {
    // If entered as e.g. 0.367 g, it was typed in kilograms (0.367 kg = 367 g)
    weightKg = rawWeight < 1.0 ? rawWeight : rawWeight / 1000;
  }
  // Enforce parcel floor of 0.1 kg (100g) for parcel rating
  weightKg = Math.max(0.1, weightKg);

  const { apiKey, apiSecret, customerNumber, contractId } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const isTest = !!TAX_CENTER.settings?.cpTestMode;
  const isEnabled = TAX_CENTER.settings?.cpEnabled !== false;
  const quotedFor = shippingFormFingerprint();
  const cpQuotedFor = canadaPostQuoteFingerprint();

  card.style.display = 'block';
  draw(card, `
    <div class="cp-rate-header">
      <div class="cp-brand-badge">
        <span class="cp-flag-icon">🇨🇦</span>
        <div>
          <strong style="font-size:14px;color:var(--os-ink);">Canada Post Direct Rates</strong>
          <div style="font-size:12.5px;color:var(--os-muted);">Official Web Services Rating</div>
        </div>
      </div>
      <span class="pill gold" style="animation:pulse-glow 1.5s infinite ease-in-out;">Quoting live...</span>
    </div>
    <div style="padding:14px 0;display:flex;flex-direction:column;gap:8px;">
      <div class="skeleton-line" style="height:44px;border-radius:var(--os-r-field);"></div>
      <div class="skeleton-line" style="height:44px;border-radius:var(--os-r-field);"></div>
    </div>
  `);

  try {
    let quotes;
    if (apiKey && apiSecret && isEnabled && navigator.onLine) {
      quotes = await getCanadaPostRates({
        originPostalCode: sfZip,
        destCountry: stCountryCode,
        destPostalOrZip: stZip,
        weightKg,
        lengthCm,
        widthCm,
        heightCm,
        apiKey,
        apiSecret,
        customerNumber,
        contractId,
        isTest
      });
    } else {
      quotes = estimateOfflineCanadaPostRates({
        destCountry: stCountryCode,
        weightKg,
        isCommercial: !!customerNumber
      });
    }

    // isEnabled belongs in this test: with the integration switched off the
    // quotes above came from the offline estimate table, and leaving it out
    // stamped guessed prices with a "Live Direct Rates" badge and offered a
    // Buy Label button beside each one.
    setCarrierTilePrice('canadapost', (quotes || []).map(q => q.totalPrice), {
      estimate: !apiKey || !apiSecret || !isEnabled || !navigator.onLine, fingerprint: quotedFor,
    });
    renderCanadaPostRatesCard(quotes, {
      stCountryCode,
      isOffline: !apiKey || !apiSecret || !isEnabled || !navigator.onLine,
      isDisabled: !isEnabled,
      isTest,
      quotedFor: cpQuotedFor,
    });
  } catch (err) {
    console.warn('Canada Post direct rates fallback:', err);
    const offlineQuotes = estimateOfflineCanadaPostRates({
      destCountry: stCountryCode,
      weightKg,
      isCommercial: !!customerNumber
    });
    setCarrierTilePrice('canadapost', (offlineQuotes || []).map(q => q.totalPrice), { estimate: true, fingerprint: quotedFor });
    renderCanadaPostRatesCard(offlineQuotes, { stCountryCode, isOffline: true, isDisabled: !isEnabled, errorNote: err.message, isTest, quotedFor: cpQuotedFor });
  }
}

// The form as it was when the Canada Post prices on screen were quoted. A Buy
// button is only honoured while the form still matches, so a price quoted for
// one parcel or address can never be bought for another.
let _cpRatesQuotedFor = null;

/**
 * The shipping form minus what cannot change a Canada Post price or label:
 * the Chit Chats fields, and the U.S. Declaration ID — the buy flow asks for
 * that one to be pasted in after the rates are on screen.
 */
function canadaPostQuoteFingerprint() {
  return JSON.stringify(JSON.parse(shippingFormFingerprint())
    .filter(([id]) => !id.startsWith('cc-') && id !== 'sp-zonos-declaration-id'));
}

function hideCanadaPostRatesCard() {
  _cpRatesQuotedFor = null;
  const card = $('canadapost-rates-card');
  if (!card) return;
  card.style.display = 'none';
  card.innerHTML = '';
}

function renderCanadaPostRatesCard(quotes, /** @type {{ stCountryCode?: any, isOffline?: any, isDisabled?: any, errorNote?: any, isTest?: any, quotedFor?: any }} */ { stCountryCode, isOffline, isDisabled, errorNote, isTest, quotedFor } = {}) {
  const card = $('canadapost-rates-card');
  if (!card) return;
  card.style.display = 'block';
  _cpRatesQuotedFor = quotedFor ?? canadaPostQuoteFingerprint();

  const {
    apiKey: cpApiKey,
    apiSecret: cpApiSecret,
    customerNumber: cpCustomerNumber,
    contractId: cpContractId,
  } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const env = resolveCanadaPostEnvironment({ isTest });
  const audit = validateCanadaPostAccount({
    apiKey: cpApiKey,
    apiSecret: cpApiSecret,
    customerNumber: cpCustomerNumber,
    contractId: cpContractId,
    isTest
  });

  const isRetail = (quotes || []).some(q => q.quoteType === 'counter' || q.isRetail || q.commercialUnavailable);
  let statusBadge = isRetail
    ? '<span class="pill green">Live Direct Rates · Retail</span>'
    : '<span class="pill green">Live Direct Rates</span>';
  if (isTest) statusBadge = '<span class="pill gold">Sandbox Test Mode</span>';
  if (isOffline) statusBadge = '<span class="pill gray">Offline Estimate</span>';

  // A label can only be bought when the prices on screen are Canada Post's own
  // and the account they would bill is complete. Anything else and the button
  // is disabled with the reason on it, rather than failing after the
  // confirmation — which is where the publisher has already decided to spend.
  let blockedReason = '';
  if (isDisabled) blockedReason = 'Direct Canada Post API is switched off in Settings › Shipping.';
  else if (isOffline) blockedReason = 'These are the app\u2019s own estimates, not Canada Post quotes. Reconnect and refresh to buy.';
  else if (!audit.ok) blockedReason = audit.errors[0];
  else {
    // Beyond the account itself: a live label also needs a real return address
    // and a sender phone, and without them Canada Post answers with a schema
    // error after the money screen rather than before it.
    const readiness = currentLiveReadiness();
    if (readiness.blockers.length) blockedReason = readiness.blockers[0];
  }
  const canBuy = !blockedReason;

  // Which Canada Post account a purchase actually bills is not obvious from the rates alone,
  // so the environment and customer number are stated before any Buy Label button.
  const accountBanner = accountBannerFor(env, audit);

  // Canada Post returns an empty list for a route the account has no agreement
  // on, and separately for a parcel no service can carry.
  const usedRetailFallback = (quotes || []).some(q => q.commercialUnavailable || q.isRetail || q.quoteType === 'counter');
  const isUsBound = String(stCountryCode || '').toUpperCase() === 'US';

  const retailNote = usedRetailFallback ? `
    <div class="cp-rate-note" style="margin-bottom:12px;padding:10px 14px;background:var(--os-inset);border:1px solid var(--os-hair);border-radius:var(--os-r-field);font-size:13px;color:var(--os-second);line-height:1.5;">
      <div style="display:flex;align-items:center;gap:6px;font-weight:700;color:var(--os-ink);margin-bottom:2px;">
        <span>🛒</span>
        <span>Showing Canada Post Published Retail (Counter) Rates</span>
      </div>
      Live pricing retrieved directly from Canada Post's retail rate schedule for destination <strong>${escapeHtml(stCountryCode || 'CA')}</strong>. Standard consumer pricing — no commercial volume contract required.
    </div>
  ` : '';

  const emptyStateHtml = isOffline
    ? 'No direct Canada Post services found for this package and route.'
    : `
      <strong>Canada Post returned no services for this parcel.</strong>
      <div style="margin-top:6px;line-height:1.55;">
        The connection worked — Canada Post simply offered nothing for this combination. Usually one of:
        <ul style="margin:6px 0 0;padding-left:18px;">
          <li>The parcel's weight or size is outside every service${isUsBound ? ' for United States delivery' : ''}.</li>
          ${isUsBound ? '<li>Canada Post has periodically paused United States shipping while U.S. customs rules change. Shippo can still carry these orders.</li>' : ''}
          <li>This account is not set up to ship to ${escapeHtml(stCountryCode || 'this destination')}.</li>
        </ul>
      </div>
    `;

  // What the customer paid for shipping on the order being labelled, so each
  // service can say whether it is covered before anything is bought.
  const customerPaid = selectedOrderShippingPaid();
  const coverageNote = rateCoverageNoteHtml((quotes || []).map(q => q.totalPrice), customerPaid);

  const rateRows = rateRowsFor({ quotes, blockedReason, canBuy, customerPaid });

  draw(card, `
    <div class="cp-rate-header">
      <div class="cp-brand-badge">
        <span class="cp-flag-icon">🇨🇦</span>
        <div>
          <strong style="font-size:14px;color:var(--os-ink);">Canada Post Direct Rates &amp; Labels</strong>
          <div style="font-size:12.5px;color:var(--os-muted);">Destination: <strong>${escapeHtml(stCountryCode || 'CA')}</strong> (${(quotes || []).length} available)</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${statusBadge}
        <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('calculateCanadaPostRatesHandler')} title="Refresh rates">
          <span>↻</span>
          <span>Refresh</span>
        </button>
      </div>
    </div>
    ${accountBanner}
    ${blockedReason ? `<div class="cp-buy-blocked" role="status">🔒 <span>${escapeHtml(blockedReason)}</span></div>` : ''}
    <div class="cp-rates-list">
      ${retailNote}
      ${rateRows ? coverageNote : ''}
      ${rateRows || `<div class="cp-rate-empty">${emptyStateHtml}</div>`}
    </div>
    ${errorNote ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:8px;font-style:italic;">Note: ${escapeHtml(errorNote)}</div>` : ''}
    <div id="cp-purchased-label-panel" style="display:none;"></div>
  `);
}

/** Which Canada Post account will be billed. */
function accountBannerFor(env, audit) {
  const accountBanner = `
    <div class="cp-account-banner ${env.mode === 'live' ? 'is-live' : 'is-sandbox'}">
      <div class="cp-account-banner-head">
        <span class="pill ${env.mode === 'live' ? 'green' : 'gold'} sm">${escapeHtml(env.label)}</span>
        <span class="tnum cp-account-host">${escapeHtml(env.hostname)}</span>
        <span class="cp-account-cust">Account <span class="tnum">${escapeHtml(audit.customerNumber || '—')}</span></span>
      </div>
      <div class="cp-account-banner-note">${escapeHtml(env.description)}</div>
      ${audit.errors.map(e => `<div class="cp-account-banner-error">✕ ${escapeHtml(e)}</div>`).join('')}
      ${audit.warnings.map(w => `<div class="cp-account-banner-warn">⚠ ${escapeHtml(w)}</div>`).join('')}
      <div class="cp-account-banner-actions">
        <input type="text" id="cp-check-pin" class="cp-account-pin-input tnum" placeholder="Tracking PIN (optional)" inputmode="numeric" autocomplete="off" aria-label="Canada Post tracking PIN to verify">
        <button class="btn sm tag cp-label-action-btn" id="cp-check-account-btn" type="button" ${on.click('checkCanadaPostAccountAndPinHandler')} title="Verify your Canada Post account settings and confirm a tracking PIN exists">
          <span>🔍</span>
          <span>Check Account &amp; Tracking PIN</span>
        </button>
        <button class="btn sm tag cp-label-action-btn" id="cp-verify-shipped-btn" type="button" ${on.click('verifyShippedTrackingPinsHandler')} title="Ask Canada Post about every shipped order's tracking number">
          <span>📦</span>
          <span>Verify All Shipped Orders</span>
        </button>
        <button class="btn sm tag cp-label-action-btn" id="cp-past-labels-btn" type="button" ${on.click('showArchivedCanadaPostLabels')} title="Reprint a label you already bought — works offline">
          <span>🗂️</span>
          <span>Reprint a past label</span>
        </button>
      </div>
      <div id="cp-account-check-result" class="cp-account-check-result" style="display:none;"></div>
    </div>
  `;
  return accountBanner;
}

/** One row for each service. */
function rateRowsFor({ quotes, blockedReason, canBuy, customerPaid }) {
  const rateRows = (quotes || []).map(q => `
    <div class="cp-rate-row">
      <div style="flex:1;min-width:180px;">
        <div style="font-weight:700;font-size:14px;color:var(--os-ink);">${escapeHtml(q.serviceName)}</div>
        <div style="font-size:12.5px;color:var(--os-muted);margin-top:3px;display:flex;align-items:center;gap:6px;">
          <span>⏱️ ${escapeHtml(q.estimatedSpeed || 'Standard')}</span>
          ${q.deliveryDate ? `<span>· Est. ${escapeHtml(q.deliveryDate)}</span>` : ''}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
        <div style="text-align:right;">
          <strong class="tnum" style="font-size:15px;color:var(--os-ink);font-weight:800;">${q.totalPrice.toFixed(2)} CAD</strong>
          ${q.taxes > 0 ? `<div class="tnum" style="font-size:12.5px;color:var(--os-muted);">incl. ${q.taxes.toFixed(2)} tax</div>` : ''}
          ${rateCoverageTagHtml(q.totalPrice, customerPaid)}
        </div>
        <button class="btn sm gold cp-buy-btn" type="button"
          ${canBuy ? '' : 'disabled aria-disabled="true"'}
          ${on.click('buyCanadaPostLabelHandler', String(q.serviceCode), String(q.serviceName), q.totalPrice, now('this'))}
          title="${canBuy ? `Buy an official ${escapeHtml(q.serviceName)} label from Canada Post` : escapeHtml(blockedReason)}">
          <span aria-hidden="true">🏷️</span>
          <span>Buy label</span>
        </button>
      </div>
    </div>
  `).join('');
  return rateRows;
}

export {
  _cpRatesQuotedFor,
  calculateCanadaPostRatesHandler,
  canadaPostQuoteFingerprint,
  hideCanadaPostRatesCard,
  renderCanadaPostRatesCard,
};
