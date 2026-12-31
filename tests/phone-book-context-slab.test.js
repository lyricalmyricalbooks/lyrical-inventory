import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

test('Order History keeps one big title on a phone: the second heading is visually hidden, not removed', () => {
  const riso = readStyles();
  const rule = riso.match(/\.pub-shell #tab-history > \.row-between > \.section-hed\s*\{([^}]*)\}/);
  expect(rule).not.toBeNull();
  expect(rule[1]).toMatch(/position:\s*absolute/);
  expect(rule[1]).toMatch(/clip-path:\s*inset\(50%\)/);
  expect(rule[1]).not.toMatch(/display:\s*none/);
});
