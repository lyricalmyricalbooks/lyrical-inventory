import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  initMoneyLinks, registerMoneyOpener, setMoneyLinkNotifier, openMoneyRecord,
  whenDrawn, spotlight, findByData, moneyLinkHtml, trailHtml,
} from '../src/features/money-links.js';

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
