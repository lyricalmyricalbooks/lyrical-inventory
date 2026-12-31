// What the bank check does by itself, put together: every open line judged
// against the owner's rules (auto-done.js), the short code each decision is
// remembered by, and how often it was right. Pure and tested; bank-check.js
// writes things down.

import { judgeAuthorPayment, judgeCharge, judgeDeposit, oneEach, possibleDoubles, trialScore, usualAmounts } from './auto-done.js';
import { artistPayoutsForBank, currencyCode } from './bank-ledger.js';
import { etransferRecipient } from './bank-sort.js';
import { dayMs } from './calendar-day.js';
import { toCents } from './cents.js';
import { calcArtistEarnings } from './earnings.js';

const IN_BOOKS_DAYS = 7;

/** What each author is owed, one row a book. One who holds the shop's money, or was paid too much, is never "exactly owed". */
export function authorsOwed(books = {}, states = {}) {
  return Object.entries(books).filter(([id, book]) => book?.author && states[id]).map(([bookId, book]) => {
    const e = calcArtistEarnings(book, states[bookId]);
    const plain = e && e.owedToArtist > 0 && !(e.owedByArtist > 0) && !(e.publisherCutHeldByArtist > 0);
    return { author: String(book.author), bookId, cents: plain ? toCents(e.owedToArtist) : 0, currency: book.currency };
  });
}

/**
 * Every open line, judged.
 * @param {object} o
 * @param {any} o.charges  sortCharges() over every date
 * @param {any} o.plan  planReview() of its open charges
 * @param {any} o.deposits  sortDeposits() over every date
 * @param {Map<string, any>} o.history
 * @param {number} o.limit
 * @param {any[]} o.lines
 * @param {Record<string, any>} [o.depositAnswers]
 * @param {Record<string, any>} [o.books]
 * @param {Record<string, any>} [o.states]
 * @param {Set<string>} [o.locked]
 * @param {string} [o.from]  the first day still worth filing
 * @returns {Map<string, any>}  line id → { auto, why, code?, author?, books? }
 */
export function judgeAll({ charges, plan, deposits, history, limit, lines, depositAnswers = {}, books = {}, states = {}, locked = new Set(), from = '' }) {
  const usual = usualAmounts(charges.done);
  const doubles = possibleDoubles(lines);
  const loose = (charges.unmatched || []).filter(e => e && !e.bankLine);
  const inBooks = line => loose.find(e => toCents(e.amount) === toCents(line.amount) && currencyCode(e.currency, 'CAD') === currencyCode(line.currency, 'CAD')
    && Math.abs(dayMs(e.date) - dayMs(line.date)) <= IN_BOOKS_DAYS * 86400000);
  const owed = authorsOwed(books, states), payouts = artistPayoutsForBank(states, books);
  const byId = new Map((lines || []).map(l => [l.id, l]));
  // A name the bank cuts short is known once a payment to that author was recorded from it.
  const people = {};
  for (const p of payouts) {
    const who = p.bankLine && byId.get(p.bankLine) ? etransferRecipient(byId.get(p.bankLine)) : '';
    if (who && p.author) people[who] = p.author;
  }
  const out = [];
  const open = line => line.date >= from && !locked.has(line.id);
  for (const item of [...plan.ready, ...plan.ask]) {
    const { line } = item;
    if (!open(line)) continue;
    if (item.recipient && !item.hold) {
      const v = judgeAuthorPayment(line, owed, { people, payouts });
      out.push({ id: line.id, line, kind: 'author', item, name: v.author || '', claims: (v.books || []).map(b => `author:${b.bookId}`), ...v, ...(v.auto ? { code: `author|${v.books.map(b => b.bookId).sort().join('+')}` } : {}) });
    } else {
      const v = judgeCharge(item, { history, usual, doubles, limit, inBooks });
      out.push({ id: line.id, line, kind: 'charge', item, claims: [], ...v, ...(v.auto ? { code: `business|${item.suggest.category}` } : {}) });
    }
  }
  for (const row of [...deposits.ready.filter(r => !r.ans), ...deposits.review]) {
    if (!open(row.line)) continue;
    const kept = depositAnswers[row.line.id];
    const v = judgeDeposit(row, { putBack: Boolean(kept && typeof kept === 'object' && !kept.undone) });
    const m = row.bestMatch;
    out.push({ id: row.line.id, line: row.line, kind: 'match', row, claims: v.auto ? [m.id, ...(m.ids || []), ...(m.members || [])].filter(Boolean) : [], ...v, ...(v.auto ? { code: `pay|${m.id}` } : {}) });
  }
  return new Map(oneEach(out).map(v => [v.id, v]));
}

/** What the owner did with each line, in the same short codes. 'no' is a line turned down. */
export function whatWasDone({ charges, answers = {}, depositAnswers = {}, depositLinks = {} }) {
  const did = {};
  for (const [id, a] of Object.entries(answers)) if (a?.as === 'review') did[id] = 'no';
  for (const [id, a] of Object.entries(depositAnswers)) {
    if (a?.value) did[id] = `pay|${depositLinks[id]?.id || ''}`;
    else if (a && !a.undone) did[id] = 'no';
  }
  for (const item of charges.done || []) did[item.line.id] = `business|${item.expense?.cat || item.category || answers[item.line.id]?.cat || ''}`;
  for (const item of charges.aside || []) did[item.line.id] = item.as === 'author' ? `author|${(answers[item.line.id]?.books || []).map(b => b.bookId).sort().join('+')}` : item.as;
  return did;
}

/** How the two weeks went, from the notes kept beside each line. */
export function trialResult(auto, did) {
  return trialScore(Object.fromEntries(Object.entries(auto || {}).filter(([, a]) => a?.said).map(([id, a]) => [id, a.said])), did);
}

/** The lines the app did and nobody has changed since. */
export function doneForYou(auto, did, lines) {
  const byId = new Map((lines || []).map(l => [l.id, l]));
  return Object.entries(auto || {}).filter(([id, a]) => a?.done && a.code === did[id] && byId.has(id)).map(([id, a]) => ({ ...a, id, line: byId.get(id) }));
}
