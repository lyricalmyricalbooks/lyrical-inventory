import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The look sheets set `display` with !important, which beats the browser's own
// rule for the hidden attribute. Without this guard the "before the first
// look" tile covered the whole Stripe fees report, and the fair's
// "Paid, record sale" button showed before there was anything to record.
describe('parts the app hides stay hidden under the look sheets', () => {
  const css = readFileSync(resolve(__dirname, '../src/styles/colophon-popups.css'), 'utf8');

  it('lets the hidden attribute win over every display rule', () => {
    expect(css).toMatch(/\[hidden\]:not\(\[hidden="until-found"\]\) \{ display: none !important; \}/);
  });

  it('puts the guard ahead on strength, so no later id rule can undo it', () => {
    const line = css.split('\n').find(l => l.includes('[hidden]:not([hidden="until-found"])'));
    expect(line).toContain('&:not(#_______):not(#________):not(#_________)');
  });
});
