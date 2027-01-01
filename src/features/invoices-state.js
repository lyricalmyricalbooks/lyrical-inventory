// The invoice being written and the one being read, and the small facts every invoice file needs.
import { invoiceHome, invoiceOwnerBook } from '../core/invoice-records.js';
import { ledgerById } from '../core/store-ledger.js';
import { BOOKS, getBook } from '../core/store.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { acceptedBookPaymentLink, getAcceptedPaymentMethodsForBook } from './book-payments.js';

/** The invoice being written, and the one being read. */
export const openInvoice = {
  // ── invoice editor state ────────────────────────────────────────────────
  writing: null,  // { editingId, items: [{description,qty,unitPrice}] }
  // ── invoice view (printable) ────────────────────────────────────────────
  viewId: null,
};

/** The one the invoice buttons act on, for a screen that shows an invoice its own way. @param {any} id */
export function pointAtInvoice(id) { openInvoice.viewId = id; }

export function effectivePaymentLink(inv) {
  const book = invoiceOwnerBook(inv);
  const acceptedMethods = getAcceptedPaymentMethodsForBook(book.id);

  if (inv.stripe && inv.stripe.url && acceptedMethods.includes('stripe')) return inv.stripe.url;

  let url = '';
  if (inv.paymentLink) {
    const isStripe = /buy\.stripe\.com/i.test(inv.paymentLink);
    const isPaypal = /paypal/i.test(inv.paymentLink);
    const isInterac = /^[^\s@]+@[^\s@]+$/.test(inv.paymentLink);
    if ((isStripe && acceptedMethods.includes('stripe')) ||
      (isPaypal && acceptedMethods.includes('paypal')) ||
      (isInterac && acceptedMethods.includes('interac'))) {
      url = inv.paymentLink;
    }
  }

  if (!url) url = acceptedBookPaymentLink(book, acceptedMethods);

  if (!url) return '';

  try {
    if (/buy\.stripe\.com/i.test(url)) {
      const u = new URL(url);
      if (!u.searchParams.has('client_reference_id')) u.searchParams.set('client_reference_id', inv.num);
      if (inv.storeEmail && !u.searchParams.has('prefilled_email')) u.searchParams.set('prefilled_email', inv.storeEmail);
      url = u.toString();
    }
  } catch (e) { }
  return url;
}

/**
 * The payment link the customer actually sees on this invoice — on the paper,
 * its QR, the email and any reminder — or '' when the publisher switched the
 * "Pay this invoice" box off for it. The link itself is kept either way
 * (Copy pay link still works), so switching the box back on needs nothing
 * re-typed.
 */
export function invoiceShownPayLink(inv) {
  if (!inv || inv.hidePayLink) return '';
  return effectivePaymentLink(inv);
}

// What paying this invoice would settle: the book that holds it, the linked
// sales still owed, and the figure they were recorded at.
export function invoicePaymentTarget(id) {
  const { inv, bookId, s } = invoiceHome(id);
  if (!inv) return null;
  const book = BOOKS[bookId] || getBook(), bookCode = getBookCurrencyCode(book);
  const invCode = normalizeCurrencyCode(inv.currencyCode || getBookCurrencyCode({ currency: inv.currency || book.currency }), bookCode);
  const rows = [];
  let sumAmountDue = 0;
  const ledger = ledgerById(s);
  for (const it of (inv.items || [])) {
    const e = it._ledgerId && ledger.get(it._ledgerId);
    if (e && e.status === 'pending' && !e.voided) {
      rows.push(e);
      sumAmountDue += (Number(e.amountDue) || 0);
    }
  }
  // What the ledger expects in the book's currency: the linked sales it will
  // clear, or — with none linked — the invoice total when it's already in
  // the book's currency. Otherwise there's nothing to measure a shortfall by.
  const baseDue = rows.length ? roundCents(sumAmountDue)
    : (invCode === bookCode ? Number(inv.total) || 0 : null);
  return { s, book, bookId, bookCode, inv, rows, baseDue, expected: { currency: invCode, amount: roundCents(Number(inv.total) || 0) }, name: inv.num || '' };
}
