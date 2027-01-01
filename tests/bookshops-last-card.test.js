import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

// The last shop card spans the row when the number of shops is odd, and its parts
// are placed by name. Without a layout naming those places they draw over each other.
describe('the odd last shop card', () => {
  const css = readFileSync('src/styles/pages/bookshops.css', 'utf8');
  it('has a layout naming every part it places', () => {
    const rule = css.match(/#stores-list > \.store-card:last-child:nth-child\(odd\) \{[^}]*grid-template[^}]*\}/)[0];
    for (const area of ['head', 'kpis', 'shelf', 'acts']) expect(rule).toMatch(new RegExp(`"[^"]*\\b${area}\\b[^"]*"`));
  });
});
