import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Passing a string
// keeps node's own parser in play, and matches how the rest of tests/ does it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('the dashboard expense-owed table has a real header row', () => {
  // The table used to be a bare <tbody> with no column labels at all.
  const wrap = html.match(/<table class="metric-banner-table">[\s\S]*?<\/table>/);
  expect(wrap).not.toBeNull();
  expect(wrap[0]).toContain('<thead>');
  expect(wrap[0]).toMatch(/<th class="r">Amount<\/th>/);
});

