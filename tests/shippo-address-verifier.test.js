import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SHIPPING_WINDOW_NAMES } from '../src/lib/lazy-screen-names.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHarness } from './helpers/extract-decl.js';
import { escapeHtml } from '../src/lib/html.js';
import {
  SUGGEST_DELAY_MS,
  buildSuggestUrl,
  parseSuggestions,
  shouldSuggest,
} from '../src/lib/address-suggest.js';
import {
  ADDRESS_FIELD_LABELS,
  AUTO_VERIFY_DELAY_MS,
  SHIPPO_ADDRESSES_V1_URL,
  SHIPPO_VALIDATE_V2_URL,
  addressFromOrder,
  addressSignature,
  addressValidationBlocker,
  buildAddressValidationQuery,
  buildLegacyValidationPayload,
  countryFallbackWarning,
  describeShippoError,
  isDeliverable,
  normalizeAddressVerification,
  orderAddressPatch,
  persistableVerification,
  shouldAutoVerify,
  storedVerificationIsCurrent,
  verificationVerdict,
} from '../src/lib/address-verification.js';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// The verifier's fetch logic is the part no unit test of the parser can reach:
// which endpoint it calls, when it falls back, and what it puts on screen. It
// lives in a feature module that cannot be imported (main.js has top-level
// Firebase side effects), so it is lifted out of the source and run against
// injected dependencies and a real jsdom form.
const DEST_FIELDS = ['name', 'company', 'phone', 'street1', 'street2', 'city', 'state', 'zip'];

function mountDestinationForm(values = {}) {
  document.body.innerHTML = `
    ${DEST_FIELDS.map(f => `<input id="st-${f}">`).join('')}
    <select id="st-country"><option value="US">US</option><option value="CA">CA</option><option value="GB">GB</option></select>
    <button id="ship-verify-btn">🔍 Verify Address</button>
    <div id="ship-dest-verify-panel" class="addr-verify" hidden></div>
  `;
  Object.entries(values).forEach(([field, value]) => {
    const el = document.getElementById(`st-${field}`);
    if (el) el.value = value;
  });
}

const TORONTO = {
  name: 'Lyricalmyrical Books', street1: '456 Montrose Ave',
  city: 'Toronto', state: 'ON', zip: 'M6G 3H1', country: 'CA',
};

const MARKET_ST = {
  name: 'Wilson', street1: '731 Market Street', street2: '#200',
  city: 'San Francisco', state: 'CA', zip: '94103', country: 'US',
};

const V2_PARTIALLY_VALID = {
  recommended_address: {
    address_line_1: '731 Market St', address_line_2: 'Ste 200', city_locality: 'San Francisco',
    state_province: 'CA', postal_code: '94103-2005', country_code: 'US', name: 'Wilson',
    confidence_result: { score: 'high', code: 'postal_data_match', description: 'Verified to the most granular level possible.' },
  },
  analysis: {
    validation_result: {
      value: 'partially_valid',
      reasons: [{ code: 'address_abbreviation_fixed', type: 'correction', description: 'Address inputted was standardized.' }],
    },
    address_type: 'commercial',
  },
  geo: { latitude: 37.78677, longitude: -122.40437 },
};

const V2_INVALID = {
  analysis: {
    validation_result: {
      value: 'invalid',
      reasons: [{ code: 'zip_post_code_not_found', type: 'error', description: 'The ZIP Code could not be found.' }],
    },
    address_type: 'unknown',
  },
};

const V2_VALID_RESPONSE = {
  analysis: {
    validation_result: {
      value: 'valid',
      reasons: [{ code: 'address_found', type: 'info', description: 'The entire address is present in the database.' }],
    },
    address_type: 'residential',
  },
};

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function buildVerifier({ fetchImpl, taxCenter = { settings: { shippoKey: 'shippo_test_token' } } }) {
  const toasts = [];
  const harness = buildHarness({
    names: [
      'readShippoDestinationAddress',
      'currentDestinationVerification',
      'fetchShippoAddressVerification',
      'VERIFY_TONE_CLASS',
      'renderVerificationReasons',
      'renderVerificationCorrections',
      'renderDestinationVerification',
      'markDestinationVerificationStale',
      'autoVerifyCanRun',
      'scheduleAutoVerify',
      'onDestinationFieldEdited',
      'bindDestinationVerificationWatchers',
      'destinationFilledInCode',
      'dismissAddressVerification',
      'runDestinationVerification',
      'verifyDestinationAddress',
      'ensureDestinationVerified',
      'applyVerifiedAddressCorrections',
    ],
    deps: {
      $: (id) => document.getElementById(id),
      fetch: fetchImpl,
      TAX_CENTER: taxCenter,
      showToast: (message, type = 'ok') => { toasts.push({ message, type }); },
      // The real one maps display names to ISO codes; the form here already
      // holds codes, so identity is the honest stand-in.
      normalizeCountryCode: (code) => String(code || '').trim().toUpperCase(),
      onShippoDestCountryChange: () => {},
      // Applying a correction rewrites destination fields in code, so it also
      // refreshes the rate form's readiness line — no-op here.
      renderShippoRateReadiness: () => {},
      escapeHtml,
      console: { error: () => {}, warn: () => {} },
      ADDRESS_FIELD_LABELS,
      SHIPPO_ADDRESSES_V1_URL,
      SHIPPO_VALIDATE_V2_URL,
      addressSignature,
      addressValidationBlocker,
      buildAddressValidationQuery,
      buildLegacyValidationPayload,
      describeShippoError,
      isDeliverable,
      normalizeAddressVerification,
      shouldAutoVerify,
      AUTO_VERIFY_DELAY_MS,
      verificationVerdict,
    },
    moduleState: 'let _destVerification = null; let _autoVerifyTimer = null; let _verifyRun = 0;',
    returns: `{
      readShippoDestinationAddress,
      currentDestinationVerification,
      verifyDestinationAddress,
      applyVerifiedAddressCorrections,
      dismissAddressVerification,
      bindDestinationVerificationWatchers,
      renderDestinationVerification,
      destinationFilledInCode,
      ensureDestinationVerified,
    }`,
  });
  return { ...harness, toasts, panel: () => document.getElementById('ship-dest-verify-panel') };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('destination address verifier — endpoint selection', () => {
  it('calls Shippo v2 with the renamed query fields and no auth token in the URL', async () => {
    mountDestinationForm(MARKET_ST);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID));
    const verifier = buildVerifier({ fetchImpl });

    await verifier.verifyDestinationAddress();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url.startsWith(`${SHIPPO_VALIDATE_V2_URL}?`)).toBe(true);
    const query = new URL(url).searchParams;
    expect(query.get('address_line_1')).toBe('731 Market Street');
    expect(query.get('postal_code')).toBe('94103');
    expect(query.get('country_code')).toBe('US');
    // The token belongs in the header; a URL is logged and cached.
    expect(url).not.toContain('shippo_test_token');
    expect(init.headers.Authorization).toBe('ShippoToken shippo_test_token');
  });

  it('falls back to the legacy validator when v2 is not available to the token', async () => {
    mountDestinationForm(TORONTO);
    const fetchImpl = vi.fn(async (url) => (
      String(url).includes('/v2/')
        ? jsonResponse({ detail: 'Not found.' }, 404)
        : jsonResponse({ ...TORONTO, validation_results: { is_valid: true, messages: [] } })
    ));
    const verifier = buildVerifier({ fetchImpl });

    await verifier.verifyDestinationAddress();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [legacyUrl, legacyInit] = fetchImpl.mock.calls[1];
    expect(legacyUrl).toBe(SHIPPO_ADDRESSES_V1_URL);
    expect(legacyInit.method).toBe('POST');
    expect(JSON.parse(legacyInit.body).validate).toBe(true);
    expect(verifier.panel().className).toContain('ok');
    expect(verifier.panel().innerHTML).toContain('Shippo legacy');
  });

  it('does not double up on a rate limit or an outage', async () => {
    mountDestinationForm(TORONTO);
    const fetchImpl = vi.fn(async () => jsonResponse({ detail: 'Throttled' }, 429));
    const verifier = buildVerifier({ fetchImpl });

    await verifier.verifyDestinationAddress();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(verifier.toasts.at(-1).type).toBe('err');
    expect(verifier.panel().hidden).toBe(true);
  });

  it('reports both failures when the fallback fails too', async () => {
    mountDestinationForm(TORONTO);
    const fetchImpl = vi.fn(async (url) => jsonResponse({ detail: 'nope' }, String(url).includes('/v2/') ? 403 : 500));
    const verifier = buildVerifier({ fetchImpl });

    await verifier.verifyDestinationAddress();

    expect(verifier.toasts.at(-1).message).toMatch(/403/);
    expect(verifier.toasts.at(-1).message).toMatch(/500/);
  });
});

describe('destination address verifier — guard rails', () => {
  it('refuses to call Shippo without an API key', async () => {
    mountDestinationForm(TORONTO);
    const fetchImpl = vi.fn();
    const verifier = buildVerifier({ fetchImpl, taxCenter: { settings: {} } });

    await verifier.verifyDestinationAddress();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });

  it('refuses to call Shippo with an address it will reject, and says which field is missing', async () => {
    mountDestinationForm({ city: 'Toronto', country: 'CA' });
    const fetchImpl = vi.fn();
    const verifier = buildVerifier({ fetchImpl });

    await verifier.verifyDestinationAddress();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).message).toMatch(/street/i);
  });

  it('re-enables the verify button after a failure', async () => {
    mountDestinationForm(TORONTO);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => { throw new Error('offline'); }) });

    await verifier.verifyDestinationAddress();

    const button = document.getElementById('ship-verify-btn');
    expect(button.disabled).toBe(false);
    expect(button.innerHTML).toContain('Verify Address');
  });
});

describe('destination address verifier — verdict panel', () => {
  it('shows the verdict, its reasons and the suggested corrections', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });

    await verifier.verifyDestinationAddress();
    const panel = verifier.panel();

    expect(panel.hidden).toBe(false);
    expect(panel.className).toContain('warn');
    expect(panel.innerHTML).toContain('Needs corrections');
    expect(panel.innerHTML).toContain('high confidence');
    expect(panel.innerHTML).toContain('commercial');
    expect(panel.innerHTML).toContain('Address inputted was standardized.');
    expect(panel.innerHTML).toContain('731 Market St');
    expect(panel.innerHTML).toContain('applyVerifiedAddressCorrections()');
  });

  it('flags an undeliverable address in the error tone with nothing to apply', async () => {
    mountDestinationForm({ street1: '99999 Nowhere Fake Street', city: 'Springfield', state: 'ZZ', zip: '00000', country: 'US' });
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_INVALID)) });

    await verifier.verifyDestinationAddress();
    const panel = verifier.panel();

    expect(panel.className).toContain('err');
    expect(panel.innerHTML).toContain('Undeliverable');
    expect(panel.innerHTML).not.toContain('applyVerifiedAddressCorrections()');
  });

  it('escapes what Shippo sends back rather than injecting it', async () => {
    mountDestinationForm(TORONTO);
    const verifier = buildVerifier({
      fetchImpl: vi.fn(async () => jsonResponse({
        analysis: {
          validation_result: {
            value: 'invalid',
            reasons: [{ code: 'x', type: 'error', description: '<img src=x onerror="alert(1)">' }],
          },
        },
      })),
    });

    await verifier.verifyDestinationAddress();

    expect(verifier.panel().innerHTML).not.toContain('<img');
    expect(verifier.panel().querySelector('img')).toBeNull();
    expect(verifier.panel().innerHTML).toContain('&lt;img');
  });

  it('clears the panel when dismissed', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });

    await verifier.verifyDestinationAddress();
    verifier.dismissAddressVerification();

    expect(verifier.panel().hidden).toBe(true);
    expect(verifier.panel().innerHTML).toBe('');
  });
});

describe('destination address verifier — staleness', () => {
  it('marks the verdict stale and withdraws the corrections once the address is edited', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });
    verifier.bindDestinationVerificationWatchers();

    await verifier.verifyDestinationAddress();
    expect(verifier.panel().className).not.toContain('stale');

    const city = document.getElementById('st-city');
    city.value = 'Oakland';
    city.dispatchEvent(new window.Event('input'));

    expect(verifier.panel().className).toContain('stale');
    // With a key and a connection the edit is re-checked on its own.
    expect(verifier.panel().innerHTML).toContain('checking it again');
    // A stale verdict must not still be offering to rewrite the form.
    expect(verifier.panel().innerHTML).not.toContain('applyVerifiedAddressCorrections()');
  });

  it('stops vouching for an edited address when a label purchase asks', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_INVALID)) });

    await verifier.verifyDestinationAddress();
    expect(isDeliverable(verifier.currentDestinationVerification().result)).toBe(false);

    document.getElementById('st-street1').value = '1 Real Street';
    expect(verifier.currentDestinationVerification()).toBeNull();
  });

  it('binds each field only once across repeated tab visits', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });
    const city = document.getElementById('st-city');
    const addSpy = vi.spyOn(city, 'addEventListener');

    verifier.bindDestinationVerificationWatchers();
    verifier.bindDestinationVerificationWatchers();
    verifier.bindDestinationVerificationWatchers();

    expect(addSpy).toHaveBeenCalledTimes(2); // input + change, once
  });
});

describe('destination address verifier — checks on its own', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const type = (field, value) => {
    const el = document.getElementById(`st-${field}`);
    el.value = value;
    el.dispatchEvent(new window.Event('input'));
  };

  it('checks a complete address once the typing stops, without a toast', async () => {
    mountDestinationForm({ ...MARKET_ST, zip: '' });
    const fetchImpl = vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID));
    const verifier = buildVerifier({ fetchImpl });
    verifier.bindDestinationVerificationWatchers();

    type('zip', '9');
    type('zip', '94');
    type('zip', '94103');
    await vi.advanceTimersByTimeAsync(AUTO_VERIFY_DELAY_MS - 1);
    expect(fetchImpl).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(verifier.panel().hidden).toBe(false);
    expect(verifier.panel().innerHTML).toContain('Needs corrections');
    expect(verifier.toasts).toHaveLength(0);
  });

  it('sends nothing for an address that is not complete yet', async () => {
    mountDestinationForm({ name: 'Wilson', country: 'US' });
    const fetchImpl = vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID));
    const verifier = buildVerifier({ fetchImpl });
    verifier.bindDestinationVerificationWatchers();

    type('street1', '731 Market');
    await vi.advanceTimersByTimeAsync(AUTO_VERIFY_DELAY_MS * 2);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(verifier.panel().hidden).toBe(true);
  });

  it('does not check the same address twice', async () => {
    mountDestinationForm(MARKET_ST);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID));
    const verifier = buildVerifier({ fetchImpl });
    verifier.bindDestinationVerificationWatchers();

    type('city', 'San Francisco');
    await vi.advanceTimersByTimeAsync(AUTO_VERIFY_DELAY_MS);
    type('city', 'San Francisco');
    await vi.advanceTimersByTimeAsync(AUTO_VERIFY_DELAY_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('says it is re-checking, not "verify again", while an edit waits for its check', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });
    verifier.bindDestinationVerificationWatchers();
    await verifier.verifyDestinationAddress();

    type('city', 'Oakland');
    expect(verifier.panel().innerHTML).toContain('checking it again');
  });

  it('checks an address an order filled in, and drops the old verdict', async () => {
    mountDestinationForm(MARKET_ST);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_INVALID));
    const verifier = buildVerifier({ fetchImpl });
    await verifier.verifyDestinationAddress();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    Object.entries(TORONTO).forEach(([f, v]) => { document.getElementById(`st-${f}`).value = v; });
    verifier.destinationFilledInCode();
    expect(verifier.panel().hidden).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTO_VERIFY_DELAY_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[1][0])).toContain('Toronto');
  });

  it('drops an answer that arrives after the address was cleared', async () => {
    mountDestinationForm(MARKET_ST);
    let release;
    const fetchImpl = vi.fn(() => new Promise(resolve => { release = () => resolve(jsonResponse(V2_INVALID)); }));
    const verifier = buildVerifier({ fetchImpl });

    const pending = verifier.verifyDestinationAddress();
    verifier.dismissAddressVerification();
    release();
    await pending;
    expect(verifier.currentDestinationVerification()).toBeNull();
    expect(verifier.panel().hidden).toBe(true);
  });
});

describe('destination address verifier — before a label is bought', () => {
  it('checks an address nobody checked yet', async () => {
    mountDestinationForm(MARKET_ST);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_INVALID));
    const verifier = buildVerifier({ fetchImpl });

    const { record, error } = await verifier.ensureDestinationVerified();
    expect(error).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(isDeliverable(record.result)).toBe(false);
  });

  it('reuses a verdict that still matches the form', async () => {
    mountDestinationForm(MARKET_ST);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID));
    const verifier = buildVerifier({ fetchImpl });
    await verifier.verifyDestinationAddress();

    const { record } = await verifier.ensureDestinationVerified();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(record.result.status).toBe('partially_valid');
  });

  it('reports a failed check so the purchase can ask instead of buying blind', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse({ detail: 'down' }, 503)) });

    const { record, error } = await verifier.ensureDestinationVerified();
    expect(record).toBeUndefined();
    expect(error.message).toContain('503');
  });

  it('does not call Shippo for an incomplete address', async () => {
    mountDestinationForm({ name: 'Wilson', country: 'US' });
    const fetchImpl = vi.fn();
    const verifier = buildVerifier({ fetchImpl });

    expect(await verifier.ensureDestinationVerified()).toEqual({});
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('shouldAutoVerify', () => {
  it('needs a key, a connection, a complete address and a new one', () => {
    const sig = addressSignature(MARKET_ST);
    expect(shouldAutoVerify({ address: MARKET_ST, hasKey: true, online: true })).toBe(true);
    expect(shouldAutoVerify({ address: MARKET_ST, hasKey: false, online: true })).toBe(false);
    expect(shouldAutoVerify({ address: MARKET_ST, hasKey: true, online: false })).toBe(false);
    expect(shouldAutoVerify({ address: { ...MARKET_ST, street1: '' }, hasKey: true })).toBe(false);
    expect(shouldAutoVerify({ address: MARKET_ST, hasKey: true, lastSignature: sig })).toBe(false);
  });
});

describe('destination address verifier — applying corrections', () => {
  it('writes only the fields Shippo changed', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });

    await verifier.verifyDestinationAddress();
    verifier.applyVerifiedAddressCorrections();

    expect(document.getElementById('st-street1').value).toBe('731 Market St');
    expect(document.getElementById('st-street2').value).toBe('Ste 200');
    expect(document.getElementById('st-zip').value).toBe('94103-2005');
    // Untouched by the recommendation, so untouched on the form.
    expect(document.getElementById('st-city').value).toBe('San Francisco');
    expect(document.getElementById('st-name').value).toBe('Wilson');
  });

  it('re-pins the verdict to the corrected address instead of offering the same changes twice', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });

    await verifier.verifyDestinationAddress();
    verifier.applyVerifiedAddressCorrections();

    const panel = verifier.panel();
    expect(panel.className).not.toContain('stale');
    expect(panel.innerHTML).not.toContain('applyVerifiedAddressCorrections()');
    expect(verifier.currentDestinationVerification()).not.toBeNull();
  });

  it('will not overwrite the form from a verdict the user has already moved past', async () => {
    mountDestinationForm(MARKET_ST);
    const verifier = buildVerifier({ fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)) });

    await verifier.verifyDestinationAddress();
    document.getElementById('st-street1').value = '900 Somewhere Else Ave';
    verifier.applyVerifiedAddressCorrections();

    expect(document.getElementById('st-street1').value).toBe('900 Somewhere Else Ave');
    expect(document.getElementById('st-zip').value).toBe('94103');
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });
});

// ─── Verifying from the shipping ledger ───────────────────────────────────

function buildLedgerVerifier({ fetchImpl, states, saveState = vi.fn(async () => {}), confirmDialog = vi.fn(async () => true) }) {
  const toasts = [];
  const harness = buildHarness({
    names: [
      'ledgerOrderAddress',
      'findLedgerOrder',
      'fetchShippoAddressVerification',
      'verifyOrderAddressRecord',
      'verifyLedgerOrderAddress',
      'batchVerifyLedgerAddresses',
      'applyLedgerAddressCorrections',
      'renderLedgerVerifyCell',
    ],
    deps: {
      $: (id) => document.getElementById(id),
      fetch: fetchImpl,
      states,
      saveState,
      confirmDialog,
      TAX_CENTER: { settings: { shippoKey: 'shippo_test_token' } },
      showToast: (message, type = 'ok') => { toasts.push({ message, type }); },
      escapeHtml,
      console: { error: () => {}, warn: () => {} },
      renderHist: vi.fn(),
      renderShippingAnalysisHub: vi.fn(),
      SHIPPO_ADDRESSES_V1_URL,
      SHIPPO_VALIDATE_V2_URL,
      addressFromOrder,
      addressSignature,
      addressValidationBlocker,
      buildAddressValidationQuery,
      buildLegacyValidationPayload,
      countryFallbackWarning,
      describeShippoError,
      isDeliverable,
      normalizeAddressVerification,
      orderAddressPatch,
      // Stands in for main.js's map-backed version: same contract — always a
      // 2-letter code, 'US' when it cannot place the value.
      normalizeCountryCode: (code) => {
        const raw = String(code || '').trim();
        const known = { canada: 'CA', 'united kingdom': 'GB', 'united states': 'US', germany: 'DE' };
        if (known[raw.toLowerCase()]) return known[raw.toLowerCase()];
        if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
        return 'US';
      },
      persistableVerification,
      storedVerificationIsCurrent,
      verificationVerdict,
    },
    returns: `{
      verifyLedgerOrderAddress,
      batchVerifyLedgerAddresses,
      applyLedgerAddressCorrections,
      renderLedgerVerifyCell,
      ledgerOrderAddress,
    }`,
  });
  return { ...harness, toasts, saveState, confirmDialog };
}

function ledgerOrder(overrides = {}) {
  return {
    id: 'ord-1', num: '#DTWO-539860', bookId: 'collective',
    // Matches V2_PARTIALLY_VALID's recommended_address.name: Shippo echoes the
    // name it was sent, so a mismatch here would fake a correction.
    shipName: 'Wilson', shipAddr1: '731 Market Street', shipAddr2: '#200',
    shipCity: 'San Francisco', shipProvince: 'CA', shipPostal: '94103', shipCountry: 'US',
    ...overrides,
  };
}

describe('verifying an address from the shipping ledger', () => {
  it('writes the verdict onto the order and saves the book once', async () => {
    const order = ledgerOrder();
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)),
      states: { collective: { hist: [order] } },
    });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(order.addrVerify.status).toBe('partially_valid');
    expect(order.addrVerify.corrections.map(c => c.field)).toEqual(['street1', 'street2', 'zip']);
    expect(verifier.saveState).toHaveBeenCalledTimes(1);
    expect(verifier.saveState).toHaveBeenCalledWith('collective');
  });

  it('does not call Shippo for an order with no street address', async () => {
    const order = ledgerOrder({ shipAddr1: '' });
    const fetchImpl = vi.fn();
    const verifier = buildLedgerVerifier({ fetchImpl, states: { collective: { hist: [order] } } });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(order.addrVerify).toBeUndefined();
    expect(verifier.saveState).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });

  it('leaves the order untouched when Shippo cannot be reached', async () => {
    const order = ledgerOrder();
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => { throw new Error('offline'); }),
      states: { collective: { hist: [order] } },
    });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(order.addrVerify).toBeUndefined();
    expect(verifier.saveState).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).type).toBe('err');
  });
});

describe('batch verifying selected ledger rows', () => {
  function mountSelection(values) {
    document.body.innerHTML = `
      <div id="ship-analysis-batch-actions"><button id="ship-analysis-batch-verify">⌖ Verify addresses</button></div>
      ${values.map(v => `<input type="checkbox" class="ship-order-checkbox" value="${v}" checked>`).join('')}
    `;
  }

  it('verifies every selected order but saves each book only once', async () => {
    const a = ledgerOrder({ id: 'a', num: '#A' });
    const b = ledgerOrder({ id: 'b', num: '#B' });
    const c = ledgerOrder({ id: 'c', num: '#C' });
    mountSelection(['collective|a', 'collective|b', 'hound|c']);
    const fetchImpl = vi.fn(async () => jsonResponse(V2_VALID_RESPONSE));
    const verifier = buildLedgerVerifier({
      fetchImpl,
      states: { collective: { hist: [a, b] }, hound: { hist: [c] } },
    });

    await verifier.batchVerifyLedgerAddresses();

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect([a, b, c].every(o => o.addrVerify?.status === 'valid')).toBe(true);
    expect(verifier.saveState).toHaveBeenCalledTimes(2);
    expect(verifier.saveState.mock.calls.flat().sort()).toEqual(['collective', 'hound']);
  });

  it('finishes the run when one address fails, and counts it', async () => {
    const a = ledgerOrder({ id: 'a', num: '#A', shipPostal: '00001' });
    const b = ledgerOrder({ id: 'b', num: '#B', shipPostal: '94103' });
    mountSelection(['collective|a', 'collective|b']);
    const verifier = buildLedgerVerifier({
      // Fails on both endpoints for order A: a thrown v2 call is a fallback
      // trigger, so failing only the first request would still succeed via v1.
      fetchImpl: vi.fn(async (url, init) => {
        const payload = `${url} ${init?.body || ''}`;
        if (payload.includes('00001')) throw new Error('boom');
        return jsonResponse(V2_VALID_RESPONSE);
      }),
      states: { collective: { hist: [a, b] } },
    });

    await verifier.batchVerifyLedgerAddresses();

    const summary = verifier.toasts.at(-1).message;
    expect(summary).toMatch(/Verified 1 address/);
    expect(summary).toMatch(/1 failed/);
    expect(verifier.saveState).toHaveBeenCalledTimes(1);
  });

  it('reports undeliverable addresses in the summary', async () => {
    const a = ledgerOrder({ id: 'a', num: '#A' });
    mountSelection(['collective|a']);
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(V2_INVALID)),
      states: { collective: { hist: [a] } },
    });

    await verifier.batchVerifyLedgerAddresses();

    expect(verifier.toasts.at(-1).message).toMatch(/1 undeliverable/);
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });

  it('says so rather than calling Shippo when nothing is selected', async () => {
    document.body.innerHTML = '<div id="ship-analysis-batch-actions"></div>';
    const fetchImpl = vi.fn();
    const verifier = buildLedgerVerifier({ fetchImpl, states: {} });

    await verifier.batchVerifyLedgerAddresses();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });
});

describe('applying ledger corrections to the order record', () => {
  async function verified(overrides) {
    const order = ledgerOrder(overrides);
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)),
      states: { collective: { hist: [order] } },
    });
    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');
    verifier.saveState.mockClear();
    return { order, verifier };
  }

  it('writes Shippo’s standardized text to the stored shipAddr fields', async () => {
    const { order, verifier } = await verified();

    await verifier.applyLedgerAddressCorrections('collective', 'ord-1');

    expect(order.shipAddr1).toBe('731 Market St');
    expect(order.shipAddr2).toBe('Ste 200');
    expect(order.shipPostal).toBe('94103-2005');
    // Not part of the recommendation, so not rewritten.
    expect(order.shipCity).toBe('San Francisco');
    expect(verifier.saveState).toHaveBeenCalledWith('collective');
  });

  it('spends the corrections so the same fix is not offered twice', async () => {
    const { order, verifier } = await verified();

    await verifier.applyLedgerAddressCorrections('collective', 'ord-1');

    expect(order.addrVerify.corrections).toEqual([]);
    expect(storedVerificationIsCurrent(order.addrVerify, verifier.ledgerOrderAddress(order))).toBe(true);
  });

  it('refuses to apply a verdict the order has moved past', async () => {
    const { order, verifier } = await verified();
    order.shipAddr1 = '900 Somewhere Else Ave';

    await verifier.applyLedgerAddressCorrections('collective', 'ord-1');

    expect(order.shipAddr1).toBe('900 Somewhere Else Ave');
    expect(order.shipPostal).toBe('94103');
    expect(verifier.saveState).not.toHaveBeenCalled();
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });

  it('writes nothing when the confirmation is declined', async () => {
    const order = ledgerOrder();
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(V2_PARTIALLY_VALID)),
      states: { collective: { hist: [order] } },
      confirmDialog: vi.fn(async () => false),
    });
    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');
    verifier.saveState.mockClear();

    await verifier.applyLedgerAddressCorrections('collective', 'ord-1');

    expect(order.shipAddr1).toBe('731 Market Street');
    expect(verifier.saveState).not.toHaveBeenCalled();
  });
});

describe('the ledger row’s verify cell', () => {
  function cellFor(order) {
    const verifier = buildLedgerVerifier({ fetchImpl: vi.fn(), states: {} });
    return verifier.renderLedgerVerifyCell(order);
  }

  it('offers a verify button on an unchecked order', () => {
    const html = cellFor(ledgerOrder());
    expect(html).toContain('verifyLedgerOrderAddress(');
    expect(html).toContain('Verify address');
  });

  it('says so instead of offering a check it cannot run', () => {
    const html = cellFor(ledgerOrder({ shipAddr1: '' }));
    expect(html).toContain('No address');
    expect(html).not.toContain('verifyLedgerOrderAddress(');
    // Wrapped, or the Recipient cell's span rule truncates it to an ellipsis.
    expect(html.startsWith('<div class="ship-verify-cell"')).toBe(true);
  });

  it('shows the stored verdict and a fix button when corrections are pending', () => {
    const order = ledgerOrder();
    order.addrVerify = persistableVerification(
      normalizeAddressVerification(V2_PARTIALLY_VALID, addressFromOrder(order)),
      addressSignature(addressFromOrder(order)),
    );
    const html = cellFor(order);
    expect(html).toContain('Needs corrections');
    expect(html).toContain('applyLedgerAddressCorrections(');
    expect(html).toContain('Fix 3');
  });

  it('falls back to re-verify once the order is edited past its verdict', () => {
    const order = ledgerOrder();
    order.addrVerify = persistableVerification(
      normalizeAddressVerification(V2_PARTIALLY_VALID, addressFromOrder(order)),
      addressSignature(addressFromOrder(order)),
    );
    const edited = { ...order, shipPostal: '94104' };
    const html = cellFor(edited);
    expect(html).toContain('Re-verify address');
    expect(html).not.toContain('applyLedgerAddressCorrections(');
    expect(html).not.toContain('Needs corrections');
  });

  it('escapes an order number rather than letting it break the handler', () => {
    const html = cellFor(ledgerOrder({ id: `x' onmouseover='alert(1)`, shipName: 'X' }));
    expect(html).not.toContain("onmouseover='alert(1)");
    expect(html).toContain('&#39;');
  });
});

// Regression suite for the 422 that hit a real order: the ledger stored
// "Canada" while Shippo's country_code is an ISO alpha-2 enum, and only the
// Destination card was normalizing on the way in.
describe('ledger country normalization', () => {
  it('sends the ISO code when the order stores a country display name', async () => {
    const order = ledgerOrder({ shipCountry: 'Canada', shipPostal: 'M6G 3H1', shipProvince: 'ON', shipCity: 'Toronto' });
    const fetchImpl = vi.fn(async () => jsonResponse(V2_VALID_RESPONSE));
    const verifier = buildLedgerVerifier({ fetchImpl, states: { collective: { hist: [order] } } });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const query = new URL(fetchImpl.mock.calls[0][0]).searchParams;
    expect(query.get('country_code')).toBe('CA');
    expect(order.addrVerify.status).toBe('valid');
  });

  it('keeps the stored verdict current — the signature is normalized on both sides', async () => {
    const order = ledgerOrder({ shipCountry: 'Canada' });
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(V2_VALID_RESPONSE)),
      states: { collective: { hist: [order] } },
    });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    // The bug this guards: comparing a normalized signature against a
    // re-derived raw one made every verdict read as stale the instant it saved.
    expect(storedVerificationIsCurrent(order.addrVerify, verifier.ledgerOrderAddress(order))).toBe(true);
    expect(verifier.renderLedgerVerifyCell(order)).not.toContain('Re-verify address');
  });

  it('refuses rather than checking a UK address against US postal data', async () => {
    const order = ledgerOrder({ shipCountry: 'Britain', shipCity: 'London', shipPostal: 'SW1A 1AA' });
    const fetchImpl = vi.fn();
    const verifier = buildLedgerVerifier({ fetchImpl, states: { collective: { hist: [order] } } });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(order.addrVerify).toBeUndefined();
    expect(verifier.toasts.at(-1).message).toMatch(/Britain/);
    expect(verifier.toasts.at(-1).type).toBe('warn');
  });

  it('falls back to the legacy validator on a 422 instead of giving up', async () => {
    const order = ledgerOrder();
    const fetchImpl = vi.fn(async (url) => (
      String(url).includes('/v2/')
        ? jsonResponse({ detail: [{ type: 'enum', loc: ['query', 'country_code'], msg: 'Input should be ...' }] }, 422)
        : jsonResponse({ validation_results: { is_valid: true, messages: [] } })
    ));
    const verifier = buildLedgerVerifier({ fetchImpl, states: { collective: { hist: [order] } } });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(order.addrVerify.source).toBe('v1');
  });

  it('reports a readable error rather than a wall of country codes', async () => {
    const order = ledgerOrder();
    const enumBody = { detail: [{ type: 'enum', loc: ['query', 'country_code'], msg: `Input should be ${Array.from({ length: 200 }, (_, i) => `'C${i}'`).join(', ')}` }] };
    const verifier = buildLedgerVerifier({
      fetchImpl: vi.fn(async () => jsonResponse(enumBody, 422)),
      states: { collective: { hist: [order] } },
    });

    await verifier.verifyLedgerOrderAddress('collective', 'ord-1');

    const message = verifier.toasts.at(-1).message;
    expect(message).toContain('country_code');
    expect(message.length).toBeLessThan(400);
  });
});

describe('verifier wiring', () => {
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  const shippingJs = fs.readFileSync(path.join(root, 'src/features/shipping.js'), 'utf8');
  const styleCss = readStyles();

  it('has the verify button and the panel it renders into', () => {
    expect(indexHtml).toContain('id="ship-verify-btn"');
    expect(indexHtml).toContain('onclick="verifyDestinationAddress()"');
    expect(indexHtml).toContain('id="ship-dest-verify-panel"');
  });

  it('replaced the toast-only validator rather than leaving both wired up', () => {
    expect(mainJs).not.toContain('validateDestinationAddress');
    expect(indexHtml).not.toContain('validateDestinationAddress');
  });

  it('exposes every handler the panel emits', () => {
    expect(SHIPPING_WINDOW_NAMES).toEqual(expect.arrayContaining(['verifyDestinationAddress', 'applyVerifiedAddressCorrections', 'dismissAddressVerification']));
  });

  it('keeps the label purchase guarded by the verdict', () => {
    expect(shippingJs).toContain('currentDestinationVerification()');
    expect(shippingJs).toMatch(/isDeliverable\(verification\.result\)/);
  });

  it('styles every tone the verdict panel can take', () => {
    ['.addr-verify.ok', '.addr-verify.warn', '.addr-verify.err', '.addr-verify.stale'].forEach(selector => {
      expect(styleCss).toContain(selector);
    });
  });
});

// ─── Street-address suggestions ───────────────────────────────────────────
// Photon answers GeoJSON; only `properties` matters here.
const photon = (...props) => ({ features: props.map(properties => ({ type: 'Feature', properties })) });
const MONTROSE = {
  osm_key: 'place', housenumber: '456', street: 'Montrose Avenue', city: 'Toronto',
  state: 'Ontario', postcode: 'M6G 3H1', countrycode: 'CA', country: 'Canada',
};
const MARKET = {
  osm_key: 'building', housenumber: '731', street: 'Market Street', city: 'San Francisco',
  state: 'California', postcode: '94103', countrycode: 'US',
};
// Lifted out of the feature module (which can't be imported in a test) and run
// against a real jsdom form, the way the Shippo verifier tests do it.

function mountSuggestForm() {
  document.body.innerHTML = `
    <div class="addr-suggest-wrap">
      <input id="st-street1">
      <div id="st-street1-suggest" class="addr-suggest" role="listbox" hidden></div>
    </div>
    <input id="st-street2" value="#200"><input id="st-city"><input id="st-state"><input id="st-zip">
    <select id="st-country"><option value="US">US</option><option value="CA">CA</option></select>
  `;
}

function buildBox(fetchImpl) {
  const calls = { edited: 0, country: 0, readiness: 0 };
  const harness = buildHarness({
    names: [
      'addressSuggestBox',
      'closeAddressSuggestions',
      'renderAddressSuggestions',
      'fetchAddressSuggestions',
      'onStreetInputForSuggestions',
      'onStreetKeydownForSuggestions',
      'pickAddressSuggestion',
      'bindAddressSuggestions',
    ],
    deps: {
      $: (id) => document.getElementById(id),
      fetch: fetchImpl,
      escapeHtml,
      // The app's action registry is one per page; each test box gets its own
      // stand-in so a handler from an earlier test can't answer the click.
      registerActions: (handlers) => {
        box().addEventListener('click', (event) => {
          const el = event.target.closest('[data-action]');
          if (el && handlers[el.dataset.action]) handlers[el.dataset.action](el, event);
        });
      },
      registeredActions: () => [],
      buildSuggestUrl,
      parseSuggestions,
      shouldSuggest,
      SUGGEST_DELAY_MS,
      onShippoDestCountryChange: () => { calls.country++; },
      onDestinationFieldEdited: () => { calls.edited++; },
      renderShippoRateReadiness: () => { calls.readiness++; },
      console: { warn: () => {}, error: () => {} },
    },
    moduleState: 'let _suggestTimer = null; let _suggestAbort = null; let _suggestions = []; let _suggestActive = -1;',
    returns: '{ bindAddressSuggestions, pickAddressSuggestion, closeAddressSuggestions }',
  });
  return { ...harness, calls };
}

const box = () => document.getElementById('st-street1-suggest');
const input = () => document.getElementById('st-street1');
function type(value) {
  input().value = value;
  input().dispatchEvent(new window.Event('input'));
}
function key(name) {
  input().dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true }));
}

describe('address suggestions — the street box', () => {
  beforeEach(() => { vi.useFakeTimers(); mountSuggestForm(); });
  afterEach(() => { vi.useRealTimers(); });

  it('asks once per pause and lists what comes back', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(photon(MONTROSE, MARKET)));
    const ui = buildBox(fetchImpl);
    ui.bindAddressSuggestions();

    type('456 M'); type('456 Mo'); type('456 Montrose');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(box().hidden).toBe(false);
    expect(box().querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(input().getAttribute('aria-expanded')).toBe('true');
  });

  it('fills every line from a pick, keeps the unit, and hands over to the Shippo check', async () => {
    const ui = buildBox(vi.fn(async () => jsonResponse(photon(MONTROSE))));
    ui.bindAddressSuggestions();
    type('456 Montrose');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);

    box().querySelector('[role="option"]').click();

    const val = (id) => document.getElementById(id).value;
    expect(val('st-street1')).toBe('456 Montrose Avenue');
    expect(val('st-street2')).toBe('#200');
    expect([val('st-city'), val('st-state'), val('st-zip'), val('st-country')]).toEqual(['Toronto', 'ON', 'M6G 3H1', 'CA']);
    expect(ui.calls).toEqual({ edited: 1, country: 1, readiness: 1 });
    expect(box().hidden).toBe(true);
  });

  it('can be driven from the keyboard', async () => {
    const ui = buildBox(vi.fn(async () => jsonResponse(photon(MONTROSE, MARKET))));
    ui.bindAddressSuggestions();
    type('731 Market');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);

    key('ArrowDown'); key('ArrowDown');
    expect(box().querySelector('.is-active').textContent).toContain('731 Market Street');
    key('Enter');
    expect(input().value).toBe('731 Market Street');

    type('731 Market');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);
    key('Escape');
    expect(box().hidden).toBe(true);
  });

  it('drops an answer for text the publisher has already changed', async () => {
    let release;
    const fetchImpl = vi.fn(() => new Promise(resolve => { release = () => resolve(jsonResponse(photon(MONTROSE))); }));
    const ui = buildBox(fetchImpl);
    ui.bindAddressSuggestions();
    type('456 Montrose');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);

    input().value = '9 Somewhere Else'; // changed, but no pause yet
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(box().hidden).toBe(true);
  });

  it('sends nothing for a house number alone, and stays quiet when the service is down', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 503));
    const ui = buildBox(fetchImpl);
    ui.bindAddressSuggestions();

    type('4567');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS * 2);
    expect(fetchImpl).not.toHaveBeenCalled();

    type('4567 Main');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(box().hidden).toBe(true);
  });

  it('escapes what comes back rather than injecting it', async () => {
    const evil = { ...MONTROSE, street: '<img src=x onerror=alert(1)>' };
    const ui = buildBox(vi.fn(async () => jsonResponse(photon(evil))));
    ui.bindAddressSuggestions();
    type('456 Montrose');
    await vi.advanceTimersByTimeAsync(SUGGEST_DELAY_MS);
    expect(box().querySelector('img')).toBeNull();
  });

  it('binds once across repeated tab visits', () => {
    const ui = buildBox(vi.fn());
    const spy = vi.spyOn(input(), 'addEventListener');
    ui.bindAddressSuggestions();
    ui.bindAddressSuggestions();
    expect(spy).toHaveBeenCalledTimes(3); // input, keydown, blur — once
  });
});
