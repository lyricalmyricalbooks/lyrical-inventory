import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Second phone sweep: found by driving the real app at 360/390/412px with the
// test profile's sample data and checking every page and pop-up for words
// split mid-letter, content past the screen edge, controls under a fingertip,
// text under 11px and controls only shown on mouse hover.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const layout = read('src/lib/phone-layout.js');

test('artist expenses on the dashboard become phone cards instead of clipping', () => {
  expect(html).toMatch(/<tbody id="d-exp-body"/);
  expect(layout).toMatch(/'d-exp-body': \{ lead: 1, summary: \[0, 4\], card: true \}/);
});

