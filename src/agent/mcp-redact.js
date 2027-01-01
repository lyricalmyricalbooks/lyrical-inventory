// What an outside AI helper may see: names, keys and contact details are taken out first.

// Invisible Unicode / bidi controls stripped from all external text.
const INVISIBLE_RE =
  /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

// Top-level or nested object keys that must never leave the app.
const REDACT_KEY_RE =
  /^(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|service[_-]?key|master[_-]?key|license[_-]?key|(?:stripe|shippo|gemini|google|client|webhook|auth|oauth|session|bearer|refresh|id|canadapost|chitchats|sheet|gmail)[_-]?(?:key|token|secret)|.*(?:apikey|password|passwd|credential|privatekey|authorization|authheader|bearer|cookie|oauth|webhooksecret)|token|tokens|secret|secrets|auth|credentials|apikeys|env|firebaseconfig|mailbox|inbox|rawemails|emailmessages|sessions|email|emails|.*email|mailto|replyto|cc|bcc|phone|phones|.*phone|tel|telephone|mobile|fax|address|addresses|.*address\d*|street\d*|apt|suite|postal|postalcode|zip|zipcode|.*postal|.*zip|body|.*body|raw|rawmessage|rawpayload|rawheaders|html|snippet|emailmsgid|gmailmsgid|receipt|receipturl|receiptcloudurl|receiptdata|receiptfiles|cardnumber|accountnumber|routingnumber|iban|ssn|sin|taxid)$/i;

export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EMAIL_VALUE_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const STRIPE_KEY_RE = /\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g;
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const PREFIXED_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr|shippo_live|shippo_test)_[A-Za-z0-9_]{8,}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;
// Requires separator grouping so ISBNs (9780143127741 / 978-0-14-312774-1) and
// ISO dates (2026-12-20) are preserved while phone numbers are redacted.
const PHONE_VALUE_RE = /(?<!\d)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;

export function scrubString(value) {
  return String(value)
    .replace(INVISIBLE_RE, '')
    .replace(BEARER_VALUE_RE, 'Bearer [redacted-token]')
    .replace(STRIPE_KEY_RE, '[redacted-key]')
    .replace(GOOGLE_KEY_RE, '[redacted-key]')
    .replace(PREFIXED_TOKEN_RE, '[redacted-key]')
    .replace(JWT_RE, '[redacted-token]')
    .replace(AWS_KEY_RE, '[redacted-key]')
    .replace(EMAIL_VALUE_RE, '[redacted-email]')
    .replace(PHONE_VALUE_RE, '[redacted-phone]');
}

function shouldRedactKey(key) {
  if (PROTOTYPE_KEYS.has(key)) return true;
  if (REDACT_KEY_RE.test(key)) return true;
  return false;
}

export function redactDeep(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const kind = typeof value;
  if (kind === 'string') return scrubString(value);
  if (kind === 'number' || kind === 'boolean') return value;
  if (kind !== 'object') return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const cleaned = redactDeep(item, seen);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }

  const out = {};
  const hasReceiptMaterial =
    Object.prototype.hasOwnProperty.call(value, 'receipt') ||
    Object.prototype.hasOwnProperty.call(value, 'receiptCloudAt') ||
    Object.prototype.hasOwnProperty.call(value, 'receiptFiles');
  const receiptPresent =
    Boolean(value.receipt) ||
    Boolean(value.receiptCloudAt) ||
    (Array.isArray(value.receiptFiles) && value.receiptFiles.length > 0);

  for (const [k, v] of Object.entries(value)) {
    if (shouldRedactKey(k)) continue;
    const cleaned = redactDeep(v, seen);
    if (cleaned !== undefined) out[k] = cleaned;
  }

  if (hasReceiptMaterial && !Object.prototype.hasOwnProperty.call(out, 'hasReceipt')) {
    out.hasReceipt = receiptPresent;
  }
  return out;
}

/**
 * Produces a deep redacted copy of a shop backup snapshot suitable for external
 * MCP reads and offline validation. Strips secrets, tokens, API keys, raw
 * emails/phones/addresses, mailbox bodies, and inline PII/token patterns.
 */
export function redactSnapshotForMcp(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { books: {}, states: {}, taxCenter: { businessExpenses: [], tripBudgets: {} }, mcpRedacted: true };
  }
  const redacted = redactDeep(snapshot);
  return {
    ...redacted,
    mcpRedacted: true,
  };
}
