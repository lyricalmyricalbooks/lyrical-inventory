// @vitest-environment node
// The app has one set of styles. These keep it from growing a second one.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { readStyles, styleFiles } from './helpers/styles.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readStyles().replace(/\/\*[\s\S]*?\*\//g, '');

it('starts from the shared file the website admin uses too', () => {
  expect(styleFiles()[0]).toBe('styles/one-style.css');
});

// The gutter beside a page is the one value a narrow window may change.
it('gives each shared colour and corner its value in that file only', () => {
  const others = styleFiles().slice(1).map((f) => readFileSync(join(root, 'src', f), 'utf8')).join('\n');
  const shared = new Set([...readFileSync(join(root, 'src/styles/one-style.css'), 'utf8').matchAll(/(--os-[\w-]+):/g)].map((m) => m[1]));
  const again = [...others.matchAll(/(--os-[\w-]+)\s*:/g)].map((m) => m[1]).filter((n) => shared.has(n) && n !== '--os-side');
  expect(again).toEqual([]);
});

it('keeps page styles out of index.html', () => {
  expect(readFileSync(join(root, 'index.html'), 'utf8')).not.toMatch(/<style[\s>]/);
});

it('hides whatever the code marks as hidden, whatever its own display is', () => {
  expect(css).toMatch(/\[hidden\]\s*\{\s*display: none !important/);
});
