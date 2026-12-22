// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  doneRecently,
  needsYou,
  renderDoneHtml,
  renderNeedsHtml,
} from '../src/agent/views/home-view.js';
import { escapeHtml } from '../src/lib/html.js';

const btn = (a, label, key = '', primary = false) =>
  `<button class="${primary ? 'gold' : 'ghost'}" data-agent="${a}" data-key="${escapeHtml(key)}">${escapeHtml(label)}</button>`;
const frag = (html) => {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d;
};

const expense = {
  id: 'e1', opType: 'bookExpense', kind: 'receipt', expenseStatus: 'verified', bookTitle: 'Harbour',
  approvedValues: { desc: 'Table fee', amount: 40, currency: 'CAD' },
};

describe('assistant home', () => {
  it('lists failed saves, proposals, prepared work and pressing signals, not advice', () => {
    const rows = needsYou({
      batches: [{ summary: 'Change prices', items: [{ ref: 'a' }, { ref: 'b' }], skipped: ['b'] }],
      records: [
        { kind: 'work', status: 'open', name: 'Draft email', step: { reason: 'Follow up' } },
        { kind: 'work', status: 'reviewed', name: 'Old' },
        { ...expense, expenseStatus: 'failed' },
      ],
      signals: [
        { id: 's1', status: 'blocked', label: 'Invoice late', detail: 'One invoice' },
        { id: 's2', status: 'info', label: 'Just a tip', detail: '' },
      ],
    });
    expect(rows.map((r) => r.title)).toEqual(['An expense did not save', 'Change prices', 'Draft email', 'Invoice late']);
    expect(rows[1].detail).toBe('1 change waiting for your OK');
    expect(rows[3]).toMatchObject({ action: 'signal', key: 's1' });
  });

  it('shows four rows with one primary button, and escapes record names', () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ title: `<b>${i}</b>`, detail: '', action: 'page', key: 'approvals', label: 'Review' }));
    const out = frag(renderNeedsHtml({ rows, esc: escapeHtml, btn }));
    expect(out.querySelectorAll('.ag-row')).toHaveLength(4);
    expect(out.querySelectorAll('.gold')).toHaveLength(1);
    expect(out.querySelector('.ag-row b')).toBeNull();
    expect(out.querySelector('.ag-count').textContent).toBe('9');
    expect(out.querySelector('[data-agent="route"]').textContent).toContain('5 more');
  });

  it('says when there is nothing to do, or records are still loading', () => {
    expect(renderNeedsHtml({ esc: escapeHtml, btn })).toContain('Nothing needs you right now');
    expect(renderNeedsHtml({ ready: false, esc: escapeHtml, btn })).toContain('Loading your records');
  });

  it('offers Undo only for changes that can still be taken back', () => {
    const rows = doneRecently({
      step: 'Goal paused.',
      records: [
        expense,
        { ...expense, id: 'e2', undoneAt: 5 },
        { id: 'r1', kind: 'receipt', summary: 'New prices', items: [{ restore: [] , ref: 1}] },
        { id: 'r2', kind: 'receipt', summary: 'Older change', items: [{ restore: [['x']] }] },
        { id: 'r3', kind: 'receipt', summary: 'Oldest change', items: [{}] },
        { id: 'r4', kind: 'receipt', summary: 'Past the limit', items: [{}] },
      ],
    });
    expect(rows.map((r) => [r.action, r.key])).toEqual([
      ['undo-step', ''], ['undo-expense', 'e1'], ['undo', 'r1'], ['undo-edits', 'r2'],
    ]);
    expect(renderDoneHtml({ rows: [], esc: escapeHtml, btn })).toBe('');
  });
});
