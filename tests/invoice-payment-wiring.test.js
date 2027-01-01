// An invoice settling itself when Stripe says a store paid: the one writer that
// does it.
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { appSource, buildHarness } from './helpers/extract-decl.js';
import { histMirrorForLedger } from '../src/lib/consignment.js';
import { roundCents } from '../src/lib/money.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexContent = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

const CHARGE = 'ch_3Nabcdef';

/**
 * The real settle chain: applyInvoicePaid and the canonical settleLedgerSalePaid
 * it delegates to, with the true histMirrorForLedger from lib injected — so the
 * ledger row, the store's owed balance and the history mirror all move for real.
 */
function paidHarness({ book = { id: 'hound', stripeLink: '' } } = {}) {
  const saved = [];
  const deactivated = [];
  const harness = buildHarness({
    names: ['invoicePaidMethod', 'ledgerById', 'settleLedgerSalePaid', 'applyInvoicePaid'],
    deps: {
      BOOKS: { [book.id]: book },
      histMirrorForLedger,
      roundCents,
      isDynamicStripeLink: (inv) => !!(inv && inv.stripe && inv.stripe.url),
      deactivateStripePaymentLink: (id) => { deactivated.push(id); },
      changeBook: (id, what, change) => { const result = change(); saved.push(id); return { result, saved: Promise.resolve() }; },
    },
    returns: '{ applyInvoicePaid, invoicePaidMethod }',
  });
  return { ...harness, saved, deactivated };
}

/** A store owing 120.50 on one pending consignment sale, invoiced. */
function ledgerFixture() {
  const sale = {
    id: 'led-1', storeId: 7, storeName: 'Riverbend Books', type: 'Sale',
    date: '2026-09-01', qty: 5, rate: 0.6, amountDue: 120.5,
    status: 'pending', paid: 'pending', sheetsId: 'cons-1',
  };
  const mirror = {
    num: 'CONS-1', consignmentLink: true, sheetsId: 'cons-1',
    notes: 'Riverbend Books', date: '2026-09-01', qty: 5,
  };
  const inv = {
    id: 'inv-1', num: 'INV-2026-222', status: 'sent', total: 120.5,
    currency: 'CA$', currencyCode: 'CAD', storeName: 'Riverbend Books', storeId: 7,
    items: [{ description: '5 copies', qty: 5, unitPrice: 24.1, _ledgerId: 'led-1' }],
    stripe: { url: 'https://buy.stripe.com/x', paymentLinkId: 'plink_1' },
  };
  const s = {
    ledger: [sale], hist: [mirror], invoices: [inv],
    stores: [{ id: 7, name: 'Riverbend Books', amountOwed: 120.5 }],
  };
  return { s, inv, sale, mirror };
}

describe('one writer marks an invoice paid', () => {
  it('moves the invoice, the sale, the mirror and the store balance together', () => {
    // The whole point: four records that have to agree, or the consignment
    // balance quietly disagrees with the invoice it came from.
    const { s, inv, sale, mirror } = ledgerFixture();
    const { applyInvoicePaid, saved } = paidHarness();

    expect(applyInvoicePaid(inv, 'hound', s, { chargeId: CHARGE, paidAt: 111 })).toBe(true);

    expect(inv).toMatchObject({ status: 'paid', paidAt: 111, stripeChargeId: CHARGE });
    expect(sale).toMatchObject({ status: 'paid', paid: 'paid' });
    expect(mirror.paidState).toBe('paid');
    expect(s.stores[0].amountOwed).toBe(0);
    expect(saved).toEqual(['hound']);
  });

  it('decrements the store balance exactly once for one sale', () => {
    // An invoice listing the same ledger row twice must not bill the store's
    // balance twice — settleLedgerSalePaid's pending guard is what stops it.
    const { s, inv } = ledgerFixture();
    inv.items.push({ description: 'duplicate line', qty: 5, unitPrice: 24.1, _ledgerId: 'led-1' });
    const { applyInvoicePaid } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, { chargeId: CHARGE });
    expect(s.stores[0].amountOwed).toBe(0);
  });

  it('leaves a voided sale alone', () => {
    const { s, inv, sale } = ledgerFixture();
    sale.voided = true;
    const { applyInvoicePaid } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, { chargeId: CHARGE });
    expect(sale.status).toBe('pending');
    expect(s.stores[0].amountOwed).toBe(120.5);
    // The invoice still settles — the publisher was paid for it either way.
    expect(inv.status).toBe('paid');
  });

  it('does not touch a sale somebody already settled', () => {
    const { s, inv, sale } = ledgerFixture();
    sale.status = 'paid'; sale.paid = 'paid';
    s.stores[0].amountOwed = 0;
    const { applyInvoicePaid } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, { chargeId: CHARGE });
    expect(s.stores[0].amountOwed).toBe(0);
  });

  it('closes the payment link so the same invoice cannot be paid twice', () => {
    const { s, inv } = ledgerFixture();
    const { applyInvoicePaid, deactivated } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, { chargeId: CHARGE });
    expect(deactivated).toEqual(['plink_1']);
  });

  it('stamps no charge id when settled by hand', () => {
    // The stamp means "Stripe charge X settled this". A manual settle has no
    // charge behind it and must not claim one, or the sweep would later think
    // it had already applied a charge it never saw.
    const { s, inv } = ledgerFixture();
    const { applyInvoicePaid } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, {});
    expect(inv.stripeChargeId).toBeUndefined();
    expect(inv.status).toBe('paid');
  });

  it('records how it was paid, and takes the caller’s word when given', () => {
    const { s, inv } = ledgerFixture();
    const { applyInvoicePaid, invoicePaidMethod } = paidHarness();

    applyInvoicePaid(inv, 'hound', s, { method: 'Stripe Checkout' });
    expect(inv.paidMethod).toBe('Stripe Checkout');

    // And works out a sensible answer when not told.
    expect(invoicePaidMethod({ stripe: { url: 'x' } }, {})).toBe('Stripe Checkout');
    expect(invoicePaidMethod({ paymentLink: 'https://paypal.me/x' }, {})).toBe('PayPal');
    expect(invoicePaidMethod({}, { stripeLink: 'https://buy.stripe.com/y' })).toBe('Stripe');
    expect(invoicePaidMethod({}, {})).toBe('Other');
    // A book that is not in BOOKS must not throw on the way to 'Other'.
    expect(invoicePaidMethod({}, undefined)).toBe('Other');
  });

  it('refuses an invoice or a state it was not given', () => {
    const { applyInvoicePaid } = paidHarness();
    expect(applyInvoicePaid(null, 'hound', {})).toBe(false);
    expect(applyInvoicePaid({ id: 'i' }, 'hound', null)).toBe(false);
  });
});

describe('the modal delegates instead of writing its own copy', () => {
  const modal = appSource.slice(
    appSource.indexOf('async function markInvoicePaidFromView'),
    appSource.indexOf('function copyInvoicePayLink'),
  );

  // The button opens the payment form (amount, currency, date, rate actually
  // received); the form's confirm is what settles, through the shared writer.
  const confirm = appSource.slice(
    appSource.indexOf('function confirmConsignPayment'),
    appSource.indexOf('async function markHistoryConsignmentPaid'),
  );

  it('opens the payment form for this invoice', () => {
    expect(modal).toContain("openConsignPayment({ kind: 'invoice', id: inv.id, bookId })");
  });

  it('calls the shared writer', () => {
    expect(confirm).toContain('recordInvoicePayment(t, rec');
  });

  it('no longer writes the paid fields itself', () => {
    // There were already two writers of inv.status = 'paid'; a third by
    // copy-paste is how the invoice and the store's owed balance drift apart.
    for (const src of [modal, confirm]) {
      expect(src).not.toContain("inv.status = 'paid'");
      expect(src).not.toContain('inv.paidAt =');
    }
    expect(modal).not.toContain('settleLedgerSalePaid');
  });

  it('still asks before settling', () => {
    // Settling by hand is still a deliberate act; only the background path is
    // allowed to do it without asking. The form is the question now: opening
    // it writes nothing.
    expect(modal).not.toContain('applyInvoicePaid');
    expect(modal).not.toContain('saveState');
  });
});

// What the background check does with each payment is run for real in tests/stripe-watch-screen.test.js.
describe('the background Stripe check', () => {
  it('is started at boot and reachable from the Check now button', () => {
    expect(appSource).toContain('startStripeInvoiceWatch();');
    expect(appSource).toContain("if (id === 'stripe') return sweepStripeInvoicePayments({ force: true });");
  });

  it('marks the Consignment tab when Stripe stops answering', () => {
    expect(indexContent.match(/data-health-badge="stripe"/g)).toHaveLength(2);
    expect(indexContent).toMatch(/data-health-badge="stripe"[^>]*aria-label="[^"]+"/);
  });
});

describe('the zero-decimal currency list is named once', () => {
  it('is gone from main.js, which held two identical copies', () => {
    // ¥500 is 500 minor units, not 50000 — a factor of a hundred, not a
    // rounding error, so there must not be a second list to drift from.
    expect(appSource).not.toContain('_STRIPE_ZERO_DECIMAL');
    expect(appSource).toContain('isZeroDecimalCurrency(');
  });
});

describe('ledgerById', () => {
  const { ledgerById } = buildHarness({ names: ['ledgerById'], deps: {}, returns: '{ ledgerById }' });
  it('finds the same row the old per-line search did: the first one with that id', () => {
    const first = { id: 'a', n: 1 };
    const map = ledgerById({ ledger: [null, first, { id: 'a', n: 2 }, { id: 'b' }] });
    expect(map.get('a')).toBe(first);
    expect(map.get('b')).toEqual({ id: 'b' });
    expect(map.get('zz')).toBeUndefined();
  });
  it('copes with a book that has no ledger yet', () => {
    expect(ledgerById({}).size).toBe(0);
  });
});
