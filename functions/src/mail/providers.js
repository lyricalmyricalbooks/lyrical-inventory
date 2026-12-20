import { formatLocalDay } from '../config.js';
import { getDb } from '../store.js';

const DAILY_LIMIT_DEFAULT = 450; // Safe buffer under consumer Gmail's 500/day ceiling

function encodeHeaderUtf8(value) {
  const s = String(value ?? '');
  if (!/[^\x20-\x7E]/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

function sanitizeHeaderAddr(addr) {
  return String(addr || '').replace(/[\r\n]/g, '').trim();
}

function formatFrom(email, name) {
  const cleanEmail = sanitizeHeaderAddr(email);
  const cleanName = sanitizeHeaderAddr(name);
  if (!cleanName) return cleanEmail;
  return `${encodeHeaderUtf8(cleanName)} <${cleanEmail}>`;
}

function toBase64Url(str) {
  return Buffer.from(str, 'utf8').toString('base64url');
}

function foldBase64(b64) {
  return String(b64 || '').replace(/\s+/g, '').replace(/(.{76})/g, '$1\r\n');
}

/**
 * Builds an RFC 2822 MIME message supporting UTF-8 headers, HTML + plain text,
 * thread reply headers (`In-Reply-To` / `References`), and binary attachments.
 */
export function buildMimeMessage(opts = {}) {
  const boundaryMixed = `lm_mix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const boundaryAlt = `lm_alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];

  const headers = [
    `To: ${sanitizeHeaderAddr(opts.to)}`,
    `Subject: ${encodeHeaderUtf8(String(opts.subject || '').replace(/[\r\n]/g, ' '))}`,
    'MIME-Version: 1.0',
  ];
  if (opts.from) headers.unshift(`From: ${formatFrom(opts.from, opts.fromName)}`);
  if (opts.replyTo) headers.push(`Reply-To: ${sanitizeHeaderAddr(opts.replyTo)}`);
  if (opts.inReplyTo) headers.push(`In-Reply-To: ${sanitizeHeaderAddr(opts.inReplyTo)}`);
  if (opts.references) headers.push(`References: ${sanitizeHeaderAddr(opts.references)}`);

  const plainPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    foldBase64(Buffer.from(String(opts.body || ''), 'utf8').toString('base64')),
  ].join('\r\n');

  const altBody = opts.htmlBody
    ? [
        `--${boundaryAlt}`,
        plainPart,
        `--${boundaryAlt}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        foldBase64(Buffer.from(String(opts.htmlBody), 'utf8').toString('base64')),
        `--${boundaryAlt}--`,
      ].join('\r\n')
    : null;

  if (!attachments.length) {
    if (altBody) {
      headers.push(`Content-Type: multipart/alternative; boundary="${boundaryAlt}"`);
      return `${headers.join('\r\n')}\r\n\r\n${altBody}\r\n`;
    }
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: base64');
    return `${headers.join('\r\n')}\r\n\r\n${foldBase64(Buffer.from(String(opts.body || ''), 'utf8').toString('base64'))}\r\n`;
  }

  headers.push(`Content-Type: multipart/mixed; boundary="${boundaryMixed}"`);
  const parts = [
    `--${boundaryMixed}`,
    altBody
      ? `Content-Type: multipart/alternative; boundary="${boundaryAlt}"\r\n\r\n${altBody}`
      : plainPart,
  ];
  for (const att of attachments) {
    if (!att?.filename || !att?.base64) continue;
    const safeName = String(att.filename).replace(/["\r\n]/g, '_');
    const mime = sanitizeHeaderAddr(att.mimeType || 'application/octet-stream');
    parts.push(
      `--${boundaryMixed}`,
      `Content-Type: ${mime}; name="${encodeHeaderUtf8(safeName)}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${encodeHeaderUtf8(safeName)}"`,
      '',
      foldBase64(att.base64),
    );
  }
  parts.push(`--${boundaryMixed}--`);
  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n`;
}

export async function recordMailSent(count = 1, { db, now = new Date() } = {}) {
  const day = formatLocalDay(now);
  const ref = getDb(db).collection('opsState').doc('mailQuota');
  return getDb(db).runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? (snap.data() || {}) : {};
    const sentToday = data.day === day ? Number(data.sent || 0) : 0;
    const next = sentToday + count;
    tx.set(ref, { day, sent: next, limit: data.limit || DAILY_LIMIT_DEFAULT, updatedAt: Date.now() });
    return { day, sent: next, remaining: Math.max(0, (data.limit || DAILY_LIMIT_DEFAULT) - next) };
  });
}

export async function readMailQuota({ db, now = new Date() } = {}) {
  const day = formatLocalDay(now);
  const snap = await getDb(db).collection('opsState').doc('mailQuota').get();
  const data = snap.exists ? (snap.data() || {}) : {};
  const limit = Number(data.limit || DAILY_LIMIT_DEFAULT);
  const sent = data.day === day ? Number(data.sent || 0) : 0;
  return { day, sent, limit, remaining: Math.max(0, limit - sent) };
}

/**
 * Sends mail through the configured transactional provider:
 * resend | brevo | sendinblue | sendgrid | mailgun (with multi-attachment!) | postmark.
 */
export async function sendViaProvider(opts = {}, cfg = {}, { fetchImpl = globalThis.fetch } = {}) {
  const provider = String(cfg.provider || '').toLowerCase().trim();
  const apiKey = String(cfg.apiKey || '').trim();
  const from = String(cfg.from || '').trim();
  const fromName = String(cfg.fromName || 'Lyricalmyrical Inventory').trim();
  const replyTo = opts.replyTo || cfg.replyTo || '';
  const attachments = Array.isArray(opts.attachments) ? opts.attachments.filter((a) => a?.filename && a?.base64) : [];

  if (!provider || !apiKey || !from) {
    throw new Error('No transactional mail provider configured');
  }

  let res;
  if (provider === 'resend') {
    const body = {
      from: fromName ? `${fromName} <${from}>` : from,
      to: [opts.to],
      subject: opts.subject,
      text: opts.body,
    };
    if (opts.htmlBody) body.html = opts.htmlBody;
    if (replyTo) body.reply_to = replyTo;
    if (attachments.length) {
      body.attachments = attachments.map((a) => ({ content: a.base64, filename: a.filename }));
    }
    res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } else if (provider === 'brevo' || provider === 'sendinblue') {
    const body = {
      sender: { name: fromName, email: from },
      to: [{ email: opts.to }],
      subject: opts.subject,
      textContent: opts.body,
    };
    if (opts.htmlBody) body.htmlContent = opts.htmlBody;
    if (replyTo) body.replyTo = { email: replyTo };
    if (attachments.length) {
      body.attachment = attachments.map((a) => ({ content: a.base64, name: a.filename }));
    }
    res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } else if (provider === 'sendgrid') {
    const content = [{ type: 'text/plain', value: opts.body }];
    if (opts.htmlBody) content.push({ type: 'text/html', value: opts.htmlBody });
    const body = {
      personalizations: [{ to: [{ email: opts.to }] }],
      from: { email: from, name: fromName },
      subject: opts.subject,
      content,
    };
    if (replyTo) body.reply_to = { email: replyTo };
    if (attachments.length) {
      body.attachments = attachments.map((a) => ({
        content: a.base64,
        filename: a.filename,
        type: a.mimeType || 'application/octet-stream',
        disposition: 'attachment',
      }));
    }
    res = await fetchImpl('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } else if (provider === 'mailgun') {
    const domain = String(cfg.domain || '').trim();
    if (!domain) throw new Error('Mailgun requires MAIL_DOMAIN in Cloud Config');
    const host = String(cfg.region || '').toLowerCase() === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
    const form = new FormData();
    form.append('from', fromName ? `${fromName} <${from}>` : from);
    form.append('to', opts.to);
    form.append('subject', opts.subject);
    form.append('text', opts.body);
    if (opts.htmlBody) form.append('html', opts.htmlBody);
    if (replyTo) form.append('h:Reply-To', replyTo);
    // Node FormData supports multiple attachments cleanly (improvement over Apps Script!)
    for (const a of attachments) {
      const blob = new Blob([Buffer.from(a.base64, 'base64')], { type: a.mimeType || 'application/octet-stream' });
      form.append('attachment', blob, a.filename);
    }
    res = await fetchImpl(`https://${host}/v3/${encodeURIComponent(domain)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}` },
      body: form,
    });
  } else if (provider === 'postmark') {
    const body = {
      From: fromName ? `${fromName} <${from}>` : from,
      To: opts.to,
      Subject: opts.subject,
      TextBody: opts.body,
      MessageStream: 'outbound',
    };
    if (opts.htmlBody) body.HtmlBody = opts.htmlBody;
    if (replyTo) body.ReplyTo = replyTo;
    if (attachments.length) {
      body.Attachments = attachments.map((a) => ({
        Name: a.filename,
        Content: a.base64,
        ContentType: a.mimeType || 'application/octet-stream',
      }));
    }
    res = await fetchImpl('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        'X-Postmark-Server-Token': apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } else {
    throw new Error(`Unsupported mail provider: ${provider}`);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${provider} send failed (${res.status}): ${errText.slice(0, 500)}`);
  }
  return { provider };
}

/**
 * Sends a message via Gmail REST API (preserving threading, verified aliases,
 * and UTF-8 headers) and returns `{ threadId, id, provider: 'gmail' }`.
 */
export async function sendViaGmailApi(opts = {}, { accessToken, fetchImpl = globalThis.fetch, db } = {}) {
  if (!accessToken) throw new Error('Google account is not connected for Gmail sending.');
  let inReplyTo = opts.inReplyTo || '';
  let references = opts.references || '';
  let subject = opts.subject || '';
  let threadId = opts.threadId || '';

  if (threadId && !inReplyTo) {
    const tRes = await fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (tRes.ok) {
      const thread = await tRes.json();
      const msgs = thread.messages || [];
      const last = msgs[msgs.length - 1];
      const hdr = (name) =>
        last?.payload?.headers?.find((h) => String(h.name).toLowerCase() === name.toLowerCase())?.value || '';
      inReplyTo = hdr('Message-ID');
      const prevRefs = hdr('References');
      references = [prevRefs, inReplyTo].filter(Boolean).join(' ').trim();
      if (!subject) {
        const origSub = hdr('Subject');
        subject = /^re:/i.test(origSub) ? origSub : `Re: ${origSub}`;
      }
    } else {
      threadId = '';
    }
  }

  const raw = toBase64Url(buildMimeMessage({ ...opts, subject, inReplyTo, references }));
  const body = { raw };
  if (threadId) body.threadId = threadId;

  const res = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Gmail send failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const sent = await res.json();
  if (db !== null) {
    await recordMailSent(1, { db }).catch(() => {});
  }
  return { id: sent.id, threadId: sent.threadId || threadId, provider: 'gmail' };
}
