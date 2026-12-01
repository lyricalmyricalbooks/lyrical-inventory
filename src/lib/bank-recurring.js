// Bank charges and recurring subscriptions.
//
// A subscription in the Tax Centre puts one expense in the books every period
// by itself. The bank shows the same money leaving the account. Before this
// module the two never met: answering the bank charge "Business" filed a
// second expense beside the subscription's, so a phone bill was counted twice.
//
// Here the bank charge becomes the subscription charge's proof, the way a
// Gmail receipt already is (subscription-receipts.js): it is matched to the
// billing period it pays for, never filed on its own. And a shop that bills
// every month but is not a subscription yet is spotted from the bank's own
// history, so it can become one in a tap.
//
// Pure: no DOM, no ledger writes, no network.

import { shopWords } from './bank-match.js';
import { textSimilarity, tokens } from './receipt-match.js';
import { chargesBetween, firstUnpostedCharge, normalizeRecurring, parseYmd } from './recurring.js';
import { receiptWindowDays, subscriptionLines } from './subscription-receipts.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function dayNumber(iso) {
  const p = parseYmd(String(iso || '').slice(0, 10));
  return p ? Date.UTC(p.y, p.m - 1, p.d) / 86400000 : null;
}

function shiftDays(iso, days) {
  return new Date((dayNumber(iso) + days) * 86400000).toISOString().slice(0, 10);
}

/** "November 2026" for a 'YYYY-MM' period key (or a date). */
export function periodName(key) {
  const m = /^(\d{4})-(\d{2})/.exec(String(key || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

/**
 * Whether a bank amount is the same bill as a subscription's: within a few
 * dollars or 15%, because tax, a roaming charge or the exchange rate move it.
 */
export function closeAmount(a, b) {
  const x = Number(a), y = Number(b);
  if (!(x > 0) || !(y > 0)) return false;
  return Math.abs(x - y) <= Math.max(3, Math.max(x, y) * 0.15) + 1e-9;
}

/**
 * How sure we are that a bank charge is this subscription's shop:
 *   'bank' — the shop the publisher already linked to this subscription
 *   'name' — every word of the bank's shop name is in the subscription's name, or the reverse
 *   'similar' — the names share enough words to be worth checking against the amount
 *   '' — not this shop
 */
export function bankIdentity(line = {}, sub = {}) {
  const shop = shopWords(line.description);
  if (!shop) return '';
  if (sub.bankMatch && shopWords(sub.bankMatch) === shop) return 'bank';
  const names = [sub.vendor, sub.desc].filter(Boolean);
  const mine = new Set(tokens(shop));
  if (!mine.size) return '';
  for (const name of names) {
    const theirs = new Set(tokens(shopWords(name)));
    if (!theirs.size) continue;
    const within = (a, b) => [...a].every(t => b.has(t));
    if (within(mine, theirs) || within(theirs, mine)) return 'name';
  }
  if (names.some(name => textSimilarity(shop, shopWords(name)) >= 0.5)) return 'similar';
  return '';
}

/**
 * The subscription charge a bank charge pays for, or null.
 *
 * A charge qualifies when its date is within the subscription's window of the
 * bank date (two weeks for a monthly bill, a month for others), and it is
 * either posted (its ledger line still there, not already holding another
 * bank charge) or the very next one due — the bank can take the money before
 * the day the subscription is set to bill.
 *
 * `taken` holds 'subId:period' keys already given to another charge in this
 * pass, so two charges in one month never land on the same period.
 *
 * Returns {sub, charge, line, posted, amount, close, identity, auto, period}.
 * `auto` is true when the shop is the one already linked to this subscription
 * and the amount is close: the charge can be kept as proof without asking.
 */
export function bankSubscriptionMatch(line, subscriptions = [], expenses = [], { taken = new Set() } = {}) {
  if (!line || !(line.amount > 0) || !parseYmd(line.date)) return null;
  let best = null;
  for (const raw of subscriptions || []) {
    if (!raw || !raw.id) continue;
    const s = normalizeRecurring(raw);
    const identity = bankIdentity(line, s);
    if (!identity) continue;
    const window = receiptWindowDays(s);
    const charges = chargesBetween(s, shiftDays(line.date, -window), shiftDays(line.date, window));
    if (!charges.length) continue;
    const lines = subscriptionLines(s, expenses);
    const next = firstUnpostedCharge(s);
    const sameCurrency = String(s.currency || 'CAD').toUpperCase() === String(line.currency || 'CAD').toUpperCase();
    for (const charge of charges) {
      if (taken.has(`${s.id}:${charge.monthKey}`)) continue;
      let ledger = null;
      if (charge.posted) {
        ledger = lines.find(e => e.recurringPeriod === charge.monthKey) || lines.find(e => !e.recurringPeriod && e.date === charge.date) || null;
        if (!ledger) continue;   // removed from the books by hand: nothing to keep the charge with
        if (ledger.bankLine && ledger.bankLine !== line.id) continue;
      } else if (s.paused || next?.monthKey !== charge.monthKey) continue;
      const amount = ledger ? Number(ledger.bankAmountBefore ?? ledger.amount) || 0 : charge.amount;
      const close = sameCurrency && closeAmount(amount, line.amount);
      // A name that only resembles the subscription's has to be the right money too.
      if (identity === 'similar' && !close) continue;
      const gap = Math.abs(dayNumber(charge.date) - dayNumber(line.date));
      const rank = (identity === 'bank' ? 30 : identity === 'name' ? 20 : 10) + (close ? 5 : 0) - gap / 100;
      if (!best || rank > best.rank) {
        best = { rank, sub: s, charge, line: ledger, posted: !!charge.posted, amount, close, identity, sameCurrency, period: charge.monthKey };
      }
    }
  }
  if (!best) return null;
  const { rank: _rank, ...match } = best;
  return { ...match, auto: match.identity === 'bank' && match.close };
}

// ── Spotting bills that repeat ──────────────────────────────────────────────
const CADENCES = [
  { id: 'monthly', min: 25, max: 36, word: 'Monthly' },
  { id: 'quarterly', min: 83, max: 98, word: 'Every 3 months' },
  { id: 'semiannual', min: 173, max: 192, word: 'Twice a year' },
  { id: 'annual', min: 350, max: 380, word: 'Yearly' },
];

/** "Monthly", "Every 3 months"… for a cadence id. */
export function cadenceWord(id) {
  return CADENCES.find(c => c.id === id)?.word || 'Monthly';
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Shops in the bank history that charge about the same amount on a steady
 * cycle: a phone bill, hosting, rent. Returns a Map from each charge's id to
 * its series: {key, name, cadence, ids (oldest first), count, first, last,
 * amount (the newest), currency}.
 *
 * Two charges a cycle apart are enough to call it a series. Charges far from
 * the series' usual amount (a one-off phone bought from the same carrier) are
 * left out of it, and a shop with no steady gap (lunch at the same café) has
 * no series at all.
 */
export function repeatSeries(lines = []) {
  const byShop = new Map();
  for (const line of lines || []) {
    if (!line || !(line.amount > 0) || !parseYmd(line.date)) continue;
    const key = shopWords(line.description);
    if (tokens(key).length === 0) continue;
    const k = `${key}|${String(line.currency || 'CAD').toUpperCase()}`;
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push(line);
  }
  const out = new Map();
  for (const [k, all] of byShop) {
    if (all.length < 2) continue;
    const typical = median(all.map(l => l.amount));
    // One charge a day at most: the same bill twice in a day is a correction, not a cycle.
    const seen = new Set();
    const members = all.filter(l => closeAmount(l.amount, typical))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .filter(l => (seen.has(l.date) ? false : (seen.add(l.date), true)));
    if (members.length < 2) continue;
    const gaps = members.slice(1).map((l, i) => dayNumber(l.date) - dayNumber(members[i].date));
    const usual = median(gaps);
    const cadence = CADENCES.find(c => usual >= c.min && usual <= c.max);
    if (!cadence) continue;
    // Most gaps have to fit the cycle; a missed month (one gap twice as long) is fine.
    const fits = gaps.filter(g => (g >= cadence.min && g <= cadence.max) || (g >= cadence.min * 2 && g <= cadence.max * 2)).length;
    if (fits < Math.ceil(gaps.length * 0.6)) continue;
    const newest = members[members.length - 1];
    const key = k.split('|')[0];
    const series = {
      key,
      name: newest.description || key,
      cadence: cadence.id,
      ids: members.map(l => l.id),
      count: members.length,
      first: members[0].date,
      last: newest.date,
      amount: newest.amount,
      currency: String(newest.currency || 'CAD').toUpperCase(),
    };
    for (const l of members) out.set(l.id, series);
  }
  return out;
}

/**
 * A subscription record for a series found in the bank: named after the shop,
 * at the newest amount, starting on the first charge found, on the bank's own
 * cycle. `bankMatch` remembers the shop, so its next charges link themselves.
 */
export function subscriptionFromSeries(series, { cat = '' } = {}) {
  if (!series) return null;
  const name = String(series.name || series.key || '').trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/\b\p{L}/gu, c => c.toUpperCase());
  return {
    desc: name.slice(0, 60),
    vendor: name.slice(0, 60),
    cat: cat || 'Other',
    currency: series.currency || 'CAD',
    amount: Math.round(Number(series.amount) * 100) / 100,
    startDate: series.first,
    endDate: '',
    frequency: series.cadence || 'monthly',
    paused: false,
    notes: 'Set up from your bank charges.',
    rateChanges: [],
    bankMatch: series.key,
  };
}
