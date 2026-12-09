import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/styles/phone.css', 'utf8');
const tail = css.slice(css.lastIndexOf('Register take-back controls'));

describe('phone register − buttons and count badge (Riso Press)', () => {
  it('squares the count badge', () => {
    expect(tail).toMatch(/\.fm-tile-qty\s*\{\s*border-radius:\s*var\(--r2\)/);
  });
  it('gives both − buttons a soft shadow', () => {
    const rule = tail.match(/:is\(\.fm-tile-minus, \.fm-line-minus\)\s*\{[^}]*\}/)[0];
    expect(rule).toMatch(/box-shadow:\s*var\(--elev-1\)/);
  });
  it('respects reduced motion', () => {
    expect(tail).toMatch(/prefers-reduced-motion: reduce/);
  });
});
