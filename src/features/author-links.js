// The Stripe links an author pays their publisher through: one for each sale they collected, one for all of them, and one for
// the single net amount when money is owed both ways. Made on the publisher's device and kept on the book, so the author's Pay
// button opens Stripe with the amount filled in.
import { BOOKS, activeBook, states } from '../core/store.js';
import { createStripePaymentLinkForAmount } from './stripe-links.js';
import { planArtistSettlement, pricedExpensesTag } from '../lib/artist-settlement.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { fmt, roundCents, transferAmount } from '../lib/money.js';
import { needsSettleUp } from '../lib/settle-up-view.js';
import { isPublisherSession } from '../core/session.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { getReconStripeKey } from '../core/stripe-memory.js';
import { screens } from '../core/screens.js';

// Version 2 links send the author back to the app after paying (see
// createStripePaymentLinkForAmount). Older links can't confirm a payment, so
// they're treated as missing and re-made.
const TRANSFER_LINK_VERSION = 2;
function transferPaidReturnUrl(ids) {
  return `${location.origin}${location.pathname}?transfer_paid=${encodeURIComponent(ids.join('.'))}`;
}

// ── One sale, or all of them

// Publisher-side only: make a Stripe link for exactly what the author owes on
// one transfer and keep its URL on the record, so the author's "Send" button
// opens Stripe with the amount already filled in. The Stripe key never leaves
// the publisher's device — authors only ever see the finished link.
export async function mintArtistTransferPayLink(bookId, transferId, { quiet = false } = {}) {
  if (!isPublisherSession() || !getReconStripeKey()) return null;
  const book = BOOKS[bookId];
  const s = states[bookId];
  const t = s && (s.artistTransfers || []).find(x => x.id === transferId);
  if (!book || !t) return null;
  const amt = transferAmount(t);
  if (!(amt > 0)) return null;
  if (t.payUrl && Number(t.payAmount) === amt && t.payLinkV === TRANSFER_LINK_VERSION) return t.payUrl;
  try {
    const url = await createStripePaymentLinkForAmount({
      amountMajor: amt,
      currencyCode: bookCurrencyCode(book),
      description: `${book.title} — author transfer for sale ${t.num || ''}`.trim(),
      metadata: { kind: 'artist_transfer', transfer_id: t.id, transfer_book: bookId, transfer_num: t.num || '' },
      afterPaidUrl: transferPaidReturnUrl([t.id]),
    });
    changeBook(bookId, 'Author pay link made', (now) => {
      // Looked up again: Stripe took a moment, and the sale may have been settled or synced since.
      Object.assign((now.artistTransfers || []).find(x => x.id === transferId) || {}, { payUrl: url, payAmount: amt, payLinkV: TRANSFER_LINK_VERSION });
    });
    if (bookId === activeBook) screens.renderArtistTransfers();
    if (!quiet) showToast(`✓ Stripe link ready — the author's Send button now fills in ${fmt(amt, book.currency)}`);
    return url;
  } catch (e) {
    if (!quiet) showToast(`Couldn't make the Stripe link: ${e.message}`, 'err', 5000);
    return null;
  }
}

/** The "Make Stripe link" button on the open book. */
export async function makeTransferLinkForOpenBook(transferId) {
  await mintArtistTransferPayLink(activeBook, transferId);
  mintArtistTransferBundleLink(activeBook);
}

// The Stripe link minted for this transfer, if it still matches the amount.
export function transferPayUrl(t) {
  const amt = transferAmount(t);
  return t && t.payUrl && amt != null && Number(t.payAmount) === amt && t.payLinkV === TRANSFER_LINK_VERSION ? t.payUrl : '';
}

// Approved transfers the author can pay right now.
export function payableTransfers(s) {
  return (s?.artistTransfers || []).filter(t => transferAmount(t) > 0);
}

// The "Pay all" link, if it still covers exactly what's due now.
export function transferBundleFor(s) {
  const b = s?.transferBundle;
  const due = payableTransfers(s);
  if (!b || !b.url || due.length < 2) return null;
  const ids = due.map(t => String(t.id)).sort().join(',');
  const amt = roundCents(due.reduce((a, t) => a + transferAmount(t), 0));
  return b.key === ids && Number(b.amount) === amt && b.v === TRANSFER_LINK_VERSION ? { url: b.url, amount: amt, count: due.length } : null;
}

// Publisher-side: one Stripe link for everything an author owes right now, so
// they can pay several sales in one go. Re-made whenever the set changes.
export async function mintArtistTransferBundleLink(bookId) {
  if (!isPublisherSession() || !getReconStripeKey()) return null;
  const s = states[bookId], book = BOOKS[bookId];
  if (!s || !book) return null;
  const due = payableTransfers(s);
  if (due.length < 2) return null;
  if (transferBundleFor(s)) return s.transferBundle.url;
  const key = due.map(t => String(t.id)).sort().join(',');
  if (key.length > 480) return null; // Stripe metadata values cap at 500 characters
  const amount = roundCents(due.reduce((a, t) => a + transferAmount(t), 0));
  try {
    const url = await createStripePaymentLinkForAmount({
      amountMajor: amount,
      currencyCode: bookCurrencyCode(book),
      description: `${book.title} — author transfer for ${due.length} sales`,
      metadata: { kind: 'artist_transfer', transfer_ids: key, transfer_book: bookId },
      afterPaidUrl: transferPaidReturnUrl(due.map(t => t.id)),
    });
    changeBook(bookId, 'Author pay link made', (now) => {
      now.transferBundle = { key, ids: due.map(t => t.id), amount, url, v: TRANSFER_LINK_VERSION };
    });
    if (bookId === activeBook) screens.renderArtistTransfers();
    return url;
  } catch (e) {
    console.warn('Pay-all link failed', e);
    return null;
  }
}

// ── One payment for both sides
// When the author holds sales money AND is owed earnings, they don't send the
// full sale amounts: they keep their share, the earnings owed come off, and
// one net figure changes hands — the same figure as the publisher's Settle up
// panel. This is that figure, and whether it is the author's to pay.
export function authorSettlementDue(bookId) {
  const book = BOOKS[bookId], s = states[bookId];
  const plan = book && s ? planArtistSettlement(book, s) : null;
  if (!plan || !needsSettleUp(plan.balance)) return null;
  return { plan, balance: plan.balance, payable: plan.hasWork && plan.balance.direction === 'to-publisher' && plan.balance.amount > 0 };
}
const settlementPaidKey = amount => `settle-${Math.round(roundCents(amount) * 100)}`;

// The settlement's Stripe link, if it still asks for exactly what is due now.
export function settlementLinkFor(s, due) {
  const l = s?.settlementLink;
  return due?.payable && l && l.url && Number(l.amount) === due.balance.amount && l.v === TRANSFER_LINK_VERSION ? l : null;
}

// Publisher-side: one Stripe link for the net settlement. Re-made whenever the
// amount changes. Paying it records the settlement automatically (see
// author-settling.js), but only if the amount still matches.
async function mintArtistSettlementLink(bookId) {
  if (!isPublisherSession() || !getReconStripeKey()) return null;
  const s = states[bookId], book = BOOKS[bookId];
  const due = authorSettlementDue(bookId);
  if (!s || !book || !due?.payable) return null;
  const existing = settlementLinkFor(s, due);
  if (existing) return existing.url;
  const amount = due.balance.amount;
  const key = settlementPaidKey(amount);
  try {
    const url = await createStripePaymentLinkForAmount({
      amountMajor: amount,
      currencyCode: bookCurrencyCode(book),
      description: `${book.title} — author settlement (both sides offset)`,
      // The expenses this amount paid back, so a payment that arrives after
      // another one was logged doesn't count that one as paid too.
      metadata: { kind: 'artist_transfer', settlement: '1', settlement_amount: String(amount), settlement_expenses: pricedExpensesTag(due.plan), transfer_book: bookId },
      afterPaidUrl: transferPaidReturnUrl([key]),
    });
    changeBook(bookId, 'Author pay link made', (now) => { now.settlementLink = { url, amount, key, v: TRANSFER_LINK_VERSION }; });
    if (bookId === activeBook) { screens.renderArtistTransfers(); screens.renderProfitSharingBreakdown(bookId); }
    return url;
  } catch (e) {
    console.warn('Settlement link failed', e);
    return null;
  }
}

// ── Keeping them current

const _transferLinkInFlight = new Set();
// Keep the author's one net pay link in step with what they owe. Returns
// true when the book is in settle-up mode (money running both ways), whether
// or not a link had to be made, so callers skip the per-sale links.
export function ensureSettlementLink(bookId) {
  const s = states[bookId];
  const settle = s && authorSettlementDue(bookId);
  if (!settle) return false;
  if (navigator.onLine && settle.payable && !settlementLinkFor(s, settle) && !_transferLinkInFlight.has(`${bookId}:settle`)) {
    _transferLinkInFlight.add(`${bookId}:settle`);
    // Cleared only on success, so a bad Stripe key doesn't retry every render.
    mintArtistSettlementLink(bookId).then(url => { if (url) _transferLinkInFlight.delete(`${bookId}:settle`); });
  }
  return true;
}

export function ensureTransferLinks(bookId) {
  const s = states[bookId];
  if (!s || !navigator.onLine) return;
  // Money running both ways is paid as one net amount, so per-sale links
  // (which ask for each sale in full) would quote the wrong figure.
  if (ensureSettlementLink(bookId)) return;
  const missing = payableTransfers(s).filter(t => !transferPayUrl(t) && !_transferLinkInFlight.has(`${bookId}:${t.id}`));
  const needBundle = payableTransfers(s).length >= 2 && !transferBundleFor(s) && !_transferLinkInFlight.has(`${bookId}:bundle`);
  if (!missing.length && !needBundle) return;
  missing.forEach(t => _transferLinkInFlight.add(`${bookId}:${t.id}`));
  if (needBundle) _transferLinkInFlight.add(`${bookId}:bundle`);
  (async () => {
    // A minted link is cleared from the in-flight set so a later change to the
    // amount or the "Pay all" set can re-mint it; failures stay flagged for this
    // session so a bad key doesn't loop.
    for (const t of missing) {
      if (await mintArtistTransferPayLink(bookId, t.id, { quiet: true })) _transferLinkInFlight.delete(`${bookId}:${t.id}`);
    }
    if (needBundle && await mintArtistTransferBundleLink(bookId)) _transferLinkInFlight.delete(`${bookId}:bundle`);
  })();
}
