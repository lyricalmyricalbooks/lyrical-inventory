import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Passing a string
// keeps node's own parser in play, and matches how the rest of tests/ does it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainJs = readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

test('renderArtistTransfers and renderPendingExpenses render the shared .pending-card class', () => {
  expect(mainJs).toMatch(/class="pending-card\$\{t\.status === 'pending' \? ' is-pending' : ''\}"/);
  expect(mainJs).toMatch(/class="pending-card">/);
  expect(mainJs).toMatch(/class="pile-chip">\$\{escapeHtml\(e\.cat\)\}/);
});
