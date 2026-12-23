// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { costIconHtml, storeBarHtml, todoBoardHtml } from '../src/features/bento.js';

const shelf = st => { const d = document.createElement('div'); d.innerHTML = storeBarHtml(st); return d; };

test('a store shelf draws one spine per copy left and an outline per copy sold', () => {
  const d = shelf({ name: 'Blue Heron', sent: 10, sold: 5, outstanding: 4, returned: 1 });
  expect(d.querySelectorAll('.is-shelf')).toHaveLength(4);
  expect(d.querySelectorAll('.is-sold')).toHaveLength(5);
  expect(d.querySelector('[role=img]').getAttribute('aria-label')).toBe('4 still on the shelf, 5 sold, out of 10 sent');
  expect(d.textContent).toBe('50% sold4 still on the shelf');
});

test('a big stock is drawn to scale, and one copy still shows', () => {
  const d = shelf({ name: 'Big', sent: 400, sold: 399, outstanding: 1 });
  expect(d.querySelectorAll('i').length).toBeLessThanOrEqual(30);
  expect(d.querySelectorAll('.is-shelf')).toHaveLength(1);
});

test('nothing sent, and everything sent back, say so', () => {
  expect(shelf({ sent: 0 }).textContent).toBe('No books sent yet');
  expect(shelf({ sent: 2, sold: 0, outstanding: 0 }).textContent).toContain('All sent back');
});

test('a cost shows the icon for its kind, and an unknown kind a plain one', () => {
  expect(costIconHtml('Shipping & Postage')).toContain('#ic-truck');
  expect(costIconHtml('<b>')).toContain('#ic-receipt-doc');
});

test('two kinds of job with one card each share a line', () => {
  const job = label => ({ label, status: 'warn', icon: '' });
  const d = document.createElement('div');
  d.innerHTML = todoBoardHtml({ byGroup: { website: [job('a')], stock: [job('b')], money: [job('c'), job('d')] } }, ['website', 'stock', 'money'], {}, () => '<p></p>');
  expect([...d.querySelectorAll('.todo-group')].map(g => g.classList.contains('is-half'))).toEqual([true, true, false]);
});
