// Zonos Cross-Border Landed Cost, Duty & Tax Engine
//
// Encapsulates communication with the Zonos GraphQL API (https://api.zonos.com/graphql)
// for real-time calculation of customs duties, import taxes (VAT/GST), carrier clearance fees,
// and de minimis threshold status for international book shipments.
//
// Invariant: Pure helper library — UI rendering and DOM bindings remain in feature modules.
// Includes offline-first de minimis estimates when network/API is unavailable.

import { postToScript } from '../data/sheet-script.js';
import { getSavedSheetsUrl } from './sheets-url.js';
import { callCloud, isCloudRoute } from './cloud-api.js';

export const ZONOS_GRAPHQL_ENDPOINT = 'https://api.zonos.com/graphql';

/** Map common abbreviation units to Zonos GraphQL enum codes */
export const ZONOS_DIM_UNITS = {
  in: 'INCH',
  inch: 'INCH',
  inches: 'INCH',
  cm: 'CENTIMETER',
  centimeter: 'CENTIMETER',
  centimeters: 'CENTIMETER',
  mm: 'MILLIMETER',
  m: 'METER',
  ft: 'FOOT',
  yd: 'YARD'
};

export const ZONOS_WEIGHT_UNITS = {
  lb: 'POUND',
  lbs: 'POUND',
  pound: 'POUND',
  pounds: 'POUND',
  oz: 'OUNCE',
  ounce: 'OUNCE',
  ounces: 'OUNCE',
  kg: 'KILOGRAM',
  kilogram: 'KILOGRAM',
  kilograms: 'KILOGRAM',
  g: 'GRAM',
  gram: 'GRAM',
  grams: 'GRAM'
};

/**
 * Standard de minimis thresholds for common export destinations from Canada
 * Used as offline-first fallback calculation when network or API key is not configured.
 */
export const DESTINATION_DE_MINIMIS = {
  // NOTE ON THE U.S. RULE CHANGE (24 July 2026)
  // The Section 321 $800 de minimis no longer exempts postal shipments: they are
  // subject to ordinary duty (MFN, Section 301, Section 232). What the threshold
  // now marks is the ceiling — raised $800 → $2,500 USD — under which duty must be
  // *prepaid* before Canada Post will accept the parcel. So this is a prepayment
  // threshold, not a duty-free allowance. Printed books still carry no duty, but
  // that is their tariff classification (HS 4901, MFN free), not an exemption.
  US: { prepayThresholdCad: 3400.00, currency: 'USD', thresholdNative: 2500, prepaymentRequired: true, note: 'U.S. duty must be prepaid on postal shipments up to $2,500 USD; printed books (HS 4901) are MFN duty-free' },
  GB: { dutyFreeThresholdCad: 235.00, taxFreeThresholdCad: 0.00, currency: 'GBP', thresholdNative: 135, note: 'UK zero-rates printed books (0% VAT & 0% Duty)' },
  AU: { dutyFreeThresholdCad: 900.00, taxFreeThresholdCad: 900.00, currency: 'AUD', thresholdNative: 1000, note: 'Australia AUD $1,000 threshold' },
  NZ: { dutyFreeThresholdCad: 800.00, taxFreeThresholdCad: 800.00, currency: 'NZD', thresholdNative: 1000, note: 'New Zealand NZD $1,000 threshold' },
  EU: { dutyFreeThresholdCad: 220.00, taxFreeThresholdCad: 0.00, currency: 'EUR', thresholdNative: 150, note: 'EU €150 duty-free threshold; local VAT applies unless zero-rated' },
  JP: { dutyFreeThresholdCad: 90.00, taxFreeThresholdCad: 90.00, currency: 'JPY', thresholdNative: 10000, note: 'Japan JPY 10,000 de minimis threshold' }
};

/**
 * Normalize dimension unit to Zonos enum
 */
export function normalizeDimUnit(unit) {
  const clean = String(unit || 'cm').toLowerCase().trim();
  return ZONOS_DIM_UNITS[clean] || 'CENTIMETER';
}

/**
 * Normalize weight unit to Zonos enum
 */
export function normalizeWeightUnit(unit) {
  const clean = String(unit || 'kg').toLowerCase().trim();
  return ZONOS_WEIGHT_UNITS[clean] || 'KILOGRAM';
}

// NOTE ON CREDENTIALS
// Deliberately empty — see the same note in canadapost.js. This bundle is served
// publicly, so a credentialToken written here would be a published secret. The
// publisher's Zonos key is entered once in the Tax Centre and read from saved
// settings; there is no built-in account to fall back to.
export const DEFAULT_ZONOS_API_KEY = '';

/**
 * Execute Zonos GraphQL query via direct fetch with proxy fallback
 */
export async function executeZonosGraphQL({ query, variables = {}, apiKey = DEFAULT_ZONOS_API_KEY }) {
  const token = (apiKey || DEFAULT_ZONOS_API_KEY).trim();
  if (!token) {
    throw new Error('Add your Zonos API key in Tax Centre → Zonos Duties before calculating duties or creating a declaration.');
  }

  // 1. Attempt direct fetch to Zonos API
  try {
    const resp = await fetch(ZONOS_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'credentialToken': token
      },
      body: JSON.stringify({ query, variables })
    });

    if (resp.ok) {
      const json = await resp.json();
      if (json.errors && json.errors.length > 0) {
        throw new Error(`Zonos calculation error: ${json.errors.map(e => e.message).join('; ')}`);
      }
      return json;
    }

    // If HTTP error received directly from Zonos
    const text = await resp.text().catch(() => '');
    throw new Error(`Zonos API HTTP ${resp.status}: ${text || resp.statusText}`);
  } catch (err) {
    // If direct fetch fails (e.g. browser CORS block), fallback to proxies

    // A. Local dev proxy
    let proxyErr = null;
    if (typeof window !== 'undefined') {
      try {
        const proxyResp = await fetch('/api/zonos/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables, apiKey: token })
        });
        const json = await proxyResp.json().catch(() => null);
        if (json?.error) {
          proxyErr = new Error(String(json.error));
        } else if (json?.errors && json.errors.length > 0) {
          proxyErr = new Error(`Zonos calculation error: ${json.errors.map(e => e.message).join('; ')}`);
        } else if (proxyResp.ok && json) {
          if (json.data) return json;
          if (json.raw && json.raw.data) return json.raw;
        } else if (!proxyResp.ok && proxyResp.status !== 404) {
          proxyErr = new Error(`Zonos proxy HTTP ${proxyResp.status}`);
        }
      } catch (e) {
        proxyErr = e;
      }
    }

    // B. Firebase Cloud Functions v2 (when routed) or legacy Google Apps Script proxy
    if (isCloudRoute('shipping')) {
      try {
        const json = await callCloud('shipping', 'zonos', { query, variables, apiKey: token });
        if (json?.error) proxyErr = new Error(String(json.error));
        else if (json?.errors?.length) proxyErr = new Error(`Zonos calculation error: ${json.errors.map(e => e.message).join('; ')}`);
        else if (json?.data) return json;
        else if (json?.raw?.data) return json.raw;
      } catch (e) {
        proxyErr = e;
      }
    }
    const sheetsUrl = getSavedSheetsUrl();
    if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
      try {
        const gasResp = await postToScript(sheetsUrl, 'proxyzonos', { query, variables, apiKey: token });
        const json = await gasResp.json().catch(() => null);
        if (json?.error) {
          proxyErr = new Error(String(json.error));
        } else if (json?.errors && json.errors.length > 0) {
          proxyErr = new Error(`Zonos calculation error: ${json.errors.map(e => e.message).join('; ')}`);
        } else if (gasResp.ok && json) {
          if (json.data) return json;
          if (json.raw && json.raw.data) return json.raw;
          if (json.ok === false) proxyErr = new Error(`Zonos HTTP ${json.status || gasResp.status}`);
        } else if (!gasResp.ok) {
          proxyErr = new Error(`Google Sheet Zonos relay HTTP ${gasResp.status}`);
        }
      } catch (e) {
        proxyErr = e;
      }
    }

    throw proxyErr || err;
  }
}

/**
 * Test Zonos API key connection with a lightweight introspection query
 */
export async function testZonosConnection(apiKey) {
  if (apiKey !== undefined && (!apiKey || typeof apiKey !== 'string' || !apiKey.trim())) {
    return { ok: false, error: 'Zonos API key is required' };
  }
  const token = (apiKey || DEFAULT_ZONOS_API_KEY).trim();
  if (!token) {
    return { ok: false, error: 'Zonos API key is required' };
  }

  try {
    const resp = await fetch(ZONOS_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'credentialToken': token
      },
      body: JSON.stringify({
        query: 'query ZonosPing { __schema { queryType { name } } }'
      })
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        ok: false,
        status: resp.status,
        error: `HTTP ${resp.status}: ${errText || resp.statusText}`
      };
    }

    const data = await resp.json();
    if (data.errors && data.errors.length > 0) {
      return {
        ok: false,
        error: data.errors.map(e => e.message).join(', ')
      };
    }

    return { ok: true, timestamp: new Date().toISOString() };
  } catch (err) {
    // A. Firebase Cloud Functions v2 (when routed) or legacy Google Apps Script proxy fallback
    let proxyError = '';
    if (isCloudRoute('shipping')) {
      try {
        const json = await callCloud('shipping', 'zonos', { query: 'query ZonosPing { __schema { queryType { name } } }', apiKey: token });
        if (json?.data || json?.raw?.data) return { ok: true, timestamp: new Date().toISOString() };
        if (json?.errors?.length) return { ok: false, error: json.errors.map(e => e.message).join(', ') };
        if (json?.error) return { ok: false, error: String(json.error) };
      } catch (e) {
        proxyError = e.message;
      }
    }
    const sheetsUrl = getSavedSheetsUrl();
    if (!isCloudRoute('shipping') && sheetsUrl && !sheetsUrl.includes('mock-test')) {
      try {
        const gasResp = await postToScript(sheetsUrl, 'proxyzonos', { query: 'query ZonosPing { __schema { queryType { name } } }', apiKey: token });
        const json = await gasResp.json().catch(() => null);
        if (gasResp.ok && json) {
          if (json.data || json.raw?.data) return { ok: true, timestamp: new Date().toISOString() };
          if (json.errors?.length) return { ok: false, error: json.errors.map(e => e.message).join(', ') };
          if (json.error) return { ok: false, error: String(json.error) };
          if (json.ok === false) return { ok: false, error: `Zonos HTTP ${json.status || gasResp.status}` };
        }
      } catch (e) {
        proxyError = e.message;
      }
    }

    // B. Local dev proxy fallback
    if (typeof window !== 'undefined') {
      try {
        const proxyResp = await fetch('/api/zonos/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'query ZonosPing { __schema { queryType { name } } }', apiKey: token })
        });
        const json = await proxyResp.json().catch(() => null);
        if (proxyResp.ok && (json?.data || json?.raw?.data)) {
          return { ok: true, timestamp: new Date().toISOString() };
        }
        if (json?.errors?.length) proxyError = json.errors.map(e => e.message).join(', ');
        else if (json?.error) proxyError = String(json.error);
      } catch (_) {}
    }

    return { ok: false, error: proxyError || err.message || 'Network error connecting to Zonos' };
  }
}

/**
 * Calculate Landed Cost (Duties, Taxes, Clearance Fees) via Zonos GraphQL API
 */
export async function calculateZonosLandedCost(/** @type {{ apiKey?: string, origin?: Record<string, any>, destination?: Record<string, any>, items?: any[], parcel?: Record<string, any>, shippingRate?: Record<string, any>, incoterm?: string, currency?: string }} */ {
  apiKey,
  origin = {},
  destination = {},
  items = [],
  parcel = {},
  shippingRate = {},
  incoterm = 'DDP',
  currency = 'CAD'
}) {
  if (apiKey !== undefined && (!apiKey || typeof apiKey !== 'string' || !apiKey.trim())) {
    throw new Error('Zonos API key is required for landed cost calculation');
  }
  const token = (apiKey || DEFAULT_ZONOS_API_KEY).trim();
  if (!token) {
    throw new Error('Zonos API key is required for landed cost calculation');
  }

  const originCountry = (origin.countryCode || origin.country || 'CA').toUpperCase();
  const originState = (origin.stateCode || origin.state || origin.province || 'QC').toUpperCase();
  const originZip = origin.postalCode || origin.zip || 'H2X 1Y4';

  const destCountry = (destination.countryCode || destination.country || 'US').toUpperCase();
  const destState = (destination.stateCode || destination.state || '').toUpperCase();
  const destZip = destination.postalCode || destination.zip || '';

  // Standardize items
  const validItems = (Array.isArray(items) && items.length > 0 ? items : [{
    amount: 25.00,
    currencyCode: currency,
    description: 'Printed books - novels',
    hsCode: '490199',
    quantity: 1
  }]).map(item => ({
    amount: Math.max(0.01, parseFloat(item.amount || item.price || 25)),
    currencyCode: (item.currencyCode || currency).toUpperCase(),
    description: (item.description || item.title || 'Printed books').slice(0, 100),
    hsCode: String(item.hsCode || item.shipHsCode || '490199').replace(/[^0-9]/g, '').slice(0, 10) || '490199',
    quantity: Math.max(1, parseInt(item.quantity || item.qty || 1, 10))
  }));

  // Standardize parcel carton
  const length = Math.max(0.1, parseFloat(parcel.length || 10));
  const width = Math.max(0.1, parseFloat(parcel.width || 8));
  const height = Math.max(0.1, parseFloat(parcel.height || 1));
  const dimensionalUnit = normalizeDimUnit(parcel.dimUnit || parcel.distance_unit);
  const weight = Math.max(0.01, parseFloat(parcel.weight || 1.2));
  const weightUnit = normalizeWeightUnit(parcel.weightUnit || parcel.mass_unit);

  // Standardize shipping rating
  const shippingAmount = Math.max(0, parseFloat(shippingRate.amount || shippingRate.price || 0));
  const shippingName = String(shippingRate.displayName || shippingRate.service || 'Standard International Shipping').slice(0, 100);

  // Normalized method
  let method = 'DDP';
  const cleanIncoterm = String(incoterm || 'DDP').toUpperCase().trim();
  if (['DDP', 'DAP', 'CIF', 'FOB'].includes(cleanIncoterm)) {
    method = cleanIncoterm;
  } else if (cleanIncoterm === 'DDU') {
    method = 'DAP'; // Zonos maps DDU delivery to DAP
  }

  const { parties, cartons, shipmentRating, landedCost } = zonosInput({ currency, originCountry, originState, originZip, destCountry, destState, destZip, length, width, height, dimensionalUnit, weight, weightUnit, shippingAmount, shippingName, method });

  const mutation = landedCostQuery();

  const json = await executeZonosGraphQL({
    query: mutation,
    variables: {
      parties,
      items: validItems,
      cartons,
      shipmentRating,
      landedCost
    },
    apiKey: (apiKey || DEFAULT_ZONOS_API_KEY).trim()
  });

  const quotes = json.data?.landedCostCalculateWorkflow || [];
  if (!quotes || quotes.length === 0) {
    throw new Error('Zonos returned an empty calculation quote for this route');
  }

  const quote = quotes[0];
  const subtotals = quote.amountSubtotals || {};

  const dutiesAmount = Math.max(0, parseFloat(subtotals.duties || 0));
  const taxesAmount = Math.max(0, parseFloat(subtotals.taxes || 0));
  const feesAmount = Math.max(0, parseFloat(subtotals.fees || 0));
  const totalLandedCost = Math.max(0, parseFloat(subtotals.landedCostTotal || 0));

  return {
    id: quote.id,
    currencyCode: quote.currencyCode || currency,
    method: quote.method || method,
    guaranteeCode: quote.landedCostGuaranteeCode,
    deMinimis: quote.deMinimis || [],
    dutiesAmount,
    taxesAmount,
    feesAmount,
    totalLandedCost,
    isDutyFree: dutiesAmount === 0,
    isTaxFree: taxesAmount === 0,
    dutiesBreakdown: (quote.duties || []).map(d => ({
      amount: parseFloat(d.amount || 0),
      description: d.description || 'Duty',
      note: d.note || ''
    })),
    taxesBreakdown: (quote.taxes || []).map(t => ({
      amount: parseFloat(t.amount || 0),
      description: t.description || 'Import Tax / VAT',
      type: t.type || '',
      note: t.note || ''
    })),
    feesBreakdown: (quote.fees || []).map(f => ({
      amount: parseFloat(f.amount || 0),
      description: f.description || 'Clearance Fee',
      type: f.type || ''
    })),
    raw: quote
  };
}

/** Who sells, who buys, and what is in the box. */
function zonosInput({ currency, originCountry, originState, originZip, destCountry, destState, destZip, length, width, height, dimensionalUnit, weight, weightUnit, shippingAmount, shippingName, method }) {
  const parties = [
    {
      type: 'ORIGIN',
      location: {
        countryCode: originCountry,
        ...(originState ? { administrativeAreaCode: originState } : {}),
        ...(originZip ? { postalCode: originZip } : {})
      }
    },
    {
      type: 'DESTINATION',
      location: {
        countryCode: destCountry,
        ...(destState ? { administrativeAreaCode: destState } : {}),
        ...(destZip ? { postalCode: destZip } : {})
      }
    }
  ];

  const cartons = [
    {
      length,
      width,
      height,
      dimensionalUnit,
      weight,
      weightUnit,
      type: 'PACKAGE'
    }
  ];

  const shipmentRating = {
    amount: shippingAmount,
    currencyCode: currency.toUpperCase(),
    displayName: shippingName,
    serviceLevelCode: 'STANDARD'
  };

  const landedCost = {
    currencyCode: currency.toUpperCase(),
    endUse: 'FOR_RESALE',
    tariffRate: 'MAXIMUM',
    method
  };
  return { parties, cartons, shipmentRating, landedCost };
}

/** The question Zonos is asked. */
function landedCostQuery() {
  const mutation = `
    mutation CalculateLandedCost(
      $parties: [PartyCreateWorkflowInput!]!
      $items: [ItemCreateWorkflowInput!]!
      $cartons: [CartonCreateWorkflowInput!]!
      $shipmentRating: ShipmentRatingCreateWorkflowInput!
      $landedCost: LandedCostWorkFlowInput!
    ) {
      partyCreateWorkflow(input: $parties) { id type }
      itemCreateWorkflow(input: $items) { id amount }
      cartonsCreateWorkflow(input: $cartons) { id }
      shipmentRatingCreateWorkflow(input: $shipmentRating) { id amount displayName }
      landedCostCalculateWorkflow(input: $landedCost) {
        id
        currencyCode
        method
        landedCostGuaranteeCode
        deMinimis {
          type
          threshold
          note
        }
        amountSubtotals {
          duties
          taxes
          fees
          landedCostTotal
        }
        duties {
          amount
          description
          note
        }
        taxes {
          amount
          description
          type
          note
        }
        fees {
          amount
          description
          type
        }
      }
    }
  `;
  return mutation;
}

/**
 * Offline-first estimate of duties, taxes, and de minimis threshold
 * Runs instantly in pure JS without network dependencies.
 */
export function estimateOfflineLandedCost({
  destCountryCode = 'US',
  declaredValueCad = 25.00,
  shippingCostCad = 15.00,
}) {
  const dest = String(destCountryCode || 'US').toUpperCase();
  const value = Math.max(0, parseFloat(declaredValueCad || 0));
  const shipping = Math.max(0, parseFloat(shippingCostCad || 0));
  const totalShipmentCad = value + shipping;

  const rule = DESTINATION_DE_MINIMIS[dest] || (dest.match(/^(AT|BE|BG|HR|CY|CZ|DK|EE|FI|FR|DE|GR|HU|IE|IT|LV|LT|LU|MT|NL|PL|PT|RO|SK|SI|ES|SE)$/) ? DESTINATION_DE_MINIMIS.EU : null);

  if (dest === 'US') {
    // Books are duty-free by tariff classification rather than by any exemption,
    // so the figure below is 0 whichever side of the threshold the parcel falls.
    // The threshold decides whether prepayment is *required*, not what is owed.
    const withinPrepayRange = value <= 3400;
    return {
      isOfflineEstimate: true,
      destCountryCode: 'US',
      currency: 'CAD',
      dutiesAmount: 0.00,
      taxesAmount: 0.00,
      feesAmount: 0.00,
      totalLandedCost: 0.00,
      isDutyFree: true,
      isTaxFree: true,
      prepaymentRequired: withinPrepayRange,
      deMinimisNote: withinPrepayRange
        ? 'Printed books (HS 4901) are duty-free, but U.S. duty prepayment is still required — a Declaration ID must accompany the parcel.'
        : 'Above the $2,500 USD postal prepayment ceiling — this parcel needs formal customs entry rather than postal prepayment.',
      recommendedIncoterm: 'DDP'
    };
  }

  if (dest === 'GB') {
    // UK zero-rates printed books (0% VAT & 0% Duty under HS 490199)
    return {
      isOfflineEstimate: true,
      destCountryCode: 'GB',
      currency: 'CAD',
      dutiesAmount: 0.00,
      taxesAmount: 0.00,
      feesAmount: 0.00,
      totalLandedCost: 0.00,
      isDutyFree: true,
      isTaxFree: true,
      deMinimisNote: '✓ UK zero-rates printed books (HS 4901.99) — 0% Duty & 0% VAT',
      recommendedIncoterm: 'DDP'
    };
  }

  if (rule) {
    const isDutyFree = value <= rule.dutyFreeThresholdCad;
    const isTaxFree = value <= rule.taxFreeThresholdCad;
    const estTax = isTaxFree ? 0 : Math.round(totalShipmentCad * 0.19 * 100) / 100;
    const estDuty = isDutyFree ? 0 : Math.round(value * 0.03 * 100) / 100;
    const estFee = isTaxFree && isDutyFree ? 0 : 2.50;

    return {
      isOfflineEstimate: true,
      destCountryCode: dest,
      currency: 'CAD',
      dutiesAmount: estDuty,
      taxesAmount: estTax,
      feesAmount: estFee,
      totalLandedCost: Math.round((estDuty + estTax + estFee) * 100) / 100,
      isDutyFree,
      isTaxFree,
      deMinimisNote: rule.note,
      recommendedIncoterm: isDutyFree && isTaxFree ? 'DDP' : 'DDU'
    };
  }

  // General fallback for other destinations
  return {
    isOfflineEstimate: true,
    destCountryCode: dest,
    currency: 'CAD',
    dutiesAmount: 0.00,
    taxesAmount: 0.00,
    feesAmount: 0.00,
    totalLandedCost: 0.00,
    isDutyFree: true,
    isTaxFree: true,
    deMinimisNote: `International shipment to ${dest}. Connect Zonos Live API for exact tariffs.`,
    recommendedIncoterm: 'DDU'
  };
}

/**
 * Format Landed Cost summary string
 */
export function formatLandedCostBreakdown(calc) {
  if (!calc) return 'No landed cost calculation available.';
  const cur = calc.currencyCode || calc.currency || 'CAD';
  const duty = (calc.dutiesAmount || 0).toFixed(2);
  const tax = (calc.taxesAmount || 0).toFixed(2);
  const fee = (calc.feesAmount || 0).toFixed(2);
  const total = (calc.totalLandedCost || 0).toFixed(2);

  if (parseFloat(total) === 0) {
    return `Duty & Tax Free (${cur} $0.00)`;
  }
  return `Duties: ${cur} $${duty} | Taxes: ${cur} $${tax} | Fees: ${cur} $${fee} (Total: ${cur} $${total})`;
}

/**
 * Format and normalize Zonos 13-character Declaration ID
 * Canonical format is 13 lowercase alphanumeric characters (e.g. 0rcvxj2tkbnwr)
 */
export function formatDeclarationId(rawId) {
  if (!rawId || typeof rawId !== 'string') return '';
  return rawId.toLowerCase().trim().replace(/[^a-z0-9]/g, '').slice(0, 13);
}

/**
 * Validate a 13-character Zonos Declaration ID.
 * Accepts either case on input; the canonical stored/emitted form is lowercase.
 */
export function validateDeclarationId(rawId) {
  if (!rawId || typeof rawId !== 'string') return false;
  const clean = rawId.trim();
  return /^[a-zA-Z0-9]{13}$/.test(clean);
}

/**
 * Strict check that an ID is already in Zonos canonical form: 13 lowercase base36 characters.
 */
export function isCanonicalDeclarationId(rawId) {
  return typeof rawId === 'string' && /^[a-z0-9]{13}$/.test(rawId);
}

/** The Zonos Prepay web app's shipment form. */
export const ZONOS_PREPAY_SHIP_URL = 'https://dashboard.zonosprepay.com/en/ship';

/**
 * Link to the Zonos Prepay app, where a declaration is bought by hand.
 *
 * This used to point at prepay.zonos.com with a query string of invented
 * parameters — a host that does not serve the app, carrying fields Zonos never
 * documented, so the button opened nothing. Prepay has no documented deep-link
 * format: the shipment is filled in on their form. So this returns the form's
 * address and nothing more, rather than a URL that looks pre-filled and is not.
 */
export function buildZonosPrepayDeepLink() {
  return ZONOS_PREPAY_SHIP_URL;
}

/**
 * Which of the two Canada Post duty-prepayment routes applies.
 *
 * HOW A DECLARATION ID IS ACTUALLY OBTAINED
 * There is no API that mints one on request, which is why the old
 * "auto-generate" button could never work: it called declarationCreateWorkflow,
 * a mutation belonging to Zonos' Landed Cost / Checkout product, not to Canada
 * Post prepayment. A Declaration ID is proof that duty has been *paid*, so it
 * only exists once somebody has paid. There are exactly two ways:
 *
 *   verified — A Zonos Verified Account with an approved billing method issues
 *     an Account Key. Sent as the X-CPC-Zonos-Key header on the shipment call,
 *     it lets Canada Post generate and link the Declaration ID itself and bill
 *     the duty to the account. Nothing to paste; this is the automated route.
 *
 *   prepay — No Account Key. The declaration is bought one parcel at a time in
 *     the Zonos Prepay app, which returns an ID and QR code to paste in here.
 *
 * `manual` is the prepay route with the ID already in hand.
 */
export function resolveDutyPrepaymentRoute({
  destCountry = '',
  accountKey = '',
  declarationId = ''
} = {}) {
  const dest = String(destCountry || '').toUpperCase().trim();
  if (dest !== 'US') {
    return { route: 'not-required', needsDeclaration: false, canAutomate: false };
  }

  if (validateDeclarationId(declarationId)) {
    return {
      route: 'manual',
      needsDeclaration: true,
      canAutomate: false,
      declarationId: formatDeclarationId(declarationId),
      summary: 'Declaration ID entered — it will be sent with the label.'
    };
  }

  if (String(accountKey || '').trim()) {
    return {
      route: 'verified',
      needsDeclaration: true,
      canAutomate: true,
      summary: 'Zonos Verified Account connected — Canada Post issues the Declaration ID when the label is bought, and bills the duty to your Zonos account.'
    };
  }

  return {
    route: 'prepay',
    needsDeclaration: true,
    canAutomate: false,
    summary: 'No Zonos Account Key saved. Buy the declaration in the Zonos Prepay app and paste the ID here, or connect a Verified Account to have this happen automatically.'
  };
}

/**
 * Create a legitimate Zonos Declaration ID for Canada Post US shipping
 * Automates the two-step workflow (Landed Cost calculation + Declaration Creation)
 * with the Zonos GraphQL API using credentialToken.
 */
export async function createZonosDeclaration({
  apiKey,
  origin = {},
  destination = {},
  items = [],
  parcel = {},
  shippingRate = {},
  currency = 'CAD',
  source = 'POST'
}) {
  const token = (apiKey || DEFAULT_ZONOS_API_KEY).trim();
  if (!token) {
    throw new Error('Add your Zonos API key in Tax Centre → Zonos Duties before creating a declaration.');
  }

  // Step 1: Calculate Landed Cost Workflow
  const calc = await calculateZonosLandedCost({
    apiKey: token,
    origin,
    destination,
    items,
    parcel,
    shippingRate,
    incoterm: 'DDP',
    currency
  });

  const landedCostId = calc.id || calc.raw?.id;
  let declarationId = '';
  let declarationDetails = null;
  let declarationError = '';

  // Step 2: Execute declarationCreateWorkflow to obtain the authentic 13-character Zonos Declaration ID
  if (landedCostId) {
    try {
      const declMutation = `
        mutation CreateDeclaration($input: DeclarationCreateWorkflowInput!) {
          declarationCreateWorkflow(input: $input) {
            declaration {
              id
              status
              paymentStatus
              source
              createdAt
            }
            errors {
              message
              code
            }
          }
        }
      `;

      const json = await executeZonosGraphQL({
        query: declMutation,
        variables: {
          input: {
            landedCostIds: [landedCostId],
            source: ['POST', 'PREPAY', 'DIRECT', 'ZONOS'].includes(source) ? source : 'POST'
          }
        },
        apiKey: token
      });

      const declResult = json.data?.declarationCreateWorkflow?.[0];
      if (declResult?.declaration?.id) {
        declarationId = formatDeclarationId(declResult.declaration.id);
        declarationDetails = declResult.declaration;
      } else if (declResult?.errors?.length) {
        declarationError = declResult.errors.map(e => e.message || e.code).filter(Boolean).join('; ');
      } else {
        declarationError = 'Zonos returned no declaration for this landed cost calculation.';
      }
    } catch (err) {
      declarationError = err?.message || String(err);
      console.warn('Zonos declarationCreateWorkflow failed:', err);
    }
  } else {
    declarationError = 'Zonos landed cost calculation returned no id, so no declaration could be created.';
  }

  // A Declaration ID is a customs identifier that Canada Post forwards to U.S. CBP.
  // It must come back from Zonos' declarationCreateWorkflow — never be synthesized
  // locally — so an unresolved workflow is reported as a failure, not papered over.
  if (!declarationId) {
    return {
      ok: false,
      declarationId: '',
      declarationDetails: null,
      landedCostId: landedCostId || '',
      error: declarationError || 'Zonos did not return a Declaration ID.',
      calculation: calc,
      dutiesAmount: calc.dutiesAmount || 0,
      taxesAmount: calc.taxesAmount || 0,
      feesAmount: calc.feesAmount || 0,
      totalLandedCost: calc.totalLandedCost || 0,
      isDutyFree: calc.isDutyFree,
      qrCodeData: ''
    };
  }

  return {
    ok: true,
    declarationId,
    declarationDetails,
    landedCostId,
    calculation: calc,
    dutiesAmount: calc.dutiesAmount || 0,
    taxesAmount: calc.taxesAmount || 0,
    feesAmount: calc.feesAmount || 0,
    totalLandedCost: calc.totalLandedCost || 0,
    isDutyFree: calc.isDutyFree,
    qrCodeData: `ZONOS:${declarationId}:CAD:${calc.totalLandedCost}`
  };
}
