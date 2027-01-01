// Card payments that can become sales without anyone pressing Record.
//
// WHY THIS EXISTS
// A customer paying by scanning a book's payment QR code — at a fair table, or
// from the printed sales tracker — pays through a Stripe link the app itself
// made, tagged with the book it sells. The app has always known which book that
// was, and still waited for the publisher to open the Stripe worklist and
// confirm it. Until she did, stock and revenue were both wrong.
//
// This decides which of those payments can be recorded on their own, and says
// why the others cannot. Pure — no ledger, no network — so the rules can be
// tested directly; features/stripe-auto-sales.js does the recording, through the same function the
// worklist's Record button uses.
import { roundCents } from './money.js';

/** A sale this large is unusual enough that a person should confirm it. */
export const MAX_AUTO_QTY = 20;

const REASONS = {
  'no-book': 'A card payment came in without saying which book it was for',
  'maybe-rung-up': 'It matches a sale already rung up by hand, so it may be the same sale',
  currency: 'It was paid in another currency and the day’s exchange rate couldn’t be fetched yet — the app will try again',
  amount: 'The amount isn’t a whole number of copies at the book’s price',
  'no-price': 'The book has no price set',
  'too-many': 'It’s an unusually large order',
};

export function stripeReviewReasonText(reason) {
  return REASONS[reason] || 'It needs you to check it';
}

/**
 * What to do with one Stripe payment.
 *
 *   { action: 'record', bookId, qty }  — record it now.
 *   { action: 'review', reason }       — leave it in the worklist and say why.
 *   { action: 'skip' }                 — not this feature's business.
 *
 * `autoSince` is the moment automatic recording was first switched on. Payments
 * before it are left alone: the worklist may hold months of charges the
 * publisher entered by hand long ago, and recording those now would count every
 * one of them twice.
 */
export function stripeSalePlan(payment = {}, /** @type {{ classification?: Record<string, any>, book?: import('../types/ledger').Book, bookCurrency?: string, likelyLogged?: boolean, autoSince?: number, conversionRate?: any }} */ {
  classification = {},
  book = null,
  bookCurrency = '',
  likelyLogged = false,
  autoSince = 0,
  conversionRate = null,
} = {}) {
  if (!payment || payment.refunded || payment.disputed) return { action: 'skip' };
  if (classification.kind !== 'direct') return { action: 'skip' };
  if (!(Number(payment.created) >= Number(autoSince || 0))) return { action: 'skip' };

  const bookId = classification.bookId || '';
  if (!bookId || !book) {
    // Only a card tapped in person is worth raising. Any other untagged charge
    // is somebody else's business (a website order, a donation) and already
    // sits in the worklist for whoever wants it.
    return payment.cardPresent ? { action: 'review', reason: 'no-book' } : { action: 'skip' };
  }
  if (likelyLogged) return { action: 'review', reason: 'maybe-rung-up' };

  const currency = String(payment.currency || '').toUpperCase();
  const foreign = bookCurrency && currency !== String(bookCurrency).toUpperCase();
  if (foreign && (!(conversionRate > 0) || !Number.isFinite(conversionRate))) return { action: 'review', reason: 'currency' };

  // Counted in the money the customer paid wherever the app knows what a copy
  // cost in it. A converted amount almost never lands on the list price to the
  // cent, so converting first would send every such sale back for review.
  const unit = paidUnitPrice(payment, book, bookCurrency);
  let qty;
  if (unit) {
    qty = wholeCopies(payment.amount, unit.price);
  } else {
    const price = Number(book.listPrice);
    if (!(price > 0)) return { action: 'review', reason: 'no-price' };
    const convertedAmount = foreign ? roundCents(Number(payment.amount) * conversionRate) : Number(payment.amount);
    qty = wholeCopies(convertedAmount, price);
  }
  if (!qty) return { action: 'review', reason: 'amount' };
  if (qty > MAX_AUTO_QTY) return { action: 'review', reason: 'too-many' };
  return { action: 'record', bookId, qty };
}

// Every payment link the app makes for a book at a set price says that price
// in its description: "Un Fantastico Altrove (EUR 40.00)".
const LINK_PRICE = /\(([A-Z]{3}) (\d+(?:\.\d{1,2})?)\)\s*$/;

/**
 * What one copy cost in the currency the customer paid, when the app knows it
 * for certain — so a sale in euros is counted in euros, not guessed through an
 * exchange rate. Strongest first:
 *
 *   1. the price written on the app's own fixed-price payment link (those
 *      links carry `override: 'true'` and sell exactly one copy each);
 *   2. the book's list price, when the payment is in the book's own currency;
 *   3. the price the book was given in that currency for its payment QR code.
 *
 * Returns { price, source } or null.
 */
export function paidUnitPrice(payment = {}, book = null, bookCurrency = '') {
  if (!payment || !book) return null;
  const currency = String(payment.currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  if (payment.metadata?.override === 'true') {
    const match = LINK_PRICE.exec(String(payment.description || ''));
    if (match && match[1] === currency && Number(match[2]) > 0) return { price: Number(match[2]), source: 'link' };
  }
  if (currency === String(bookCurrency || '').toUpperCase()) {
    const price = Number(book.listPrice);
    return price > 0 ? { price, source: 'list' } : null;
  }
  const set = Number(book.priceOverrides?.[currency]);
  return set > 0 && Number.isFinite(set) ? { price: set, source: 'book' } : null;
}

/**
 * The books whose price this payment buys a whole number of copies of, in the
 * currency it was paid in. A suggestion for a person to confirm, never a
 * reason to record on its own: at a fair several books often share a price.
 *
 * `bookCurrencyOf(book)` gives a book's own three-letter currency.
 */
export function booksFittingAmount(payment = {}, books = {}, bookCurrencyOf = (/** @type {any} */ _book) => '') {
  if (!payment || !(Number(payment.amount) > 0)) return [];
  return Object.values(books || {}).filter(book => {
    if (!book?.id) return false;
    const unit = paidUnitPrice(payment, book, bookCurrencyOf(book));
    const qty = unit ? wholeCopies(payment.amount, unit.price) : 0;
    return qty >= 1 && qty <= MAX_AUTO_QTY;
  }).map(book => book.id);
}

/**
 * Which book the Stripe worklist should pick in advance for a payment, and why.
 * Strongest first: the book the payment link was tagged with, the one title
 * typed on the card reader, then the only book whose price fits the amount.
 * Returns { bookId, why: 'tag' | 'named' | 'price' } or null.
 *
 * `named` is what booksInDescription found in the payment's description.
 */
export function suggestedBook({ taggedId = '', named = [], fits = [] } = {}) {
  if (taggedId) return { bookId: taggedId, why: 'tag' };
  const names = (Array.isArray(named) ? named : []).filter(line => line?.bookId);
  if (names.length === 1) return { bookId: names[0].bookId, why: 'named' };
  // Two titles typed means a mixed sale: the price of one book says nothing.
  if (names.length > 1) return null;
  const list = Array.isArray(fits) ? fits.filter(Boolean) : [];
  return list.length === 1 ? { bookId: list[0], why: 'price' } : null;
}

/** Whole copies `amount` pays for at `price` (to the cent), or 0 when it isn't a whole number of them. */
export function wholeCopies(amount, price) {
  // In whole cents, so "within a cent" isn't decided by floating-point dust.
  const paid = Math.round(Number(amount) * 100);
  const each = Math.round(Number(price) * 100);
  if (!(each > 0) || !Number.isFinite(paid)) return 0;
  const qty = Math.round(paid / each);
  return qty >= 1 && Math.abs(paid - qty * each) <= 1 ? qty : 0;
}

/** What the alert says once a sweep has recorded what it could. */
export function describeCardSales(outcomes = []) {
  const list = (Array.isArray(outcomes) ? outcomes : []).filter(Boolean);
  const recorded = list.filter(o => o.action === 'record');
  const review = list.filter(o => o.action === 'review');
  if (!recorded.length && !review.length) return { count: 0, title: '', detail: '', needsYou: false };

  const parts = [];
  if (recorded.length === 1) {
    const [o] = recorded;
    parts.push(o.books > 1
      ? `${o.qty} copies of ${o.bookTitle} paid by card and recorded.`
      : `${o.qty} × ${o.bookTitle} paid by card and recorded. ${o.stockLeft} left in stock.`);
  } else if (recorded.length) {
    const copies = recorded.reduce((sum, o) => sum + (o.qty || 0), 0);
    parts.push(`${recorded.length} card payments recorded — ${copies} cop${copies === 1 ? 'y' : 'ies'} in all.`);
  }
  if (review.length === 1) {
    parts.push(`${stripeReviewReasonText(review[0].reason)}.`);
  } else if (review.length) {
    parts.push(`${review.length} more need you to check them.`);
  }

  return {
    count: list.length,
    needsYou: review.length > 0,
    title: recorded.length
      ? (recorded.length === 1 ? 'Card sale recorded' : `${recorded.length} card sales recorded`)
      : (review.length === 1 ? 'A card payment needs you' : `${review.length} card payments need you`),
    detail: parts.join(' '),
  };
}

// ─── A card-reader tap that names its book ────────────────────────────────
//
// A tap on a card reader reaches the app as an amount and a description, and
// nothing else. The description is the one field the seller can type into at
// the moment of sale (the Stripe app's "Add description"), so a title typed
// there is how a reader sale can say which book it was. Exactly one catalogue
// title has to appear in it; a description naming two books, or none, is not
// read as either.

const normalize = (value) => String(value ?? '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

/** The one catalogue book a payment description names, or '' when none or several. */
export function bookNamedIn(text, books = {}) {
  const haystack = ` ${normalize(text)} `;
  if (!haystack.trim()) return '';
  const hits = new Set();
  Object.values(books || {}).forEach(book => {
    const title = normalize(book?.title);
    // Very short titles would match inside ordinary words.
    if (!book?.id || title.length < 4) return;
    if (haystack.includes(` ${title} `)) hits.add(book.id);
  });
  return hits.size === 1 ? [...hits][0] : '';
}

// ─── A recorded sale whose money went back ────────────────────────────────

/**
 * Which refunds reach a sale this app recorded from a Stripe payment.
 *
 * `sales` are the ledger rows that came from Stripe, each with the charge it
 * was recorded from. A full refund is offered for reversal; a partial one is
 * only mentioned, because the copies may well have stayed sold (a discount
 * given after the fact, a postage refund) and guessing how many came back
 * would be inventing a number. A refund already raised is not raised again.
 */
export function refundsToRaise(refunds = [], sales = []) {
  // One payment can be several ledger rows (a card-reader sale of two
  // different books), so sales are grouped by the charge they came from.
  const byCharge = new Map();
  (Array.isArray(sales) ? sales : []).forEach(sale => {
    if (!sale?.chargeId || sale.voided) return;
    if (!byCharge.has(sale.chargeId)) byCharge.set(sale.chargeId, []);
    byCharge.get(sale.chargeId).push(sale);
  });
  const out = [];
  const seen = new Set();
  (Array.isArray(refunds) ? refunds : []).forEach(refund => {
    if (!refund || refund.status === 'failed' || refund.status === 'canceled') return;
    const all = byCharge.get(refund.chargeId) || [];
    // A row only partly refunded before can be raised again if this refund completes it.
    // A refund with an id only adds to a total kept under another id: when the
    // earlier one was noted from the charge's own flag ('refunded'), this may be
    // that same refund, and adding it again would read a half refund as full.
    // A signal from the charge carries the real running total, so it counts
    // only when the total has grown past what was noted.
    // A refund listed with its charge's running total is judged on that total
    // whatever noted the row before.
    const total = Number(refund.chargeRefundedTotal);
    const hasTotal = refund.chargeRefundedTotal != null && Number.isFinite(total);
    const prior = all.filter(row => row.refundNoted && row.refundPartial && (refund.id ? refund.id !== row.refundNoted : true) && (hasTotal
      ? total > (Number(row.refundedSoFar) || 0) + 0.005
      : refund.id && row.refundNoted !== 'refunded'));
    const rows = all.filter(row => !row.refundNoted).concat(prior);
    if (!rows.length || seen.has(refund.chargeId)) return;
    seen.add(refund.chargeId);
    const paid = rows.reduce((sum, row) => sum + (Number(row.paidAmount) || 0), 0);
    const earlier = prior.reduce((max, row) => Math.max(max, Number(row.refundedSoFar) || 0), 0);
    const back = Number(refund.chargeRefundedTotal ?? (earlier + (Number(refund.amount) || 0))) || 0;
    const full = refund.fullyRefunded === true || (paid > 0 && back >= paid - 0.005);
    rows.forEach(row => {
      // Rows already alerted as partial stay quiet unless this refund finishes the job.
      if (row.refundNoted && !full) return;
      out.push({ ...row, refundId: refund.id || '', refunded: back, full });
    });
  });
  return out;
}

// ─── A recorded sale the customer disputed with their bank ────────────────

/**
 * Which disputes (chargebacks) reach a sale this app recorded from a Stripe
 * payment and haven't been raised yet. Nothing is reversed: the money is only
 * held while the dispute runs, and the publisher may well win it.
 *
 * `disputes` are { id, chargeId, amount, currency, status, dueBy }; `sales`
 * are the ledger rows from stripeRecordedSales(), each with `disputeNoted`.
 */
export function disputesToRaise(disputes = [], sales = []) {
  const byCharge = new Map();
  (Array.isArray(sales) ? sales : []).forEach(sale => {
    if (!sale?.chargeId || sale.voided) return;
    if (!byCharge.has(sale.chargeId)) byCharge.set(sale.chargeId, []);
    byCharge.get(sale.chargeId).push(sale);
  });
  const out = [];
  const seen = new Set();
  (Array.isArray(disputes) ? disputes : []).forEach(dispute => {
    if (!dispute?.chargeId || seen.has(dispute.chargeId)) return;
    const mark = dispute.id || 'disputed';
    const rows = (byCharge.get(dispute.chargeId) || []).filter(row => row.disputeNoted !== mark
      // A dispute first seen only as a flag on the charge has no id yet; once
      // that is noted, the same dispute seen later with its id is not news.
      && !(row.disputeNoted === 'disputed' && dispute.id));
    if (!rows.length) return;
    seen.add(dispute.chargeId);
    rows.forEach(row => out.push({ ...row, disputeId: dispute.id || '', dueBy: Number(dispute.dueBy) || 0 }));
  });
  return out;
}

/** What the alert says about disputed sales. `dueText(ms)` formats the reply deadline. */
export function describeDisputes(items = [], dueText = (/** @type {number} */ _ms) => '') {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  if (!list.length) return { count: 0, title: '', detail: '' };
  const charges = new Set(list.map(item => item.chargeId));
  const soonest = list.map(item => item.dueBy).filter(due => due > 0).sort((a, b) => a - b)[0];
  const due = soonest ? dueText(soonest) : '';
  const head = charges.size === 1
    ? `A customer disputed the ${list.map(item => item.bookTitle).filter((t, i, all) => all.indexOf(t) === i).join(' and ')} card sale with their bank.`
    : `${charges.size} card sales were disputed with the customers’ banks.`;
  return {
    count: charges.size,
    title: charges.size === 1 ? 'A card sale is being disputed' : `${charges.size} card sales are being disputed`,
    detail: `${head} Stripe is holding the money until it’s settled${due ? `. Reply in Stripe by ${due}, or the customer wins by default.` : '. Reply in Stripe before its deadline, or the customer wins by default.'} The sale stays in your books for now.`,
  };
}

/** What the alert says about refunded sales. */
export function describeRefunds(items = []) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const full = list.filter(item => item.full);
  const partial = list.filter(item => !item.full);
  if (!list.length) return { count: 0, title: '', detail: '', canReverse: false };

  const parts = [];
  if (full.length === 1) {
    const [s] = full;
    parts.push(`${s.qty} × ${s.bookTitle} was refunded in full. Reversing it puts ${s.qty === 1 ? 'the copy' : `the ${s.qty} copies`} back in stock and takes the sale out of your earnings.`);
  } else if (full.length) {
    const copies = full.reduce((sum, s) => sum + (Number(s.qty) || 0), 0);
    parts.push(`${full.length} card sales were refunded in full (${copies} cop${copies === 1 ? 'y' : 'ies'}). Reversing them puts the stock back and takes them out of your earnings.`);
  }
  if (partial.length) {
    parts.push(`${partial.length === 1 ? `Part of the ${partial[0].bookTitle} sale was` : `${partial.length} sales were partly`} refunded — check whether any copies came back.`);
  }
  return {
    count: list.length,
    title: full.length
      ? (full.length === 1 ? 'A card sale was refunded' : `${full.length} card sales were refunded`)
      : 'A card sale was partly refunded',
    detail: parts.join(' '),
    canReverse: full.length > 0,
    reverseLabel: full.length === 1 ? 'Reverse it' : `Reverse all ${full.length}`,
  };
}
