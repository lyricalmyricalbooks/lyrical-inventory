import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const css = readStyles();
const rule = sel => {
  const i = css.indexOf(sel + ' {');
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf('}', i));
};

describe('phone Tax Centre card heads and receipt buttons', () => {
  it('splits Camera and AI Scan into two equal full-width halves', () => {
    const grid = rule('#tab-taxcenter .tc-receipt-scan-actions');
    expect(grid).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(rule('#tab-taxcenter .tc-receipt-scan-actions .btn')).toContain('width: 100%');
  });
});
