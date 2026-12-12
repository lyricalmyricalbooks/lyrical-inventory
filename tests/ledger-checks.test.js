import { describe, it, expect } from 'vitest';
import {
  vendorTokens, nameSimilarity, runLedgerChecks, foldFields,
  findBankDoubleCharges, findPriceJumps, findSaleSlips,
} from '../src/lib/ledger-checks.js';
import { priceChangeFrom } from '../src/lib/subscription-receipts.js';

// The bar for every check: say something only when this ledger's own records
// make the case, and stay quiet about ordinary books.

const TODAY = '2026-12-08';
const exp = (over = {}) => ({ id: over.id ?? Math.random(), desc: 'x', cat: 'Office Supplies', amount: 10, currency: 'CAD', date: '2026-11-05', ...over });
const ctx = (businessExpenses = [], extra = {}) => ({ books: {}, states: {}, taxCenter: { businessExpenses, settings: { baseCurrency: 'CAD' } }, today: TODAY, ...extra });
const kinds = (out, kind) => out.findings.filter(f => f.kind === kind);

describe('shop names', () => {
  it('strips bank noise and web endings', () => {
    expect(vendorTokens('SQ *CANVA.COM 8443')).toEqual(['canva']);
    expect(vendorTokens('AMZN Mktp CA*2K4')).toEqual(['amazon']);
    expect(vendorTokens('Adobe Creative Cloud (Recurring)')).toEqual(['adobe', 'creative', 'cloud']);
  });
  it('scores the same shop as alike and different shops as not', () => {
    expect(nameSimilarity('Canva', 'SQ *CANVA.COM')).toBeGreaterThanOrEqual(0.7);
    expect(nameSimilarity('Staples', 'Canada Post')).toBe(0);
  });
});

describe('likely doubles', () => {
  it('finds a bank charge and its emailed receipt a few days apart, and suggests folding them', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Canva Pro', vendor: 'Canva', amount: 16.99, date: '2026-11-03', emailMsgId: 'm1', receipt: 'r.pdf', cat: 'Software' }),
      exp({ id: 2, desc: 'SQ *CANVA.COM', amount: 16.99, date: '2026-11-05', bankLine: 'plaid:1', cat: 'Other' }),
    ]));
    const [d] = kinds(out, 'double');
    expect(d.level).toBe('high');
    expect(d.keep.id).toBe(1);
    expect(d.drop.id).toBe(2);
    expect(d.canFold).toBe(true);
    expect(d.detail).toMatch(/bank charge/);
  });

  it('matches a pre-tax entry with a with-tax receipt', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Staples paper', amount: 40, date: '2026-11-03' }),
      exp({ id: 2, desc: 'Staples', amount: 45.2, date: '2026-11-03', emailMsgId: 'm2' }),
    ]));
    const [d] = kinds(out, 'double');
    expect(d).toBeTruthy();
    expect(d.detail).toMatch(/13% tax/);
  });

  it('finds the same cost on a book and as a business cost', () => {
    const out = runLedgerChecks({
      ...ctx([exp({ id: 1, desc: 'Printing proofs Friesens', amount: 210, date: '2026-10-10' })]),
      books: { b1: { title: 'Book', currency: 'CAD' } },
      states: { b1: { expenses: [exp({ id: 9, desc: 'Friesens proofs', amount: 210, date: '2026-10-11' })] } },
    });
    const [d] = kinds(out, 'double');
    expect(d.rows.map(r => r.scope).sort()).toEqual(['book', 'business']);
    expect(d.canFold).toBe(false); // a book's own cost is never removed from here
  });

  it('leaves two different bank charges and two different shipping labels alone', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Canada Post', amount: 12.5, bankLine: 'a' }),
      exp({ id: 2, desc: 'Canada Post', amount: 12.5, bankLine: 'b' }),
      exp({ id: 3, desc: 'Canada Post label', amount: 14.1, ref: 'shippo:1', date: '2026-11-07' }),
      exp({ id: 4, desc: 'Canada Post label', amount: 14.1, ref: 'shippo:2', date: '2026-11-07' }),
    ]));
    expect(kinds(out, 'double')).toEqual([]);
  });

  it('ignores the same amount at different shops, and costs weeks apart', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Staples', amount: 20, date: '2026-11-01' }),
      exp({ id: 2, desc: 'Michaels', amount: 20, date: '2026-11-01' }),
      exp({ id: 3, desc: 'Canva', amount: 16.99, date: '2026-10-01' }),
      exp({ id: 4, desc: 'Canva', amount: 16.99, date: '2026-11-01' }),
    ]));
    expect(kinds(out, 'double')).toEqual([]);
  });

  it('never pairs different subscriptions just because they share the auto-added marker', () => {
    // The real books: every subscription line carries ref "Auto-Injected".
    const subs = [['Adobe', 24.99], ['Canva', 16.99], ['Google Workspace', 8.4], ['Shopify', 39], ['Dropbox', 15.99]];
    const rows = [];
    let id = 1;
    for (const month of ['2026-09', '2026-10', '2026-11']) {
      for (const [name, amount] of subs) {
        rows.push(exp({ id: id++, desc: `${name} (Recurring)`, amount, date: `${month}-01`, ref: 'Auto-Injected', recurringId: name, recurringPeriod: month }));
      }
    }
    expect(kinds(runLedgerChecks(ctx(rows)), 'double')).toEqual([]);
  });

  it('catches one subscription added twice for the same month', () => {
    const line = { desc: 'Adobe (Recurring)', amount: 24.99, date: '2026-11-01', ref: 'Auto-Injected', recurringId: 's1', recurringPeriod: '2026-11' };
    const out = runLedgerChecks(ctx([exp({ id: 1, ...line }), exp({ id: 2, ...line }), exp({ id: 3, ...line, recurringPeriod: '2026-12', date: '2026-11-04' })]));
    const [d] = kinds(out, 'double');
    expect(d.level).toBe('high');
    expect(d.detail).toMatch(/added twice for Nov 2026/);
    expect(kinds(out, 'double')).toHaveLength(1);
  });

  it('only trusts a shared reference when no other row uses it', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Staples', amount: 12, date: '2026-11-03', ref: 'batch-7' }),
      exp({ id: 2, desc: 'Canada Post', amount: 30, date: '2026-11-03', ref: 'batch-7' }),
      exp({ id: 3, desc: 'Friesens', amount: 400, date: '2026-11-04', ref: 'batch-7' }),
    ]));
    expect(kinds(out, 'double')).toEqual([]);
  });

  it('pairs each row with one other only', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Staples', amount: 20, date: '2026-11-01' }),
      exp({ id: 2, desc: 'Staples', amount: 20, date: '2026-11-01', emailMsgId: 'x' }),
      exp({ id: 3, desc: 'Staples', amount: 20, date: '2026-11-02', bankLine: 'b' }),
    ]));
    expect(kinds(out, 'double')).toHaveLength(1);
  });
});

describe('amount slips', () => {
  const canva = (id, amount, date = '2026-0' + id + '-03') => exp({ id, desc: 'Canva', amount, date });
  it('spots a slipped decimal against a steady price', () => {
    const out = runLedgerChecks(ctx([canva(1, 16.99), canva(2, 16.99), canva(3, 16.99), canva(4, 169.9)]));
    const [a] = kinds(out, 'amount');
    expect(a.level).toBe('high');
    expect(a.suggested).toBe(16.99);
  });
  it('spots swapped digits', () => {
    const out = runLedgerChecks(ctx([canva(1, 45.1), canva(2, 45.1), canva(3, 45.1), canva(4, 54.1)]));
    expect(kinds(out, 'amount')[0].suggested).toBe(45.1);
  });
  it('says nothing about a shop whose price always moves', () => {
    const out = runLedgerChecks(ctx([canva(1, 10), canva(2, 40), canva(3, 25), canva(4, 250)]));
    expect(kinds(out, 'amount')).toEqual([]);
  });
  it('flags a zero amount', () => {
    const out = runLedgerChecks(ctx([exp({ id: 1, amount: 0 })]));
    expect(kinds(out, 'amount')[0].title).toMatch(/zero/);
  });
});

describe('odd dates', () => {
  it('flags a future date, an impossible one and an ancient year', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, date: '2027-03-01' }),
      exp({ id: 2, date: '2026-02-31' }),
      exp({ id: 3, date: '1926-05-01' }),
    ]));
    expect(kinds(out, 'date').map(f => f.level)).toEqual(['high', 'high', 'high']);
  });
  it('flags a typed row dated years before it was entered', () => {
    const typedOn = Date.parse('2026-11-20T12:00:00Z');
    const out = runLedgerChecks(ctx([exp({ id: typedOn, date: '2016-11-20' })]));
    expect(kinds(out, 'date')[0].title).toMatch(/long before/);
  });
  it('offers the right year for a typed-in year slip, never a future date', () => {
    const typedOn = Date.parse('2026-11-05T12:00:00Z');
    const out = runLedgerChecks(ctx([
      exp({ id: typedOn, date: '2062-11-04' }),
      exp({ id: typedOn + 1, date: '2062-12-20' }),
      exp({ id: 3, date: '1926-05-01' }),
    ]));
    const fix = Object.fromEntries(kinds(out, 'date').map(f => [f.rows[0].id, f.suggestedDate]));
    expect(fix[typedOn]).toBe('2026-11-04');
    expect(fix[typedOn + 1]).toBe('2025-12-20'); // Dec 20 2026 is still ahead of Dec 8
    expect(fix[3]).toBe('2026-05-01');
  });
  it('leaves a bank-filed or recent row alone', () => {
    const typedOn = Date.parse('2026-11-20T12:00:00Z');
    const out = runLedgerChecks(ctx([exp({ id: typedOn, date: '2026-04-01' }), exp({ id: typedOn + 1, date: '2016-04-01', bankLine: 'x' })]));
    expect(kinds(out, 'date')).toEqual([]);
  });
});

describe('currency slips', () => {
  it('flags a shop always billed in USD showing in CAD at the same number', () => {
    const rows = [1, 2, 3].map(i => exp({ id: i, desc: 'Squarespace', amount: 23, currency: 'USD', date: `2026-0${i}-01` }));
    rows.push(exp({ id: 4, desc: 'Squarespace', amount: 23, currency: 'CAD', date: '2026-04-01' }));
    const [c] = kinds(runLedgerChecks(ctx(rows)), 'currency');
    expect(c.level).toBe('high');
    expect(c.suggestedCurrency).toBe('USD');
  });
});

describe('missing exchange rates', () => {
  it('gathers foreign costs with no home-currency value into one card', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Squarespace', amount: 23, currency: 'USD', fxMissing: true, baseAmount: null }),
      exp({ id: 2, desc: 'Etsy', amount: 10, currency: 'EUR', baseAmount: null }),
      exp({ id: 3, desc: 'Canva', amount: 16.99, currency: 'USD', baseAmount: 23.1, fxRate: 1.36 }),
    ]));
    const [r] = kinds(out, 'rate');
    expect(r.title).toBe('2 costs have no CAD value yet');
    expect(r.detail).toMatch(/USD 23.00 and EUR 10.00/);
  });
});

describe('removing a copy', () => {
  it('offers to remove a subscription posted twice, but not a charge filed from the bank', () => {
    const line = { desc: 'Adobe (Recurring)', amount: 24.99, date: '2026-10-01', ref: 'Auto-Injected', recurringId: 's1', recurringPeriod: '2026-10' };
    const out = runLedgerChecks(ctx([
      exp({ id: 1, ...line }),
      exp({ id: 2, ...line }),
      exp({ id: 3, desc: 'Uline boxes', amount: 88.4, date: '2026-10-12', bankLine: 'p1' }),
      exp({ id: 4, desc: 'Uline boxes', amount: 88.4, date: '2026-10-12', bankLine: 'p2' }),
    ]));
    const d = kinds(out, 'double');
    expect(d).toHaveLength(1);
    expect(d[0].canRemove).toBe(true);
    expect(d[0].prompt).toMatch(/Remove the copy/);
  });
});

describe('category suggestions', () => {
  it('suggests the category this shop always has', () => {
    const out = runLedgerChecks(ctx([
      exp({ id: 1, desc: 'Uline mailers', cat: 'Packaging Materials', date: '2026-01-01' }),
      exp({ id: 2, desc: 'Uline boxes', cat: 'Packaging Materials', date: '2026-02-01' }),
      exp({ id: 3, desc: 'Uline tape', cat: 'Other', date: '2026-03-01' }),
    ]));
    expect(kinds(out, 'category')[0].suggestedCategory).toBe('Packaging Materials');
  });
  it('uses a sorting rule first', () => {
    const out = runLedgerChecks({ ...ctx([exp({ id: 1, desc: 'Ink from Dmitri', cat: 'Other' })]), taxCenter: {
      businessExpenses: [exp({ id: 1, desc: 'Ink from Dmitri', cat: 'Other' })],
      expenseRules: [{ id: 'r', match: 'ink', cat: 'Printing & Production' }],
    } });
    const [c] = kinds(out, 'category');
    expect(c.suggestedCategory).toBe('Printing & Production');
    expect(c.detail).toMatch(/sorting rule/);
  });
});

describe('fold fields', () => {
  it('moves only what the kept row lacks', () => {
    expect(foldFields({ receipt: 'a.pdf', cat: 'Software' }, { receipt: 'b.pdf', bankLine: 'plaid:1', bankDate: '2026-11-05' }))
      .toEqual({ receiptFiles: ['a.pdf', 'b.pdf'], receipt: 'a.pdf', bankLine: 'plaid:1', bankDate: '2026-11-05' });
    expect(foldFields({ bankLine: 'x' }, { bankLine: 'y' })).toEqual({});
  });
});

describe('bank double charges', () => {
  const line = (over) => ({ id: Math.random().toString(), date: '2026-11-03', description: 'SQ *PAPER SUPPLY CO 4421', amount: 38.4, currency: 'CAD', ...over });
  it('finds the same charge twice in a day', () => {
    const out = findBankDoubleCharges([line({ id: 'a' }), line({ id: 'b' })]);
    expect(out).toHaveLength(1);
    expect(out[0].level).toBe('high');
  });
  it('stays quiet once it was refunded, and about withdrawals and coffee', () => {
    expect(findBankDoubleCharges([line({ id: 'a' }), line({ id: 'b' }), line({ id: 'c', amount: -38.4, date: '2026-11-10' })])).toEqual([]);
    expect(findBankDoubleCharges([line({ description: 'ATM WITHDRAWAL', amount: 100 }), line({ description: 'ATM WITHDRAWAL', amount: 100 })])).toEqual([]);
    expect(findBankDoubleCharges([line({ amount: 4.5 }), line({ amount: 4.5 })])).toEqual([]);
  });
});

describe('price jumps', () => {
  it('corrects later conflicting rates without changing the billing day or future prices', () => {
    const sub = { id: 'net', amount: 51, startDate: '2026-09-01', currency: 'CAD', rateChanges: [
      { effectiveFrom: '2026-10-01', amount: 56.5 },
      { effectiveFrom: '2026-12-01', amount: 49.72 },
      { effectiveFrom: '2026-12-03', amount: 49.72 },
      { effectiveFrom: '2026-12-09', amount: 49.72, movesCharge: true, note: 'Bill day' },
      { effectiveFrom: '2027-01-01', amount: 65 },
    ] };
    const expenses = ['10', '12'].map(m => ({
      recurringId: 'net', date: '2026-' + m + '-01', bankDate: '2026-' + m + '-09', bankAmount: 56.5, amount: 56.5,
    }));
    const [p] = findPriceJumps({ subscriptions: [sub], expenses });
    expect(p.from).toBe('2026-12-01');
    expect(p.detail).toContain('49.72');
    expect(p.pricePatch.rateChanges.map(r => r.amount)).toEqual([56.5, 56.5, 56.5, 56.5, 65]);
    expect(p.pricePatch.rateChanges[3]).toMatchObject({ movesCharge: true, note: 'Bill day' });
    expect(sub.rateChanges[1].amount).toBe(49.72);
    expect(findPriceJumps({ subscriptions: [{ ...sub, ...p.pricePatch }], expenses })).toEqual([]);
  });

  it('flags a subscription whose bank charges moved off its price', () => {
    const sub = { id: 's1', desc: 'Freedom Mobile', amount: 56.5, currency: 'CAD', startDate: '2026-01-05', frequency: 'monthly' };
    const lines = [
      { recurringId: 's1', date: '2026-10-05', amount: 62.15, bankLine: 'p1', bankAmount: 62.15, bankDate: '2026-10-06' },
      { recurringId: 's1', date: '2026-11-05', amount: 62.15, bankLine: 'p2', bankAmount: 62.15, bankDate: '2026-11-06' },
    ];
    const [p] = findPriceJumps({ subscriptions: [sub], expenses: lines });
    expect(p.level).toBe('high');
    expect(p.suggested).toBe(62.15);
  });
  it('goes away once updated, even when the bank took it days after the line date', () => {
    // Julian's case: lines post on the 1st, the bank takes the money on the 3rd.
    const sub = { id: 's1', desc: 'Apartment Insurance', amount: 26, currency: 'CAD', startDate: '2026-01-01', frequency: 'monthly' };
    const lines = [
      { id: 1, recurringId: 's1', date: '2026-11-01', amount: 26, bankLine: 'p1', bankAmount: 29.94, bankDate: '2026-11-03', cat: 'Insurance' },
      { id: 2, recurringId: 's1', date: '2026-12-01', amount: 26, bankLine: 'p2', bankAmount: 29.94, bankDate: '2026-12-03', cat: 'Insurance' },
    ];
    const [p] = findPriceJumps({ subscriptions: [sub], expenses: lines });
    expect(p.from).toBe('2026-11-01');
    expect(p.rows.map(r => r.id)).toEqual([2, 1]);
    expect(p.prompt).toMatch(/2 charges already in your books/);
    const updated = { ...sub, ...priceChangeFrom(sub, p.from, p.suggested) };
    expect(findPriceJumps({ subscriptions: [updated], expenses: lines })).toEqual([]);
  });
  it('flags a repeating bank bill that jumped', () => {
    const l = (m, amount) => ({ id: `l${m}`, date: `2026-${String(m).padStart(2, '0')}-12`, description: 'ROGERS', amount, currency: 'CAD' });
    const out = findPriceJumps({ lines: [l(7, 80), l(8, 80), l(9, 80), l(10, 88)] });
    expect(out[0].title).toMatch(/went up/);
  });
});

describe('sale slips', () => {
  const books = { b: { title: 'Moths', listPrice: 25, currency: 'CA$' } };
  const sale = (over) => ({ chan: 'Fair', qty: 1, price: 25, date: '2026-11-01', ...over });
  it('finds a sale typed twice within a minute, but not a busy fair', () => {
    const twice = findSaleSlips({ books, states: { b: { hist: [
      sale({ recordedAt: '2026-11-01T15:00:00Z' }), sale({ recordedAt: '2026-11-01T15:00:20Z' }),
    ] } } });
    expect(twice.filter(f => f.kind === 'sale-double')).toHaveLength(1);
    const busy = findSaleSlips({ books, states: { b: { hist: [
      sale({ num: 'POS-1' }), sale({ num: 'POS-2' }), sale({ recordedAt: '2026-11-01T15:00:00Z' }), sale({ recordedAt: '2026-11-01T15:09:00Z' }),
    ] } } });
    expect(busy).toEqual([]);
  });
  it('finds the same website order twice', () => {
    const out = findSaleSlips({ books, states: { b: { hist: [sale({ webOrderId: 'W1' }), sale({ webOrderId: 'W1' })] } } });
    expect(out[0].detail).toMatch(/W1/);
  });
  it('finds a price with a slipped decimal', () => {
    const [p] = findSaleSlips({ books, states: { b: { hist: [sale({ price: 2.5 })] } } });
    expect(p.level).toBe('high');
    expect(p.suggested).toBe(25);
    expect(p.currency).toBe('CAD');
  });
});

describe('To-do item', () => {
  it('warns when a likely mistake is open, and only notes softer ones', async () => {
    const { buildAttentionSignals } = await import('../src/lib/attention-signals.js');
    const find = (ledgerChecks) => {
      const out = buildAttentionSignals({ books: [], states: {}, automation: { ledgerChecks } });
      const list = Array.isArray(out) ? out : (out.signals || Object.values(out.byGroup || {}).flat());
      return list.find(s => s.id === 'money-ledger-checks');
    };
    expect(find({ total: 3, high: 2 })).toMatchObject({ status: 'warn', label: '2 likely mistakes in your books' });
    expect(find({ total: 1, high: 0 })).toMatchObject({ status: 'info', label: '1 entry worth a second look' });
    expect(find({ total: 0, high: 0 })).toBeUndefined();
  });
});
