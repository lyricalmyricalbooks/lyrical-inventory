import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A later `.mbi-row { display: flex }` rule used to win over the author's sale rows, so the dates floated out of line.
describe("an author's sale rows", () => {
  it('outrank the plain banner row, so the three columns hold', () => {
    const css = readFileSync('src/styles/parts.css', 'utf8');
    expect(css).toMatch(/\.metric-banner-items \.mbi-row\.apb-row \{ display: grid;/);
  });
});
