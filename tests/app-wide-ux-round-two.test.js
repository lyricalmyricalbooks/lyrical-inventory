import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styleCss = readStyles();
const expensesJs = readFileSync(path.join(__dirname, '../src/features/book-expenses.js'), 'utf8');

describe('App-Wide 5 UX Enhancements Suite (Round Two — /ux-designer)', () => {
  describe('3. Receipts & Book Expenses: Zero Blank State Architecture in renderExpenses', () => {
    it('renders semantic .empty-state.exp-empty-state with icon and batch log CTA', () => {
      expect(expensesJs).toContain('exp-empty-state');
      expect(expensesJs).toContain('No expenses yet');
      expect(expensesJs).toContain("on.click('openBatchExpenseModal', 'book')");
      expect(expensesJs).toContain('Log several at once');
    });
  });

  describe('4. Tax Centre: 44px Alert Dismiss & OKLCH Warning Banner Colors', () => {
    it('uses OKLCH perceptual amber tokens on .tc-receipt-alert.is-warn', () => {
      expect(styleCss).toMatch(/\.tc-receipt-alert\.is-warn\s*\{[^}]*oklch\(0\.78 0\.18 75/);
    });
  });

});
