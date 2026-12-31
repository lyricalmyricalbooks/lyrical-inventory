import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

const phone = readStyles();

// Riso Press checks for styling Folio now draws over were removed; what is left still shows.
test('the Sale / Gift switch drops its grey well', () => {
  expect(phone).toMatch(/#tab-manual \.phone-mode-seg \{[^}]*background: transparent/);
});

