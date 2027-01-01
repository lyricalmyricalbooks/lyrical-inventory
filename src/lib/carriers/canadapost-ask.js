// Asking Canada Post: through the cloud, the Google Sheet script or the local helper, and what a refusal means.
import { postToScript } from '../../data/sheet-script.js';
import { callCloud, isCloudRoute, makeIdempotencyKey } from '../cloud-api.js';
import { getSavedSheetsUrl } from '../sheets-url.js';
import {
  DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET, DEFAULT_CP_CUSTOMER_NUMBER, isSimulationAllowed,
  sanitizeCanadaPostCredential,
} from './canadapost-account.js';
import { canadaPostBackoffMs, classifyCanadaPostFailure } from './canadapost-errors.js';
import { noteCanadaPostThrottled, scheduleCanadaPostCall } from './canadapost-throttle.js';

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
export async function readProxyResponse(resp) {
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
export function unwrapProxyEnvelope(json, { endpoint = '', isTest = false } = {}) {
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
export function isDefinitiveProxyError(err) {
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
export function withTimeout(ms) {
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
