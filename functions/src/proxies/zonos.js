const ZONOS_URL = 'https://api.zonos.com/graphql';

export async function proxyZonos(input = {}, { fetchImpl = globalThis.fetch } = {}) {
  const token = String(input.apiKey || input.token || '').trim();
  const query = String(input.query || '');
  const variables = input.variables && typeof input.variables === 'object' ? input.variables : {};
  if (!token) return { ok: false, error: 'Zonos API token required' };
  if (!query) return { ok: false, error: 'GraphQL query required' };

  try {
    const res = await fetchImpl(ZONOS_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        credentialToken: token,
      },
      body: JSON.stringify({ query, variables }),
    });
    const status = res.status;
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch {
      return { ok: false, status, error: `Zonos returned non-JSON response (HTTP ${status})` };
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      data: json?.data || null,
      errors: json?.errors || null,
      raw: json,
    };
  } catch (err) {
    return { ok: false, error: `Zonos proxy failed: ${err.message}` };
  }
}
