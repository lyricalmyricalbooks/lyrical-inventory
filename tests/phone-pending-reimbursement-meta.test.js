import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const main = readFileSync('src/features/expense-card.js', 'utf8');

test('the meta line marks its separators so the phone can drop them', () => {
  expect(main).toMatch(/class="pending-card-sep" aria-hidden="true"/);
});
