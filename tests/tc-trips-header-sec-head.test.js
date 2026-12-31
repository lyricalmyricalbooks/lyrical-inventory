import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('Business Trips markup uses the sec-head titles/kicker/subcopy/badges structure', () => {
  const start = html.indexOf('<div class="tc-trips-header sec-head is-muted">');
  const end = html.indexOf('New trip</button>', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const block = html.slice(start, end);

  expect(block).toMatch(/class="tc-trips-header sec-head is-muted"/);
  expect(block).toMatch(/class="sec-head-titles"/);
  expect(block).toMatch(/class="sec-kicker"><span class="sec-kicker-dot"><\/span>/);
  expect(block).toMatch(/class="section-hed sec-head-title">Business Trips & Event Portfolio</);
  expect(block).toMatch(/class="section-subcopy">/);
  expect(block).toMatch(/class="sec-head-badges"/);
  // The view toggle and New trip button still exist, just moved into the shared slot.
  expect(block).toMatch(/id="tc-trips-btn-cards"/);
  expect(block).toMatch(/id="tc-new-trip-btn"/);
});
