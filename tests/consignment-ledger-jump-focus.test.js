import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainJs = readFileSync(path.join(__dirname, '../src/features/consignment-table.js'), 'utf8');

test('both jump links stay keyboard-actionable role="button" spans in the ledger row markup', () => {
  expect(mainJs).toMatch(/class="con-row-book-title" role="button" tabindex="0"/);
  expect(mainJs).toMatch(/class="store-name-cell store-jump-link" role="button" tabindex="0"/);
});
