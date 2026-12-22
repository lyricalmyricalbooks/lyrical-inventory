import { describe, it, expect, vi } from 'vitest';
import {
  approvedExpenseFingerprint,
  buildBookExpenseOperation,
  checkBookExpensePreconditions,
  executeBookExpenseOp,
  findDuplicateReceiptMatches,
  receiptSourceKeys,
  recoveryActionsForOp,
  retryBookExpenseExport,
  settleQueuedExport,
  verifyBookExpenseOp,
} from '../src/agent/expense-op.js';

function makeEnv(overrides = {}) {
  const books = {
    harbour: { id: 'harbour', title: 'Harbour', currency: 'CA$' },
    sea: { id: 'sea', title: 'Sea', currency: 'US$' },
  };
  const states = {
    harbour: { expenses: [] },
    sea: { expenses: [] },
  };
  const businessExpenses = [];
  const bankData = { reconciliations: {} };
  const desk = new Map();
  const sheetRows = [];
  let authorized = true;
  let ready = true;

  const commitAtomic = vi.fn(async ({ record, expense, bookId }) => {
    const existingExec = desk.get(record.id);
    const existingExp = states[bookId].expenses.find(e => e.operationId === expense.operationId);
    if (existingExec || existingExp) {
      return { alreadyCommitted: true, record: existingExec || null, expense: existingExp || null };
    }
    states[bookId].expenses.unshift(expense);
    const stored = { id: record.id, revision: 1, payload: record.payload };
    desk.set(record.id, stored);
    return { alreadyCommitted: false, record: stored, expense };
  });

  const verifyExpense = vi.fn(async ({ bookId, operationId }) => {
    const record = desk.get('execution-' + operationId) || null;
    const expense = states[bookId].expenses.find(e => e.operationId === operationId) || null;
    return { found: !!(record && expense), record, expense };
  });

  const exportExpenseRow = vi.fn(async (payload) => {
    sheetRows.push(payload);
    return { ok: true };
  });

  return {
    books,
    states,
    businessExpenses,
    bankData,
    desk,
    sheetRows,
    commitAtomic,
    verifyExpense,
    exportExpenseRow,
    deps: {
      uid: 'pub-1',
      authorized: () => authorized,
      ready: () => ready,
      getBooks: () => books,
      getStates: () => states,
      getBusinessExpenses: () => businessExpenses,
      getBankData: () => bankData,
      supportsAtomic: true,
      hasSheets: true,
      commitAtomic,
      verifyExpense,
      exportExpenseRow,
      persist: vi.fn(async (op) => {
        desk.set(op.id, { id: op.id, revision: 1, payload: JSON.stringify(op) });
      }),
      now: () => 1700000000000,
    },
    setAuthorized: (v) => { authorized = v; },
    setReady: (v) => { ready = v; },
    ...overrides,
  };
}

describe('Book expense safe execution (Phase 2 Step 1)', () => {
  it('prevents duplicate entries when two devices approve the same operationId', async () => {
    const env = makeEnv();
    const op = buildBookExpenseOperation({
      operationId: 'op-shared-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Paper stock', cat: 'Printing', amount: 145.5, date: '2026-12-01' },
    });

    const [first, second] = await Promise.all([
      executeBookExpenseOp(op, env.deps),
      executeBookExpenseOp(op, env.deps),
    ]);

    expect(env.states.harbour.expenses).toHaveLength(1);
    expect(env.states.harbour.expenses[0].operationId).toBe('op-shared-1');
    expect([first.duplicatePrevented, second.duplicatePrevented]).toContain(true);
    expect(first.expenseStatus).toBe('verified');
    expect(second.expenseStatus).toBe('verified');
  });

  it('flags duplicate receipt imports across book and business ledgers without leaking source IDs', async () => {
    const env = makeEnv();
    env.businessExpenses.push({
      id: 99,
      date: '2026-11-28',
      amount: 42,
      currency: 'CAD',
      ref: 'receipt-email:18f2a9c4b1e0',
      receipt: 'local://General/private.pdf',
      fileHash: 'abc123',
    });
    expect(receiptSourceKeys(env.businessExpenses[0])).toEqual([
      'hash:abc123',
      'local://General/private.pdf',
      'mail:18f2a9c4b1e0',
    ]);

    const op = buildBookExpenseOperation({
      operationId: 'op-dup-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Postage', cat: 'Shipping & Postage', amount: 42, date: '2026-12-01' },
      emailMsgId: '18f2a9c4b1e0',
    });

    const matches = findDuplicateReceiptMatches(
      { emailMsgId: '18f2a9c4b1e0' },
      { books: env.books, states: env.states, businessExpenses: env.businessExpenses },
    );
    expect(matches).toHaveLength(1);
    expect(JSON.stringify(matches)).not.toMatch(/18f2a9c4b1e0|private\.pdf/);

    const result = await executeBookExpenseOp(op, env.deps);
    expect(result.expenseStatus).toBe('blocked');
    expect(result.receiptStatus).toBe('duplicate');
    expect(result.status).toBe('Receipt flagged');
    expect(env.states.harbour.expenses).toHaveLength(0);
    expect(env.commitAtomic).not.toHaveBeenCalled();
  });

  it('blocks saving into a locked bank reconciliation period (by line or account + date)', async () => {
    const env = makeEnv();
    env.bankData.reconciliations = {
      rec1: {
        id: 'rec1',
        account: 'TD Chequing',
        statementDate: '2026-11-30',
        status: 'locked',
        clearedIds: ['line-42'],
      },
    };

    const byLine = buildBookExpenseOperation({
      operationId: 'op-lock-1',
      bookId: 'harbour',
      book: env.books.harbour,
      bankLine: 'line-42',
      expense: { desc: 'Ink', cat: 'Supplies', amount: 25, date: '2026-12-05' },
    });
    const resLine = await executeBookExpenseOp(byLine, env.deps);
    expect(resLine.expenseStatus).toBe('blocked');
    expect(resLine.status).toBe('Blocked — locked period');
    expect(resLine.summary).toContain('TD Chequing · 2026-11-30');
    expect(env.commitAtomic).not.toHaveBeenCalled();

    const byDate = buildBookExpenseOperation({
      operationId: 'op-lock-2',
      bookId: 'harbour',
      book: env.books.harbour,
      bankAccount: 'TD Chequing',
      expense: { desc: 'Paper', cat: 'Supplies', amount: 30, date: '2026-11-15' },
    });
    const resDate = await executeBookExpenseOp(byDate, env.deps);
    expect(resDate.expenseStatus).toBe('blocked');
    expect(resDate.status).toBe('Blocked — locked period');
    expect(env.states.harbour.expenses).toHaveLength(0);
  });

  it('reopening after a failed Sheet export retries ONLY the export', async () => {
    const env = makeEnv();
    const uploadReceipt = vi.fn(async () => ({ refs: ['https://firebasestorage.googleapis.com/v0/b/x/o/r.pdf'] }));
    env.exportExpenseRow.mockRejectedValueOnce(Object.assign(new Error('Sheet rejected row'), { definite: true }));

    const op = buildBookExpenseOperation({
      operationId: 'op-exp-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Riso master', cat: 'Printing', amount: 88, date: '2026-12-02' },
      hasFileToUpload: true,
    });

    const first = await executeBookExpenseOp(op, { ...env.deps, uploadReceipt });
    expect(first.expenseStatus).toBe('verified');
    expect(first.receiptStatus).toBe('saved');
    expect(first.sheetExportStatus).toBe('failed');
    expect(first.status).toBe('Needs export retry');
    expect(recoveryActionsForOp(first)).toMatchObject({
      canVerify: false,
      canRetryExport: true,
      canRetryExpense: false,
    });

    // Ambiguous export reply also tracks separately with concrete Sheet row check items.
    env.exportExpenseRow.mockResolvedValueOnce('unknown');
    const ambiguousRetry = await retryBookExpenseExport(first, { ...env.deps, uploadReceipt });
    expect(ambiguousRetry.sheetExportStatus).toBe('unknown');
    expect(ambiguousRetry.status).toBe('Check Sheet export');
    expect(ambiguousRetry.checkItems[0]).toContain(first.sheetsId);

    // Simulate reload from persisted journal record
    const reloaded = JSON.parse(env.desk.get(first.id).payload);
    env.commitAtomic.mockClear();
    uploadReceipt.mockClear();

    const retried = await retryBookExpenseExport(reloaded, { ...env.deps, uploadReceipt });
    expect(retried.sheetExportStatus).toBe('exported');
    expect(retried.status).toBe('Verified');
    expect(env.commitAtomic).not.toHaveBeenCalled();
    expect(uploadReceipt).not.toHaveBeenCalled();
    expect(env.states.harbour.expenses).toHaveLength(1);
    expect(env.sheetRows).toHaveLength(1);
    expect(env.sheetRows[0].sheetsId).toBe(first.sheetsId);
  });

  it('marks ambiguous save outcomes as unknown, forbids blind retry, and resolves on verification', async () => {
    const env = makeEnv();
    env.commitAtomic.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const op = buildBookExpenseOperation({
      operationId: 'op-unk-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Courier', cat: 'Shipping & Postage', amount: 19.5, date: '2026-12-03' },
    });

    const afterDrop = await executeBookExpenseOp(op, env.deps);
    expect(afterDrop.expenseStatus).toBe('unknown');
    expect(afterDrop.checkItems.length).toBeGreaterThan(0);
    expect(recoveryActionsForOp(afterDrop)).toMatchObject({
      canVerify: true,
      canRetryExport: false,
      canRetryExpense: false,
    });

    const checked = await verifyBookExpenseOp(afterDrop, env.deps);
    expect(checked.expenseStatus).toBe('not_found');
    expect(recoveryActionsForOp(checked)).toMatchObject({
      canVerify: false,
      canRetryExpense: true,
    });

    // Also handle the case where the write actually landed before the connection dropped
    env.states.harbour.expenses.push({
      id: op.expenseId,
      operationId: op.operationId,
      date: '2026-12-03',
      amount: 19.5,
      currency: 'CAD',
    });
    env.desk.set(op.executionId, { id: op.executionId, revision: 1, payload: '{}' });
    const confirmed = await verifyBookExpenseOp(afterDrop, env.deps);
    expect(confirmed.expenseStatus).toBe('verified');
  });

  it('rechecks publisher, currency, approved values, and atomic support at save time', async () => {
    const env = makeEnv();
    const op = buildBookExpenseOperation({
      operationId: 'op-guard-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Flyers', cat: 'Marketing', amount: 50, date: '2026-12-03' },
    });
    const fp = approvedExpenseFingerprint(op);

    expect(checkBookExpensePreconditions(op, { ...env.deps, authorized: () => false }).reason).toBe('unauthorized');
    env.books.harbour.currency = 'US$';
    expect(checkBookExpensePreconditions(op, {
      authorized: env.deps.authorized,
      ready: env.deps.ready,
      books: env.books,
      states: env.states,
      businessExpenses: env.businessExpenses,
      bankData: env.bankData,
    }).reason).toBe('currency-changed');
    env.books.harbour.currency = 'CA$';
    expect(checkBookExpensePreconditions(
      { ...op, approvedValues: { ...op.approvedValues, amount: 55 } },
      {
        authorized: env.deps.authorized,
        ready: env.deps.ready,
        books: env.books,
        states: env.states,
        businessExpenses: env.businessExpenses,
        bankData: env.bankData,
        expectedFingerprint: fp,
      },
    ).reason).toBe('values-changed');

    const unsupported = await executeBookExpenseOp(op, { ...env.deps, supportsAtomic: false });
    expect(unsupported.expenseStatus).toBe('blocked');
    expect(unsupported.status).toBe('Use existing form');
  });

  it('rechecks context after receipt upload so a mid-upload book currency switch stops the save', async () => {
    const env = makeEnv();
    const op = buildBookExpenseOperation({
      operationId: 'op-mid-1',
      bookId: 'harbour',
      book: env.books.harbour,
      expense: { desc: 'Boxes', cat: 'Packaging', amount: 40, date: '2026-12-03' },
      hasFileToUpload: true,
    });
    const uploadReceipt = vi.fn(async () => {
      env.books.harbour.currency = '€';
      return { refs: ['local://Harbour/boxes.pdf'] };
    });

    const out = await executeBookExpenseOp(op, { ...env.deps, uploadReceipt });
    expect(out.receiptStatus).toBe('saved');
    expect(out.expenseStatus).toBe('blocked');
    expect(env.commitAtomic).not.toHaveBeenCalled();
  });
});

describe('Queued Sheet export', () => {
  it('records a queued row as queued, not exported, and a skipped one as skipped', async () => {
    for (const [reply, status] of [[{ queued: true }, 'queued'], [{ skipped: true }, 'skipped']]) {
      const env = makeEnv();
      env.exportExpenseRow.mockResolvedValueOnce(reply);
      const op = buildBookExpenseOperation({
        operationId: 'op-q', bookId: 'harbour', book: env.books.harbour,
        expense: { desc: 'Riso master', cat: 'Printing', amount: 88, date: '2026-12-02' },
      });
      const done = await executeBookExpenseOp(op, env.deps);
      expect(done.sheetExportStatus).toBe(status);
      expect(done.status).toBe('Verified');
    }
  });

  it('stays queued until the outbox has sent the row, and offers a retry if it failed', () => {
    const op = { sheetExportStatus: 'queued', status: 'Verified' };
    expect(settleQueuedExport(op, 'pending', 1)).toBeNull();
    expect(settleQueuedExport(op, null, 1)).toBeNull();
    expect(settleQueuedExport(op, 'sent', 1)).toMatchObject({ sheetExportStatus: 'exported' });
    expect(settleQueuedExport(op, 'failed', 1)).toMatchObject({ sheetExportStatus: 'failed', status: 'Needs export retry' });
    expect(settleQueuedExport({ sheetExportStatus: 'exported' }, 'failed', 1)).toBeNull();
  });
});
