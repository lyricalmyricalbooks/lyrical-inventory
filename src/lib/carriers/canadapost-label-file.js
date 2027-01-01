// Fetching the label and the day’s list of parcels as files.
import { postToScript } from '../../data/sheet-script.js';
import { callCloud, isCloudRoute } from '../cloud-api.js';
import { getSavedSheetsUrl } from '../sheets-url.js';
import { DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET, sanitizeCanadaPostCredential } from './canadapost-account.js';
import { getLastPurchasedShipmentContext } from './canadapost-archive.js';
import { withTimeout } from './canadapost-ask.js';
import { generateClientCanadaPostLabelBlob } from './canadapost-picture.js';
import { deleteCachedLabelPdf, getCachedLabelPdf, storeCachedLabelPdf } from './label-cache.js';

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
