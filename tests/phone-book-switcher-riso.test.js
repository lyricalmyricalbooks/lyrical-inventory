import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phone = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

const block = (sel) => {
  // Earlier phone rules also style these selectors; join every match so the test
  // pins what the book-switcher block adds, wherever it sits.
  const re = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
  const all = [...phone.matchAll(re)].map((m) => m[1]);
  expect(all.length, `rule for ${sel}`).toBeGreaterThan(0);
  return all.join('\n');
};

// The Riso look (caps, offset shadow, press-in, dimmed caret) is drawn over by
// Folio, so only the focus ring, which still shows, is checked.
test('phone book switcher keeps a visible focus ring', () => {
  expect(block('.pub-shell #book-dropdown-btn:focus-visible')).toMatch(/outline:\s*2px solid var\(--gold\)/);
});
