// The tax pack: what is still missing, and one zip whose numbers match the pages.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildIncomeReturn } from '../src/lib/income-tax.js';
import { countYear } from '../src/lib/stock-count.js';
import { keepUntil, packMissing, summaryHtml, transactionRows } from '../src/lib/tax-pack.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const done = { saved: true, worth: 10, canCount: true };
const full = { year: 2026, stock: { open: done, close: done }, gst: { registered: 'no', returns: [] }, income: { waiting: 0 }, incomeType: 'sole', slips: { ask: [], unplaced: [] }, noReceipt: 0 };

describe('what is still missing', () => {
  it('says nothing when everything is in', () => expect(packMissing(full)).toEqual([]));

  it('names each gap and the page that fixes it', () => {
    const r = packMissing({ ...full, stock: { open: { saved: false, worth: null, canCount: false }, close: { saved: false, worth: 50, canCount: true } }, gst: { registered: 'yes', returns: [{ missing: [1] }, { missing: [1, 2] }] }, incomeType: '', slips: { ask: [1], unplaced: [1, 2] }, income: { waiting: 1 }, noReceipt: 3 });
    expect(r.map((m) => [m.text, m.page])).toEqual([
      ['Check your stock on 1 January 2026', ''], ['Count your stock on 31 December 2026', 'stock'], ['Say who files for the business', 'income'],
      ['Fill in the tax on 3 receipts', 'gst'], ['Say where 1 author lives', 'authors'], ['Say who got 2 royalty payments', 'authors'],
      ['Add a receipt to 3 expenses', 'receipts'], ['1 amount is waiting for an exchange rate', '']]);
    expect(r[1].small).toContain('$50.00');
  });

  it('keeps records six years past the year', () => expect(keepUntil(2026)).toBe(2032));
});

describe('the list of transactions', () => {
  const cost = { id: 7, _scope: 'business', _bookId: null, currency: 'CAD', amount: 113, baseAmount: 113 };
  const income = {
    sold: [{ id: 'k', date: '2026-03-01', desc: 'Harbour', num: '#1', cad: 100 }], other: [], leftOut: [],
    lines: [{ no: '8810', cats: [{ cat: 'Office Supplies', rows: [{ e: cost, date: '2026-02-01', desc: 'Paper', spent: 100, cad: 100 }] }] }],
  };
  it('goes by date, with the tax split out and the receipt beside it', () => {
    const [, a, b] = transactionRows({ income, sales: [{ key: 'k', value: 105 }], paths: new Map([['business::7', ['Receipts/paper.pdf']]]) });
    expect(a).toEqual(['2026-02-01', 'Cost', 'Paper', '', 'Office Supplies', '8810', '113.00', '13.00', 'Receipts/paper.pdf']);
    expect(b).toEqual(['2026-03-01', 'Sale', 'Harbour', '#1', '', '8000', '105.00', '5.00', '']);
  });
});

describe('the Overview page', () => {
  let app, tab, year;
  const text = () => document.getElementById('pack-root').textContent;

  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'one', title: 'Book <One>', author: 'Ann Lee', currency: 'CA$', listPrice: 21, maxPrint: 100, productionCost: 500 })] });
    tab = await import('../src/features/year-end.js');
    year = countYear(app.main.today());
  }, 30000);

  beforeEach(async () => {
    await app.resetBook('one', { hist: [{ id: 1, date: `${year}-03-01`, chan: 'Website', num: '#1', qty: 1, price: 21, totalPaid: 21, currency: 'CAD' }], ledger: [], stores: [], artistPayouts: [{ id: 5, date: `${year}-05-01`, amount: 80 }], expenses: [] });
    delete app.main.TAX_CENTER.gst; delete app.main.TAX_CENTER.taxPacks;
    app.main.TAX_CENTER.businessExpenses = [
      { id: 9, desc: 'Printer', cat: 'Office Supplies', amount: 226, currency: 'CAD', baseAmount: 226, date: `${year}-02-01`, receipt: 'https://firebasestorage.googleapis.com/a.pdf' },
      { id: 10, desc: 'Ink', cat: 'Office Supplies', amount: 10, currency: 'CAD', baseAmount: 10, date: `${year}-02-02` },
      { id: 11, desc: 'Undone', cat: 'Office Supplies', amount: 10, currency: 'CAD', baseAmount: 10, date: `${year}-02-02`, voided: true, receipt: 'https://firebasestorage.googleapis.com/b.pdf' }];
    tab.renderYearEndTab({ fresh: true });
    await app.settle();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens first and names what is missing', () => {
    expect(document.querySelector('#ye-nav [aria-current]').textContent).toBe('Overview');
    expect(text()).toContain('Add a receipt to 1 expense');
    expect(text()).toContain('Say where 1 author lives');
    expect(text()).toContain('$80.00');
  });

  it('puts every sheet and receipt in one zip, and leaves out undone expenses', async () => {
    let blob = null;
    const make = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b; return 'blob:x'; });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('PDFDATA', { status: 200, headers: { 'content-type': 'application/pdf' } })));
    document.querySelector('[data-action="pack.get"]').click();
    await vi.waitFor(() => expect(blob).toBeTruthy(), 5000);
    make.mockRestore();
    const zip = new TextDecoder().decode(await blob.arrayBuffer());
    for (const name of ['1 Summary.html', '2 Income tax.csv', '4 Stock on', '5 Author slips.csv', '6 All transactions.csv']) expect(zip).toContain(`Tax pack ${year}/${name}`);
    expect(zip).not.toContain('3 GST HST');
    expect(zip.match(/PDFDATA/g)).toHaveLength(1);
    expect(zip).toMatch(/"Printer",.*"226\.00","0\.00","Receipts\/[^"]+\.pdf"/);
    expect(zip).not.toContain('Undone');
    await vi.waitFor(() => expect(text()).toContain('Last downloaded'));
  });

  it('never lets a name become part of the summary page', () => {
    const slips = { people: [{ name: '<b>x</b>', slip: 'none', cad: 1 }] };
    const income = buildIncomeReturn({ year: 2026, type: 'sole', sales: [], payments: [], expenses: [], stock: { open: 0, close: 0 }, gst: {}, map: {}, own: {}, rates: {} });
    const html = summaryHtml({ year: 2026, madeOn: '2027-01-04', income, gst: { registered: 'no', returns: [] }, slips, missing: [], receipts: { files: 0, missing: 0 } });
    expect(html).toContain('&lt;b&gt;x');
    expect(html).not.toContain('<b>x');
  });
});
