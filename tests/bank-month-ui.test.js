// @vitest-environment jsdom
// The month on the bank check, clicked through: yes to all with something
// unticked, Undo, "Not this", and the shop's sales it marks paid.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/styles/bank-check.css', () => ({}));
vi.mock('../src/styles/bank-month.css', () => ({}));

const uid = 'u1';
const KEY = `lyrical-bank-check-v1:${uid}`;
const L = (id, date, description, amount) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Chequing ••1' });
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)); };
const kept = () => JSON.parse(localStorage.getItem(KEY));

let deps, costs, sale, store;

async function mount(lines, saved = {}) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem(KEY, JSON.stringify({ lines, links: {}, answers: {}, who: {}, rules: [], cursors: {}, prefs: { auto: { startedOn: '2026-01-01', choice: 'off', at: 1 } }, ...saved }));
  const { mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  await settle();
  return host;
}

// A month of this year is named without its year, so the day is fixed.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00') }); });
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  costs = [];
  sale = { id: 7, sheetsId: 'k1', storeId: 'dw', storeName: 'Driftwood Books', type: 'Sale', date: '2026-10-20', qty: 2, amountDue: 48, status: 'pending', cur: 'CAD' };
  store = { id: 'dw', name: 'Driftwood Books', amountOwed: 48 };
  let next = 1;
  deps = {
    publisher: () => true, user: () => ({ uid }), service: () => '', ruleCategory: () => '', habitCategory: () => '',
    expenses: () => costs, bookCosts: () => [], categories: ['Software & Subscriptions', 'Other'], ledgerReady: () => true, saveLedger: vi.fn(async () => true),
    fileBankExpense: vi.fn(async row => { const e = { id: next++, ...row }; costs.push(e); return e; }),
    removeBankExpense: vi.fn(id => { costs = costs.filter(e => e.bankLine !== id); return true; }),
    fileBankIncome: vi.fn(), removeBankIncome: vi.fn(),
    findBankReceipt: vi.fn(async () => true),
    payShopSales: vi.fn(async ids => { if (sale.status === 'paid') return []; sale.status = 'paid'; store.amountOwed = 0; return ids.map(id => ({ id, owed: 48 })); }),
    oweShopSales: vi.fn(async rows => { sale.status = 'pending'; store.amountOwed += rows[0].owed; return rows.length; }),
    bankEnterpriseData: () => ({ books: { h: { id: 'h', title: 'Harbour' } }, states: { h: { hist: [], ledger: [sale], stores: [store], invoices: [] } }, baseCurrency: 'CAD', businessIncome: [], taxCategories: ['Other'] }),
  };
});

const LINES = [L('shop', '2026-11-12', 'INTERAC E-TRANSFER FROM DRIFTWOOD BOOKS', -48), L('int', '2026-11-20', 'INTEREST PAID', -1.42), L('cost', '2026-11-05', 'CURRYS ARTISTS MATERIALS', 54.18), L('back', '2026-11-09', 'CURRYS ARTISTS MATERIALS', -54.18), L('old', '2026-10-05', 'STAPLES', 20)];

describe('closing a month on the bank check', () => {
  it('says yes to what is ticked, marks the shop’s sale paid, and Undo takes all of it back', async () => {
    const host = await mount(LINES);
    expect(host.querySelector('.bank-tally-title').textContent).toMatch(/^November/);
    const picks = () => [...host.querySelectorAll('[data-bank-yes-pick]')].map(x => x.dataset.bankYesPick);
    expect(picks().sort()).toEqual(['back', 'int', 'shop']);
    host.querySelector('[data-bank-yes-pick="int"]').click();
    expect(host.querySelector('[data-bank-yes-all]').textContent).toBe('Yes to all 2');
    host.querySelector('[data-bank-yes-all]').click();
    await settle();
    expect(picks()).toEqual(['int']);
    expect(deps.payShopSales).toHaveBeenCalledTimes(1);
    expect(deps.payShopSales).toHaveBeenCalledWith(['consale:h:k1']);
    expect([sale.status, store.amountOwed]).toEqual(['paid', 0]);
    expect(kept().refunds.cost).toMatchObject({ by: 'back' });
    expect(kept().shopPaid.shop.rows).toEqual([{ id: 'consale:h:k1', owed: 48 }]);
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect([sale.status, store.amountOwed]).toEqual(['pending', 48]);
    expect(kept().refunds.cost?.by).toBeFalsy();
    expect(picks().sort()).toEqual(['back', 'int', 'shop']);
  });

  it('moves "Not this" to the questions and never pays the shop for it', async () => {
    const host = await mount(LINES);
    host.querySelector('[data-bank-yes-no="shop"]').click();
    await settle();
    expect(host.querySelector('[data-bank-yes-pick="shop"]')).toBeNull();
    host.querySelector('[data-bank-step="tell"]').click();
    expect(host.querySelector('.bank-row[data-bank-line="shop"]')).not.toBeNull();
    expect(deps.payShopSales).not.toHaveBeenCalled();
  });

  it('leaves alone a shop payment matched before this, which never promised to mark anything', async () => {
    const host = await mount(LINES, { depositAnswers: { shop: { value: 'consignment', at: 1 } }, depositLinks: { shop: { id: 'consale:h:k1', ids: ['consale:h:k1'], label: 'Driftwood', at: 1 } } });
    host.querySelector('[data-bank-yes-no="int"]').click();
    await settle();
    expect(deps.payShopSales).not.toHaveBeenCalled();
  });

  it('lists missing receipts, finds one or all in email, and lets one go', async () => {
    const answers = { a: { as: 'business', cat: 'Other', at: 1 }, b: { as: 'business', cat: 'Other', at: 1 } };
    const host = await mount([L('a', '2026-11-05', 'STAPLES #44', 20), L('b', '2026-11-08', 'ULINE CANADA', 30.5)], { answers });
    expect(host.querySelector('.bank-tally-title').textContent).toBe('November: 2 receipts to find');
    expect(host.querySelector('.bm-card').textContent).toContain('$50.50 in all');
    host.querySelector('[data-bank-find-all]').click();
    await settle();
    expect(deps.findBankReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ query: expect.stringMatching(/^\{"\w+[^{}]*" "\w+[^{}]*"\}$/), from: '2026-10-27', to: '2026-12-03' }));
    host.querySelector('[data-bank-no-receipt="a"]').click();
    await settle();
    expect(host.querySelector('.bank-tally-title').textContent).toBe('November: 1 receipt to find');
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect(host.querySelector('.bank-tally-title').textContent).toBe('November: 2 receipts to find');
  });

  it('goes to another month and back, and opens a statement on the month’s last day', async () => {
    const host = await mount(LINES);
    host.querySelector('[data-bank-show-month="2026-10"]').click();
    expect(host.querySelector('.bank-tally-title').textContent).toMatch(/^October/);
    host.querySelector('[data-bank-step="statement"]').click();
    host.querySelector('[data-bank-month-match]').click();
    expect(host.querySelector('[data-bank-recon-date]')?.value || host.innerHTML).toContain('2026-10-31');
    host.querySelector('[data-bank-pile="month"]').click();
    expect(host.querySelector('.bank-tally-title').textContent).toMatch(/^October/);
  });

  describe('an emailed receipt that looks like the one missing', () => {
    const OFFER = { id: 'd1', vendor: 'Staples', date: '2026-10-05', amount: 20, currency: 'CAD', subject: 'Your order', url: 'https://mail.google.com/x' };
    const SAVED = { answers: { old: { as: 'business', cat: 'Other', at: 1 } } };
    const october = async () => {
      const host = await mount(LINES, SAVED);
      host.querySelector('[data-bank-show-month="2026-10"]').click();
      host.querySelector('[data-bank-step="receipts"]').click();
      return host;
    };
    beforeEach(() => {
      deps.foundReceiptsFor = vi.fn((rows, no) => new Map(rows.filter(r => r.id === 'old' && !no('old').includes('d1')).map(r => [r.id, OFFER])));
      deps.addFoundReceipt = vi.fn(async (_id, where) => { costs.find(e => String(e.id) === where.expenseId).receiptFiles = ['local:r.pdf']; return ['local:r.pdf']; });
      deps.dropFoundReceipt = vi.fn(async (_id, where) => { costs.find(e => String(e.id) === where.expenseId).receiptFiles = []; return true; });
    });

    it('adds it only on a yes, and Undo takes it off', async () => {
      const host = await october();
      expect(host.querySelector('.bm-found').textContent).toContain('Your order');
      expect(deps.addFoundReceipt).not.toHaveBeenCalled();
      host.querySelector('[data-bank-found-yes]').click();
      await settle();
      expect(deps.addFoundReceipt).toHaveBeenCalledWith('d1', { expenseId: '1', bookId: '', bankLine: 'old' });
      expect(host.querySelector('.bm-found')).toBeNull();
      expect(host.querySelector('.bank-message').textContent).toContain('The receipt from Staples is on that cost.');
      host.querySelector('[data-bank-undo-last]').click();
      await settle();
      expect(deps.dropFoundReceipt).toHaveBeenCalledWith('d1', { expenseId: '1', bookId: '', bankLine: 'old' }, ['local:r.pdf']);
      expect(host.querySelector('.bm-found')).not.toBeNull();
    });

    it('says so when it can’t be saved, and leaves the offer', async () => {
      deps.addFoundReceipt = vi.fn(async () => null);
      const host = await october();
      host.querySelector('[data-bank-found-yes]').click();
      await settle();
      expect(host.querySelector('.bank-message').textContent).toContain('Could not add that receipt');
      expect(host.querySelector('.bm-found')).not.toBeNull();
    });

    it('never offers one again after "Not this", until Undo', async () => {
      const host = await october();
      host.querySelector('[data-bank-found-no]').click();
      await settle();
      expect(kept().noReceipt.old.not).toEqual(['d1']);
      expect(host.querySelector('.bm-found')).toBeNull();
      expect(host.querySelector('[data-bank-find="old"]')).not.toBeNull();
      host.querySelector('[data-bank-undo-last]').click();
      await settle();
      expect(host.querySelector('.bm-found')).not.toBeNull();
    });
  });

  it('opens on the month the To-do list asked for, and notes the open deposits for it', async () => {
    const host = await mount(LINES);
    const { focusBankMonth } = await import('../src/features/bank-check.js');
    expect(focusBankMonth('2026-10')).toBe(true);
    expect(host.querySelector('.bank-tally-title').textContent).toMatch(/^October/);
    expect(focusBankMonth('2020-01')).toBe(false);
    expect(JSON.parse(localStorage.getItem(`lyrical-bank-open-deposits-v1:${uid}`))).toEqual({ '2026-11': 3 });
  });
});
