import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const css = readStyles();

/** The rule block for one selector, so assertions can't match a neighbour's. */
function block(selector) {
  const at = css.indexOf(selector);
  expect(at, `${selector} should exist in style.css`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at) + 1);
}

describe('the catalogue flows into as many columns as fit', () => {
  const list = block('#all-books-list {');

  it('uses auto-fit so the count adapts continuously, not at one breakpoint', () => {
    expect(list).toMatch(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(/);
  });

  it('spans an empty catalogue across the whole grid', () => {
    expect(block('.finder-list) > :is(.pt-first, .pt-none) {')).toMatch(/grid-column:\s*1\s*\/\s*-1/);
  });

  it('lets a strip in a column shrink its figure rail instead of pinning it open', () => {
    const kpis = block('#all-books-list .book-strip-kpis {');
    expect(kpis).toMatch(/flex:\s*1 1/);
    expect(kpis).toMatch(/max-width:\s*var\(--book-kpi-rail-width\)/);
  });
});

