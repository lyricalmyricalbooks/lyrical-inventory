// The draft invoice a bookshop's website order turns into.
import { describe, it, expect } from 'vitest';
import { buildWebsiteInvoice, followWebsiteInvoice, paidHereOnly } from '../src/lib/website-invoice.js';
import { computeInvoiceTotals } from '../src/lib/invoices.js';
import { planWebsiteOrder } from '../src/lib/website-link.js';
import { tradeOrder } from './helpers/trade-order.js';

const again = (inv) => computeInvoiceTotals({ items: inv.items, discountType: inv.discountType, discountValue: inv.discount, taxRate: inv.taxRate });

describe('buildWebsiteInvoice', () => {
  it('bills the shop the full price less its discount, with shipping and tax, as a draft', () => {
    const inv = buildWebsiteInvoice(tradeOrder(), { allInvoices: [{ num: 'INV-TRADE-2026-004' }] });
    expect(inv).toMatchObject({
      id: 'inv-web-TRADE-0A1B2C3D4E', webOrderId: 'TRADE-0A1B2C3D4E', num: 'INV-TRADE-2026-005', status: 'draft',
      storeName: 'Harbour Books', storeContact: 'Robin Vale', storeEmail: 'hello@harbourbooks.example', storeAddress: '12 Water St, 2', storeCity: 'Halifax',
      date: '2026-12-23', dueDate: '2027-01-22', currency: 'CA$', currencyCode: 'CAD', total: 141.23, taxRate: 5,
    });
    expect(inv.items[0]).toMatchObject({ qty: 5, unitPrice: 40, discountPct: 40, bookId: 'harbour' });
    expect(inv.items[1]).toMatchObject({ description: 'Shipping', unitPrice: 14.5 });
    expect(inv.notes).toContain('PO-77');
  });

  it('always comes to exactly what the shop agreed to, also when it is opened and saved again', () => {
    const cases = [
      { unit: 11.97, list: 19.95, qty: 7, ship: 0, tax: 0 },
      { unit: 11.98, list: 19.97, qty: 3, ship: 9.99, tax: 1.8 }, // the discount rounds: the net price is shown
      { unit: 23.37, list: 38.95, qty: 11, ship: 21.35, tax: 13.29 }, // tax on part of the order only
      { unit: 5.01, list: 0, qty: 2, ship: 3, tax: 0 },
    ];
    for (const c of cases) {
      const total = Math.round((c.unit * c.qty + c.ship + c.tax) * 100) / 100;
      const inv = buildWebsiteInvoice(tradeOrder({
        totals: { subtotal: c.unit * c.qty, discount: 0, shipping: c.ship, tax: c.tax, total, giftCard: 0 },
        trade: { ...tradeOrder().trade, lines: [{ title: 'A', isbn: '', qty: c.qty, listCAD: c.list, unitCAD: c.unit, book: 'harbour' }] },
      }));
      expect(inv.total).toBe(total);
      expect(again(inv).total).toBe(total);
      expect(inv.items.some(i => /Adjustment/.test(i.description))).toBe(false);
    }
  });

  it('writes nothing for an order paid by card, called off, or a rehearsal', () => {
    expect(buildWebsiteInvoice(tradeOrder({ paymentStatus: 'paid' }))).toBeNull();
    expect(buildWebsiteInvoice(tradeOrder({ paymentStatus: 'cancelled' }))).toBeNull();
    expect(buildWebsiteInvoice(tradeOrder({ test: true }))).toBeNull();
    expect(buildWebsiteInvoice({ ...tradeOrder(), trade: undefined })).toBeNull();
  });
});

describe('following the website', () => {
  const inv = buildWebsiteInvoice(tradeOrder());

  it('settles when paid there, withdraws when called off, and leaves a paid one alone', () => {
    expect(followWebsiteInvoice(inv, tradeOrder({ paymentStatus: 'paid' }))).toBe('paid');
    expect(followWebsiteInvoice(inv, tradeOrder({ paymentStatus: 'cancelled' }))).toBe('cancelled');
    expect(followWebsiteInvoice({ ...inv, status: 'paid' }, tradeOrder({ paymentStatus: 'cancelled' }))).toBe('');
    expect(followWebsiteInvoice(inv, tradeOrder())).toBe('');
  });

  it('knows when it is paid here but still owed there', () => {
    const paid = { ...inv, status: 'paid' };
    expect(paidHereOnly(paid, [{ webOrderId: inv.webOrderId, webPaymentStatus: 'invoiced' }])).toBe(true);
    expect(paidHereOnly(paid, [{ webOrderId: inv.webOrderId, webPaymentStatus: 'paid' }])).toBe(false);
    expect(paidHereOnly(inv, [{ webOrderId: inv.webOrderId, webPaymentStatus: 'invoiced' }])).toBe(false);
  });
});

describe('the sale', () => {
  const ctx = { histByBook: { harbour: [] }, consentAt: '2026-10-01' };

  it('takes the copies out while the invoice is owed and puts them back when it is called off', () => {
    const open = planWebsiteOrder({ id: 'TRADE-0A1B2C3D4E', web: tradeOrder() }, ctx);
    expect(open).toMatchObject({ status: 'ready', effect: { harbour: 5 } });
    const web = tradeOrder({ hash: 'h2', sourceUpdatedAt: '2026-12-24T15:00:00.000Z', paymentStatus: 'cancelled', books: { harbour: { ...tradeOrder().books.harbour, net: 0, restocked: 5 } } });
    const off = planWebsiteOrder({ id: 'TRADE-0A1B2C3D4E', web }, { ...ctx, histByBook: { harbour: [open.actions[0].row] } });
    expect(off.actions[0].patch).toMatchObject({ voided: true, webPaymentStatus: 'cancelled' });
  });
});
