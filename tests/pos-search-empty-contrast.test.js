import { expect, test } from 'vitest';
import { appSource } from './helpers/extract-decl.js';

// main.js plus the feature and lib modules (the register lives in features/pos.js).
const mainJs = appSource;

test('POS zero-results markup uses the themed class instead of inline styles', () => {
  const call = mainJs.match(/grid\.innerHTML = `<div class="pos-search-empty">No books match[\s\S]*?`;/);
  expect(call).not.toBeNull();
  expect(call[0]).not.toMatch(/style="/);
  expect(call[0]).not.toMatch(/--on-inverse/);
});
