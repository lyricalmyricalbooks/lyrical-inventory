// The same cost filed twice.
import { shopWords } from './bank-match.js';
import { bankSaysTransfer, isCashWithdrawal, isEtransferOut } from './bank-sort.js';
import {
  baseOf, charged, dayNumber, DOUBLE_WINDOW_DAYS, LOOK, money, nameSimilarity, nameTokens, pairId, plainDate, rowRef,
  shopOf, SOURCE_WORDS, sourceOf, str, SURE, TAX_RATES, upper,
} from './ledger-checks-words.js';
import { roundCents } from './money.js';
import { hasReceiptProof, isSubscriptionLine } from './subscription-receipts.js';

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

/** One bank charge shared out on purpose: each part is its own cost, whatever they have in common. */
const partsOfOne = (a, b) => !!str(a.bankLine) && str(a.bankLine) === str(b.bankLine) && !!str(a.bankSplitId) && !!str(b.bankSplitId) && str(a.bankSplitId) !== str(b.bankSplitId);

/** Two rows that each came from a DIFFERENT record of one kind are two costs (two bank charges, two labels). */
function separateOrigins(a, b) {
  if (partsOfOne(a, b)) return true;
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

/** The sales-tax rate that turns `before` into `after`, or null when none fits to the cent. */
export function closestTaxRate(before, after) {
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
      const origin = subPair ? samePeriodPost(a, b) : partsOfOne(a, b) ? '' : sameOrigin(a, b, uses);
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
