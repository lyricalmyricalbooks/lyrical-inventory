// The GST/HST return: the CRA's lines from the app's own sales, invoices and receipts.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildReturn, costTax, currentPeriod, invoiceTaxOf, periodsFor, returnCsvRows, salesOf, smallSupplier, suggestedGst } from '../src/lib/gst-return.js';
import { gstFromTaxLines, scannedGst, typedGst } from '../src/lib/receipt-gst.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const books = { b: { id: 'b', title: 'Book B', currency: 'CA$' }, c: { id: 'c', title: 'Book C', currency: 'CA$' }, e: { id: 'e', title: 'Euro Book', currency: '€' } };
const year = periodsFor('year', '2026-12-31')[0];
const row = (more) => ({ date: '2026-05-01', qty: 1, price: 21, chan: 'Book Fair', ...more });
const run = (states, { settings = {}, expenses = [], period = year, taxCenter = {} } = {}) => {
  const ctx = { books, states, taxCenter, rates: { EUR_CAD: 1.5 } };
  return buildReturn({ sales: salesOf(ctx), invoices: invoiceTaxOf(ctx), expenses, period, settings });
};
const web = (more) => row({ chan: 'Website', webOrderId: 'o1', price: 40, shipCountry: 'Canada', ...more });

describe('what was sold and the tax on it', () => {
  it('uses the tax recorded on a website order, once, for every book in it', () => {
    const r = run({ b: { hist: [web({ taxPaid: 4.5, shippingPaid: 10 })] }, c: { hist: [web({ shipCountry: '' })] } });
    expect(r).toMatchObject({ l101: 90, l103: 4.5 });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].rows).toHaveLength(1);
  });

  it('keeps an order’s tax when the book carrying it was sent back', () => {
    expect(run({ b: { hist: [web({ voided: true, taxPaid: 2 })] }, c: { hist: [web()] } }).l103).toBe(2);
    expect(run({ b: { hist: [web({ voided: true, taxPaid: 2 })] } }).l103).toBe(0);
  });

  it('gives back the tax on the part of an order that was refunded', () => {
    expect(run({ b: { hist: [web({ price: 20, taxPaid: 2, totalPaid: 21, webRefundCAD: 21 })] } }).l103).toBe(1);
  });

  it('takes the 5% out of a fair price, or adds it, as the owner says', () => {
    const states = { b: { hist: [row()] } };
    expect(run(states)).toMatchObject({ l101: 20, l103: 1 });
    expect(run(states, { settings: { how: { person: 'on' } } })).toMatchObject({ l101: 21, l103: 1.05 });
    expect(run(states, { settings: { how: { person: 'none' } } })).toMatchObject({ l101: 21, l103: 0 });
    expect(run(states, { settings: { how: { person: 'own' }, own: { [`${year.id}|person`]: 0.5 } } })).toMatchObject({ l101: 20.5, l103: 0.5 });
  });

  it('puts no tax on sales abroad, by address or by the money paid', () => {
    const r = run({ b: { hist: [web({ shipCountry: 'France', taxPaid: 3 }), row({ payment: { currency: 'USD', amount: 15 } })] }, e: { hist: [row({ price: 10 }), row({ price: 10, payment: { currency: 'CAD', amount: 21 } })] } });
    expect(r.groups.find((g) => g.id === 'abroad')).toMatchObject({ net: 76, tax: 0 });
    expect(r.l103).toBe(1);
  });

  it('counts tax billed on an invoice once, and never on a draft', () => {
    const invoices = [{ id: 'i1', num: 'A-1', date: '2026-06-01', status: 'sent', tax: 5, currencyCode: 'CAD' }, { id: 'i2', date: '2026-06-01', status: 'draft', tax: 9, currencyCode: 'CAD' }];
    const r = run({ b: { hist: [row({ chan: 'Consignment', price: 100, consignmentLink: true, invoiceId: 'i1' })], invoices } });
    expect(r).toMatchObject({ l101: 100, l103: 5 });
  });

  it('leaves out other dates, days before registering, and sales awaiting an author', () => {
    const hist = [row({ date: '2025-12-31' }), row({ date: '2026-02-01' }), row(), row({ artistPending: true })];
    expect(run({ b: { hist } }, { settings: { since: '2026-03-01' } })).toMatchObject({ l101: 20, from: '2026-03-01' });
  });

  it('puts other income on line 101 with no tax', () => {
    expect(run({}, { taxCenter: { businessIncome: [{ id: 1, date: '2026-02-02', amount: 500, desc: 'Grant' }] } })).toMatchObject({ l101: 500, l103: 0 });
  });
});

describe('tax paid on costs', () => {
  const cost = (more) => ({ id: 1, date: '2026-04-01', amount: 113, currency: 'CAD', _cat: 'Office Supplies', ...more });

  it('gives it back, half for meals, and converts what was paid abroad', () => {
    expect(costTax(cost({ gst: 13 })).claim).toBe(13);
    expect(costTax(cost({ gst: 13, _cat: 'Meals & Entertainment' })).claim).toBe(6.5);
    expect(costTax(cost({ amount: 160, currency: 'CAD', baseAmount: 160, origAmount: 113, origCurrency: 'USD', gst: 13 })).claim).toBe(18.41);
    expect(costTax(cost({ tax: 13 })).claim).toBe(13);
    expect(costTax(cost({ currency: 'EUR', baseAmount: 170, tax: 20 })).claim).toBe(0);
  });

  it('asks only about receipts that could have it', () => {
    expect(costTax(cost()).ask).toBe(true);
    for (const more of [{ gst: 0 }, { gst: 13 }, { currency: 'USD' }, { _cat: 'Sales Processing Fees' }, { amount: -5 }, { receiptExempt: true }]) expect(costTax(cost(more)).ask).toBe(false);
  });

  it('adds up to pay, or to get back, and leaves out what isn’t a bill', () => {
    const r = run({ b: { hist: [row()] } }, { expenses: [cost({ gst: 13 }), cost({ simulated: true, gst: 50 }), cost({ comp: true }), cost({ amount: 40 })] });
    expect(r).toMatchObject({ l106: 13, l109: -12 });
    expect(r.missing).toHaveLength(1);
    expect(returnCsvRows(r)).toContainEqual(['109', 'You get back', '-12.00']);
  });

  it('suggests the 13% inside a total', () => expect(suggestedGst(113)).toBe(13));
});

describe('the tax a receipt was read with', () => {
  it('keeps only GST or HST', () => {
    expect(scannedGst({ amount: 114.98, tax: 14.98, gst: 5 }, 'CAD')).toBe(5);
    expect(scannedGst({ amount: 107, tax: 7, gst: 0 }, 'CAD')).toBe(null);
    expect(scannedGst({ amount: '1,130.00', tax: '130.00' }, 'CAD')).toBe(130);
    expect(scannedGst({ amount: 120, tax: 20 }, 'GBP')).toBe(null);
    expect(gstFromTaxLines([{ name: 'GST', amount: 5 }, { name: 'QST', amount: 9.98 }], 114.98)).toBe(5);
    expect(gstFromTaxLines([], 100)).toBe(null);
  });
  it('refuses a typed tax bigger than the bill', () => {
    expect(typedGst('13', 113)).toBe(13);
    expect(typedGst('0', 113)).toBe(0);
    expect(typedGst('', 113)).toBe(null);
    expect(typedGst('200', 113)).toBe(null);
  });
});

describe('which return, and when to register', () => {
  it('stays on the finished period until it is filed', () => {
    const at = (often, day) => currentPeriod(periodsFor(often, day), day).label;
    expect(at('year', '2027-01-04')).toBe('2026');
    expect(at('year', '2026-12-24')).toBe('2026');
    expect(at('quarter', '2027-01-04')).toBe('October to December 2026');
    expect(at('quarter', '2027-02-04')).toBe('January to March 2027');
    expect(at('month', '2027-01-04')).toBe('December 2026');
    expect(periodsFor('month', '2027-03-01')[1]).toMatchObject({ from: '2027-02-01', to: '2027-02-28' });
  });

  it('counts four quarters in a row, abroad included and grants not', () => {
    const s = (date, value, group = 'website') => ({ date, value, group });
    const near = smallSupplier([s('2026-02-01', 10000), s('2026-05-01', 9000, 'abroad'), s('2026-06-01', 50000, 'income'), s('2025-12-31', 900)], '2026-12-24');
    expect(near).toMatchObject({ total: 19000, over: false, left: 11000 });
    expect(smallSupplier([s('2025-06-01', 16000), s('2026-03-01', 16000)], '2026-12-24')).toMatchObject({ total: 16000, over: true });
  });
});

describe('the GST/HST page', () => {
  let app, tab;
  const el = (sel) => document.querySelector(`#gst-root ${sel}`);
  const press = async (sel) => { el(sel).click(); await app.settle(); };
  const text = () => document.getElementById('gst-root').textContent;
  const day = () => app.main.today();

  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'one', title: 'Book One', currency: 'CA$', listPrice: 21, maxPrint: 100 })] });
    tab = await import('../src/features/year-end.js');
  }, 30000);

  beforeEach(async () => {
    await app.resetBook('one', { hist: [row({ date: day() })], ledger: [], stores: [], expenses: [{ id: 7, desc: 'Boxes', cat: 'Office Supplies', amount: 113, currency: 'CAD', date: day() }] });
    delete app.main.TAX_CENTER.gst;
    app.main.TAX_CENTER.businessExpenses = [{ id: 9, desc: 'Printer', cat: 'Office Supplies', amount: 226, currency: 'CAD', baseAmount: 226, date: day() }];
    tab.renderYearEndTab();
    document.querySelector('#ye-nav [data-page="gst"]').click();
    await app.settle();
  });

  const answer = async () => { await press('[data-value="yes"]'); await press('[data-value="month"]'); await press('[data-action="gst.done"]'); };

  it('asks two questions, then shows the return', async () => {
    expect(text()).toContain('Are you registered');
    await answer();
    expect(app.main.TAX_CENTER.gst).toMatchObject({ registered: 'yes', often: 'month' });
    expect(document.getElementById('edit-exp-gst').closest('.gst-field').hidden).toBe(false);
  });

  it('fills in a receipt’s tax and can put it back', async () => {
    await answer();
    const pick = el('#gst-period'); pick.value = pick.options[0].value; pick.dispatchEvent(new Event('change', { bubbles: true }));
    await app.settle();
    expect(text()).toContain('2 receipts have no tax filled in');
    await press('[data-action="gst.use"]');
    expect(app.main.TAX_CENTER.businessExpenses[0].gst).toBe(26);
    expect(text()).toContain('$25.00');
    await press('[data-action="gst.undo"]');
    expect(app.main.TAX_CENTER.businessExpenses[0]).not.toHaveProperty('gst');
    const box = el('[data-scope="book"] input'); box.value = '13'; box.dispatchEvent(new Event('change', { bubbles: true }));
    await app.settle();
    expect(app.main.states.one.expenses[0].gst).toBe(13);
  });

  it('shows a shop that isn’t registered how near it is', async () => {
    await press('[data-value="no"]');
    expect(text()).toContain('$29,979.00 left before you have to register');
  });
});
