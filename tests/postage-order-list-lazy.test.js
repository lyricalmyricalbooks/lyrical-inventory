// @vitest-environment jsdom
// The list of every order is added to a postage row only when it is opened.
// Writing it for every unmatched receipt at once froze the Shipping page.
import { describe, expect, it } from 'vitest';
import { appSource, buildHarness } from './helpers/extract-decl.js';
import { escapeHtml } from '../src/lib/html.js';

const orders = [
  { num: '#A-1', shipName: 'Dana Okafor' },
  { num: '#B-2', customer: 'Sam <Reyes>' },
  { num: '', shipName: 'No number' },
  { num: '#C-3' },
];

const { addOtherPostageOrders } = buildHarness({
  names: ['addOtherPostageOrders'],
  deps: {
    escapeHtml,
    getShippingReconciliationOrders: () => orders,
    normalizeShippingOrderNumber: value => String(value || '').trim(),
  },
  returns: '{ addOtherPostageOrders }',
});

function row() {
  document.body.innerHTML = `<select data-more-orders="1">
    <option value="">Select an order</option><option value="#A-1" selected>#A-1 · Dana Okafor</option></select>`;
  return document.querySelector('select');
}

describe('the order list on an unmatched postage receipt', () => {
  it('adds every other order once, and keeps the suggested one chosen', () => {
    const select = row();
    addOtherPostageOrders(select);
    addOtherPostageOrders(select);
    expect([...select.options].map(o => o.textContent))
      .toEqual(['Select an order', '#A-1 · Dana Okafor', '#B-2 · Sam <Reyes>', '#C-3 · Customer']);
    expect(select.querySelector('optgroup').label).toBe('All other orders');
    expect(select.value).toBe('#A-1');
  });

  it('fills on a tap or on keyboard focus', () => {
    expect(appSource).toMatch(/host\.addEventListener\('pointerdown', fill\)/);
    expect(appSource).toMatch(/host\.addEventListener\('focusin', fill\)/);
    expect(appSource).toContain('data-more-orders="1"');
  });
});
