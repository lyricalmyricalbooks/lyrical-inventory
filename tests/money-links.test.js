import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  initMoneyLinks, registerMoneyOpener, setMoneyLinkNotifier, openMoneyRecord,
  whenDrawn, spotlight, findByData, moneyLinkHtml, trailHtml, moneyWorkWaiting,
} from '../src/features/money-links.js';
import { cloud } from '../src/data/cloud.js';

beforeAll(() => { initMoneyLinks(); });
beforeEach(() => { document.body.innerHTML = ''; });

describe('openMoneyRecord', () => {
  it('hands a clean ref to the page that registered for it', async () => {
    const open = vi.fn(async () => true);
    registerMoneyOpener('invoice', open);
    expect(await openMoneyRecord({ to: 'invoice', id: 7, junk: 'x' })).toBe(true);
    expect(open).toHaveBeenCalledWith({ to: 'invoice', id: '7' });
  });

  it('says so when the record is gone', async () => {
    const notes = [];
    setMoneyLinkNotifier(t => notes.push(t));
    registerMoneyOpener('ledger', async () => false);
    expect(await openMoneyRecord({ to: 'ledger', src: 'businessExpense', id: '1' })).toBe(false);
    expect(notes).toEqual(['That entry is no longer in your ledger.']);
  });

  it('refuses an unknown destination without calling anything', async () => {
    expect(await openMoneyRecord({ to: 'eval', id: '1' })).toBe(false);
  });
});

describe('links on the page', () => {
  it('opens the record a link points at, and escapes what it shows', async () => {
    const open = vi.fn(async () => true);
    registerMoneyOpener('sale', open);
    document.body.innerHTML = moneyLinkHtml({ to: 'sale', book: 'h"ound', id: '<1>' }, 'Open <it>');
    const btn = document.querySelector('button.money-link');
    expect(btn.textContent).toBe('Open <it>');
    btn.click();
    await Promise.resolve();
    expect(open).toHaveBeenCalledWith({ to: 'sale', book: 'h"ound', id: '<1>' });
  });

  it('draws a trail: links, outside links and plain steps', () => {
    document.body.innerHTML = trailHtml([
      { text: 'From a bank charge', ref: { to: 'bank', id: 'L1' } },
      { text: 'Open the email', href: 'https://mail.google.com/x' },
      { text: 'From a subscription' },
      { text: '' },
    ]);
    const items = document.querySelectorAll('.money-trail > li');
    expect(items.length).toBe(3);
    expect(items[0].querySelector('[data-money-ref]')).not.toBeNull();
    expect(items[1].querySelector('a').getAttribute('rel')).toBe('noopener');
    expect(items[2].textContent).toBe('From a subscription');
    expect(trailHtml([])).toBe('');
  });
});

describe('row helpers', () => {
  it('finds a row by its exact data value, waits for it, and picks it out', async () => {
    document.body.innerHTML = '<details><table><tbody><tr data-k="10"></tr><tr data-k="1"></tr></tbody></table></details>';
    Element.prototype.scrollIntoView = vi.fn();
    const row = await whenDrawn(() => findByData(document, 'tr[data-k]', 'k', '1'), 2);
    expect(row).toBe(document.querySelectorAll('tr')[1]);
    spotlight(row);
    expect(row.classList.contains('is-money-spotlit')).toBe(true);
    expect(document.querySelector('details').open).toBe(true);
    expect(await whenDrawn(() => null, 1)).toBeNull();
  });
});

describe('moneyWorkWaiting: months of the bank check left open', () => {
  const L = (id, date, amount = 20, description = `SHOP ${id}`) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Chequing ••1' });
  const now = new Date(2026, 11, 24);
  const hold = (bank, deposits) => {
    cloud.auth = { currentUser: { uid: 'u1' } };
    localStorage.clear();
    localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify(bank));
    if (deposits) localStorage.setItem('lyrical-bank-open-deposits-v1:u1', JSON.stringify(deposits));
  };

  it('lists ended months newest first, with what is left in each', () => {
    hold({ lines: [L('now', '2026-12-02'), L('nov', '2026-11-05'), L('may', '2026-05-05'), L('done', '2026-04-05'), L('lastyear', '2025-12-05')],
      links: { may: '1' }, answers: { may: { as: 'business', at: 1 }, done: { as: 'personal', at: 1 } } }, { '2026-11': 2, '2026-12': 4 });
    const r = moneyWorkWaiting([{ id: 1, bankLine: 'may', desc: 'SHOP may', amount: 20, currency: 'CAD', date: '2026-05-05' }], { now });
    expect(r.bankToSort).toBe(2);
    expect(r.bankMonths).toEqual([
      { month: '2026-11', charges: 1, deposits: 2, receipts: 0, statements: 0, recent: 1 },
      { month: '2026-05', charges: 0, deposits: 0, receipts: 1, statements: 0, recent: 0 },
    ]);
  });

  it('asks for a statement only where one was matched before', () => {
    const bank = { lines: [L('nov', '2026-11-05')], answers: { nov: { as: 'personal', at: 1 } } };
    hold(bank);
    expect(moneyWorkWaiting([], { now }).bankMonths).toEqual([]);
    const account = 'TD Chequing ••1';
    hold({ ...bank, reconciliations: { r: { status: 'locked', account, statementDate: '2026-10-31' } } });
    const { bankMonths } = moneyWorkWaiting([], { now });
    expect(bankMonths.map(m => [m.month, m.statements])).toEqual([['2026-11', 1]]);
  });

  it('knows a cost and its receipt on a book’s own Expenses page', () => {
    hold({ lines: [L('p', '2026-11-05', 900, 'FRIESENS PRINTERS')] });
    const states = receiptFiles => ({ states: { h: { expenses: [{ id: 5, desc: 'Friesens printers', amount: 900, currency: 'CAD', date: '2026-11-05', receiptFiles }] } }, books: { h: { id: 'h', title: 'H' } }, now });
    expect(moneyWorkWaiting([], states([])).bankMonths).toMatchObject([{ charges: 0, receipts: 1 }]);
    expect(moneyWorkWaiting([], states(['local:a.pdf'])).bankMonths).toEqual([]);
  });

  it('works it out again as soon as a cost gets its receipt', () => {
    hold({ lines: [L('may', '2026-05-05')], links: { may: '1' }, answers: { may: { as: 'business', at: 1 } } });
    const cost = { id: 1, bankLine: 'may', desc: 'SHOP may', amount: 20, currency: 'CAD', date: '2026-05-05' };
    expect(moneyWorkWaiting([cost], { now }).bankMonths).toHaveLength(1);
    cost.receipt = 'local:a.pdf';
    expect(moneyWorkWaiting([cost], { now }).bankMonths).toEqual([]);
  });

  it('counts back to last January until July', () => {
    hold({ lines: [L('dec', '2025-12-05'), L('old', '2024-12-05')] });
    expect(moneyWorkWaiting([], { now: new Date(2026, 2, 1) }).bankMonths.map(m => m.month)).toEqual(['2025-12']);
  });
});
