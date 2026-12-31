import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Phone shell pass: pop-up sheets clear the on-screen keyboard, every bar above
// the bottom nav is positioned from one height token, publishers between 769px
// and 860px get the bottom nav, landscape phones don't zoom on focus, phone
// header labels are 11px, and the installed app opens standalone.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');

test('no pop-up in index.html sets a height cap inline, so the phone sheet can win', () => {
  const modalTags = html.match(/<div class="[^"]*\bmodal\b[^"]*"[^>]*>/g) || [];
  expect(modalTags.length).toBeGreaterThanOrEqual(8);
  for (const tag of modalTags) {
    expect(tag).not.toMatch(/max-height:\s*\d+d?vh/);
  }
});

