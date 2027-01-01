// Canada Post prices: asking for them, reading the answer, and an estimate when there is no connection.
import {
  CANADAPOST_PRODUCTION_URL, CANADAPOST_SANDBOX_URL, DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET,
  DEFAULT_CP_CUSTOMER_NUMBER,
} from './canadapost-account.js';
import { executeCanadaPostProxy } from './canadapost-ask.js';
import { CANADAPOST_RATING_API } from './canadapost-endpoints.js';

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
