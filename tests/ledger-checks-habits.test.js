import { describe, it, expect } from 'vitest';
import {
  runLedgerChecks, findMissingReceipts, findUnusualAmounts, findNewShopCharges,
  findMixedCategories, quietKey, isQuieted, RECEIPT_MIN,
} from '../src/lib/ledger-checks.js';

// Round 5: what is normal for each shop. Each check must stay quiet about
// ordinary books and speak only when this ledger's own history makes the case.

const TODAY = '2026-12-08';
let nextId = 1;
const exp = (over = {}) => ({ id: over.id ?? nextId++, desc: 'x', cat: 'Office Supplies', amount: 10, currency: 'CAD', date: '2026-11-05', ...over });
const ctx = (businessExpenses = [], extra = {}) => ({ books: {}, states: {}, taxCenter: { businessExpenses, settings: { baseCurrency: 'CAD' } }, today: TODAY, ...extra });
const kinds = (out, kind) => out.findings.filter(f => f.kind === kind);
/** As runLedgerChecks hands rows to the checks. */
const biz = (rows) => rows.map(e => ({ ...e, _scope: 'business', _cat: e.cat, _cur: 'CAD' }));

describe('missing receipts', () => {
  it('flags a recent cost over the limit with nothing behind it', () => {
    const out = runLedgerChecks(ctx([exp({ desc: 'Kopy Kat proofs', vendor: 'Kopy Kat', amount: 120, date: '2026-11-20' })]));
    const [r] = kinds(out, 'receipt');
    expect(r.title).toMatch(/has no receipt/);
    expect(r.shop.key).toBe('kopy');
    expect(r.reasons.join(' ')).toMatch(/no receipt/);
    expect(r.search.query).toMatch(/kopy/i);
  });

  it('stays quiet when there is a receipt, an emailed copy, a label, or the cost is small', () => {
    const out = runLedgerChecks(ctx([
      exp({ amount: 120, receipt: 'r.pdf', desc: 'Has file' }),
      exp({ amount: 120, receiptFiles: [{ url: 'x' }], desc: 'Has files' }),
      exp({ amount: 120, emailMsgId: 'm1', desc: 'From email' }),
      exp({ amount: 120, ref: 'https://supplier.example/invoice/4', desc: 'Has link' }),
      exp({ amount: 120, shipmentId: 's1', desc: 'A label' }),
      exp({ amount: RECEIPT_MIN - 1, desc: 'Small' }),
      exp({ amount: 900, desc: 'Office rent', cat: 'Rent' }),
    ]));
    expect(kinds(out, 'receipt')).toEqual([]);
  });

  it('gathers older ones into one card instead of one each', () => {
    const rows = biz([
      exp({ amount: 100, date: '2026-03-01' }),
      exp({ amount: 200, date: '2026-04-01' }),
      exp({ amount: 300, date: '2026-11-01' }),
    ]);
    const out = findMissingReceipts(rows, { today: TODAY });
    expect(out).toHaveLength(2);
    const old = out.find(f => f.id.startsWith('ledger-receipts-old'));
    expect(old.title).toMatch(/2 older costs/);
    expect(old.amount).toBe(300);
  });

  it('leaves out costs older than a year and subscription lines', () => {
    const rows = biz([
      exp({ amount: 500, date: '2025-06-01' }),
      exp({ amount: 500, desc: 'Adobe (Recurring)', date: '2026-11-01' }),
    ]);
    expect(findMissingReceipts(rows, { today: TODAY })).toEqual([]);
  });
});

describe('unusual amounts', () => {
  const history = (amounts, extra = {}) => amounts.map((amount, i) => exp({
    vendor: 'Print Shop', desc: 'Print Shop order', amount, date: `2026-0${(i % 8) + 1}-1${i % 9}`, receipt: 'r', ...extra,
  }));

  it('flags a cost far above anything the shop charged before', () => {
    const rows = biz([...history([40, 55, 70, 48, 62, 90]), exp({ vendor: 'Print Shop', desc: 'Print Shop order', amount: 600, date: '2026-11-30', receipt: 'r' })]);
    const [u] = findUnusualAmounts(rows, { today: TODAY });
    expect(u.level).toBe('note');
    expect(u.amount).toBe(600);
    expect(u.reasons.join(' ')).toMatch(/usually/);
  });

  it('stays quiet for a normal spread and for a shop with little history', () => {
    const spread = biz([...history([40, 55, 70, 48, 62, 90]), exp({ vendor: 'Print Shop', desc: 'Print Shop order', amount: 120, date: '2026-11-30' })]);
    expect(findUnusualAmounts(spread, { today: TODAY })).toEqual([]);
    const young = biz([...history([40, 55]), exp({ vendor: 'Print Shop', desc: 'Print Shop order', amount: 900, date: '2026-11-30' })]);
    expect(findUnusualAmounts(young, { today: TODAY })).toEqual([]);
  });
});

describe('a big first payment to a new shop', () => {
  const year = () => Array.from({ length: 24 }, (_, i) => exp({ vendor: `Shop${String.fromCharCode(97 + (i % 6))}x`, desc: 'cost', amount: 20 + i * 5, date: `2026-${String((i % 11) + 1).padStart(2, '0')}-05`, receipt: 'r' }));

  it('flags it when it is also one of the biggest costs', () => {
    const rows = biz([...year(), exp({ vendor: 'Mystery Supplies', desc: 'Mystery Supplies', amount: 800, date: '2026-11-25', receipt: 'r' })]);
    const [n] = findNewShopCharges(rows, { today: TODAY });
    expect(n.title).toBe('First payment to Mystery Supplies');
    expect(n.level).toBe('note');
  });

  it('stays quiet for a small first payment or a shop paid before', () => {
    const small = biz([...year(), exp({ vendor: 'Tiny Things', desc: 'Tiny Things', amount: 30, date: '2026-11-25' })]);
    expect(findNewShopCharges(small, { today: TODAY })).toEqual([]);
    const known = biz([...year(), exp({ vendor: 'Shopax', desc: 'Shopax', amount: 900, date: '2026-11-25' })]);
    expect(findNewShopCharges(known, { today: TODAY })).toEqual([]);
  });
});

describe('one shop in several categories', () => {
  it('flags the odd one out and suggests the usual category', () => {
    const rows = biz([
      exp({ vendor: 'Uline', desc: 'Uline mailers', cat: 'Shipping Supplies' }),
      exp({ vendor: 'Uline', desc: 'Uline tape', cat: 'Shipping Supplies' }),
      exp({ vendor: 'Uline', desc: 'Uline boxes', cat: 'Shipping Supplies' }),
      exp({ vendor: 'Uline', desc: 'Uline labels', cat: 'Shipping Supplies' }),
      exp({ id: 'odd', vendor: 'Uline', desc: 'Uline bubble wrap', cat: 'Advertising' }),
    ]);
    const [m] = findMixedCategories(rows);
    expect(m.suggestedCategory).toBe('Shipping Supplies');
    expect(m.rows.map(r => r.id)).toEqual(['odd']);
    expect(m.shop.key).toBe('uline');
  });

  it('leaves shops that sell everything, and real mixes, alone', () => {
    const amazon = biz([1, 2, 3, 4].map(() => exp({ vendor: 'Amazon', cat: 'Office Supplies' })).concat(exp({ vendor: 'Amazon', cat: 'Software' })));
    expect(findMixedCategories(amazon)).toEqual([]);
    const mix = biz([
      exp({ vendor: 'Kopy Kat', cat: 'Printing' }), exp({ vendor: 'Kopy Kat', cat: 'Printing' }),
      exp({ vendor: 'Kopy Kat', cat: 'Advertising' }), exp({ vendor: 'Kopy Kat', cat: 'Advertising' }),
    ]);
    expect(findMixedCategories(mix)).toEqual([]);
  });
});

describe('missing sales tax', () => {
  it('spots the usual price entered before tax and offers the with-tax amount', () => {
    const out = runLedgerChecks(ctx([
      ...[1, 2, 3, 4].map(i => exp({ vendor: 'Canva', desc: 'Canva Pro', amount: 14.68, date: `2026-0${i}-03`, receipt: 'r' })),
      exp({ id: 'pre', vendor: 'Canva', desc: 'Canva Pro', amount: 12.99, date: '2026-06-03', receipt: 'r' }),
    ]));
    const [t] = kinds(out, 'tax');
    expect(t.rows[0].id).toBe('pre');
    expect(t.suggested).toBe(14.68);
    expect(t.title).toMatch(/missing its tax/);
    expect(kinds(out, 'amount')).toEqual([]);
  });
});

describe('"never for this shop" is remembered', () => {
  it('drops a quieted shop for that kind only, and counts it', () => {
    const rows = [exp({ desc: 'Kopy Kat proofs', vendor: 'Kopy Kat', amount: 120, date: '2026-11-20' })];
    const loud = runLedgerChecks(ctx(rows));
    const f = kinds(loud, 'receipt')[0];
    const quiet = { [quietKey('receipt', f.shop.key)]: { at: '2026-12-08', name: 'Kopy Kat' } };
    expect(isQuieted(f, quiet)).toBe(true);
    expect(isQuieted({ ...f, kind: 'unusual' }, quiet)).toBe(false);
    const hushed = runLedgerChecks({ ...ctx(rows), quiet });
    expect(kinds(hushed, 'receipt')).toEqual([]);
    expect(hushed.quieted).toBe(1);
  });

  it('reads the saved answers from the Tax Centre', () => {
    const rows = [exp({ desc: 'Kopy Kat proofs', vendor: 'Kopy Kat', amount: 120, date: '2026-11-20' })];
    const c = ctx(rows);
    c.taxCenter.checkQuiet = { 'receipt|kopy': { at: '2026-12-08' } };
    expect(kinds(runLedgerChecks(c), 'receipt')).toEqual([]);
  });
});

describe('every card says why', () => {
  it('doubles carry their reasons and the shop', () => {
    const out = runLedgerChecks(ctx([
      exp({ desc: 'Canva Pro', vendor: 'Canva', amount: 16.99, date: '2026-11-03', emailMsgId: 'm1', receipt: 'r.pdf', cat: 'Software' }),
      exp({ desc: 'SQ *CANVA.COM', amount: 16.99, date: '2026-11-05', bankLine: 'plaid:1', cat: 'Other' }),
    ]));
    const [d] = kinds(out, 'double');
    expect(d.reasons.length).toBeGreaterThan(1);
    expect(d.shop.key).toBe('canva');
  });

  it('sorts very likely first and "just so you know" last', () => {
    const levels = runLedgerChecks(ctx([
      exp({ desc: 'Zero', amount: 0 }),
      exp({ desc: 'Kopy Kat proofs', vendor: 'Kopy Kat', amount: 120, date: '2026-11-20' }),
    ])).findings.map(f => f.level);
    expect(levels).toEqual([...levels].sort((a, b) => ['high', 'check', 'note'].indexOf(a) - ['high', 'check', 'note'].indexOf(b)));
  });
});
