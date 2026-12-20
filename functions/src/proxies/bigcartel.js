import { PUBLISHER_EMAIL } from '../config.js';

export function isValidBigCartelUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return u.protocol === 'https:' && u.hostname === 'api.bigcartel.com' && !u.username && !u.password && !u.pathname.includes('..');
  } catch {
    return false;
  }
}

/**
 * Proxies Big Cartel API v1 requests.
 * Preserves the exact Code.gs envelope `{ ok: true, code, content }` even on 4xx/5xx
 * because src/features/bigcartel.js checks `data.code`.
 */
export async function proxyBigCartel(input = {}, { fetchImpl = globalThis.fetch } = {}) {
  const url = String(input.url || '');
  if (!isValidBigCartelUrl(url)) {
    return { ok: false, error: 'invalid API url' };
  }
  const username = String(input.username || '');
  const password = String(input.password || '');
  const method = String(input.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return { ok: false, error: 'invalid HTTP method' };
  }
  const userAgent = String(input.userAgent || `LyricalInventoryProxy/1.0 (${PUBLISHER_EMAIL})`);

  try {
    const headers = {
      Authorization: 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64'),
      Accept: 'application/vnd.api+json',
      'User-Agent': userAgent,
    };
    const opts = { method, headers, redirect: 'manual' };
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      headers['Content-Type'] = 'application/json';
      opts.body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body || {});
    }
    const res = await fetchImpl(url, opts);
    const content = await res.text();
    return { ok: true, code: res.status, content };
  } catch (err) {
    return { ok: false, error: `Proxy request failed: ${err.message}` };
  }
}
