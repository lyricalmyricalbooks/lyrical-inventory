import { describe, expect, test } from 'vitest';
import { moreIconFor, moreIconHtml } from '../src/lib/more-icons.js';

describe('More tile icons', () => {
  test('finds the icon for the page a tile opens', () => {
    expect(moreIconFor('todo')).toBe('todo');
    expect(moreIconFor('reconcile')).toBe('payments');
    expect(moreIconFor('webanalytics')).toBe('analytics');
  });
  test('a tile with no known screen gets no icon', () => {
    expect(moreIconFor('nowhere')).toBe('');
    expect(moreIconFor('')).toBe('');
  });
  test('draws the sprite symbol, hidden from screen readers', () => {
    const html = moreIconHtml('tax');
    expect(html).toContain('href="#ic-tax"');
    expect(html).toContain('aria-hidden="true"');
  });
});
