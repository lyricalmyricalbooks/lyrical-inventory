// Marking an invoice paid, with every bookshop sale on it.
import { BOOKS } from '../core/store.js';
import { saveState } from '../core/book-saves.js';
import { getInvoiceSettings } from '../core/invoice-records.js';
import { ledgerById, settleLedgerSalePaid } from '../core/store-ledger.js';

export async function deactivateStripePaymentLink(paymentLinkId) {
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
 * Mark one invoice paid — the whole write-chain, and nothing else.
 *
 * Headless on purpose: no confirm dialog, no `currentViewInvoiceId`, no
 * re-render, so it can be called for an invoice nobody is looking at. The modal
 * keeps its confirmation and its refresh and delegates the writes here; the
 * background Stripe sweep calls the same function.
 *
 * That matters more than it looks. There were already two independent writers of
 * `inv.status = 'paid'` — this path and maybeAutoPayInvoiceForLedger — and a
 * third by copy-paste is exactly how the invoice and the store's owed balance
 * quietly stop agreeing with each other. One writer, several callers.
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
  saveState(bookId);
  return true;
}

export function isDynamicStripeLink(inv) { return !!(inv && inv.stripe && inv.stripe.url); }

/** How the invoice was settled, when the caller has nothing better to say. */
export function invoicePaidMethod(inv, book) {
  return isDynamicStripeLink(inv) ? 'Stripe Checkout'
    : (inv.paymentLink && /buy\.stripe\.com/i.test(inv.paymentLink)) ? 'Stripe'
      : (inv.paymentLink && /paypal/i.test(inv.paymentLink)) ? 'PayPal'
        : ((book || {}).stripeLink ? 'Stripe' : 'Other');
}
