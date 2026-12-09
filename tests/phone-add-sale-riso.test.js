import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phone = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

// Riso Press checks for styling Folio now draws over were removed; what is left still shows.
test('the Sale / Gift switch drops its grey well', () => {
  expect(phone).toMatch(/#tab-manual \.phone-mode-seg \{[^}]*background: transparent/);
});

test('phone Shipping key box and destination picker take the ink outline too', () => {
  const styles = readFileSync(path.join(__dirname, '../src/style.css'), 'utf8');
  expect(styles).toMatch(/\.ship-key-setup input\{border:var\(--stroke\) solid var\(--border-strong\) !important;\}/);
  expect(styles).toMatch(/\.ship-key-setup input:focus\{border-color:var\(--gold\) !important;\}/);
  expect(styles).toMatch(/\.custom-dest-wrapper \.custom-dest-trigger\{border-width:var\(--stroke\);\}/);
  expect(styles).toMatch(/\.custom-dest-trigger:not\(:hover\):not\(:focus\):not\(\.active\)\{border-color:var\(--border-strong\);\}/);
});

test('phone tick-boxes are square with the 2px ink outline, ink-filled when on', () => {
  const dark = readFileSync(path.join(__dirname, '../src/styles/theme-dark.css'), 'utf8');
  const base = phone.slice(phone.indexOf('label > input[type=checkbox]:not('));
  expect(base).toMatch(/appearance: none/);
  expect(base).toMatch(/border: var\(--stroke\) solid var\(--rule-ink\); border-radius: 0/);
  expect(base).toContain('.tc-toggle-wrap');
  expect(phone).toMatch(/:checked \{ background: var\(--surface-inverse\)/);
  expect(dark).toMatch(/\.theme-dark label > input\[type=checkbox\]:checked \{ background: var\(--cream4\)/);
});

test('phone ledger search box and store picker carry the 2px ink outline', () => {
  expect(phone).toMatch(/@media \(max-width: 768px\) \{\s*\.ledger-filter-input, \.ledger-filter-select \{ border-width: var\(--stroke\); border-color: var\(--border-strong\); \}\s*\}/);
});
