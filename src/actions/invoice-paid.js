// Money from a shop: one of its sales paid, or an invoice with every sale on it, and either of those made owed again.
//
// Each of these moves the ledger row, its twin in the order history, what the shop owes and the invoice together, and
// sends the sale's row to the Google Sheet once it is saved.
import { BOOKS } from '../core/store.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { getInvoiceSettings } from '../core/invoice-records.js';
import { ledgerById, settleLedgerSalePaid } from '../core/store-ledger.js';
import { hasBackend } from '../lib/cloud-api.js';
import { consignmentSyncPayload, histMirrorForLedger } from '../lib/consignment.js';
import { splitConsignmentPayment } from '../lib/consignment-fx.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { afterwards, changeBook, sendRow } from './change-book.js';

/** Stop a Stripe link taking money. Inside a change it waits until that has worked: a link can't be switched on again. */
export function deactivateStripePaymentLink(paymentLinkId) {
  afterwards(() => switchOffPaymentLink(paymentLinkId));
}

async function switchOffPaymentLink(paymentLinkId) {
  const key = (getInvoiceSettings().stripeKey || '').trim();
  if (!key || !paymentLinkId) return;
  try {
    const params = new URLSearchParams();
    params.set('active', 'false');
    await fetch(`https://api.stripe.com/v1/payment_links/${encodeURIComponent(paymentLinkId)}`, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
  } catch (e) { /* best effort */ }
}

/**
 * Mark one invoice paid, and everything that goes with it.
 *
 * Headless on purpose: no confirm dialog, no `currentViewInvoiceId`, no
 * re-render, so it can be called for an invoice nobody is looking at. The form
 * keeps its question and its refresh and hands the change to this; the
 * background Stripe sweep calls the same function.
 *
 * Only this and maybeAutoPayInvoiceForLedger below write `inv.status = 'paid'`.
 * A third by copy-paste is exactly how the invoice and the store's owed balance
 * quietly stop agreeing with each other.
 *
 * `chargeId` stamps the Stripe charge that settled it. That stamp is the durable
 * idempotency marker: the browser's own memory of handled charges is per-device
 * localStorage, so on a second device it would happily settle the same invoice
 * again. The invoice travels with the stamp.
 *
 * Renders are left to the caller so a sweep settling three invoices repaints
 * once rather than three times. Returns true when it changed something.
 */
export function applyInvoicePaid(inv, bookId, s, { method = '', chargeId = '', paidAt = Date.now() } = {}) {
  if (!inv || !s) return false;
  changeBook(bookId, 'Invoice paid', () => {
    inv.status = 'paid';
    inv.paidAt = paidAt;
    inv.paidMethod = method || invoicePaidMethod(inv, BOOKS[bookId]);
    if (chargeId) inv.stripeChargeId = chargeId;
    // best-effort: deactivate the Stripe Payment Link so it can't be paid twice
    if (inv.stripe?.paymentLinkId) deactivateStripePaymentLink(inv.stripe.paymentLinkId);
    // settle any linked pending ledger entries via the canonical helper, so the
    // ledger row, store owed, and hist mirror paidState all flip together.
    const ledger = ledgerById(s);
    for (const it of (inv.items || [])) {
      if (it._ledgerId) {
        const e = ledger.get(it._ledgerId);
        if (e) settleLedgerSalePaid(s, e);
      }
    }
  });
  return true;
}

// Decision #1: when the last unpaid linked sale of an invoice becomes paid via
// the ledger, auto-flip the invoice to PAID. Only flips draft/sent invoices; skips
// cancelled/already-paid and invoices with zero resolvable (non-voided) sales.
export function maybeAutoPayInvoiceForLedger(s, e) {
  if (!e || !e.invoiceId) return;
  const inv = (s.invoices || []).find(i => i.id === e.invoiceId);
  if (!inv || (inv.status !== 'draft' && inv.status !== 'sent')) return;
  // ⚡ Bolt Optimization: Loop fusion - Combine map, filter, and some into a single loop
  // to avoid intermediate array allocations and multiple passes over the ledger.
  let hasLinked = false;
  let allPaid = true;
  const ledger = ledgerById(s);
  for (const it of (inv.items || [])) {
    if (it._ledgerId) {
      const e = ledger.get(it._ledgerId);
      if (e && !e.voided) {
        hasLinked = true;
        if (e.status !== 'paid') {
          allPaid = false;
          break; // Early exit once an unpaid linked sale is found
        }
      }
    }
  }

  if (!hasLinked || !allPaid) return;
  inv.status = 'paid'; inv.paidAt = Date.now(); inv.paidMethod = 'Ledger';
  // Paid now, so its Stripe link must stop taking money (as applyInvoicePaid does).
  if (inv.stripe?.paymentLinkId) deactivateStripePaymentLink(inv.stripe.paymentLinkId);
}

/** A shop sale's row, as the Google Sheet should now show it. */
export function sendShopSaleRow(book, e) {
  if (hasBackend('sheets', sheetsUrl) && e.sheetsId) sendRow(() => consignmentSyncPayload(book, e));
}

// Only stamp a payment that tells you something the row doesn't already: another currency, or a different amount than was owed.
const saysMore = (rec, bookCode) => rec.currency !== bookCode || Math.abs(rec.difference) >= 0.01;

/**
 * Settle an invoice with what actually arrived: share it across the linked sales BEFORE settling (settling is what takes
 * them off the pending list), then settle through the one writer. `t` is what invoicePaymentTarget found.
 */
export function recordInvoicePayment(t, rec, { method = '' } = {}) {
  changeBook(t.bookId, 'Invoice paid', () => {
    const parts = splitConsignmentPayment(rec, t.rows);
    t.rows.forEach((e, i) => { if (saysMore(parts[i], t.bookCode)) e.payment = parts[i]; });
    if (rec.currency !== t.bookCode || Math.abs(rec.amount - t.expected.amount) >= 0.01 || rec.currency !== t.expected.currency) t.inv.payment = rec;
    applyInvoicePaid(t.inv, t.bookId, t.s, { method });
    for (const e of t.rows) sendShopSaleRow(t.book, e);
  });
}

/**
 * One shop sale is paid, and so is its invoice when it was the last unpaid sale on it. `rec` is what arrived, when asked.
 * `result.ok` is false when it was not waiting to be paid; `result.owed` is what the shop's balance dropped by.
 */
export function payShopSale(bookId, e, rec = null) {
  return changeBook(bookId, 'Shop sale paid', (s, book) => {
    const shop = (s.stores || []).find((x) => x.id === e.storeId);
    const before = Number(shop?.amountOwed) || 0;
    if (!settleLedgerSalePaid(s, e)) return { ok: false };
    if (rec && saysMore(rec, getBookCurrencyCode(book))) e.payment = rec;
    maybeAutoPayInvoiceForLedger(s, e);
    sendShopSaleRow(book, e);
    return { ok: true, owed: roundCents(before - (Number(shop?.amountOwed) || 0)) };
  });
}

/** A paid shop sale is owed again, with `owed` back on the shop's balance. */
export function oweShopSale(bookId, e, owed) {
  return changeBook(bookId, 'Shop sale owed again', (s, book) => {
    const shop = (s.stores || []).find((x) => x.id === e.storeId);
    e.status = 'pending';
    e.paid = 'pending';
    if (shop) shop.amountOwed = roundCents((Number(shop.amountOwed) || 0) + owed);
    const twin = histMirrorForLedger(s, e);
    if (twin) twin.paidState = 'pending';
    sendShopSaleRow(book, e);
  });
}

export function isDynamicStripeLink(inv) { return !!(inv && inv.stripe && inv.stripe.url); }

/** How the invoice was settled, when the caller has nothing better to say. */
export function invoicePaidMethod(inv, book) {
  return isDynamicStripeLink(inv) ? 'Stripe Checkout'
    : (inv.paymentLink && /buy\.stripe\.com/i.test(inv.paymentLink)) ? 'Stripe'
      : (inv.paymentLink && /paypal/i.test(inv.paymentLink)) ? 'PayPal'
        : ((book || {}).stripeLink ? 'Stripe' : 'Other');
}
