import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phone = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

// The body of the last rule for an exact selector that sets `prop` (the one
// that wins for it; reduced-motion blocks repeat selectors for transitions).
function rule(selector, prop = '') {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...phone.matchAll(new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))];
  const hits = all.filter((m) => m[1].includes(prop));
  expect(hits.length, selector).toBeGreaterThan(0);
  return hits[hits.length - 1][1];
}

// Riso Press checks for styling Folio now draws over were removed; what is left still shows.
test('the More sheet has a square ink grip', () => {
  expect(rule('.more-sheet-grip')).toMatch(/border-radius: 0; background: var\(--rule-ink\)/);
});

test('register sub-tabs mark the current one and do not shrink on hover', () => {
  expect(rule('#tab-pos .pos-subtab-btn.active')).toMatch(/background: var\(--surface-inverse\); color: var\(--content-on-inverse\)/);
  expect(rule('#tab-pos .pos-subtab-btn:hover')).toMatch(/transform: none/);
});
