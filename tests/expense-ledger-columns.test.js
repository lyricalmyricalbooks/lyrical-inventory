import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, p), 'utf8');
const receipts = read('../src/features/book-expenses.js');

test('both expense row shapes use the shared date, lead and money cells', () => {
  // The awaiting-approval row and the ordinary row must line up column for column.
  expect(receipts.match(/<td class="date-cell">\$\{costIconHtml\(e\.cat\)\}\$\{fmtD\(e\.date\) \?\? '—'\}<\/td>/g)).toHaveLength(2);
  expect(receipts.match(/<td class="lead-cell exp-desc">/g)).toHaveLength(2);
  expect(receipts.match(/<td class="exp-ref">/g)).toHaveLength(2);
  expect(receipts.match(/<td class="r money-cell"/g)).toHaveLength(2);
});
