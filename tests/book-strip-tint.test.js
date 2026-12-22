import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// See book-strip-kpi-alignment.test.js: jsdom's URL is not accepted by node:fs.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = readFileSync(path.join(__dirname, '../src/style.css'), 'utf8');

// Julian approved white book cards in the 2026-12-22 Folio pass: the book's
// colour is only the thin edge now, never a wash over the card.
test('book overview cards are plain cards with the book colour as an edge', () => {
  expect(styles).toMatch(/\.book-strip\s*\{[^}]*background:\s*var\(--surface-raised\);/s);
  expect(styles).not.toMatch(/\.book-strip\s*\{[^}]*color-mix\(in srgb, var\(--accent-color\)/s);
  expect(styles).toMatch(/\.book-strip::before\s*\{[^}]*background:\s*var\(--accent-color/s);
});
