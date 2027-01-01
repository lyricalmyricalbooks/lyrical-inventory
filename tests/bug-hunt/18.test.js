import { test, expect } from 'vitest';
import { saleFeesToFill } from '../../src/lib/stripe-sale-fee.js';
/** What the app does with the fees found: put each on its sale. */
const backfillSaleFees = (states, payments) => {
  const found = saleFeesToFill(states, payments);
  found.forEach(({ entry, payment }) => { entry.payment = payment; });
  return [...new Set(found.map(({ bookId }) => bookId))];
};
test('split first row not given whole fee', () => {
  const states = { a: { hist: [{ sheetsId: 'stripe-ch_1', payment: { amount: 10 } }] },
                   b: { hist: [{ sheetsId: 'stripe-ch_1-2', payment: { amount: 10 } }] } };
  backfillSaleFees(states, [{ id: 'ch_1', fee: 1.2, feeCurrency: 'CAD' }]);
  expect(states.a.hist[0].payment.fee).toBeUndefined();
});
