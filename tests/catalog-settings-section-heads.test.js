import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');

test('Book Catalog settings cards no longer hand-roll a Playfair caption', () => {
  // The old one-off heading treatment (raw inline Playfair 17px div) must be
  // gone from both the live and the test-book catalog cards.
  expect(html).not.toMatch(/font-family:'Playfair Display',serif;font-size:17px;margin-bottom:4px;">Book Catalog</);
  expect(html).not.toMatch(/<span>Test books<\/span>/);
});

test('Book Catalog and Test Book Catalog markup use the sec-head titles/kicker/subcopy/badges structure', () => {
  const catStart = html.indexOf('<div class="sec-head cat-settings-head">');
  const catEnd = html.indexOf('id="catalog-list"', catStart);
  expect(catStart).toBeGreaterThan(-1);
  expect(catEnd).toBeGreaterThan(catStart);
  const catBlock = html.slice(catStart, catEnd);

  expect(catBlock).toMatch(/class="sec-head-titles"/);
  expect(catBlock).toMatch(/class="sec-kicker"><span class="sec-kicker-dot"><\/span>/);
  expect(catBlock).toMatch(/class="section-hed sec-head-title">Book Catalog</);
  expect(catBlock).toMatch(/class="section-subcopy">/);
  expect(catBlock).toMatch(/class="sec-head-badges"/);
  expect(catBlock).toContain(`data-action='["openAddBookModal"]'`);

  const testStart = html.indexOf('<div class="sec-head cat-settings-head is-muted">');
  const testEnd = html.indexOf('id="test-catalog-list"', testStart);
  expect(testStart).toBeGreaterThan(-1);
  expect(testEnd).toBeGreaterThan(testStart);
  const testBlock = html.slice(testStart, testEnd);

  expect(testBlock).toMatch(/class="section-hed sec-head-title">Test books</);
  // One plain line says what the section is; no shouting badge beside it.
  expect(testBlock).toMatch(/They never touch your real sales/);
  expect(testBlock).not.toMatch(/SANDBOX/);
});
