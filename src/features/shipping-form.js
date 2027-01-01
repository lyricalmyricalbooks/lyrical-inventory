// The parts of the shipping form every carrier shares: who it is from, the
// country lists, the connection line at the top and the four steps.
import { _carrierTilePrices, carrierConnections, shippingFormFingerprint } from './shippo-rates.js';
import { resolveCanadaPostEnvironment } from '../lib/carriers/canadapost.js';
import { countryOptions, normalizeCountryCode } from '../lib/countries.js';
import { escapeHtml } from '../lib/html.js';
import { storageSet } from '../lib/safe-storage.js';
import { isShippoTestKey } from '../lib/website-link.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { sheetsUrl } from '../core/sheet-address.js';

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

export {
  persistShippingOriginFromForm,
  populateCountryDatalist,
  populateCountrySelect,
  renderShippingHealthStrip,
  renderShippingWalkthroughSteps,
  savedShippingOrigin,
  setLastBoughtLabel,
  syncShipFolds,
};
