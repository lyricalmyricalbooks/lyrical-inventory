// Getting prices for a parcel: what the form still needs before it can quote, the
// carrier tiles, the Shippo quote itself, and what to charge the customer.
import { calculateZonosDutiesHandler, isInternationalShipment } from './customs.js';
import { rateCoverageNoteHtml, rateCoverageTagHtml, selectedOrderShippingPaid } from './shipping-followups.js';
import {
  buildShippoCustomsDeclaration, readShippoLabelOptions, renderShippoDiagnostics, shippoQuoteFingerprint, setShippoRatesQuote,
} from './shippo-labels.js';
import { carrierQuoteDisclosure } from '../lib/carriers/quote-disclosure.js';
import { describePendingShippoTx, findPendingShippoBlock } from '../lib/carriers/shippo-recovery.js';
import { shippoLabelExtras, toShippoParcel } from '../lib/carriers/shippo-rules.js';
import { normalizeCountryCode, resolveCountryCode } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { _prefersReducedMotion, clearFieldErrors, confirmDialog, validateFields } from '../lib/modal.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { on } from '../lib/actions.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { _carrierTilePrices, persistShippingOriginFromForm, shippingFormFingerprint } from './ship-form-values.js';
import { carrierConnections } from './carrier-accounts.js';
import { screens } from '../core/screens.js';

export function isCanadaPostRate(rate) {
  const provider = String(rate?.provider || '').toLowerCase();
  return provider.includes('canada post') || provider.includes('canadapost') || provider.includes('postes canada');
}

export function moneyAmount(rate) {
  const amount = parseFloat(rate?.amount);
  return Number.isFinite(amount) ? amount : Infinity;
}

export function roundShippingCharge(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.ceil(amount) - 0.01;
}

export function buildShippingChargePrediction(rates) {
  const usableRates = (rates || []).filter(r => Number.isFinite(moneyAmount(r))).sort((a, b) => moneyAmount(a) - moneyAmount(b));
  if (!usableRates.length) return null;

  const canadaPostRates = usableRates.filter(isCanadaPostRate);
  const benchmarkMode = $('sp-benchmark')?.value || 'canada_post';
  const handling = Math.max(0, parseFloat($('sp-handling')?.value) || 0);
  const margin = Math.max(0, parseFloat($('sp-margin')?.value) || 0);
  let benchmarkRate = usableRates[0];
  let benchmarkLabel = 'Cheapest returned rate';

  if (benchmarkMode === 'canada_post' && canadaPostRates.length) {
    benchmarkRate = canadaPostRates[0];
    benchmarkLabel = 'Cheapest Canada Post rate';
  } else if (benchmarkMode === 'median') {
    benchmarkRate = usableRates[Math.floor(usableRates.length / 2)];
    benchmarkLabel = 'Median returned rate';
  }

  const baseAmount = moneyAmount(benchmarkRate);
  const subtotal = baseAmount + handling;
  const recommended = roundShippingCharge(subtotal * (1 + margin));
  const cheapest = usableRates[0];

  // ⚡ Bolt Optimization: Use O(N) imperative loop instead of O(N log N) filter().sort()[0] to find fastest rate
  let fastest = null;
  let minDays = Infinity;
  for (let i = 0; i < usableRates.length; i++) {
    const r = usableRates[i];
    if (r.estimated_days != null) {
      const days = parseInt(r.estimated_days);
      if (days < minDays) {
        minDays = days;
        fastest = r;
      }
    }
  }

  return {
    recommended,
    currency: benchmarkRate.currency || 'CAD',
    benchmarkRate,
    benchmarkLabel,
    handling,
    margin,
    canadaPostCount: canadaPostRates.length,
    cheapest,
    fastest
  };
}

export function renderShippingChargePrediction(rates) {
  const card = $('ship-prediction-card');
  if (!card) return;
  const prediction = buildShippingChargePrediction(rates);
  if (!prediction) {
    card.style.display = 'none';
    card.innerHTML = '';
    return;
  }

  const benchmark = prediction.benchmarkRate;
  const fastest = prediction.fastest;
  const canadaPostNote = prediction.canadaPostCount
    ? `${prediction.canadaPostCount} Canada Post option${prediction.canadaPostCount === 1 ? '' : 's'} returned by Shippo.`
    : 'No Canada Post rate returned; prediction used your selected fallback.';

  draw(card, `
    <div class="shipping-prediction-topline">
      <div>
        <div class="shipping-prediction-label">Recommended website charge</div>
        <div class="shipping-prediction-price">${prediction.recommended.toFixed(2)} ${escapeHtml(prediction.currency)}</div>
      </div>
      <span class="rate-badge cheapest">Prediction</span>
    </div>
    <div class="shipping-prediction-grid">
      <div><strong>${escapeHtml(prediction.benchmarkLabel)}</strong><span>${escapeHtml(benchmark.provider || 'Carrier')} · ${escapeHtml(benchmark.servicelevel?.name || 'Service')} · ${moneyAmount(benchmark).toFixed(2)} ${escapeHtml(benchmark.currency || prediction.currency)}</span></div>
      <div><strong>Buffer</strong><span>${prediction.handling.toFixed(2)} CAD handling + ${(prediction.margin * 100).toFixed(0)}% margin</span></div>
      <div><strong>Fastest option</strong><span>${fastest ? `${escapeHtml(fastest.provider || 'Carrier')} · ${fastest.estimated_days || '?'} day${parseInt(fastest.estimated_days) === 1 ? '' : 's'}` : 'No transit estimate returned'}</span></div>
    </div>
    <div class="shipping-prediction-note">${escapeHtml(canadaPostNote)} Use this as a pricing recommendation before publishing customer-facing flat rates.</div>
  `);
  card.style.display = 'block';
}

// ── RATE FORM READINESS ──────────────────────────────────────────────────
// A quote needs a specific set of boxes filled in, spread over three cards and
// roughly twenty inputs. The old feedback was a toast naming a whole card
// ("Origin address (Sender Name, Street, City, Zip) is required") and then
// leaving the publisher to hunt the form for the one that is actually blank —
// on a phone the empty box is usually off-screen when the toast appears.
//
// This is the single list both the live readiness line and the Calculate button
// read, in the order the fields appear on screen, so the two can never disagree
// about what is still missing and "the first one" is always the topmost one.
//
// `test` signatures match validateFields() in lib/modal.js — the same helper the
// modals already use for inline errors — so the marking, the aria-invalid and
// the clear-as-you-type behaviour are the app's existing ones, not new ones.
function shippoRateRules(opts) {
  const o = opts || {};
  const international = !!o.international;
  // resolveCountryCode, not normalizeCountryCode: the latter falls back to 'US'
  // and so would call every value supported, including the ones that are the
  // whole reason this check exists.
  const supported = o.isSupportedCountry || ((v) => !!resolveCountryCode(v));
  const filled = (v) => String(v ?? '').trim().length > 0;
  const positive = (v) => parseFloat(v) > 0;

  /** @type {Array<{ id: string, label: string, msg: string, test: (value: any, el?: Element) => boolean }>} */
  const rules = [
    { id: 'sf-name', label: 'Sender name', msg: 'Who is the parcel coming from?', test: filled },
  ];
  // Only asked for when it is genuinely required, so a domestic quote is never
  // blocked on a phone number no carrier will look at.
  if (international) {
    rules.push({ id: 'sf-phone', label: 'Sender phone', msg: 'International carriers need a sender phone for customs.', test: filled });
  }
  rules.push(
    { id: 'sf-street1', label: 'Sender street address', msg: 'Add the street the parcel ships from.', test: filled },
    { id: 'sf-city', label: 'Sender city', msg: 'Add the sending city.', test: filled },
  );
  if (o.originCountry === 'CA' || o.originCountry === 'US') {
    rules.push({ id: 'sf-state', label: 'Sender province / state', msg: 'Add the sending province or state.', test: filled });
  }
  rules.push(
    { id: 'sf-zip', label: 'Sender postal code', msg: 'Add the sending postal or zip code.', test: filled },
    { id: 'sf-country', label: 'Sender country', msg: 'Choose a country Shippo can rate from.', test: supported },
    { id: 'st-name', label: 'Recipient name', msg: 'Who is receiving the parcel?', test: filled },
  );
  if (international) {
    rules.push({ id: 'st-phone', label: 'Recipient phone', msg: 'International carriers need a recipient phone for customs.', test: filled });
  }
  rules.push(
    { id: 'st-street1', label: 'Recipient street address', msg: 'Add the street the parcel is going to.', test: filled },
    { id: 'st-city', label: 'Recipient city', msg: 'Add the destination city.', test: filled },
    { id: 'st-zip', label: 'Recipient postal code', msg: 'Add the destination postal or zip code.', test: filled },
    { id: 'st-country', label: 'Recipient country', msg: 'Choose a country Shippo can rate to.', test: supported },
    { id: 'sp-length', label: 'Parcel length', msg: 'Length has to be more than zero.', test: positive },
    { id: 'sp-width', label: 'Parcel width', msg: 'Width has to be more than zero.', test: positive },
    { id: 'sp-height', label: 'Parcel height', msg: 'Height has to be more than zero.', test: positive },
    { id: 'sp-weight', label: 'Parcel weight', msg: 'Weight has to be more than zero.', test: positive },
  );
  // Customs splits the parcel weight across the copies inside it, and Shippo
  // will not accept a copy lighter than 0.01. A box declared at less than that
  // per copy is a weight that was mistyped, so it is caught on the form rather
  // than as a 400 from the carrier after the publisher hits Calculate.
  if (international) {
    const qty = Math.max(1, parseInt(o.quantity, 10) || 1);
    rules.push({
      id: 'sp-weight',
      label: 'Parcel weight',
      msg: `Too light for ${qty} copies — customs needs at least ${(qty * 0.01).toFixed(2)} here.`,
      test: (v) => (parseFloat(v) || 0) >= qty * 0.01
    });
  }
  return rules;
}

/** The live state of the rate form: every rule, plus the ones failing now. */
export function shippoRateFormState() {
  const originCode = normalizeCountryCode($('sf-country')?.value || '');
  const destCode = normalizeCountryCode($('st-country')?.value || '');
  const international = !!(originCode && destCode) && isInternationalShipment(originCode, destCode);
  const rules = shippoRateRules({ international, originCountry: originCode, quantity: $('sp-qty')?.value });
  // A rule whose input is absent from the DOM is not a missing detail — it is a
  // form that has not rendered — so it never counts against the publisher.
  const missing = rules.filter(r => {
    const el = $(r.id);
    return !!el && !r.test(el.value, el);
  });
  return { rules, missing, international };
}

export function setCarrierTilePrice(carrier, amounts, /** @type {{ currency?: string, estimate?: boolean, fingerprint?: any }} */ { currency = 'CAD', estimate = false, fingerprint } = {}) {
  const valid = (amounts || []).map(Number).filter(n => Number.isFinite(n) && n > 0);
  _carrierTilePrices[carrier] = valid.length
    ? { amount: Math.min(...valid), currency, estimate, fingerprint: fingerprint ?? shippingFormFingerprint() }
    : null;
  renderCarrierTiles();
}

// The carriers whose current price is lowest, once at least two have been
// quoted for this form. Only real quotes in the same currency are compared:
// a Canada Post estimate is a guess, and CAD against USD is not a like-for-like
// figure. Ties mark every carrier on the lowest price.
function cheapestCarriers(fingerprint = shippingFormFingerprint()) {
  const quoted = Object.entries(_carrierTilePrices)
    .filter(([, p]) => p && p.fingerprint === fingerprint && !p.estimate && p.currency === 'CAD');
  if (quoted.length < 2) return [];
  const low = Math.min(...quoted.map(([, p]) => p.amount));
  const cheapest = [];
  for (const [key, p] of quoted) {
    if (Math.abs(p.amount - low) < 0.005) {
      cheapest.push(key);
    }
  }
  return cheapest;
}

export function renderCarrierTiles() {
  const tiles = document.querySelectorAll('#tab-shipping .ship-carrier[data-carrier]');
  if (!tiles.length) return;
  const connected = carrierConnections();
  const fingerprint = shippingFormFingerprint();
  const cheapest = cheapestCarriers(fingerprint);
  tiles.forEach(tile => {
    const key = tile.dataset.carrier;
    const off = !connected[key];
    tile.classList.toggle('is-unconnected', off);
    const status = tile.querySelector('.ship-carrier-status');
    // Canada Post still answers without an account, from its estimate table.
    if (status) status.textContent = !off ? ''
      : key === 'canadapost' ? 'Not connected: rough estimates only'
        : 'Not connected yet. Add it in Settings, Shipping.';
    const price = _carrierTilePrices[key];
    const fresh = !!price && price.fingerprint === fingerprint;
    const priceEl = tile.querySelector('.ship-carrier-price');
    if (priceEl) priceEl.textContent = fresh
      ? `${price.estimate ? 'About ' : 'From '}${price.amount.toFixed(2)} ${price.currency}`
      : '';
    const best = cheapest.includes(key);
    tile.classList.toggle('is-cheapest', best);
    const badge = tile.querySelector('.ship-carrier-badge');
    if (badge) badge.hidden = !best;
  });
  const abroad = $('ship-abroad-group');
  if (abroad) abroad.hidden = !shippoRateFormState().international;
}

/**
 * The line above the Calculate button: what the form still needs, updated as it
 * is typed, so nothing is discovered only after pressing the button.
 */
export function renderShippoRateReadiness() {
  const host = $('ship-rate-readiness');
  if (!host) return;
  renderCarrierTiles();
  screens.renderShippingWalkthroughSteps();
  const { missing } = shippoRateFormState();
  if (!missing.length) {
    draw(host, '<span class="pill green">✓ Ready to quote</span>'
      + '<span class="ship-readiness-note">Sender, recipient and parcel are all filled in.</span>');
    return;
  }
  const names = missing.map(r => r.label ?? 'A required detail');
  const shown = names.slice(0, 3).join(' · ');
  const rest = names.length > 3 ? ` · +${names.length - 3} more` : '';
  draw(host, `<span class="pill amber">● ${missing.length} still needed</span>`
    + `<span class="ship-readiness-note">${escapeHtml(shown + rest)}</span>`);
}

/**
 * Keeps the readiness line honest as the form is edited. Delegated from the tab
 * itself and bound once, the same shape as bindDestinationVerificationWatchers —
 * initShippingTab runs on every visit to the tab.
 */
export function bindRateReadinessWatchers() {
  const scope = $('tab-shipping');
  if (!scope || scope.dataset.rateReadyWatch === 'true') return;
  scope.dataset.rateReadyWatch = 'true';
  scope.addEventListener('input', renderShippoRateReadiness);
  scope.addEventListener('change', renderShippoRateReadiness);
}

export async function calculateShippoRates() {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }

  // Gather values
  const { sfName, sfCompany, sfPhone, sfStreet1, sfStreet2, sfCity, sfState, sfZip, sfCountryCode, stName, stCompany, stPhone, stStreet1, stStreet2, stCity, stState, stZip, stCountryCode, spLength, spWidth, spHeight, spDimUnit, spWeight, spWeightUnit } = readShippoForm();

  // Validation — mark the exact boxes that are empty rather than naming a whole
  // card and leaving the publisher to find them. Errors are cleared across the
  // whole tab first so a rule that no longer applies (the phone fields, once a
  // shipment stops being international) cannot leave a stale red box behind.
  clearFieldErrors($('tab-shipping') || document);
  const { rules, missing } = shippoRateFormState();
  if (missing.length) {
    validateFields(rules);
    // validateFields focuses the first failure; centre it too, because on a
    // phone the focused box can land under the sticky header.
    const firstEl = $(missing[0].id);
    const target = (firstEl && firstEl.closest && firstEl.closest('.form-group')) || firstEl;
    if (target && target.scrollIntoView) {
      try {
        target.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      } catch { /* older engines take no options object */ }
    }
    renderShippoRateReadiness();
    showToast(missing.length === 1
      ? `⚠️ ${missing[0].label} is still empty — it is highlighted below.`
      : `⚠️ ${missing.length} details are still missing — starting with ${missing[0].label}.`, 'warn', 5000);
    return;
  }
  renderShippoRateReadiness();
  // The tile price belongs to the form as it was when the quote was asked for.
  const quotedFor = shippingFormFingerprint();
  const shippoQuotedFor = shippoQuoteFingerprint();
  const labelOptions = readShippoLabelOptions();

  const isInternational = isInternationalShipment(sfCountryCode, stCountryCode);

  // Save Origin default if checked
  persistShippingOriginFromForm();

  const placeholder = $('ship-results-placeholder');
  const loading = $('ship-results-loading');
  const list = $('ship-results-list');

  if (placeholder) placeholder.style.display = 'none';
  if (loading) loading.style.display = 'flex';
  if (list) list.style.display = 'none';
  setShippoRatesQuote(null);
  renderShippingChargePrediction([]);

  try {
    const payload = shipmentRequest({ sfName, sfCompany, sfPhone, sfStreet1, sfStreet2, sfCity, sfState, sfZip, sfCountryCode, stName, stCompany, stPhone, stStreet1, stStreet2, stCity, stState, stZip, stCountryCode, spLength, spWidth, spHeight, spDimUnit, spWeight, spWeightUnit, labelOptions, isInternational });

    if (typeof confirmDialog === 'function') {
      const disc = carrierQuoteDisclosure('shippo');
      const proceed = await confirmDialog(disc.message, {
        title: disc.title,
        okLabel: 'Get Shippo rates',
        cancelLabel: 'Cancel',
      });
      if (!proceed) {
        if (loading) loading.style.display = 'none';
        if (placeholder) placeholder.style.display = 'flex';
        return;
      }
    }

    const resp = await fetch('https://api.goshippo.com/shipments/', {
      method: 'POST',
      headers: {
        'Authorization': `ShippoToken ${shippoKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (loading) loading.style.display = 'none';

    if (!resp.ok) {
      await showRateError(list, resp);
      return;
    }

    const data = await resp.json();
    const rates = data.rates || [];

    if (rates.length === 0) {
      if (list) {
        list.innerHTML = renderShippoDiagnostics(data, 'Verify that the address locations are serviceable, package weight is correct, and at least one carrier account can rate this route.');
        list.style.display = 'flex';
      }
      return;
    }

    // A return label's prices are not what to charge a customer, nor the
    // outgoing price the carrier tiles compare.
    if (!labelOptions.isReturn) renderShippingChargePrediction(rates);

    // ⚡ Bolt Optimization: Use a single O(N) imperative loop to find cheapest and fastest rates instead of O(N log N) multiple sorts
    const { cheapestRate, fastestId } = bestRates(rates);

    if (!labelOptions.isReturn) {
      setCarrierTilePrice('shippo', cheapestRate ? [cheapestRate.amount] : [], {
        currency: String(cheapestRate?.currency || 'CAD').toUpperCase(), fingerprint: quotedFor,
      });
    }

    if (isInternational && !labelOptions.isReturn) {
      calculateZonosDutiesHandler({ shippingAmount: cheapestRate ? parseFloat(cheapestRate.amount) : 15.00, carrierName: cheapestRate?.provider || '' }).catch(() => {});
    }

    const cheapestId = cheapestRate?.object_id;

    if (list) {
      // What the customer paid for shipping says nothing about a return label.
      showRates({ shippoQuotedFor, labelOptions, list, rates, fastestId, cheapestId });
    }

  } catch (err) {
    console.error(err);
    if (loading) loading.style.display = 'none';
    if (list) {
      draw(list, `<div class="card" style="border-color:var(--os-text-bad); background:var(--os-red); padding:1rem; color:var(--os-text-bad); font-weight:600; font-size:14px;">❌ Error fetching rates: ${escapeHtml(err.message)}</div>`);
      list.style.display = 'flex';
    }
  }
}

/** The form, as typed. */
function readShippoForm() {
  const sfName = $('sf-name').value.trim();
  const sfCompany = $('sf-company').value.trim();
  const sfPhone = $('sf-phone').value.trim();
  const sfStreet1 = $('sf-street1').value.trim();
  const sfStreet2 = $('sf-street2').value.trim();
  const sfCity = $('sf-city').value.trim();
  const sfState = $('sf-state').value.trim();
  const sfZip = $('sf-zip').value.trim();
  const sfCountry = $('sf-country').value;
  const sfCountryCode = normalizeCountryCode(sfCountry);

  const stName = $('st-name').value.trim();
  const stCompany = $('st-company').value.trim();
  const stPhone = $('st-phone').value.trim();
  const stStreet1 = $('st-street1').value.trim();
  const stStreet2 = $('st-street2').value.trim();
  const stCity = $('st-city').value.trim();
  const stState = $('st-state').value.trim();
  const stZip = $('st-zip').value.trim();
  const stCountry = $('st-country').value;
  const stCountryCode = normalizeCountryCode(stCountry);

  const spLength = parseFloat($('sp-length').value) || 0;
  const spWidth = parseFloat($('sp-width').value) || 0;
  const spHeight = parseFloat($('sp-height').value) || 0;
  const spDimUnit = $('sp-dim-unit').value;
  const spWeight = parseFloat($('sp-weight').value) || 0;
  const spWeightUnit = $('sp-weight-unit').value;
  return { sfName, sfCompany, sfPhone, sfStreet1, sfStreet2, sfCity, sfState, sfZip, sfCountryCode, stName, stCompany, stPhone, stStreet1, stStreet2, stCity, stState, stZip, stCountryCode, spLength, spWidth, spHeight, spDimUnit, spWeight, spWeightUnit };
}

/** What Shippo is asked. */
function shipmentRequest({ sfName, sfCompany, sfPhone, sfStreet1, sfStreet2, sfCity, sfState, sfZip, sfCountryCode, stName, stCompany, stPhone, stStreet1, stStreet2, stCity, stState, stZip, stCountryCode, spLength, spWidth, spHeight, spDimUnit, spWeight, spWeightUnit, labelOptions, isInternational }) {
  const payload = {
    address_from: {
      name: sfName,
      company: sfCompany,
      phone: sfPhone,
      street1: sfStreet1,
      street2: sfStreet2,
      city: sfCity,
      state: sfState,
      zip: sfZip,
      country: sfCountryCode
    },
    address_to: {
      name: stName,
      company: stCompany,
      phone: stPhone,
      street1: stStreet1,
      street2: stStreet2,
      city: stCity,
      state: stState,
      zip: stZip,
      country: stCountryCode
    },
    parcels: [toShippoParcel({
      length: spLength,
      width: spWidth,
      height: spHeight,
      distance_unit: spDimUnit,
      weight: spWeight,
      mass_unit: spWeightUnit
    })],
    async: false
  };

  const selectedOrderNumber = normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber);
  if (selectedOrderNumber) payload.metadata = `order_number:${selectedOrderNumber.slice(0, 100)}`;

  const extra = shippoLabelExtras(labelOptions);
  if (extra) payload.extra = extra;

  if (isInternational) {
    payload.customs_declaration = buildShippoCustomsDeclaration({ sfName, sfCountryCode, stCountryCode, spWeight, spWeightUnit });
  }
  return payload;
}

/** Says why Shippo gave no prices. */
async function showRateError(list, resp) {
  const errData = await resp.json().catch(() => null);
  let errMsg = `Shippo API Error ${resp.status}`;
  if (errData) {
    if (typeof errData === 'string') {
      errMsg += `: ${escapeHtml(errData)}`;
    } else if (Array.isArray(errData)) {
      errMsg += `: ${escapeHtml(errData.join(', '))}`;
    } else {
      const errors = [];
      for (const [key, val] of Object.entries(errData)) {
        errors.push(`${escapeHtml(key)}: ${escapeHtml(Array.isArray(val) ? val.join(', ') : JSON.stringify(val))}`);
      }
      errMsg += `<br><span style="font-size:13px; font-weight:normal; display:block; margin-top:8px;">${errors.join('<br>')}</span>`;
    }
  }
  if (list) {
    list.innerHTML = `<div class="card" style="border-color:var(--os-text-bad); background:var(--os-red); padding:1rem; color:var(--os-text-bad); font-size:14px; font-weight:600; line-height:1.45;">${errMsg}</div>`;
    list.style.display = 'flex';
  }
}

/** The cheapest and the fastest price. */
function bestRates(rates) {
  let cheapestRate = null;
  let minAmount = Infinity;
  let fastestId = null;
  let minDays = Infinity;

  for (let i = 0; i < rates.length; i++) {
    const r = rates[i];
    const amount = parseFloat(r.amount);
    if (amount < minAmount) {
      minAmount = amount;
      cheapestRate = r;
    }

    if (r.estimated_days != null) {
      const days = parseInt(r.estimated_days);
      if (days < minDays) {
        minDays = days;
        fastestId = r.object_id;
      }
    }
  }
  return { cheapestRate, fastestId };
}

/** Lists the prices. */
function showRates({ shippoQuotedFor, labelOptions, list, rates, fastestId, cheapestId }) {
  const customerPaid = labelOptions.isReturn ? null : selectedOrderShippingPaid();
  // Restore sorted rates for display in UI since we eliminated the explicit sort above
  const ratesForDisplay = [...rates].sort((a, b) => parseFloat(a.amount) - parseFloat(b.amount));
  const cadPrices = ratesForDisplay
    .filter(r => String(r.currency || '').toUpperCase() === 'CAD')
    .map(r => parseFloat(r.amount));
  const listNote = labelOptions.isReturn
    ? '<div class="tc-form-hint">Return label prices: the customer sends the parcel back to you.</div>'
    : rateCoverageNoteHtml(cadPrices, customerPaid);
  const quotedOrder = $('ship-prefill-dest')?.dataset.orderNumber || $('sp-order-num')?.value || '';
  const activePendingShippo = findPendingShippoBlock(TAX_CENTER.settings, quotedOrder);
  const pendingBannerHtml = activePendingShippo
    ? `<div class="cp-buy-blocked" role="alert"><span>${escapeHtml(describePendingShippoTx(activePendingShippo))}</span><button class="btn sm" type="button" data-shippo-check="1">Check existing shipment</button></div>`
    : '';
  list.innerHTML = pendingBannerHtml + listNote + ratesForDisplay.map(r => {
    const logoUrl = r.provider_image_75 || '';
    const isCheapest = r.object_id === cheapestId;
    const isFastest = r.object_id === fastestId && !isCheapest;

    let badgesHtml = '';
    if (isCheapest) badgesHtml += '<span class="rate-badge cheapest">Cheapest</span>';
    if (isFastest) badgesHtml += '<span class="rate-badge fastest">Fastest</span>';
    if (isCanadaPostRate(r)) badgesHtml += '<span class="rate-badge canada-post">Canada Post</span>';

    const transitDays = r.estimated_days
      ? `${r.estimated_days} ${parseInt(r.estimated_days) === 1 ? 'day' : 'days'}`
      : '';
    const transitInfo = [transitDays, r.duration_terms].filter(Boolean).join(' · ');

    return `
          <div class="rate-card">
            <div class="rate-info">
              <div class="rate-logo">
                ${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(r.provider)}">` : `<span style="font-size:12.5px; font-weight:700;">${escapeHtml(String(r.provider || '').slice(0, 3))}</span>`}
              </div>
              <div class="rate-details">
                <div style="display:flex; align-items:center; gap:8px;">
                  <span class="rate-carrier">${escapeHtml(r.provider)}</span>
                  <div class="rate-badges">${badgesHtml}</div>
                </div>
                <div class="rate-service">${escapeHtml(r.servicelevel.name)}</div>
                ${transitInfo ? `<div class="rate-transit">${escapeHtml(transitInfo)}</div>` : ''}
              </div>
            </div>
            <div class="rate-price-area">
              <div class="rate-price-stack">
                <div class="rate-price">${parseFloat(r.amount).toFixed(2)} ${escapeHtml(r.currency)}</div>
                ${rateCoverageTagHtml(parseFloat(r.amount), customerPaid, r.currency)}
              </div>
              <button class="btn gold sm rate-buy-btn" type="button" ${activePendingShippo ? 'disabled aria-disabled="true"' : ''} ${on.click('buyShippoLabel', String(r.object_id), String(r.provider), String(r.servicelevel.name), parseFloat(r.amount), String(r.currency))}><span aria-hidden="true">🏷️</span><span>Buy Label</span></button>
            </div>
          </div>
        `;
  }).join('');
  list.querySelector('[data-shippo-check]')?.addEventListener('click', async (ev) => {
    const button = ev.currentTarget;
    button.disabled = true;
    try {
      const outcome = await screens.checkPendingShippoPurchase(quotedOrder);
      // Another unfinished purchase can still be in the way: ask about that one next.
      const next = findPendingShippoBlock(TAX_CENTER.settings, quotedOrder);
      if (next) {
        const said = list.querySelector('.cp-buy-blocked span');
        if (said) said.textContent = describePendingShippoTx(next);
      } else if (outcome.status === 'resolved') {
        const banner = list.querySelector('.cp-buy-blocked');
        if (banner) banner.textContent = 'Existing label found and saved. Refresh rates if you need a separate parcel.';
      } else {
        list.querySelector('.cp-buy-blocked')?.remove();
        list.querySelectorAll('.rate-buy-btn').forEach(b => {
          b.disabled = false;
          b.removeAttribute('aria-disabled');
        });
      }
    } catch (e) {
      showToast(e.message, 'warn', 8000);
    } finally {
      button.disabled = false;
    }
  });
  list.style.display = 'flex';
  setShippoRatesQuote({ fingerprint: shippoQuotedFor, at: Date.now(), isReturn: labelOptions.isReturn });
}
