import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { readScreen } from './helpers/features.js';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Passing a string
// keeps node's own parser in play, and matches how the rest of tests/ does it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const markup = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const customersJs = readScreen('customers');

test('the buyer table marks Spent as a numeric column in its header', () => {
  const head = markup.match(
    /<thead><tr><th>Name<\/th><th>Email<\/th>[\s\S]*?<th>Action<\/th><\/tr><\/thead>/,
  );
  expect(head).not.toBeNull();
  // Right-aligning the body without the header leaves the label floating over
  // the wrong edge of its own column.
  expect(head[0]).toMatch(/<th class="r">Spent<\/th>/);
  expect(head[0]).toMatch(/<th class="r">Orders<\/th>/);
  expect(head[0]).toMatch(/<th class="r">Units<\/th>/);
});

test('buyer rows use the column roles instead of inline meta styling', () => {
  const row = customersJs.match(/<td class="lead-cell"><span class="ppl">\$\{personHtml\(r\.name[\s\S]*?<\/tr>/);
  expect(row).not.toBeNull();

  expect(row[0]).toMatch(/<td class="r money-cell">\$\{_custSpendStr\(r\.spend\)/);
  expect(row[0]).toMatch(/<td class="date-cell">\$\{r\.last \? fmtD\(r\.last\)/);
  // The cap lives on an inner span: `max-width` on a `td` is unreliable under
  // auto table layout, so losing the span silently loses the cap.
  expect(row[0]).toMatch(/<td class="text-cell"><span class="bn-titled">\$\{coverStackHtml\([\s\S]{0,40}?<span>\$\{escapeHtml\(Array\.from\(r\.books\)/);

  // The old treatment painted money and dates as 12px muted body text, which is
  // exactly what made them unscannable.
  expect(row[0]).not.toMatch(/font-size:12px;color:var\(--text3\);">\$\{_custSpendStr/);
  expect(row[0]).not.toMatch(/font-size:12px;color:var\(--text3\);">\$\{r\.last/);
});

test('the mailing list date column gets the same figure treatment', () => {
  const row = customersJs.match(/<td class="lead-cell"><span class="ppl">\$\{personHtml\(s\.name[\s\S]*?<\/tr>/);
  expect(row).not.toBeNull();
  expect(row[0]).toMatch(/<td class="date-cell">\$\{s\.added \? fmtD\(s\.added\)/);
});

test('both customer tables pin their column labels while the page scrolls', () => {
  // Nine columns of anonymous figures are unreadable once the labels scroll
  // away, and the buyer list is as long as the shop's whole history.
  expect(markup).toMatch(/<div class="tbl-wrap sys-sticky-head(?: cust-tbl-wrap)?"><table class="tbl">\s*<thead><tr><th>Name<\/th><th>Email<\/th><th class="r">Orders<\/th>/);
  expect(markup).toMatch(/<div class="tbl-wrap sys-sticky-head" style="margin-top:14px;"><table class="tbl">\s*<thead><tr><th>Name<\/th><th>Email<\/th><th>Added<\/th>/);
});
