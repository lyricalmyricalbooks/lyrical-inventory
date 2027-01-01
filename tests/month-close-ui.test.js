// @vitest-environment jsdom
// A finished month with one number left: typed in, checked, closed, reopened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'lyrical-bank-check-v1:u1';
const L = (id, date, description, amount, account = 'TD Chequing ••1') => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)); };
const kept = () => JSON.parse(localStorage.getItem(KEY));
const LINES = [L('a', '2026-11-04', 'STAPLES #44', 20), L('b', '2026-11-20', 'CORNER CAFE', 30)];
const cost = { id: 1, bankLine: 'a', amt: 20, amount: 20, currency: 'CAD', date: '2026-11-04', cat: 'Other', receiptUrl: 'https://x.test/r.pdf', receipts: ['local:r.pdf'] };
let deps;

async function mount(saved = {}) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem(KEY, JSON.stringify({ lines: LINES, links: {}, answers: { a: { as: 'business', cat: 'Other', at: 1 }, b: { as: 'personal', at: 1 } }, who: {}, rules: [], cursors: {}, prefs: { auto: { startedOn: '2026-01-01', choice: 'off', at: 1 } }, ...saved }));
  const { mountBankCheck, focusBankMonth } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  focusBankMonth('2026-11');
  await settle();
  return host;
}
const type = (host, key, value) => { const el = host.querySelector(`[data-bank-balance="${key}"]`); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
const click = async (host, sel) => { host.querySelector(sel).click(); await settle(); };
const title = host => host.querySelector('.bank-tally-title').textContent;

// A month of this year is named without its year, so the day is fixed.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00') }); });
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  deps = {
    publisher: () => true, user: () => ({ uid: 'u1' }), service: () => '', ruleCategory: () => '', habitCategory: () => '',
    expenses: () => [cost], bookCosts: () => [], categories: ['Other'], ledgerReady: () => true, saveLedger: vi.fn(async () => true),
    fileBankExpense: vi.fn(async () => cost), removeBankExpense: vi.fn(() => true), fileBankIncome: vi.fn(), removeBankIncome: vi.fn(),
    openTaxes: vi.fn(), confirm: vi.fn(async () => true),
    bankEnterpriseData: () => ({ books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: ['Other'] }),
  };
});

describe('the last number of a month', () => {
  it('asks for it in place, needs the first balance once, and closes the month when it fits', async () => {
    const host = await mount();
    expect(title(host)).toBe('November: one number left');
    expect(host.querySelectorAll('.bm-card .btn.gold')).toHaveLength(1);
    type(host, 'closing', '$450.00');
    await click(host, '[data-bank-balance-check]');
    expect(host.querySelector('.bm-off').textContent).toContain('hasn’t been checked before');
    expect(host.querySelector('[data-bank-balance="closing"]').value).toBe('$450.00');
    type(host, 'opening', '500');
    await click(host, '[data-bank-balance-check]');
    expect(title(host)).toBe('November is closed');
    expect(host.querySelector('.bank-tally-sub').textContent).toMatch(/^It closed by itself on /);
    expect(host.querySelector('.bank-head').classList.contains('is-closed')).toBe(true);
    expect(host.querySelector('.bm-glance').textContent.replace(/\s+/g, ' ')).toBe('Money in$0.00Costs$20.00Receipts1 of 1Statements1 matched');
    expect(Object.values(kept().reconciliations)[0]).toMatchObject({ status: 'locked', clearedIds: ['a', 'b'], lockedBy: 'app' });
    await click(host, '[data-bank-taxes]');
    expect(deps.openTaxes).toHaveBeenCalled();
  });

  it('stays open when it is off, and points at the line worth exactly that', async () => {
    const host = await mount();
    type(host, 'closing', '480'); await click(host, '[data-bank-balance-check]');
    type(host, 'opening', '500'); await click(host, '[data-bank-balance-check]');
    const off = host.querySelector('.bm-off').textContent;
    expect(off).toContain('$30.00 less than the statement');
    expect(off).toContain('Exactly the difference');
    expect(Object.keys(kept().reconciliations || {})).toHaveLength(0);
    type(host, 'closing', 'abc'); await click(host, '[data-bank-balance-check]');
    expect(host.querySelector('.bm-off').textContent).toContain('as a number');
  });

  it('doesn’t ask while a line has no answer', async () => {
    const host = await mount({ answers: { a: { as: 'business', cat: 'Other', at: 1 } } });
    await click(host, '[data-bank-step="statement"]');
    expect(host.querySelector('[data-bank-balance]')).toBeNull();
    expect(host.querySelector('[data-bank-month-match]')).not.toBeNull();
  });

  it('opens again from More, and closes again', async () => {
    const host = await mount({ reconciliations: { r: { id: 'r', account: 'TD Chequing ••1', statementDate: '2026-11-30', status: 'locked', openingBalance: 500, endingBalance: 450, clearedIds: ['a', 'b'], lockedAt: 5, at: 5 } } });
    expect(title(host)).toBe('November is closed');
    await click(host, '[data-bank-reopen-month]');
    expect(title(host)).toBe('November: one number left');
    expect(kept().reconciliations.r.status).toBe('open');
  });
});
