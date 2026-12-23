import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');

// The practice spreadsheet was once painted dark by hand, and its row numbers, corner cell and empty message came out
// nearly invisible. It now takes every colour from the app's tokens, which lint:contrast measures by day and by night.
test('the practice spreadsheet paints nothing by hand, so its words stay legible by day and by night', () => {
  const body = read('src/features/sheets-simulator.js').match(/function renderMockSpreadsheet\(\) \{[\s\S]*?\n\}/)[0];
  expect(body).not.toMatch(/style="|rgba?\(|#[0-9a-f]{6}/i);
  const css = read('src/styles/colophon-more.css');
  for (const rule of [/\.mock-sheets-grid th \{[^}]*color: var\(--text2\)/, /\.sim-n \{[^}]*color: var\(--text2\)/, /\.sim-empty span \{ color: var\(--text2\)/]) expect(css).toMatch(rule);
});
