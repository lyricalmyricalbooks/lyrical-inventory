// @vitest-environment jsdom
// The Bank check must see the whole ledger and never count one cost twice.
// Each case below was a real way a cost could be filed a second time.
import { describe, it, expect, vi } from 'vitest';
import { sortCharges, chargesToFile, mergeBankData } from '../src/lib/bank-sort.js';
import { parseStatement, plaidLines, mergeLines, matchBankLines } from '../src/lib/bank-match.js';
import { bookCostsForBank, bankCopies, nearReceipt, forgetGone, currencyCode } from '../src/lib/bank-ledger.js';

vi.mock('../src/styles/bank-check.css', () => ({}));

const staplesRule = [{ id: 'r1', match: 'staples', as: 'business', auto: true, at: 1 }];
const plaid = (id, name, amount, extra = {}) => plaidLines([{ transaction_id: id, date: '2026-11-20', name, amount, iso_currency_code: 'CAD', account_id: 'acc1', ...extra }], 'TD', [{ account_id: 'acc1', name: 'TD Visa', mask: '1234' }])[0];

describe('book costs', () => {
  const states = {
    b1: { expenses: [
      { id: 7, date: '2026-11-19', desc: 'Printing run', vendor: 'Staples', amount: 120, cat: 'Production' },
      { id: 8, date: '2026-11-19', desc: 'Gratuity: gifted copy', amount: 18, gratuity: true },
      { id: 9, date: '2026-11-19', desc: 'Old', amount: 5, voided: true },
    ] },
  };
  const books = { b1: { title: 'Night Poems', currency: 'CA$' } };

  it('are shaped for the bank, leaving out gifted copies and removed rows', () => {
    const costs = bookCostsForBank(states, books);
    expect(costs).toEqual([expect.objectContaining({ id: 'book:b1:7', rawId: 7, amount: 120, currency: 'CAD', bookCost: true, bookId: 'b1', bookTitle: 'Night Poems' })]);
  });

  it('match a card charge, so a bank rule does not file it again', () => {
    const line = plaid('p1', 'STAPLES #123', 120);
    const sorted = sortCharges({ lines: [line], expenses: bookCostsForBank(states, books), rules: staplesRule });
    expect(chargesToFile(sorted)).toEqual([]);
    expect(sorted.done).toEqual([expect.objectContaining({ as: 'receipt', expense: expect.objectContaining({ id: 'book:b1:7' }) })]);
  });

  it('reads book currencies', () => {
    expect(currencyCode('CA$')).toBe('CAD');
    expect(currencyCode('US$')).toBe('USD');
    expect(currencyCode('€')).toBe('EUR');
    expect(currencyCode('', 'USD')).toBe('USD');
  });
});

describe('the same charge held twice', () => {
  const fileLines = parseStatement('Date,Description,Amount\n2026-11-20,STAPLES #123,-42.50\n2026-11-21,CAFE,-4.00\n2026-11-22,BOOKS,-9.00').lines;

  it('a statement file and the connected bank count once, even with a filing rule', () => {
    const lines = mergeLines([plaid('abc', 'STAPLES #123', 42.5, { merchant_name: 'Staples' })], fileLines);
    const sorted = sortCharges({ lines, expenses: [{ id: 'e1', date: '2026-11-20', vendor: 'Staples', amount: 42.5 }], rules: staplesRule });
    expect(chargesToFile(sorted)).toEqual([]);
    expect(sorted.aside).toEqual([expect.objectContaining({ as: 'copy', of: 'plaid:abc', line: expect.objectContaining({ id: 'csv:2026-11-20:4250:staples123' }) })]);
  });

  it('two real charges from one account stay two', () => {
    const a = plaid('a1', 'STAPLES', 42.5), b = plaid('a2', 'STAPLES', 42.5);
    expect(bankCopies([a, b]).size).toBe(0);
  });

  it('the same card connected twice counts once', () => {
    const a = plaid('a1', 'STAPLES', 42.5);
    const b = { ...plaid('b1', 'STAPLES', 42.5, { account_id: 'acc2' }), account: a.account };
    expect([...bankCopies([a, b]).entries()]).toEqual([['plaid:b1', 'plaid:a1']]);
  });

  it('keeps the copy you already answered; only Move back makes a copy a charge of its own', () => {
    const a = plaid('abc', 'STAPLES #123', 42.5);
    const file = fileLines[0];
    expect(bankCopies([a, file], { links: { [file.id]: '55' } }).get('plaid:abc')).toBe(file.id);
    expect(bankCopies([a, file], { answers: { [file.id]: { as: 'business', at: 1 } } }).get('plaid:abc')).toBe(file.id);
    expect(bankCopies([a, file], { answers: { [file.id]: { as: 'review', at: 1, notCopy: true } } }).size).toBe(0);
  });
});

describe('looking wider before filing', () => {
  it('a tip on the card: asks instead of filing a second cost', () => {
    const line = plaid('p2', 'CAFE MOKA', 23);
    const sorted = sortCharges({ lines: [line], expenses: [{ id: 'm', date: '2026-11-20', vendor: 'Cafe Moka', amount: 20 }], rules: [{ id: 'r', match: 'cafe moka', as: 'business', auto: true, at: 1 }] });
    expect(chargesToFile(sorted)).toEqual([]);
    expect(sorted.confirm).toEqual([expect.objectContaining({ near: true, expense: expect.objectContaining({ id: 'm' }) })]);
  });

  it('a bill entered on its invoice date weeks before paying it', () => {
    const line = plaid('p3', 'PRINTCO INC', 840);
    const near = nearReceipt(line, [{ id: 'inv', date: '2026-10-15', vendor: 'PrintCo', amount: 840 }]);
    expect(near).toEqual(expect.objectContaining({ expense: expect.objectContaining({ id: 'inv' }) }));
    expect(near.why).toContain('36 days before');
  });

  it('"Not this one" lets the rule file it', () => {
    const line = plaid('p2', 'CAFE MOKA', 23);
    const sorted = sortCharges({ lines: [line], links: { [line.id]: 'nomatch' }, expenses: [{ id: 'm', date: '2026-11-20', vendor: 'Cafe Moka', amount: 20 }], rules: [{ id: 'r', match: 'cafe moka', as: 'business', auto: true, at: 1 }] });
    expect(chargesToFile(sorted).map(i => i.line.id)).toEqual([line.id]);
  });

  it('does not offer a different shop at a different amount, nor a row the bank filed', () => {
    const line = plaid('p4', 'GROCERY MART', 61.2);
    expect(nearReceipt(line, [{ id: 'x', date: '2026-11-20', vendor: 'Hardware Hut', amount: 55 }])).toBeNull();
    expect(nearReceipt(line, [{ id: 'y', date: '2026-11-20', vendor: 'Grocery Mart', amount: 61.2, bankLine: 'plaid:other' }])).toBeNull();
  });
});

describe('the purchase day from the bank', () => {
  it('matches on the day bought when the card posted later', () => {
    const line = plaid('p5', 'PAPER CO', 30, { date: '2026-11-28', authorized_date: '2026-11-20', merchant_entity_id: 'ent_123', pending_transaction_id: 'pend_9' });
    expect(line).toEqual(expect.objectContaining({ bought: '2026-11-20', shopId: 'ent_123', wasPending: 'plaid:pend_9' }));
    const m = matchBankLines([line], [{ id: 'r', date: '2026-11-16', vendor: 'Paper Co', amount: 30 }]);
    expect(m.matched).toHaveLength(1);
  });
});

describe('charges the bank took back', () => {
  it('stay gone when another device still holds them', () => {
    const kept = plaid('keep', 'A', 5), removed = plaid('gone', 'B', 6);
    const saved = { lines: [kept], gone: forgetGone({}, ['gone']) };
    const local = { lines: [kept, removed] };
    const merged = mergeBankData(saved, local);
    expect(merged.lines.map(l => l.id)).toEqual(['plaid:keep']);
    expect(merged.gone).toHaveProperty('plaid:gone');
  });
});

describe('the Bank check screen', () => {
  it('never takes a filed row out because its charge aged off the list', async () => {
    vi.resetModules();
    localStorage.clear();
    const ledger = [{ id: 1, desc: 'Old Adobe', amount: 37.28, bankLine: 'plaid:old', cat: 'Software' }];
    // The charge 'plaid:old' was filed long ago; the list no longer holds it.
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines: [plaid('new', 'Adobe', 10)], links: { 'plaid:old': '1' }, answers: { 'plaid:old': { as: 'business', at: 1 } }, who: {}, rules: [], cursors: {} }));
    const deps = {
      publisher: () => true, user: () => ({ uid: 'u1' }), service: () => '', expenses: () => ledger,
      bookCosts: () => [], ruleCategory: () => '', habitCategory: () => '', ledgerReady: () => true,
      fileBankExpense: vi.fn(async () => null),
      removeBankExpense: vi.fn(() => true), saveLedger: vi.fn(async () => true),
    };
    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    await mountBankCheck(host, deps);
    host.querySelector('[data-bank-answer="business"][data-line="plaid:new"]').click();
    await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0));
    expect(deps.removeBankExpense).not.toHaveBeenCalledWith('plaid:old', expect.anything());
  });
});
