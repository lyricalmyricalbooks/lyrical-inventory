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
    it('draws the shared first page with the way to add several', () => {
      expect(expensesJs).toContain('No costs on this book yet');
      expect(expensesJs).toContain("press: ['openBatchExpenseModal', 'book']");
      expect(expensesJs).toContain('Add several at once');
    });
  });


});
