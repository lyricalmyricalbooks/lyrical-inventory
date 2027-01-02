// One list out of everything about money that waits for an answer: bank charges, receipts from email, and card payments with
// no book. A charge and the receipt that came for it are one question. Pure: what each answer writes stays with the page
// that owns it (Bank check, the review list, Stripe).
import { fromCents, toCents } from './cents.js';
import { daysBetween } from './fair-plan.js';
import { allocate } from './invoices.js';

const PAIR_DAYS = 7;
/** Words that say nothing about which shop it is. */
const PLAIN = new Set(['the', 'and', 'inc', 'ltd', 'llc', 'com', 'www', 'pos', 'purchase', 'payment', 'store', 'shop', 'canada', 'toronto', 'visa', 'debit', 'interac']);
const wordsOf = (/** @type {string} */ name) => new Set(String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !PLAIN.has(w) && !/^\d+$/.test(w)));

/** Whether two names are the same shop's: they share a word that means something, or one begins with the other's. */
export function sameShop(/** @type {string} */ a, /** @type {string} */ b) {
  const left = [...wordsOf(a)], right = [...wordsOf(b)];
  return left.some((x) => right.some((y) => x === y || (Math.min(x.length, y.length) > 4 && (x.startsWith(y) || y.startsWith(x)))));
}

/**
 * The receipt that came for each waiting charge: the same money to the cent, within a week, from the same shop. Each receipt
 * goes to one charge, the nearest day first, and a tie is nobody's.
 * @param {any[]} lines @param {any[]} receipts review items with their draft @returns {Map<string, any>} charge id → receipt
 */
export function receiptsForCharges(lines, receipts) {
  const pairs = [];
  for (const l of lines) {
    for (const r of receipts) {
      const d = r.draft;
      if (!d || d.amountUnknown || !d.date || toCents(Number(d.amount) || 0) !== toCents(l.amount) || String(d.currency || 'CAD').toUpperCase() !== String(l.currency).toUpperCase()) continue;
      const gap = Math.abs(daysBetween(d.date, l.date));
      if (gap <= PAIR_DAYS && sameShop(l.name, d.vendor)) pairs.push({ l, r, gap });
    }
  }
  const out = new Map(), taken = new Set();
  for (const p of pairs.sort((a, b) => a.gap - b.gap)) {
    if (out.has(p.l.id) || taken.has(p.r.key)) continue;
    const tie = pairs.some((q) => q !== p && q.gap === p.gap && ((q.l.id === p.l.id && !taken.has(q.r.key)) || (q.r.key === p.r.key && !out.has(q.l.id))));
    if (tie) continue;
    out.set(p.l.id, p.r); taken.add(p.r.key);
  }
  return out;
}

const isOpen = (/** @type {any} */ l) => !l.locked && (l.place === 'waiting' || l.place === 'maybe');

/**
 * One charge shared between books: what was typed for a book stays, and the rest is shared evenly between the others, to the
 * cent. It can be filed when every book has something and nothing is left over.
 * @param {number} amount @param {string[]} books '' is the press @param {Record<string, string | number>} typed
 * @returns {{ parts: { bookId: string, amount: number }[], left: number, ok: boolean }} `left` is under 0 when too much was given out
 */
export function shareOut(amount, books, typed = {}) {
  const fixed = books.filter((b) => b in typed), open = books.filter((b) => !(b in typed));
  const sum = new Map(fixed.map((b) => [b, Math.max(0, toCents(Number(typed[b]) || 0))]));
  const rest = toCents(amount) - [...sum.values()].reduce((n, c) => n + c, 0);
  allocate(fromCents(Math.max(0, rest)), open.map(() => 1)).forEach((part, i) => sum.set(open[i], toCents(part)));
  const left = open.length ? Math.min(0, rest) : rest;
  return { parts: books.map((bookId) => ({ bookId, amount: fromCents(sum.get(bookId) || 0) })), left: fromCents(left), ok: books.length > 1 && left === 0 && books.every((b) => (sum.get(b) || 0) > 0) };
}

/**
 * Everything to answer, each thing once: what one press can answer comes first, then the newest. `skip` holds the ids put off for now, which go to the end; `sure` the
 * bank lines one press already covers, which are left out.
 * @param {{ lines?: any[], reviews?: any[], payments?: any[], twice?: any[], lost?: any[], sure?: Set<string>, skip?: string[] }} from
 * @returns {{ id: string, kind: 'charge' | 'deposit' | 'receipt' | 'label' | 'double' | 'twice' | 'lost' | 'payment', date: string, name: string, amount: number, currency: string, line?: any, review?: any, filed?: any, pay?: any, find?: any, gone?: any }[]}
 */
export function toSort({ lines = [], reviews = [], payments = [], twice = [], lost = [], sure = new Set(), skip = [] }) {
  const open = lines.filter((l) => isOpen(l) && !sure.has(l.id));
  const waiting = reviews.filter((r) => r.kind === 'receipt' && !r.duplicate);
  const pairs = receiptsForCharges(open.filter((l) => l.out && !l.maybe && !l.bill), waiting);
  const paired = new Set([...pairs.values()].map((r) => r.key));
  // A receipt for a charge that is a cost already is that cost's proof, never a second cost.
  const filed = new Map([...receiptsForCharges(lines.filter((l) => l.out && !isOpen(l) && l.as === 'business'), reviews.filter((r) => r.kind === 'receipt' && !paired.has(r.key)))].map(([id, r]) => [r.key, lines.find((l) => l.id === id)]));
  /** @type {any[]} */
  const all = [
    ...open.map((l) => ({ id: `line:${l.id}`, kind: l.out ? 'charge' : 'deposit', date: l.date, name: l.name, amount: l.amount, currency: l.currency, line: l, review: pairs.get(l.id) || null })),
    ...reviews.filter((r) => !paired.has(r.key)).map((r) => ({ id: `review:${r.key}`, kind: r.kind, date: r.draft?.date || r.date || '', name: r.draft?.vendor || r.title, amount: r.draft?.amountUnknown ? 0 : Number(r.draft?.amount) || 0, currency: String(r.draft?.currency || 'CAD').toUpperCase(), review: r, filed: filed.get(r.key) || null })),
    ...payments.map((p) => ({ id: `pay:${p.id}`, kind: 'payment', date: p.date, name: p.customer || p.description || 'A card payment', amount: Number(p.amount) || 0, currency: p.currency, pay: p })),
    ...twice.map((f) => ({ id: `twice:${f.id}`, kind: 'twice', date: f.drop.date, name: f.shop?.name || f.drop.desc || f.keep.desc || 'A cost', amount: Number(f.amount) || 0, currency: f.currency, find: f })),
    ...lost.flatMap((f) => { const l = lines.find((line) => line.id === f.id); return l ? [{ id: `lost:${f.id}`, kind: 'lost', date: l.date, name: l.name, amount: f.amount, currency: l.currency, line: l, gone: f }] : []; }),
  ];
  const at = (/** @type {any} */ x) => skip.indexOf(x.id);
  const easy = (/** @type {any} */ x) => (x.kind === 'payment' || questionFor(x).yes ? 0 : 1);
  return all.sort((a, b) => at(a) - at(b) || easy(a) - easy(b) || String(b.date).localeCompare(String(a.date)) || b.amount - a.amount);
}

const WHAT = { personal: 'personal', transfer: 'between your own accounts', cash: 'cash for the business' };
/**
 * The one question a thing asks, and what Yes means. `yes` is '' when only the owner can say.
 * @param {ReturnType<typeof toSort>[number]} x @param {string} bookTitle the book it would go on, if one is picked
 * @returns {{ ask: string, yes: string, how: string, file: string }} `how` is the press that says yes, `file` the category
 */
export function questionFor(x, bookTitle = '') {
  const onBook = bookTitle ? ` for ${bookTitle}` : '';
  if (x.kind === 'charge') {
    const l = x.line, d = x.review?.draft, cat = d?.category || (l.guess === 'business' ? l.guessCat : '');
    if (l.maybe) return { ask: `Is this the cost you already have: ${l.maybe.label}?`, yes: 'Yes, that one', how: 'maybe', file: '' };
    if (l.bill) return { ask: `Is this your ${l.bill.name} bill?`, yes: 'Yes, it is', how: 'bill', file: '' };
    if (x.review && cat && x.review.state !== 'needs-you') return { ask: `Is this ${cat}${onBook}?`, yes: 'Yes, file it', how: 'pair', file: cat };
    if (cat) return { ask: `Is this ${cat}${onBook}?`, yes: 'Yes, file it', how: 'cat', file: cat };
    if (WHAT[l.guess]) return { ask: `Is this ${WHAT[l.guess]}?`, yes: 'Yes, it is', how: l.guess, file: '' };
    return { ask: 'What was this for?', yes: '', how: '', file: '' };
  }
  if (x.kind === 'deposit') return x.line.maybe ? { ask: `Is this ${x.line.maybe.label}?`, yes: 'Yes, it is', how: 'deposit', file: '' } : { ask: 'Where did this money come from?', yes: '', how: '', file: '' };
  if (x.kind === 'receipt') {
    const r = x.review;
    if (x.filed) return { ask: 'Is this the receipt for that charge? You already filed it.', yes: 'Yes, keep it there', how: 'onto', file: '' };
    if (r.subscription && !r.subscription.needsAnswer && !r.subscription.ambiguous) return { ask: `Is this the receipt for ${r.subscription.name}?`, yes: 'Yes, keep it there', how: 'file', file: '' };
    if (r.state === 'needs-you' || r.shippo?.needsChoice) return { ask: 'The app couldn’t read all of this one. What is it?', yes: '', how: '', file: '' };
    if (r.duplicate) return { ask: 'This cost is in your books already. Keep the receipt with it?', yes: 'Yes, keep it there', how: 'file', file: '' };
    return { ask: `Is this ${r.draft?.category || 'a business cost'}${onBook}?`, yes: 'Yes, file it', how: 'file', file: r.draft?.category || '' };
  }
  if (x.kind === 'twice') return { ask: 'Is this one purchase, in your books twice?', yes: 'Yes, keep one', how: 'twice', file: '' };
  if (x.kind === 'lost') {
    const { missing, of, like } = x.gone;
    if (missing < of) return { ask: `${missing === 1 ? 'One part' : `${missing} parts`} of this shared charge ${missing === 1 ? 'is' : 'are'} gone from your books. Was that on purpose?`, yes: '', how: '', file: '' };
    if (like) return { ask: `This was filed, but its cost is gone. Is it ${like.vendor || like.desc || 'the one below'} instead?`, yes: 'Yes, that one', how: 'lostIs', file: '' };
    return { ask: 'This was filed, but its cost is gone from your books. Put it back?', yes: 'Yes, put it back', how: 'lost', file: '' };
  }
  if (x.kind === 'double') return { ask: 'Is this the same cost counted twice?', yes: 'Yes, merge them', how: 'merge', file: '' };
  if (x.kind === 'label') return { ask: 'Which order was this label for?', yes: '', how: '', file: '' };
  return { ask: bookTitle ? `Was this a copy of ${bookTitle}?` : 'Which book was it?', yes: bookTitle ? 'Yes, record it' : '', how: bookTitle ? 'record' : '', file: '' };
}
