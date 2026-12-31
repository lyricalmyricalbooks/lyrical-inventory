// @vitest-environment jsdom
// The assistant's invoice jobs, run on the real app: bill a shop's unbilled
// sales, mark the invoice paid, and take each back without touching anything else.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { unbilledSales } from '../src/lib/invoice-actions.js';

const HARBOUR = 'harbour';
const STORE = { id: 7, name: 'Corner Books', city: 'Guelph', email: 'orders@example.com', amountOwed: 72 };
const sales = () => [
  { id: 'led-1', storeId: 7, storeName: 'Corner Books', type: 'Sale', date: '2026-09-01', qty: 2, rate: 40, amountDue: 48, status: 'pending', paid: 'pending' },
  { id: 'led-2', storeId: 7, storeName: 'Corner Books', type: 'Sale', date: '2026-09-15', qty: 1, rate: 40, amountDue: 24, status: 'pending', paid: 'pending' },
];

let app;
let jobs;
let openConsignPayment;
const state = () => app.main.states[HARBOUR];
const saved = () => app.cloud.lastSave(HARBOUR)?.state;

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: HARBOUR, title: 'Harbour Lights', currency: 'CA$', listPrice: 40 })] });
  jobs = await import('../src/agent/invoice-actions.js');
  ({ openConsignPayment } = await import('../src/features/bookshop-sales.js'));
}, 30000);

beforeEach(async () => {
  await app.resetBook(HARBOUR, { stores: [{ ...STORE }], ledger: sales(), invoices: [], invoiceSeq: 0 });
});

const bill = async (options) => {
  const preview = jobs.previewShopInvoice(HARBOUR, 7);
  const { invoice } = jobs.createShopInvoice(preview, options);
  await app.settle();
  return invoice;
};
const made = (invoice) => ({ bookId: HARBOUR, invoiceId: invoice.id, num: invoice.num, updatedAt: invoice.updatedAt });

describe('billing a shop', () => {
  it('previews without changing anything', () => {
    const preview = jobs.previewShopInvoice(HARBOUR, 7);
    expect(preview).toMatchObject({ storeName: 'Corner Books', total: 72, currency: 'CAD', email: 'orders@example.com' });
    expect(preview.lines.map((l) => l.qty)).toEqual([2, 1]);
    expect(state().invoices).toHaveLength(0);
    expect(state().ledger.some((e) => e.invoiceId)).toBe(false);
  });

  it('saves one invoice, links its sales and leaves what is owed alone', async () => {
    const invoice = await bill({ dueDate: '2026-12-31', email: 'new@example.com' });
    expect(invoice).toMatchObject({ total: 72, status: 'sent', storeEmail: 'new@example.com', dueDate: '2026-12-31' });
    expect(saved().invoices).toHaveLength(1);
    expect(state().ledger.map((e) => e.invoiceNum)).toEqual([invoice.num, invoice.num]);
    expect(state().stores[0].amountOwed).toBe(72);
    expect(unbilledSales(state())).toHaveLength(0);
    expect(() => jobs.previewShopInvoice(HARBOUR, 7)).toThrow(/Nothing is left to bill/);
  });

  it('refuses when the sales changed after the card was opened', () => {
    const preview = jobs.previewShopInvoice(HARBOUR, 7);
    state().ledger[0].amountDue = 50;
    expect(() => jobs.createShopInvoice(preview)).toThrow(/changed while you were checking/);
    expect(state().invoices).toHaveLength(0);
  });

  it('Undo removes only that invoice and frees its sales', async () => {
    state().invoices = [{ id: 'older', num: 'OLD-1', items: [], status: 'sent', total: 5 }];
    const invoice = await bill();
    jobs.removeMadeInvoice(made(invoice));
    await app.settle();
    expect(state().invoices.map((i) => i.id)).toEqual(['older']);
    expect(state().ledger.every((e) => !e.invoiceId && e.status === 'pending')).toBe(true);
    expect(unbilledSales(state())[0].amount).toBe(72);
  });

  it('Undo refuses an invoice that was edited or paid since', async () => {
    const invoice = await bill();
    const record = made(invoice);
    state().invoices[0].updatedAt += 1;
    expect(() => jobs.removeMadeInvoice(record)).toThrow(/has changed since/);
    expect(state().invoices).toHaveLength(1);
  });
});

describe('marking it paid', () => {
  it('settles the invoice and its sales exactly as the payment form does', async () => {
    const invoice = await bill();
    const snap = jobs.payInvoice(invoice.id, { amount: 72, currency: 'CAD', date: '2026-12-22', method: 'E-transfer' });
    await app.settle();
    const bySelf = JSON.parse(JSON.stringify({ ledger: state().ledger, stores: state().stores, invoice: state().invoices[0] }));
    expect(bySelf.invoice).toMatchObject({ status: 'paid', paidMethod: 'E-transfer' });
    expect(bySelf.stores[0].amountOwed).toBe(0);
    expect(snap.received).toContain('72.00');

    await app.resetBook(HARBOUR, { stores: [{ ...STORE }], ledger: sales(), invoices: [], invoiceSeq: 0 });
    const again = await bill();
    openConsignPayment({ kind: 'invoice', id: again.id, bookId: HARBOUR });
    app.window.confirmConsignPayment();
    await app.settle();
    expect(state().ledger.map((e) => [e.status, e.payment])).toEqual(bySelf.ledger.map((e) => [e.status, e.payment]));
    expect(state().stores[0].amountOwed).toBe(bySelf.stores[0].amountOwed);
    expect(state().invoices[0].payment).toEqual(bySelf.invoice.payment);
  });

  it('Undo puts the invoice, its sales and the shop back', async () => {
    const invoice = await bill();
    const before = JSON.parse(JSON.stringify(state().ledger));
    const snap = jobs.payInvoice(invoice.id, { amount: 70, currency: 'CAD', date: '2026-12-22', method: 'Cash' });
    jobs.undoPayment(snap);
    await app.settle();
    expect(state().ledger).toEqual(before);
    expect(state().invoices[0]).toMatchObject({ status: 'sent' });
    expect(state().invoices[0].paidAt).toBeUndefined();
    expect(state().invoices[0].payment).toBeUndefined();
    expect(state().stores[0].amountOwed).toBe(72);
    expect(saved().stores[0].amountOwed).toBe(72);
  });

  it('Undo leaves a later sale by the same shop owed', async () => {
    const invoice = await bill();
    const snap = jobs.payInvoice(invoice.id, { amount: 72, currency: 'CAD', date: '2026-12-22', method: 'Cash' });
    state().stores[0].amountOwed += 24;
    jobs.undoPayment(snap);
    expect(state().stores[0].amountOwed).toBe(96);
  });

  it('Undo refuses when one of its sales changed since', async () => {
    const invoice = await bill();
    const snap = jobs.payInvoice(invoice.id, { amount: 72, currency: 'CAD', date: '2026-12-22', method: 'Cash' });
    state().ledger[0].voided = true;
    expect(() => jobs.undoPayment(snap)).toThrow(/has changed since/);
    expect(state().invoices[0].status).toBe('paid');
  });

  it('will not pay twice or without an amount', async () => {
    const invoice = await bill();
    expect(() => jobs.payInvoice(invoice.id, { amount: '', currency: 'CAD' })).toThrow(/amount/);
    jobs.payInvoice(invoice.id, { amount: 72, currency: 'CAD', date: '2026-12-22' });
    expect(() => jobs.payInvoice(invoice.id, { amount: 72, currency: 'CAD' })).toThrow(/already paid/);
  });
});
