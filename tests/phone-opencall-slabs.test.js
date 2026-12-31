import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

const phone = readStyles();

test('Open Call project buttons share one full-width row', () => {
  expect(phone).toMatch(/#tab-opencall \.oc-topbar-actions \.btn \{ flex: 1 1 auto;/);
});
