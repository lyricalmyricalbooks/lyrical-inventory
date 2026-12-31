import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Passing a string
// keeps node's own parser in play, and matches how the rest of tests/ does it.
const styles = readStyles();
const markup = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');

test('the primary KPI band fills its row however many tiles a book shows', () => {
  // A fixed four-column band stranded the fifth tile (a profit-sharing book's
  // "Publisher keeps") alone at quarter width on a second line. auto-fit is
  // what stops that, so pin the track function rather than the whole rule.
  const band = styles.match(/\.kpi-grid-primary\s*\{([\s\S]*?)\}/);
  expect(band).not.toBeNull();
  expect(band[1]).toMatch(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(180px,\s*1fr\)\)/);
});

test('only the lead figure carries the accent colour in the markup', () => {
  const band = markup.match(/<div class="kpi-grid kpi-grid-primary">([\s\S]*?)\n\s*<\/div>\n\s*<details/);
  expect(band).not.toBeNull();

  // Exactly one tile is the lead, and it is the one holding the gold figure —
  // .tab-panel .kpi-value.gold resolves to the book accent, so a second gold
  // figure here would put the accent back on more than one thing.
  expect(band[1].match(/class="kpi is-lead"/g)).toHaveLength(1);
  expect(band[1].match(/class="kpi-value gold"/g)).toHaveLength(1);
  expect(band[1]).toMatch(/class="kpi is-lead"[\s\S]*?class="kpi-value gold" id="d-stock"/);
});
