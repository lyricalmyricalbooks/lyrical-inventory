// What the bank check may do by itself: file an everyday cost, or tick off what
// a payment paid for. It says yes or no to each line and why; it never writes
// anything. The owner's rules, 31 Dec 2026: file a shop's cost only when it was
// filed the same way three times, for about the usual amount, is not in the
// books already, and is under the limit; mark something paid only when the money
// is exact to the cent and fits one thing. Everything else is asked about.
// For the first two weeks it only shows what it would have done.

import { currencyCode } from './bank-ledger.js';
import { ASK_ABOVE_DEFAULT, SURE_AFTER, shopKey } from './bank-brain.js';
import { etransferRecipient, isEtransferOut, recipientLabel } from './bank-sort.js';
import { dayMs, localDay, localDayPlus } from './calendar-day.js';
import { toCents } from './cents.js';
import { normalizeRuleText } from './expense-rules.js';

/** A cost over this is asked about until the owner picks another limit. */
export const AUTO_LIMIT = ASK_ABOVE_DEFAULT;
export const TRIAL_DAYS = 14;
const REMEMBER = 12;      // the last charges a shop's usual amount is read from
const DOUBLE_DAYS = 3;    // the same amount at the same shop this close may be a double

const yes = why => ({ auto: true, why });
const no = why => ({ auto: false, why });
const curOf = line => currencyCode(line?.currency, 'CAD');

/**
 * What each shop's business costs came to, newest last, by shop and currency.
 * @param {{ line: any, as: string }[]} done  answered charges, as sortCharges() lists them
 * @returns {Map<string, number[]>}
 */
export function usualAmounts(done) {
  const out = new Map();
  const seen = new Set();
  const rows = (done || []).filter(d => d?.line?.amount > 0 && ['business', 'receipt', 'subscription'].includes(d.as));
  for (const { line } of rows.sort((a, b) => String(a.line.date).localeCompare(String(b.line.date)))) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    const key = `${shopKey(line)}|${curOf(line)}`;
    out.set(key, [...(out.get(key) || []), toCents(line.amount)].slice(-REMEMBER));
  }
  return out;
}

/** Between half the smallest and a quarter over the largest of a shop's last charges. */
export function nearUsual(cents, past) {
  if (!past || past.length < SURE_AFTER) return false;
  return cents >= Math.min(...past) / 2 && cents <= Math.max(...past) * 1.25;
}

/** Lines at one shop for one amount within three days of each other. */
export function possibleDoubles(lines) {
  const groups = new Map(), out = new Set();
  for (const line of lines || []) {
    if (!line || !(line.amount > 0)) continue;
    const key = `${shopKey(line)}|${curOf(line)}|${toCents(line.amount)}`;
    for (const other of groups.get(key) || []) {
      if (Math.abs(dayMs(line.date) - dayMs(other.date)) <= DOUBLE_DAYS * 86400000) { out.add(line.id); out.add(other.id); }
    }
    groups.set(key, [...(groups.get(key) || []), line]);
  }
  return out;
}

/**
 * May this charge be filed without asking?
 * @param {any} item  one of planReview()'s charges: { line, suggest, held?, hold?, noReceipt?, cash?, recipient? }
 * @param {{ history?: Map<string, any>, usual?: Map<string, number[]>, doubles?: Set<string>, limit?: number, inBooks?: (line: any) => any }} [o]
 */
export function judgeCharge(item, { history = new Map(), usual = new Map(), doubles = new Set(), limit = AUTO_LIMIT, inBooks = () => null } = {}) {
  const { line, suggest } = item || {};
  if (!line || !(line.amount > 0)) return no('Needs a look');
  if (item.cash || item.recipient) return no('May be personal');
  if (item.hold) return no('You asked to look at this one');
  const h = history.get(shopKey(line));
  if (!h?.n) return no('First time here');
  if (suggest?.as !== 'business') return no('May be personal');
  if ((h.as?.business || 0) !== h.n || Object.keys(h.cats || {}).length > 1) return no('Filed more than one way before');
  if (h.n < SURE_AFTER) return no(`Only filed ${h.n === 1 ? 'once' : 'twice'} before`);
  if (suggest.level !== 'sure' || !suggest.category || suggest.category === 'Other') return no('Needs a category');
  if (!h.cats?.[suggest.category]) return no('Filed more than one way before');
  const cents = toCents(line.amount), past = usual.get(`${shopKey(line)}|${curOf(line)}`);
  if (past && past.length >= SURE_AFTER && cents > Math.max(...past) * 1.25) return no(cents > Math.max(...past) * 3 ? 'Far more than usual' : 'More than usual');
  if (!nearUsual(cents, past)) return no('Not the usual amount');
  if (!(Number(limit) >= 0) || cents > toCents(limit)) return no('Over your limit');
  if (doubles.has(line.id) || inBooks(line)) return no('May be a double');
  if (item.noReceipt) return no('The usual receipt never came');
  return yes(past.every(c => c === cents) ? 'Same price every time' : `Same as the last ${h.n}`);
}

const sharesRecord = (a, b) => {
  const ids = m => new Set([m.id, ...(m.ids || []), ...(m.members || [])].filter(Boolean));
  const mine = ids(a);
  return [...ids(b)].some(id => mine.has(id));
};
const SALES = ['store_sale', 'payout_batch'];
const storeOf = m => m.storeName || m.items?.[0]?.storeName || '';
/** An invoice and the sales it bills are one debt, listed twice. */
const sameDebt = (a, b) => [[a, b], [b, a]].some(([x, y]) => x.kind === 'invoice' && SALES.includes(y.kind)) && storeOf(a) !== '' && storeOf(a) === storeOf(b);

/**
 * May this deposit be ticked off against what it paid for?
 * @param {any} row  one of sortDeposits()'s rows: { line, store, proc, bestMatch, candidates }
 * @param {{ putBack?: boolean }} [o]
 */
export function judgeDeposit(row, { putBack = false } = {}) {
  const m = row?.bestMatch;
  if (putBack) return no('You put this one back');
  if (!m) return no('Nothing it fits');
  if (m.diffCents !== 0 || m.complete === false) return no('Not the exact amount');
  const rivals = (row.candidates || []).filter(c => c !== m && c.diffCents === 0 && c.kind !== 'expense_refund' && !sharesRecord(c, m) && !sameDebt(c, m));
  if (rivals.length) return no([m, ...rivals].every(x => x.kind === 'invoice') ? `Fits ${rivals.length === 1 ? 'two' : rivals.length + 1} invoices` : 'Fits more than one thing');
  if (m.unsure) return no(m.unsure);
  if (row.proc?.processor === 'stripe') return m.score >= 98 && (m.items || []).every(i => i.card) && m.items?.length ? yes('Adds up to the cent') : no('Not sure which sales');
  if (m.kind === 'invoice' || (m.answer === 'consignment' && SALES.includes(m.kind))) {
    const store = storeOf(m);
    if (!row.store || !store || normalizeRuleText(row.store) !== normalizeRuleText(store)) return no('No name I recognize');
    return yes(m.kind === 'invoice' ? 'The exact amount of the invoice' : 'The exact amount they owed');
  }
  return no('Needs a look');
}

const nameWords = s => normalizeRuleText(s).split(' ').filter(w => w.length > 1);

/**
 * May this e-transfer be recorded as an author's payment?
 * @param {any} line
 * @param {{ author: string, bookId: string, cents: number, currency?: string }[]} owed  what each author is owed, one row a book
 * @param {{ people?: Record<string, string>, payouts?: any[] }} [o]
 *   people: a bank's masked name and the author it turned out to be; payouts: author payments already recorded
 */
export function judgeAuthorPayment(line, owed, { people = {}, payouts = [] } = {}) {
  if (!isEtransferOut(line)) return no('Not an e-transfer');
  const key = etransferRecipient(line);
  const known = people[key], words = new Set(nameWords(recipientLabel(key)));
  const isThem = author => (known ? normalizeRuleText(known) === normalizeRuleText(author) : nameWords(author).length > 1 && nameWords(author).every(w => words.has(w)));
  const theirs = (owed || []).filter(o => o.author && isThem(o.author) && currencyCode(o.currency, 'CAD') === curOf(line));
  if (!theirs.length) return no('May be personal');
  if (new Set(theirs.map(o => normalizeRuleText(o.author))).size > 1) return no('Fits more than one author');
  const cents = toCents(line.amount);
  const near = p => currencyCode(p.currency, 'CAD') === curOf(line) && toCents(p.amount) === cents && isThem(p.author || '') && Math.abs(dayMs(p.date) - dayMs(line.date)) <= 14 * 86400000;
  if ((payouts || []).some(near)) return no('May be recorded already');
  const due = theirs.filter(o => o.cents > 0);
  const fits = due.filter(o => o.cents === cents).map(o => [o]);
  if (due.length > 1 && due.reduce((s, o) => s + o.cents, 0) === cents) fits.push(due);
  if (!fits.length) return no('Not exactly what is owed');
  if (fits.length > 1) return no('Fits more than one book');
  return { ...yes('Exactly what was owed'), author: fits[0][0].author, books: fits[0].map(o => ({ bookId: o.bookId, cents: o.cents })) };
}

/**
 * Two lines may not both pay the same debt: the second is asked about.
 * @param {{ id: string, claims: string[], auto: boolean, why: string }[]} verdicts
 */
export function oneEach(verdicts) {
  const count = new Map();
  for (const v of verdicts) if (v.auto) for (const c of new Set(v.claims)) count.set(c, (count.get(c) || 0) + 1);
  return verdicts.map(v => (v.auto && v.claims.some(c => count.get(c) > 1) ? { ...v, auto: false, why: 'Two payments fit the same thing' } : v));
}

// ── The two weeks it only shows ──────────────────────────────────────────────

/**
 * @param {any} saved  { startedOn: 'YYYY-MM-DD', choice?: 'on' | 'off' }
 * @returns {{ mode: 'new' | 'trial' | 'choose' | 'on' | 'off', until: string }}
 *   Only 'on' may act. It never turns itself on.
 */
export function autoMode(saved, now = Date.now()) {
  if (saved?.choice === 'on' || saved?.choice === 'off') return { mode: saved.choice, until: '' };
  if (!Number.isFinite(dayMs(saved?.startedOn))) return { mode: 'new', until: '' };
  const until = localDayPlus(TRIAL_DAYS, new Date(`${saved.startedOn}T12:00:00`));
  return { mode: localDay(now) >= until ? 'choose' : 'trial', until };
}

/**
 * How often it would have been right, over the lines the owner has answered since.
 * @param {Record<string, string>} said  line id → what it would have done ("business|Office Supplies", "pay|inv:harbour:7")
 * @param {Record<string, string>} did  line id → what the owner did, in the same words
 */
export function trialScore(said, did) {
  let right = 0, total = 0;
  for (const [id, guess] of Object.entries(said || {})) {
    if (!did?.[id]) continue;
    total++;
    if (did[id] === guess) right++;
  }
  return { right, total };
}
