// ── LEDGER CHECKS ────────────────────────────────────────────────────────
//
// Mistakes in costs that ARE in the books: the same cost entered twice, an
// amount with a slipped decimal, a date in the wrong year, a shop billed in the
// wrong currency, and costs left as "Other" that the owner's own habits say
// belong somewhere. (Costs missing from the books are deduction-gaps.js; costs
// whose wording fights their category are category-fit.js; a receipt filed
// beside the subscription charge it belongs to is findSubscriptionDoubles.
// Each of those keeps its own finding, and nothing here repeats one.)
//
// Every finding is evidence from THIS ledger, never a guess from outside
// knowledge: "you've paid Canva 12.99 six times, this one says 129.90" is a fact
// about the books and is wrong only if the books are. Each finding carries the
// reasons in plain words, so the owner can see why it was raised.
//
// Nothing here changes a figure. It finds; the owner decides (a hand choice
// always wins — see the expense sorting rules). Pure: no DOM, no storage.

import { allCanonicalExpenses } from './expense-categories.js';
import { findExpenseRule } from './expense-rules.js';
import { findSubscriptionDoubles, isSubscriptionLine, hasReceiptProof, priceChangeFrom } from './subscription-receipts.js';
import { expenseMissingReceipt } from './receipt-storage.js';
import { roundCents, getBookCurrencyCode, normalizeCurrencyCode } from './money.js';
import { shopWords } from './bank-match.js';
import { isCashWithdrawal, isEtransferOut, bankSaysTransfer } from './bank-sort.js';
import { repeatSeries } from './bank-recurring.js';
import { amountOnDate, normalizeRecurring } from './recurring.js';

const str = (v) => (v == null ? '' : String(v)).trim();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
const upper = (v) => str(v).toUpperCase();

const DAY_MS = 86400000;
/** Days apart two copies of one cost can sit: a bank posts a few days after the receipt. */
export const DOUBLE_WINDOW_DAYS = 7;
/** Scores at or above these raise a finding. */
const SURE = 0.8;
const LOOK = 0.62;

/** Sales-tax rates a receipt total and a pre-tax entry of the same cost differ by (Canada and common US). */
const TAX_RATES = [0.05, 0.06, 0.07, 0.08, 0.09, 0.11, 0.12, 0.13, 0.14, 0.14975, 0.15];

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
function nameTokens(e) {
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

function dayNumber(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(ymd));
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const back = new Date(t);
  // 2026-02-31 is not a day.
  if (back.getUTCMonth() !== +m[2] - 1) return NaN;
  return Math.round(t / DAY_MS);
}

function ymdOf(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** When a row was typed in, from the timestamp most rows use as their id; NaN when unknown. */
function enteredDay(e) {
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

const SOURCE_WORDS = {
  subscription: 'a subscription charge',
  bank: 'a bank charge',
  email: 'an emailed receipt',
  label: 'a shipping label',
  'stripe-fees': 'the Stripe fees line',
  typed: 'entered by hand',
};

function money(amount, currency) {
  return `${upper(currency) || ''} ${Number(amount).toFixed(2)}`.trim();
}

function plainDate(ymd) {
  const d = dayNumber(ymd);
  if (!Number.isFinite(d)) return str(ymd) || 'no date';
  return new Date(d * DAY_MS).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** The amount and currency the cost was charged in (a converted row keeps its original). */
function charged(e, fallbackCur) {
  const amount = num(e.origAmount ?? e.amount);
  const currency = upper(e.origCurrency || e.currency || fallbackCur);
  return { amount, currency };
}

/** The money as the books count it, in the base currency where a converted figure exists. */
function baseOf(e) {
  const b = num(e.baseAmount);
  return Number.isFinite(b) ? b : NaN;
}

function rowRef(e) {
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

/** How sure the two amounts are one payment, 0..1, with the reason. */
function amountMatch(a, b) {
  const A = charged(a, a._cur), B = charged(b, b._cur);
  if (!(A.amount > 0) || !(B.amount > 0)) return { score: 0 };
  if (A.currency === B.currency) {
    const cents = Math.abs(Math.round(A.amount * 100) - Math.round(B.amount * 100));
    if (cents === 0) return { score: 1, reason: `same amount (${money(A.amount, A.currency)})` };
    const hi = Math.max(A.amount, B.amount), lo = Math.min(A.amount, B.amount);
    for (const rate of TAX_RATES) {
      if (Math.abs(lo * (1 + rate) - hi) <= 0.02) {
        return { score: 0.8, reason: `${money(hi, A.currency)} is ${money(lo, A.currency)} plus ${+(rate * 100).toFixed(3)}% tax` };
      }
    }
    // A shipping label the app recorded and the card charge that paid it: the
    // card adds its foreign-transaction fee (Shippo and Chit Chats bill in US$).
    const pair = [sourceOf(a), sourceOf(b)];
    if (pair.includes('bank') && pair.includes('label')) {
      const fee = (hi - lo) / lo;
      const bankHigher = (sourceOf(a) === 'bank' ? A.amount : B.amount) === hi;
      if (bankHigher && fee >= 0.01 && fee <= 0.04) {
        return { score: 0.85, reason: `${money(hi, A.currency)} is ${money(lo, A.currency)} plus the card's foreign-transaction fee (${(fee * 100).toFixed(1)}%)` };
      }
    }
    if (cents <= Math.max(50, Math.round(hi * 100 * 0.01))) {
      return { score: 0.6, reason: `nearly the same amount (${money(A.amount, A.currency)} and ${money(B.amount, B.currency)})` };
    }
    return { score: 0 };
  }
  const x = baseOf(a), y = baseOf(b);
  if (x > 0 && y > 0 && Math.abs(x - y) / Math.max(x, y) <= 0.03) {
    return { score: 0.6, reason: `the same amount once converted (${money(A.amount, A.currency)} and ${money(B.amount, B.currency)})` };
  }
  return { score: 0 };
}

/**
 * Two rows that came from the same saved source are the same cost, whatever
 * else differs. A source only proves that when it is unique to those two rows:
 * a shared marker (every subscription line carries "Auto-Injected") or a
 * reference reused across many rows is a label, not an identity.
 */
function sameOrigin(a, b, uses) {
  const only = (field, v) => v && (uses.get(`${field}:${v}`) || 0) === 2;
  const bank = str(a.bankLine);
  if (bank && bank === str(b.bankLine) && only('bankLine', bank)) return 'both were filed from the same bank charge';
  const mail = str(a.emailMsgId);
  if (mail && mail === str(b.emailMsgId) && only('emailMsgId', mail)) return 'both came from the same email';
  const ref = str(a.ref);
  // "Bank: <card>" names the card a bank charge was paid with, not one record.
  if (ref && ref === str(b.ref) && !GENERIC_REFS.has(ref.toLowerCase()) && !/^bank:/i.test(ref) && only('ref', ref)) return 'both carry the same reference';
  return '';
}

/** References that mark a kind of row rather than one record. */
const GENERIC_REFS = new Set(['auto-injected', 'manual', 'imported', 'import', 'bank', 'cash', 'n/a', 'na', '-']);

/** How often each identity value occurs, so a shared label is never taken as one record. */
function identityUses(expenses) {
  const uses = new Map();
  const bump = (k) => uses.set(k, (uses.get(k) || 0) + 1);
  for (const e of expenses) {
    if (str(e.bankLine)) bump(`bankLine:${str(e.bankLine)}`);
    if (str(e.emailMsgId)) bump(`emailMsgId:${str(e.emailMsgId)}`);
    if (str(e.ref)) bump(`ref:${str(e.ref)}`);
  }
  return uses;
}

/** One subscription posted twice for the same period: the only subscription pair that is a real double. */
function samePeriodPost(a, b) {
  if (!isSubscriptionLine(a) || !isSubscriptionLine(b)) return '';
  const ia = str(a.recurringId), ib = str(b.recurringId);
  const sameSub = ia || ib ? ia === ib : str(a.desc).toLowerCase() === str(b.desc).toLowerCase();
  if (!sameSub) return '';
  const pa = str(a.recurringPeriod), pb = str(b.recurringPeriod);
  if (pa || pb) return pa === pb ? `the same subscription was added twice for ${periodWords(pa)}` : '';
  // Older lines carry no period: the same charge date is the same charge.
  return str(a.date) && str(a.date) === str(b.date) ? 'the same subscription was added twice on one day' : '';
}

/** "2026-11" → "Nov 2026"; anything else as it is. */
function periodWords(p) {
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  if (!m) return p;
  return new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleDateString('en-CA', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Two rows that each came from a DIFFERENT record of one kind are two costs (two bank charges, two labels). */
function separateOrigins(a, b) {
  if (str(a.bankLine) && str(b.bankLine) && str(a.bankLine) !== str(b.bankLine)) return true;
  if (str(a.shipmentId) && str(b.shipmentId) && str(a.shipmentId) !== str(b.shipmentId)) return true;
  if (str(a.ref) && str(b.ref) && str(a.ref) !== str(b.ref) && sourceOf(a) === sourceOf(b) && sourceOf(a) !== 'email') return true;
  return false;
}

/** Which copy to keep: the one with the most the owner would miss. */
function keepRank(e) {
  let r = 0;
  if (isSubscriptionLine(e)) r += 8;
  if (hasReceiptProof(e)) r += 4;
  if (e._cat && e._cat !== 'Other') r += 2;
  if (sourceOf(e) !== 'bank') r += 1;
  return r;
}

/** Whether "keep one" can fold `drop` into `keep` safely, or only open both. */
function canFold(keep, drop) {
  if (keep._scope !== 'business' || drop._scope !== 'business') return false;
  if (isSubscriptionLine(drop)) return false;
  if (str(drop.shipmentId) || str(drop.settlementId)) return false;
  const ref = str(drop.ref);
  if (ref && !ref.startsWith('receipt-email:')) return false;
  if (str(drop.bankLine) && str(keep.bankLine)) return false;
  return true;
}

/** Whether the copy can simply be deleted (nothing else hangs off it). */
function canRemove(drop) {
  if (drop._scope !== 'business' && drop._scope !== 'book') return false;
  if (str(drop.bankLine) || str(drop.shipmentId) || str(drop.settlementId)) return false;
  if (drop.gratuity === true) return false;
  // A copy carrying a receipt would take the receipt with it: open both instead.
  if (hasReceiptProof(drop)) return false;
  return true;
}

/** Pair id: the same two rows always give the same id, whichever was found first. */
function pairId(a, b) {
  const k = (e) => `${e._scope}:${e._bookId || ''}:${e.id}`;
  return `ledger-double:${[k(a), k(b)].sort().join('|')}`;
}

function rowId(kind, e) {
  return `ledger-${kind}:${e._scope}:${e._bookId || ''}:${e.id}`;
}

/** The shop a finding is about, so "never flag this shop for this" can be remembered. */
function shopOf(e) {
  const key = vendorKey(e);
  return key ? { key, name: str(e.vendor) || str(e.desc) || key } : null;
}

/** The sales-tax rate that turns `before` into `after`, or null when none fits to the cent. */
function closestTaxRate(before, after) {
  let best = null, gap = Infinity;
  for (const rate of TAX_RATES) {
    const d = Math.abs(before * (1 + rate) - after);
    if (d < gap) { gap = d; best = rate; }
  }
  return gap <= Math.max(0.02, after * 0.003) ? best : null;
}

/**
 * The same cost entered twice. Copies are matched on shop name, money and
 * date together, and a match across sources (a bank charge and the emailed
 * receipt for it) counts for more than two hand-typed rows, because that is
 * exactly how one cost ends up in the books twice.
 */
export function findLikelyDoubles(expenses, { exclude = new Set() } = {}) {
  const rows = expenses
    .filter(e => !e.amountUnknown && Number(e.amount) > 0 && Number.isFinite(dayNumber(e.date)) && !exclude.has(String(e.id)))
    .map(e => ({ e, day: dayNumber(e.date), names: nameTokens(e) }))
    .sort((x, y) => x.day - y.day);
  const uses = identityUses(expenses);

  const candidates = [];
  for (let i = 0; i < rows.length; i++) {
    const A = rows[i];
    for (let j = i + 1; j < rows.length && rows[j].day - A.day <= DOUBLE_WINDOW_DAYS; j++) {
      const B = rows[j];
      const a = A.e, b = B.e;
      if (a === b || (a._scope === b._scope && a._bookId === b._bookId && String(a.id) === String(b.id))) continue;
      const subPair = isSubscriptionLine(a) && isSubscriptionLine(b);
      const origin = subPair ? samePeriodPost(a, b) : sameOrigin(a, b, uses);
      if (subPair && !origin) continue;
      if (!origin && separateOrigins(a, b)) continue;

      const reasons = [];
      let score;
      const gap = B.day - A.day;
      if (origin) {
        score = 1;
        reasons.push(origin);
      } else {
        const amt = amountMatch(a, b);
        if (!amt.score) continue;
        const names = nameSimilarity(A.names, B.names);
        const crossSource = sourceOf(a) !== sourceOf(b) || a._scope !== b._scope;
        const dateScore = gap === 0 ? 1 : gap === 1 ? 0.9 : gap <= 3 ? 0.75 : 0.5;
        if (names < 0.34) {
          // Bank lines often name the shop badly ("TD POS 4421"). An exact,
          // non-round amount a day or two apart from a different source still
          // deserves a look; anything looser is just two costs.
          const cents = Math.round(charged(a, a._cur).amount * 100) % 100;
          if (!(amt.score === 1 && cents !== 0 && gap <= 2 && crossSource)) continue;
          score = LOOK;
        } else {
          score = amt.score * 0.4 + names * 0.35 + dateScore * 0.25 + (crossSource ? 0.1 : 0);
        }
        reasons.push(amt.reason);
        if (names >= 0.34) reasons.push('the same shop');
        reasons.push(gap === 0 ? 'on the same day' : `${gap} ${gap === 1 ? 'day' : 'days'} apart`);
        if (crossSource) {
          const sa = a._scope === b._scope ? SOURCE_WORDS[sourceOf(a)] : (a._scope === 'book' ? 'on a book' : 'a business cost');
          const sb = a._scope === b._scope ? SOURCE_WORDS[sourceOf(b)] : (b._scope === 'book' ? 'on a book' : 'a business cost');
          reasons.push(`one is ${sa}, the other ${sb}`);
        }
      }
      if (score < LOOK) continue;
      candidates.push({ a, b, score: Math.min(1, score), reasons, gap });
    }
  }

  // Each row is a copy of at most one other: best matches claim their rows first.
  candidates.sort((x, y) => y.score - x.score || x.gap - y.gap);
  const used = new Set();
  const key = (e) => `${e._scope}:${e._bookId || ''}:${e.id}`;
  const out = [];
  for (const c of candidates) {
    if (used.has(key(c.a)) || used.has(key(c.b))) continue;
    used.add(key(c.a)); used.add(key(c.b));
    const [keep, drop] = keepRank(c.b) > keepRank(c.a) ? [c.b, c.a] : [c.a, c.b];
    const cur = charged(keep, keep._cur);
    out.push({
      id: pairId(c.a, c.b),
      kind: 'double',
      level: c.score >= SURE ? 'high' : 'check',
      score: roundCents(c.score),
      reasons: c.reasons,
      shop: shopOf(keep),
      title: `${str(keep.desc) || 'A cost'} may be in your books twice`,
      detail: `Both look like one ${money(cur.amount, cur.currency)} payment: ${c.reasons.join(', ')}.`,
      // The screen shows the reasons as chips, so its sentence needn't repeat them.
      lead: `Both look like one ${money(cur.amount, cur.currency)} payment.`,
      prompt: canFold(keep, drop)
        ? `Keep "${str(keep.desc) || 'the first'}" and fold the other into it? Any receipt or bank link moves across.`
        : canRemove(drop)
          ? `Remove the copy dated ${plainDate(drop.date)}? You can undo it straight after.`
          : 'Open both and delete the one that is a copy.',
      amount: cur.amount,
      currency: cur.currency,
      rows: [rowRef(keep), rowRef(drop)],
      keep: rowRef(keep),
      drop: rowRef(drop),
      canFold: canFold(keep, drop),
      canRemove: !canFold(keep, drop) && canRemove(drop),
    });
  }
  return out;
}

function median(list) {
  const s = [...list].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const digitsOf = (n) => String(Math.round(n * 100)).split('').sort().join('');

/**
 * Amounts that don't fit what the same shop always charges: a slipped decimal
 * (12.99 typed as 129.90), swapped digits (45.10 as 54.10), or a figure many
 * times the usual. Only shops with a steady price are checked, so a shop where
 * every order is different never raises anything.
 */
export function findAmountSlips(expenses) {
  const out = [];
  const groups = new Map();
  for (const e of expenses) {
    if (e.amountUnknown) continue;
    const amount = Number(e.amount);
    if (amount === 0 && !e.amountUnknown) {
      out.push({
        id: rowId('amount', e), kind: 'amount', level: 'high',
        title: `${str(e.desc) || 'A cost'} has an amount of zero`,
        detail: `It is dated ${plainDate(e.date)} and counts for nothing in your totals.`,
        prompt: 'Add the amount, or delete it if it was never a cost.',
        amount: 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)],
      });
      continue;
    }
    if (!(amount > 0)) continue;
    const k = vendorKey(e);
    if (!k) continue;
    const c = charged(e, e._cur);
    const gk = `${k}|${c.currency}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push({ e, amount: c.amount, currency: c.currency });
  }

  for (const list of groups.values()) {
    if (list.length < 4) continue;
    // A big group (hundreds of postage labels) is judged against the whole
    // group: one odd row barely moves its middle, and it keeps this quick.
    const big = list.length > 40;
    const whole = big ? list.map(o => o.amount).sort((x, y) => x - y) : null;
    for (const item of list) {
      const others = big ? whole : list.filter(o => o !== item).map(o => o.amount);
      if (big) {
        // Middle 90%: a big group's own slips must not make its price look unsteady.
        const trimmed = whole.slice(Math.floor(whole.length * 0.05), Math.ceil(whole.length * 0.95));
        if (trimmed[trimmed.length - 1] / trimmed[0] > 1.6) break;
      }
      const lo = big ? whole[Math.floor(whole.length * 0.05)] : Math.min(...others);
      const hi = big ? whole[Math.ceil(whole.length * 0.95) - 1] : Math.max(...others);
      if (hi / lo > 1.6) continue; // the price moves too much to say what is "usual"
      const usual = median(others);
      const ratio = item.amount / usual;
      const e = item.e;
      const count = big ? others.length - 1 : others.length;
      const shop = str(e.vendor) || str(e.desc) || 'this shop';
      const base = {
        id: rowId('amount', e), kind: 'amount',
        amount: item.amount, currency: item.currency, rows: [rowRef(e)],
        shop: shopOf(e),
        reasons: [`${count} earlier costs from this shop`, `usually ${money(usual, item.currency)}`],
      };
      const usualText = `You've paid ${shop} about ${money(usual, item.currency)} the other ${count} times`;
      const slip = [10, 100, 0.1, 0.01].find(f => Math.abs(ratio / f - 1) <= 0.02);
      if (slip) {
        const fixed = roundCents(item.amount / slip);
        out.push({
          ...base, level: 'high', suggested: fixed,
          title: `${money(item.amount, item.currency)} may be ${money(fixed, item.currency)}`,
          detail: `${usualText}, and this one is ${slip >= 1 ? slip : `1/${Math.round(1 / slip)}`} times that, which is what a decimal point in the wrong place looks like.`,
          prompt: `Change it to ${money(fixed, item.currency)}?`,
        });
        continue;
      }
      // The shop's usual price with the tax taken off: entered before tax, so
      // the tax actually paid is missing from the books.
      const taxRate = ratio < 1 ? closestTaxRate(item.amount, usual) : null;
      if (taxRate != null) {
        const fixed = roundCents(item.amount * (1 + taxRate));
        const pct = +(taxRate * 100).toFixed(3);
        out.push({
          ...base, id: rowId('tax', e), kind: 'tax', level: 'check', suggested: fixed,
          reasons: [...base.reasons, `this one is ${pct}% less`],
          title: `${money(item.amount, item.currency)} may be missing its tax`,
          detail: `${usualText}. This one is that price before ${pct}% sales tax (GST/HST), so the tax you paid isn't counted in your costs.`,
          prompt: `Check the receipt, and change it to ${money(fixed, item.currency)} if the tax was charged.`,
        });
        continue;
      }
      const swapped = big ? null : others.find(o => Math.round(o * 100) !== Math.round(item.amount * 100) && digitsOf(o) === digitsOf(item.amount));
      if (swapped != null && others.filter(o => o === swapped).length >= 2 && Math.abs(ratio - 1) > 0.05) {
        out.push({
          ...base, level: 'check', suggested: roundCents(swapped),
          title: `${money(item.amount, item.currency)} may be ${money(swapped, item.currency)}`,
          detail: `${usualText}. This one has the same digits in a different order, a common typing slip.`,
          prompt: `Check the receipt and change it to ${money(swapped, item.currency)} if that's right.`,
        });
        continue;
      }
      if (ratio >= 4 || ratio <= 0.25) {
        out.push({
          ...base, level: 'check',
          title: `${shop} cost ${ratio >= 4 ? 'far more' : 'far less'} than usual`,
          detail: `${usualText}. This one is ${money(item.amount, item.currency)}.`,
          prompt: 'Check the amount against the receipt.',
        });
      }
    }
  }
  return out;
}

/**
 * The date with its year put right: the year it was typed in (or this year),
 * keeping the month and day, never landing in the future. '' when unsure.
 */
function yearFix(e, now) {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(str(e.date));
  if (!m || !Number.isFinite(now)) return '';
  const typed = enteredDay(e);
  let y = new Date((Number.isFinite(typed) ? typed : now) * DAY_MS).getUTCFullYear();
  for (let i = 0; i < 2; i++, y--) {
    const ymd = `${y}-${m[1]}-${m[2]}`;
    const d = dayNumber(ymd);
    if (Number.isFinite(d) && d <= now + 3) return ymd;
  }
  return '';
}

/** Dates that can't be right: missing, in the future, or far from when the row was typed in. */
export function findOddDates(expenses, /** @type {{ today?: string }} */ { today } = {}) {
  const now = dayNumber(today);
  const out = [];
  for (const e of expenses) {
    const d = dayNumber(e.date);
    const base = { id: rowId('date', e), kind: 'date', amount: Number(e.amount) || 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)] };
    const name = str(e.desc) || 'A cost';
    if (!Number.isFinite(d)) {
      out.push({ ...base, level: 'high', title: `${name} has no proper date`,
        detail: `Its date reads "${str(e.date) || 'blank'}", so it is left out of every month and year total.`,
        prompt: 'Give it the date on the receipt.' });
      continue;
    }
    const year = Number(str(e.date).slice(0, 4));
    if (year < 2000) {
      const fix = yearFix(e, now);
      out.push({ ...base, level: 'high', title: `${name} is dated ${year}`,
        detail: `That's before this business kept books, so it is probably a typing slip.`,
        prompt: fix ? `Change it to ${plainDate(fix)}?` : 'Fix the year.', suggestedDate: fix });
      continue;
    }
    if (Number.isFinite(now) && d > now + 3 && !isSubscriptionLine(e)) {
      const ahead = d - now;
      out.push({ ...base, level: 'high', title: `${name} is dated in the future`,
        detail: `It is dated ${plainDate(e.date)}, ${ahead > 730 ? `about ${Math.round(ahead / 365)} years` : ahead > 60 ? `about ${Math.round(ahead / 30)} months` : `${ahead} days`} from today${year > new Date(now * DAY_MS).getUTCFullYear() ? ', which counts it in the wrong tax year' : ''}.`,
        prompt: 'Fix the date.' });
      if (year > new Date(now * DAY_MS).getUTCFullYear()) {
        const fix = yearFix(e, now);
        if (fix) Object.assign(out[out.length - 1], { prompt: `Change it to ${plainDate(fix)}?`, suggestedDate: fix });
      }
      continue;
    }
    const typed = enteredDay(e);
    if (Number.isFinite(typed) && !isSubscriptionLine(e) && sourceOf(e) === 'typed') {
      if (typed - d > 550) {
        out.push({ ...base, level: 'check', title: `${name} is dated long before you entered it`,
          detail: `You entered it on ${plainDate(ymdOf(typed))} but it is dated ${plainDate(e.date)}, about ${Math.round((typed - d) / 365)} ${Math.round((typed - d) / 365) === 1 ? 'year' : 'years'} earlier. If the year is a typo, it is counted in the wrong tax year.`,
          prompt: 'Check the year on the receipt.' });
      } else if (d - typed > 60) {
        out.push({ ...base, level: 'check', title: `${name} is dated months after you entered it`,
          detail: `You entered it on ${plainDate(ymdOf(typed))} but it is dated ${plainDate(e.date)}.`,
          prompt: 'Check the date on the receipt.' });
      }
    }
  }
  return out;
}

/** A shop that always bills in one currency, with a row in another. */
export function findCurrencySlips(expenses) {
  const byShop = new Map();
  for (const e of expenses) {
    if (e.amountUnknown || !(Number(e.amount) > 0)) continue;
    const k = vendorKey(e);
    if (!k) continue;
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push({ e, ...charged(e, e._cur) });
  }
  const out = [];
  for (const list of byShop.values()) {
    if (list.length < 4) continue;
    const byCur = new Map();
    for (const o of list) byCur.set(o.currency, (byCur.get(o.currency) || 0) + 1);
    // Every other row in one currency, and this row the only one in another.
    if (byCur.size !== 2) continue;
    const [[curA, nA], [curB, nB]] = [...byCur.entries()];
    if (Math.min(nA, nB) !== 1) continue;
    const [usualCur, oddCur] = nA > 1 ? [curA, curB] : [curB, curA];
    const others = list.filter(o => o.currency === usualCur);
    const item = list.find(o => o.currency === oddCur);
    const usual = median(others.map(o => o.amount));
    // A different amount in another currency is usually a different purchase;
    // the slip is the shop's usual number with the wrong currency on it.
    if (Math.abs(item.amount - usual) / usual > 0.03) continue;
    const shop = str(item.e.vendor) || str(item.e.desc) || 'This shop';
    out.push({
      id: rowId('currency', item.e), kind: 'currency', level: 'high',
      title: `${shop} in ${item.currency}, not ${usualCur}?`,
      detail: `The other ${others.length} costs from ${shop} were all in ${usualCur}, at about the same number (${money(usual, usualCur)}). This one is recorded as ${money(item.amount, item.currency)}, which changes what it counts for in your totals.`,
      prompt: `Check the receipt, and change the currency to ${usualCur} if that's how you paid.`,
      amount: item.amount, currency: item.currency, rows: [rowRef(item.e)], suggestedCurrency: usualCur,
      shop: shopOf(item.e), reasons: [`${others.length} other costs in ${usualCur}`, `same number (${money(usual, usualCur)})`],
    });
  }
  return out;
}

/**
 * Costs left as "Other" (or with no category) that the owner's own habits can
 * file: a Sorting Rule that matches, or the category this shop has always had.
 * Only ever a suggestion — nothing moves until the owner taps it.
 */
export function suggestCategories(expenses, { rules = [] } = {}) {
  const habits = new Map(); // shop -> category -> count
  for (const e of expenses) {
    if (!e._cat || e._cat === 'Other') continue;
    const k = vendorKey(e);
    if (!k) continue;
    if (!habits.has(k)) habits.set(k, new Map());
    const m = habits.get(k);
    m.set(e._cat, (m.get(e._cat) || 0) + 1);
  }
  const out = [];
  for (const e of expenses) {
    if (e._cat !== 'Other') continue;
    const name = str(e.desc) || str(e.vendor) || 'A cost';
    const base = { id: rowId('category', e), kind: 'category', level: 'check', amount: Number(e.amount) || 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)], shop: shopOf(e) };
    const rule = findExpenseRule(rules, { vendor: e.vendor, description: e.desc });
    if (rule && rule.category !== 'Other') {
      out.push({ ...base, suggestedCategory: rule.category, reasons: ['your sorting rule'],
        title: `File "${name}" under ${rule.category}?`,
        detail: `Your sorting rule for "${str(rule.rule.match)}" files it there, but this one was left as Other.`,
        prompt: `Move it to ${rule.category}?` });
      continue;
    }
    const m = habits.get(vendorKey(e));
    if (!m) continue;
    const total = [...m.values()].reduce((s, n) => s + n, 0);
    const [cat, count] = [...m.entries()].sort((x, y) => y[1] - x[1])[0];
    if (count < 2 || count / total < 2 / 3) continue;
    out.push({ ...base, suggestedCategory: cat, reasons: [`filed under ${cat} ${count} times`],
      title: `File "${name}" under ${cat}?`,
      detail: `You filed this shop under ${cat} ${count} ${count === 1 ? 'time' : 'times'} before${total > count ? ` (and somewhere else ${total - count})` : ''}. This one was left as Other.`,
      prompt: `Move it to ${cat}?` });
  }
  return out;
}

// ── Round 2: the bank, subscriptions and sales ───────────────────────────

/** Below this a bank charge twice is coffee, not a problem worth a card. */
const BANK_DOUBLE_MIN = 5;
/** How long after a double charge a refund of it still counts as putting it right. */
const REFUND_WINDOW_DAYS = 45;

/**
 * The bank taking the same money twice for one thing: the same shop, the same
 * exact amount, within three days, and no refund of it since. Cash machines,
 * e-transfers and moves between accounts are left out (two $100 withdrawals
 * are two withdrawals).
 *
 * @param {Record<string, any>[]} lines  bank charges as the Bank check holds them
 */
export function findBankDoubleCharges(lines = []) {
  const usable = (lines || []).filter(l => l && Number.isFinite(dayNumber(l.date)) && Number.isFinite(Number(l.amount)));
  // Refunds by shop and amount, so each pair checks only its own.
  const refunds = new Map();
  for (const r of usable) {
    if (!(Number(r.amount) < 0)) continue;
    const k = `${shopWords(r.description)}|${Math.round(-Number(r.amount) * 100)}`;
    if (!refunds.has(k)) refunds.set(k, []);
    refunds.get(k).push(dayNumber(r.date));
  }
  const byKey = new Map();
  for (const l of usable) {
    const amount = Number(l.amount);
    if (!(amount >= BANK_DOUBLE_MIN) || isCashWithdrawal(l) || isEtransferOut(l) || bankSaysTransfer(l)) continue;
    const shop = shopWords(l.description);
    if (!shop) continue;
    const k = `${shop}|${upper(l.currency) || 'CAD'}|${Math.round(amount * 100)}|${str(l.account || l.accountId)}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(l);
  }
  const out = [];
  for (const [k, list] of byKey) {
    if (list.length < 2) continue;
    const shop = k.split('|')[0];
    list.sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      const gap = dayNumber(b.date) - dayNumber(a.date);
      if (gap > 3) continue;
      const amount = Number(b.amount);
      const refunded = (refunds.get(`${shop}|${Math.round(amount * 100)}`) || [])
        .some(d => d >= dayNumber(a.date) && d - dayNumber(b.date) <= REFUND_WINDOW_DAYS);
      if (refunded) { i++; continue; }
      const cur = upper(b.currency) || 'CAD';
      out.push({
        id: `ledger-bank-double:${[str(a.id), str(b.id)].sort().join('|')}`,
        kind: 'bank-double',
        level: gap === 0 ? 'high' : 'check',
        title: `${str(b.description) || 'A shop'} charged you twice?`,
        detail: `Your bank shows two charges of ${money(amount, cur)} from the same shop ${gap === 0 ? 'on the same day' : `${gap} ${gap === 1 ? 'day' : 'days'} apart`} (${plainDate(a.date)} and ${plainDate(b.date)}), and no refund since.`,
        prompt: 'If you only bought it once, ask the shop for a refund.',
        amount, currency: cur,
        bankIds: [str(a.id), str(b.id)],
        rows: [],
      });
      i++; // a third identical charge pairs with the next one, not this pair again
    }
  }
  return out;
}

/**
 * Prices that changed without the books noticing:
 *  - a subscription whose bank charges no longer match the price it is set to,
 *    so every month it posts the old figure;
 *  - a bill the bank takes on a steady cycle (not set up as a subscription)
 *    whose newest charge moved from what it has always been.
 */
export function findPriceJumps(/** @type {{ lines?: any[], subscriptions?: any[], expenses?: any[] }} */ { lines = [], subscriptions = [], expenses = [] } = {}) {
  const out = [];
  const linked = new Set();
  for (const raw of subscriptions || []) {
    const sub = normalizeRecurring(raw);
    if (!sub.id || sub.paused) continue;
    const proof = (expenses || [])
      .filter(e => e && e.recurringId === sub.id && Number(e.bankAmount) > 0 && Number.isFinite(dayNumber(e.date)))
      .sort((a, b) => dayNumber(b.date) - dayNumber(a.date));
    proof.forEach(e => linked.add(str(e.bankLine)));
    const latest = proof[0];
    if (!latest) continue;
    const paid = Number(latest.bankAmount);
    // Every recent bank charge at the new price, newest first: the price
    // changed with the oldest of them, and each was posted at the old one.
    const streak = [];
    for (const e of proof) {
      if (Math.abs(Number(e.bankAmount) - paid) > 0.01) break;
      streak.push(e);
    }
    // A matching first payment can be followed by a later rate override.
    // Simulate the correction in order, only at evidenced charges and rate
    // changes between each charge and its bank posting. Leave future rates alone.
    const dates = new Set();
    for (const e of streak) {
      const [start, end] = [str(e.date), str(e.bankDate)].filter(d => Number.isFinite(dayNumber(d))).sort();
      dates.add(start);
      for (const r of sub.rateChanges) {
        if (r.effectiveFrom >= start && r.effectiveFrom <= end) dates.add(r.effectiveFrom);
      }
    }
    const planned = { ...sub };
    const corrections = [];
    for (const date of [...dates].sort()) {
      const current = amountOnDate(planned, date);
      if (!(current > 0) || Math.abs(paid - current) <= Math.max(0.5, current * 0.02)) continue;
      const change = priceChangeFrom(planned, date, paid);
      if (!change) continue;
      const added = change.rateChanges?.find(r => r.effectiveFrom === date);
      if (added && !sub.rateChanges.some(r => r.effectiveFrom === date && r.note)) added.note = 'New price, from your bank';
      Object.assign(planned, change);
      corrections.push({ date, current });
    }
    if (!corrections.length) continue;
    const from = corrections[0].date;
    const steady = streak.length >= 2;
    const cur = upper(sub.currency) || 'CAD';
    const stale = streak.filter(e => Math.abs((Number(e.origAmount ?? e.amount) || 0) - paid) > 0.01);
    const fixLines = stale.length
      ? ` and change the ${stale.length === 1 ? 'charge' : `${stale.length} charges`} already in your books to match`
      : '';
    out.push({
      id: `ledger-price:${sub.id}:${str(latest.date).slice(0, 7)}`,
      kind: 'price',
      level: steady ? 'high' : 'check',
      title: `${sub.desc || 'A subscription'} now costs ${money(paid, cur)}`,
      detail: `Your bank paid ${money(paid, cur)} on ${plainDate(latest.bankDate || latest.date)}. The subscription has a different price on ${corrections.map(c => `${plainDate(c.date)} (${money(c.current, cur)})`).join(', ')}.`,
      prompt: `Update ${corrections.length === 1 ? 'the subscription' : 'these ' + corrections.length + ' rates'} to ${money(paid, cur)} from ${plainDate(from)}${fixLines}?`,
      pricePatch: { amount: planned.amount, rateChanges: planned.rateChanges },
      amount: paid, currency: cur, subId: sub.id, suggested: roundCents(paid), from,
      rows: stale.map(e => rowRef({ ...e, _scope: 'business', _cat: e.cat })),
    });
  }

  const series = new Map();
  for (const s of repeatSeries(lines).values()) series.set(`${s.key}|${s.currency}`, s);
  const byId = new Map((lines || []).filter(Boolean).map(l => [l.id, l]));
  for (const s of series.values()) {
    if (s.count < 3) continue;
    const members = s.ids.map(id => byId.get(id)).filter(Boolean);
    const newest = members[members.length - 1];
    if (!newest || linked.has(str(newest.id))) continue;
    const before = median(members.slice(0, -1).map(l => Number(l.amount)));
    const now = Number(newest.amount);
    if (Math.abs(now - before) <= Math.max(0.5, before * 0.02)) continue;
    const name = str(newest.description) || s.key;
    out.push({
      id: `ledger-price:bank:${s.key}:${str(newest.date).slice(0, 7)}`,
      kind: 'price',
      level: 'check',
      title: `${name} went ${now > before ? 'up' : 'down'} to ${money(now, s.currency)}`,
      detail: `It has been about ${money(before, s.currency)} for the last ${members.length - 1} charges, and the bank took ${money(now, s.currency)} on ${plainDate(newest.date)}. If it is a business bill, check that's the new price.`,
      prompt: 'Make sure that is the new price, not a mistake on the bill.',
      amount: now, currency: s.currency, bankIds: [str(newest.id)],
      rows: [],
    });
  }
  return out;
}

/** Timestamp of when a sale was typed, in ms, or NaN. */
function recordedMs(h) {
  const t = Date.parse(str(h.recordedAt));
  return Number.isFinite(t) ? t : NaN;
}

const stripeKey = (h) => (str(h.sheetsId).startsWith('stripe-') ? str(h.sheetsId) : '');

/**
 * Sales recorded twice, and sales at a price that looks like a typing slip.
 *
 * Two sales of the same book, copies and price are only a double when nothing
 * says they are different orders: the same order number, the same website
 * order or card payment, or (with no number at all) typed within a minute of
 * each other. Five customers buying the same book at a fair have different
 * till numbers or minutes, so they never raise anything.
 */
export function findSaleSlips(/** @type {{ states?: Record<string, import('../types/ledger').BookState>, books?: Record<string, any> }} */ { states = {}, books = {} } = {}) {
  const out = [];
  for (const [bookId, state] of Object.entries(states || {})) {
    const book = books?.[bookId] || {};
    const title = str(book.title) || 'a book';
    const bookCurrency = books?.[bookId] ? normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD') : '';
    const hist = (state?.hist || []).filter(h => h && !h.voided && !h.gratuity && !h.consignmentLink && Number(h.qty) > 0);
    const ref = (h) => ({ scope: 'sale', bookId, id: str(h.id || h.num), num: str(h.num), chan: str(h.chan), recordedAt: str(h.recordedAt), date: str(h.date), amount: roundCents((Number(h.qty) || 0) * (Number(h.price) || 0)), currency: upper(h.cur || bookCurrency) });

    // Doubles. Rows can only be copies when they agree on channel, copies
    // and price, so only those are ever compared.
    const same = (h) => [str(h.chan), Number(h.qty), Math.round((Number(h.price) || 0) * 100)].join('|');
    const groups = new Map();
    const add = (k, h) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(h); };
    for (const h of hist) {
      if (str(h.webOrderId)) add(`web|${str(h.webOrderId)}|${same(h)}`, h);
      else if (stripeKey(h)) add(`card|${stripeKey(h)}|${same(h)}`, h);
      else add(`day|${str(h.date)}|${same(h)}`, h);
    }
    for (const [gk, list] of groups) {
      if (list.length < 2) continue;
      const how = gk.split('|')[0];
      const pairs = [];
      if (how === 'web') pairs.push([list[0], list[1], `both are website order ${str(list[0].webOrderId)}`]);
      else if (how === 'card') pairs.push([list[0], list[1], 'both come from the same card payment']);
      else {
        const byNum = new Map();
        const unnumbered = [];
        for (const h of list) {
          if (str(h.num)) { if (!byNum.has(str(h.num))) byNum.set(str(h.num), []); byNum.get(str(h.num)).push(h); }
          else unnumbered.push(h);
        }
        for (const [n, rows] of byNum) if (rows.length > 1) pairs.push([rows[0], rows[1], `both have order number ${n}`]);
        unnumbered.sort((x, y) => recordedMs(x) - recordedMs(y));
        for (let i = 1; i < unnumbered.length; i++) {
          const t = recordedMs(unnumbered[i]) - recordedMs(unnumbered[i - 1]);
          if (t <= 60000) { pairs.push([unnumbered[i - 1], unnumbered[i], 'both were entered within a minute of each other']); i++; }
        }
      }
      for (const [x, y, why] of pairs) {
        const each = Number(x.price) || 0, qty = Number(x.qty) || 0;
        const cur = upper(x.cur || bookCurrency);
        out.push({
          id: `ledger-sale-double:${bookId}:${[str(x.sheetsId || x.num), str(y.sheetsId || y.num)].sort().join('|')}`,
          kind: 'sale-double',
          level: 'high',
          title: `A sale of ${title} may be recorded twice`,
          detail: `Two sales of ${qty} ${qty === 1 ? 'copy' : 'copies'} at ${money(each, cur)} on ${plainDate(x.date)} (${str(x.chan) || 'no channel'}): ${why}. A copy counts the stock and the money twice.`,
          prompt: 'Open the sale and void the extra one if it is a copy.',
          amount: roundCents(each * qty), currency: cur,
          rows: [ref(x), ref(y)],
        });
      }
    }

    // Prices far from the cover price.
    // The cover price (listPrice; older records called it price).
    const list = Number(book.listPrice ?? book.price);
    if (!(list > 0)) continue;
    for (const h of hist) {
      const each = Number(h.price);
      if (!(each > 0)) continue;
      const ratio = each / list;
      const cur = upper(h.cur || bookCurrency);
      const slip = [10, 100, 0.1, 0.01].find(f => Math.abs(ratio / f - 1) <= 0.02);
      if (!slip && ratio < 3) continue;
      const fixed = slip ? roundCents(each / slip) : null;
      out.push({
        id: `ledger-sale-price:${bookId}:${str(h.sheetsId || h.num || h.date)}`,
        kind: 'sale-price',
        level: slip ? 'high' : 'check',
        title: slip ? `${title} sold at ${money(each, cur)}, not ${money(fixed, cur)}?` : `${title} sold at ${money(each, cur)} a copy`,
        detail: `Its cover price is ${money(list, cur)}${slip ? `, and ${money(each, cur)} is exactly ${slip >= 1 ? slip : `1/${Math.round(1 / slip)}`} times that, which is what a decimal point in the wrong place looks like` : `, and this sale on ${plainDate(h.date)} is ${ratio.toFixed(1)} times that`}.`,
        prompt: slip ? 'Open the sale and fix the price.' : 'Check the price on that sale.',
        amount: roundCents(each * (Number(h.qty) || 0)), currency: cur, suggested: fixed,
        rows: [ref(h)],
      });
    }
  }
  return out;
}

// ── Round 5: what is normal for each shop ───────────────────────────────

/** Costs at or above this with nothing to back them up get their own card. */
export const RECEIPT_MIN = 75;
/** A first payment to a shop is worth a look from this much (and only if it is also one of the biggest). */
const NEW_SHOP_MIN = 250;
/** How far back the habit checks look: last year's books are filed, this year's are still open. */
const HABIT_DAYS = 365;
/** Missing receipts newer than this get a card each; older ones share one. */
const RECENT_RECEIPT_DAYS = 90;
/** Shops that sell everything, so costs from them rightly land in many categories. */
const GENERAL_STORES = new Set([
  'amazon', 'walmart', 'costco', 'staples', 'ebay', 'etsy', 'paypal', 'target', 'dollarama',
  'canadian tire', 'best buy', 'shoppers', 'loblaws', 'london drugs', 'square', 'stripe', 'apple',
]);

/** The cost in the home currency, or NaN when it has no home-currency value yet. */
function inBase(e, base) {
  const b = baseOf(e);
  if (Number.isFinite(b)) return b;
  const cur = upper(e.currency || e._cur || base);
  return cur === upper(base) ? num(e.amount) : NaN;
}

/** The rows a habit check may look at: real costs, dated, in the last year, not posted by a subscription. */
function habitRows(expenses, today, base) {
  const now = dayNumber(today);
  return expenses
    .filter(e => !e.amountUnknown && Number(e.amount) > 0 && !isSubscriptionLine(e))
    .map(e => ({ e, day: dayNumber(e.date), value: inBase(e, base), key: vendorKey(e) }))
    .filter(o => Number.isFinite(o.day) && Number.isFinite(o.value) && (!Number.isFinite(now) || (o.day <= now + 3 && now - o.day <= HABIT_DAYS)));
}

/** The value `share` of the way up a sorted list (0.9 = bigger than nine in ten). */
function quantile(sorted, share) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

/**
 * Costs of RECEIPT_MIN or more in the last year with nothing to back them up:
 * no receipt file, no receipt link, no emailed receipt. Those from the last
 * three months get a card each (the receipt is still easy to find); older ones
 * share one card so a long backlog doesn't bury everything else.
 */
export function findMissingReceipts(expenses, /** @type {{ today?: string, base?: string, min?: any }} */ { today, base = 'CAD', min = RECEIPT_MIN } = {}) {
  const now = dayNumber(today);
  const missing = habitRows(expenses, today, base)
    .filter(({ e, value }) => value >= min
      && (e._scope === 'business' || e._scope === 'book')
      && !['label', 'stripe-fees', 'email'].includes(sourceOf(e))
      && !e.gratuity && !str(e.settlementId)
      && expenseMissingReceipt(e))
    .sort((a, b) => b.day - a.day);
  const out = [];
  const older = [];
  for (const o of missing) {
    if (Number.isFinite(now) && now - o.day > RECENT_RECEIPT_DAYS) { older.push(o); continue; }
    const e = o.e;
    const c = charged(e, e._cur);
    out.push({
      id: rowId('receipt', e), kind: 'receipt', level: 'check',
      shop: shopOf(e),
      reasons: [`over ${money(min, base)}`, 'no receipt attached', SOURCE_WORDS[sourceOf(e)]],
      title: `${str(e.desc) || 'A cost'} has no receipt`,
      detail: 'Nothing is attached to show what it was for: no receipt, invoice or emailed copy. Costs this size are the ones a tax review asks to see.',
      prompt: 'Add the receipt, or search your email for it.',
      amount: c.amount, currency: c.currency, rows: [rowRef(e)],
      search: { query: (shopWords(str(e.vendor) || str(e.desc)) || str(e.desc)).split(' ').slice(0, 3).join(' '), date: str(e.date) },
    });
  }
  if (older.length) {
    const total = older.reduce((s, o) => s + o.value, 0);
    out.push({
      // Waved away, it stays away until another old cost joins the list.
      id: `ledger-receipts-old:${older.length}:${older.map(o => str(o.e.id)).sort().pop()}`,
      kind: 'receipt', level: 'check',
      reasons: [`${older.length} costs over ${money(min, base)}`, 'older than 3 months'],
      title: `${older.length} older ${older.length === 1 ? 'cost has' : 'costs have'} no receipt`,
      detail: `${money(total, base)} in costs from more than three months ago, each over ${money(min, base)}, with no receipt attached.`,
      prompt: 'Open each one to add its receipt when you have a moment.',
      amount: roundCents(total), currency: upper(base),
      rows: older.slice(0, 6).map(o => rowRef(o.e)),
      more: Math.max(0, older.length - 6),
    });
  }
  return out;
}

/**
 * A cost well above anything the same shop has charged before: three times
 * its usual and half as much again as its biggest. A publisher's print run
 * can look like this and be right, so it is only ever "worth a look".
 * Shops with a steady price are left to findAmountSlips, which can say more.
 */
export function findUnusualAmounts(expenses, /** @type {{ today?: string, base?: string }} */ { today, base = 'CAD' } = {}) {
  const now = dayNumber(today);
  const all = expenses
    .filter(e => !e.amountUnknown && Number(e.amount) > 0 && !isSubscriptionLine(e))
    .map(e => ({ e, day: dayNumber(e.date), value: inBase(e, base), key: vendorKey(e) }))
    .filter(o => o.key && Number.isFinite(o.value) && Number.isFinite(o.day));
  const byShop = new Map();
  for (const o of all) {
    if (!byShop.has(o.key)) byShop.set(o.key, []);
    byShop.get(o.key).push(o);
  }
  const out = [];
  for (const list of byShop.values()) {
    if (list.length < 6) continue;
    for (const item of list) {
      if (item.value < 50) continue;
      if (Number.isFinite(now) && (item.day > now + 3 || now - item.day > HABIT_DAYS)) continue;
      // Judged only against what came before it, as the owner saw it at the time.
      const before = list.filter(o => o !== item && o.day <= item.day).map(o => o.value);
      if (before.length < 5) continue;
      // The quick half first: working out the usual means sorting every earlier cost.
      const top = Math.max(...before);
      if (!(item.value >= top * 1.5)) continue;
      const usual = median(before);
      if (!(item.value >= usual * 3)) continue;
      const e = item.e;
      const c = charged(e, e._cur);
      const shop = str(e.vendor) || str(e.desc) || 'this shop';
      out.push({
        id: rowId('unusual', e), kind: 'unusual', level: 'note',
        shop: shopOf(e),
        reasons: [`usually ${money(usual, base)}`, `biggest before: ${money(top, base)}`, `${before.length} earlier costs`],
        title: `${shop} cost much more than usual`,
        detail: `You've paid ${shop} ${before.length} times before, usually about ${money(usual, base)} and never more than ${money(top, base)}. This one is ${money(c.amount, c.currency)}. A bigger order is fine; a typing slip or a wrong charge is worth catching.`,
        prompt: 'Check it against the receipt.',
        amount: c.amount, currency: c.currency, rows: [rowRef(e)],
      });
    }
  }
  return out;
}

/**
 * A big first payment to a shop never paid before, in the last three months:
 * at least NEW_SHOP_MIN and bigger than nine in ten of the year's costs.
 * Usually a new supplier, sometimes a charge that isn't yours.
 */
export function findNewShopCharges(expenses, /** @type {{ today?: string, base?: string }} */ { today, base = 'CAD' } = {}) {
  const now = dayNumber(today);
  const seen = new Map();
  for (const e of expenses) {
    const k = vendorKey(e);
    if (k) seen.set(k, (seen.get(k) || 0) + 1);
  }
  const rows = habitRows(expenses, today, base);
  const big = quantile(rows.map(o => o.value).sort((x, y) => x - y), 0.9);
  if (rows.length < 20) return []; // too few costs to know what "big" is
  const out = [];
  for (const o of rows) {
    if (!o.key || seen.get(o.key) !== 1) continue;
    if (Number.isFinite(now) && now - o.day > RECENT_RECEIPT_DAYS) continue;
    if (o.value < NEW_SHOP_MIN || o.value < big) continue;
    const e = o.e;
    const c = charged(e, e._cur);
    const shop = str(e.vendor) || str(e.desc) || 'A new shop';
    out.push({
      id: rowId('newshop', e), kind: 'newshop', level: 'note',
      shop: shopOf(e),
      reasons: ['first payment to this shop', `bigger than 9 in 10 of your costs`],
      title: `First payment to ${shop}`,
      detail: `You've never paid ${shop} before, and ${money(c.amount, c.currency)} is bigger than nine in ten of your costs this year. Worth a quick check that it's a real business cost${e._cat ? ` and belongs under ${e._cat}` : ''}.`,
      prompt: 'If you know this shop, tap I know this shop and it won\'t ask again.',
      amount: c.amount, currency: c.currency, rows: [rowRef(e)],
    });
  }
  return out;
}

/**
 * A shop nearly always filed under one category, with one to three of its
 * business costs somewhere else: usually a slip, and a split category makes
 * each tax line wrong. Shops that sell everything are left out. "Other" is
 * suggestCategories' job.
 */
export function findMixedCategories(expenses) {
  const byShop = new Map();
  for (const e of expenses) {
    if (e._scope !== 'business' || !e._cat || e._cat === 'Other' || isSubscriptionLine(e)) continue;
    if (e.amountUnknown || !(Number(e.amount) > 0)) continue;
    const k = vendorKey(e);
    if (!k || GENERAL_STORES.has(k) || GENERAL_STORES.has(k.split(' ')[0])) continue;
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push(e);
  }
  const out = [];
  for (const [key, list] of byShop) {
    if (list.length < 4) continue;
    const counts = new Map();
    for (const e of list) counts.set(e._cat, (counts.get(e._cat) || 0) + 1);
    if (counts.size < 2) continue;
    const [top, n] = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
    const odd = list.filter(e => e._cat !== top);
    if (n < 3 || n / list.length < 0.7 || odd.length > 3) continue;
    const first = list[0];
    const shop = str(first.vendor) || str(first.desc) || key;
    const elsewhere = [...new Set(odd.map(e => e._cat))].join(' and ');
    odd.sort((a, b) => str(b.date).localeCompare(str(a.date)));
    out.push({
      // Changes when the odd rows change, so a new slip asks again.
      id: `ledger-mixedcat:${key}:${odd.map(e => str(e.id)).sort().join(',')}`,
      kind: 'mixedcat', level: 'check',
      shop: { key, name: shop },
      reasons: [`${n} of ${list.length} under ${top}`, `${odd.length} under ${elsewhere}`],
      title: `${shop} is filed under ${counts.size} categories`,
      detail: `${n} of your ${list.length} costs from ${shop} are under ${top}, but ${odd.length === 1 ? 'one is' : `${odd.length} are`} under ${elsewhere}. One shop in two places usually means one was picked by mistake, which puts it on the wrong tax line.`,
      prompt: `Move ${odd.length === 1 ? 'it' : 'them'} to ${top}? If ${odd.length === 1 ? 'it really was' : 'they really were'} different, tap Leave as is.`,
      amount: roundCents(odd.reduce((s, e) => s + (Number(e.amount) || 0), 0)),
      currency: upper(first.currency || first._cur),
      suggestedCategory: top,
      rows: odd.map(rowRef),
    });
  }
  return out;
}

/** The key a "never flag this shop for this" answer is kept under. */
export function quietKey(kind, shopKey) {
  return `${kind}|${shopKey}`;
}

/** Whether the owner asked never to be told this kind of thing about this shop. */
export function isQuieted(finding, quiet = {}) {
  const k = finding?.shop?.key;
  return !!(k && quiet && typeof quiet === 'object' && quiet[quietKey(finding.kind, k)]);
}

const KIND_ORDER = { double: 0, 'bank-double': 1, 'sale-double': 2, amount: 3, tax: 4, 'sale-price': 5, date: 6, currency: 7, rate: 8, price: 9, receipt: 10, mixedcat: 11, category: 12, unusual: 13, newshop: 14 };
const LEVEL_ORDER = { high: 0, check: 1, note: 2 };
/** Softer checks that stay quiet about a row a stronger card already covers. */
const SOFT_KINDS = new Set(['category', 'receipt', 'unusual', 'newshop']);

/**
 * Costs in another currency that still have no value in the home currency
 * (saved offline, or no rate was found). They count as nothing in every total
 * until a rate is filled in, so they come as one card with one button.
 */
export function findMissingRates(expenses, base = 'CAD') {
  const rows = expenses.filter(e => !e.amountUnknown && Number(e.amount) > 0
    && upper(e.currency || e._cur || base) !== upper(base)
    && (e.fxMissing === true || e.baseAmount == null));
  if (!rows.length) return [];
  const n = rows.length;
  const byCur = new Map();
  for (const e of rows) byCur.set(upper(e.currency), (byCur.get(upper(e.currency)) || 0) + Number(e.amount));
  const owed = [...byCur].map(([c, a]) => money(a, c)).join(' and ');
  return [{
    // Waved away, it stays away until another cost joins the list.
    id: `ledger-rate:${n}:${rows.map(e => str(e.id)).sort().pop()}`,
    kind: 'rate',
    level: 'high',
    title: `${n} ${n === 1 ? 'cost has' : 'costs have'} no ${upper(base)} value yet`,
    detail: `${owed} in other currencies ${n === 1 ? 'is' : 'are'} left out of your totals until the exchange rate for ${n === 1 ? 'its' : 'each'} date is filled in.`,
    prompt: 'Look up each date\'s rate now? This needs an internet connection.',
    amount: 0, currency: upper(base),
    rows: rows.slice(0, 6).map(rowRef),
    more: Math.max(0, n - 6),
  }];
}

/**
 * Every check over every live expense (business costs and each book's), most
 * urgent first.
 *
 * @param {Record<string, any>} ctx  { taxCenter, states, books, today: 'YYYY-MM-DD', bankLines?: object[] }
 * @returns {{ findings: Record<string, any>[], counts: Record<string, number>, checked: number, quieted: number }}
 */
export function runLedgerChecks(ctx = {}) {
  const base = upper(ctx.taxCenter?.settings?.baseCurrency) || 'CAD';
  const bookCur = (bookId) => (ctx.books?.[bookId] ? normalizeCurrencyCode(getBookCurrencyCode(ctx.books[bookId]), base) : base);
  const expenses = allCanonicalExpenses(ctx).map(e => ({ ...e, _cur: e._scope === 'book' ? bookCur(e._bookId) : base }));

  // A receipt filed beside its subscription charge already has its own card.
  const exclude = new Set(
    findSubscriptionDoubles(ctx.taxCenter?.recurring || [], ctx.taxCenter?.businessExpenses || [])
      .map(p => String(p.expense?.id))
  );
  const credits = expenses.filter(e => !(Number(e.amount) < 0));

  const findings = [
    ...findLikelyDoubles(credits, { exclude }),
    ...findAmountSlips(credits),
    ...findOddDates(expenses, { today: ctx.today }),
    ...findCurrencySlips(credits),
    ...findMissingRates(credits, base),
    ...suggestCategories(credits, { rules: ctx.taxCenter?.expenseRules || [] }),
    ...findBankDoubleCharges(ctx.bankLines || []),
    ...findPriceJumps({ lines: ctx.bankLines || [], subscriptions: ctx.taxCenter?.recurring || [], expenses: ctx.taxCenter?.businessExpenses || [] }),
    ...findSaleSlips({ states: ctx.states, books: ctx.books }),
    ...findMissingReceipts(credits, { today: ctx.today, base }),
    ...findMixedCategories(credits),
    ...findUnusualAmounts(credits, { today: ctx.today, base }),
    ...findNewShopCharges(credits, { today: ctx.today, base }),
  ];

  // One card per row per kind; a row in a "double" is not also nagged about by the softer checks.
  const inDouble = new Set(findings.filter(f => f.kind === 'double').flatMap(f => f.rows.map(r => `${r.scope}:${r.bookId || ''}:${r.id}`)));
  // A row with a typing-slip card is not also called "unusual".
  const slipped = new Set(findings.filter(f => f.kind === 'amount' || f.kind === 'tax').flatMap(f => f.rows.map(r => `${r.scope}:${r.bookId || ''}:${r.id}`)));
  const quiet = ctx.quiet || ctx.taxCenter?.checkQuiet || {};
  let quieted = 0;
  const seen = new Set();
  const kept = findings.filter(f => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    const first = f.rows[0] && `${f.rows[0].scope}:${f.rows[0].bookId || ''}:${f.rows[0].id}`;
    if (SOFT_KINDS.has(f.kind) && first && (inDouble.has(first) || (f.kind === 'unusual' && slipped.has(first)))) return false;
    if (isQuieted(f, quiet)) { quieted += 1; return false; }
    return true;
  });

  kept.sort((a, b) => (LEVEL_ORDER[a.level] ?? 1) - (LEVEL_ORDER[b.level] ?? 1)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || str(b.rows[0]?.date).localeCompare(str(a.rows[0]?.date)));

  const counts = kept.reduce((acc, f) => { acc[f.kind] = (acc[f.kind] || 0) + 1; return acc; }, {});
  return { findings: kept, counts, checked: expenses.length, quieted };
}

/**
 * The fields that move onto the kept copy when two copies of one cost become
 * one: receipts, the bank link and the email it came from. Only what the kept
 * row lacks is filled, so nothing the owner chose is overwritten.
 */
export function foldFields(keep = {}, drop = {}) {
  const files = [...new Set([
    ...(Array.isArray(keep.receiptFiles) ? keep.receiptFiles : (keep.receipt ? [keep.receipt] : [])),
    ...(Array.isArray(drop.receiptFiles) ? drop.receiptFiles : (drop.receipt ? [drop.receipt] : [])),
  ].filter(Boolean))];
  const out = {};
  if (files.length && !(Array.isArray(keep.receiptFiles) && keep.receiptFiles.length === files.length)) {
    out.receiptFiles = files;
    out.receipt = keep.receipt || files[0];
  }
  for (const k of ['receiptCloudAt', 'emailMsgId', 'emailUrl', 'vendor']) {
    if (drop[k] && !keep[k]) out[k] = drop[k];
  }
  if (str(drop.bankLine) && !str(keep.bankLine)) {
    out.bankLine = drop.bankLine;
    for (const k of ['bankDate', 'bankAmount', 'paidWith']) if (drop[k] != null && keep[k] == null) out[k] = drop[k];
  }
  return out;
}
