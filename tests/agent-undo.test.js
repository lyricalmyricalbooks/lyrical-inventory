import { describe, expect, it } from 'vitest';
import { expenseToUndo } from '../src/agent/undo.js';
import { renderActivityView } from '../src/agent/views/activity-view.js';

const op = {
  id: 'op-1', kind: 'receipt', opType: 'bookExpense', operationId: '1', expenseStatus: 'verified',
  bookCurrency: 'CAD', receiptRefs: [],
  approvedValues: { desc: 'Table fee', cat: 'Events', date: '2026-12-01', amount: 40, currency: 'CAD' },
};
const row = { id: 'e1', operationId: '1', desc: 'Table fee', cat: 'Events', date: '2026-12-01', amount: 40, currency: 'CAD' };

describe('undoing an agent expense', () => {
  it('finds only the row the agent saved, unchanged', () => {
    const state = { expenses: [{ ...row, operationId: 'other', id: 'e0' }, row] };
    expect(expenseToUndo(op, { state })).toBe(row);
  });

  it('refuses once the row has been edited, paid back, removed or never verified', () => {
    const state = (over) => ({ expenses: [{ ...row, ...over }] });
    expect(() => expenseToUndo(op, { state: state({ amount: 41 }) })).toThrow('edited since');
    expect(() => expenseToUndo(op, { state: state({ receiptFiles: ['https://x.test/r.pdf'] }) })).toThrow();
    expect(() => expenseToUndo(op, { state: state({ received: true }) })).toThrow('paid back');
    expect(() => expenseToUndo(op, { state: { expenses: [] } })).toThrow('no longer');
    expect(() => expenseToUndo({ ...op, expenseStatus: 'unknown' }, { state: state({}) })).toThrow('Check');
  });
});

describe('Undo in Activity', () => {
  const html = (record) => renderActivityView({ items: [record] });
  it('offers Undo for a saved expense and hides it once undone', () => {
    expect(html(op)).toContain('data-agent="undo-expense"');
    const undone = html({ ...op, expenseStatus: 'undone', status: 'Undone', undoneAt: 1 });
    expect(undone).not.toContain('data-agent="undo-expense"');
    expect(undone).toContain('Your books are back');
  });

  it('offers a direct Undo for new edits and the preview for older ones', () => {
    const receipt = { id: 'execution-1', kind: 'receipt', status: 'Saved locally' };
    expect(html({ ...receipt, items: [{ restore: [['isbn', true, '', '1']] }] })).toContain('data-agent="undo-edits"');
    expect(html({ ...receipt, items: [{}] })).toContain('data-agent="undo"');
  });
});
