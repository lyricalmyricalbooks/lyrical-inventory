import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The style clean-up of 31 December 2026 kept the columns and lost `display: grid`, so the six count tiles stacked.
describe('Open Call count tiles', () => {
  it('sit in a grid, so the columns take effect', () => {
    const css = readFileSync('src/styles/opencall.css', 'utf8');
    expect(css).toMatch(/\.oc-views \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(6,/);
  });
});
