import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// See book-strip-kpi-alignment.test.js for why __dirname is resolved this way
// rather than `new URL(..., import.meta.url)` under jsdom.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainJs = readFileSync(path.join(__dirname, '../src/app/pages.js'), 'utf8');

test('switching books toggles the active class instead of overwriting inline color/background', () => {
  const highlightBlock = mainJs.match(/document\.querySelectorAll\('\.book-dd-item'\)\.forEach\(el => \{([\s\S]*?)\n {2}\}\);/);
  expect(highlightBlock).not.toBeNull();
  expect(highlightBlock[1]).toMatch(/el\.classList\.toggle\('active', isActive\)/);
  expect(highlightBlock[1]).not.toMatch(/el\.style\.color/);
  expect(highlightBlock[1]).not.toMatch(/el\.style\.background/);
});
