import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)` — jsdom's
// global URL is not a node file URL and node:fs rejects it. Matches the rest
// of tests/.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = readFileSync(path.join(__dirname, '../src/style.css'), 'utf8');

const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = styles.match(new RegExp(`\\n${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
  expect(m, `expected a rule for ${selector}`).not.toBeNull();
  return m[1];
};

// Riso Press checks for styling Folio now draws over were removed; what is left still shows.
test('tab strips inside dialogs keep square corners', () => {
  // Dialogs are bold chrome under this design.
  // Squared, like everything else — the segmented control was the last pill
  // in a dialog's chrome, and the stepper's number badge the last circle.
  expect(rule('.modal-tabs.segmented-control')).toMatch(/border-radius:var\(--r2\)/);
  expect(rule('.book-modal-stepper .tab-step-num')).toMatch(/border-radius: var\(--r\);/);
});

test('tab transitions name their properties instead of animating all', () => {
  // `all` animates every animatable property, layout ones included, and a
  // literal curve does not collapse under prefers-reduced-motion.
  for (const sel of ['.modal-tab-btn', '.bc-sub-tab']) {
    const decl = rule(sel);
    expect(decl, `${sel} should not transition all`).not.toMatch(/transition:\s*all/);
    expect(decl, `${sel} uses motion tokens`).toMatch(/var\(--dur-fast\) var\(--ease-standard\)/);
  }
});
