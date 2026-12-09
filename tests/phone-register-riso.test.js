import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phone = readFileSync(path.join(__dirname, '../src/styles/phone.css'), 'utf8');

// Riso Press checks for styling Folio now draws over were removed; what is left still shows.
test('register tiles and buttons carry the offset shadow', () => {
  expect(phone).toMatch(/\.fm-tile-add, \.fm-today-btn, \.fm-pay-btn, \.fm-undo-btn \{ box-shadow: var\(--elev-1\)/);
});

