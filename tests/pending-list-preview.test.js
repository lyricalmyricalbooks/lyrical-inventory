import { beforeAll, expect, test } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app;
beforeAll(async () => { app = await loadApp({ books: [makeBook({ id: 'long-list', currency: 'CA$' })] }); }, 60000);

test('a long list of expenses to pay back opens with ten, and the rest on a tap', () => {
  const id = 'long-list';
  const row = i => ({ id: 5000 + i, desc: `Cost ${i}`, cat: 'Printing', amount: 5, currency: 'CAD', date: '2026-11-01', received: false });
  const cards = () => document.querySelectorAll('#d-pending-expenses-list .pending-card').length;
  const toggle = () => document.querySelector('[data-action="pending.all"]');
  const show = n => {
    app.main.states[id].expenses = Array.from({ length: n }, (_, i) => row(i));
    app.window.renderPendingExpenses();
  };
  app.window.switchBook(id);

  show(12);
  expect(cards()).toBe(12);
  expect(toggle()).toBeNull();

  show(30);
  expect(cards()).toBe(10);
  expect(toggle().textContent).toBe('Show all 30');
  toggle().click();
  expect(cards()).toBe(30);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  toggle().click();
  expect(cards()).toBe(10);
});
