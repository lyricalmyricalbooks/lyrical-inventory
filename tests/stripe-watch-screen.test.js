// The background Stripe check, run in the real app against a stand-in for
// Stripe: invoices that settle themselves, card payments that become sales,
// refunds and disputes, and the summary the morning after a market day.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { appAlertEntries, clearAppAlerts, dismissAppAlert } from '../src/lib/app-alert.js';
import { localDay } from '../src/lib/calendar-day.js';

let app;
let stripe;
let asked;
let refuse;

const DAY = 86400000;
const $ = (id) => document.getElementById(id);
const state = (book) => app.main.states[book];
const live = (book) => state(book).hist.filter((h) => !h.voided);
const alert = (id) => appAlertEntries().find((a) => a.id === id);
const invoice = () => state('other').invoices[0];
const money = (key) => Number(localStorage.getItem(key));

/** A charge as Stripe sends it: minor units and seconds. */
const charge = (id, amount, over = {}) => ({
  id, amount: Math.round(amount * 100), currency: 'cad', created: Math.floor(Date.now() / 1000) - 60, status: 'succeeded', paid: true,
  billing_details: { name: `Buyer ${id}`, email: `${id}@example.com` }, metadata: {}, ...over,
});
const forBook = (id, amount, over = {}) => charge(id, amount, { metadata: { book_id: 'bk' }, ...over });
const tapped = (id, amount, description) => charge(id, amount, { description, payment_method_details: { type: 'card_present' } });

async function check(charges = [], { refunds = [], disputes = [] } = {}) {
  stripe = { charges, refunds, disputes };
  const result = await app.window.sweepStripeInvoicePayments({ force: true });
  await app.settle();
  return result;
}

/** An unpaid 60.00 invoice for one pending consignment sale. */
const unpaid = (over = {}) => ({
  invoices: [{ id: 'i1', num: 'INV-2026-7', status: 'sent', date: '2026-11-01', storeId: 7, storeName: 'Quay Books', currency: 'CA$', currencyCode: 'CAD',
    total: 60, subtotal: 60, items: [{ description: '4 copies', qty: 4, unitPrice: 15, _ledgerId: 'led-1' }], ...over }],
  ledger: [{ id: 'led-1', storeId: 7, storeName: 'Quay Books', type: 'Sale', date: '2026-11-01', qty: 4, rate: 0.6, amountDue: 60, status: 'pending', paid: 'pending' }],
  stores: [{ id: 7, name: 'Quay Books', amountOwed: 60 }],
});
const paysInvoice = (id, amount, over = {}) => charge(id, amount, { description: 'Invoice INV-2026-7', ...over });

beforeAll(async () => {
  app = await loadApp({ books: [
    makeBook({ id: 'bk', title: 'Harbour Lights', listPrice: 40 }), makeBook({ id: 'other', title: 'Night Walks', listPrice: 25 }),
  ] });
}, 30000);

beforeEach(async () => {
  app.window.IS_PUBLISHER = true;
  for (const id of ['bk', 'other']) await app.resetBook(id, { hist: [], invoices: [], ledger: [], stores: [] });
  Object.keys(localStorage).filter((k) => /^lm-(stripe|reader|market)/.test(k)).forEach((k) => localStorage.removeItem(k));
  // Automatic recording has been on for a long time on this device.
  localStorage.setItem('lm-stripe-sale-auto-since', '1');
  localStorage.setItem('lm-stripe-sale-rules-v2-since', '1');
  app.main.TAX_CENTER.settings = { stripeKey: 'rk_test_abcd1234' };
  clearAppAlerts();
  asked = [];
  refuse = {};
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const at = new URL(String(url));
    const kind = at.origin === 'https://api.stripe.com' ? at.pathname.replace('/v1/', '') : '';
    if (!(kind in stripe)) throw new Error('network disabled in tests');
    asked.push(at);
    if (refuse[kind]) return { ok: false, status: 403, json: async () => ({ error: { message: refuse[kind] } }) };
    return { ok: true, status: 200, json: async () => ({ data: stripe[kind], has_more: false }) };
  }));
});

describe('an invoice a shop paid', () => {
  it('settles itself, the sale behind it and what the shop owes, once', async () => {
    await app.resetBook('other', unpaid());
    expect(await check([paysInvoice('ch_inv', 60)])).toEqual({ settled: 1, attention: 0, books: 1 });
    expect(invoice()).toMatchObject({ status: 'paid', stripeChargeId: 'ch_inv', paidMethod: 'Stripe Checkout' });
    expect(state('other').ledger[0]).toMatchObject({ status: 'paid', paid: 'paid' });
    expect(state('other').stores[0].amountOwed).toBe(0);
    expect(alert('stripe-invoice-payments')).toMatchObject({ actionLabel: 'Review', action: ['openInvoiceFromAlert', 'i1'] });
    expect(`${alert('stripe-invoice-payments').title} ${alert('stripe-invoice-payments').detail}`).toContain('60.00');
    // The same payment is seen again on the next check, on this device or another.
    clearAppAlerts();
    expect(await check([paysInvoice('ch_inv', 60)])).toMatchObject({ settled: 0, attention: 0 });
    localStorage.removeItem('lm-stripe-reconcile');
    expect(await check([paysInvoice('ch_inv', 60)])).toMatchObject({ settled: 0, attention: 0 });
    expect(appAlertEntries()).toEqual([]);
    expect(live('other')).toEqual([]);
  });

  it('stays unpaid when the money is short, says so once, and keeps a note of it', async () => {
    await app.resetBook('other', unpaid());
    expect(await check([paysInvoice('ch_short', 20)])).toMatchObject({ settled: 0, attention: 1 });
    expect(invoice().status).toBe('sent');
    expect(state('other').stores[0].amountOwed).toBe(60);
    expect(invoice().stripePartPayments.map((p) => p.chargeId)).toEqual(['ch_short']);
    dismissAppAlert('stripe-invoice-payments');
    expect(await check([paysInvoice('ch_short', 20)])).toMatchObject({ settled: 0, attention: 0 });
    expect(alert('stripe-invoice-payments')).toBeUndefined();
    expect(invoice().stripePartPayments).toHaveLength(1);
    // Money sent back no longer counts towards the invoice.
    await check([paysInvoice('ch_short', 20, { refunded: true, amount_refunded: 2000 })]);
    expect(invoice().stripePartPayments[0].refunded).toBe(true);
  });

  it('is never settled by the right figure in another currency', async () => {
    await app.resetBook('other', unpaid());
    await check([paysInvoice('ch_eur', 60, { currency: 'eur' })]);
    expect(invoice().status).toBe('sent');
  });

  it('raises a refund of the payment that settled it, though that payment was already handled', async () => {
    await app.resetBook('other', unpaid());
    await check([paysInvoice('ch_inv', 60)]);
    clearAppAlerts();
    await check([paysInvoice('ch_inv', 60, { refunded: true, amount_refunded: 6000 })]);
    const said = appAlertEntries().find((a) => a.actionLabel === 'Open invoice');
    expect(said).toMatchObject({ tone: 'failed', action: ['openInvoiceFromAlert', 'i1'] });
    expect(`${said.title} ${said.detail}`).toContain('INV-2026-7');
  });

  it('opens from its card, and says so when it has been deleted since', async () => {
    await app.resetBook('other', unpaid());
    app.window.openInvoiceFromAlert('i1');
    expect($('tab-consignment').classList.contains('active')).toBe(true);
    app.window.openInvoiceFromAlert('gone');
    expect(app.toast()).toContain('That invoice is no longer here');
  });
});

describe('a card payment for a book', () => {
  it('becomes one sale, once, and says so', async () => {
    await check([forBook('ch_two', 80)]);
    expect(live('bk')).toMatchObject([{ qty: 2, price: 40, sheetsId: 'stripe-ch_two', chan: 'Website' }]);
    expect(state('bk').stock).toBe(98);
    expect(alert('stripe-card-sales').detail + alert('stripe-card-sales').title).toContain('Harbour Lights');
    localStorage.removeItem('lm-stripe-reconcile');
    await check([forBook('ch_two', 80)]);
    expect(live('bk')).toHaveLength(1);
  });

  it('waits for her when it is not a whole number of copies, mentioned once', async () => {
    await check([forBook('ch_odd', 33)]);
    expect(live('bk')).toEqual([]);
    expect(alert('stripe-card-sales')).toMatchObject({ actionLabel: 'Review', action: [['$stop'], ['openStripeWorklistFromAlert']] });
    clearAppAlerts();
    await check([forBook('ch_odd', 33)]);
    expect(alert('stripe-card-sales')).toBeUndefined();
  });

  it('is left alone when the switch is off, or it came before the switch was first on', async () => {
    $('stripe-sale-auto-cb').checked = false;
    app.window.toggleStripeSaleAuto();
    await check([forBook('ch_off', 40)]);
    expect(live('bk')).toEqual([]);
    $('stripe-sale-auto-cb').checked = true;
    app.window.toggleStripeSaleAuto();
    localStorage.setItem('lm-stripe-sale-auto-since', String(Date.now() + DAY));
    await check([forBook('ch_off', 40)]);
    expect(live('bk')).toEqual([]);
  });

  it('on the card reader, records each book the description names when the prices add up', async () => {
    await check([tapped('ch_tap', 105, '2 Harbour Lights + 1 Night Walks')]);
    expect(live('bk')).toMatchObject([{ qty: 2, price: 40, sheetsId: 'stripe-ch_tap', chan: 'Book Fair' }]);
    expect(live('other')).toMatchObject([{ qty: 1, price: 25, sheetsId: 'stripe-ch_tap-2', chan: 'Book Fair' }]);
    await check([tapped('ch_wrong', 99, '2 Harbour Lights + 1 Night Walks')]);
    expect(live('bk')).toHaveLength(1);
    expect(live('other')).toHaveLength(1);
    expect(alert('stripe-card-sales').actionLabel).toBe('Review');
  });
});

describe('money that went back', () => {
  const refund = (over = {}) => ({ id: 're_1', charge: 'ch_sold', amount: 4000, currency: 'cad', status: 'succeeded', ...over });

  it('offers to reverse a refunded sale, reverses it on her press, and Undo restores exactly that', async () => {
    await check([forBook('ch_sold', 40), forBook('ch_kept', 40)]);
    expect(state('bk').stock).toBe(98);
    await check([], { refunds: [refund()] });
    expect(alert('stripe-refunds')).toMatchObject({ actionLabel: 'Review refunds' });
    expect(live('bk')).toHaveLength(2);
    app.window.reverseRefundedSalesFromAlert();
    expect(live('bk').map((h) => h.sheetsId)).toEqual(['stripe-ch_kept']);
    expect(state('bk').stock).toBe(99);
    expect(state('bk').hist.find((h) => h.voided).voidedReason).toBe('Refunded in Stripe');
    app.window.undoLastReversalFromAlert();
    expect(live('bk')).toHaveLength(2);
    expect(state('bk').stock).toBe(98);
    app.window.undoLastReversalFromAlert();
    expect(app.toast()).toContain('Nothing to undo');
    // Raised once: the next check sees the same refund and stays quiet.
    clearAppAlerts();
    await check([], { refunds: [refund()] });
    expect(alert('stripe-refunds')).toBeUndefined();
  });

  it('mentions a part refund without offering to reverse the sale', async () => {
    await check([forBook('ch_sold', 40)]);
    await check([], { refunds: [refund({ amount: 500 })] });
    expect(alert('stripe-refunds')).toBeDefined();
    expect(state('bk').hist[0]).toMatchObject({ refundPartial: true, refundedSoFar: 5 });
    app.window.reverseRefundedSalesFromAlert();
    expect(live('bk')).toHaveLength(1);
  });

  it('raises a dispute once and reverses nothing', async () => {
    await check([forBook('ch_sold', 40)]);
    const dispute = { id: 'dp_1', charge: 'ch_sold', status: 'needs_response', evidence_details: { due_by: Math.floor(Date.now() / 1000) + 864000 } };
    await check([], { disputes: [dispute] });
    expect(alert('stripe-disputes').actionLabel).toBe('Open disputes in Stripe');
    expect(state('bk').hist[0]).toMatchObject({ disputeNoted: 'dp_1' });
    expect(live('bk')).toHaveLength(1);
    clearAppAlerts();
    await check([], { disputes: [dispute] });
    expect(alert('stripe-disputes')).toBeUndefined();
  });
});

describe('when it looks', () => {
  it('never runs for an author, or without a Stripe key', async () => {
    app.window.IS_PUBLISHER = false;
    expect(await check([forBook('ch_a', 40)])).toBeNull();
    app.window.IS_PUBLISHER = true;
    app.main.TAX_CENTER.settings = {};
    expect(await check([forBook('ch_a', 40)])).toBeNull();
    expect(asked).toEqual([]);
  });

  it('asks only about the time since the last check, with a day of overlap', async () => {
    const last = Date.now() - 5 * DAY;
    localStorage.setItem('lm-stripe-invoice-sweep-last', String(last));
    await check();
    expect(Number(asked[0].searchParams.get('created[gte]'))).toBe(Math.floor((last - DAY) / 1000));
    expect(money('lm-stripe-invoice-sweep-last')).toBeGreaterThan(last);
  });

  it('keeps its place when Stripe refuses, so nothing in the gap is missed', async () => {
    localStorage.setItem('lm-stripe-invoice-sweep-last', '1700000000000');
    refuse.charges = 'Invalid API key';
    expect(await check([forBook('ch_a', 40)])).toBeNull();
    expect(money('lm-stripe-invoice-sweep-last')).toBe(1700000000000);
    // And it can run again afterwards.
    refuse = {};
    await check([forBook('ch_a', 40)]);
    expect(live('bk')).toHaveLength(1);
  });

  it('still records payments when the key may not read refunds or disputes', async () => {
    refuse = { refunds: 'No permission', disputes: 'No permission' };
    expect(await check([forBook('ch_a', 40)])).not.toBeNull();
    expect(live('bk')).toHaveLength(1);
  });
});

it('sums up the last market day once, the morning after', async () => {
  const day = localDay(Date.now() - DAY);
  await app.resetBook('bk', { hist: [{ id: 1, num: 'POS-1', qty: 3, price: 40, date: day, chan: 'Book Fair', payment: { method: 'cash', currency: 'CAD', amount: 120 } }] });
  await check();
  const said = alert('market-day');
  expect(`${said.title} ${said.detail}`).toMatch(/3 cop/);
  clearAppAlerts();
  await check();
  expect(alert('market-day')).toBeUndefined();
});
