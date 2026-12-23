import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// `:has()` with "anything" or "anything not …" inside it (`:has(*)`,
// `:has(> :not([hidden]))`, `:has(#x:not([hidden]))`) makes Chrome check, and
// often restyle, the whole page whenever ANY element is added or removed
// anywhere. On 22 December 2026 about 20 of these made every screen 3 to 10
// times slower. Turn it round so what is inside `:has()` is a positive match:
//   .box:has(.part:not([hidden]))  →  .box:has(.part):not(:has(.part[hidden]))
//   .box:not(:has(*))              →  .box:empty
// or have the code that draws the box put a class on it.

const SRC = join(import.meta.dirname, '../src');
const sheets = readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.css'));

/** What is inside each `:has( … )`, brackets balanced. */
function hasArguments(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (let at = text.indexOf(':has('); at !== -1; at = text.indexOf(':has(', at + 1)) {
    let depth = 1, end = at + 5;
    while (end < text.length && depth) { if (text[end] === '(') depth++; else if (text[end] === ')') depth--; end++; }
    out.push(text.slice(at + 5, end - 1).trim());
  }
  return out;
}
const isSlow = arg => /:not\(/.test(arg) || /(^|[\s>+~(,])\*/.test(arg);

// Older ones that were measured and cost little. Do not add to this list.
const KNOWN = new Set([
  'input:not([type="number"]):not([type="date"]):not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea, .price-inline, .btn',
]);

describe(':has() never asks about "anything not …"', () => {
  it('knows a slow one from a quick one', () => {
    expect(hasArguments('.a:not(:has(> :not([hidden]))){} .b:has(.c[hidden]){}')).toEqual(['> :not([hidden])', '.c[hidden]']);
    expect(isSlow('> :not([hidden])')).toBe(true);
    expect(isSlow('*')).toBe(true);
    expect(isSlow('.c[style*="none"]')).toBe(false);
  });

  it.each(sheets)('%s', (file) => {
    const slow = hasArguments(readFileSync(join(SRC, file), 'utf8')).filter(isSlow).filter(arg => !KNOWN.has(arg));
    expect(slow).toEqual([]);
  });
});
