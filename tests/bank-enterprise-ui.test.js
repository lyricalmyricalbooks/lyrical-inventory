// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { bankRowDoubles } from '../src/lib/bank-ledger.js';

vi.mock('../src/styles/bank-check.css', () => ({}));

const lineOut = (id, date, description, amount, account = 'TD Visa ••1234', extra = {}) => ({
  id,
  date,
  description,
  amount: Math.abs(amount),
  currency: 'CAD',
  source: `bank:${account}`,
  account,
  ...extra,
});

const lineIn = (id, date, description, amount, account = 'TD Chequing', extra = {}) => ({
  id,
  date,
  description,
  amount: -Math.abs(amount),
  currency: 'CAD',
  source: `bank:${account}`,
  account,
  ...extra,
});

function enterpriseDeps() {
  const businessExpenses = [];
  const businessIncome = [];
  const bookStates = {
    hound: {
      title: 'The Hound',
      hist: [{ date: '2026-11-24', chan: 'Website', num: 'W99', qty: 2, price: 25, stripeFee: 0 }],
      ledger: [],
      expenses: [],
      invoices: [{ id: 'inv-1', invoiceNum: 'INV-44', storeName: 'Type Books', date: '2026-11-20', total: 120.0, status: 'sent' }],
      artistPayouts: [{ id: 'pay-1', date: '2026-11-18', amount: 80.0, note: 'Autumn royalties' }],
    },
  };
  let nextId = 200;

  const deps = {
    publisher: () => true,
    user: () => ({ uid: 'u1' }),
    service: () => '',
    categories: ['Software & Subscriptions', 'Shipping & Postage', 'Travel', 'Office Supplies', 'Other'],
    expenses: () => businessExpenses,
    bookCosts: () => (bookStates.hound.expenses || []).map(e => ({ ...e, bookId: 'hound', bookTitle: 'The Hound' })),
    ruleCategory: () => '',
    habitCategory: () => '',
    ledgerReady: () => true,
    saveLedger: vi.fn(async () => true),
    fileBankExpense: vi.fn(async ({ bankLine, desc, cat, currency, amount, date, paidWith }) => {
      const row = { id: nextId++, bankLine, desc, cat, currency, amount, date, paidWith };
      businessExpenses.push(row);
      return row;
    }),
    removeBankExpense: vi.fn((bankLine, id) => {
      const idx = businessExpenses.findIndex(r => r.bankLine === bankLine && String(r.id) === String(id));
      if (idx >= 0) { businessExpenses.splice(idx, 1); return true; }
      return false;
    }),
    fileBankSplitExpense: vi.fn(async ({ bankLine, splitId, desc, cat, currency, amount, date, paidWith, bookId, trip }) => {
      if (bookId && bookStates[bookId]) {
        const entry = { id: nextId++, bankLine, ...(splitId ? { bankSplitId: splitId } : {}), desc, cat, currency, amount, date, paidWith, trip };
        bookStates[bookId].expenses.push(entry);
        return entry;
      }
      const entry = { id: nextId++, bankLine, ...(splitId ? { bankSplitId: splitId } : {}), desc, cat, currency, amount, date, paidWith, trip };
      businessExpenses.push(entry);
      return entry;
    }),
    removeBankSplitExpenses: vi.fn(async (bankLine) => {
      for (let i = businessExpenses.length - 1; i >= 0; i--) {
        if (businessExpenses[i].bankLine === bankLine) businessExpenses.splice(i, 1);
      }
      for (const st of Object.values(bookStates)) {
        for (let i = st.expenses.length - 1; i >= 0; i--) {
          if (st.expenses[i].bankLine === bankLine) st.expenses.splice(i, 1);
        }
      }
    }),
    fileBankIncome: vi.fn(({ bankLine, date, amount, desc, cat, account }) => {
      const row = { id: nextId++, bankLine, date, amount, desc, cat, account };
      businessIncome.push(row);
      return row;
    }),
    removeBankIncome: vi.fn((bankLine) => {
      for (let i = businessIncome.length - 1; i >= 0; i--) {
        if (businessIncome[i].bankLine === bankLine) businessIncome.splice(i, 1);
      }
    }),
    attachBankReceiptFile: vi.fn(async ({ bankLine }, file) => {
      const target = businessExpenses.find(e => e.bankLine === bankLine);
      if (!target) return null;
      target.receipt = `local://bank-receipts/${file.name}`;
      return target.receipt;
    }),
    bankEnterpriseData: () => ({
      books: { hound: { id: 'hound', title: 'The Hound' } },
      states: bookStates,
      baseCurrency: 'CAD',
      businessIncome,
      taxCategories: ['Software & Subscriptions', 'Shipping & Postage', 'Travel', 'Office Supplies', 'Other'],
    }),
  };

  return { deps, businessExpenses, businessIncome, bookStates };
}

async function mount(lines, deps) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({
    lines, links: {}, answers: {}, who: {}, rules: [], cursors: {},
  }));
  const { mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  host.querySelector('[data-bank-period="all"]').click();
  return host;
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0));
};
const saved = () => JSON.parse(localStorage.getItem('lyrical-bank-check-v1:u1'));

describe('Enterprise Bank Check UI integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock';
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
  });

  it('renders account cards with opening balance + register balance, filters search, runs bulk actions, and logs audit', async () => {
    const { deps, businessExpenses } = enterpriseDeps();
    const host = await mount([
      lineOut('v1', '2026-11-10', 'ADOBE CREATIVE CLOUD', 30.0, 'TD Visa ••1234'),
      lineOut('v2', '2026-11-12', 'CANADA POST', 20.0, 'TD Visa ••1234'),
      lineIn('c1', '2026-11-15', 'STRIPE TRANSFER PAYOUT', 50.0, 'TD Chequing'),
    ], deps);

    expect(host.querySelectorAll('.bank-account-card').length).toBe(3);

    // Edit opening balance for TD Chequing to 1000.00 -> Register Balance = 1000 + 50 = 1050.00
    host.querySelector('[data-bank-opening-open="TD Chequing"]').click();
    host.querySelector('[data-bank-opening-balance]').value = '1000';
    host.querySelector('[data-bank-opening-save="TD Chequing"]').click();
    await settle();
    expect(host.textContent).toContain('$1,050.00');

    // Filter search for Adobe
    const search = host.querySelector('[data-bank-search]');
    search.value = 'adobe';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.querySelectorAll('[data-bank-line="v1"]').length).toBe(1);
    expect(host.querySelectorAll('[data-bank-line="v2"]').length).toBe(0);

    // Reset filter and test checkbox Bulk Business with category
    host.querySelector('[data-bank-filter-clear]').click();
    host.querySelector('[data-bank-select="v1"]').click();
    host.querySelector('[data-bank-select="v2"]').click();
    expect(host.querySelector('.bank-bulk-bar').textContent).toContain('2 selected');
    host.querySelector('[data-bank-bulk-cat]').value = 'Software & Subscriptions';
    host.querySelector('[data-bank-bulk="business"]').click();
    await settle();
    expect(businessExpenses).toHaveLength(2);
    expect(saved().auditLog.some(a => a.action === 'bulk_action')).toBe(true);

    // Switch to Register tab and sort table
    host.querySelector('[data-bank-pile="register"]').click();
    expect(host.querySelectorAll('.bank-table tbody tr').length).toBe(3);
    host.querySelector('[data-bank-sort-col="amount"]').click();
    expect(host.querySelector('[data-bank-sort-col="amount"]').closest('th').getAttribute('aria-sort')).toBe('descending');
  });

  it('supports Money-In Deposits classification into TAX_CENTER.businessIncome and payout matching', async () => {
    const { deps, businessIncome } = enterpriseDeps();
    const host = await mount([
      lineIn('d-inv', '2026-11-22', 'E-TRANSFER TYPE BOOKS', 120.0, 'TD Chequing'),
      lineIn('d-grant', '2026-11-25', 'ONTARIO ARTS GRANT', 800.0, 'TD Chequing'),
    ], deps);

    host.querySelector('[data-bank-pile="deposits"]').click();
    expect(host.textContent).toContain('INV-44');

    // Accept suggested consignment match
    host.querySelector('[data-bank-dep-accept="d-inv"]').click();
    await settle();
    expect(saved().depositAnswers['d-inv'].value).toBe('consignment');

    // File grant as Other Business Income -> saved to businessIncome
    const catSel = host.querySelector('[data-bank-dep-cat="d-grant"]');
    catSel.value = 'Grant / Funding';
    catSel.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    host.querySelector('[data-bank-dep-answer="other_income"][data-line="d-grant"]').click();
    await settle();
    expect(businessIncome).toHaveLength(1);
    expect(businessIncome[0]).toMatchObject({ bankLine: 'd-grant', amount: 800, cat: 'Grant / Funding' });

    // Move back removes from businessIncome
    host.querySelector('[data-bank-dep-back="d-grant"]').click();
    await settle();
    expect(businessIncome).toHaveLength(0);
  });

  it('supports Multi-Category/Book Splits without triggering duplicate detection, plus Period Lock reconciliation', async () => {
    const { deps, businessExpenses, bookStates } = enterpriseDeps();
    const host = await mount([
      lineOut('c1', '2026-11-15', 'STAPLES STUDIO', 100.0, 'TD Chequing'),
      lineIn('c2', '2026-11-16', 'STRIPE PAYOUT', 200.0, 'TD Chequing'),
    ], deps);

    // Open Inspector Drawer -> Multi-Split tab
    host.querySelector('[data-bank-inspect="c1"]').click();
    host.querySelector('[data-bank-inspect-tab="split"]').click();
    host.querySelector('[data-bank-ms-cat="0"]').value = 'Office Supplies';
    host.querySelector('[data-bank-ms-cat="0"]').dispatchEvent(new Event('change', { bubbles: true }));
    host.querySelector('[data-bank-ms-book="1"]').value = 'hound';
    host.querySelector('[data-bank-ms-book="1"]').dispatchEvent(new Event('change', { bubbles: true }));
    host.querySelector('[data-bank-ms-cat="1"]').value = 'Travel';
    host.querySelector('[data-bank-ms-cat="1"]').dispatchEvent(new Event('change', { bubbles: true }));
    host.querySelector('[data-bank-ms-save="c1"]').click();
    await settle();

    // 1 split in general businessExpenses ($50), 1 split in hound expenses ($50)
    expect(businessExpenses).toHaveLength(1);
    expect(businessExpenses[0].bankSplitId).toBe('s0');
    expect(bookStates.hound.expenses).toHaveLength(1);
    expect(bookStates.hound.expenses[0].bankSplitId).toBe('s1');
    // Double-filing guard must NOT flag distinct split rows as accidental doubles!
    expect(bankRowDoubles([...businessExpenses, ...bookStates.hound.expenses])).toEqual([]);

    // Reconcile TD Chequing: Opening = 0, Ending = +200 - 100 = 100
    host.querySelector('[data-bank-pile="reconcile"]').click();
    const endEl = host.querySelector('[data-bank-recon-ending]');
    endEl.value = '100';
    endEl.dispatchEvent(new Event('change', { bubbles: true }));
    host.querySelector('[data-bank-recon-select-all]').click();
    expect(host.querySelector('[data-bank-recon-lock]').disabled).toBe(false);
    host.querySelector('[data-bank-recon-lock]').click();
    await settle();

    // Period Lock must block Move Back on locked line c1 until reopened
    host.querySelector('[data-bank-pile="done"]').click();
    expect(host.querySelector('.bank-recon-badge').textContent).toContain('R');
    host.querySelector('[data-bank-back="c1"]').click();
    await settle();
    expect(host.querySelector('.bank-message').textContent).toContain('Locked by reconciliation');
    expect(businessExpenses).toHaveLength(1);

    // Reopen period -> Move back succeeds cleanly
    host.querySelector('[data-bank-pile="reconcile"]').click();
    host.querySelector('[data-bank-recon-reopen]').click();
    await settle();
    host.querySelector('[data-bank-pile="done"]').click();
    host.querySelector('[data-bank-back="c1"]').click();
    await settle();
    expect(businessExpenses).toHaveLength(0);
    expect(bookStates.hound.expenses).toHaveLength(0);
  });

  it('supports Enterprise Multi-Condition Rules builder + Test Rule live preview and Manual Find Match', async () => {
    const { deps, bookStates } = enterpriseDeps();
    const host = await mount([
      lineOut('r-pay', '2026-11-18', 'INTERAC E-TFR AUTHOR', 80.0, 'TD Chequing'),
      lineOut('bell', '2026-11-20', 'BELL CANADA', 65.0, 'TD Visa ••1234'),
    ], deps);

    // Manual Find Match to existing Author Payout ($80.00)
    host.querySelector('[data-bank-inspect="r-pay"]').click();
    host.querySelector('[data-bank-inspect-tab="match"]').click();
    expect(host.textContent).toContain('Autumn royalties');
    host.querySelector('[data-bank-match-pick="payout:hound:pay-1"]').click();
    host.querySelector('[data-bank-match-apply="r-pay"]').click();
    await settle();
    expect(saved().links['r-pay']).toBe('payout:hound:pay-1');

    // Enterprise Rules Tab -> Test rule & Save priority rule
    host.querySelector('[data-bank-pile="rules"]').click();
    const nameEl = host.querySelector('[data-bank-erule-name]');
    nameEl.value = 'Bell Business Phone';
    nameEl.dispatchEvent(new Event('input', { bubbles: true }));
    const valEl = host.querySelector('[data-bank-erule-cval="0"]');
    valEl.value = 'BELL CANADA';
    valEl.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('[data-bank-erule-test]').click();
    expect(host.querySelector('.bank-erule-preview').textContent).toContain('matches 1 transaction ($65.00)');

    host.querySelector('[data-bank-erule-save]').click();
    await settle();
    expect(saved().rules.some(r => r.name === 'Bell Business Phone')).toBe(true);
    expect(bookStates.hound.artistPayouts).toHaveLength(1);
  });
});
