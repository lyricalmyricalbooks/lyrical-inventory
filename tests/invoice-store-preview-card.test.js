import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const markup = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('the invoice modal markup uses the themed class instead of an inline dark-mode-only style', () => {
  const previewTag = markup.match(/<div id="inv-store-preview"[^>]*>/);

  expect(previewTag).not.toBeNull();
  expect(previewTag[0]).toContain('class="inv-store-preview"');
  expect(previewTag[0]).not.toMatch(/style="/);
});
