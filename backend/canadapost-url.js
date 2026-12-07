const CANADAPOST_ALLOWED_HOSTS = new Map([
  ['api.canadapost-postescanada.ca', 'https://api.canadapost-postescanada.ca'],
  ['soa-gw.canadapost.ca', 'https://soa-gw.canadapost.ca'],
  ['ct.soa-gw.canadapost.ca', 'https://ct.soa-gw.canadapost.ca'],
]);

/**
 * Validate that a Canada Post proxy URL targets an allowlisted Canada Post
 * HTTPS host on port 443 with no embedded credentials or path traversal.
 * Returns a reconstructed URL using the allowlisted origin, or null if invalid.
 */
export function validateCanadaPostUrl(rawUrl) {
  const raw = String(rawUrl || '');
  if (raw.includes('..')) return null;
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
