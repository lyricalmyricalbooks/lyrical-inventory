const API_PATTERN = /^https:\/\/(?:staging\.)?chitchats\.com\/api\/v1\/clients\/\d+\/shipments(?:\/[a-z0-9]+(?:\/(?:buy|refund|refresh))?)?(?:\?[^#]*)?$/i;
const PDF_PATTERN = /^https:\/\/(?:staging\.)?chitchats\.com\/labels\/shipments\/[a-z0-9]+\.pdf(?:\?[^#]*)?$/i;

export function isValidChitChatsRequest(endpoint, method, isArtifact) {
  const url = String(endpoint || '');
  const m = String(method || 'GET').toUpperCase();
  if (!(isArtifact ? PDF_PATTERN : API_PATTERN).test(url)) return { ok: false, error: 'Invalid Chit Chats endpoint' };
  const path = url.split('?')[0];
  const allowedMethod = isArtifact
    ? m === 'GET'
    : /\/(buy|refund|refresh)$/.test(path)
      ? m === 'PATCH'
      : /\/shipments$/.test(path)
        ? m === 'GET' || m === 'POST'
        : m === 'GET' || m === 'DELETE';
  if (!allowedMethod) return { ok: false, error: 'Invalid Chit Chats operation' };
  return { ok: true, method: m };
}

export async function proxyChitChats(input = {}, { fetchImpl = globalThis.fetch } = {}) {
  const endpoint = String(input.endpoint || '');
  const isArtifact = input.isArtifact === true;
  const check = isValidChitChatsRequest(endpoint, input.method, isArtifact);
  if (!check.ok) return check;
  const apiKey = String(input.apiKey || '').trim();
  if (!apiKey) return { ok: false, error: 'Chit Chats API token required' };

  try {
    const headers = {
      Authorization: apiKey,
      Accept: isArtifact ? 'application/pdf' : 'application/json',
    };
    const opts = { method: check.method, headers, redirect: 'manual' };
    if (input.jsonPayload && check.method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      opts.body = typeof input.jsonPayload === 'string' ? input.jsonPayload : JSON.stringify(input.jsonPayload);
    }
    const res = await fetchImpl(endpoint, opts);
    const status = res.status;
    if (isArtifact && status >= 200 && status < 300) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { ok: true, status, base64: buf.toString('base64') };
    }
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { /* unreadable */ }
    return {
      ok: status >= 200 && status < 300,
      status,
      data,
      retryAfter: res.headers.get('retry-after') || '',
      text: data ? '' : 'Chit Chats returned an unreadable response.',
    };
  } catch {
    return {
      ok: false,
      error: 'Chit Chats could not be reached. Check the original shipment before trying another purchase.',
    };
  }
}
