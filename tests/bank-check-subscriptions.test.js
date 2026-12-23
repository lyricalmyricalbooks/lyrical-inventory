// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { bankSubscriptionMatch } from '../src/lib/bank-recurring.js';

vi.mock('../src/styles/bank-check.css', () => ({}));

const line = (id, date, description, amount) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD Canada Trust', account: 'TD Chequing' });
const posted = (period, extra = {}) => ({ id: `e-${period}`, desc: 'Freedom Mobile (Recurring)', amount: 56.5, currency: 'CAD', date: `${period}-09`, recurringId: 'r1', recurringPeriod: period, cat: 'Other', ...extra });

// A small stand-in for the Tax Centre: subscriptions and the expense ledger.
function tax({ subs = [], ledger = [] } = {}) {
  let next = 100;
  const deps = {
    publisher: () => true,
    user: () => ({ uid: 'u1' }),
    service: () => '',
    expenses: () => ledger,
    ruleCategory: () => '',
    habitCategory: () => '',
    ledgerReady: () => true,
    subscriptions: () => subs,
    fileBankExpense: vi.fn(async ({ bankLine, desc, cat, currency, amount, date }) => {
      const entry = { id: next++, desc, cat, currency, amount, date, bankLine };
      ledger.unshift(entry);
      return entry;
    }),
    removeBankExpense: vi.fn((bankLine, id) => {
      const at = ledger.findIndex(row => row.bankLine === bankLine && row.id === id);
      if (at === -1) return false;
      ledger.splice(at, 1);
      return true;
    }),
    keepBankWithSubscription: vi.fn(async ({ line: l, subId }) => {
      const sub = subs.find(s => s.id === subId);
      const m = sub && bankSubscriptionMatch(l, [sub], ledger);
      if (!m) return null;
      let row = m.line;
      if (!row) { row = posted(m.period, { amount: l.amount }); ledger.unshift(row); sub.lastInjected = m.period; }
      row.bankLine = l.id;
      return row;
    }),
    releaseBankFromSubscription: vi.fn((bankLine, id) => {
      const row = ledger.find(r => r.recurringId && r.bankLine === bankLine && r.id === id);
      if (!row) return false;
      delete row.bankLine;
      return true;
    }),
    addSubscriptionFromBank: vi.fn(async record => {
      const sub = { ...record, id: 'r1', lastInjected: '' };
      subs.push(sub);
      // The Tax Centre posts what the new subscription owes up to today.
      for (const period of ['2026-08', '2026-09', '2026-10', '2026-11']) ledger.unshift(posted(period, { amount: record.amount }));
      sub.lastInjected = '2026-11';
      return sub;
    }),
    openSubscription: vi.fn(),
    saveLedger: vi.fn(async () => true),
  };
  return { deps, ledger, subs };
}

async function mount(lines, deps, saved = {}) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines, links: {}, answers: {}, who: {}, rules: [], cursors: {}, ...saved }));
  const { mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  host.querySelector('[data-bank-pile="review"]').click();
  host.querySelector('[data-bank-period="all"]').click();
  return host;
}

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const saved = () => JSON.parse(localStorage.getItem('lyrical-bank-check-v1:u1'));
const freedom = () => ({ id: 'r1', desc: 'Freedom Mobile', cat: 'Other', currency: 'CAD', amount: 56.5, startDate: '2026-08-09', frequency: 'monthly', lastInjected: '2026-10' });

describe('Bank check and recurring subscriptions', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('asks "Is this your monthly bill?" and keeps the charge with the subscription’s charge', async () => {
    const { deps, ledger } = tax({ subs: [freedom()], ledger: [posted('2026-10')] });
    const host = await mount([line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], deps);
    expect(host.textContent).toContain('Is this your monthly bill?');
    expect(host.textContent).toContain('October 2026');
    host.querySelector('[data-bank-bill="a"]').click();
    await settle();
    expect(deps.fileBankExpense).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].bankLine).toBe('a');
    expect(saved().links.a).toBe('e-2026-10');
    host.querySelector('[data-bank-pile="done"]').click();
    expect(host.textContent).toContain('Paid Freedom Mobile');

    // Move back lets the subscription's charge go; the charge stays in the books.
    host.querySelector('[data-bank-back="a"]').click();
    await settle();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].bankLine).toBeUndefined();
    expect(saved().links.a).toBeUndefined();
  });

  it('keeps Business on a subscription’s bill from filing it twice', async () => {
    const { deps, ledger } = tax({ subs: [freedom()], ledger: [posted('2026-10')] });
    const host = await mount([line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], deps);
    // Not this one first, so the ordinary answers show; then the bill is offered no more.
    host.querySelector('[data-bank-reject="a"]').click();
    await settle();
    expect(host.querySelector('[data-bank-bill="a"]')).toBeNull();
    host.querySelector('[data-bank-answer="business"][data-line="a"]').click();
    await settle();
    // Said "not this one": a separate cost, filed on its own.
    expect(deps.fileBankExpense).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(2);
  });

  it('turns a charge that comes every month into a subscription, keeping each charge as its proof', async () => {
    const { deps, ledger, subs } = tax();
    const lines = [
      line('f1', '2026-08-09', 'FREEDOM MOBILE', 56.5), line('f2', '2026-09-09', 'FREEDOM MOBILE', 56.5),
      line('f3', '2026-10-09', 'FREEDOM MOBILE', 56.5), line('f4', '2026-11-09', 'FREEDOM MOBILE', 56.5),
    ];
    // f2 was filed as Business before: its row gives way. f3 was personal: your answer stays.
    ledger.push({ id: 7, desc: 'FREEDOM MOBILE', amount: 56.5, currency: 'CAD', date: '2026-09-09', bankLine: 'f2' });
    const host = await mount(lines, deps, { answers: { f2: { as: 'business', at: 1 }, f3: { as: 'personal', at: 1 } }, links: { f2: '7' } });
    expect(host.textContent).toContain('Looks like a monthly bill');
    host.querySelector('[data-bank-make-sub]').click();
    await settle();
    expect(deps.addSubscriptionFromBank).toHaveBeenCalledWith(expect.objectContaining({ desc: 'Freedom Mobile', amount: 56.5, startDate: '2026-08-09', frequency: 'monthly', bankMatch: 'freedom mobile' }));
    expect(subs).toHaveLength(1);
    expect(ledger.find(row => row.id === 7)).toBeUndefined();
    const answers = saved().answers;
    expect(answers.f1).toMatchObject({ as: 'subscription', subId: 'r1' });
    expect(answers.f2).toMatchObject({ as: 'subscription', subId: 'r1' });
    expect(answers.f3).toMatchObject({ as: 'personal' });
    expect(ledger.filter(row => row.bankLine).map(row => row.bankLine).sort()).toEqual(['f1', 'f2', 'f4']);
    expect(host.querySelector('.bank-message').textContent).toContain('Freedom Mobile is now a subscription in the Tax Centre');
    host.querySelector('[data-bank-open-sub="r1"]').click();
    expect(deps.openSubscription).toHaveBeenCalledWith('r1');
  });
});
