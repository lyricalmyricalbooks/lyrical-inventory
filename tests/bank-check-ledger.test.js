// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/styles/bank-check.css', () => ({}));

const line = (id, description, amount) => ({ id, date: '2026-11-26', description, amount, currency: 'CAD', source: 'bank:TD Canada Trust', account: 'TD Visa ••1234' });

function ledgerDeps({ ready = true } = {}) {
  const ledger = [];
  let next = 100;
  const deps = {
    publisher: () => true,
    user: () => ({ uid: 'u1' }),
    service: () => '',
    expenses: () => ledger,
    ruleCategory: desc => (desc === 'Adobe' ? 'Software' : ''),
    habitCategory: () => '',
    ledgerReady: () => ready,
    fileBankExpense: vi.fn(async ({ bankLine, desc, cat, currency, amount, date, paidWith }) => {
      const held = ledger.find(row => row.bankLine === bankLine);
      if (held) return held;
      const entry = { id: next++, desc, cat, currency, amount, date, bankLine, ref: `Bank: ${paidWith}` };
      ledger.unshift(entry);
      return entry;
    }),
    removeBankExpense: vi.fn((bankLine, id) => {
      const at = ledger.findIndex(row => row.bankLine === bankLine && row.id === id);
      if (at === -1) return false;
      ledger.splice(at, 1);
      return true;
    }),
    saveLedger: vi.fn(async () => true),
  };
  return { deps, ledger };
}

async function mount(lines, deps) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines, links: {}, answers: {}, who: {}, rules: [], cursors: {} }));
  const { mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  host.querySelector('[data-bank-pile="review"]').click();
  host.querySelector('[data-bank-period="all"]').click();
  return host;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const saved = () => JSON.parse(localStorage.getItem('lyrical-bank-check-v1:u1'));

describe('bank charges answered Business go into the expense ledger', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('files the charge with its category and account, and Move back takes it out again', async () => {
    const { deps, ledger } = ledgerDeps();
    const host = await mount([line('adobe', 'Adobe', 37.28), line('bagel', 'The Bagel Stop', 2.89)], deps);
    host.querySelector('[data-bank-answer="business"][data-line="adobe"]').click();
    await settle(); await settle();
    expect(ledger).toEqual([expect.objectContaining({ desc: 'Adobe', cat: 'Software', amount: 37.28, currency: 'CAD', date: '2026-11-26', bankLine: 'adobe', ref: 'Bank: TD Visa ••1234' })]);
    expect(saved().links.adobe).toBe(String(ledger[0].id));
    expect(deps.saveLedger).toHaveBeenCalled();
    expect(host.querySelector('.bank-message').textContent).toContain('1 charge filed in your expense ledger');

    host.querySelector('[data-bank-pile="done"]').click();
    expect(host.textContent).toContain('In ledger · Software');
    host.querySelector('[data-bank-back="adobe"]').click();
    await settle(); await settle();
    expect(ledger).toEqual([]);
    expect(saved().links.adobe).toBeUndefined();
  });

  it('does not file again a row deleted from the ledger by hand, and waits for the Tax Centre to load', async () => {
    const { deps, ledger } = ledgerDeps({ ready: false });
    const host = await mount([line('adobe', 'Adobe', 37.28)], deps);
    host.querySelector('[data-bank-answer="business"][data-line="adobe"]').click();
    await settle(); await settle();
    expect(deps.fileBankExpense).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);

    const ready = ledgerDeps();
    const host2 = await mount([line('adobe', 'Adobe', 37.28), line('canva', 'Canva', 16.99)], ready.deps);
    host2.querySelector('[data-bank-answer="business"][data-line="adobe"]').click();
    await settle(); await settle();
    expect(ready.ledger).toHaveLength(1);
    ready.ledger.splice(0, 1);                        // deleted by hand in the Tax Centre
    host2.querySelector('[data-bank-answer="business"][data-line="canva"]').click();   // the next filing run
    await settle(); await settle();
    expect(ready.deps.fileBankExpense.mock.calls.map(([arg]) => arg.bankLine)).toEqual(['adobe', 'canva']);
    expect(ready.ledger.map(row => row.bankLine)).toEqual(['canva']);
  });

  it('answers a shop group at once, files only the business part of a split, and asks about cash', async () => {
    const { deps, ledger } = ledgerDeps();
    const host = await mount([line('c1', 'CHIPOTLE 1234', 14.46), line('c2', 'CHIPOTLE 5678', 12), line('costco', 'Costco', 120), line('atm', 'ATM W/D QUEEN ST', 60)], deps);
    expect(host.querySelector('[data-bank-answer="cash"][data-line="atm"]')).not.toBeNull();
    expect(host.querySelector('[data-bank-answer="business"][data-line="atm"]')).toBeNull();
    host.querySelector('[data-bank-group-answer="personal"]').click();
    await settle(); await settle();
    expect(saved().answers.c1.as).toBe('personal');
    expect(saved().answers.c2.as).toBe('personal');

    host.querySelector('[data-bank-menu-toggle="costco"]').click();
    host.querySelector('.bank-more-menu [data-bank-split="costco"]').click();
    const input = host.querySelector('[data-bank-split-amount="costco"]');
    input.value = '150';
    host.querySelector('[data-bank-split-save="costco"]').click();
    expect(host.querySelector('.bank-message').textContent).toContain('less than');
    host.querySelector('[data-bank-split-amount="costco"]').value = '45';
    host.querySelector('[data-bank-split-save="costco"]').click();
    await settle(); await settle();
    expect(ledger).toEqual([expect.objectContaining({ desc: 'Costco (business part)', amount: 45, bankLine: 'costco' })]);

    host.querySelector('[data-bank-answer="cash"][data-line="atm"]').click();
    await settle(); await settle();
    host.querySelector('[data-bank-pile="aside"]').click();
    expect(host.querySelector('.bank-cashbox').textContent).toContain('$60.00');
    expect(ledger).toHaveLength(1);
  });

  it('lets a receipt filed later take the place of the bank row', async () => {
    const { deps, ledger } = ledgerDeps();
    deps.findBankReceipt = vi.fn(async () => true);
    const host = await mount([line('adobe', 'Adobe', 37.28)], deps);
    host.querySelector('[data-bank-answer="business"][data-line="adobe"]').click();
    await settle(); await settle();
    host.querySelector('[data-bank-pile="done"]').click();
    host.querySelector('[data-bank-find="adobe"]').click();
    await settle();
    expect(deps.findBankReceipt).toHaveBeenCalledWith({ query: 'adobe', from: '2026-11-21', to: '2026-11-29' });

    ledger.push({ id: 500, vendor: 'Adobe', desc: 'Creative Cloud', cat: 'Software', amount: 37.28, currency: 'CAD', date: '2026-11-26' });
    vi.resetModules();                                  // open the screen again, as after the Gmail finder
    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host2 = document.createElement('div');
    document.body.replaceChildren(host2);
    await mountBankCheck(host2, deps);
    await settle(); await settle();
    expect(ledger.map(row => row.id)).toEqual([500]);
    expect(saved().links.adobe).toBe('500');
    expect(host2.querySelector('.bank-message').textContent).toContain('replaced the bank’s row');
  });
});
