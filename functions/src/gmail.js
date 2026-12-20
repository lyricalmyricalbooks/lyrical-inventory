import { formatLocalDay } from './config.js';
import { readCloudConfig } from './store.js';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const PDF_IMAGE_RE = /pdf|image/i;
const PDF_IMAGE_EXT_RE = /\.(pdf|png|jpe?g|webp|heic|heif)$/i;
const CREDIT_NAME_RE =
  /(?:credit\s*name\s*(?:is|should\s*be)?|exact\s*name\s*(?:for\s*my\s*credit\s*)?(?:is|should\s*be)?|credit\s*(?:as|for))\s*[:=-]?\s*["']?([^\n\r"']{2,60})["']?/i;
const DEFAULT_PROMO_RULES = [{ code: 'LMBCOLLECTIVE', percentOff: 50 }];

function toStdBase64(b64url) {
  const s = String(b64url || '').replaceAll('-', '+').replaceAll('_', '/').replace(/[=\s]+$/, '');
  return s + '='.repeat((4 - (s.length % 4)) % 4);
}

function decodeBodyData(data) {
  return Buffer.from(toStdBase64(data), 'base64').toString('utf8');
}

function getHeader(headers, name) {
  return headers?.find((h) => String(h.name || '').toLowerCase() === name.toLowerCase())?.value || '';
}

function stripHtmlBasic(html) {
  return String(html || '')
    .replace(/<(script|style|head|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Walks a Gmail REST payload collecting plain text, HTML, and ALL non-inline
 * attachments in exact traversal order so `idx` matches Code.gs's unfiltered
 * `getAttachments({ includeInlineImages: false })` indexing.
 */
export function parseGmailPayload(message) {
  const headers = message?.payload?.headers || [];
  const plain = [];
  const html = [];
  const attachments = [];

  function walk(part) {
    if (!part) return;
    const mime = String(part.mimeType || '').split(';')[0].trim().toLowerCase();
    const disp = getHeader(part.headers, 'Content-Disposition');
    const isInline = /^inline/i.test(disp);
    const hasName = Boolean(part.filename);
    if (hasName && !(isInline && mime !== 'application/pdf')) {
      attachments.push({
        idx: attachments.length,
        name: part.filename,
        mime,
        size: Number(part.body?.size || 0),
        attachmentId: part.body?.attachmentId || '',
        inlineBase64: part.body?.data ? toStdBase64(part.body.data) : '',
      });
    } else if (!hasName && part.body?.data) {
      if (mime === 'text/plain') plain.push(decodeBodyData(part.body.data));
      else if (mime === 'text/html') html.push(decodeBodyData(part.body.data));
    }
    if (Array.isArray(part.parts)) part.parts.forEach(walk);
  }

  walk(message?.payload);
  const plainText = plain.join('\n').trim();
  const rawHtml = html.join('\n');
  const body = plainText.length >= 200 || !rawHtml ? plainText : stripHtmlBasic(rawHtml);
  const internalDateMs = Number(message?.internalDate || 0);
  const dateIso = internalDateMs ? new Date(internalDateMs).toISOString() : getHeader(headers, 'Date');

  return {
    id: message.id,
    threadId: message.threadId,
    subject: getHeader(headers, 'Subject'),
    from: getHeader(headers, 'From'),
    date: dateIso,
    internalDateSec: internalDateMs ? Math.floor(internalDateMs / 1000) : 0,
    snippet: message.snippet || body.replace(/\s+/g, ' ').slice(0, 180),
    body,
    rawHtml,
    attachments,
  };
}

function isReceiptMedia(att) {
  return PDF_IMAGE_RE.test(att.mime || '') || PDF_IMAGE_EXT_RE.test(att.name || '');
}

async function gmailJson(path, { accessToken, fetchImpl = globalThis.fetch }) {
  // Only GET requests use this helper. Never replay a send.
  const read = () => fetchImpl(`${GMAIL_API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await read();
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gmail API HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    try {
      return await res.json();
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  throw new Error('Gmail returned an incomplete response twice. Please try again.');
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function listThreadsPaged(q, maxThreads, deps) {
  const ids = [];
  let pageToken = '';
  while (ids.length < maxThreads) {
    const batch = Math.min(100, maxThreads - ids.length);
    const params = new URLSearchParams({ q, maxResults: String(batch), includeSpamTrash: 'false' });
    if (pageToken) params.set('pageToken', pageToken);
    const page = await gmailJson(`/threads?${params.toString()}`, deps);
    for (const t of page.threads || []) ids.push(t.id);
    if (!page.nextPageToken || !(page.threads || []).length) break;
    pageToken = page.nextPageToken;
  }
  return ids.slice(0, maxThreads);
}

export async function getAttachmentBase64(messageId, att, deps) {
  if (att.inlineBase64) return att.inlineBase64;
  if (!att.attachmentId) return '';
  const data = await gmailJson(
    `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(att.attachmentId)}`,
    deps,
  );
  return toStdBase64(data.data || '');
}

export async function getSendAsAliases(deps) {
  try {
    const data = await gmailJson('/settings/sendAs', deps);
    const list = data.sendAs || [];
    const primary = list.find((s) => s.isPrimary)?.sendAsEmail || '';
    const aliases = list
      .filter((s) => !s.isPrimary && (s.verificationStatus === 'accepted' || !s.verificationStatus))
      .map((s) => s.sendAsEmail);
    return { primary, aliases };
  } catch {
    return { primary: '', aliases: [] };
  }
}

function parseMoney(value) {
  const m = String(value || '').match(/-?[\d,]+(?:\.\d{1,2})?/);
  if (!m) return 0;
  return Math.round((parseFloat(m[0].replace(/,/g, '')) || 0) * 100) / 100;
}

function extractBigCartelQty(body) {
  let total = 0;
  const lines = String(body || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m1 = l.match(/\b(?:Quantity|Qty)\s*[:#]?\s*(\d+)\b/i);
    if (m1) { total += parseInt(m1[1], 10); continue; }
    if (/^\s*Quantity\s*:?\s*$/i.test(l) && lines[i + 1] && /^\s*(\d+)\s*$/.test(lines[i + 1])) {
      total += parseInt(lines[i + 1].trim(), 10);
      i++;
      continue;
    }
    const m2 = l.match(/\bx\s*(\d+)\s*$/i);
    if (m2) { total += parseInt(m2[1], 10); continue; }
    const m3 = l.match(/^\s*(\d+)\s*x\s+\S/i);
    if (m3) total += parseInt(m3[1], 10);
  }
  return total >= 1 ? total : 1;
}

export function extractBigCartelFinancials(body, qty, promoRules = DEFAULT_PROMO_RULES) {
  const text = String(body || '');
  const pick = (re) => {
    const m = text.match(re);
    return m ? parseMoney(m[1]) : 0;
  };
  const subtotal = pick(/Subtotal\s*[:\-]?\s*([^\n\r]+)/i);
  const totalPaid = pick(/^Total\s*[:\-]?\s*([^\n\r]+)/im);
  const taxPaid = pick(/Tax\s*[:\-]?\s*([^\n\r]+)/i);
  let discountAmount = pick(/Discount\s*[:\-]?\s*-?\s*([^\n\r]+)/i);
  let discountSource = discountAmount > 0 ? 'explicit' : '';
  let discountCode = '';
  const codeMatch = text.match(/\bDiscount code\s*[:\-]?\s*([A-Z0-9_-]+)/i);
  if (codeMatch) discountCode = codeMatch[1].toUpperCase();
  if (!discountAmount) {
    for (const rule of promoRules || []) {
      const code = String(rule?.code || '').toUpperCase();
      const pct = Number(rule?.percentOff || 0);
      if (code && pct > 0 && (discountCode === code || new RegExp(`\\b${code}\\b`, 'i').test(text))) {
        discountCode = code;
        discountAmount = Math.round(subtotal * (pct / 100) * 100) / 100;
        discountSource = 'code-rule';
        break;
      }
    }
  }
  const merchandisePaid = Math.round((subtotal - discountAmount) * 100) / 100;
  const shippingPaid = Math.max(0, Math.round((totalPaid - subtotal + discountAmount - taxPaid) * 100) / 100);
  const shipMethod = (text.match(/Shipping(?:\s+method)?\s*[:\-]\s*([^\n\r]+)/i)?.[1] || '').trim();
  const price = qty ? Math.round((merchandisePaid / qty) * 100) / 100 : merchandisePaid;
  return { subtotal, discountCode, discountAmount, merchandisePaid, shippingMethod: shipMethod, shippingPaid, taxPaid, totalPaid, discountSource, price };
}

export async function scanBigCartelGmail(daysBack = 30, deps = {}) {
  const days = Math.max(1, parseInt(daysBack, 10) || 30);
  const cfg = deps.promoRules ? { promoRules: deps.promoRules } : await readCloudConfig(deps).catch(() => ({}));
  const promoRules = Array.isArray(cfg.promoRules) ? cfg.promoRules : DEFAULT_PROMO_RULES;
  const threadIds = await listThreadsPaged(`from:support@bigcartel.com "You've received a new order!" newer_than:${days}d`, 50, deps);
  const threads = await mapConcurrent(threadIds, 6, (id) => gmailJson(`/threads/${encodeURIComponent(id)}?format=full`, deps));
  const orders = [];
  for (const t of threads) {
    for (const rawMsg of t.messages || []) {
      const m = parseGmailPayload(rawMsg);
      const orderMatch = m.body.match(/Order number[\s\S]{0,100}?(#[A-Z0-9-]+)/i) || m.body.match(/(#[A-Z0-9]+-\d+)/i);
      if (!orderMatch) continue;
      const dateMatch = m.body.match(/((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?,\s+\d{4})/i);
      const date = dateMatch ? dateMatch[1] : formatLocalDay(m.internalDateSec * 1000 || Date.now());
      const qty = extractBigCartelQty(m.body);
      const fin = extractBigCartelFinancials(m.body, qty, promoRules);
      const addrBlock = m.body.match(/Shipping address\s*\n+([\s\S]*?)(?:\n\s*\n|\n\s*Contact)/i)?.[1] || '';
      const addrLines = addrBlock.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const cityLine = addrLines[2] || '';
      const cityParts = cityLine.match(/^([^,]+),\s*([A-Z]{2})\s+(.+)$/i);
      const email = m.body.match(/Contact and payment info\s*\n+([^\s]+@[^\s]+)/i)?.[1] || '';
      orders.push({
        id: m.id,
        orderNum: orderMatch[1],
        date,
        ...fin,
        qty,
        customer: addrLines[0] || '',
        email,
        shipName: addrLines.length >= 3 ? addrLines[0] : '',
        shipAddr1: addrLines.length >= 3 ? addrLines[1] : '',
        shipCity: cityParts ? cityParts[1] : '',
        shipProvince: cityParts ? cityParts[2] : '',
        shipPostal: cityParts ? cityParts[3] : '',
        shipCountry: addrLines[3] || '',
        body: m.body.slice(0, 1500),
      });
    }
  }
  return { ok: true, orders };
}

export async function listReceiptEmails(q, limit = 50, deps = {}) {
  if (!q) return { ok: false, error: 'Search query parameter q is required' };
  const cap = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const threadIds = await listThreadsPaged(q, cap, deps);
  let skipped = 0;
  let skipError = '';
  const emails = [];
  const rawThreads = await mapConcurrent(threadIds, 6, async (id) => {
    try {
      return await gmailJson(`/threads/${encodeURIComponent(id)}?format=full`, deps);
    } catch (err) {
      skipped++;
      if (!skipError) skipError = err.message;
      return null;
    }
  });
  for (const t of rawThreads) {
    if (!t?.messages?.length) continue;
    const latest = parseGmailPayload(t.messages[t.messages.length - 1]);
    const media = latest.attachments.filter(isReceiptMedia);
    emails.push({
      id: latest.id,
      threadId: latest.threadId,
      subject: latest.subject,
      from: latest.from,
      date: latest.date,
      snippet: latest.snippet,
      hasAttachments: media.length > 0,
      attachmentCount: media.length,
      attachmentNames: media.map((a) => a.name),
    });
  }
  emails.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return {
    ok: true,
    account: deps.accountEmail || '',
    query: q,
    threadsFound: threadIds.length,
    count: emails.length,
    skipped,
    skipError,
    emails,
  };
}

export async function getEmailContent(id, deps = {}) {
  if (!id) return { ok: false, error: 'Message ID is required' };
  const raw = await gmailJson(`/messages/${encodeURIComponent(id)}?format=full`, deps);
  const parsed = parseGmailPayload(raw);
  const media = parsed.attachments.filter(isReceiptMedia);
  const fileParts = await mapConcurrent(media, 4, async (att) => ({
    name: att.name,
    mime: att.mime,
    base64: await getAttachmentBase64(parsed.id, att, deps),
  }));
  return {
    ok: true,
    email: { id: parsed.id, subject: parsed.subject, from: parsed.from, date: parsed.date, body: parsed.body, fileParts },
  };
}

export async function getEmailContents(ids = [], { includeFull = false } = {}, deps = {}) {
  const list = (Array.isArray(ids) ? ids : String(ids || '').split(','))
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
  if (!list.length) return { ok: false, error: 'ids parameter is required' };
  const emails = [];
  const errors = [];
  await mapConcurrent(list, 6, async (id) => {
    try {
      const raw = await gmailJson(`/messages/${encodeURIComponent(id)}?format=full`, deps);
      const parsed = parseGmailPayload(raw);
      const media = parsed.attachments.filter(isReceiptMedia);
      const fileParts = [];
      for (const att of media) {
        const fp = { name: att.name, mime: att.mime, size: att.size, idx: att.idx };
        if (includeFull) fp.base64 = await getAttachmentBase64(parsed.id, att, deps);
        fileParts.push(fp);
      }
      emails.push({
        id: parsed.id,
        subject: parsed.subject,
        from: parsed.from,
        date: parsed.date,
        body: parsed.body.slice(0, 80_000),
        fileParts,
      });
    } catch (err) {
      errors.push({ id, error: err.message });
    }
  });
  return { ok: true, emails, errors };
}

export async function getThreadContent(threadId, deps = {}) {
  if (!threadId) return { ok: false, error: 'Thread ID is required' };
  const raw = await gmailJson(`/threads/${encodeURIComponent(threadId)}?format=full`, deps);
  const messages = (raw.messages || []).map((m) => {
    const p = parseGmailPayload(m);
    return {
      id: p.id,
      subject: p.subject,
      from: p.from,
      date: p.date,
      body: p.body || '(Could not retrieve message body)',
      attachments: p.attachments.map(({ name, mime, size }) => ({ name, mime, size })),
    };
  });
  return { ok: true, threadId: raw.id, messages };
}

export async function getGmailProfile(deps = {}) {
  return gmailJson('/profile', deps);
}

export async function listGmailMessages({ q = '', pageToken = '', maxResults = 25 } = {}, deps = {}) {
  const cap = Math.min(100, Math.max(1, parseInt(maxResults, 10) || 25));
  const params = new URLSearchParams({
    q: String(q || ''),
    maxResults: String(cap),
    fields: 'messages/id,nextPageToken',
  });
  if (pageToken) params.set('pageToken', String(pageToken));
  return gmailJson(`/messages?${params.toString()}`, deps);
}

export async function getGmailMessage(id, { metadataOnly = false } = {}, deps = {}) {
  if (!id) return { ok: false, error: 'Message ID is required' };
  const path = metadataOnly
    ? `/messages/${encodeURIComponent(id)}?${new URLSearchParams([
      ['format', 'metadata'],
      ['metadataHeaders', 'Subject'],
      ['metadataHeaders', 'From'],
      ['metadataHeaders', 'Date'],
      ['fields', 'id,payload/headers'],
    ])}`
    : `/messages/${encodeURIComponent(id)}?format=full&fields=id,snippet,payload`;
  return gmailJson(path, deps);
}

export async function getAttachment({ messageId, idx, name, attachmentId }, deps = {}) {
  if (!messageId || (idx === undefined && !name && !attachmentId)) {
    return { ok: false, error: 'messageId and (attachmentId, name or idx) are required' };
  }
  if (attachmentId) {
    const data = await gmailJson(
      `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}?fields=data`,
      deps,
    );
    return { ok: true, base64: toStdBase64(data.data || ''), data: data.data || '' };
  }
  const raw = await gmailJson(`/messages/${encodeURIComponent(messageId)}?format=full`, deps);
  const parsed = parseGmailPayload(raw);
  let target = null;
  if (idx !== undefined && idx !== null && idx !== '') {
    const n = parseInt(idx, 10);
    if (Number.isInteger(n) && n >= 0 && n < parsed.attachments.length) {
      target = parsed.attachments[n];
    }
  }
  if (!target && name) {
    target = parsed.attachments.find((a) => a.name === name) || null;
  }
  if (!target) return { ok: false, error: 'Attachment not found' };
  const base64 = await getAttachmentBase64(parsed.id, target, deps);
  return { ok: true, name: target.name, mime: target.mime, base64 };
}

export async function scanOpenCallSubmissions({ query, daysBack = 120, maxThreads = 50, existingEmails = [] }, deps = {}) {
  if (!query) return { ok: false, error: 'A Gmail search query is required (e.g. label:open-call or a subject filter).' };
  const cap = Math.min(200, Math.max(1, parseInt(maxThreads, 10) || 50));
  const days = Math.max(1, parseInt(daysBack, 10) || 120);
  const existing = new Set((existingEmails || []).map((e) => String(e || '').toLowerCase()));
  const owner = String(deps.ownerEmail || '').toLowerCase();

  const threadIds = await listThreadsPaged(`${query} newer_than:${days}d`, cap, deps);
  const rawThreads = await mapConcurrent(threadIds, 6, (id) => gmailJson(`/threads/${encodeURIComponent(id)}?format=full`, deps));
  const byEmail = new Map();

  for (const t of rawThreads) {
    if (!t?.messages?.length) continue;
    const first = parseGmailPayload(t.messages[0]);
    const match = first.from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    const email = (match ? match[2] : first.from).trim().toLowerCase();
    if (!email || !email.includes('@') || email === owner || existing.has(email)) continue;
    const name = (match && match[1].trim()) || email.split('@')[0];
    const photos = [];
    for (const rm of t.messages) {
      const p = parseGmailPayload(rm);
      for (const att of p.attachments) photos.push(att.name);
    }
    const candidate = { name, email, threadId: t.id, subject: first.subject, photos };
    const prev = byEmail.get(email);
    if (!prev || candidate.photos.length > prev.photos.length) {
      byEmail.set(email, candidate);
    }
  }
  return { ok: true, submissions: [...byEmail.values()] };
}

function truthyFlag(v) {
  return v === true || v === 'true' || v === 'TRUE' || v === 1;
}

function msgSenderEmail(from) {
  const m = String(from || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(from || '')).trim().toLowerCase();
}

export async function scanOpenCallContributor(c, daysBack = 120, deps = {}) {
  const email = String(c?.email || '').trim().toLowerCase();
  if (!email) return null;
  const selectionSent = truthyFlag(c.selectionSent);
  const creditReceived = truthyFlag(c.creditReceived);
  const cmykSent = truthyFlag(c.cmykSent);
  const filesReceived = truthyFlag(c.filesReceived);
  const undeliverable = truthyFlag(c.undeliverable);

  const update = { email };
  let changed = false;

  async function findReply(extraQuery, needAttachment) {
    const ids = await listThreadsPaged(`from:${email}${extraQuery} newer_than:${daysBack}d`, 10, deps);
    const threads = await mapConcurrent(ids, 4, (id) => gmailJson(`/threads/${encodeURIComponent(id)}?format=full`, deps));
    for (const t of threads) {
      let seenOurs = false;
      const parsed = (t.messages || []).map(parseGmailPayload);
      for (const m of parsed) {
        const sender = msgSenderEmail(m.from);
        if (sender !== email) { seenOurs = true; continue; }
        if (seenOurs && (!needAttachment || m.attachments.length > 0)) {
          return { threadId: t.id, messages: parsed };
        }
      }
    }
    const sentIds = await listThreadsPaged(`to:${email} in:sent newer_than:${daysBack}d`, 10, deps);
    const sentThreads = await mapConcurrent(sentIds, 4, (id) => gmailJson(`/threads/${encodeURIComponent(id)}?format=full`, deps));
    let earliestOurs = Infinity;
    for (const t of sentThreads) {
      for (const rm of t.messages || []) {
        const m = parseGmailPayload(rm);
        if (msgSenderEmail(m.from) !== email && m.internalDateSec && m.internalDateSec < earliestOurs) {
          earliestOurs = m.internalDateSec;
        }
      }
    }
    if (earliestOurs === Infinity) return null;
    for (const t of threads) {
      const parsed = (t.messages || []).map(parseGmailPayload);
      for (const m of parsed) {
        if (msgSenderEmail(m.from) === email && m.internalDateSec > earliestOurs && (!needAttachment || m.attachments.length > 0)) {
          return { threadId: t.id, messages: parsed };
        }
      }
    }
    return null;
  }

  if (selectionSent && !creditReceived) {
    const hit = await findReply('', false);
    if (hit) {
      update.creditReceived = true;
      update.creditThreadId = hit.threadId;
      changed = true;
      for (let i = hit.messages.length - 1; i >= 0; i--) {
        if (msgSenderEmail(hit.messages[i].from) !== email) continue;
        const m = hit.messages[i].body.match(CREDIT_NAME_RE);
        if (m) { update.creditName = m[1].trim(); break; }
      }
    }
  }

  if (cmykSent && !filesReceived) {
    const hit = await findReply(' has:attachment', true);
    if (hit) {
      update.filesReceived = true;
      update.filesThreadId = hit.threadId;
      changed = true;
    }
  }

  if (selectionSent && !undeliverable) {
    const bounceIds = await listThreadsPaged(`from:(mailer-daemon OR postmaster) newer_than:${daysBack}d "${email}"`, 1, deps);
    if (bounceIds.length) {
      update.undeliverable = true;
      update.bounceThreadId = bounceIds[0];
      changed = true;
    }
  }

  return changed ? update : null;
}

export async function scanOpenCallReplies(contributors = [], daysBack = 120, deps = {}) {
  const days = Math.max(1, parseInt(daysBack, 10) || 120);
  const updates = [];
  const results = await mapConcurrent(contributors, 4, (c) => scanOpenCallContributor(c, days, deps));
  for (const r of results) if (r) updates.push(r);
  return { ok: true, updates };
}
