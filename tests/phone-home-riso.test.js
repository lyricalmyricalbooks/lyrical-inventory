import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phone = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

// The Riso card outline, press-in and square count stamp are drawn over by Folio,
// so only what still shows is checked.
test('"Today so far" opens History over the shared upload pill', () => {
  const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  expect(html).toMatch(/<button type="button" class="today-sold" id="today-sold" onclick="switchTab\('history'\)">/);
  // Announced politely, so a screen reader hears the upload status change.
  expect(html).toMatch(/<span class="fm-sync today-sync" id="today-sync" role="status" aria-live="polite"><\/span>/);
  // Only on phones: the strip is hidden everywhere else.
  expect(phone).toMatch(/\.phone-eyebrow, \.today-sofar \{ display: none; \}/);
});

test('the "open" tag on the To-do card keeps its caps spacing in the later phone sheet', () => {
  const riso = readFileSync(path.join(__dirname, '../src/styles/phone-riso.css'), 'utf8');
  const block = riso.match(/\.pub-shell #tab-today \.today-card \.today-card-count \{([^}]*)\}/)[1];
  expect(block).toMatch(/letter-spacing: var\(--tracking-caps\)/);
});
