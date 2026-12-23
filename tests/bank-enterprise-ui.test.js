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
  host.querySelector('[data-bank-pile="review"]').click();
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

    expect(host.querySelectorAll('.bank-account-card').length).toBe(0);
    expect(host.querySelectorAll('.bank-acct-chip').length).toBe(3);

    // Edit opening balance inside Reconcile -> Account balances panel
    host.querySelector('[data-bank-pile="reconcile"]').click();
    expect(host.querySelectorAll('.bank-account-card').length).toBe(3);
    host.querySelector('[data-bank-opening-open="TD Chequing"]').click();
    host.querySelector('[data-bank-opening-balance]').value = '1000';
    host.querySelector('[data-bank-opening-save="TD Chequing"]').click();
    await settle();
    expect(host.textContent).toContain('$1,050.00');
    host.querySelector('[data-bank-pile="review"]').click();

    // Collapsible Filters panel starts closed, opens cleanly
    expect(host.querySelector('[data-bank-filter-dir]')).toBeNull();
    host.querySelector('[data-bank-filters-toggle]').click();
    expect(host.querySelector('[data-bank-filter-dir]')).toBeTruthy();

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

    // File grant as Other Business Income via overflow ⋯ menu -> saved to businessIncome
    host.querySelector('[data-bank-menu-toggle="d-grant"]').click();
    const catSel = host.querySelector('[data-bank-dep-cat="d-grant"]');
    catSel.value = 'Grant / Funding';
    catSel.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    host.querySelector('.bank-more-menu [data-bank-dep-answer="other_income"][data-line="d-grant"]').click();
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

    // Open Inspector Drawer via overflow ⋯ menu -> Multi-Split tab
    host.querySelector('[data-bank-menu-toggle="c1"]').click();
    host.querySelector('.bank-more-menu [data-bank-inspect="c1"]').click();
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
    host.querySelector('[data-bank-menu-toggle="r-pay"]').click();
    host.querySelector('.bank-more-menu [data-bank-inspect="r-pay"]').click();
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

describe('Enterprise Bank Check persistence, selects, tombstones, and re-split regressions', () => {
  it('renders valid select tags for opening balance kind and rule direction without trailing quotes', async () => {
    const { renderEnterpriseRulesView, renderAccountCards } = await import('../src/lib/bank-enterprise-view.js');
    const stripHtml = renderAccountCards({
      accounts: [{
        account: 'Visa',
        accountKind: 'credit',
        registerBalance: -550,
        openingBalance: -500,
        hasAnchor: true,
        unreviewedCount: 1,
        totalLines: 1,
      }],
      accountMeta: { Visa: { openingBalance: -500, kind: 'credit', openingDate: '2026-11-01' } },
      openingEditFor: 'Visa',
    });
    const host = document.createElement('div');
    host.innerHTML = stripHtml;
    const kindSelect = host.querySelector('[data-bank-opening-kind]');
    expect(kindSelect).toBeTruthy();
    expect(kindSelect.value).toBe('credit');

    const rulesHtml = renderEnterpriseRulesView({
      rules: [],
      draft: {
        name: 'Payouts',
        direction: 'in',
        logic: 'all',
        conditions: [{ field: 'description', op: 'contains', value: 'STRIPE' }],
        as: 'payout',
      },
      categories: ['Shipping', 'Printing'],
    });
    host.innerHTML = rulesHtml;
    const dirSelect = host.querySelector('[data-bank-erule-dir]');
    expect(dirSelect).toBeTruthy();
    expect(dirSelect.value).toBe('in');
    expect(host.querySelector('[data-bank-erule-logic]')?.tagName).toBe('SELECT');
    expect(host.querySelector('[data-bank-erule-as]')?.tagName).toBe('SELECT');
    expect(host.querySelector('[data-bank-erule-cat]')?.tagName).toBe('SELECT');
    expect(host.querySelector('[data-bank-erule-book]')?.tagName).toBe('SELECT');
  });

  it('preserves tombstoned depositLinks across mergeBankData and returns moved-back deposits to review', async () => {
    const { mergeBankData } = await import('../src/lib/bank-sort.js');
    const { sortDeposits } = await import('../src/lib/bank-deposits.js');
    const cloudOlder = {
      lines: [{ id: 'dep1', date: '2026-11-10', description: 'STRIPE TRANSFER', amount: -250, currency: 'CAD' }],
      depositAnswers: { dep1: { value: 'payout', at: 100 } },
      depositLinks: { dep1: { id: 'ord_1', at: 100 } },
    };
    const localNewerTombstone = {
      lines: [{ id: 'dep1', date: '2026-11-10', description: 'STRIPE TRANSFER', amount: -250, currency: 'CAD' }],
      depositAnswers: { dep1: { value: '', at: 200 } },
      depositLinks: { dep1: { id: '', at: 200 } },
    };
    const merged = mergeBankData(cloudOlder, localNewerTombstone);
    expect(merged.depositLinks.dep1.id).toBe('');
    const sorted = sortDeposits(merged.lines, {
      depositAnswers: merged.depositAnswers,
      depositLinks: merged.depositLinks,
    });
    expect([...sorted.ready, ...sorted.review].some(item => item.line.id === 'dep1')).toBe(true);
    expect(sorted.matched.some(item => item.line.id === 'dep1')).toBe(false);
  });

  it('clears prior links and writes new split rows when re-splitting an already-filed charge', async () => {
    vi.resetModules();
    localStorage.clear();
    const { deps, businessExpenses } = enterpriseDeps();
    businessExpenses.push({
      id: 101,
      bankLine: 'l_split',
      desc: 'STAPLES',
      cat: 'Office Supplies',
      currency: 'CAD',
      amount: 100,
      date: '2026-11-04',
      paidWith: 'TD Chequing',
    });
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({
      lines: [lineOut('l_split', '2026-11-04', 'STAPLES', 100, 'TD Chequing')],
      links: { l_split: '101' },
      linkTimes: { l_split: 100 },
      answers: { l_split: { as: 'business', cat: 'Office Supplies', at: 100 } },
      who: {},
      rules: [],
      cursors: {},
    }));

    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    await mountBankCheck(host, deps);
    host.querySelector('[data-bank-pile="review"]').click();
    host.querySelector('[data-bank-period="all"]').click();
    await settle();

    host.querySelector('[data-bank-pile="done"]').click();
    host.querySelector('[data-bank-inspect="l_split"]').click();
    host.querySelector('[data-bank-inspect-tab="split"]').click();

    const setSelect = (sel, val) => {
      const el = host.querySelector(sel);
      el.value = val;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const setAmount = (sel, val) => {
      const el = host.querySelector(sel);
      el.value = val;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setSelect('[data-bank-ms-cat="0"]', 'Office Supplies');
    setAmount('[data-bank-ms-amt="0"]', '60.00');
    setSelect('[data-bank-ms-cat="1"]', 'Shipping & Postage');
    setAmount('[data-bank-ms-amt="1"]', '40.00');

    const saveBtn = host.querySelector('[data-bank-ms-save="l_split"]');
    expect(saveBtn?.disabled).toBe(false);
    saveBtn.click();
    await settle();

    expect(deps.removeBankSplitExpenses).toHaveBeenCalledWith('l_split');
    expect(deps.fileBankSplitExpense).toHaveBeenCalledTimes(2);
    const updatedRows = businessExpenses.filter(e => e.bankLine === 'l_split');
    expect(updatedRows).toHaveLength(2);
    expect(updatedRows.reduce((s, r) => s + r.amount, 0)).toBe(100);
    expect(saved().splits.l_split.rows).toHaveLength(2);
    expect(saved().links.l_split).not.toBe('101');
    expect(String(saved().links.l_split)).toContain(',');
  });

  it('supports Group toggle, Instant Undo, Keyboard shortcuts, Ready preview cap, and slide-over backdrop close', async () => {
    const { deps, businessExpenses } = enterpriseDeps();
    const host = await mount([
      lineOut('c1', '2026-11-05', 'CHIPOTLE 1111', 12.0, 'TD Visa ••1234'),
      lineOut('c2', '2026-11-20', 'CHIPOTLE 2222', 18.0, 'TD Visa ••1234'),
      lineOut('a1', '2026-11-12', 'ADOBE CLOUD', 40.0, 'TD Chequing'),
      lineOut('b1', '2026-11-14', 'BELL CANADA', 60.0, 'TD Visa ••1234'),
    ], deps);

    // No duplicate bottom Rules or Month check panels on To review
    expect(host.querySelector('.bank-rules')).toBeNull();
    expect(host.querySelector('.bank-month')).toBeNull();
    // Group row date range always shows oldest – newest even when sorted Oldest/Largest
    expect(host.querySelector('[data-bank-group]').textContent).toMatch(/Nov 5(, 2026)? – Nov 20(, 2026)?/);
    const sortSel = host.querySelector('[data-bank-sort]');
    sortSel.value = 'amount-desc';
    sortSel.dispatchEvent(new Event('change', { bubbles: true }));
    expect(host.querySelector('[data-bank-group]').textContent).toMatch(/Nov 5(, 2026)? – Nov 20(, 2026)?/);

    // Toggle Group shops off -> flat list shows c1 and c2 individually
    host.querySelector('[data-bank-group-toggle]').click();
    expect(host.querySelectorAll('[data-bank-group]').length).toBe(0);
    expect(host.querySelectorAll('.bank-row-review[data-bank-line]').length).toBe(4);

    // Keyboard J selects first row, P classifies as personal, U undoes
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(host.querySelector('.bank-row.is-kb-focus')).toBeTruthy();
    const firstId = host.querySelector('.bank-row.is-kb-focus').dataset.bankLine;
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    await settle();
    expect(saved().answers[firstId].as).toBe('personal');
    expect(host.querySelector('[data-bank-undo-last]')).toBeTruthy();

    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }));
    await settle();
    expect(saved().answers[firstId].as).toBe('');
    expect(host.querySelectorAll('.bank-row-review[data-bank-line]').length).toBe(4);

    // Turn grouping back on, answer group, and undo entire group in one click
    host.querySelector('[data-bank-group-toggle]').click();
    host.querySelector('[data-bank-group-answer="business"]').click();
    await settle();
    expect(businessExpenses).toHaveLength(2);
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect(businessExpenses).toHaveLength(0);

    // Slide-over drawer opens and closes via backdrop click
    host.querySelector('[data-bank-menu-toggle="a1"]').click();
    host.querySelector('.bank-more-menu [data-bank-inspect="a1"]').click();
    expect(host.querySelector('[data-bank-drawer-backdrop]')).toBeTruthy();
    host.querySelector('[data-bank-drawer-backdrop]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(host.querySelector('[data-bank-drawer-backdrop]')).toBeNull();

    // Month check lives inside Reconcile
    host.querySelector('[data-bank-pile="reconcile"]').click();
    expect(host.querySelector('.bank-month')).toBeTruthy();
  });

  it('caps Ready to file preview to 5 rows with a Show all toggle and File all button in header', async () => {
    const { deps } = enterpriseDeps();
    const lines = [
      lineOut('seed', '2026-10-01', 'NETFLIX STUDIO', 15.0, 'TD Visa ••1234'),
      lineOut('seed2', '2026-10-02', 'NETFLIX STUDIO', 15.0, 'TD Visa ••1234'),
      lineOut('seed3', '2026-10-03', 'NETFLIX STUDIO', 15.0, 'TD Visa ••1234'),
      ...Array.from({ length: 7 }, (_, i) => lineOut(`r${i}`, `2026-11-0${i + 1}`, 'NETFLIX STUDIO', 15.0, 'TD Visa ••1234')),
    ];
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({
      lines,
      links: {},
      answers: {
        seed: { as: 'personal', at: 10 },
        seed2: { as: 'personal', at: 11 },
        seed3: { as: 'personal', at: 12 },
      },
      who: {},
      rules: [],
      cursors: {},
    }));
    const { mountBankCheck } = await import('../src/features/bank-check.js');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    await mountBankCheck(host, deps);
    host.querySelector('[data-bank-pile="review"]').click();
    host.querySelector('[data-bank-period="all"]').click();
    await settle();

    expect(host.querySelectorAll('.bank-ready-row').length).toBe(5);
    expect(host.querySelector('.bank-ready-head [data-bank-ready-all]')).toBeTruthy();
    host.querySelector('[data-bank-ready-toggle]').click();
    expect(host.querySelectorAll('.bank-ready-row').length).toBe(7);
  });

  it('splits review into Possible business vs Likely personal, sweeps safely with Undo, hides personal on Register, and sweeps deposits', async () => {
    const { deps } = enterpriseDeps();
    const host = await mount([
      lineOut('p1', '2026-11-10', 'METRO GROCERIES', 45.0, 'TD Visa ••1234'),
      lineOut('p2', '2026-11-12', 'CORNER BAKERY', 12.0, 'TD Visa ••1234'),
      lineOut('b1', '2026-11-14', 'CANADA POST SHIPPING', 28.0, 'TD Visa ••1234'),
      lineOut('amz', '2026-11-15', 'AMAZON.CA MARKETPLACE', 35.0, 'TD Visa ••1234'),
      lineIn('d1', '2026-11-16', 'E-TRANSFER MOM', 100.0, 'TD Chequing'),
    ], deps);

    // Section split: Canada Post -> Possible business (1); Metro, Bakery, Amazon -> Likely personal (3)
    const heads = [...host.querySelectorAll('.bank-section-head h4')].map(el => el.textContent.replace(/\s+/g, ' ').trim());
    expect(heads[0]).toBe('Possible business 1');
    expect(heads[1]).toBe('Probably personal 3');

    // Safe sweep marks Metro, Bakery, Amazon as Personal — skips Canada Post!
    host.querySelector('[data-bank-sweep-personal]').click();
    await settle();
    expect(saved().answers.p1.as).toBe('personal');
    expect(saved().answers.p2.as).toBe('personal');
    expect(saved().answers.amz.as).toBe('personal');
    expect(saved().answers.b1?.as || '').toBe('');
    // No noisy rule offer after sweeping personal
    expect(host.querySelector('[data-bank-rule]')).toBeNull();

    // Register Hide personal toggle filters out the 3 swept personal charges
    host.querySelector('[data-bank-pile="register"]').click();
    expect(host.querySelectorAll('.bank-table tbody tr').length).toBe(5);
    host.querySelector('[data-bank-filters-toggle]').click();
    host.querySelector('[data-bank-hide-personal]').click();
    expect(host.querySelectorAll('.bank-table tbody tr').length).toBe(2);

    // One deposit has its own Personal button, so the sweep isn't offered as well
    host.querySelector('[data-bank-pile="deposits"]').click();
    expect(host.querySelector('[data-bank-dep-sweep-personal]')).toBeNull();
    host.querySelector('[data-bank-dep-answer="skip"][data-line="d1"]').click();
    await settle();
    expect(saved().depositAnswers.d1.value).toBe('skip');
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect(saved().depositAnswers.d1.value).toBe('');
  });

  it('settles a refund and its charge with one yes, and brings both back together', async () => {
    const { deps } = enterpriseDeps();
    const host = await mount([
      lineOut('buy', '2026-11-10', 'CURRYS ARTISTS MATERIALS', 54.18, 'TD Visa ••1234'),
      lineIn('back', '2026-11-14', 'CURRYS ARTISTS MATERIALS', 54.18, 'TD Visa ••1234'),
      lineIn('grant', '2026-11-15', 'CANADA COUNCIL FOR THE ARTS', 900, 'TD Chequing'),
    ], deps);
    host.querySelector('[data-bank-pile="deposits"]').click();
    expect(host.querySelector('[data-bank-dep-sweep-personal]')).toBeNull();
    host.querySelector('[data-bank-dep-yes="back"]').click();
    await settle();
    expect(saved().depositAnswers.back.value).toBe('refund');
    expect(saved().refunds.buy.by).toBe('back');
    host.querySelector('[data-bank-dep-back="back"]').click();
    await settle();
    expect(saved().refunds.buy.by).toBeUndefined();
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect(saved().refunds.buy.by).toBe('back');
    expect(saved().depositAnswers.back.value).toBe('refund');

    host.querySelector('[data-bank-dep-yes="grant"]').click();
    await settle();
    expect(saved().depositCats.grant.value).toBe('Grant / Funding');
    expect(host.querySelector('.bank-tally-title').textContent).toBe('Everything has an answer');
  });

  it('sweeps only the deposits it knows nothing about, with Undo', async () => {
    const { deps } = enterpriseDeps();
    const host = await mount([
      lineIn('s1', '2026-11-10', 'E-TRANSFER MOM', 100, 'TD Chequing'),
      lineIn('s2', '2026-11-11', 'DEPOSIT - CHEQUE', 240, 'TD Chequing'),
      lineIn('s3', '2026-11-12', 'CANADA COUNCIL FOR THE ARTS', 900, 'TD Chequing'),
      lineIn('s4', '2026-11-13', 'STRIPE PAYOUT', 77, 'TD Chequing'),
    ], deps);
    host.querySelector('[data-bank-pile="deposits"]').click();
    host.querySelector('[data-bank-dep-sweep-personal]').click();
    await settle();
    expect(Object.keys(saved().depositAnswers).sort()).toEqual(['s1', 's2']);
    host.querySelector('[data-bank-undo-last]').click();
    await settle();
    expect(saved().depositAnswers.s1.value).toBe('');
  });
});
