/**
 * Canada Post Direct REST API & Rating Client
 *
 * Rules of engagement live in docs/canada-post-rating-api.md. Read them before
 * changing anything here: the SOAP/XML service and the username:password Basic
 * pattern were retired, OAuth 2.0 bearer tokens have been mandatory since
 * 2026-04-30, and most examples found online still document the dead pattern.
 *
 * Implements official Canada Post Web Services REST API:
 * - Rating & Pricing: /prod/devportal-portaildesdeveloppeurs/rating/v1/prices
 * - Tracking: /prod/devportal-portaildesdeveloppeurs/tracking/v1/pins/{pin}/summaries
 * - Service Discovery & Connection Test
 * - Offline-first fallback estimation for Canadian domestic and cross-border shipments
 */

import { postToScript } from '../../data/sheet-script.js';
import { localDay } from '../calendar-day.js';
import {
  addLabelToArchive,
  findArchivedLabel,
  pruneLabelArchive,
  listArchivedLabels,
  archiveKeyForPin,
} from './label-archive.js';
import {
  storeCachedLabelPdf,
  getCachedLabelPdf,
  deleteCachedLabelPdf,
} from './label-cache.js';
import {
  CANADAPOST_RATING_API,
  CANADAPOST_TRACKING_API,
  CANADAPOST_SHIPPING_API,
  CANADAPOST_MANIFEST_API,
  resolveShipmentEndpoint,
  resolveManifestEndpoint,
  resolveCanadaPostScope,
  resolveCanadaPostProduct,
} from './canadapost-endpoints.js';
import { parseShipmentResponse, describeNextStep, describeDeclarationStep } from './canadapost-shipment.js';
import { describeShipmentRejection } from './canadapost-shipment-diagnosis.js';
import { scheduleCanadaPostCall, noteCanadaPostThrottled } from './canadapost-throttle.js';
import { callCloud, isCloudRoute, makeIdempotencyKey } from '../cloud-api.js';
import { classifyCanadaPostFailure, canadaPostBackoffMs } from './canadapost-errors.js';
// Zonos issues the Declaration ID, so zonos.js owns its format rules; re-exported
// here so label-purchase callers keep one import site.
import { formatDeclarationId, validateDeclarationId } from '../zonos.js';
import { escapeHtml } from '../html.js';
import { getSavedSheetsUrl } from '../sheets-url.js';
// Re-exported so the Tax Centre keeps importing it from here.
export { getSavedSheetsUrl };
export { formatDeclarationId, validateDeclarationId };
import {
  missingSenderFields,
  senderAddressIsPlaceholder,
} from '../shipping-readiness.js';
import { readJson, writeJson } from '../../data/device.js';

// The modern Developer Portal serves both environments from ONE host. The old
// ct.soa-gw / soa-gw split is gone, so which environment a request lands in is
// decided by the credentials, not the URL. Nothing in this file can tell a
// development key from a production one, which is why sandbox mode is worded as
// a property of the key rather than a promise that nothing will be charged.
export const CANADAPOST_PRODUCTION_URL = 'https://api.canadapost-postescanada.ca';
export const CANADAPOST_SANDBOX_URL = 'https://api.canadapost-postescanada.ca';

/**
 * Standard Canada Post service codes and user-friendly labels
 */
export const CANADAPOST_SERVICES = {
  'DOM.RP': { name: 'Regular Parcel', category: 'domestic', speed: '2-9 business days' },
  'DOM.EP': { name: 'Expedited Parcel', category: 'domestic', speed: '1-7 business days' },
  'DOM.XP': { name: 'Xpresspost', category: 'domestic', speed: '1-2 business days' },
  'DOM.PC': { name: 'Priority', category: 'domestic', speed: 'Next business day' },
  'USA.SP.AIR': { name: 'Small Packet - USA Air', category: 'usa', speed: '5-8 business days' },
  'USA.SP.SURF': { name: 'Small Packet - USA Surface', category: 'usa', speed: '2-3 weeks' },
  'USA.TP': { name: 'Tracked Packet - USA', category: 'usa', speed: '4-7 business days' },
  'USA.XP': { name: 'Xpresspost - USA', category: 'usa', speed: '2-3 business days' },
  'USA.EP': { name: 'Expedited Parcel - USA', category: 'usa', speed: '4-7 business days' },
  'USA.PW.PARCEL': { name: 'Priority Worldwide - USA', category: 'usa', speed: '1 business day' },
  'INT.SP.AIR': { name: 'Small Packet - International Air', category: 'international', speed: '6-12 business days' },
  'INT.SP.SURF': { name: 'Small Packet - International Surface', category: 'international', speed: '4-12 weeks' },
  'INT.TP': { name: 'Tracked Packet - International', category: 'international', speed: '6-10 business days' },
  'INT.XP': { name: 'Xpresspost - International', category: 'international', speed: '4-7 business days' },
  'INT.IP.AIR': { name: 'International Parcel - Air', category: 'international', speed: '12+ business days' },
  'INT.IP.SURF': { name: 'International Parcel - Surface', category: 'international', speed: '4-12 weeks' }
};

export const US_STATES = {
  'ALABAMA': 'AL', 'ALASKA': 'AK', 'ARIZONA': 'AZ', 'ARKANSAS': 'AR', 'CALIFORNIA': 'CA',
  'COLORADO': 'CO', 'CONNECTICUT': 'CT', 'DELAWARE': 'DE', 'FLORIDA': 'FL', 'GEORGIA': 'GA',
  'HAWAII': 'HI', 'IDAHO': 'ID', 'ILLINOIS': 'IL', 'INDIANA': 'IN', 'IOWA': 'IA',
  'KANSAS': 'KS', 'KENTUCKY': 'KY', 'LOUISIANA': 'LA', 'MAINE': 'ME', 'MARYLAND': 'MD',
  'MASSACHUSETTS': 'MA', 'MICHIGAN': 'MI', 'MINNESOTA': 'MN', 'MISSISSIPPI': 'MS', 'MISSOURI': 'MO',
  'MONTANA': 'MT', 'NEBRASKA': 'NE', 'NEVADA': 'NV', 'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ',
  'NEW MEXICO': 'NM', 'NEW YORK': 'NY', 'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', 'OHIO': 'OH',
  'OKLAHOMA': 'OK', 'OREGON': 'OR', 'PENNSYLVANIA': 'PA', 'RHODE ISLAND': 'RI', 'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD', 'TENNESSEE': 'TN', 'TEXAS': 'TX', 'UTAH': 'UT', 'VERMONT': 'VT',
  'VIRGINIA': 'VA', 'WASHINGTON': 'WA', 'WEST VIRGINIA': 'WV', 'WISCONSIN': 'WI', 'WYOMING': 'WY',
  'DISTRICT OF COLUMBIA': 'DC', 'PUERTO RICO': 'PR', 'GUAM': 'GU', 'VIRGIN ISLANDS': 'VI'
};

export const CA_PROVINCES = {
  'ALBERTA': 'AB', 'BRITISH COLUMBIA': 'BC', 'MANITOBA': 'MB', 'NEW BRUNSWICK': 'NB',
  'NEWFOUNDLAND': 'NL', 'NEWFOUNDLAND AND LABRADOR': 'NL', 'NOVA SCOTIA': 'NS',
  'NORTHWEST TERRITORIES': 'NT', 'NUNAVUT': 'NU', 'ONTARIO': 'ON', 'PRINCE EDWARD ISLAND': 'PE',
  'QUEBEC': 'QC', 'SASKATCHEWAN': 'SK', 'YUKON': 'YT', 'YUKON TERRITORY': 'YT',
  // French names (accents are stripped before lookup, so 'Nouvelle-Écosse' matches).
  'NOUVELLE-ECOSSE': 'NS', 'COLOMBIE-BRITANNIQUE': 'BC', 'NOUVEAU-BRUNSWICK': 'NB',
  'TERRE-NEUVE-ET-LABRADOR': 'NL', 'ILE-DU-PRINCE-EDOUARD': 'PE',
  'TERRITOIRES DU NORD-OUEST': 'NT'
};

/**
 * Normalize state or province string to 2-letter uppercase postal code (e.g. Arizona -> AZ, Ontario -> ON)
 */
export function normalizeStateOrProvince(val, countryCode = '') {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  // Address suggestions spell it 'Québec'; strip accents so it matches 'QUEBEC'.
  const upper = trimmed.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const c = String(countryCode || '').toUpperCase().trim();

  if (c === 'US' || !c) {
    if (US_STATES[upper]) return US_STATES[upper];
  }
  if (c === 'CA' || !c) {
    if (CA_PROVINCES[upper]) return CA_PROVINCES[upper];
  }
  // Anything unrecognised goes back as typed (upper-cased, accents kept).
  return trimmed.toUpperCase();
}

/**
 * Clean and format Canadian postal code to standard format without spaces (e.g. M4B1B3)
 */
export function cleanPostalCode(postalCode) {
  return String(postalCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/**
 * Build the JSON mailing-scenario payload for Canada Post Rating API 4.0.0 /prices
 */
export function buildRateScenarioJson({
  originPostalCode = '',
  destCountry = 'CA',
  destPostalOrZip = '',
  weightKg = 0.5,
  lengthCm = 20,
  widthCm = 15,
  heightCm = 2,
  customerNumber = '',
  contractId = '',
  quoteType = 'auto'
}) {
  // No stand-in addresses: a quote for a made-up postal code is a wrong price
  // that looks right, so a missing one stops here instead of being invented.
  const origin = cleanPostalCode(originPostalCode);
  if (!origin) throw new Error('Add your return postal code before getting Canada Post rates.');
  const dest = String(destCountry || 'CA').toUpperCase().trim();
  // Canada Post parcel services require a minimum parcel weight floor (0.1 kg / 100g)
  const weight = Math.max(0.1, parseFloat(weightKg || 0.5));
  const length = Math.max(0.1, parseFloat(lengthCm || 20));
  const width = Math.max(0.1, parseFloat(widthCm || 15));
  const height = Math.max(0.1, parseFloat(heightCm || 2));

  let destJson = {};
  if (dest === 'CA') {
    const postalCode = cleanPostalCode(destPostalOrZip);
    if (!postalCode) throw new Error('Add the customer\'s postal code before getting Canada Post rates.');
    destJson = { domestic: { postalCode } };
  } else if (dest === 'US') {
    const zipCode = String(destPostalOrZip || '').replace(/[^0-9A-Z]/gi, '').slice(0, 5);
    if (!zipCode) throw new Error('Add the customer\'s ZIP code before getting Canada Post rates.');
    destJson = { unitedStates: { zipCode } };
  } else {
    destJson = { international: { countryCode: dest } };
  }

  const payload = {
    parcelCharacteristics: {
      weight: Number(weight.toFixed(3)),
      dimensions: {
        length: Number(length.toFixed(1)),
        width: Number(width.toFixed(1)),
        height: Number(height.toFixed(1))
      }
    },
    originPostalCode: origin,
    destination: destJson
  };

  // Canada Post offers two kinds of quote and they are mutually exclusive:
  //
  //   commercial — the account's negotiated rates. Requires a customer number,
  //                and the account must actually be set up for the route being
  //                quoted. An account with no commercial agreement gets an EMPTY list
  //                back, not an error.
  //   counter    — published retail rates. Requires that NO customer number or
  //                contract id be sent at all.
  //
  // 'auto' means commercial when a customer number exists; getCanadaPostRates falls
  // back to counter when that comes back empty. Payload keys are strictly camelCase.
  const resolvedType = quoteType === 'auto'
    ? (customerNumber ? 'commercial' : 'counter')
    : quoteType;

  if (resolvedType === 'commercial' && customerNumber) {
    payload.customerNumber = customerNumber.trim();
    payload.quoteType = 'commercial';
    if (contractId) {
      payload.contractId = contractId.trim();
    }
  } else {
    payload.quoteType = 'counter';
  }

  return JSON.stringify(payload);
}

/**
 * Parse Canada Post JSON price quotes response
 */
export function parseCanadaPostPriceQuotes(jsonText) {
  if (!jsonText || (typeof jsonText !== 'string' && typeof jsonText !== 'object')) {
    throw new Error('Empty response from Canada Post Rating API');
  }

  let data;
  if (typeof jsonText === 'object' && jsonText !== null) {
    data = jsonText;
  } else {
    try {
      data = JSON.parse(jsonText);
    } catch (err) {
      // If it's HTML or some non-JSON error page
      throw new Error('Invalid JSON response from Canada Post Rating API');
    }
  }

  // Check for error messages
  // The Developer Portal returns errors as a flat array — {"messages":[{code,
  // description}]} — while the legacy gateway nested them as messages.message.
  // Only the nested shape was checked, so a real Portal error fell through
  // every branch below and surfaced as an empty service list: Canada Post was
  // saying exactly what was wrong and the card showed "0 available".
  const messageList = Array.isArray(data.messages)
    ? data.messages
    : (data.messages && data.messages.message
        ? (Array.isArray(data.messages.message) ? data.messages.message : [data.messages.message])
        : null);

  if (messageList && messageList.length) {
    const msg = messageList[0] || {};
    const code = msg.code || 'ERROR';
    const err = new Error(`Canada Post [${code}]: ${msg.description || 'Unknown Canada Post error'}`);
    err.canadaPostCode = String(code);
    // More than one message can come back at once; keep the rest for the log.
    if (messageList.length > 1) {
      err.additionalMessages = messageList.slice(1).map(m => `[${m.code}] ${m.description}`);
    }
    throw err;
  }
  // Alternate error shape
  if (data.code && data.description) {
    throw new Error(`Canada Post [${data.code}]: ${data.description}`);
  }
  if (data.fault && data.fault.faultstring) {
    throw new Error(`Canada Post [ERROR]: ${data.fault.faultstring}`);
  }

  const quotes = [];
  const rootQuotes = data.priceQuotes || data['price-quotes'] || data.prices || data.rates || data.services || (Array.isArray(data) ? data : {});
  const priceQuotes = Array.isArray(rootQuotes)
    ? rootQuotes
    : (rootQuotes.priceQuote || rootQuotes['price-quote'] || rootQuotes.quote || rootQuotes.service || (Array.isArray(data.priceQuote) ? data.priceQuote : []));
  const quoteArray = Array.isArray(priceQuotes) ? priceQuotes : (priceQuotes ? [priceQuotes] : []);

  for (const quote of quoteArray) {
    if (!quote) continue;
    const serviceCode = quote.serviceCode || quote['service-code'] || quote.code || quote.serviceId || '';
    const serviceName = quote.serviceName || quote['service-name'] || quote.name || quote.serviceDescription || CANADAPOST_SERVICES[serviceCode]?.name || serviceCode;

    const priceDetails = quote.priceDetails || quote['price-details'] || quote.pricing || quote.price || {};
    const basePrice = parseFloat(priceDetails.base || priceDetails.basePrice || quote.basePrice || quote.base || 0);
    const duePrice = parseFloat(priceDetails.due || priceDetails.duePrice || priceDetails.total || quote.totalPrice || quote.total || quote.due || basePrice);
    
    let gstPrice = 0, pstPrice = 0, hstPrice = 0;
    const taxesObj = priceDetails.taxes || priceDetails.taxBreakdown || {};
    gstPrice = parseFloat(taxesObj.gst || 0);
    pstPrice = parseFloat(taxesObj.pst || 0);
    hstPrice = parseFloat(taxesObj.hst || 0);
    const totalTaxes = Math.round((gstPrice + pstPrice + hstPrice) * 100) / 100 || parseFloat(priceDetails.taxes?.total || priceDetails.tax || quote.tax || 0);

    const serviceStandard = quote.serviceStandard || quote['service-standard'] || quote.standard || {};
    const transitDays = serviceStandard.expectedTransitTime || serviceStandard['expected-transit-time'] || serviceStandard.transitDays || quote.transitDays;
    const deliveryDate = serviceStandard.expectedDeliveryDate || serviceStandard['expected-delivery-date'] || serviceStandard.deliveryDate || quote.deliveryDate || null;

    quotes.push({
      serviceCode,
      serviceName,
      currency: quote.currency || priceDetails.currency || 'CAD',
      basePrice,
      totalPrice: duePrice,
      taxes: totalTaxes,
      gst: gstPrice,
      pst: pstPrice,
      hst: hstPrice,
      transitDays: transitDays != null ? parseInt(transitDays, 10) : null,
      deliveryDate,
      estimatedSpeed: transitDays != null ? `${transitDays} business day${parseInt(transitDays, 10) === 1 ? '' : 's'}` : (CANADAPOST_SERVICES[serviceCode]?.speed || 'Standard')
    });
  }

  quotes.sort((a, b) => a.totalPrice - b.totalPrice);
  return quotes;
}

// NOTE ON CREDENTIALS
// These are deliberately empty. This app is served as a static bundle from
// GitHub Pages, so anything written here is readable by anyone who opens the
// page source — a shipping credential in this file is a published credential.
// The publisher's own key, secret and customer number are entered once in the
// Tax Centre and read from saved settings; nothing falls back to a built-in
// account. Code that needs credentials asks for them and fails loudly when
// they are absent, rather than quietly shipping on somebody else's account.
export const DEFAULT_CP_API_KEY = '';
export const DEFAULT_CP_API_SECRET = '';
export const DEFAULT_CP_CUSTOMER_NUMBER = '';

// ── TWO CREDENTIAL SETS ───────────────────────────────────────────────────
//
// Canada Post's Developer Portal issues a separate Client ID and Secret for
// sandbox and for production, and both are used against the SAME gateway — the
// key is the only thing that decides which environment a request lands in.
// One shared pair therefore meant switching environments was a retype: paste
// the sandbox key to rehearse, paste the live key to ship, and hope the toggle
// matched whichever was in the box. Holding both lets the Sandbox toggle
// actually select a set instead of only relabelling the screen.
export const CANADAPOST_CREDENTIAL_FIELDS = {
  live: {
    apiKey: 'cpLiveApiKey',
    apiSecret: 'cpLiveApiSecret',
    customerNumber: 'cpLiveCustomerNumber',
    contractId: 'cpLiveContractId',
  },
  test: {
    apiKey: 'cpTestApiKey',
    apiSecret: 'cpTestApiSecret',
    customerNumber: 'cpTestCustomerNumber',
    contractId: 'cpTestContractId',
  },
};

// The single set that existed before. Still read, so a configuration saved by
// an earlier version keeps working untouched until it is migrated.
const CANADAPOST_LEGACY_FIELDS = {
  apiKey: 'cpApiKey',
  apiSecret: 'cpApiSecret',
  customerNumber: 'cpCustomerNumber',
  contractId: 'cpContractId',
};

const asText = (value) => String(value ?? '').trim();

/** Read one named credential set verbatim, with no fallback to the other. */
export function readCanadaPostCredentialSet(settings = {}, mode = 'live') {
  const fields = CANADAPOST_CREDENTIAL_FIELDS[mode] || CANADAPOST_CREDENTIAL_FIELDS.live;
  return {
    apiKey: asText(settings[fields.apiKey]),
    apiSecret: asText(settings[fields.apiSecret]),
    customerNumber: asText(settings[fields.customerNumber]),
    contractId: asText(settings[fields.contractId]),
  };
}

/** True when a set has both halves of a usable credential. */
export function credentialSetIsConfigured(set = {}) {
  return !!(asText(set.apiKey) && asText(set.apiSecret));
}

/**
 * Which credentials a request will actually be sent with.
 *
 * The Sandbox toggle picks the set. When the chosen set is empty but a
 * pre-split configuration exists, those legacy values stand in — they were
 * saved for whichever mode was active at the time, so they belong to the mode
 * asking for them now, and falling back keeps an existing setup working on the
 * first load after this change rather than silently losing its key.
 */
export function resolveCanadaPostCredentials(settings = {}) {
  const isTest = !!settings.cpTestMode;
  const mode = isTest ? 'test' : 'live';
  const chosen = readCanadaPostCredentialSet(settings, mode);
  const legacy = {
    apiKey: asText(settings[CANADAPOST_LEGACY_FIELDS.apiKey]),
    apiSecret: asText(settings[CANADAPOST_LEGACY_FIELDS.apiSecret]),
    customerNumber: asText(settings[CANADAPOST_LEGACY_FIELDS.customerNumber]),
    contractId: asText(settings[CANADAPOST_LEGACY_FIELDS.contractId]),
  };

  const usingLegacy = !credentialSetIsConfigured(chosen) && credentialSetIsConfigured(legacy);
  const active = usingLegacy ? legacy : chosen;

  return {
    ...active,
    mode,
    isTest,
    usingLegacy,
    // Whether the OTHER set is ready, so the screen can say what switching the
    // toggle would do before the toggle is switched.
    liveConfigured: credentialSetIsConfigured(readCanadaPostCredentialSet(settings, 'live')) || (!isTest && usingLegacy),
    testConfigured: credentialSetIsConfigured(readCanadaPostCredentialSet(settings, 'test')) || (isTest && usingLegacy),
  };
}

/**
 * Move a pre-split configuration into the set it belongs to.
 *
 * The old fields were used for whichever mode was active when they were saved,
 * so that is the set they go into — putting a production key in the sandbox
 * boxes would make "sandbox" purchases real, and the reverse would make live
 * shipping fail. Returns which set was written so the card can say so; a
 * publisher who had the toggle wrong can then move it themselves.
 *
 * Mutates `settings` in place and does NOT persist — the next save writes it.
 *
 * @returns {{migrated: boolean, mode: string}}
 */
export function migrateCanadaPostCredentials(settings) {
  if (!settings || typeof settings !== 'object') return { migrated: false, mode: '' };

  const legacyKey = asText(settings[CANADAPOST_LEGACY_FIELDS.apiKey]);
  const legacySecret = asText(settings[CANADAPOST_LEGACY_FIELDS.apiSecret]);
  if (!legacyKey && !legacySecret) return { migrated: false, mode: '' };

  const mode = settings.cpTestMode ? 'test' : 'live';
  const fields = CANADAPOST_CREDENTIAL_FIELDS[mode];

  // Never overwrite a set the publisher has already filled in themselves.
  if (credentialSetIsConfigured(readCanadaPostCredentialSet(settings, mode))) {
    return { migrated: false, mode };
  }

  settings[fields.apiKey] = legacyKey;
  settings[fields.apiSecret] = legacySecret;
  settings[fields.customerNumber] = asText(settings[CANADAPOST_LEGACY_FIELDS.customerNumber]);
  settings[fields.contractId] = asText(settings[CANADAPOST_LEGACY_FIELDS.contractId]);

  // Clear the old fields so there is exactly one place each credential lives.
  for (const legacyField of Object.values(CANADAPOST_LEGACY_FIELDS)) {
    settings[legacyField] = '';
  }

  return { migrated: true, mode };
}

/**
 * Resolve which Canada Post environment a set of settings will actually hit.
 *
 * Both modes now address the same gateway (see the URL constants above), so
 * this deliberately does NOT claim a sandbox shipment is free. It used to, and
 * that was the most expensive sentence in the app: with Sandbox Test Mode on
 * and a production key pasted in, "Nothing is charged and no label is valid for
 * mailing" sat directly above a Buy Label button that charged a real account.
 */
export function resolveCanadaPostEnvironment({ isTest = false } = {}) {
  const sandbox = !!isTest;
  return {
    isTest: sandbox,
    mode: sandbox ? 'sandbox' : 'live',
    baseUrl: sandbox ? CANADAPOST_SANDBOX_URL : CANADAPOST_PRODUCTION_URL,
    hostname: 'api.canadapost-postescanada.ca',
    sharedGateway: true,
    label: sandbox ? 'Sandbox Test Mode' : 'Live Production Mode',
    description: sandbox
      ? 'Canada Post serves test and live from the same address, so your credentials decide which one you get. '
        + 'With a Developer Portal development key nothing is charged; with a production key this buys a real, billable label.'
      : 'Shipments are created against your live Canada Post account, charged to your card on file, and appear in the Online Business Centre.'
  };
}

/**
 * Canada Post customer numbers are 7 to 10 digits (commonly zero-padded to 10).
 */
export function isValidCustomerNumber(customerNumber) {
  const digits = String(customerNumber || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 10;
}

export function normalizeCustomerNumber(customerNumber) {
  return String(customerNumber || '').replace(/\D/g, '').slice(0, 10);
}

/**
 * True when a usable Canada Post key and secret have been configured.
 */
export function hasCanadaPostCredentials({ apiKey = '', apiSecret = '' } = {}) {
  return !!String(apiKey || '').trim() && !!String(apiSecret || '').trim();
}

// Simulation exists to let the shipping screen be laid out and rehearsed without
// a live account. Sandbox mode is the only place it is allowed: outside it, an
// unreachable gateway is reported as the failure it is.
function isSimulationAllowed({ isTest }) {
  return !!isTest;
}

/**
 * Audit a Canada Post configuration before any money is spent.
 * Returns the resolved environment plus blocking errors and non-blocking warnings,
 * so the publisher can see exactly which account a label will be billed to.
 */
export function validateCanadaPostAccount({
  apiKey = '',
  apiSecret = '',
  customerNumber = '',
  contractId = '',
  isTest = false
} = {}) {
  const env = resolveCanadaPostEnvironment({ isTest });
  const errors = [];
  const warnings = [];

  const key = String(apiKey || '').trim();
  const secret = String(apiSecret || '').trim();
  const custDigits = normalizeCustomerNumber(customerNumber);
  const configured = hasCanadaPostCredentials({ apiKey: key, apiSecret: secret });

  if (!key) errors.push('Canada Post API key is missing. Add it in Tax Centre → Canada Post Direct API.');
  if (!secret) errors.push('Canada Post API secret / password is missing. Add it in Tax Centre → Canada Post Direct API.');
  if (!custDigits) {
    errors.push('Canada Post customer number is missing — labels cannot be attached to your account without it.');
  } else if (!isValidCustomerNumber(custDigits)) {
    errors.push(`Canada Post customer number "${custDigits}" is ${custDigits.length} digits; it must be 7 to 10 digits.`);
  }

  if (env.isTest) {
    warnings.push('Sandbox Test Mode is on, but Canada Post serves test and live from the same address. '
      + 'This is only a test if the key above is a Developer Portal development key — a production key still buys a real label and charges your account.');
  }
  if (contractId && !env.isTest && !custDigits) {
    warnings.push('A contract ID is set without a customer number; contract rates will not be applied.');
  }

  return {
    ok: errors.length === 0,
    environment: env,
    mode: env.mode,
    configured,
    customerNumber: custDigits,
    errors,
    warnings
  };
}

// Code 128 symbol patterns, one per code value 0-106. Each string is the six
// module widths of that symbol, starting with a bar and alternating
// bar/space; 106 (Stop) carries a seventh module for the termination bar.
// 103/104/105 are Start A/B/C.
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

const CODE128_START_B = 104;
const CODE128_START_C = 105;
const CODE128_STOP = 106;

/**
 * Encode a string as a real Code 128 symbol.
 *
 * This used to be a decorative pattern derived from a per-character hash — bars
 * that looked like a barcode and scanned as nothing. A courier label whose
 * barcode does not carry the tracking number is worse than one with no barcode
 * at all, because the failure only shows up at the counter.
 *
 * Numeric payloads of even length go through Set C (two digits per symbol,
 * which is what carrier labels use); everything else goes through Set B.
 * Returns null for input Code 128 cannot represent, so callers can fall back
 * to printing the number rather than drawing meaningless bars.
 *
 * @returns {{modules: string, codes: number[], checksum: number}|null}
 */
export function encodeCode128(text) {
  const value = String(text ?? '');
  if (!value) return null;

  const codes = [];
  const useSetC = /^\d+$/.test(value) && value.length >= 4 && value.length % 2 === 0;
  if (useSetC) {
    codes.push(CODE128_START_C);
    for (let i = 0; i < value.length; i += 2) codes.push(parseInt(value.slice(i, i + 2), 10));
  } else {
    codes.push(CODE128_START_B);
    for (const ch of value) {
      const point = ch.charCodeAt(0);
      // Set B covers ASCII 32-126. Anything else cannot be encoded, and
      // silently dropping it would produce a barcode for a different string.
      if (point < 32 || point > 126) return null;
      codes.push(point - 32);
    }
  }

  // Modulo-103 weighted checksum: start symbol x1, then position 1, 2, 3...
  let checksum = codes[0];
  for (let i = 1; i < codes.length; i++) checksum += codes[i] * i;
  checksum %= 103;
  codes.push(checksum);
  codes.push(CODE128_STOP);

  let modules = '';
  for (const code of codes) {
    const widths = CODE128_PATTERNS[code];
    if (!widths) return null;
    let isBar = true;
    for (const w of widths) {
      modules += (isBar ? '1' : '0').repeat(Number(w));
      isBar = !isBar;
    }
  }

  return { modules, codes, checksum };
}

/**
 * Draw a scannable Code 128 barcode as SVG <rect> elements.
 *
 * `width` is the full drawing width including the 10-module quiet zone Code 128
 * requires on each side; without it a scanner has nothing to lock onto, however
 * crisp the bars themselves are.
 */
export function generateCode128SvgBars(text, { x = 0, y = 0, width = 400, height = 80 } = {}) {
  // Set B has no lowercase problem, but Canada Post PINs are digits and the
  // callers pass formatted values ("7012 3456 ..."), so separators go first.
  const clean = String(text || '').replace(/[^A-Za-z0-9 \-]/g, '').replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';

  const encoded = encodeCode128(clean);
  if (!encoded) return '';

  const QUIET_MODULES = 10;
  const totalModules = encoded.modules.length + QUIET_MODULES * 2;
  const moduleWidth = width / totalModules;
  const originX = x + QUIET_MODULES * moduleWidth;

  let rects = '';
  let runStart = -1;
  const flush = (endIndex) => {
    if (runStart < 0) return;
    const runWidth = (endIndex - runStart) * moduleWidth;
    rects += `<rect x="${(originX + runStart * moduleWidth).toFixed(3)}" y="${y}" width="${runWidth.toFixed(3)}" height="${height}" fill="#000000"/>`;
    runStart = -1;
  };
  for (let i = 0; i < encoded.modules.length; i++) {
    if (encoded.modules[i] === '1') {
      if (runStart < 0) runStart = i;
    } else {
      flush(i);
    }
  }
  flush(encoded.modules.length);

  return rects;
}

/**
 * Cache for last purchased shipment context to enable instant high-res label regeneration
 */
export let lastPurchasedShipmentContext = null;

export function setLastPurchasedShipmentContext(ctx) {
  lastPurchasedShipmentContext = ctx;
  try {
    writeJson('lm_last_cp_shipment', ctx);
    // Also keep it alongside every earlier purchase, so a label bought last
    // week can still be reprinted when Canada Post is unreachable. Test-mode
    // shipments are kept too — they stay flagged `isSimulated` wherever they
    // are listed, and a sandbox run that cannot be reprinted cannot rehearse
    // the reprint path, which is most of what a sandbox run is for.
    writeJson(LABEL_ARCHIVE_KEY, addLabelToArchive(readLabelArchive(), ctx));
  } catch (_) { /* the label is bought: remembering it must not fail the purchase */ }
}

const LABEL_ARCHIVE_KEY = 'lm_cp_label_archive';

/** Every purchase still held on this device, newest first. */
export function readLabelArchive() {
  try {
    const kept = readJson(LABEL_ARCHIVE_KEY, null);
    return kept ? pruneLabelArchive(kept) : [];
  } catch (_) {
    return [];
  }
}

/**
 * The shipment behind a tracking PIN, for redrawing its label with no network.
 * Falls back to the most recent purchase when the PIN matches it.
 */
export function getArchivedShipmentContext(pin) {
  const found = findArchivedLabel(readLabelArchive(), pin);
  if (found) return found;

  const last = getLastPurchasedShipmentContext();
  if (last && archiveKeyForPin(last.trackingPin) === archiveKeyForPin(pin)) return last;
  return null;
}

/** Past purchases as a list, for a "reprint an earlier label" picker. */
export function listArchivedShipments() {
  return listArchivedLabels(readLabelArchive());
}

/** Mark archived labels as transmitted after a successful manifest transmit. */
export function markArchivedShipmentsTransmitted() {
  try {
    const archive = readLabelArchive();
    let updated = 0;
    const next = archive.map(entry => {
      if (!entry || entry.isSimulated || (!entry.manifestRequired && entry.shipmentStatus !== 'created')) {
        return entry;
      }
      updated += 1;
      return {
        ...entry,
        manifestRequired: false,
        shipmentStatus: 'transmitted',
        transmittedAt: new Date().toISOString()
      };
    });
    if (updated > 0) {
      writeJson(LABEL_ARCHIVE_KEY, next);
    }
    if (lastPurchasedShipmentContext && !lastPurchasedShipmentContext.isSimulated && lastPurchasedShipmentContext.manifestRequired) {
      lastPurchasedShipmentContext = {
        ...lastPurchasedShipmentContext,
        manifestRequired: false,
        shipmentStatus: 'transmitted'
      };
      writeJson('lm_last_cp_shipment', lastPurchasedShipmentContext);
    }
    return updated;
  } catch (_) {
    return 0;
  }
}

export function getLastPurchasedShipmentContext() {
  return lastPurchasedShipmentContext || readJson('lm_last_cp_shipment', null);
}

/**
 * Draw the app's own 4x6 reference copy of a shipment.
 *
 * This is NOT a mailable label and never was — only the PDF artifact Canada
 * Post returns can be presented at a counter. It is drawn so a shipment can be
 * reviewed, filed and reprinted offline, and it is marked on its face so a copy
 * that reaches a printer cannot be mistaken for the real thing. It used to
 * carry a "POSTAGE PAID / PORT PAYÉ" indicia and nothing to contradict it,
 * which is exactly the wrong way round.
 */
export function generateCanadaPostLabelSvg(/** @type {{ serviceCode?: string, serviceName?: string, trackingPin?: string, _shipmentId?: string, orderNum?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, customs?: any, declarationId?: string, customerNumber?: string }} */ {
  serviceCode = 'DOM.EP',
  serviceName = 'Expedited Parcel / Colis accéléré',
  trackingPin = '7012 3456 7890 1234',
  _shipmentId = '',
  orderNum = 'ORD-2026',
  sender = {},
  destination = {},
  parcel = {},
  customs = null,
  declarationId = '',
  customerNumber = ''
}) {
  const sfName = sender.name || 'Lyricalmyrical Books';
  const sfAddr1 = sender.address1 || '123 Main St';
  const sfAddr2 = sender.address2 || '';
  const sfCity = sender.city || 'Toronto';
  const sfProv = sender.province || 'ON';
  const sfZip = cleanPostalCode(sender.postalCode) || 'M4B 1B3';
  const sfPhone = sender.phone || '416-555-0199';

  const stName = destination.name || 'Customer';
  const stCompany = destination.company || '';
  const stAddr1 = destination.address1 || '';
  const stAddr2 = destination.address2 || '';
  const stCity = destination.city || '';
  const stState = destination.state || destination.province || '';
  const stZip = destination.postalCode || destination.zip || '';
  const stCountry = String(destination.countryCode || 'CA').toUpperCase();
  const stPhone = destination.phone || '';

  const weightKg = parseFloat(parcel.weightKg || 0.5).toFixed(3);
  const weightLb = (parseFloat(weightKg) * 2.20462).toFixed(2);
  const lengthCm = parseFloat(parcel.lengthCm || 20).toFixed(1);
  const widthCm = parseFloat(parcel.widthCm || 15).toFixed(1);
  const heightCm = parseFloat(parcel.heightCm || 2).toFixed(1);

  const cleanPin = String(trackingPin || '7012345678901234').replace(/[^0-9A-Z]/gi, '');
  const formattedPin = cleanPin.replace(/(\d{4})(?=\d)/g, '$1 ');
  const sName = CANADAPOST_SERVICES[serviceCode]?.name || serviceName || 'Expedited Parcel';
  const isCrossBorder = stCountry !== 'CA';
  const todayDate = localDay();

  const barcodeBars = generateCode128SvgBars(cleanPin, { x: 80, y: 590, width: 640, height: 110 });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1200" width="800" height="1200" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <!-- Outer Cut & Margin Border -->
    <rect x="15" y="15" width="770" height="1170" fill="#ffffff" stroke="#000000" stroke-width="4" rx="4"/>

    <!-- TOP HEADER: Canada Post Banner -->
    <rect x="15" y="15" width="770" height="95" fill="#D82A2A"/>
    <g transform="translate(35, 30)">
      <!-- Canada Post Maple Leaf Logo Symbol -->
      <path d="M25 5 L30 18 L44 14 L37 26 L50 33 L35 37 L38 52 L26 42 L24 55 L21 42 L10 52 L13 37 L0 33 L13 26 L6 14 L20 18 Z" fill="#ffffff"/>
      <text x="65" y="32" fill="#ffffff" font-size="24" font-weight="900" letter-spacing="1">CANADA POST</text>
      <text x="65" y="52" fill="#ffffff" font-size="16" font-weight="700" letter-spacing="0.5">POSTES CANADA</text>
    </g>

    <!-- REFERENCE-COPY BOX (occupies the footprint of a real indicia) -->
    <rect x="550" y="25" width="220" height="75" fill="#ffffff" stroke="#000000" stroke-width="2"/>
    <text x="660" y="45" font-size="12" font-weight="900" text-anchor="middle" fill="#B00020">NOT VALID FOR MAILING</text>
    <text x="660" y="61" font-size="9" font-weight="700" text-anchor="middle" fill="#B00020">REFERENCE COPY / COPIE DE RÉFÉRENCE</text>
    <text x="660" y="78" font-size="9" font-weight="600" text-anchor="middle" fill="#333333">Cust #: ${escapeXml(customerNumber || '—')} · ${todayDate}</text>

    <!-- SERVICE NAME STRIP -->
    <rect x="15" y="110" width="770" height="50" fill="#000000"/>
    <text x="400" y="143" fill="#ffffff" font-size="22" font-weight="900" text-anchor="middle" letter-spacing="1.5">${escapeXml(sName.toUpperCase())}</text>

    <!-- SENDER & ROUTING SECTION -->
    <line x1="15" y1="230" x2="785" y2="230" stroke="#000000" stroke-width="2"/>
    <g transform="translate(35, 175)">
      <text x="0" y="0" font-size="10" font-weight="800" fill="#666666" text-transform="uppercase">FROM / EXPÉDITEUR:</text>
      <text x="0" y="16" font-size="13" font-weight="700" fill="#000000">${escapeXml(sfName)}</text>
      <text x="0" y="32" font-size="11" font-weight="500" fill="#000000">${escapeXml(sfAddr1)}${sfAddr2 ? ` · ${escapeXml(sfAddr2)}` : ''}</text>
      <text x="0" y="47" font-size="11" font-weight="600" fill="#000000">${escapeXml(sfCity)}, ${escapeXml(sfProv)} ${escapeXml(sfZip)} CANADA · ${escapeXml(sfPhone)}</text>
    </g>

    <!-- 2D DataMatrix Simulation Block -->
    <g transform="translate(670, 170)">
      <rect x="0" y="0" width="50" height="50" fill="#000000"/>
      <rect x="6" y="6" width="38" height="38" fill="#ffffff"/>
      <rect x="12" y="12" width="26" height="26" fill="#000000"/>
      <rect x="18" y="18" width="14" height="14" fill="#ffffff"/>
      <rect x="22" y="22" width="6" height="6" fill="#000000"/>
    </g>

    <!-- RECIPIENT (SHIP TO) LARGE BLOCK -->
    <rect x="25" y="240" width="750" height="240" fill="#f8f9fa" stroke="#000000" stroke-width="2"/>
    <g transform="translate(50, 275)">
      <text x="0" y="0" font-size="12" font-weight="900" fill="#D82A2A" letter-spacing="1">SHIP TO / LIVRER À:</text>
      <text x="0" y="32" font-size="24" font-weight="900" fill="#000000">${escapeXml(stName.toUpperCase())}</text>
      ${stCompany ? `<text x="0" y="58" font-size="15" font-weight="700" fill="#333333">${escapeXml(stCompany.toUpperCase())}</text>` : ''}
      <text x="0" y="${stCompany ? 84 : 68}" font-size="20" font-weight="800" fill="#000000">${escapeXml(stAddr1.toUpperCase())}</text>
      ${stAddr2 ? `<text x="0" y="${stCompany ? 110 : 94}" font-size="18" font-weight="700" fill="#000000">${escapeXml(stAddr2.toUpperCase())}</text>` : ''}
      <text x="0" y="${stCompany ? (stAddr2 ? 140 : 118) : (stAddr2 ? 124 : 102)}" font-size="22" font-weight="900" fill="#000000">${escapeXml(stCity.toUpperCase())} ${escapeXml(stState.toUpperCase())}  ${escapeXml(stZip.toUpperCase())}</text>
      <text x="0" y="${stCompany ? (stAddr2 ? 172 : 150) : (stAddr2 ? 156 : 134)}" font-size="18" font-weight="900" fill="#000000">${escapeXml(stCountry === 'CA' ? 'CANADA' : (stCountry === 'US' ? 'UNITED STATES (USA)' : stCountry))}${stPhone ? ` · TEL: ${escapeXml(stPhone)}` : ''}</text>
    </g>

    <!-- POSTAL CODE HIGHLIGHT CHIP -->
    <rect x="580" y="375" width="180" height="90" fill="#000000" rx="4"/>
    <text x="670" y="405" font-size="11" font-weight="800" fill="#ffffff" text-anchor="middle">POSTAL / ZIP</text>
    <text x="670" y="445" font-size="26" font-weight="900" fill="#ffffff" text-anchor="middle" letter-spacing="1.5">${escapeXml(stZip.toUpperCase())}</text>

    <!-- PARCEL SPECS & ORDER REFERENCE STRIP -->
    <line x1="15" y1="495" x2="785" y2="495" stroke="#000000" stroke-width="2"/>
    <g transform="translate(40, 525)">
      <text x="0" y="0" font-size="12" font-weight="700" fill="#333333">WEIGHT: <tspan font-weight="900" fill="#000000">${weightKg} kg (${weightLb} lbs)</tspan></text>
      <text x="260" y="0" font-size="12" font-weight="700" fill="#333333">DIMS: <tspan font-weight="900" fill="#000000">${lengthCm} × ${widthCm} × ${heightCm} cm</tspan></text>
      <text x="520" y="0" font-size="12" font-weight="700" fill="#333333">REF: <tspan font-weight="900" fill="#000000">${escapeXml(orderNum || 'BOOK-ORDER')}</tspan></text>
    </g>
    <line x1="15" y1="545" x2="785" y2="545" stroke="#000000" stroke-width="2"/>

    <!-- MAIN TRACKING BARCODE -->
    <g id="cp-barcode-group">
      ${barcodeBars}
    </g>

    <!-- TRACKING PIN NUMBER DISPLAY -->
    <text x="400" y="730" font-size="22" font-weight="900" fill="#000000" text-anchor="middle" letter-spacing="3">${formattedPin}</text>
    <text x="400" y="750" font-size="11" font-weight="700" fill="#666666" text-anchor="middle">CANADA POST TRACKING PIN / N° DE SUIVI</text>

    <line x1="15" y1="770" x2="785" y2="770" stroke="#000000" stroke-width="3"/>

    <!-- CUSTOMS & US ZONOS DUTY PREPAYMENT SECTION (If Applicable) -->
    ${customsPart({ customs, declarationId, sfName, isCrossBorder, todayDate })}

    <!-- Drawn last so it survives on top of every block above, including in
         print. Non-interactive and translucent enough to leave the sheet
         readable while making its status impossible to miss. -->
    <g opacity="0.16" transform="rotate(-32 400 600)" style="pointer-events:none;">
      <text x="400" y="560" font-size="86" font-weight="900" fill="#B00020" text-anchor="middle" letter-spacing="4">REFERENCE COPY</text>
      <text x="400" y="650" font-size="58" font-weight="900" fill="#B00020" text-anchor="middle" letter-spacing="3">NOT FOR MAILING</text>
    </g>
  </svg>`;
}

/** The customs part of the label, or the plain one for Canada. */
function customsPart({ customs, declarationId, sfName, isCrossBorder, todayDate }) {
  return isCrossBorder ? `
      <rect x="25" y="785" width="750" height="375" fill="#fcfcfd" stroke="#000000" stroke-width="2"/>
      <g transform="translate(45, 815)">
        <rect x="-10" y="-20" width="730" height="35" fill="#2d3748"/>
        <text x="355" y="3" font-size="13" font-weight="900" fill="#ffffff" text-anchor="middle" letter-spacing="1">CUSTOMS DECLARATION / DÉCLARATION EN DOUANE — CN22</text>
        
        <text x="0" y="45" font-size="12" font-weight="700" fill="#000000">CONTENTS: <tspan font-weight="800">${escapeXml(customs?.description || 'Printed Books / Livres imprimés')}</tspan></text>
        <text x="420" y="45" font-size="12" font-weight="700" fill="#000000">TARIFF HS: <tspan font-weight="900">${escapeXml(customs?.hsCode || '490199')}</tspan></text>
        
        <text x="0" y="75" font-size="12" font-weight="700" fill="#000000">QTY: <tspan font-weight="800">${Math.max(1, parseInt(customs?.quantity || 1, 10) || 1)}</tspan> · VALUE: <tspan font-weight="900">$${(parseFloat(customs?.declaredValue || 25) * Math.max(1, parseInt(customs?.quantity || 1, 10) || 1)).toFixed(2)} CAD</tspan></text>
        <text x="420" y="75" font-size="12" font-weight="700" fill="#000000">ORIGIN: <tspan font-weight="800">CANADA (CA)</tspan></text>
        
        ${declarationId ? `
          <rect x="0" y="100" width="710" height="65" fill="#e6fffa" stroke="#319795" stroke-width="2" rx="4"/>
          <text x="20" y="125" font-size="11" font-weight="900" fill="#234e52" letter-spacing="0.5">🇺🇸 US DUTIES &amp; TAXES PREPAID (DDP MANDATE)</text>
          <text x="20" y="148" font-size="14" font-weight="900" fill="#1d4044">ZONOS DECLARATION ID: <tspan fill="#285e61" font-family="'DM Mono', monospace">${escapeXml(declarationId)}</tspan></text>
        ` : ''}

        <text x="0" y="${declarationId ? 195 : 130}" font-size="10" font-weight="600" fill="#4a5568">I certify that the particulars given in this declaration are correct and that this item does not contain any dangerous articles.</text>
        <text x="0" y="${declarationId ? 215 : 150}" font-size="11" font-weight="700" fill="#000000">Signer: ${escapeXml(sfName)} · Date: ${todayDate}</text>
      </g>
    ` : `
      <g transform="translate(45, 820)">
        <rect x="0" y="0" width="710" height="330" fill="#f7fafc" stroke="#e2e8f0" stroke-width="2" rx="4"/>
        <text x="355" y="80" font-size="16" font-weight="800" fill="#2d3748" text-anchor="middle">DOMESTIC CANADIAN SHIPMENT</text>
        <text x="355" y="110" font-size="13" font-weight="600" fill="#718096" text-anchor="middle">Official Canada Post barcoded delivery standard</text>
        <text x="355" y="160" font-size="12" font-weight="700" fill="#4a5568" text-anchor="middle">Drop off at any Canada Post outlet or red street letter box</text>
        <g transform="translate(255, 200)">
          <rect x="0" y="0" width="200" height="40" fill="#D82A2A" rx="4"/>
          <text x="100" y="25" font-size="13" font-weight="900" fill="#ffffff" text-anchor="middle">POSTES CANADA</text>
        </g>
      </g>
    `;
}

/**
 * Generate a Blob from SVG string suitable for printing or downloading
 */
export function generateClientCanadaPostLabelBlob(shipmentDetails) {
  const svgText = generateCanadaPostLabelSvg(shipmentDetails);
  return new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
}

export const CANADAPOST_OAUTH_HOSTS = ['api.canadapost-postescanada.ca'];

export function resolveCanadaPostAuthStrategy(endpoint, { authType = '' } = {}) {
  const explicit = String(authType || '').toLowerCase().trim();
  if (explicit === 'oauth' || explicit === 'basic') return explicit;

  let host = '';
  try {
    host = new URL(String(endpoint || '')).hostname.toLowerCase();
  } catch (_) {
    host = '';
  }
  return CANADAPOST_OAUTH_HOSTS.some(h => host === h || host.endsWith('.' + h)) ? 'oauth' : 'basic';
}

/**
 * Turn a Canada Post HTTP status (plus whatever body came back with it) into a
 * sentence the publisher can act on. Canada Post answers a rejected credential
 * with a bare 401 and an empty or HTML body, so without this the old code
 * reported "Empty response from Canada Post Rating API" for what is really
 * "your key was refused" — sending the owner off to debug the wrong thing.
 */
export function describeCanadaPostFailure({ status = 0, body = '', endpoint = '', isTest = false } = {}) {
  const text = String(body || '');
  const codeMatch = text.match(/<code>([^<]+)<\/code>/);
  const descMatch = text.match(/<description>([^<]+)<\/description>/);
  if (codeMatch || descMatch) {
    return `Canada Post [${codeMatch ? codeMatch[1] : status || 'ERROR'}]: ${descMatch ? descMatch[1] : 'request rejected'}`;
  }

  const where = isTest ? 'the sandbox gateway (api.canadapost-postescanada.ca)' : 'the live gateway (api.canadapost-postescanada.ca)';
  if (status === 401) {
    return `Canada Post rejected these credentials (HTTP 401) at ${where}. ` +
      'Check that the Client ID and Client Secret are the pair issued by the new Canada Post Developer Portal, ' +
      'and that the Sandbox Environment toggle matches the kind of key you pasted.';
  }
  if (status === 403) {
    return `Canada Post accepted the credentials but refused this request (HTTP 403) at ${where}. ` +
      'The account is usually missing the Rating / Shipping entitlement, or the customer number does not belong to it.';
  }
  if (status === 404) {
    return `Canada Post has no endpoint at ${endpoint || where} (HTTP 404).`;
  }
  if (status === 429) {
    return 'Canada Post is rate-limiting this account (HTTP 429). Wait a moment and try again.';
  }
  if (status === 504) {
    // 503 genuinely announces an unavailable service, but 504 is a gateway
    // timeout — and a gateway that cannot route a request (a media type it does
    // not recognise, say) times out exactly like a service that is down. Calling
    // it an outage was a guess, and a wrong one sends the publisher off to wait
    // for a recovery that is not coming.
    return 'Canada Post\'s gateway did not answer in time (HTTP 504). ' +
      'That is usually temporary and worth retrying in a minute. If every attempt times out, ' +
      'the request is more likely being refused than the service being down.';
  }
  if (status >= 500) {
    return `Canada Post's own gateway returned HTTP ${status}. This is an outage on their side, not a problem with your key.`;
  }
  if (status) {
    return `Canada Post returned HTTP ${status}${text ? `: ${text.slice(0, 300)}` : ''}`;
  }
  return 'Canada Post returned an empty response.';
}

/** True when a proxy response body actually came from one of our proxies. */
function isProxyEnvelope(json) {
  return !!json && typeof json === 'object' &&
    ('json' in json || 'xml' in json || 'error' in json || 'rates' in json || 'base64' in json || 'status' in json);
}

/**
 * Read a proxy response and say what kind of answer it was.
 *
 * The distinction matters per hop. A static host answers /api/... with a 404
 * HTML page, which simply means "no local proxy here, keep walking". The same
 * reply from the Google Apps Script webhook means something is wrong with the
 * deployment, and reporting it as "no proxy here" sends the publisher off to
 * reconnect a sheet that is already connected.
 */
async function readProxyResponse(resp) {
  let text = '';
  try {
    text = await resp.text();
  } catch (_) {
    return { kind: 'unreadable', status: resp.status };
  }

  const trimmed = String(text || '').trim();
  if (!trimmed) return { kind: 'empty', status: resp.status, body: '' };

  let json = null;
  try {
    json = JSON.parse(trimmed);
  } catch (_) {
    return { kind: 'not-json', status: resp.status, body: trimmed };
  }

  if (!isProxyEnvelope(json)) {
    return { kind: 'not-envelope', status: resp.status, json, body: trimmed };
  }
  return { kind: 'envelope', status: resp.status, json };
}

/**
 * Explain a Google Apps Script webhook that answered with something other than
 * one of our envelopes. Apps Script serves a sign-in page, an error page or a
 * redirect as HTML, so the body itself says which of the usual deployment
 * mistakes it is.
 */
export function describeAppsScriptProxyFailure(result = {}) {
  const body = String(result.body || '');
  const looksHtml = /^\s*<(?:!doctype|html|head|body)/i.test(body) || /<\/html>/i.test(body);

  if (/sign in|accounts\.google\.com|AccountChooser|ServiceLogin/i.test(body)) {
    return 'Your Google Sheet connection answered with a Google sign-in page instead of data. ' +
      'The Apps Script deployment is set to require sign-in. Redeploy it with "Who has access" set to ' +
      '"Anyone", then try again.';
  }
  if (/authoriz|permission|access denied/i.test(body) && looksHtml) {
    return 'Your Google Sheet connection answered with an authorization page instead of data. ' +
      'Open the Apps Script project, run any function once to grant permissions, then redeploy it ' +
      'with "Who has access" set to "Anyone".';
  }
  if (/script function not found|TypeError|ReferenceError|Exception/i.test(body)) {
    return 'Your Google Sheet script hit an error while handling the request. ' +
      'It is probably running an older version — open Settings, copy the latest script, and redeploy it.';
  }
  if (looksHtml || result.kind === 'not-json') {
    return 'Your Google Sheet connection answered with a web page instead of data. ' +
      'That usually means the deployment is out of date, was removed, or the saved address points at a ' +
      '/dev URL rather than the /exec one. Open Settings, copy the latest script, redeploy it, and paste ' +
      'the new web app URL.';
  }
  if (result.kind === 'empty') {
    return 'Your Google Sheet connection answered with an empty response. ' +
      'Open Settings, copy the latest script, and redeploy it.';
  }
  return 'Your Google Sheet connection answered with an unexpected response. ' +
    'Open Settings, copy the latest script, and redeploy it.';
}

/**
 * A proxy answered. Decide whether it carries a usable payload or a failure
 * worth reporting; throw for the latter so the real cause reaches the screen.
 */
function unwrapProxyEnvelope(json, { endpoint = '', isTest = false } = {}) {
  if (json.error) throw new Error(String(json.error));

  const status = Number(json.status || 0);
  const failed = json.ok === false || (status >= 400);
  if (failed) {
    const rawBody = typeof json.json === 'string' ? json.json : (json.xml || JSON.stringify(json.json || {}));
    const err = new Error(describeCanadaPostFailure({ status, body: rawBody, endpoint, isTest }));
    err.status = status;
    err.body = rawBody;
    throw err;
  }
  return json;
}

/**
 * Distinguish "this hop isn't available" (offline, CORS, aborted probe) from
 * "Canada Post gave a real answer and it was a failure". Only the first is
 * worth falling through to the next hop for.
 */
function isDefinitiveProxyError(err) {
  const msg = String((err && err.message) || err || '');
  if (!msg) return false;
  if (err && err.name === 'AbortError') return false;
  return !/Failed to fetch|NetworkError|network error|load failed|aborted|ECONNREFUSED|fetch failed/i.test(msg);
}

/**
 * A purchase request that may have reached Canada Post (relay timed out or
 * the answer was lost) is NOT the same as one that never left the browser.
 * The relay may already have created and billed the label, so the message
 * must say the outcome is unknown and tell the owner to check before retrying.
 */
export function unknownPurchaseOutcomeError(detail) {
  const err = new Error(
    'We could not confirm whether Canada Post created this label' + (detail ? ` (${detail})` : '') + '. ' +
    'It may have been purchased and billed already. Before buying again, check your Canada Post account (or the Shipments list there) ' +
    'for a label to this address, and void it if you do not need it.'
  );
  err.outcomeUnknown = true;
  return err;
}

/** Turned away before Canada Post was asked: signed out, not allowed, or the request was incomplete. */
const CLOUD_REFUSED_FIRST = new Set(['unauthenticated', 'permission-denied', 'invalid-argument', 'failed-precondition', 'not-found']);

/** Could this failed purchase through Cloud Functions have reached Canada Post all the same? */
function cloudPurchaseMayHaveRun(err) {
  if (Number(err?.status) > 0) return false; // Canada Post answered, and the answer was no.
  if (CLOUD_REFUSED_FIRST.has(String(err?.code || '').replace(/^functions\//, ''))) return false;
  return !/required$|^Disallowed |client is not ready|not called in the Test Profile/i.test(String(err?.message || ''));
}

/** Abort a proxy probe that never answers, so a hung host can't freeze the UI. */
function withTimeout(ms) {
  try {
    if (typeof AbortController === 'undefined') return { signal: undefined, done: () => {} };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return { signal: controller.signal, done: () => clearTimeout(timer) };
  } catch (_) {
    return { signal: undefined, done: () => {} };
  }
}

function createSimulatedShipment(reason = 'Sandbox test simulation') {
  const mockShipmentId = `CP-SHIP-${Date.now().toString().slice(-8)}`;
  const mockTrackingPin = `7012${Date.now().toString().slice(-12)}`;
  const mockLabelUrl = `local://canadapost/label/${mockTrackingPin}`;
  return {
    ok: true,
    shipmentId: mockShipmentId,
    trackingPin: mockTrackingPin,
    labelUrl: mockLabelUrl,
    receiptUrl: mockLabelUrl,
    isSimulated: true,
    simulationReason: reason
  };
}

function shouldSimulateSandboxShipment({ isTest, allowSimulation, error }) {
  const allowed = allowSimulation === null ? isSimulationAllowed({ isTest }) : !!allowSimulation;
  if (!allowed) return false;
  const msg = String(error?.message || error || '');
  if (/401|403|unauthorized|forbidden|rejected these credentials|API key is missing|AAA Authentication/i.test(msg)) {
    return false;
  }
  return true;
}

export async function executeCanadaPostProxy({
  targetEndpoint,
  jsonPayload = '',
  method = '',
  product = '',
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  zonosAccountKey = '',
  isTest = false,
  allowSimulation = null,
  scope = '',
  isShipment: isShipmentCall = null
}) {
  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  const httpMethod = String(method || (jsonPayload ? 'POST' : 'GET')).toUpperCase();
  const isShipment = isShipmentCall === null
    ? (httpMethod === 'POST' && (targetEndpoint.indexOf('shipments') !== -1 || targetEndpoint.indexOf('ncshipment') !== -1))
    : !!isShipmentCall;
  const productBucket = String(product || '').trim()
    || (targetEndpoint.indexOf('tracking') !== -1 ? 'tracking' : (isShipment || targetEndpoint.indexOf('shipping') !== -1 ? 'shipping' : 'rating'));
  const localProxyUrl = isShipment ? '/api/canadapost/shipment' : '/api/canadapost/rates';

  const runOnce = async () => {
    // 1. Try local dev / backend proxy first if running in browser.
    const local = await askLocalHelper({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, allowSimulation, scope, key, secret, httpMethod, isShipment, localProxyUrl });
    if (local) return local;

    // 2. Try Firebase Cloud Functions v2 (when routed) or legacy Apps Script proxy
    const cloudAnswer = await askCloud({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, scope, key, secret, httpMethod, isShipment });
    if (cloudAnswer) return cloudAnswer;
    const sheetsUrl = getSavedSheetsUrl();
    const sheetAnswer = await askSheetScript({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, allowSimulation, scope, key, secret, httpMethod, isShipment, sheetsUrl });
    if (sheetAnswer) return sheetAnswer;

    // 3. Direct fetch to Canada Post Gateway
    return await askCanadaPost({ targetEndpoint, jsonPayload, zonosAccountKey, isTest, allowSimulation, httpMethod, isShipment, sheetsUrl });
  };

  let attempt = 0;
  while (true) {
    try {
      return await scheduleCanadaPostCall(productBucket, runOnce);
    } catch (err) {
      if (err?.outcomeUnknown) throw err;
      const status = Number(err?.status || 0);
      const body = String(err?.body || err?.message || '');
      const verdict = status ? classifyCanadaPostFailure({ status, body }) : null;
      if (verdict?.category === 'throttled') {
        noteCanadaPostThrottled(productBucket);
      }
      const safeToRetry = verdict && verdict.retryable && attempt < Math.min(2, verdict.retryLimit || 0)
        && (!isShipment || status === 429);
      if (!safeToRetry) throw err;
      const waitMs = Math.max(verdict.retryAfterMs || 0, canadaPostBackoffMs(attempt));
      await new Promise(resolve => setTimeout(resolve, Math.min(waitMs, 5000)));
      attempt += 1;
    }
  }
}

/** Asks the helper on this computer, when there is one. */
async function askLocalHelper({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, allowSimulation, scope, key, secret, httpMethod, isShipment, localProxyUrl }) {
  if (typeof window !== 'undefined') {
    const probe = withTimeout(isShipment ? 60000 : 8000);
    try {
      const proxyResp = await fetch(localProxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonPayload,
          method: httpMethod,
          isTest,
          apiKey: key,
          apiSecret: secret,
          targetEndpoint,
          customerNumber,
          zonosAccountKey,
          scope
        }),
        signal: probe.signal
      });
      const local = await readProxyResponse(proxyResp);
      if (local.kind === 'envelope') {
        const data = local.json;
        unwrapProxyEnvelope(data, { endpoint: targetEndpoint, isTest });
        if (data.rates && Array.isArray(data.rates)) return { ok: true, rates: data.rates };
        if (data.trackingPin && data.labelUrl) return { ok: true, ...data };
        if (data.json) return { ok: true, json: data.json };
        if (data.xml) return { ok: true, json: data.xml };
        if (data.ok) return { ok: true, json: '' };
      }
    } catch (localErr) {
      if (isShipment && localErr && localErr.name === 'AbortError') {
        throw unknownPurchaseOutcomeError('the backend took too long to answer');
      }
      if (isDefinitiveProxyError(localErr)) {
        if (isShipment && shouldSimulateSandboxShipment({ isTest, allowSimulation, error: localErr })) {
          return createSimulatedShipment(localErr.message || 'Sandbox test mode simulation');
        }
        throw localErr;
      }
    } finally {
      probe.done();
    }
  }
  return null;
}

/** Asks through the app's own server. */
async function askCloud({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, scope, key, secret, httpMethod, isShipment }) {
  if (isCloudRoute('shipping')) {
    try {
      const spendy = httpMethod === 'POST' && /(?:shipments|manifests|refunds)/i.test(String(targetEndpoint || ''));
      const json = await callCloud(
        'shipping',
        'canadapost',
        { endpoint: targetEndpoint, method: httpMethod, jsonPayload, apiKey: key, apiSecret: secret, customerNumber, zonosAccountKey, isTest, scope },
        spendy ? { idempotencyKey: makeIdempotencyKey('cp') } : {},
      );
      if (json) {
        const fakeResp = { ok: true, status: json.status || 200, text: async () => JSON.stringify(json), json: async () => json };
        const relay = await readProxyResponse(fakeResp);
        if (relay.kind === 'envelope') {
          unwrapProxyEnvelope(relay.json, { endpoint: targetEndpoint, isTest });
          const respText = typeof relay.json.json === 'string' ? relay.json.json : JSON.stringify(relay.json.json || {});
          return { ok: true, json: respText, authMode: relay.json.authMode, mediaType: relay.json.mediaType, via: 'cloud' };
        }
      }
      throw new Error('Cloud Functions did not return a readable Canada Post reply.');
    } catch (e) {
      // Same promise as the Google Sheet relay below: when the answer to a purchase is lost, say so, or the
      // owner presses Buy again and pays for the label twice.
      if (isShipment && cloudPurchaseMayHaveRun(e)) throw unknownPurchaseOutcomeError(e && e.message);
      throw e;
    }
  }
  return null;
}

/** Asks through the Google Sheet. */
async function askSheetScript({ targetEndpoint, jsonPayload, customerNumber, zonosAccountKey, isTest, allowSimulation, scope, key, secret, httpMethod, isShipment, sheetsUrl }) {
  if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
    const gasProbe = withTimeout(isShipment ? 60000 : 15000);
    try {
      const gasResp = await postToScript(sheetsUrl, 'proxycanadapost', {
        endpoint: targetEndpoint,
        method: httpMethod,
        jsonPayload,
        apiKey: key,
        apiSecret: secret,
        customerNumber,
        zonosAccountKey,
        isTest,
        scope
      }, { signal: gasProbe.signal });
      const relay = await readProxyResponse(gasResp);
      if (relay.kind === 'envelope') {
        const json = relay.json;
        unwrapProxyEnvelope(json, { endpoint: targetEndpoint, isTest });
        if (json.json) return { ok: true, json: json.json };
        if (json.xml) return { ok: true, json: json.xml };
        if (json.ok) return { ok: true, json: '' };
      }
      throw new Error(describeAppsScriptProxyFailure(relay));
    } catch (gasErr) {
      if (isDefinitiveProxyError(gasErr)) {
        if (isShipment && shouldSimulateSandboxShipment({ isTest, allowSimulation, error: gasErr })) {
          return createSimulatedShipment(gasErr.message || 'Sandbox test mode simulation');
        }
        throw gasErr;
      }
      // Once a shipment POST was sent to the relay and timed out or dropped,
      // never fall through to direct CORS failure / simulated label — the relay
      // may have already billed the credentialed account even if Sandbox Test Mode is toggled on.
      if (isShipment) {
        throw unknownPurchaseOutcomeError(gasErr && gasErr.message);
      }
    } finally {
      gasProbe.done();
    }
  }
  return null;
}

/** Asks Canada Post directly. */
async function askCanadaPost({ targetEndpoint, jsonPayload, zonosAccountKey, isTest, allowSimulation, httpMethod, isShipment, sheetsUrl }) {
  try {
    const headers = {
      'Accept': 'application/json',
      'Accept-language': 'en-CA'
    };
    if (httpMethod !== 'GET' && httpMethod !== 'DELETE') {
      headers['Content-Type'] = 'application/json';
    }
    if (zonosAccountKey && zonosAccountKey.trim()) {
      headers['X-CPC-Zonos-Key'] = zonosAccountKey.trim();
    }

    const fetchOpts = { method: httpMethod, headers };
    if (jsonPayload && httpMethod !== 'GET' && httpMethod !== 'DELETE') {
      fetchOpts.body = jsonPayload;
    }

    const resp = await fetch(targetEndpoint, fetchOpts);

    const text = await resp.text();
    if (!resp.ok) {
      const err = new Error(describeCanadaPostFailure({
        status: resp.status,
        body: text,
        endpoint: targetEndpoint,
        isTest
      }));
      err.status = resp.status;
      err.body = text;
      throw err;
    }
    return { ok: true, json: text };
  } catch (directErr) {
    if (isDefinitiveProxyError(directErr)) throw directErr;

    if (isShipment && (allowSimulation === null ? isSimulationAllowed({ isTest }) : !!allowSimulation)) {
      return createSimulatedShipment(directErr.message || 'Canada Post gateway unreachable');
    }

    if (isShipment) {
      throw new Error(
        `Canada Post could not be reached, so no label was purchased and no shipment was created (${directErr.message}). ` +
        'Check your connection, or run the local backend / Google Apps Script proxy, then try again.'
      );
    }
    const isCors = /Failed to fetch|NetworkError|CORS|cross-origin/i.test(directErr.message || '');
    if (isCors) {
      throw new Error(
        sheetsUrl
          ? 'Canada Post connection: the request could not be routed through your Google Sheet, and Canada Post does not accept direct browser requests. ' +
            'Open Settings, copy the latest script, and redeploy your Google Sheet web app with "Who has access" set to "Anyone".'
          : 'Canada Post connection: Browser CORS restriction. Canada Post Web Services does not allow direct browser requests. ' +
            'Please ensure your Google Sheet is connected in the Settings tab (or run the local backend proxy) so requests can be securely routed.'
      );
    }
    throw new Error(`Canada Post connection: ${directErr.message}`);
  }
}

/**
 * Fetch live rates directly from Canada Post or via proxy
 */
export async function getCanadaPostRates({
  originPostalCode = '',
  destCountry = 'CA',
  destPostalOrZip = '',
  weightKg = 0.5,
  lengthCm = 20,
  widthCm = 15,
  heightCm = 2,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  contractId = '',
  quoteType = 'auto',
  isTest = false
}) {
  const baseUrl = isTest ? CANADAPOST_SANDBOX_URL : CANADAPOST_PRODUCTION_URL;
  const targetEndpoint = `${baseUrl}${CANADAPOST_RATING_API.pricesPath}`;

  const quoteOnce = async (type) => {
    const jsonPayload = buildRateScenarioJson({
      originPostalCode,
      destCountry,
      destPostalOrZip,
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      customerNumber,
      contractId,
      quoteType: type
    });

    const result = await executeCanadaPostProxy({
      targetEndpoint,
      jsonPayload,
      apiKey,
      apiSecret,
      customerNumber,
      isTest
    });

    if (result.rates && Array.isArray(result.rates)) return result.rates;
    if (result.json) return parseCanadaPostPriceQuotes(result.json);
    throw new Error('Empty response from Canada Post Rating API');
  };

  // If quoteType is explicitly requested as 'counter' or 'retail', or if no customer number is provided:
  if (quoteType === 'counter' || quoteType === 'retail' || !String(customerNumber || '').trim()) {
    const retailQuotes = await quoteOnce('counter');
    return retailQuotes.map(q => ({ ...q, quoteType: 'counter', isRetail: true }));
  }

  // A commercial quote is the right first ask when there is a customer number:
  // it returns the account's negotiated prices. But Canada Post answers a
  // commercial request for an account with no contracted rates on that route with an
  // EMPTY list and HTTP 200 — no error, no explanation.
  //
  // When commercial comes back empty, ask again for the published retail
  // rates. Those require the customer number and contract id to be absent
  // entirely in the scenario payload.
  const wantsCommercial = !!String(customerNumber || '').trim();
  const first = await quoteOnce(wantsCommercial ? 'commercial' : 'counter');

  if (first.length > 0 || !wantsCommercial) {
    return first.map(q => ({ ...q, quoteType: wantsCommercial ? 'commercial' : 'counter' }));
  }

  const retail = await quoteOnce('counter');
  return retail.map(q => ({ ...q, quoteType: 'counter', isRetail: true, commercialUnavailable: true }));
}

/**
 * Characters that survive .trim() but corrupt a credential.
 *
 * Canada Post keys and passwords are plain ASCII. Copying one out of a PDF,
 * an email or the Developer Program portal can carry along a zero-width
 * space, a soft hyphen or a directional mark — invisible on screen, and
 * sitting inside the string rather than at its edges, so trimming does not
 * touch them. The gateway then sees a password that is not the one shown on
 * screen and answers E002, which reads exactly like a wrong password.
 */
const CP_INVISIBLE_CHARS = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const CP_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * Clean one credential and report what had to be removed, so a paste that
 * looked fine but was not can be named instead of guessed at.
 */
export function sanitizeCanadaPostCredential(value) {
  const raw = String(value == null ? '' : value);
  const stripped = raw.replace(CP_INVISIBLE_CHARS, '').replace(CP_CONTROL_CHARS, '');
  const clean = stripped.trim();

  const issues = [];
  if (stripped !== raw) issues.push('invisible');
  if (raw !== raw.trim()) issues.push('padded');
  if (/\s/.test(clean)) issues.push('internal-space');
  if (/[^\x20-\x7E]/.test(clean)) issues.push('non-ascii');

  return { value: clean, raw, issues, changed: clean !== raw };
}

/**
 * Canada Post runs two credential systems, and only one of them works here.
 *
 *  - Developer Program ("Web Services", what this app speaks): the key is
 *    issued as a single string of the form USERNAME:PASSWORD. The half before
 *    the colon is the username, the half after it is the password, and they
 *    are sent as HTTP Basic to soa-gw.canadapost.ca (or ct.soa-gw for the
 *    development key).
 *  - Developer Portal (newer): issues an OAuth 2.0 client ID and client
 *    secret — a single 32-character hex string with no colon — which are
 *    exchanged for a Bearer token and used against
 *    api.canadapost-postescanada.ca. They are NOT accepted by soa-gw under
 *    any authentication scheme.
 *
 * A portal client ID pasted into this card therefore fails with E002 forever,
 * and no toggle on the card can change that. Telling the two apart by shape is
 * the difference between "check your password again" (useless) and "you have
 * the wrong kind of key, here is how to get the right one".
 */
export function classifyCanadaPostKeyKind(apiKey = '') {
  const key = sanitizeCanadaPostCredential(apiKey).value;
  if (!key) return 'unknown';
  if (key.includes(':')) return 'legacy-combined';
  if (/^[0-9a-f]{32}$/i.test(key)) return 'portal-client-id';
  return 'legacy';
}

/**
 * Canada Post shows the Developer Program key as one "USERNAME:PASSWORD"
 * string, so pasting the whole thing into the key box is the natural mistake.
 * Split it rather than failing on it.
 */
export function splitCanadaPostApiKey(apiKey = '', apiSecret = '') {
  const key = sanitizeCanadaPostCredential(apiKey).value;
  const secret = sanitizeCanadaPostCredential(apiSecret).value;
  const idx = key.indexOf(':');
  if (idx <= 0) return { apiKey: key, apiSecret: secret, split: false };
  return {
    apiKey: key.slice(0, idx),
    apiSecret: key.slice(idx + 1) || secret,
    split: true
  };
}

/**
 * Look at a key and password before spending a network round trip on them.
 * Everything here is a shape problem the publisher can see and fix; none of
 * it can tell whether the account itself is valid.
 */
export function inspectCanadaPostCredentials({ apiKey = '', apiSecret = '', customerNumber = '' } = {}) {
  const key = sanitizeCanadaPostCredential(apiKey);
  const secret = sanitizeCanadaPostCredential(apiSecret);
  const findings = [];

  const describe = (label, result) => {
    if (result.issues.includes('invisible')) {
      findings.push(`Your ${label} contains hidden characters that do not show on screen — usually picked up when copying from a PDF or a web page. Retype it by hand, or copy it through a plain text editor.`);
    }
    if (result.issues.includes('internal-space')) {
      findings.push(`Your ${label} has a space inside it. Canada Post keys never contain spaces.`);
    }
    if (result.issues.includes('non-ascii')) {
      findings.push(`Your ${label} contains an unusual character, such as a curly quote or an accented letter. Canada Post keys are plain letters and numbers only.`);
    }
  };
  describe('API key', key);
  describe('API password', secret);

  const kind = classifyCanadaPostKeyKind(key.value);
  if (kind === 'legacy-combined') {
    findings.push('Your API key still has the password joined onto it. Canada Post shows the pair as "key:password" — the part before the colon goes in the key box, the part after it in the password box. (The Diagnose button splits it for you automatically.)');
  }
  if (key.value && secret.value && key.value === secret.value) {
    findings.push('The API key and the API password are identical. They are two different values from the Canada Post Developer Program.');
  }

  const custDigits = normalizeCustomerNumber(customerNumber);
  if (customerNumber && !isValidCustomerNumber(custDigits)) {
    findings.push(`The customer number should be 7 to 10 digits; this one is ${custDigits.length}.`);
  }

  return { apiKey: key, apiSecret: secret, customerNumber: custDigits, keyKind: kind, findings, ok: findings.length === 0 };
}

/** Canada Post's own wording for "these credentials were refused". */
export function isCanadaPostAuthFailure(message) {
  return /E002|AAA Authentication|Authentication Failure|HTTP 401|rejected these credentials/i.test(String(message || ''));
}

/**
 * Work out WHY Canada Post is refusing, rather than restating that it is.
 *
 * E002 covers a handful of distinct causes that look identical on the card,
 * and they are separable by experiment: a development key refused by the live
 * gateway is accepted by the sandbox one, and a customer number the key is not
 * entitled to fails only when that number is sent. So try the combinations,
 * cheapest first, and stop at the first that works.
 *
 * `probe` is injected so this is testable without a network.
 */
export async function diagnoseCanadaPostConnection({
  apiKey = '',
  apiSecret = '',
  customerNumber = '',
  contractId = '',
  isTest = false,
  probe = null
} = {}) {
  const inspection = inspectCanadaPostCredentials({ apiKey, apiSecret, customerNumber });
  // A key pasted whole as "username:password" is a paste mistake, not a bad
  // credential — split it and test what the publisher actually meant.
  const pair = splitCanadaPostApiKey(apiKey, apiSecret);
  const key = pair.apiKey;
  const secret = pair.apiSecret;
  const cust = inspection.customerNumber;
  const splitKeyKind = classifyCanadaPostKeyKind(key);

  if (splitKeyKind === 'legacy' || splitKeyKind === 'legacy-combined') {
    return {
      ok: false,
      verdict: 'wrong-key-system',
      headline: 'This legacy API key is no longer accepted by Canada Post.',
      steps: [
        'Canada Post retired its older "Developer Program" (which issued username:password keys joined by a colon) in April 2026.',
        'The new Developer Portal API strictly requires an OAuth 2.0 Client ID (a 32-character code without a colon).',
        'Sign in at https://developer-developpeur.canadapost-postescanada.ca/ to register a new App and get an OAuth Client ID and Secret.',
        'Paste the new Client ID into the key box and the Client Secret into the password box, then test again.'
      ],
      attempts: [],
      inspection,
      keySplit: pair.split
    };
  }

  if (!key || !secret) {
    return {
      ok: false,
      verdict: 'missing-credentials',
      headline: 'Add both an API key and an API password before testing.',
      steps: [],
      attempts: [],
      inspection
    };
  }

  const run = probe || (async ({ sandbox, withCustomer }) => getCanadaPostRates({
    originPostalCode: 'M4B1B3',
    destCountry: 'CA',
    destPostalOrZip: 'V6B2W9',
    weightKg: 0.5,
    apiKey: key,
    apiSecret: secret,
    customerNumber: withCustomer ? cust : '',
    contractId: withCustomer ? contractId : '',
    isTest: sandbox
  }));

  // Cheapest first: the configured environment, then the other one. The
  // customer number is only dropped after a plain attempt has already failed,
  // so a working configuration is never reported as a broken one.
  const plan = [
    { sandbox: !!isTest, withCustomer: !!cust },
    { sandbox: !isTest, withCustomer: !!cust }
  ];
  if (cust) {
    plan.push({ sandbox: !!isTest, withCustomer: false });
    plan.push({ sandbox: !isTest, withCustomer: false });
  }

  const attempts = [];
  let success = null;
  for (const step of plan) {
    if (attempts.some(a => a.sandbox === step.sandbox && a.withCustomer === step.withCustomer)) continue;
    try {
      const quotes = await run(step);
      const attempt = { ...step, ok: true, error: '', quoteCount: Array.isArray(quotes) ? quotes.length : 0 };
      attempts.push(attempt);
      success = attempt;
      break;
    } catch (err) {
      attempts.push({ ...step, ok: false, error: String((err && err.message) || err), quoteCount: 0 });
    }
  }

  return { ...classifyCanadaPostDiagnosis({ attempts, success, isTest, inspection }), attempts, inspection, keySplit: pair.split };
}

/** Turn the probe results into a verdict and a short list of next steps. */
export function classifyCanadaPostDiagnosis({ attempts = [], success = null, isTest = false, inspection = null } = {}) {
  const envName = (sandbox) => (sandbox ? 'the sandbox gateway' : 'the live gateway');

  if (success) {
    const matchesConfig = success.sandbox === !!isTest && (success.withCustomer || !inspection?.customerNumber);
    if (matchesConfig) {
      return {
        ok: true,
        verdict: 'working',
        headline: `Connected. Canada Post returned ${success.quoteCount} service${success.quoteCount === 1 ? '' : 's'}.`,
        steps: []
      };
    }
    const steps = [];
    if (success.sandbox !== !!isTest) {
      steps.push(success.sandbox
        ? 'Turn the Sandbox Environment toggle ON. This is a development key, and development keys only work against the sandbox gateway.'
        : 'Turn the Sandbox Environment toggle OFF. This is a production key, and production keys only work against the live gateway.');
    }
    if (!success.withCustomer && inspection?.customerNumber) {
      steps.push(`Clear the customer number (${inspection.customerNumber}). Canada Post accepts this key, but not with that customer number attached — it belongs to a different account, or this key has no contract pricing on it. Rates still work without it.`);
    }
    return {
      ok: false,
      verdict: 'wrong-settings',
      headline: `Your key and password are good. They work against ${envName(success.sandbox)}${success.withCustomer ? '' : ', without the customer number'} — not with the settings saved right now.`,
      steps
    };
  }

  const allAuth = attempts.length > 0 && attempts.every(a => isCanadaPostAuthFailure(a.error));
  if (allAuth) {
    return {
      ok: false,
      verdict: 'bad-credentials',
      headline: 'Canada Post refused this Client ID and Secret on both gateways, with and without the customer number.',
      steps: [
        'The keys themselves are the problem, so no combination of settings in this app will fix it.',
        'Sign in to the Canada Post Developer Portal and open your App credentials page, then copy the Client ID and Secret again from there.',
        'Make sure you are copying the Client Secret, not a general account password.',
        'A brand new production key can take up to a business day to activate, while the test key works immediately — if the account is new, try the test key with Sandbox Environment turned on.',
        'If the key is definitely correct and still refused, the account may not be subscribed to the Rating API. Check your App subscriptions in the portal.'
      ]
    };
  }

  const nonAuth = attempts.find(a => !isCanadaPostAuthFailure(a.error));
  if (nonAuth) {
    return {
      ok: false,
      verdict: 'other-failure',
      headline: 'The key and password were not the problem — the request failed for another reason.',
      steps: [nonAuth.error || 'Canada Post returned an unexpected response.']
    };
  }

  return {
    ok: false,
    verdict: 'unknown',
    headline: 'Canada Post could not be reached, so the key could not be checked.',
    steps: ['Check your internet connection, and that your Google Sheet is connected in Settings so requests can be routed.']
  };
}

/**
 * Lightweight ping test function to verify Canada Post credentials
 */
export async function testCanadaPostConnection({
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  isTest = false
}) {
  if (!apiKey || !apiSecret) {
    throw new Error('API Key and Secret / Password are required');
  }

  const inspection = {
    keyKind: classifyCanadaPostKeyKind(apiKey),
    secretKind: classifyCanadaPostKeyKind(apiSecret),
    customerNumber
  };

  if (inspection.keyKind === 'legacy' || inspection.keyKind === 'legacy-combined') {
    return {
      ok: false,
      verdict: 'wrong-key-system',
      headline: 'This legacy API key is no longer accepted by Canada Post.',
      steps: [
        'Canada Post retired its older "Developer Program" (which issued username:password keys joined by a colon) in April 2026.',
        'The new Developer Portal API strictly requires an OAuth 2.0 Client ID (a 32-character code without a colon).',
        'Sign in at https://developer-developpeur.canadapost-postescanada.ca/ to register a new App and get an OAuth Client ID and Secret.',
        'Paste the new Client ID into the key box and the Client Secret into the password box, then test again.'
      ]
    };
  }

  // Test rating quote from Toronto to Vancouver
  const quotes = await getCanadaPostRates({
    originPostalCode: 'M4B1B3',
    destCountry: 'CA',
    destPostalOrZip: 'V6B2W9',
    weightKg: 0.5,
    lengthCm: 20,
    widthCm: 15,
    heightCm: 2,
    apiKey,
    apiSecret,
    customerNumber,
    isTest
  });

  return {
    ok: true,
    servicesCount: quotes.length,
    quotes
  };
}

/**
 * Parse a Canada Post tracking summary XML document.
 */
export function parseCanadaPostTrackingSummary(jsonText) {
  if (!jsonText || (typeof jsonText !== 'string' && typeof jsonText !== 'object')) {
    throw new Error('Empty response from Canada Post Tracking API');
  }

  let data;
  if (typeof jsonText === 'object' && jsonText !== null) {
    data = jsonText;
  } else {
    try {
      data = JSON.parse(jsonText);
    } catch (err) {
      throw new Error('Invalid JSON response from Canada Post Tracking API');
    }
  }

  if (Array.isArray(data.messages) && data.messages.length > 0) {
    const msg = data.messages[0];
    throw new Error(`Canada Post [${msg.code || 'ERROR'}]: ${msg.description || 'Tracking lookup failed'}`);
  }
  if (data.messages && data.messages.message) {
    const msg = Array.isArray(data.messages.message) ? data.messages.message[0] : data.messages.message;
    const code = msg.code || 'ERROR';
    const desc = msg.description || 'Tracking lookup failed';
    throw new Error(`Canada Post [${code}]: ${desc}`);
  }

  // Handle Developer Portal and legacy shapes (pins[0].summaries[0], pinSummaries.pinSummary, trackingSummary.pinSummary)
  const pinSummary = data.trackingSummary?.pinSummary ||
    (Array.isArray(data.pinSummaries?.pinSummary) ? data.pinSummaries.pinSummary[0] : data.pinSummaries?.pinSummary) ||
    (Array.isArray(data.pins) ? (data.pins[0]?.summaries?.[0] || data.pins[0]) : null) ||
    (Array.isArray(data.pinSummary) ? data.pinSummary[0] : data.pinSummary) ||
    data;

  const pin = pinSummary.pin || pinSummary.pinNumber || '';
  if (!pin) {
    throw new Error('Canada Post returned no tracking record for that PIN.');
  }

  return {
    ok: true,
    found: true,
    pin,
    originPostalId: pinSummary.originPostalId || pinSummary.originPostalCode || '',
    destinationPostalId: pinSummary.destinationPostalId || pinSummary.destinationPostalCode || '',
    destinationProvince: pinSummary.destinationProvince || '',
    serviceName: pinSummary.serviceName || pinSummary.serviceDescription || '',
    status: pinSummary.eventDescription || pinSummary.statusDescription || pinSummary.status || '',
    eventDateTime: pinSummary.eventDateTime || pinSummary.dateTime || '',
    eventLocation: pinSummary.eventLocation || pinSummary.location || '',
    expectedDeliveryDate: pinSummary.expectedDeliveryDate || pinSummary.deliveryDate || '',
    actualDeliveryDate: pinSummary.actualDeliveryDate || '',
    attemptedDate: pinSummary.attemptedDate || ''
  };
}

/**
 * Verify a tracking PIN exists at Canada Post, confirming a purchased label is real
 * and reached the merchant's account. Routes through the same proxy chain as the
 * other calls so it works from GitHub Pages as well as local dev.
 */
export async function verifyCanadaPostTrackingPin({
  pin,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  isTest = false
}) {
  const cleanPin = String(pin || '').replace(/[^0-9A-Za-z]/g, '');
  if (!cleanPin) throw new Error('A tracking PIN is required.');

  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  if (!hasCanadaPostCredentials({ apiKey: key, apiSecret: secret })) {
    throw new Error('Add your Canada Post API key and secret in Tax Centre → Canada Post Direct API before checking a tracking PIN.');
  }
  const env = resolveCanadaPostEnvironment({ isTest });
  const targetEndpoint = `${env.baseUrl}${CANADAPOST_TRACKING_API.summaryPath.replace('{pin}', encodeURIComponent(cleanPin))}`;

  // 1. Local dev / backend proxy
  if (typeof window !== 'undefined') {
    const probe = withTimeout(8000);
    try {
      const proxyResp = await fetch(
        `/api/canadapost/track?pin=${encodeURIComponent(cleanPin)}&test=${env.isTest ? 'true' : 'false'}`,
        { headers: { 'x-cp-api-key': key, 'x-cp-api-secret': secret }, signal: probe.signal }
      );
      const local = await readProxyResponse(proxyResp);
      if (local.kind === 'envelope') {
        unwrapProxyEnvelope(local.json, { endpoint: targetEndpoint, isTest: env.isTest });
        const respText = typeof local.json.json === 'string' ? local.json.json : JSON.stringify(local.json.json || {});
        if (local.json.json || local.json.xml) return { ...parseCanadaPostTrackingSummary(respText || local.json.xml), environment: env };
      }
    } catch (localErr) {
      if (isDefinitiveProxyError(localErr)) throw localErr;
    } finally {
      probe.done();
    }
  }

  // 2. Firebase Cloud Functions v2 (when routed) or legacy Google Apps Script proxy
  if (isCloudRoute('shipping')) {
    try {
      const json = await callCloud('shipping', 'canadapost', {
        endpoint: targetEndpoint,
        apiKey: key,
        apiSecret: secret,
        isTracking: true,
        isTest: env.isTest,
      });
      if (json) {
        unwrapProxyEnvelope(json, { endpoint: targetEndpoint, isTest: env.isTest });
        const respText = typeof json.json === 'string' ? json.json : JSON.stringify(json.json || {});
        if (json.json || json.xml) return { ...parseCanadaPostTrackingSummary(respText || json.xml), environment: env };
      }
    } catch (err) {
      // Canada Post's own answer (no such number, wrong key) beats the browser's "Failed to fetch" below.
      if (isDefinitiveProxyError(err)) throw err;
    }
  }
  const sheetsUrl = getSavedSheetsUrl();
  if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
    try {
      const gasResp = await postToScript(sheetsUrl, 'proxycanadapost', {
        endpoint: targetEndpoint,
        apiKey: key,
        apiSecret: secret,
        isTracking: true,
        isTest: env.isTest
      });
      const relay = await readProxyResponse(gasResp);
      if (relay.kind === 'envelope') {
        unwrapProxyEnvelope(relay.json, { endpoint: targetEndpoint, isTest: env.isTest });
        const respText = typeof relay.json.json === 'string' ? relay.json.json : JSON.stringify(relay.json.json || {});
        if (relay.json.json || relay.json.xml) return { ...parseCanadaPostTrackingSummary(respText || relay.json.xml), environment: env };
      }
      throw new Error(describeAppsScriptProxyFailure(relay));
    } catch (gasErr) {
      if (isDefinitiveProxyError(gasErr)) throw gasErr;
    }
  }

  // 3. Direct fetch (only works if endpoint allows unauthenticated or CORS-enabled access)
  const resp = await fetch(targetEndpoint, {
    headers: {
      'Accept': 'application/json',
      'Accept-language': 'en-CA'
    }
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(describeCanadaPostFailure({
      status: resp.status,
      body: text,
      endpoint: targetEndpoint,
      isTest: env.isTest
    }));
  }
  return { ...parseCanadaPostTrackingSummary(text), environment: env };
}

/**
 * Offline-first estimate of Canada Post rates when network is unavailable
 */
export function estimateOfflineCanadaPostRates({
  destCountry = 'CA',
  weightKg = 0.5,
  isCommercial = true
}) {
  const dest = String(destCountry || 'CA').toUpperCase().trim();
  const weight = Math.max(0.1, parseFloat(weightKg || 0.5));
  const discount = isCommercial ? 0.88 : 1.0; // ~12% Small Business discount

  if (dest === 'CA') {
    const base = Math.max(11.50, 11.50 + (weight - 0.5) * 3.50);
    return [
      {
        serviceCode: 'DOM.EP',
        serviceName: 'Expedited Parcel',
        totalPrice: Math.round(base * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '1-4 business days'
      },
      {
        serviceCode: 'DOM.RP',
        serviceName: 'Regular Parcel',
        totalPrice: Math.round((base - 1.20) * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '2-7 business days'
      },
      {
        serviceCode: 'DOM.XP',
        serviceName: 'Xpresspost',
        totalPrice: Math.round((base + 6.00) * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '1-2 business days'
      }
    ];
  }

  if (dest === 'US') {
    const base = Math.max(14.00, 14.00 + (weight - 0.5) * 4.00);
    return [
      {
        serviceCode: 'USA.SP.AIR',
        serviceName: 'Small Packet - USA Air',
        totalPrice: Math.round((base - 4.00) * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '5-8 business days'
      },
      {
        serviceCode: 'USA.TP',
        serviceName: 'Tracked Packet - USA',
        totalPrice: Math.round(base * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '4-7 business days'
      },
      {
        serviceCode: 'USA.EP',
        serviceName: 'Expedited Parcel - USA',
        totalPrice: Math.round((base + 6.00) * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '4-7 business days'
      },
      {
        serviceCode: 'USA.XP',
        serviceName: 'Xpresspost - USA',
        totalPrice: Math.round((base + 12.00) * discount * 100) / 100,
        currency: 'CAD',
        estimatedSpeed: '2-3 business days'
      }
    ];
  }

  // International
  const base = Math.max(22.00, 22.00 + (weight - 0.5) * 8.00);
  return [
    {
      serviceCode: 'INT.SP.AIR',
      serviceName: 'Small Packet - International Air',
      totalPrice: Math.round((base - 8.00) * discount * 100) / 100,
      currency: 'CAD',
      estimatedSpeed: '6-12 business days'
    },
    {
      serviceCode: 'INT.TP',
      serviceName: 'Tracked Packet - International',
      totalPrice: Math.round(base * discount * 100) / 100,
      currency: 'CAD',
      estimatedSpeed: '6-10 business days'
    },
    {
      serviceCode: 'INT.XP',
      serviceName: 'Xpresspost - International',
      totalPrice: Math.round((base + 24.00) * discount * 100) / 100,
      currency: 'CAD',
      estimatedSpeed: '4-7 business days'
    }
  ];
}

// The label is SVG (XML); the shared escaper's &#39; is as valid there as
// &apos;. Any falsy value (0, false, NaN) prints as nothing, not its string form.
const escapeXml = (unsafe) => escapeHtml(unsafe || '');

/**
 * Format HS Tariff Code to match Canada Post's strict OpenAPI regex:
 * ^\d{4}(\.\d{2}(\.\d{2}(\.\d{2})?)?)?$
 * (e.g. 4901.99, 4901.99.00, 4901.99.00.70)
 */
export function formatHsTariffCode(code) {
  if (!code) return '4901.99';
  const clean = String(code).trim();
  if (/^\d{4}(\.\d{2}(\.\d{2}(\.\d{2})?)?)?$/.test(clean)) {
    return clean;
  }
  const digits = clean.replace(/\D/g, '');
  if (digits.length >= 10) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}.${digits.slice(8, 10)}`;
  if (digits.length >= 8) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}`;
  if (digits.length >= 6) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}`;
  if (digits.length >= 4) return digits.slice(0, 4);
  return '4901.99';
}

/**
 * Build JSON payload for creating a Shipment with Canada Post Developer Portal Shipping v1
 */
export function buildNonContractShipmentJson(/** @type {{ serviceCode?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, orderNum?: string, customs?: any, declarationId?: string, customerNumber?: string, contractId?: string, allowPlaceholders?: boolean, transmitShipment?: boolean, groupId?: string, intendedMethodOfPayment?: string, paidByCustomer?: string, outputFormat?: string, encoding?: string, options?: any }} */ {
  serviceCode = 'DOM.EP',
  sender = {},
  destination = {},
  parcel = {},
  orderNum = '',
  customs = null,
  declarationId = '',
  customerNumber = '',
  contractId = '',
  // Stand-in sender details keep the screen usable while rehearsing without an
  // address saved. buyCanadaPostLabel refuses a live purchase before reaching
  // here, so in practice these only ever reach the sandbox.
  allowPlaceholders = true,
  // The spec requires EXACTLY ONE of these two. `transmitShipment: true` sends
  // the shipment for manifesting immediately, which is what produces a label
  // marked MANIFEST NOT REQ and takes the unmanifested surcharge off the table
  // entirely. A groupId instead holds it back for a manifest run later.
  transmitShipment = true,
  groupId = '',
  // settlementInfo.intendedMethodOfPayment is required. 'CreditCard' expects a
  // card saved and defaulted on the Canada Post profile; 'Account' bills an
  // existing contract. Wrong value fails the purchase rather than mischarging.
  intendedMethodOfPayment = 'CreditCard',
  paidByCustomer = '',
  // The real labels this shop prints are letter-size PDFs, so that is the
  // default. '4x6' + 'PDF' or 'ZPL' suit a label printer.
  outputFormat = '8.5x11',
  encoding = 'PDF',
  options = null
}) {
  const weightKg = Number(Math.max(0.001, parseFloat(parcel.weightKg || 0.5)).toFixed(3));
  const lengthCm = Number(Math.max(0.1, parseFloat(parcel.lengthCm || 20)).toFixed(1));
  const widthCm = Number(Math.max(0.1, parseFloat(parcel.widthCm || 15)).toFixed(1));
  const heightCm = Number(Math.max(0.1, parseFloat(parcel.heightCm || 2)).toFixed(1));

  const ph = (value, stand) => (allowPlaceholders ? (value || stand) : (value || ''));
  const cleanOriginZip = ph(cleanPostalCode(sender.postalCode), 'M4B1B3');
  const destCountry = String(destination.countryCode || 'CA').toUpperCase().trim();
  const cleanDestZip = destCountry === 'CA' ? cleanPostalCode(destination.postalCode) : ph(destination.postalCode || destination.zip, '90210');

  const cleanDeclId = formatDeclarationId(declarationId || customs?.declarationId || '');

  const cleanSenderState = normalizeStateOrProvince(sender.province || sender.state || 'ON', 'CA') || 'ON';
  const cleanDestState = normalizeStateOrProvince(destination.province || destination.state || '', destCountry);

  // Canada Post requires a company on the sender. A sole publisher has no
  // separate company name, so their own name stands in rather than the field
  // being dropped and the whole shipment refused for a missing mandatory field.
  const senderName = ph(sender.name, 'Lyricalmyrical Books');

  const deliverySpec = deliverySpecFor({ serviceCode, sender, destination, orderNum, intendedMethodOfPayment, outputFormat, encoding, weightKg, lengthCm, widthCm, heightCm, ph, cleanOriginZip, destCountry, cleanDestZip, cleanSenderState, cleanDestState, senderName });

  if (paidByCustomer) deliverySpec.settlementInfo.paidByCustomer = String(paidByCustomer).trim();
  if (contractId) deliverySpec.settlementInfo.contractId = String(contractId).trim();

  // Canada Post treats an empty clientVoiceNumber as a malformed value rather
  // than an absent one, so the key is only added when there is a number to put
  // in it (or, while rehearsing, the stand-in).
  const destPhone = ph(destination.phone, '5555555555');
  if (destPhone) deliverySpec.destination.clientVoiceNumber = destPhone;

  if (sender.address2) deliverySpec.sender.addressDetails.addressLine2 = sender.address2;
  if (destination.address2) deliverySpec.destination.addressDetails.addressLine2 = destination.address2;

  const custNum = String(customerNumber || '').trim();
  if (custNum) {
    deliverySpec.settlementInfo.paidByCustomer = paidByCustomer ? String(paidByCustomer).trim() : custNum;
    if (contractId && String(contractId).trim()) {
      deliverySpec.settlementInfo.contractId = String(contractId).trim();
      if (!intendedMethodOfPayment || intendedMethodOfPayment === 'CreditCard') {
        deliverySpec.settlementInfo.intendedMethodOfPayment = 'Account';
      }
    }
  }

  if (destination.company && destination.company.trim()) {
    deliverySpec.destination.company = destination.company.trim();
  }

  addCustoms({ customs, weightKg, destCountry, cleanDeclId, cleanSenderState, deliverySpec });

  if (Array.isArray(options) && options.length > 0) {
    deliverySpec.options = options;
  } else if (destCountry !== 'CA') {
    // Canada Post requires a valid Non-Delivery Handling option (Error 8716) for all U.S. and International parcels.
    // 'RASE' (Return at Sender's Expense) for Expedited/Parcel Air, 'RTS' (Return to Sender) for Tracked/Small Packet/Xpresspost.
    const isParcelService = serviceCode === 'USA.EP' || serviceCode === 'INT.IP.AIR' || serviceCode === 'INT.IP.SURF';
    const ndhCode = isParcelService ? 'RASE' : 'RTS';
    deliverySpec.options = [
      {
        optionCode: ndhCode
      }
    ];
  }

  const payload = {
    requestedShippingPoint: cleanOriginZip,
    deliverySpec
  };
  const group = String(groupId || '').trim();
  if (group) payload.groupId = group;
  else if (transmitShipment) payload.transmitShipment = true;

  return JSON.stringify(payload);
}

/** The parcel, who sends it and who gets it, as Canada Post wants it. */
function deliverySpecFor({ serviceCode, sender, destination, orderNum, intendedMethodOfPayment, outputFormat, encoding, weightKg, lengthCm, widthCm, heightCm, ph, cleanOriginZip, destCountry, cleanDestZip, cleanSenderState, cleanDestState, senderName }) {
  const deliverySpec = {
    serviceCode: serviceCode,
    sender: {
      name: senderName,
      company: sender.company || senderName,
      contactPhone: ph(sender.phone, '4165550199'),
      addressDetails: {
        addressLine1: ph(sender.address1, '123 Main St'),
        city: ph(sender.city, 'Toronto'),
        provState: cleanSenderState,
        // Required by the spec, and only ever CA: a shipment is mailed from
        // within Canada whatever its destination.
        countryCode: 'CA',
        postalZipCode: cleanOriginZip
      }
    },
    destination: {
      name: destination.name || 'Customer',
      company: destination.company || '',
      addressDetails: {
        addressLine1: destination.address1 || '',
        city: destination.city || '',
        provState: cleanDestState,
        countryCode: destCountry,
        postalZipCode: cleanDestZip
      }
    },
    parcelCharacteristics: {
      weight: weightKg,
      dimensions: {
        length: lengthCm,
        width: widthCm,
        height: heightCm
      }
    },
    printPreferences: {
      outputFormat,
      encoding
    },
    preferences: {
      showPackingInstructions: true,
      showPostageRate: true
    },
    references: {
      customerRef1: String(orderNum || 'BOOK-ORDER').slice(0, 35)
    },
    settlementInfo: {
      intendedMethodOfPayment
    }
  };
  return deliverySpec;
}

/** The customs form for a parcel leaving Canada. */
function addCustoms({ customs, weightKg, destCountry, cleanDeclId, cleanSenderState, deliverySpec }) {
  if (destCountry !== 'CA') {
    const qty = Math.max(1, parseInt(customs?.quantity || 1, 10));
    const rawVal = String(customs?.value ?? customs?.declaredValue ?? 25).replace(/[^0-9.]/g, '');
    // customs.declaredValue / customs.value is the per-copy figure the form asks
    // for ("Customs value per copy"), so it is used as-is for each unit; the
    // parcel total is that figure times the copy count.
    const unitValue = Math.max(0.01, parseFloat(rawVal || '25'));
    const customsDesc = String(customs?.description || 'Printed books').slice(0, 44);
    const hsCode = formatHsTariffCode(customs?.hsCode || '4901.99');
    const originProv = cleanSenderState || 'ON';

    deliverySpec.customs = {
      currency: 'CAD',
      conversionFromCad: 1.0,
      reasonForExport: 'SOG',
      skuList: [
        {
          customsNumberOfUnits: qty,
          customsDescription: customsDesc,
          unitWeight: Math.max(0.001, Number((weightKg / qty).toFixed(3))),
          customsValuePerUnit: Math.max(0.01, Number(unitValue.toFixed(2))),
          hsTariffCode: hsCode,
          countryOfOrigin: 'CA',
          provinceOfOrigin: originProv
        }
      ]
    };
    // The Zonos Declaration ID goes on under BOTH spellings, deliberately.
    //
    // Canada Post's own OpenAPI spec declares two properties on the same
    // `customs` schema for this one value:
    //
    //   usdeclarationid  (all lowercase) — what the create-shipment request
    //                    table documents, marked "Conditionally Required":
    //                    required for US destinations when no Zonos account
    //                    key rides on the header.
    //   usDeclarationId  (camelCase) — declared further down the same schema,
    //                    described as the number returned when customs data is
    //                    submitted to Zonos directly. That is exactly this
    //                    case: the ID was minted in the Prepay app or via the
    //                    Zonos API, not by Canada Post.
    //
    // Both are declared properties, so sending both is spec-valid — neither is
    // an unknown field the gateway could reject. Sending only one is the gamble,
    // and it is a silent one: an unrecognised name is dropped without an error,
    // the label prints, the parcel ships, and the duty is never prepaid. The
    // shop finds out when the parcel is held at the border or billed back.
    // A duplicated field costs nothing; a dropped one costs a customer.
    if (cleanDeclId) {
      deliverySpec.customs.usdeclarationid = cleanDeclId;
      deliverySpec.customs.usDeclarationId = cleanDeclId;
    }
  }
}

/**
 * Parse Canada Post Shipment creation JSON response
 */
export function parseCanadaPostShipmentResponse(jsonText) {
  if (!jsonText || (typeof jsonText !== 'string' && typeof jsonText !== 'object')) {
    throw new Error('Empty response from Canada Post Shipment API');
  }

  let data;
  if (typeof jsonText === 'object' && jsonText !== null) {
    data = jsonText;
  } else {
    try {
      data = JSON.parse(jsonText);
    } catch (err) {
      throw new Error('Invalid JSON response from Canada Post Shipment API');
    }
  }

  // Error check (both Developer Portal flat messages[] and legacy messages.message)
  if (Array.isArray(data.messages) && data.messages.length > 0) {
    const msg = data.messages[0];
    throw new Error(`Canada Post [${msg.code || 'ERROR'}]: ${msg.description || 'Shipment creation failed'}`);
  }
  if (data.messages && data.messages.message) {
    const msg = Array.isArray(data.messages.message) ? data.messages.message[0] : data.messages.message;
    throw new Error(`Canada Post [${msg.code || 'ERROR'}]: ${msg.description || 'Shipment creation failed'}`);
  }
  if (data.code && data.description) {
    throw new Error(`Canada Post [${data.code}]: ${data.description}`);
  }
  if (data.fault && data.fault.faultstring) {
    throw new Error(`Canada Post [ERROR]: ${data.fault.faultstring}`);
  }
  if (data.error || data.error_description) {
    throw new Error(`Canada Post: ${data.error_description || data.error}`);
  }

  const shipmentInfo = data.nonContractShipmentInfo || data['non-contract-shipment-info'] || data.shipmentInfo || data['shipment-info'] || data;
  const shipmentId = shipmentInfo.shipmentId || shipmentInfo['shipment-id'] || data.shipmentId || '';
  const trackingPin = shipmentInfo.trackingPin || shipmentInfo['tracking-pin'] || data.trackingPin || '';
  
  // Extract links for label artifact
  let labelLink = '';
  let receiptLink = '';
  
  const rawLinks = shipmentInfo.links || data.links || [];
  const links = Array.isArray(rawLinks) ? rawLinks : (rawLinks.link ? (Array.isArray(rawLinks.link) ? rawLinks.link : [rawLinks.link]) : [rawLinks]);
  for (const link of links) {
    if (!link) continue;
    const rel = link['@rel'] || link.rel || '';
    const href = link['@href'] || link.href || link.url || '';
    if (rel === 'label') labelLink = href;
    if (rel === 'receipt') receiptLink = href;
  }

  // When a Zonos Verified Account key is sent on the request, Canada Post issues
  // the Declaration ID itself and returns it here rather than expecting one in.
  //
  // Read every shape the ID has been seen under, including the echoed customs
  // block in both of the spellings the spec declares. The old version looked
  // only at the top level, so an ID returned inside `customs` was invisible:
  // the label was genuinely prepaid and the app still showed nothing, which is
  // indistinguishable on screen from the declaration having been dropped.
  // Every place a customs block has been seen, checked in order. Collected into
  // a list rather than chained with `||` on purpose: an empty `customs: {}` is
  // truthy, so a chain would stop at it and never look at the populated one
  // further down — the exact silent miss this is meant to close.
  const customsEchoes = [
    shipmentInfo.customs,
    shipmentInfo.deliverySpec?.customs,
    data.customs,
    data.deliverySpec?.customs
  ].filter(block => block && typeof block === 'object');

  const echoedDeclaration = customsEchoes
    .map(block => block.usdeclarationid || block.usDeclarationId || '')
    .find(Boolean) || '';

  const rawDeclaration = shipmentInfo.declarationId
    || shipmentInfo.zonosDeclarationId
    || shipmentInfo.dutyDeclarationId
    || data.declarationId
    || echoedDeclaration
    || '';
  const declarationId = validateDeclarationId(rawDeclaration) ? formatDeclarationId(rawDeclaration) : '';

  return {
    ok: true,
    shipmentId,
    trackingPin,
    labelUrl: labelLink,
    receiptUrl: receiptLink,
    declarationId,
    ...parseShipmentPrice(shipmentInfo)
  };
}

/**
 * Read what Canada Post actually charged for a shipment.
 *
 * The request asks for showPostageRate, so the response carries the real price;
 * without reading it the ledger records the *quote* shown next to the button,
 * which drifts from the invoice whenever a surcharge, fuel adjustment or tax
 * difference applies. Returns an empty object when the block is absent, so the
 * caller can fall back to the quote knowingly rather than by accident.
 */
export function parseShipmentPrice(shipmentInfo = {}) {
  const price = shipmentInfo.shipmentPrice || shipmentInfo['shipment-price'] || shipmentInfo.priceDetails || shipmentInfo['price-details'] || (shipmentInfo.dueAmount ? shipmentInfo : null);
  if (!price || typeof price !== 'object') return {};

  const num = (...keys) => {
    for (const k of keys) {
      const raw = price[k];
      if (raw === undefined || raw === null || raw === '') continue;
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  };

  const due = num('dueAmount', 'due-amount', 'total', 'due');
  const base = num('baseAmount', 'base-amount', 'base');
  // Only a positive charge is worth overriding the quote with; a zero or
  // missing due amount means Canada Post did not price this shipment here.
  if (!(due > 0)) return base > 0 ? { postageBase: base } : {};

  const taxes = ['gstAmount', 'gst-amount', 'pstAmount', 'pst-amount', 'hstAmount', 'hst-amount']
    .reduce((sum, k) => {
      const parsed = parseFloat(price[k]);
      return Number.isFinite(parsed) ? sum + parsed : sum;
    }, 0);

  return {
    postageCharged: Number(due.toFixed(2)),
    postageBase: base > 0 ? Number(base.toFixed(2)) : null,
    postageTaxes: Number(taxes.toFixed(2))
  };
}

/**
 * Buy a Canada Post shipping label and create the shipment
 */
export async function buyCanadaPostLabel(/** @type {{ serviceCode?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, orderNum?: string, customs?: any, declarationId?: string, apiKey?: string, apiSecret?: any, customerNumber?: any, contractId?: string, zonosAccountKey?: string, isTest?: boolean, options?: any, mobo?: string }} */ {
  serviceCode = 'DOM.EP',
  sender = {},
  destination = {},
  parcel = {},
  orderNum = '',
  customs = null,
  declarationId = '',
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  contractId = '',
  zonosAccountKey = '',
  isTest = false,
  options = null,
  // "Mailed on behalf of" — only set when Canada Post has given you a separate
  // number for it. One publisher mailing their own books leaves it blank and it
  // defaults to the billing customer number.
  mobo = ''
}) {
  const jsonPayload = buildNonContractShipmentJson({
    serviceCode,
    sender,
    destination,
    parcel,
    orderNum,
    customs,
    declarationId,
    customerNumber,
    contractId,
    options,
    allowPlaceholders: !!isTest
  });

  // Confirm the shipment will be billed to a real, correctly-formatted account before spending money.
  const audit = validateCanadaPostAccount({ apiKey, apiSecret, customerNumber, isTest });
  if (!audit.ok) {
    throw new Error(audit.errors.join(' '));
  }

  // The sender fields fall back to a worked example ("123 Main St, Toronto"),
  // which is fine while rehearsing the screen and quietly destructive once the
  // postage is real: an undeliverable parcel is returned to an address that does
  // not exist. So the substitution is confined to test mode, and a live purchase
  // is refused here — before the network call — rather than printed and posted.
  needSenderAddress(sender, isTest);

  const customerId = audit.customerNumber || normalizeCustomerNumber(DEFAULT_CP_CUSTOMER_NUMBER);
  const targetEndpoint = resolveShipmentEndpoint({
    baseUrl: audit.environment.baseUrl,
    customerNumber: customerId,
    mobo
  }) || `${audit.environment.baseUrl}/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(customerId)}/${encodeURIComponent(customerId)}/shipments`;

  if (!targetEndpoint) {
    throw new Error(
      'Canada Post needs your customer number before it can create a shipment. No label was bought.'
    );
  }

  const result = await executeCanadaPostProxy({
    targetEndpoint,
    jsonPayload,
    apiKey,
    apiSecret,
    customerNumber,
    zonosAccountKey,
    isTest,
    scope: resolveCanadaPostScope(CANADAPOST_SHIPPING_API),
    product: resolveCanadaPostProduct(CANADAPOST_SHIPPING_API),
    isShipment: true
  });

  let responseData;
  responseData = labelAnswer(result, responseData);

  const isSimulated = !!(result.isSimulated || responseData.isSimulated);

  // A Verified Account shipment comes back with the Declaration ID Canada Post
  // issued; otherwise the one we supplied (bought in the Prepay app) stands.
  const sentDeclarationId = formatDeclarationId(declarationId || customs?.declarationId || '');
  const issuedDeclarationId = formatDeclarationId(responseData.declarationId || '');
  const finalDeclarationId = issuedDeclarationId || sentDeclarationId;

  // Three states, not a boolean — the same reasoning as the manifest signal.
  //
  // The documented Create Shipment response is FLAT: shipmentId, shipmentStatus,
  // trackingPin, links. It does NOT promise to echo the customs block back. So
  // "Canada Post did not return a Declaration ID" is the ORDINARY outcome for a
  // correctly prepaid parcel, and flagging it as a failure would fire a warning
  // on every US label the shop ever buys — which trains the owner to ignore the
  // warning by the time it is real.
  //
  //   'issued'  — Canada Post minted it and returned it.
  //   'sent'    — we supplied it and Canada Post accepted the shipment. Normal.
  //   'account' — a Zonos Verified Account key rode on the header, so Zonos
  //               bills the duty against the account and no per-parcel ID is
  //               owed by the shop. Canada Post does not always return one in
  //               this case, and treating that silence as a failure would put a
  //               red warning on every label of the shop's normal setup.
  //   'missing' — a US parcel with no declaration and no account key. This one
  //               is real: the duty is unpaid and the parcel can be held or
  //               billed back at the border.
  //   'n/a'     — not a US destination, so no declaration is owed.
  const destCountryCode = String(destination?.countryCode || destination?.country || '').toUpperCase().trim();
  const hasZonosAccount = !!String(zonosAccountKey || '').trim();
  let declarationSignal;
  if (destCountryCode !== 'US') declarationSignal = 'n/a';
  else if (issuedDeclarationId) declarationSignal = 'issued';
  else if (sentDeclarationId) declarationSignal = 'sent';
  else if (hasZonosAccount) declarationSignal = 'account';
  else declarationSignal = 'missing';

  // Cache shipment context for instant high-res label reproduction
  rememberLabel({ serviceCode, sender, destination, parcel, orderNum, customs, apiKey, apiSecret, audit, customerId, responseData, isSimulated, finalDeclarationId, declarationSignal });

  return {
    ...responseData,
    declarationId: finalDeclarationId,
    declarationIssuedByCarrier: !!issuedDeclarationId,
    declarationSignal,
    declarationNextStep: describeDeclarationStep(declarationSignal, finalDeclarationId),
    manifestRequired: !!responseData.manifestRequired,
    manifestSignal: responseData.manifestSignal || '',
    // The single sentence the screen shows about what to do next. Built here so
    // the manifest step cannot be dropped by a caller that forgets to check a
    // boolean — the surcharge for skipping it is real money.
    nextStep: describeNextStep({
      created: !!(responseData.trackingPin || responseData.shipmentId),
      manifestRequired: !!responseData.manifestRequired,
      manifestSignal: responseData.manifestSignal
    }),
    isSimulated,
    simulationReason: result.simulationReason || '',
    mode: audit.environment.mode,
    environment: audit.environment,
    customerNumber: customerId,
    warnings: audit.warnings
  };
}

/** A real label needs the shop's own address, never the worked example. */
function needSenderAddress(sender, isTest) {
  if (!isTest) {
    const missing = missingSenderFields(sender);
    if (missing.length) {
      throw new Error(
        `Your own ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing from the Sender panel. ` +
        'A live label needs a real return address, so no label was bought.'
      );
    }
    if (senderAddressIsPlaceholder(sender)) {
      throw new Error(
        'The return address is still the example one (123 Main St, Toronto). ' +
        'Put your real address in the Sender panel before buying a live label — nothing was bought.'
      );
    }
    // Canada Post requires a sender contact number. Without the stand-in this
    // would go out empty and come back as a schema error that reads like an
    // address fault, so name the real cause here instead.
    if (!String(sender.phone ?? '').trim()) {
      throw new Error(
        'Your phone number is missing from the Sender panel, and Canada Post needs a sender contact number ' +
        'on every shipment. No label was bought.'
      );
    }
  }
}

/** What Canada Post sent back, in one shape. */
function labelAnswer(result, responseData) {
  if (result.trackingPin && result.labelUrl) {
    responseData = result;
  } else if (result.json) {
    // Read through the v8-tolerant parser first: it accepts the several
    // envelope and link shapes Canada Post has used, and reports a Canada Post
    // error as data rather than throwing, so the code can be classified.
    const shipment = parseShipmentResponse(result.json);
    if (!shipment.created) {
      // Canada Post refused it. Say which of the two failures this is — a field
      // the owner can fix, or the app wording the parcel in a way Canada Post
      // does not recognise — because the raw description reads like the former
      // even when it is the latter, and sends them hunting through an address
      // book for a mistake that is not there.
      throw new Error(describeShipmentRejection({
        status: Number(result.status) || 0,
        body: result.json
      }));
    } else {
      let extraFields = {};
      try {
        extraFields = parseCanadaPostShipmentResponse(result.json);
      } catch (msgErr) {
        extraFields = { nonFatalWarning: msgErr.message };
      }
      responseData = {
        ...extraFields,
        ...shipment
      };
    }
  } else {
    throw new Error('Empty response from Canada Post Shipment API');
  }
  return responseData;
}

/** Keeps what is needed to print the label again. */
function rememberLabel({ serviceCode, sender, destination, parcel, orderNum, customs, apiKey, apiSecret, audit, customerId, responseData, isSimulated, finalDeclarationId, declarationSignal }) {
  const shipmentCtx = {
    serviceCode,
    serviceName: CANADAPOST_SERVICES[serviceCode]?.name || 'Expedited Parcel',
    trackingPin: responseData.trackingPin,
    shipmentId: responseData.shipmentId,
    shipmentStatus: responseData.shipmentStatus || '',
    // Kept so a reprint days later can re-fetch the official Canada Post PDF
    // instead of falling straight through to the redrawn preview.
    labelUrl: responseData.labelUrl || '',
    receiptUrl: responseData.receiptUrl || '',
    postageCharged: responseData.postageCharged ?? null,
    orderNum,
    sender,
    destination,
    parcel,
    customs,
    declarationId: finalDeclarationId,
    declarationSignal,
    customerNumber: customerId,
    // Kept on the archived shipment so a reprint days later still shows whether
    // this parcel was ever transmitted — the surcharge for an unmanifested
    // shipment lands long after the label is printed.
    manifestRequired: !!responseData.manifestRequired,
    manifestSignal: responseData.manifestSignal || '',
    isSimulated,
    mode: audit.environment.mode,
    purchasedAt: new Date().toISOString()
  };
  setLastPurchasedShipmentContext(shipmentCtx);

  // Background pre-fetch: Store the official Canada Post PDF artifact in IndexedDB
  // immediately upon purchase so future reprints are instant and 100% offline resilient.
  if (responseData.labelUrl && !isSimulated && typeof window !== 'undefined') {
    fetchCanadaPostLabelArtifact({
      labelUrl: responseData.labelUrl,
      apiKey,
      apiSecret,
      shipmentContext: shipmentCtx
    }).catch(() => {});
  }
}

/** What a fetched label is remembered by: its tracking number, its shipment, or its address. */
function extractArtifactCacheKey(labelUrl, context) {
  if (context?.trackingPin) return String(context.trackingPin).trim();
  if (context?.shipmentId) return `cp-ship:${String(context.shipmentId).trim()}`;
  const m = String(labelUrl || '').match(/\/shipping\/([A-Za-z0-9_-]+)/i);
  if (m) return `cp-art:${m[1]}`;
  return '';
}

async function isArtifactBlobValid(blob, mime) {
  if (!blob || typeof blob.size !== 'number' || blob.size < 4) return false;
  const type = String(mime || blob.type || '').toLowerCase();
  if (type.includes('png') || type.includes('zpl') || type.includes('image/')) return true;
  if (typeof blob.slice === 'function') {
    try {
      const headBuf = await blob.slice(0, 8).arrayBuffer();
      const head = new TextDecoder().decode(new Uint8Array(headBuf));
      if (head.startsWith('%PDF')) return true;
      // Reject HTML/JSON error payloads disguised as PDFs
      if (/^\s*(?:<|{|\[)/.test(head)) return false;
      return true;
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Fetch the official Canada Post label artifact (a print-ready PDF).
 *
 * This is the label the post office accepts. The app also draws its own 4x6
 * preview, and for a long time that preview was the ONLY thing the shipping
 * screen ever showed or printed — this function existed but nothing called it,
 * so a publisher could buy real postage, print the redrawn sheet, and be turned
 * away at the counter. The two are kept apart deliberately here:
 *
 *   kind: 'pdf'  -> the real artifact, safe to print and mail
 *   kind: 'svg'  -> our own preview, NOT mailable, for reference/reprint only
 *
 * Callers must show that difference; `mailable` is on the result so it cannot
 * be missed. Returns null only when there is nothing at all to show.
 *
 * @returns {Promise<{blob: Blob, kind: string, mailable: boolean, source: string, reason?: string}|null>}
 */
export async function fetchCanadaPostLabelArtifact(/** @type {{ labelUrl?: any, apiKey?: string, apiSecret?: any, shipmentContext?: any, forceRefresh?: boolean }} */ {
  labelUrl,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  shipmentContext = null,
  forceRefresh = false
} = {}) {
  const context = shipmentContext || getLastPurchasedShipmentContext();
  const pin = extractArtifactCacheKey(labelUrl, context);
  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  const url = String(labelUrl || context?.labelUrl || '');
  const preview = (reason) => {
    if (!context) return null;
    return { blob: generateClientCanadaPostLabelBlob(context), kind: 'svg', mailable: false, source: 'preview', reason };
  };

  if (forceRefresh && pin) {
    await deleteCachedLabelPdf(pin).catch(() => {});
  }

  // 0. Check local IndexedDB PDF cache first — gives zero-latency, full-fidelity offline reprints!
  if (pin && !forceRefresh) {
    try {
      const cached = await getCachedLabelPdf(pin);
      if (cached && cached.blob && await isArtifactBlobValid(cached.blob, cached.blob.type || 'application/pdf')) {
        return { blob: cached.blob, kind: 'pdf', mailable: true, source: 'cache' };
      }
      if (cached) {
        await deleteCachedLabelPdf(pin).catch(() => {});
      }
    } catch {
      // Fall through to network fetch
    }
  }

  // A simulated or placeholder shipment never had an artifact to fetch.
  const isRemote = /^https?:\/\//i.test(url);
  if (!isRemote) {
    return preview(url ? 'This shipment has no Canada Post label artifact.' : 'No label address was returned for this shipment.');
  }

  const attempts = [];

  const saveAndReturn = async (blob, source, mime = '') => {
    const resolvedMime = String(mime || blob?.type || 'application/pdf').toLowerCase();
    if (!(await isArtifactBlobValid(blob, resolvedMime))) {
      attempts.push('downloaded artifact was not a valid label document');
      return null;
    }
    const kind = resolvedMime.includes('png') ? 'png' : (resolvedMime.includes('zpl') ? 'zpl' : 'pdf');
    if (pin && blob && kind === 'pdf') {
      await storeCachedLabelPdf(pin, blob, { labelUrl: url, shipmentId: context?.shipmentId }).catch(() => {});
    }
    return { blob, kind, mailable: true, source };
  };

  // 1. Local dev / backend proxy.
  if (typeof window !== 'undefined') {
    const probe = withTimeout(6000);
    try {
      const proxyResp = await fetch(`/api/canadapost/artifact?url=${encodeURIComponent(url)}`, {
        headers: { 'x-cp-api-key': key, 'x-cp-api-secret': secret },
        signal: probe.signal
      });
      if (proxyResp.ok) {
        const contentType = proxyResp.headers?.get?.('content-type') || '';
        if (/pdf|png|zpl|octet-stream/i.test(contentType)) {
          const out = await saveAndReturn(await proxyResp.blob(), 'backend', contentType);
          if (out) return out;
        }
      }
      attempts.push(`local proxy returned ${proxyResp.status}`);
    } catch (err) {
      attempts.push(`local proxy unavailable (${err.message})`);
    } finally {
      probe.done();
    }
  }

  // 2. Firebase Cloud Functions v2 (when routed) or legacy Google Apps Script relay
  if (isCloudRoute('shipping')) {
    try {
      const json = await callCloud('shipping', 'canadapost', { endpoint: url, apiKey: key, apiSecret: secret, isArtifact: true });
      const statusOk = json && json.ok !== false && (!json.status || (Number(json.status) >= 200 && Number(json.status) < 300));
      if (statusOk && json.base64) {
        const byteChars = atob(json.base64);
        const bytes = new Uint8Array(byteChars.length);
        for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
        const mime = json.mime || 'application/pdf';
        const blob = new Blob([bytes], { type: mime });
        const out = await saveAndReturn(blob, 'cloud', mime);
        if (out) return out;
      }
    } catch (_) { /* fall through */ }
  }
  const sheetsUrl = getSavedSheetsUrl();
  if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
    const probe = withTimeout(15000);
    try {
      const gasResp = await postToScript(sheetsUrl, 'proxycanadapost', { endpoint: url, apiKey: key, apiSecret: secret, isArtifact: true }, { signal: probe.signal });
      if (gasResp.ok) {
        const json = await gasResp.json();
        const statusOk = json && json.ok !== false && (!json.status || (Number(json.status) >= 200 && Number(json.status) < 300));
        if (statusOk && json.base64) {
          const byteChars = atob(json.base64);
          const bytes = new Uint8Array(byteChars.length);
          for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
          const mime = json.mime || 'application/pdf';
          const blob = new Blob([bytes], { type: mime });
          const out = await saveAndReturn(blob, 'sheet', mime);
          if (out) return out;
        } else {
          attempts.push(json?.error ? `Google Sheet relay: ${json.error}` : `Google Sheet relay returned HTTP ${json?.status || 'no label data'}`);
        }
      } else {
        attempts.push(`Google Sheet relay returned ${gasResp.status}`);
      }
    } catch (err) {
      attempts.push(`Google Sheet relay failed (${err.message})`);
    } finally {
      probe.done();
    }
  } else {
    attempts.push('no Google Sheet connected to relay the download');
  }

  // 3. Direct fetch fallback (only for unauthenticated/CORS-enabled artifact hosts)
  try {
    const resp = await fetch(url, {
      headers: {
        'Accept': 'application/pdf, image/png'
      }
    });
    if (resp.ok) {
      const out = await saveAndReturn(await resp.blob(), 'direct', resp.headers?.get?.('content-type') || '');
      if (out) return out;
    }
    attempts.push(`Canada Post returned ${resp.status}`);
  } catch (err) {
    attempts.push(`direct download blocked (${err.message})`);
  }

  return preview(attempts.join('; '));
}

/**
 * Request a void or refund for a Canada Post shipment label.
 */
export async function refundCanadaPostShipment({
  shipmentId,
  trackingPin = '',
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  email = '',
  isTest = false
}) {
  const cleanId = String(shipmentId || '').trim();
  if (!cleanId) {
    throw new Error('A Canada Post shipment ID is required to request a refund.');
  }

  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  const custNum = normalizeCustomerNumber(customerNumber || DEFAULT_CP_CUSTOMER_NUMBER);
  const env = resolveCanadaPostEnvironment({ isTest });

  const refundEndpoint = `${env.baseUrl}/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(custNum)}/${encodeURIComponent(custNum)}/shipments/${encodeURIComponent(cleanId)}/refund`;
  const refundPayload = email ? JSON.stringify({ email }) : '{}';

  let refundSuccess = false;
  let errorMsg = '';

  // 1. Try local dev / backend proxy first
  if (typeof window !== 'undefined') {
    try {
      const proxyResp = await fetch('/api/canadapost/refund', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipmentId: cleanId,
          customerNumber: custNum,
          apiKey: key,
          apiSecret: secret,
          targetEndpoint: refundEndpoint,
          email,
          isTest
        })
      });
      const data = await proxyResp.json().catch(() => ({}));
      if (proxyResp.ok && (data.ok || (Number(data.status) >= 200 && Number(data.status) < 300))) {
        refundSuccess = true;
      } else {
        errorMsg = data.error || (data.json ? String(data.json) : `Server returned ${proxyResp.status}`);
      }
    } catch (e) {
      errorMsg = e.message;
    }
  }

  // 2. Firebase Cloud Functions v2 (when routed) or legacy Google Apps Script relay
  if (!refundSuccess && isCloudRoute('shipping')) {
    try {
      const json = await callCloud(
        'shipping',
        'canadapost',
        { endpoint: refundEndpoint, method: 'POST', jsonPayload: refundPayload, apiKey: key, apiSecret: secret, customerNumber: custNum, isTest },
        { idempotencyKey: makeIdempotencyKey('cp-refund') },
      );
      if (json?.ok || (json?.status && json.status < 300)) {
        refundSuccess = true;
      } else {
        errorMsg = json?.error || (json?.json ? String(json.json) : 'Canada Post did not accept the refund request');
      }
    } catch (err) {
      errorMsg = err.message;
    }
  }
  if (!refundSuccess) {
    const sheetsUrl = getSavedSheetsUrl();
    if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
      try {
        const gasResp = await postToScript(sheetsUrl, 'proxycanadapost', {
          endpoint: refundEndpoint,
          method: 'POST',
          jsonPayload: refundPayload,
          apiKey: key,
          apiSecret: secret,
          customerNumber: custNum,
          isTest
        });
        const relay = await readProxyResponse(gasResp);
        if (relay.kind === 'envelope') {
          if (relay.json?.ok || (relay.json?.status && relay.json.status < 300)) {
            refundSuccess = true;
          } else {
            errorMsg = relay.json?.error || (relay.json?.json ? String(relay.json.json) : 'Apps Script relay rejected refund');
          }
        }
      } catch (gasErr) {
        errorMsg = gasErr.message;
      }
    }
  }

  if (!refundSuccess) {
    // The label is still live and unrefunded: keep its offline-reprint copy.
    throw new Error(`Canada Post refund request failed: ${errorMsg || 'Unable to process refund'}`);
  }

  // Clean up cached PDF from IndexedDB only once the refund really went through
  if (trackingPin) {
    await deleteCachedLabelPdf(trackingPin).catch(() => {});
  }

  return {
    ok: true,
    shipmentId: cleanId,
    trackingPin,
    refunded: true,
    refundedAt: new Date().toISOString()
  };
}

/**
 * Void an un-transmitted Canada Post shipment (`DELETE /{mailedBy}/{mobo}/shipments/{id}`).
 */
export async function voidCanadaPostShipment({
  shipmentId,
  trackingPin = '',
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  isTest = false
}) {
  const cleanId = String(shipmentId || '').trim();
  if (!cleanId) throw new Error('A Canada Post shipment ID is required to void a label.');
  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  const custNum = normalizeCustomerNumber(customerNumber || DEFAULT_CP_CUSTOMER_NUMBER);
  const env = resolveCanadaPostEnvironment({ isTest });
  const voidEndpoint = `${env.baseUrl}/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(custNum)}/${encodeURIComponent(custNum)}/shipments/${encodeURIComponent(cleanId)}`;

  await executeCanadaPostProxy({
    targetEndpoint: voidEndpoint,
    method: 'DELETE',
    jsonPayload: '',
    apiKey: key,
    apiSecret: secret,
    customerNumber: custNum,
    isTest,
    scope: resolveCanadaPostScope(CANADAPOST_SHIPPING_API),
    product: resolveCanadaPostProduct(CANADAPOST_SHIPPING_API),
    isShipment: false
  });

  if (trackingPin) {
    await deleteCachedLabelPdf(trackingPin).catch(() => {});
  }
  return { ok: true, shipmentId: cleanId, trackingPin, voided: true, voidedAt: new Date().toISOString() };
}

/**
 * Transmit pending Canada Post shipments (`POST /{mailedBy}/{mobo}/manifests`) to produce a manifest.
 */
export async function transmitCanadaPostShipments({
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  mobo = '',
  requestedShippingPoint = '',
  groupIds = [],
  cpcPickupIndicator = false,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  isTest = false
} = {}) {
  const custNum = normalizeCustomerNumber(customerNumber || DEFAULT_CP_CUSTOMER_NUMBER);
  if (!custNum) throw new Error('Canada Post customer number is required to transmit a manifest.');
  const key = sanitizeCanadaPostCredential(apiKey || DEFAULT_CP_API_KEY).value;
  const secret = sanitizeCanadaPostCredential(apiSecret || DEFAULT_CP_API_SECRET).value;
  const env = resolveCanadaPostEnvironment({ isTest });
  const endpoint = resolveManifestEndpoint({ baseUrl: env.baseUrl, customerNumber: custNum, mobo });

  const bodyObj = {};
  const cleanOriginZip = String(requestedShippingPoint || '').replace(/\s+/g, '').toUpperCase();
  if (cleanOriginZip) bodyObj.requestedShippingPoint = cleanOriginZip;
  if (Array.isArray(groupIds) && groupIds.length) bodyObj.groupIds = groupIds.map(g => String(g).trim()).filter(Boolean);
  if (cpcPickupIndicator) bodyObj.cpcPickupIndicator = true;

  const res = await executeCanadaPostProxy({
    targetEndpoint: endpoint,
    method: 'POST',
    jsonPayload: JSON.stringify(bodyObj),
    apiKey: key,
    apiSecret: secret,
    customerNumber: custNum,
    isTest,
    scope: resolveCanadaPostScope(CANADAPOST_MANIFEST_API),
    product: resolveCanadaPostProduct(CANADAPOST_MANIFEST_API),
    isShipment: false
  });

  const parsed = typeof res.json === 'string' ? JSON.parse(res.json || '{}') : (res.json || {});
  const links = Array.isArray(parsed.links) ? parsed.links : (Array.isArray(parsed.manifests?.link) ? parsed.manifests.link : []);
  const artifactLink = links.find(l => l && (l.rel === 'artifact' || l['@rel'] === 'artifact'));
  const manifestLink = links.find(l => l && (l.rel === 'manifest' || l['@rel'] === 'manifest'));

  return {
    ok: true,
    manifestId: parsed.manifestId || parsed.poNumber || '',
    artifactUrl: artifactLink?.href || artifactLink?.['@href'] || '',
    manifestUrl: manifestLink?.href || manifestLink?.['@href'] || '',
    links,
    raw: parsed
  };
}

/**
 * Fetch the printable manifest PDF artifact for a transmitted manifest.
 */
export async function fetchCanadaPostManifestArtifact(/** @type {{ artifactUrl?: any, apiKey?: string, apiSecret?: any }} */ {
  artifactUrl,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET
} = {}) {
  return fetchCanadaPostLabelArtifact({
    labelUrl: artifactUrl,
    apiKey,
    apiSecret,
    shipmentContext: null,
    forceRefresh: true
  });
}

/**
 * Backwards-compatible Blob-only wrapper around fetchCanadaPostLabelArtifact.
 * Prefer the artifact form: a caller that only gets a Blob back cannot tell the
 * official PDF from the preview, and printing the wrong one costs a trip to the
 * post office.
 */
export async function fetchCanadaPostLabelBlob({
  labelUrl,
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  shipmentContext = null
}) {
  const artifact = await fetchCanadaPostLabelArtifact({ labelUrl, apiKey, apiSecret, shipmentContext });
  if (artifact) return artifact.blob;

  // Nothing stored and nothing fetchable: draw from the tracking number alone
  // so the screen has something to show rather than nothing.
  return generateClientCanadaPostLabelBlob({
    trackingPin: String(labelUrl || '').split('/').pop() || '',
    sender: { name: 'Lyricalmyrical Books' },
    destination: { name: 'Customer' }
  });
}
