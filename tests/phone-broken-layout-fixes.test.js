import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Eight phone layout bugs found on the 375px screenshots: squeezed to-do copy,
// a toolbar that overflowed and left an empty gap, three tables cut off at the
// right edge, an empty search box and a visible "Clear search", a warning sign
// that ignored [hidden], a light header strip on night sheets, and an import
// button enabled with nothing to import.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const layout = read('src/lib/phone-layout.js');
const main = read('src/features/sales-import.js');

test('the Dashboard channel table is a phone record list keyed on its real columns', () => {
  // Headers: 0 Channel, 1 Transactions, 2 Units, 3 Revenue, 4 Share.
  const head = html.match(/<table class="tbl ch-mix-tbl"><thead><tr>([\s\S]*?)<\/tr><\/thead><tbody id="ch-body">/);
  expect(head).not.toBeNull();
  const headers = [...head[1].matchAll(/<th\b[^>]*>(?:Channel|Transactions|Units|Revenue|Share)/g)].map(m => m[0].replace(/^.*>/, ''));
  expect(headers).toEqual(['Channel', 'Transactions', 'Units', 'Revenue', 'Share']);
  expect(layout).toMatch(/'ch-body': \{ lead: 0, summary: \[2, 3, 4\] \}/);
});

test('the Tax Centre category and trip totals are phone record lists keyed on their real columns', () => {
  // Category headers: 0 Tax Category, 1 Txns, 2 % of Total, 3 Total Deductible (CAD).
  expect(html).toMatch(/<th>Tax Category<\/th><th class="r">Txns<\/th><th class="r">% of Total<\/th><th class="r">Total Deductible \(CAD\)<\/th>/);
  expect(layout).toMatch(/'tc-category-body': \{ lead: 0, summary: \[1, 3\] \}/);
  // Trip headers: 0 Trip, 1 Expenses, 2 Total (CAD).
  expect(html).toMatch(/<th>Trip<\/th><th class="r">Expenses<\/th><th class="r">Total \(CAD\)<\/th>/);
  expect(html).toMatch(/<tbody id="tc-trip-body">/);
  expect(layout).toMatch(/'tc-trip-body': \{ lead: 0, summary: \[1, 2\] \}/);
});

test('the import confirm button starts disabled, with the hint shown, until a file is read', () => {
  expect(html).toMatch(/<button class="btn gold" id="import-confirm-btn" data-action='\["confirmImport"\]' disabled>/);
  expect(html).toMatch(/<p id="import-empty-hint" class="import-empty-hint">Choose a file to see its orders here<\/p>/);
  expect(main).toMatch(/function setImportReady\(ready\) \{/);
  expect(main).toMatch(/setImportReady\(kinds\.fresh > 0 \|\| refunds > 0\);/);
  expect(main).toMatch(/_importRows = \[\];\s*_importRefundNums = \[\];\s*setImportReady\(false\);/);
  // The Sheets restore path reuses the same pop-up and must stay enabled.
  expect(read('src/features/sheet-restore.js')).toMatch(/Restore \$\{recordRows\.length\} record[^\n]*;\s*\}\s*setImportReady\(true\);/);
});
