import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, p), 'utf8');
const html = read('../index.html');

test('the order history table carries the ledger hook', () => {
  expect(html).toMatch(/<table class="tbl hist-ledger"><thead><tr><th>Order #<\/th>/);
});
