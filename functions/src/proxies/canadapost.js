import crypto from 'node:crypto';
import { readPrivateJson, writePrivateJson } from '../store.js';

const CANADAPOST_ALLOWED_HOSTS = new Map([
  ['api.canadapost-postescanada.ca', 'https://api.canadapost-postescanada.ca'],
  ['soa-gw.canadapost.ca', 'https://soa-gw.canadapost.ca'],
  ['ct.soa-gw.canadapost.ca', 'https://ct.soa-gw.canadapost.ca'],
]);

const CANADAPOST_OAUTH_HOST = 'api.canadapost-postescanada.ca';
const CANADAPOST_TOKEN_URL =
  'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/cpc-api-native-oauth-provider/oauth2/token';
const TOKEN_TTL_MS = 55 * 60 * 1000;

const memCache = new Map();

export function validateCanadaPostUrl(rawUrl) {
  const raw = String(rawUrl || '');
  if (!raw || raw.includes('..') || raw.includes('@')) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  const origin = CANADAPOST_ALLOWED_HOSTS.get(parsed.hostname.toLowerCase());
  if (!origin) return null;
  if (parsed.pathname.includes('..')) return null;
  return `${origin}${parsed.pathname}${parsed.search}`;
}

function tokenCacheKey(apiKey, scope) {
  return crypto.createHash('sha256').update(`${apiKey.trim()}::${scope}`).digest('base64url');
}

function mediaTypeCandidates({ endpoint, method, isArtifact, isTracking }) {
  if (isArtifact) return ['application/pdf'];
  if (isTracking) return ['application/json', 'application/vnd.cpc.track+json'];
  if (method === 'GET') return ['application/json'];
  if (/(?:ncshipment|shipments|manifests)/i.test(endpoint)) {
    return ['application/json', 'application/vnd.cpc.ncshipment-v4+json'];
  }
  return ['application/json', 'application/vnd.cpc.ship.rate-v4+json', 'application/vnd.cpc.rating-v4+json'];
}

async function getOAuthToken(apiKey, apiSecret, scope, { fetchImpl, encryptionKey, db, forceRefresh = false } = {}) {
  const cacheKey = tokenCacheKey(apiKey, scope);
  const now = Date.now();
  if (!forceRefresh) {
    const mem = memCache.get(cacheKey);
    if (mem && mem.expiresAt > now) return { token: mem.token, fromCache: true };
    if (encryptionKey && db !== null) {
      try {
        const stored = await readPrivateJson('cpTokenCache', encryptionKey, { db });
        const hit = stored && stored[cacheKey];
        if (hit && hit.expiresAt > now && hit.token) {
          memCache.set(cacheKey, hit);
          return { token: hit.token, fromCache: true };
        }
      } catch { /* proceed to mint */ }
    }
  } else {
    memCache.delete(cacheKey);
  }

  const basic = 'Basic ' + Buffer.from(`${apiKey.trim()}:${apiSecret.trim()}`).toString('base64');
  const res = await fetchImpl(CANADAPOST_TOKEN_URL, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'X-IBM-Client-Id': apiKey.trim(),
      'X-IBM-Client-Secret': apiSecret.trim(),
      Authorization: basic,
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: apiKey.trim(),
      client_secret: apiSecret.trim(),
      scope,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!json?.access_token) {
    return { token: '', fromCache: false, error: json?.error_description || json?.error || `HTTP ${res.status}` };
  }
  const entry = { token: json.access_token, expiresAt: now + TOKEN_TTL_MS };
  memCache.set(cacheKey, entry);
  if (encryptionKey && db !== null) {
    try {
      const existing = (await readPrivateJson('cpTokenCache', encryptionKey, { db }).catch(() => null)) || {};
      existing[cacheKey] = entry;
      // Keep cache compact (prune expired entries)
      for (const k of Object.keys(existing)) {
        if (!existing[k] || existing[k].expiresAt <= now) delete existing[k];
      }
      await writePrivateJson('cpTokenCache', existing, encryptionKey, { db });
    } catch { /* memory cache still holds token */ }
  }
  return { token: entry.token, fromCache: false, error: '' };
}

export function clearCanadaPostMemCache() {
  memCache.clear();
}

/**
 * Proxies Canada Post Rating API 4.0.0 / Shipping API 8.0.0 / Tracking requests.
 * Preserves Code.gs v39/v40+ media-type negotiation (406/415), OAuth 2.0 caching
 * with Basic fallback, 401 cache eviction + single retry, X-CPC-Zonos-Key header,
 * and redirect: 'manual' SSRF protection.
 */
export async function proxyCanadaPost(input = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const rawEndpoint = String(input.endpoint || input.targetEndpoint || '');
  const apiKey = String(input.apiKey || '').trim();
  const apiSecret = String(input.apiSecret || '').trim();
  if (!rawEndpoint) return { ok: false, error: 'Endpoint required' };
  if (!apiKey || !apiSecret) return { ok: false, error: 'Canada Post API Key & Secret required' };

  const endpoint = validateCanadaPostUrl(rawEndpoint);
  if (!endpoint) return { ok: false, error: 'Disallowed Canada Post endpoint' };

  const jsonPayload = input.jsonPayload ?? input.body ?? '';
  const method = String(input.method || (jsonPayload ? 'POST' : 'GET')).toUpperCase();
  const isArtifact = input.isArtifact === true;
  const isTracking = input.isTracking === true;
  const scope = String(input.scope || 'merchant').trim() || 'merchant';
  const authType = String(input.authType || '').toLowerCase();
  const zonosAccountKey = String(input.zonosAccountKey || '').trim();

  const host = new URL(endpoint).hostname.toLowerCase();
  const isOAuthHost = host === CANADAPOST_OAUTH_HOST || host.endsWith(`.${CANADAPOST_OAUTH_HOST}`);
  const useOAuth = authType === 'oauth' || (isOAuthHost && authType !== 'basic');
  const basic = 'Basic ' + Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');

  async function resolveAuth(forceRefresh = false) {
    if (!useOAuth) return { header: basic, mode: 'basic', fromCache: false, oauthError: '' };
    try {
      const tok = await getOAuthToken(apiKey, apiSecret, scope, {
        fetchImpl,
        encryptionKey: deps.encryptionKey,
        db: deps.db,
        forceRefresh,
      });
      if (tok.token) {
        return { header: `Bearer ${tok.token}`, mode: 'oauth', fromCache: tok.fromCache, oauthError: '' };
      }
      return { header: basic, mode: 'basic', fromCache: false, oauthError: tok.error || '' };
    } catch (err) {
      return { header: basic, mode: 'basic', fromCache: false, oauthError: err.message };
    }
  }

  const candidates = mediaTypeCandidates({ endpoint, method, isArtifact, isTracking });

  async function executeWithAuth(auth) {
    let lastRes = null;
    let usedMediaType = candidates[0];
    for (const mediaType of candidates) {
      usedMediaType = mediaType;
      const headers = {
        Accept: mediaType,
        Authorization: auth.header,
        'Accept-language': 'en-CA',
      };
      if (zonosAccountKey) headers['X-CPC-Zonos-Key'] = zonosAccountKey;
      const opts = { method, redirect: 'manual', headers };
      if (jsonPayload && method !== 'GET' && method !== 'DELETE') {
        headers['Content-Type'] = mediaType;
        opts.body = typeof jsonPayload === 'string' ? jsonPayload : JSON.stringify(jsonPayload);
      }
      lastRes = await fetchImpl(endpoint, opts);
      if (lastRes.status !== 406 && lastRes.status !== 415) break;
    }
    return { res: lastRes, mediaType: usedMediaType };
  }

  try {
    let auth = await resolveAuth(false);
    let { res, mediaType } = await executeWithAuth(auth);
    if (res.status === 401 && useOAuth && auth.fromCache) {
      auth = await resolveAuth(true);
      ({ res, mediaType } = await executeWithAuth(auth));
    }

    const status = res.status;
    if (isArtifact) {
      if (status < 200 || status >= 300) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          status,
          authMode: auth.mode,
          error: errText || `Canada Post returned HTTP ${status}`,
        };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      return {
        ok: true,
        status,
        authMode: auth.mode,
        base64: buf.toString('base64'),
        mime: res.headers.get('content-type') || 'application/pdf',
      };
    }

    const text = await res.text();
    return {
      ok: status >= 200 && status < 300,
      status,
      authMode: auth.mode,
      oauthNote: auth.oauthError || '',
      mediaType,
      json: text,
    };
  } catch (err) {
    return { ok: false, error: `Canada Post proxy failed: ${err.message}` };
  }
}
