// After a label is bought: cancelling it, asking for the money back, and sending the day’s list of parcels.
import { postToScript } from '../../data/sheet-script.js';
import { callCloud, isCloudRoute, makeIdempotencyKey } from '../cloud-api.js';
import { getSavedSheetsUrl } from '../sheets-url.js';
import {
  DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET, DEFAULT_CP_CUSTOMER_NUMBER, normalizeCustomerNumber,
  resolveCanadaPostEnvironment, sanitizeCanadaPostCredential,
} from './canadapost-account.js';
import { executeCanadaPostProxy, readProxyResponse } from './canadapost-ask.js';
import {
  CANADAPOST_MANIFEST_API, CANADAPOST_SHIPPING_API, resolveCanadaPostProduct, resolveCanadaPostScope,
  resolveManifestEndpoint,
} from './canadapost-endpoints.js';
import { deleteCachedLabelPdf } from './label-cache.js';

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
