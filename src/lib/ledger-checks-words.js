// What the checks on costs share: shop names, days, and how an amount is said.
import { roundCents } from './money.js';
import { isSubscriptionLine } from './subscription-receipts.js';

export const str = (v) => (v == null ? '' : String(v)).trim();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
export const upper = (v) => str(v).toUpperCase();

export const DAY_MS = 86400000;
/** Days apart two copies of one cost can sit: a bank posts a few days after the receipt. */
export const DOUBLE_WINDOW_DAYS = 7;
/** Scores at or above these raise a finding. */
export const SURE = 0.8;
export const LOOK = 0.62;

/** Sales-tax rates a receipt total and a pre-tax entry of the same cost differ by (Canada and common US). */
export const TAX_RATES = [0.05, 0.06, 0.07, 0.08, 0.09, 0.11, 0.12, 0.13, 0.14, 0.14975, 0.15];

// Words in shop names and bank lines that say nothing about which shop it was.
const NOISE = new Set([
  'inc', 'ltd', 'llc', 'corp', 'co', 'com', 'www', 'net', 'org', 'ca', 'us', 'the', 'and',
  'pos', 'purchase', 'payment', 'visa', 'debit', 'credit', 'card', 'interac', 'online',
  'order', 'receipt', 'recurring', 'sq', 'paypal', 'mktp', 'fpos', 'opos', 'tst', 'pmt',
  'bill', 'charge', 'subscription', 'monthly', 'annual', 'plan', 'for', 'from', 'with',
]);
const ALIASES = { amzn: 'amazon', 'amazoncom': 'amazon', fb: 'facebook', goog: 'google' };

/** A shop's name as comparable words: "SQ *CANVA.COM 8443" → ["canva"]. */
export function vendorTokens(text) {
  const cleaned = str(text)
    .replace(/\s*\(Recurring\)\s*$/i, '')
    .toLowerCase()
    .replace(/\.(com|ca|net|org|io|co)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ');
  const out = [];
  for (const raw of cleaned.split(' ')) {
    if (!raw || raw.length < 2 || /\d/.test(raw)) continue;
    const w = ALIASES[raw] || raw;
    if (NOISE.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

/** The words that name an expense's shop: its vendor when it has one, else its description. */
export function nameTokens(e) {
  const v = vendorTokens(e.vendor);
  return v.length ? v : vendorTokens(e.desc);
}

// First words too common to name a shop on their own ("Canada Post" and
// "Canada Computers" are two shops).
const SHARED_FIRST = new Set([
  'canada', 'canadian', 'american', 'best', 'new', 'north', 'city', 'big', 'first', 'royal',
  'national', 'international', 'general', 'united', 'great', 'global', 'my', 'apple', 'google',
]);

/**
 * One key per shop, for grouping a shop's history: its first word ("uline"
 * for "Uline mailers" and "Uline tape"), or its first two when the first is
 * too common to tell shops apart.
 */
export function vendorKey(e) {
  const t = nameTokens(e);
  if (!t.length) return '';
  return t[0].length >= 4 && !SHARED_FIRST.has(t[0]) ? t[0] : t.slice(0, 2).join(' ');
}

/** How alike two shop names are, 0..1. */
export function nameSimilarity(a, b) {
  const A = Array.isArray(a) ? a : vendorTokens(a);
  const B = Array.isArray(b) ? b : vendorTokens(b);
  if (!A.length || !B.length) return 0;
  const setB = new Set(B);
  const shared = A.filter(w => setB.has(w)).length;
  if (!shared) {
    // "canva" against "canvapro": one name starting the other counts as close.
    const a0 = A[0], b0 = B[0];
    if (a0.length >= 4 && b0.length >= 4 && (a0.startsWith(b0) || b0.startsWith(a0))) return 0.7;
    return 0;
  }
  const union = new Set([...A, ...B]).size;
  const jaccard = shared / union;
  // Every word of the shorter name inside the longer one ("canva" in "canva pro design").
  const contained = shared === Math.min(A.length, B.length) ? 0.75 : 0;
  // The same first word is the strongest single sign it is the same shop.
  const lead = A[0] === B[0] && A[0].length >= 3 ? 0.7 : 0;
  return Math.max(jaccard, contained, lead);
}

export function dayNumber(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(ymd));
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const back = new Date(t);
  // 2026-02-31 is not a day.
  if (back.getUTCMonth() !== +m[2] - 1) return NaN;
  return Math.round(t / DAY_MS);
}

export function ymdOf(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** When a row was typed in, from the timestamp most rows use as their id; NaN when unknown. */
export function enteredDay(e) {
  const id = Number(e.id);
  if (!Number.isFinite(id) || id < 1.4e12 || id > 4.1e12) return NaN;
  const d = new Date(id);
  // The local day the person saw, not the UTC one.
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

/** Where a row came from, in the owner's words. */
export function sourceOf(e) {
  if (isSubscriptionLine(e)) return 'subscription';
  if (str(e.bankLine)) return 'bank';
  if (str(e.emailMsgId) || str(e.ref).startsWith('receipt-email:')) return 'email';
  if (str(e.shipmentId) || /^(shippo|cp|canadapost|chitchats|label)[:-]/i.test(str(e.ref))) return 'label';
  if (str(e.ref).startsWith('stripe-fees')) return 'stripe-fees';
  return 'typed';
}

export const SOURCE_WORDS = {
  subscription: 'a subscription charge',
  bank: 'a bank charge',
  email: 'an emailed receipt',
  label: 'a shipping label',
  'stripe-fees': 'the Stripe fees line',
  typed: 'entered by hand',
};

export function money(amount, currency) {
  return `${upper(currency) || ''} ${Number(amount).toFixed(2)}`.trim();
}

export function plainDate(ymd) {
  const d = dayNumber(ymd);
  if (!Number.isFinite(d)) return str(ymd) || 'no date';
  return new Date(d * DAY_MS).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** The amount and currency the cost was charged in (a converted row keeps its original). */
export function charged(e, fallbackCur) {
  const amount = num(e.origAmount ?? e.amount);
  const currency = upper(e.origCurrency || e.currency || fallbackCur);
  return { amount, currency };
}

/** The money as the books count it, in the base currency where a converted figure exists. */
export function baseOf(e) {
  const b = num(e.baseAmount);
  return Number.isFinite(b) ? b : NaN;
}

export function rowRef(e) {
  return {
    scope: e._scope,
    bookId: e._bookId || null,
    id: e.id,
    desc: str(e.desc),
    date: str(e.date),
    amount: roundCents(Number(e.amount) || 0),
    currency: upper(e.currency || e._cur),
    category: e._cat,
    source: sourceOf(e),
  };
}

/** Pair id: the same two rows always give the same id, whichever was found first. */
export function pairId(a, b) {
  const k = (e) => `${e._scope}:${e._bookId || ''}:${e.id}`;
  return `ledger-double:${[k(a), k(b)].sort().join('|')}`;
}

export function rowId(kind, e) {
  return `ledger-${kind}:${e._scope}:${e._bookId || ''}:${e.id}`;
}

/** The shop a finding is about, so "never flag this shop for this" can be remembered. */
export function shopOf(e) {
  const key = vendorKey(e);
  return key ? { key, name: str(e.vendor) || str(e.desc) || key } : null;
}

export function median(list) {
  const s = [...list].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
/** How far back the habit checks look: last year's books are filed, this year's are still open. */
export const HABIT_DAYS = 365;

/** The cost in the home currency, or NaN when it has no home-currency value yet. */
export function inBase(e, base) {
  const b = baseOf(e);
  if (Number.isFinite(b)) return b;
  const cur = upper(e.currency || e._cur || base);
  return cur === upper(base) ? num(e.amount) : NaN;
}

/** The rows a habit check may look at: real costs, dated, in the last year, not posted by a subscription. */
export function habitRows(expenses, today, base) {
  const now = dayNumber(today);
  return expenses
    .filter(e => !e.amountUnknown && Number(e.amount) > 0 && !isSubscriptionLine(e))
    .map(e => ({ e, day: dayNumber(e.date), value: inBase(e, base), key: vendorKey(e) }))
    .filter(o => Number.isFinite(o.day) && Number.isFinite(o.value) && (!Number.isFinite(now) || (o.day <= now + 3 && now - o.day <= HABIT_DAYS)));
}

/** The value `share` of the way up a sorted list (0.9 = bigger than nine in ten). */
export function quantile(sorted, share) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}
