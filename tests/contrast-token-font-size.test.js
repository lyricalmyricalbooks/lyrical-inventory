import { expect, test } from 'vitest';
import { resolveFontSize, isLargeText } from '../scripts/check-contrast.mjs';

// WCAG lets large text pass at 3:1. Sizes are typed in px, so px is the only unit that can earn it.

test('a size in px is read off the markup', () => {
  expect(resolveFontSize('22px')).toBe(22);
  expect(isLargeText('font-size:22px;font-weight:700')).toBe(true);
  expect(isLargeText('font-size:18px')).toBe(false);
});

test('an unknown size stays unresolved rather than being guessed', () => {
  // Failing open would be worse than the original bug: unknown must keep
  // demanding the strict ratio, never be waved through as "probably large".
  expect(resolveFontSize('var(--not-a-real-token)')).toBeNull();
  expect(resolveFontSize('1.2rem')).toBeNull();
  expect(resolveFontSize(null)).toBeNull();
  expect(isLargeText('font-size:var(--not-a-real-token);font-weight:700')).toBe(false);
  expect(isLargeText('font-weight:700')).toBe(false);
});

