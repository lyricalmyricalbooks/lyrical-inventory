import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

// Resolved via __dirname rather than `new URL(..., import.meta.url)` — see the
// note in tests/book-strip-kpi-alignment.test.js for why.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = readStyles();
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');

// The whole shell rests on .modal-title being the dialog's first element: it is
// what the pinned header is, and what the padding guard keys off. A dialog that
// opens with something else would pin that something else against the top edge.
test('every dialog still opens with its title, bar the two that have none', () => {
  const opens = [...html.matchAll(/<div\b[^>]*\bclass="((?:[^"]*\s)?modal(?:\s[^"]*)?)"[^>]*>/g)];
  expect(opens.length).toBeGreaterThan(30);

  const headless = [];
  for (const m of opens) {
    const first = /<(\w+)([^>]*?)\/?>/.exec(html.slice(m.index + m[0].length));
    const cls = first && /class="([^"]*)"/.exec(first[2]);
    if (!cls || !cls[1].split(/\s+/).includes('modal-title')) headless.push(m[1]);
  }
  // The height-cap class (modal-max-94 / modal-max-90) was moved onto these two
  // from an inline style in the phone-shell pass; the allowlist names them as they now are.
  expect(headless.sort()).toEqual(['modal invoice-view-modal modal-max-94', 'modal tc-lightbox-modal modal-max-90']);
});

// Twelve footers used to hand-pick their own 14/16/18px top gap, so no two
// dialogs put their buttons the same distance below the last field. The shared
// rule owns that gap now; an inline copy would silently ragged it again.
test('no dialog footer hand-picks its own spacing any more', () => {
  const footers = [...html.matchAll(/<div class="modal-footer[^"]*"[^>]*style="([^"]*)"/g)];
  for (const [, style] of footers) {
    expect(style, style).not.toMatch(/(?:^|;)\s*(?:margin-top|padding-top|border-top)\s*:/);
  }
});

// Modal Modifier Classes must NEVER override the vertical padding of .modal,
// because .modal-title and .modal-footer own top and bottom block padding.
test('modal modifier classes never override vertical block padding', () => {
  const modalModifiers = [
    ...styles.matchAll(/(?:\n|^)(\.[a-z0-9_-]*modal[a-z0-9_-]*)\s*\{([^}]*)\}/gi)
  ];
  for (const [, selector, block] of modalModifiers) {
    if (selector === '.modal' || selector.includes(':not(')) continue;
    // Disallow padding: <val> where vertical padding is non-zero, or padding-top/bottom
    expect(block, selector).not.toMatch(/padding\s*:\s*(?!0\s+)[^;]+!important/);
    expect(block, selector).not.toMatch(/padding-(?:top|bottom)\s*:\s*[^;]+!important/);
  }
});

// Semantic Surface Tokens: styles must never use generic undefined tokens
// like var(--surface), var(--surface2), var(--surface3), var(--surface4), or var(--card)
test('styles never reference undefined generic surface tokens', () => {
  const invalidSurfaceTokens = [
    ...styles.matchAll(/var\(\s*--(surface[0-9]|surface|card)(?![-\w])\s*[^)]*\)/g)
  ];
  expect(
    invalidSurfaceTokens.map((m) => m[0]),
    'Found undefined surface tokens in src/style.css; use canonical --surface-page, --surface-raised, --surface-sunken, --surface-inset, or --surface-card instead'
  ).toEqual([]);
});

