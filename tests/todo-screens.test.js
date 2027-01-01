// @vitest-environment jsdom
// The to-do list pressed for real, in the whole app: putting an item away and bringing it back, its buttons, marking an
// order sent with Undo, the menu's quiet switch, and that an author never sees any of it.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

const $ = (id) => document.getElementById(id);
const waitFor = (fn) => vi.waitFor(fn, { timeout: 4000, interval: 10 });
const rows = () => /** @type {HTMLElement[]} */ ([...$('todo-groups').querySelectorAll('.todo-row[data-signal]')]);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// A name a shop owner could type, written to break out of a button if it were ever treated as code.
const AWKWARD = `o'brien"); alert(1); ("`;
let app;
let attentionInput;

beforeAll(async () => {
  app = await loadApp({
    books: [makeBook({ id: 'harbour', isbn: '' }), makeBook({ id: AWKWARD, title: 'Awkward', isbn: '' })],
    states: {
      harbour: {
        hist: [{ num: 'WEB-7', chan: 'Website', type: 'sale', qty: 1, date: daysAgo(9), ship: '1 Made Up St', shipName: 'Robin Vale', rev: 20 }],
      },
    },
  });
  ({ attentionInput } = await import('../src/features/attention.js'));
  app.window.switchTab('todo');
  await waitFor(() => expect(rows().length).toBeGreaterThan(1));
}, 30000);

describe('the to-do list', () => {
  it('puts an item away, remembers it, and brings it back', () => {
    const row = rows()[0];
    const id = row.dataset.signal;
    const before = rows().length;
    /** @type {HTMLElement} */ (row.querySelector('[data-dismiss-signal]')).click();
    expect(rows().some(r => r.dataset.signal === id)).toBe(false);
    expect(rows()).toHaveLength(before - 1);
    expect(JSON.parse(localStorage.getItem('lm-dismissed-todo-signals'))).toEqual({ [id]: true });
    expect($('todo-groups').textContent).toContain('1 item is dismissed');

    const back = /** @type {HTMLElement} */ ($('todo-groups').querySelector('.todo-hidden button'));
    back.click();
    expect(rows()).toHaveLength(before);
    expect(localStorage.getItem('lm-dismissed-todo-signals')).toBeNull();
  });

  it('carries what a button leads to as data, never as code', () => {
    const mine = rows().filter(r => r.dataset.signal.includes(AWKWARD));
    expect(mine.length).toBeGreaterThan(0);
    for (const button of document.querySelectorAll('#todo-groups button, #todo-groups a')) {
      expect([...button.attributes].some(a => a.name.startsWith('on'))).toBe(false);
    }
    const fix = mine.map(r => /** @type {HTMLElement | null} */ (r.querySelector('[data-fix-book]'))).find(Boolean);
    expect(fix.dataset.fixBook).toBe(AWKWARD);
  });

  it('opens a book’s settings on the field that is missing', async () => {
    const fix = /** @type {HTMLElement} */ ($('todo-groups').querySelector('[data-fix="edit-book"][data-fix-book="harbour"]'));
    expect(fix).toBeTruthy();
    fix.click();
    await waitFor(() => expect($('m-add-book').style.display).toBe('flex'));
    app.window.closeAddBookModal?.();
  });

  it('marks one order sent, and Undo puts it back on the list', () => {
    const order = app.main.states.harbour.hist[0];
    const button = document.createElement('button');
    Object.assign(button.dataset, { fix: 'action', fixTab: 'mark-shipped', fixBook: 'harbour', fixNum: 'WEB-7' });
    document.body.append(button);
    button.click();
    expect(order.shipped).toBe(true);
    expect(order.shippedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    app.window.undoMarkOrderSent('harbour', 'WEB-7');
    expect(order.shipped).toBeUndefined();
    expect(order.shippedDate).toBeUndefined();
  });

  it('opens the Tax Centre from an item that belongs there', async () => {
    const button = document.createElement('button');
    button.dataset.fix = 'taxcenter';
    document.body.append(button);
    button.click();
    await waitFor(() => expect($('tab-taxcenter').style.display).not.toBe('none'));
    app.window.switchTab('todo');
  });

  it('looks at the Tax Centre’s records too, for missing costs and repeating bills', () => {
    const input = attentionInput();
    expect(input.taxCenter).toBe(app.main.TAX_CENTER);
    expect(input.tripsSummary).toBeTypeOf('object');
  });

  it('ignores an action that is not on its own list', () => {
    const before = JSON.stringify(app.main.states.harbour.hist);
    for (const name of ['constructor', 'toString', 'deleteBook']) {
      const button = document.createElement('button');
      Object.assign(button.dataset, { fix: 'action', fixTab: name, fixBook: 'harbour' });
      document.body.append(button);
      expect(() => button.click()).not.toThrow();
    }
    expect(JSON.stringify(app.main.states.harbour.hist)).toBe(before);
  });
});

describe('the count in the menu', () => {
  it('is worked out again when a book is drawn', async () => {
    const badge = document.querySelector('.todo-nav-badge');
    badge.textContent = 'stale';
    app.window.switchBook('harbour');
    await waitFor(() => expect(badge.textContent).toMatch(/^\d+\+?$/));
    app.window.switchTab('todo');
  });
});

describe('an author’s view', () => {
  it('has no to-do list and no way to it', () => {
    app.window.switchBook('harbour');
    app.window.toggleCurrentBookView();
    expect(app.main.isAuthor()).toBe(true);
    app.window.switchTab('todo');
    expect($('tab-todo').style.display).toBe('none');
    expect($('todo-sidebar-btn').style.display).toBe('none');
    app.window.toggleCurrentBookView();
  });
});

describe('the menu’s quiet switch', () => {
  it('hides and shows the red counts without touching what was put away', () => {
    localStorage.setItem('lm-dismissed-todo-signals', '{"keep":true}');
    app.window.toggleSidebarAlerts();
    expect($('pub-sidebar').classList.contains('nav-alerts-hidden')).toBe(true);
    expect($('sidebar-alert-toggle').getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem('lm-sidebar-alerts-hidden')).toBe('true');
    app.window.toggleSidebarAlerts();
    expect($('pub-sidebar').classList.contains('nav-alerts-hidden')).toBe(false);
    expect(localStorage.getItem('lm-sidebar-alerts-hidden')).toBe('false');
    expect(localStorage.getItem('lm-dismissed-todo-signals')).toBe('{"keep":true}');
    localStorage.removeItem('lm-dismissed-todo-signals');
  });
});
