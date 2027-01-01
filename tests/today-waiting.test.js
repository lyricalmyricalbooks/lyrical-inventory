// @vitest-environment jsdom
// Today's workspace rows say how much is waiting, and the number follows the records.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/core/navigation.js', async (real) => ({ ...(await real()), visibleTabName: () => 'today' }));
import { BOOKS, states } from '../src/core/store.js';
import { drawTodayWaiting } from '../src/features/today-waiting.js';

const pill = () => document.querySelector('.bn-waiting');
beforeEach(() => {
  document.body.innerHTML = '<div id="tab-today"><button class="today-row" data-go="customers"><span><span class="today-row-sub">Who bought</span></span></button></div>';
  BOOKS.lights = { id: 'lights', title: 'Harbour Lights', currency: 'CAD' };
  states.lights = { hist: [{ qty: 1, price: 24, chan: 'Website', num: '1', email: 'reader@example.com' }], expenses: [] };
});

it('counts buyers who are not on the newsletter, and drops one whose only sale is voided', () => {
  drawTodayWaiting({});
  expect(pill().textContent).toBe('1');
  expect(document.querySelector('.today-row-sub').textContent).toBe('Not on your newsletter yet');
  states.lights.hist[0].voided = true;
  drawTodayWaiting({});
  expect(pill().hidden).toBe(true);
  expect(document.querySelector('.today-row-sub').textContent).toBe('Who bought');
});
