import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 12 * 1024 * 1024;
const ALLOWED_BINARY_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const LINK_RE = /^https:\/\/[^\s"'<>]{1,600}$/i;
const MAX_REDIRECTS = 5;

export function isPrivateIp(ip) {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // link-local
  if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
  return false;
}

async function assertPublicHost(hostname, lookupImpl = dns.lookup) {
  const lower = String(hostname || '').toLowerCase();
  if (!lower || lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
    throw new Error('Blocked private host');
  }
  if (net.isIP(lower)) {
    if (isPrivateIp(lower)) throw new Error('Blocked private IP');
    return;
  }
  const addrs = await lookupImpl(lower, { all: true });
  if (!addrs.length) throw new Error('Could not resolve host');
  for (const addr of addrs) {
    if (isPrivateIp(addr.address)) throw new Error('Blocked private IP');
  }
}

export function extractReceiptPageText(html) {
  return String(html || '')
    .slice(0, 400_000)
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|section|article|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim();
}

/**
 * SSRF-safe HTTPS fetch for "view your receipt" links.
 * Re-validates DNS / private IPs on every redirect hop.
 */
export async function fetchReceiptLink(link, { fetchImpl = globalThis.fetch, lookupImpl = dns.lookup } = {}) {
  let current = String(link || '').trim();
  if (!LINK_RE.test(current)) return { ok: false, error: 'Only HTTPS receipt links are supported.' };

  let res;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed;
    try { parsed = new URL(current); } catch { return { ok: false, error: 'Invalid receipt link.' }; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return { ok: false, error: 'Only HTTPS receipt links are supported.' };
    }
    try {
      await assertPublicHost(parsed.hostname, lookupImpl);
    } catch {
      return { ok: false, error: 'Blocked unsafe receipt link host.' };
    }

    res = await fetchImpl(current, { method: 'GET', redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === MAX_REDIRECTS) return { ok: false, error: 'Too many redirects on receipt link.' };
      current = new URL(loc, current).toString();
      continue;
    }
    break;
  }

  const code = res.status;
  if (code === 401 || code === 403) return { ok: false, error: 'The link needs you to sign in' };
  if (code < 200 || code >= 300) return { ok: false, error: `The link answered ${code}` };

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) return { ok: false, error: 'The linked receipt is larger than 12 MB.' };

  const ct = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_BINARY_MIMES.has(ct)) {
    return { ok: true, file: { mimeType: ct, data: buf.toString('base64') } };
  }
  if (!ct || ct === 'text/html' || ct === 'text/plain') {
    const rawHtml = buf.toString('utf8');
    if (/<input\b[^>]*type\s*=\s*["']?password/i.test(rawHtml)) {
      return { ok: false, error: 'The link needs you to sign in' };
    }
    const text = extractReceiptPageText(rawHtml);
    if (text.length < 20 || !/\d[.,]\d{2}\b/.test(text)) {
      return { ok: false, error: 'The linked page did not look like a receipt.' };
    }
    return { ok: true, text: text.slice(0, 20_000) };
  }
  return { ok: false, error: `Unsupported receipt link type (${ct}).` };
}
