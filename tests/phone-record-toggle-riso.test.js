import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

// Its outline, corners, shadow and press-in are drawn over by Folio; the caps label still shows.
test('the phone record details button has a caps label', () => {
  const rule = css.match(/:is\(\.tab-panel, \.modal\) \.phone-record-toggle\s*\{([\s\S]*?)\n\s*\}/);
  expect(rule).not.toBeNull();
  expect(rule[1]).toMatch(/text-transform:\s*uppercase/);
});
