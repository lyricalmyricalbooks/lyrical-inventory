// The Stripe payments in their piles: waiting for a book, worked out by the app, and done. The Stripe page (payments-list.js) and
// To sort on the Money page (money-sorting.js) read the same piles.
import { BOOKS } from '../core/store.js';
import { getReconMemory, getReconStripeKey } from '../core/stripe-memory.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { getBookCurrencyCode, normalizeCurrencyCode } from '../lib/money.js';
import { booksInDescription } from '../lib/sale-codes.js';
import { STRIPE_BOOK_PICKS_KEY, rememberedBook } from '../lib/stripe-book-picks.js';
import { booksFittingAmount, paidUnitPrice, suggestedBook, wholeCopies } from '../lib/stripe-sale-autorecord.js';
import { _reconLoggedPayments, _reconRecordedChargeIds, classifyStripePayment, fetchStripePaymentsForReconcile } from './stripe-payments.js';

// Copies a payment covers at the price the app knows in the paid currency —
// the price on its own payment link, or the book's — else 1 for her to set.
export function _reconDefaultQty(p, bookId) {
  const book = bookId ? BOOKS[bookId] : null;
  if (!p || !book) return 1;
  const unit = paidUnitPrice(p, book, normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'));
  return (unit && wholeCopies(p.amount, unit.price)) || 1;
}

// The book the worklist picks in advance for a payment, so recording it is one
// tap: the book its link was tagged with, the one title typed on the card
// reader, or the only book whose price the amount fits. The rules and their
// order are in lib/stripe-sale-autorecord.js. `fits` also orders the book list.
export function _reconSuggestion(p, c) {
  if (c.bookId) return { pick: { bookId: c.bookId, why: 'tag' }, fits: [] };
  if (c.kind !== 'direct') return { pick: null, fits: [] };
  const fits = booksFittingAmount(p, BOOKS, book => normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'));
  const named = p.cardPresent ? booksInDescription(p.description, BOOKS) : [];
  const pick = suggestedBook({ named, fits });
  if (pick?.why === 'named') return { pick, fits };
  // The book she picked last time for a payment like this one beats a guess
  // from the price alone.
  const remembered = rememberedBook(TAX_CENTER?.[STRIPE_BOOK_PICKS_KEY], p);
  if (remembered && BOOKS[remembered]) return { pick: { bookId: remembered, why: 'remembered' }, fits };
  return { pick, fits };
}

export function _reconIsPickable(c) {
  return !(c.kind === 'invoice') && !(c.kind === 'bigcartel' && c.scanned);
}

// Payments confirmed from "Worked out by the app" since the last sync:
// payment id → { bookId, qty, why }. They stay in that list as "✓ Confirmed".
export const _reconConfirmedNow = new Map();

/** Every payment in its pile. @param {any[]} payments @returns {{ needs: { p: any, c: any }[], matched: any[], confirmedNow: { p: any, done: any }[] }} */
export function paymentPiles(payments) {
  const mem = getReconMemory();
  const needs = [];
  const matched = [];
  const confirmedNow = [];
  // Nothing is recorded while the list is drawn, so one scan serves every row.
  const classifyCtx = { mem, recordedIds: _reconRecordedChargeIds(), logged: _reconLoggedPayments() };
  for (const p of payments) {
    const c = classifyStripePayment(p, classifyCtx);
    if (c.kind === 'recorded' && _reconConfirmedNow.has(p.id)) confirmedNow.push({ p, done: _reconConfirmedNow.get(p.id) });
    if (c.kind === 'dismissed') { matched.push({ p, c, label: 'Not a book sale', tone: 'gray', note: 'You set it aside.' }); continue; }
    if (c.kind === 'recorded') { matched.push({ p, c, label: p.disputed ? 'Disputed' : 'Recorded', tone: p.disputed ? 'red' : 'green', note: (c.bookId && BOOKS[c.bookId] ? `Recorded against ${BOOKS[c.bookId].title}.` : 'Recorded in inventory.')
      + (p.disputed ? ' The customer disputed this payment: answer it in Stripe, and if you lose, undo this sale.' : '') }); continue; }
    if (c.kind === 'artist_transfer') { matched.push({ p, c, label: 'Author transfer', tone: 'green', note: `An author sent you money for sale ${c.ref || ''} they collected. Mark it received on that book's dashboard — it is not a new sale.`.replace(/\s+/g, ' ') }); continue; }
    if (c.kind === 'likely') { matched.push({ p, c, label: 'Likely logged', tone: 'gray', note: 'Matches a sale you already recorded (same amount & date).' }); continue; }
    if (c.kind === 'website') { matched.push({ p, c, label: 'Website', tone: 'green', note: 'Comes in from your website — it reaches your books by itself (see “From your website” on the Orders tab), so there is nothing to record here.' }); continue; }
    if (p.refunded && p.fullyRefunded !== false) { matched.push({ p, c, label: 'Refunded', tone: 'gray', note: 'Refunded in Stripe — no stock to deduct.' }); continue; }
    if (c.kind === 'invoice' && c.inv && c.inv.status === 'paid') { matched.push({ p, c, label: 'Invoice paid', tone: 'green', note: `${c.ref} already marked paid.` }); continue; }
    if (c.kind === 'bigcartel' && c.applied) { matched.push({ p, c, label: 'Big Cartel', tone: 'green', note: `Order ${c.ref} already applied to stock.` }); continue; }
    needs.push({ p, c });
  }
  return { needs, matched, confirmedNow };
}

/**
 * The waiting ones in two: whose book the app could tell ("Worked out by the app", one tap each) and the ones that need a book.
 * A refunded or disputed payment always waits for the owner, whatever the app guessed.
 */
export function splitByBook(/** @type {{ p: any, c: any }[]} */ waiting) {
  const ready = [];
  const needYou = [];
  waiting.forEach(it => {
    const { pick } = _reconIsPickable(it.c) ? _reconSuggestion(it.p, it.c) : { pick: null };
    if (pick && BOOKS[pick.bookId] && !it.p.refunded && !it.p.disputed) ready.push(it);
    else needYou.push(it);
  });
  return { ready, needYou };
}

/** @type {Promise<boolean> | null} */
let asking = null;
/** The payments, without anyone pressing Sync: a free read, and only with a key saved and a connection. Nothing is recorded. */
export function loadPaymentsQuietly() {
  if (window._reconPayments || asking || navigator.onLine === false || !/^(rk|sk)_/.test(getReconStripeKey() || '')) return asking || Promise.resolve(false);
  asking = fetchStripePaymentsForReconcile().then((list) => { window._reconPayments ||= list; return true; }, () => false).finally(() => { asking = null; });
  return asking;
}
