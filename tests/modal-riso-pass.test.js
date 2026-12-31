import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('the invoice preview toolbar is paper, not an ink strip of ink buttons', () => {
  const modal = html.slice(html.indexOf('id="m-invoice-view"'), html.indexOf('<div class="overlay"', html.indexOf('id="m-invoice-view"') + 10));
  const toolbar = modal.match(/<div class="no-print" style="([^"]*)"/);
  expect(toolbar[1]).toMatch(/background:var\(--os-tile\)/);
  expect(toolbar[1]).not.toMatch(/--ink|--on-inverse/);
  expect(modal).not.toMatch(/class="btn ink"/);
});

test('no markup names the non-existent --text1 token', () => {
  // An undefined custom property makes the declaration invalid, so the figure
  // silently inherits whatever colour is above it.
  expect(html).not.toMatch(/var\(--text1\)/);
});
