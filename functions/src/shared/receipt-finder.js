// Pure receipt discovery and review rules. Missing evidence stays missing.
import { roundCents } from './money.js';
import { scanDateConcern } from './receipt-scan-checks.js';
import { gstFromTaxLines } from './receipt-gst.js';
import { localDay } from './calendar-day.js';
import { receiptWarnings, craRecordGaps, isSpotCheck } from './receipt-signals.js';

// What the finder looks for when the keyword box is empty. Matching "order",
// "tax", "payment" or "shipping" anywhere in an email found about 200
// conversations a month in the publisher's real mailbox — notifications about
// this very app, promotions, their own sent invoices — and a genuine receipt
// four weeks back sat past the 100th of them, out of reach of a 25-email page.
// Gmail's own Purchases sorting, receipt-shaped subject lines and PDF invoices
// found 17, with every receipt among them on the first page.
export const RECEIPT_QUERY = '(category:purchases OR subject:(receipt OR invoice OR bill OR statement OR "order confirmation" OR "payment confirmation" OR "payment received") OR (has:attachment filename:pdf (invoice OR receipt)))';

// Never an expense, whatever the search: the publisher's own mail (the invoices
// they send customers came back as expenses to dismiss), GitHub notifications
// about this app — full of the words receipt and invoice — and the shop's own
// "You've received a new order!" sale alerts.
export const RECEIPT_NOISE = '-from:me -from:notifications@github.com -subject:"received a new order"';
export const RECEIPT_STATUSES = ['all', 'ready', 'review', 'duplicate', 'queued', 'imported', 'ignored'];

// Each narrowing chip adds its own words. Turning on both used to keep only the
// shipping one, silently; now either kind of email is found.
const CATEGORY_TERMS = { invoices: ['invoice', 'bill'], shipping: ['shipping', 'postage', 'courier', 'freight', 'label'] };

export function receiptQuery({ query = '', after = '', before = '', sender = '', attachments = false, category = '', categories = [] } = {}) {
  const quote = value => '"' + String(value).replace(/["\\\r\n]/g, ' ') + '"';
  const parts = [query.trim() || RECEIPT_QUERY, RECEIPT_NOISE, '-in:trash', '-in:spam'];
  if (after) parts.push('after:' + after.replaceAll('-', '/'));
  // Gmail's before operator is exclusive. The date picker is inclusive.
  if (before) {
    const date = new Date(before + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + 1);
    if (Number.isFinite(date.getTime())) parts.push('before:' + date.toISOString().slice(0, 10).replaceAll('-', '/'));
  }
  if (sender.trim()) parts.push('from:' + quote(sender.trim()));
  if (attachments) parts.push('has:attachment (filename:pdf OR filename:jpg OR filename:jpeg OR filename:png OR filename:webp)');
  const terms = [...new Set([category, ...categories])].flatMap(key => CATEGORY_TERMS[key] || []);
  if (terms.length) parts.push('(' + terms.join(' OR ') + ')');
  return parts.join(' ');
}

// A receipt always names an amount, in its text or in an attached PDF or photo.
// An email with neither — a shipping-status ping, a newsletter, a password
// reset that happens to say "order" — cannot be a receipt, so it is set aside
// without spending an AI read on it. Matches a currency mark or code beside a
// number, or a money word followed by a two-decimal figure.
//
// Every part is anchored on a single character or bounded in length. This runs
// on whatever text anyone mails the publisher, and an open-ended run such as
// `\d[\d,.]*` before the currency mark made one long line of digits cost the
// square of its length — 40,000 digits held the scan for seconds.
const AMOUNT_IN_TEXT = new RegExp([
  String.raw`(?:[$€£¥₹]|\b(?:CAD|USD|EUR|GBP|AUD|NZD|CHF|JPY|MXN|INR)\b)\s?-?\d`,
  // "12,50 $" is how French-Canadian receipts write it. Only the digit right
  // before the mark matters for a yes/no answer.
  String.raw`\d\s?(?:[$€£]|\b(?:CAD|USD|EUR|GBP|AUD|NZD|CHF|SEK|NOK|DKK)\b)`,
  String.raw`\b(?:total|subtotal|amount|paid|charged|balance|due)\b[^\n\d]{0,40}\d[\d,.]{0,15}[.,]\d{2}\b`,
].join('|'), 'i');

// A small picture that is not marked inline is still almost always a logo or a
// social-media icon; a photographed receipt is far bigger. Such pictures stay
// with the email for the record but are never sent to the AI to look at.
export const MIN_RECEIPT_IMAGE_BYTES = 15 * 1024;

export function receiptFileForAi(file) {
  if (!file) return false;
  if (String(file.mime || '').startsWith('image/') && file.size > 0 && file.size < MIN_RECEIPT_IMAGE_BYTES) return false;
  return true;
}

// Delivery pings, review requests and account mail often repeat the order
// total, so the amount check alone lets them through — and the AI then rightly
// finds no receipt in them, after being paid to read them. The real receipt for
// the same order arrives as its own email. Bounded phrases only, run on the
// subject line alone.
const NOT_A_RECEIPT_SUBJECT = /\b(?:has shipped|have shipped|is on (?:its|the) way|out for delivery|was delivered|has been delivered|delivery update|shipment update|tracking (?:number|update)|rate your|review your|how did we do|tell us what you think|verify your|reset your password|password reset|security alert|sign-?in attempt)\b/i;

// Why an email is not worth an AI read, or '' when it is. A receipt always
// names an amount, in its text or in an attached PDF or photo.
export function receiptSkipReason(email) {
  const files = (email?.fileParts || []).filter(receiptFileForAi);
  if (files.length) return '';
  if (NOT_A_RECEIPT_SUBJECT.test(String(email?.subject || '').slice(0, 300))) return 'notification';
  return AMOUNT_IN_TEXT.test(`${email?.subject || ''}\n${email?.body || ''}`) ? '' : 'no-amount';
}

export function receiptWorthReading(email) {
  return !receiptSkipReason(email);
}

export function receiptMoney(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && Number.isSafeInteger(Math.round(value * 100)) ? roundCents(value) : null;
  // Both 1,234.56 and 1.234,56 occur in the same mailbox. Reject ambiguity.
  let text = String(value).trim().replace(/[\s\u00a0]/g, '').replace(/^(?:CA\$|US\$|MX\$|[$€£])/, '');
  if (/^-?\d{1,3}(,\d{3})+\.\d{1,2}$/.test(text)) text = text.replaceAll(',', '');
  else if (/^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(text)) text = text.replaceAll('.', '').replace(',', '.');
  else if (/^-?\d+,\d{1,2}$/.test(text)) text = text.replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  const valueNumber = Number(text);
  return Number.isSafeInteger(Math.round(valueNumber * 100)) ? roundCents(valueNumber) : null;
}

export function receiptDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const date = new Date(text + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : '';
}

// The shop's name as the email's sender shows it: the display name in
// `"Amazon.ca" <auto-confirm@amazon.ca>`, or else the address's domain
// ("Shopify" from billing@shopify.com). Robot names such as "noreply" and
// mail-service domains are not a shop's name, so they give ''.
const ROBOT_SENDER = /^(?:no-?reply|do-?not-?reply|notifications?|billing|receipts?|invoices?|orders?|support|info|mailer-daemon)$/i;
const MAIL_SERVICE = /^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail)$/i;
export function emailSenderName(from) {
  const text = String(from || '').trim();
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/.exec(text);
  const name = (match ? match[1] : '').trim();
  if (name && !/@/.test(name) && !ROBOT_SENDER.test(name.replace(/\s+/g, ''))) return name.slice(0, 250);
  const address = (match ? match[2] : text).trim();
  const labels = (address.split('@')[1] || '').toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2) return '';
  // The registrable part: "mail.squareup.com" → "squareup", "amazon.co.uk" → "amazon".
  const base = labels.length > 2 && /^(?:co|com|org|net|ac|gov)$/.test(labels[labels.length - 2]) ? labels[labels.length - 3] : labels[labels.length - 2];
  if (!base || MAIL_SERVICE.test(base) || ROBOT_SENDER.test(base)) return '';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// The local day an email was sent, from its Date header; '' when unreadable.
export function emailDay(dateHeader) {
  const text = String(dateHeader || '').trim();
  if (!text) return '';
  const when = new Date(text);
  return Number.isFinite(when.getTime()) ? localDay(when) : '';
}

export function normalizeFoundReceipt(raw, source, index = 0) {
  const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
    ? Math.max(0, Math.min(1, raw.confidence)) : 0;
  /** @type {Record<string, any>} */
  const draft = {
    id: `${source.account}:${source.id}:${index}`, messageId: source.id, account: source.account,
    vendor: String(raw.vendor || '').slice(0, 250), description: String(raw.description || '').slice(0, 1000),
    reference: String(raw.reference || '').slice(0, 200), date: receiptDate(raw.date), dueDate: receiptDate(raw.dueDate),
    currency: /^[A-Z]{3}$/.test(String(raw.currency || '').toUpperCase()) ? String(raw.currency).toUpperCase() : '',
    amount: receiptMoney(raw.amount), subtotal: receiptMoney(raw.subtotal), tax: receiptMoney(raw.tax), shipping: receiptMoney(raw.shipping),
    category: String(raw.category || 'Other'), confidence,
    paymentStatus: ['paid', 'unpaid', 'unknown', 'refunded'].includes(raw.paymentStatus) ? raw.paymentStatus : 'unknown',
    documentType: String(raw.documentType || 'unknown'), sourceSnippet: String(raw.sourceSnippet || '').slice(0, 500),
    lineItems: (Array.isArray(raw.lineItems) ? raw.lineItems : []).slice(0, 100).map(item => ({
      description: String(item.description || '').slice(0, 500),
      quantity: typeof item.quantity === 'number' && Number.isFinite(item.quantity) ? item.quantity : null,
      unitPrice: receiptMoney(item.unitPrice), amount: receiptMoney(item.amount),
    })),
    attachmentIds: (source.fileParts || []).map(file => file.attachmentId || file.partId),
    attachments: (source.fileParts || []).map(file => ({ name: file.name || '', mime: file.mime || '', attachmentId: file.attachmentId || file.partId || '' })),
    supplierTaxNumber: String(raw.supplierTaxNumber || '').slice(0, 40),
    taxLines: (Array.isArray(raw.taxLines) ? raw.taxLines : []).slice(0, 6).map(line => ({
      name: String(line?.name || '').slice(0, 20),
      rate: typeof line?.rate === 'number' && Number.isFinite(line.rate) ? line.rate : null,
      amount: receiptMoney(line?.amount),
    })),
    from: String(source.from || '').slice(0, 300),
    // Downloaded from a "view your receipt" link rather than read in the email.
    ...(/^https:\/\//i.test(String(raw.fromLink || '')) ? { receiptLink: String(raw.fromLink).slice(0, 600) } : {}),
    reviewed: false, selected: confidence >= 0.85, status: 'draft', error: '', updatedAt: Date.now(),
  };
  // About one in fifty is held for a look, to measure how often the reader is right.
  if (isSpotCheck(draft.id)) draft.spotCheck = true;
  return checkAgainstMarkup(fillFromEmail(draft, source), source.markup);
}

// The order details a store embeds in its email are a second reading of the
// same receipt. A missing order number is taken from them; a total that
// disagrees with what the AI read holds the receipt for a look.
function checkAgainstMarkup(draft, markup) {
  if (!markup || typeof markup !== 'object') return draft;
  if (!draft.reference && markup.reference) {
    draft.reference = String(markup.reference).slice(0, 200);
    draft.filledFromEmail = [...(draft.filledFromEmail || []), 'reference'];
    draft.selected = false;
  }
  const marked = receiptMoney(markup.amount);
  if (marked !== null && draft.amount !== null && Math.round(marked * 100) !== Math.round(draft.amount * 100)
    && (!markup.currency || !draft.currency || markup.currency === draft.currency)) {
    draft.markupTotal = marked;
    draft.selected = false;
  }
  return draft;
}

// Reasons a receipt waits for a person even though nothing blocks filing it.
export function receiptReviewReasons(draft) {
  const reasons = [...receiptWarnings(draft)];
  if (typeof draft.markupTotal === 'number') reasons.push(`The store's own order details say the total is ${draft.markupTotal.toFixed(2)}`);
  for (const gap of craRecordGaps(draft)) if (gap.review) reasons.push(gap.text);
  if (draft.spotCheck) reasons.push('Spot check: one in fifty receipts is held for a look, to measure how often the reader gets it right');
  return reasons;
}

// A receipt the reader could not find a vendor or date in would sit in
// "Needs you" until typed in by hand, though the email itself almost always
// says who sent it and when. Those gaps are filled from the email, and named
// in `filledFromEmail` so the receipt is shown for a check rather than filed
// unseen — an invoice can be dated before the day it was mailed.
function fillFromEmail(draft, source) {
  const filled = [];
  if (!draft.vendor.trim()) {
    const vendor = emailSenderName(source.from);
    if (vendor) { draft.vendor = vendor; filled.push('vendor'); }
  }
  if (!draft.date) {
    const day = emailDay(source.date);
    if (day) { draft.date = day; filled.push('date'); }
  }
  if (filled.length) { draft.filledFromEmail = filled; draft.selected = false; }
  return draft;
}

export function receiptProblems(draft) {
  const problems = [];
  if (!draft.vendor?.trim()) problems.push('Vendor is missing');
  if (!receiptDate(draft.date)) problems.push('Invoice date is missing or invalid');
  else if (scanDateConcern(draft.date, localDay())?.kind === 'future') problems.push('Invoice date is in the future — check the day, month and year');
  if (!/^[A-Z]{3}$/.test(draft.currency || '')) problems.push('Choose the currency');
  if (receiptMoney(draft.amount) === null || draft.amount === 0) problems.push('Enter the total');
  if (draft.dueDate && !receiptDate(draft.dueDate)) problems.push('Due date is invalid');
  if ([draft.subtotal, draft.tax, draft.shipping].every(v => typeof v === 'number' && Number.isFinite(v)) && draft.amount !== null) {
    const expected = Math.round(draft.subtotal * 100) + Math.round(draft.tax * 100) + Math.round(draft.shipping * 100);
    if (Math.abs(expected - Math.round(draft.amount * 100)) > 1) problems.push('Subtotal, tax and shipping do not match the total');
  }
  return problems;
}

const normalizedVendor = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function receiptDuplicate(draft, expenses) {
  return expenses.find(expense => {
    if (expense.receiptImportId === draft.id) return true;
    const sameAccount = !expense.emailAccount || expense.emailAccount === draft.account;
    const sameMessage = sameAccount && expense.emailMsgId === draft.messageId;
    // A message can contain several invoices. Never dedupe solely by message.
    const reference = String(expense.ref || expense.reference || '').trim().toLowerCase();
    const sameReference = draft.reference && reference === draft.reference.trim().toLowerCase();
    if (draft.reference && reference && reference !== 'email-import' && !sameReference) return false;
    // Two different emails with the same vendor, amount and day and no invoice
    // number to tell them apart are as likely two purchases (two identical
    // postage fees, two seats) as one receipt sent twice. Treating them as one
    // silently drops a real expense, so only a matching reference, the very same
    // message, or a hand-entered expense counts as the same receipt.
    const hasNoInvoiceRef = !draft.reference && (!reference || reference === 'email-import' || reference.startsWith('receipt-email:'));
    const fromOtherEmail = !!expense.emailMsgId && !sameMessage;
    if (hasNoInvoiceRef && fromOtherEmail) return false;
    const sameVendor = normalizedVendor(draft.vendor) && normalizedVendor(expense.vendor) === normalizedVendor(draft.vendor);
    const sameMoney = receiptMoney(expense.amount) !== null && receiptMoney(expense.amount) === receiptMoney(draft.amount)
      && expense.currency === draft.currency;
    const attachmentOverlap = sameMessage && (expense.emailAttachmentIds || []).some(id => draft.attachmentIds.includes(id));
    return (sameReference && (sameVendor || sameMessage))
      || (sameMoney && draft.date && expense.date === draft.date && (sameVendor || sameMessage || attachmentOverlap));
  }) || null;
}

export function receiptReviewStatus(draft, expenses = []) {
  if (['imported', 'queued', 'ignored'].includes(draft.status)) return draft.status;
  // "Not a duplicate", once said, is remembered for this receipt.
  if (!draft.notDuplicate && receiptDuplicate(draft, expenses)) return 'duplicate';
  if (receiptProblems(draft).length) return 'review';
  if (!draft.reviewed && (draft.confidence < 0.85 || draft.filledFromEmail?.length || receiptReviewReasons(draft).length)) return 'review';
  return 'ready';
}

/** `receiptFiles` is a list of saved files, or `{ bodyRef, attachmentRefs, hasCloud }` naming which is which. */
export function receiptExpense(draft, rate, /** @type {any} */ receiptFiles = []) {
  if (receiptProblems(draft).length) throw new Error(receiptProblems(draft).join('. '));
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('A currency conversion rate is required');
  const structured = receiptFiles && !Array.isArray(receiptFiles) && typeof receiptFiles === 'object';
  const bodyRef = structured ? (receiptFiles.bodyRef || '') : '';
  const attRefs = structured
    ? (Array.isArray(receiptFiles.attachmentRefs) ? receiptFiles.attachmentRefs : [])
    : (Array.isArray(receiptFiles) ? receiptFiles.slice(1) : []);
  const ordered = structured
    ? [...attRefs.filter(Boolean), ...(bodyRef ? [bodyRef] : [])]
    : (Array.isArray(receiptFiles) ? receiptFiles.filter(Boolean) : []);
  const hasCloud = !!(structured && receiptFiles.hasCloud)
    || ordered.some(r => /^https?:\/\//i.test(String(r || '')) && /firebasestorage/i.test(String(r || '')));
  const gst = gstFromTaxLines(draft.taxLines, draft.amount);
  return {
    ...(gst == null ? {} : { gst }),
    id: draft.id, receiptImportId: draft.id, desc: draft.description || draft.vendor, vendor: draft.vendor,
    cat: draft.category, date: draft.date, ref: draft.reference, currency: draft.currency,
    amount: draft.amount, origCurrency: draft.currency, origAmount: draft.amount,
    fxRate: rate, baseAmount: roundCents(draft.amount * rate),
    invoiceDate: draft.date, dueDate: draft.dueDate, subtotal: draft.subtotal, tax: draft.tax, shipping: draft.shipping,
    lineItems: draft.lineItems, paymentStatus: draft.paymentStatus, documentType: draft.documentType,
    emailMsgId: draft.messageId, emailAccount: draft.account, emailAttachmentIds: draft.attachmentIds,
    emailAttachments: (draft.attachments || []).map((file, index) => ({ ...file, downloadUrl: attRefs[index] || '' })),
    emailUrl: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(draft.account)}#all/${encodeURIComponent(draft.messageId)}`,
    // A skipped attachment leaves an empty slot (so the others keep their place
    // in emailAttachments above); it is not a receipt file.
    receipt: ordered[0] || '', receiptFiles: ordered, sourceSnippet: draft.sourceSnippet,
    importedFromEmail: true, importedAt: new Date().toISOString(),
    ...(hasCloud ? { receiptCloudAt: new Date().toISOString() } : {}),
    ...(draft.receiptLink ? { receiptLink: draft.receiptLink } : {}),
  };
}

// Concurrent tabs must not replace each other's outbox. Imported state is
// monotonic (except a receipt added to a cost by hand, which Undo takes back), and otherwise only an actually edited draft gets a new timestamp.
//
// A key merely missing from `incoming` may be one another tab added, so absence
// never removes anything — which also meant a cleared failure or a dropped
// email copy quietly came back from storage on the next save. Removals are
// therefore named explicitly in `incoming.removed`, applied before the incoming
// entries so a key removed and then re-read in the same save keeps its new
// value. A finished read is never un-done by a removal.
export function mergeFinderSnapshot(previous, incoming) {
  const { removed, ...next } = incoming;
  if (!previous) return next;
  const drafts = new Map((previous.drafts || []).map(row => [row.id, row]));
  for (const row of next.drafts || []) {
    const old = drafts.get(row.id);
    if (!old || row.status === 'imported' || ((old.status !== 'imported' || old.joinedTo) && (row.updatedAt || 0) >= (old.updatedAt || 0))) drafts.set(row.id, row);
  }
  const emails = { ...previous.emails };
  for (const key of removed?.emails || []) delete emails[key];
  for (const [key, email] of Object.entries(next.emails || {})) {
    emails[key] = { ...email, savedFiles: { ...emails[key]?.savedFiles, ...email.savedFiles } };
  }
  const scans = { ...previous.scans };
  for (const key of removed?.scans || []) if (!scans[key]?.done) delete scans[key];
  for (const [key, scan] of Object.entries(next.scans || {})) {
    if (!scans[key]?.done || scan.done) scans[key] = scan;
  }
  return { ...previous, ...next, drafts: [...drafts.values()], emails, scans };
}

// The few words on a receipt's row saying why it is waiting, taken from the
// first thing that holds it back. The full list is in the receipt's panel.
/** @type {Array<[RegExp, string]>} */
const WAIT_WORDS = [
  [/GST\/HST/, 'No GST/HST number'],
  [/line items do not add up/i, 'Line items don’t add up'],
  [/order details say the total/i, 'Two different totals'],
  [/subtotal|tax lines|tax is more/i, 'Totals don’t match'],
  [/Vendor is missing/, 'Shop name missing'],
  [/date/i, 'Check the date'],
  [/currency/i, 'Choose the currency'],
  [/Enter the total/, 'Total missing'],
  [/description of what was bought/i, 'No description'],
  [/Spot check/, 'Spot check'],
];
const STATUS_WORDS = { ready: 'Ready', queued: 'Waiting to file', imported: 'Filed', ignored: 'Dismissed', duplicate: 'Same order as another' };

/** {text, tone} for a receipt's row; tone is green, amber, red, blue or gray. */
export function receiptWaitReason(draft, status) {
  if (status === 'duplicate') return { text: STATUS_WORDS.duplicate, tone: 'red' };
  if (status !== 'review') {
    return { text: STATUS_WORDS[status] || 'Ready', tone: status === 'ignored' ? 'gray' : status === 'queued' ? 'amber' : 'green' };
  }
  const first = [...receiptProblems(draft), ...receiptReviewReasons(draft)][0] || '';
  const hit = WAIT_WORDS.find(([pattern]) => pattern.test(first));
  if (hit) return { text: hit[1], tone: hit[1] === 'Choose the currency' ? 'blue' : 'amber' };
  if (draft.filledFromEmail?.length) return { text: 'Check the shop or date', tone: 'amber' };
  if (draft.currency && draft.currency !== 'CAD') return { text: 'Confirm the currency', tone: 'blue' };
  if (typeof draft.confidence === 'number' && draft.confidence < 0.85) return { text: 'Reader wasn’t sure', tone: 'amber' };
  return { text: 'Worth a check', tone: 'amber' };
}
