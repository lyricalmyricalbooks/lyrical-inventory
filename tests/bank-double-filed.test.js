// @vitest-environment jsdom
// Julian's report (2026-12-08): Piss Press, Nov 23, a $22 and a $12 card
// charge each sat in the expense ledger twice ($68 instead of $34). One copy
// said "Bank: TD Canada Trust", the other "Bank: TD Aeroplan Visa Infinite
// ••4923": the card's charges had come in from two bank links, and one answer
// on the shop group filed all four. A device left open can also file a charge
// another device already filed. Both must heal, and never happen again.
import { describe, it, expect, vi } from 'vitest';
import { sortCharges, chargesToFile } from '../src/lib/bank-sort.js';
import { bankCopies, bankRowDoubles } from '../src/lib/bank-ledger.js';

vi.mock('../src/styles/bank-check.css', () => ({}));

const AEROPLAN = 'TD Aeroplan Visa Infinite ••4923';
// The first link (before the app kept account names) and the second.
const oldLine = (id, amount) => ({ id: `plaid:${id}`, date: '2026-11-23', description: 'Piss Press', amount, currency: 'CAD', source: 'bank:TD Canada Trust', accountId: 'old-acct' });
const newLine = (id, amount) => ({ id: `plaid:${id}`, date: '2026-11-23', description: 'Piss Press', bankText: 'PISS PRESS TORONTO ON', amount, currency: 'CAD', source: 'bank:TD Canada Trust', accountId: 'new-acct', account: AEROPLAN });
const row = (id, line, ref) => ({ id, desc: 'Piss Press', cat: 'Books, Research & Reference', currency: 'CAD', amount: line.amount, date: line.date, bankLine: line.id, ref });

function julianBooks({ labelled = false } = {}) {
  const lines = [oldLine('o22', 22), oldLine('o12', 12), newLine('n22', 22), newLine('n12', 12)];
  if (labelled) { lines[0].account = AEROPLAN; lines[1].account = AEROPLAN; }
  const ledger = [
    row(101, lines[0], 'Bank: TD Canada Trust'), row(102, lines[1], 'Bank: TD Canada Trust'),
    row(201, lines[2], `Bank: ${AEROPLAN}`), row(202, lines[3], `Bank: ${AEROPLAN}`),
  ];
  const now = 1;
  const answers = Object.fromEntries(lines.map(l => [l.id, { as: 'business', at: now }]));
  const links = { 'plaid:o22': '101', 'plaid:o12': '102', 'plaid:n22': '201', 'plaid:n12': '202' };
  return { lines, ledger, answers, links };
}

describe('the same card charges from two bank links', () => {
  it('are seen as copies even though one answer filed all four', () => {
    for (const labelled of [false, true]) {
      const { lines, answers, links } = julianBooks({ labelled });
      expect(bankCopies(lines, { answers, links }).size).toBe(2);
    }
  });

  it('two different shops on one day, from two links, stay two', () => {
    const a = oldLine('x', 22), b = { ...newLine('y', 22), description: 'Paper Co', bankText: 'PAPER CO' };
    expect(bankCopies([a, b]).size).toBe(0);
  });

  it('opening the Bank check takes the extra rows out: $34, not $68', async () => {
    vi.resetModules();
    localStorage.clear();
    const { lines, ledger, answers, links } = julianBooks();
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines, links, answers, who: {}, rules: [], cursors: {} }));
    const deps = {
      publisher: () => true, user: () => ({ uid: 'u1' }), service: () => '', expenses: () => ledger,
      bookCosts: () => [], ruleCategory: () => '', habitCategory: () => '', ledgerReady: () => true,
      fileBankExpense: vi.fn(async () => null),
      removeBankExpense: vi.fn((bankLine, id) => {
        const at = ledger.findIndex(r => r.bankLine === bankLine && String(r.id) === String(id));
        if (at === -1) return false;
        ledger.splice(at, 1);
        return true;
      }),
      saveLedger: vi.fn(async () => true),
    };
    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    await mountBankCheck(host, deps);
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    expect(ledger.reduce((sum, r) => sum + r.amount, 0)).toBe(34);
    expect(ledger).toHaveLength(2);
    expect(deps.fileBankExpense).not.toHaveBeenCalled();
    expect(host.textContent).toContain('in your expense ledger twice');
  });
});

describe('one bank charge filed on two devices', () => {
  const line = { id: 'plaid:t1', date: '2026-11-23', description: 'Piss Press', amount: 22, currency: 'CAD' };

  it('keeps the linked row and drops the other', () => {
    const doubles = bankRowDoubles([row(1, line), row(2, line)], { 'plaid:t1': '2' });
    expect(doubles).toEqual([{ lineId: 'plaid:t1', keep: expect.objectContaining({ id: 2 }), drop: [expect.objectContaining({ id: 1 })] }]);
  });

  it('keeps the one with a receipt, and never drops a receipt or a subscription charge', () => {
    const withReceipt = { ...row(2, line), receipt: 'r.pdf' };
    expect(bankRowDoubles([row(1, line), withReceipt], {})[0].keep.id).toBe(2);
    expect(bankRowDoubles([{ ...row(1, line), recurringId: 's1' }, row(2, line)], {})).toEqual([]);
  });

  it('a bank row left behind after the charge was linked to a receipt is extra', () => {
    const receipt = { id: 9, vendor: 'Piss Press', amount: 22, date: '2026-11-23' };
    expect(bankRowDoubles([row(1, line), receipt], { 'plaid:t1': '9' })).toEqual([{ lineId: 'plaid:t1', keep: receipt, drop: [expect.objectContaining({ id: 1 })] }]);
  });

  it('reads the latest books before filing, so a row another device filed is found', async () => {
    vi.resetModules();
    localStorage.clear();
    const ledger = [];
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines: [line], links: {}, answers: { 'plaid:t1': { as: 'business', at: 1 } }, who: {}, rules: [], cursors: {} }));
    const deps = {
      publisher: () => true, user: () => ({ uid: 'u1' }), service: () => '', expenses: () => ledger,
      bookCosts: () => [], ruleCategory: () => '', habitCategory: () => '', ledgerReady: () => true,
      // The other device's row arrives with the fresh books.
      refreshLedger: vi.fn(async () => { ledger.push(row(500, line)); return true; }),
      fileBankExpense: vi.fn(async ({ bankLine }) => ledger.find(r => r.bankLine === bankLine) || null),
      removeBankExpense: vi.fn(() => true), saveLedger: vi.fn(async () => true),
    };
    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    await mountBankCheck(host, deps);
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    expect(deps.refreshLedger).toHaveBeenCalled();
    expect(ledger).toHaveLength(1);
  });
});

describe('sorting', () => {
  it('sets the second link’s copy aside, so nothing is filed for it', () => {
    const { lines, answers, links, ledger } = julianBooks();
    const sorted = sortCharges({ lines, expenses: ledger, answers, links });
    expect(sorted.aside.filter(i => i.as === 'copy')).toHaveLength(2);
    expect(chargesToFile(sorted)).toEqual([]);
  });
});
