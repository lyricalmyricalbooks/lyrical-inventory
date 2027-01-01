// Picking an order fills in its parcel and gets its prices, without another click.
// Buying is always a separate press.
import { BOOKS } from '../core/store.js';
import { destinationFilledInCode } from './address-check.js';
import { hydrateShippingDestinationPhone } from './bigcartel.js';
import { calculateCanadaPostRatesHandler, hideCanadaPostRatesCard } from './canadapost-rates.js';
import { calculateChitChatsRatesHandler } from './chitchats.js';
import { onShippoDestCountryChange, updateShippoCustomsTotalHint } from './customs.js';
import { onShippoBookPresetChange, scaleShippoSpecsForQty } from './parcel-size.js';
import { getFallbackShippingPhone } from './shipping-orders.js';
import { calculateShippoRates, shippoRateFormState } from './shippo-rates.js';
import { resolveCountryCode } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { describeParcelPlan, orderParcelPlan } from '../lib/order-parcel-prefill.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { carrierConnections } from './carrier-accounts.js';
import { screens } from '../core/screens.js';
import { storageRead, storageSet } from '../data/device.js';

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
  return storageRead(AUTO_QUOTE_PREF_KEY) !== 'off';
}

function setShippoAutoQuote(enabled) {
  storageSet(AUTO_QUOTE_PREF_KEY, enabled ? 'on' : 'off');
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
  screens.renderShippoRateReadiness();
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

  draw(host, `<span class="ship-prefill-order">${escapeHtml(label)}</span>${pills.join('')}`);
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
  screens.renderShippingWalkthroughSteps();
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
    screens.renderShippoRateReadiness();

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

export {
  applyOrderParcelPlan,
  applyOrderPrefill,
  autoQuoteEnabled,
  calculateAllShippingRates,
  onShippoAutoQuoteToggle,
  onShippoPreFillDestChange,
  renderOrderPrefillSummary,
  setShippoAutoQuote,
};
