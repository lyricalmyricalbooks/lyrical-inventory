import { expect, test } from 'vitest';
import { showOnlyTodo, todoBoardHtml } from '../src/features/bento.js';

const sig = (label, status) => ({ label, status, icon: '' });
const result = { byGroup: { stock: [sig('Stock running low', 'warn')], money: [sig('A store owes you money', 'blocked'), sig('A store owes you money', 'warn')], setup: [] } };
const draw = () => {
  document.body.innerHTML = `<div id="todo-groups">${todoBoardHtml(result, ['stock', 'money', 'setup'], { stock: 'Stock', money: 'Money' }, () => '<div class="todo-row"></div>')}</div>`;
};

test('To-do: one tile per kind with jobs, and the count sits beside the label', () => {
  draw();
  const tiles = [...document.querySelectorAll('.todo-tile')];
  expect(tiles.map(t => t.querySelector('strong').textContent)).toEqual(['1', '2']);
  expect(tiles[1].textContent).toContain('1 urgent');
  // The same job on two books is one card with two rows.
  const cards = document.querySelectorAll('[data-group="money"] .todo-kind');
  expect(cards).toHaveLength(1);
  expect(cards[0].querySelector('.todo-kind-head .todo-kind-n').textContent).toBe('2');
  expect(cards[0].querySelectorAll('.todo-row')).toHaveLength(2);
});

test('To-do: a tile shows only its jobs, and pressing it again shows them all', () => {
  draw();
  const money = document.querySelector('.todo-tile.is-money');
  showOnlyTodo(money);
  expect(money.getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.todo-group[data-group="stock"]').hidden).toBe(true);
  showOnlyTodo(money);
  expect(document.querySelector('.todo-group[data-group="stock"]').hidden).toBe(false);
});
