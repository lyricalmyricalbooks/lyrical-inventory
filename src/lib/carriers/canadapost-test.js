// Trying the connection, and looking up where a parcel is.
import { postToScript } from '../../data/sheet-script.js';
import { callCloud, isCloudRoute } from '../cloud-api.js';
import { getSavedSheetsUrl } from '../sheets-url.js';
import {
  classifyCanadaPostKeyKind, DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET, DEFAULT_CP_CUSTOMER_NUMBER,
  hasCanadaPostCredentials, inspectCanadaPostCredentials, isCanadaPostAuthFailure, resolveCanadaPostEnvironment,
  sanitizeCanadaPostCredential, splitCanadaPostApiKey,
} from './canadapost-account.js';
import {
  describeAppsScriptProxyFailure, describeCanadaPostFailure, isDefinitiveProxyError, readProxyResponse,
  unwrapProxyEnvelope, withTimeout,
} from './canadapost-ask.js';
import { CANADAPOST_TRACKING_API } from './canadapost-endpoints.js';
import { getCanadaPostRates } from './canadapost-rates.js';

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
