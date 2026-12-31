import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

const phone = readStyles();

// That every row has one is checked on the drawn page, in tests/shipping-costs-screen.test.js.
test('shipping ledger tick-boxes sit inside a 44px label on a phone', () => {
  const rule = phone.match(/#tab-shipping #ship-analysis-hub \.ship-check-hit \{([^}]*)\}/);
  expect(rule).not.toBeNull();
  expect(rule[1]).toMatch(/width: 44px; height: 44px/);
  expect(rule[1]).toMatch(/margin: -11px auto/);
});
