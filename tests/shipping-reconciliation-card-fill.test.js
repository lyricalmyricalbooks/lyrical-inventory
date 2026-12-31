import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

// .shipping-reconciliation used to fill with rgba(255,255,255,.04) — a wash
// so faint over its --surface-sunken parent that in light mode it read as no
// card at all, just a border with empty space inside. It only looked like a
// real panel in dark mode, where the same rule happened to get overridden to
// --surface-card by a .theme-dark rule. This pins the base rule using
// --surface-card directly, so the panel is a real card in both themes and no
// theme-specific override is needed at all.

const darkStyles = readStyles();

test('no longer needs a dark-mode override for its own background', () => {
  expect(darkStyles).not.toMatch(/\.theme-dark\s+\.shipping-reconciliation\s*\{[^}]*background/);
});
