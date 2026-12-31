// @vitest-environment jsdom
// Costs and payments on the bank check, clicked through: two weeks of only
// showing, the question at the end, and once it is on, what it does and Undo.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { localDayPlus } from '../src/lib/calendar-day.js';

const uid = 'u1';
const KEY = `lyrical-bank-check-v1:${uid}`;
const L = (id, date, description, amount) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Chequing ••1' });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)); };
const kept = () => JSON.parse(localStorage.getItem(KEY));
const ON = { auto: { startedOn: '2026-01-01', choice: 'on', at: 1 } };

let deps, costs, books, states, paid;

const LINES = [
  L('n0', localDayPlus(-150), 'STAPLES #44', 20), L('n1', localDayPlus(-120), 'STAPLES #44', 21), L('n2', localDayPlus(-90), 'STAPLES #44', 19),
  L('new', localDayPlus(-20), 'STAPLES #44', 20.5), L('big', localDayPlus(-21), 'STAPLES #44', 95), L('first', localDayPlus(-22), 'CURRYS ARTISTS', 12),
  L('inv', localDayPlus(-19), 'INTERAC E-TRANSFER FROM DRIFTWOOD BOOKS', -48), L('mira', localDayPlus(-18), 'INTERAC E-TRANSFER TO MIRA SOLBERG', 60),
];
const ANSWERS = Object.fromEntries(['n0', 'n1', 'n2'].map(id => [id, { as: 'business', cat: 'Other Supplies', at: 1 }]));

async function mount(saved = {}, lines = LINES) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem(KEY, JSON.stringify({ lines, links: {}, answers: ANSWERS, who: {}, rules: [], cursors: {}, ...saved }));
  const { mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  await settle();
  return host;
}
const everyMonth = (host, find) => {
  const out = [];
  const months = [...new Set(LINES.map(l => l.date.slice(0, 7)))];
  for (const m of months) {
    const b = document.createElement('button'); b.dataset.bankShowMonth = m; host.append(b); b.click();
    out.push(...find(host));
  }
  return out;
};
const show = (host, id) => { const b = document.createElement('button'); b.dataset.bankShowMonth = LINES.find(l => l.id === id).date.slice(0, 7); host.append(b); b.click(); };
const click = async (host, sel) => { host.querySelector(sel).click(); await settle(); };

beforeEach(() => {
  costs = []; paid = [];
  books = { h: { id: 'h', title: 'Harbour', author: 'Mira Solberg', currency: 'CAD', profitTiers: [{ artistPct: 50, upTo: null }] } };
  states = { h: { hist: [{ num: 1, qty: 6, price: 20, date: localDayPlus(-60) }], ledger: [], stores: [{ id: 'dw', name: 'Driftwood Books' }], artistPayouts: [],
    invoices: [{ id: 'inv7', num: '2041', status: 'sent', storeName: 'Driftwood Books', currency: '$', currencyCode: 'CAD', total: 48, date: localDayPlus(-40), items: [] }] } };
  let next = 1;
  deps = {
    publisher: () => true, user: () => ({ uid }), service: () => '', ruleCategory: () => '', habitCategory: () => '',
    expenses: () => costs, bookCosts: () => [], categories: ['Other Supplies', 'Other'], ledgerReady: () => true, saveLedger: vi.fn(async () => true),
    fileBankExpense: vi.fn(async row => { const e = { id: next++, ...row }; costs.push(e); return e; }),
    removeBankExpense: vi.fn(id => { costs = costs.filter(e => e.bankLine !== id); return true; }),
    fileBankIncome: vi.fn(), removeBankIncome: vi.fn(),
    payShopSales: vi.fn(async ids => { paid.push(...ids); return ids.map(id => (id.startsWith('inv:') ? { id, paid: {} } : { id, payout: 'p1', bookId: 'h' })); }),
    oweShopSales: vi.fn(async rows => { paid = paid.filter(id => !rows.some(r => r.id === id)); return rows.length; }),
    foundReceiptsFor: vi.fn(rows => new Map(rows.filter(r => r.id === 'new').map(r => [r.id, { id: 'd1', vendor: 'Staples', date: r.line.date, amount: 20.5, currency: 'CAD', url: 'https://mail.google.com/x' }]))),
    addFoundReceipt: vi.fn(async () => ['local:r.pdf']), dropFoundReceipt: vi.fn(async () => true),
    bankEnterpriseData: () => ({ books, states, baseCurrency: 'CAD', businessIncome: [], taxCategories: ['Other'] }),
  };
});

describe('costs and payments, the two weeks', () => {
  it('starts by itself, only shows, and says why it asks about the rest', async () => {
    const host = await mount();
    expect(kept().prefs.auto.startedOn).toBe(localDayPlus(0));
    expect(costs.map(c => c.bankLine).sort()).toEqual(['n0', 'n1', 'n2']);
    expect(paid).toEqual([]);
    const picks = everyMonth(host, h => [...h.querySelectorAll('[data-bank-yes-pick]')].map(x => x.dataset.bankYesPick));
    expect(picks.sort()).toEqual(['inv', 'mira', 'new']);
    expect(Object.keys(kept().auto).sort()).toEqual(['inv', 'mira', 'new']);
    show(host, 'new');
    expect(host.textContent).toContain('It would have done these');
    show(host, 'big');
    await click(host, '[data-bank-step="tell"]');
    expect(host.textContent).toContain('Far more than usual');
    show(host, 'first');
    await click(host, '[data-bank-step="tell"]');
    expect(host.textContent).toContain('First time here');
  });

  it('marks an invoice and an author paid only on a yes', async () => {
    const host = await mount();
    for (const id of ['inv', 'mira']) { show(host, id); if (host.querySelector('[data-bank-yes-all]')) await click(host, '[data-bank-yes-all]'); }
    expect(paid.sort()).toEqual(['author:h:6000', 'inv:h:inv7']);
    expect(kept().answers.mira).toMatchObject({ as: 'author', books: [{ bookId: 'h', cents: 6000 }] });
    expect(kept().who).toEqual({});
  });

  it('asks how it goes on, with the score, and never turns itself on', async () => {
    const auto = { new: { said: 'business|Other Supplies', at: 1 }, big: { said: 'business|Other Supplies', at: 1 } };
    const host = await mount({ prefs: { auto: { startedOn: localDayPlus(-15), at: 1 } }, auto, answers: { ...ANSWERS, new: { as: 'business', cat: 'Other Supplies', at: 2 }, big: { as: 'review', at: 2 } } });
    expect(host.textContent).toContain('Two weeks: 1 of 2 were right');
    expect(paid).toEqual([]);
    await click(host, '[data-bank-auto-set="off"]');
    expect(kept().prefs.auto.choice).toBe('off');
    expect(paid).toEqual([]);
  });
});

describe('costs and payments, done by itself', () => {
  it('files and marks what is sure, adds the receipt, and Undo takes one back for good', async () => {
    let host = await mount({ prefs: ON });
    expect(paid.sort()).toEqual(['author:h:6000', 'inv:h:inv7']);
    expect(costs.map(c => c.bankLine).sort()).toEqual(['n0', 'n1', 'n2', 'new']);
    expect(deps.addFoundReceipt).toHaveBeenCalledTimes(1);
    show(host, 'new');
    expect(host.querySelector('[data-bank-auto-undo="new"]').closest('li').textContent).toContain('receipt added');
    await click(host, '[data-bank-auto-undo="new"]');
    expect(deps.dropFoundReceipt).toHaveBeenCalledWith('d1', expect.anything(), ['local:r.pdf']);
    expect(costs.some(c => c.bankLine === 'new')).toBe(false);
    show(host, 'inv');
    await click(host, '[data-bank-auto-undo="inv"]');
    expect(paid).toEqual(['author:h:6000']);
    const saved = kept();
    host = await mount(saved);
    expect(paid).toEqual(['author:h:6000']);
    expect(costs.some(c => c.bankLine === 'new')).toBe(false);
  });

  it('puts a payment back with the questions when the invoice could not be marked', async () => {
    deps.payShopSales = vi.fn(async () => []);
    await mount({ prefs: ON });
    expect(kept().auto.inv).toMatchObject({ undone: true });
    expect(kept().depositAnswers.inv.value).toBe('');
  });

  it('asks about an invoice whose sale is also on another one', async () => {
    states.h.ledger = [{ id: 's1', type: 'Sale', storeId: 'dw', status: 'pending', amountDue: 48, date: localDayPlus(-50) }];
    states.h.invoices[0].items = [{ _ledgerId: 's1' }];
    states.h.invoices.push({ id: 'inv8', num: '2050', status: 'sent', storeName: 'Driftwood Books', currencyCode: 'CAD', total: 70, date: localDayPlus(-30), items: [{ _ledgerId: 's1' }] });
    await mount({ prefs: ON });
    expect(paid).toEqual(['author:h:6000']);
  });

  it('does nothing before the books have loaded', async () => {
    deps.ledgerReady = () => false;
    await mount({ prefs: ON });
    expect(paid).toEqual([]);
  });
});
