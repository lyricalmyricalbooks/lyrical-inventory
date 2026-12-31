import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const css = readStyles();
const rule = sel => {
  const i = css.indexOf(sel);
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf('}', i));
};

describe('phone buyer cards (Customers)', () => {
  it('drops the stacked field labels on the card', () => {
    expect(rule('#cust-body > tr.phone-record > td::before')).toMatch(/display:\s*none/);
  });

  it('never makes an action button narrower than its own label', () => {
    const row = rule('#cust-body > tr.phone-record > td[data-phone-label="Action"] > div');
    expect(row).toMatch(/grid-auto-columns:\s*minmax\(max-content,\s*1fr\)/);
    expect(row).not.toMatch(/repeat\(auto-fit/);
  });
});
