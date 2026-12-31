import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

const styles = readStyles();

const block = (selector) => {
  const m = styles.match(new RegExp(`\\n${selector}\\s*\\{([\\s\\S]*?)\\n\\}`));
  expect(m, `no rule block found for ${selector}`).not.toBeNull();
  return m[1];
};

test('a long money figure wraps inside its tile instead of widening the card', () => {
  expect(block('\\.store-kpis')).toMatch(
    /grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/,
  );
  expect(block('\\.sk')).toMatch(/min-width:\s*0;/);
  expect(block('\\.sk-v')).toMatch(/overflow-wrap:\s*anywhere;/);
});

