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

  it('splits late invoices into one row each, with Remind only when there is an email', () => {
    const inv = (id, extra) => ({ id, num: `INV-${id}`, status: 'sent', dueDate: '2026-12-01', total: 186, storeName: `Shop ${id}`, ...extra });
    const rows = needsYou({
      signals: [{ id: 'money-invoice-overdue:b1', bookId: 'b1', status: 'blocked', label: 'Invoice past its due date' }],
      books: { b1: { title: 'Harbour', currency: 'CAD' } },
      states: { b1: { invoices: [
        inv(1, { storeEmail: 'a@example.com' }),
        inv(2, { dueDate: '2026-11-01' }),
        inv(3, { status: 'paid' }),
      ] } },
      today: '2026-12-11',
    });
    expect(rows.map((r) => [r.title, r.action, r.label])).toEqual([
      ['Shop 2 owes CAD\u00a0186.00', 'invoice', 'Open'],
      ['Shop 1 owes CAD\u00a0186.00', 'chase', 'Remind'],
    ]);
    expect(rows[1].detail).toBe('INV-1 · 10 days late · Harbour');
  });

  it('uses the to-do list\'s own button when a signal has one', () => {
    const rows = needsYou({ signals: [{ id: 's', status: 'warn', label: 'No cost', fix: { label: 'Add cost', kind: 'edit-book' } }] });
    const out = frag(renderNeedsHtml({ rows, esc: escapeHtml, btn, fixHtml: (f, cls) => `<button class="${cls}" data-fix="${f.kind}">${f.label}</button>` }));
    expect(out.querySelector('[data-fix="edit-book"]').textContent).toBe('Add cost');
    expect(out.querySelector('[data-agent]')).toBeNull();
  });

  it('shows four rows with one primary button, and escapes record names', () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ title: `<b>${i}</b>`, detail: '', action: 'page', key: 'approvals', label: 'Review' }));
    const out = frag(renderNeedsHtml({ rows, esc: escapeHtml, btn }));
    expect(out.querySelectorAll('.ag-row')).toHaveLength(4);
    expect(out.querySelectorAll('.gold')).toHaveLength(1);
    expect(out.querySelector('.ag-row b')).toBeNull();
    expect(out.querySelector('.ag-count').textContent).toBe('9');
    expect(out.querySelector('[data-agent="route"]').textContent).toContain('to-do list');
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

describe('invoices on the home screen', () => {
  const books = { one: { title: 'Harbour', currency: 'CA$' } };
  const states = {
    one: {
      stores: [{ id: 1, name: 'Corner Books' }],
      ledger: [{ id: 'l1', storeId: 1, type: 'Sale', status: 'pending', qty: 2, amountDue: 30, date: '2026-11-03' }],
      invoices: [{ id: 'i1', num: 'ONE-1', status: 'sent', dueDate: '2026-10-01', total: 20, storeName: 'Hollow Oak', storeEmail: 'a@b.co' }],
    },
  };

  it('offers to bill a shop with unbilled sales, and to mark a late invoice paid', () => {
    const rows = needsYou({
      books, states, today: '2026-12-22',
      signals: [
        { id: 'money-consignment:one', bookId: 'one', status: 'warn', label: 'A store owes you money' },
        { id: 'money-invoice-overdue:one', bookId: 'one', status: 'warn', label: 'Overdue' },
      ],
    });
    expect(rows[0]).toMatchObject({ title: 'Corner Books has not been billed', action: 'make-invoice', key: '["one",1]' });
    expect(rows[1]).toMatchObject({ action: 'chase', also: { action: 'mark-paid', key: 'i1' } });
    expect(rows).toHaveLength(2);
  });
});
