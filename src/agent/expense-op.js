// Safe, idempotent execution engine for agent-approved book expenses.
//
// Pure and dependency-injected: no DOM, no Firebase SDK, no global state.
// Every operation carries a permanent `operationId` so two devices approving
// the same proposal never create two entries. Receipt storage and Google Sheet
// export are tracked independently of the ledger write, and any ambiguous
// outcome enters `'unknown'` with concrete `checkItems` rather than retrying
// blindly.

import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import {
  gmailMessageIdOf,
  isLocalReceipt,
  isOurCloudReceipt,
  isWebReceiptLink,
  receiptRefsOf,
  writeReceiptRefs,
} from '../lib/receipt-storage.js';
import { expenseRowPayload, expenseSheetId } from '../lib/sheet-rows.js';

export const BOOK_EXPENSE_OP_TYPE = 'bookExpense';

const NON_RETRYABLE_PATTERNS = /permission[-_ ]?denied|unauthenticated|invalid[-_ ]?argument|failed[-_ ]?precondition|not[-_ ]?found|already[-_ ]?exists/i;

/**
 * Collects normalized receipt identity keys for duplicate-import detection.
 * Includes local folder paths, our cloud receipts, vendor web invoice links,
 * Gmail message IDs, and optional file content hashes.
 */
export function receiptSourceKeys(row) {
  if (!row || typeof row !== 'object') return [];
  const keys = new Set();
  for (const ref of receiptRefsOf(row)) {
    if (isLocalReceipt(ref) || isOurCloudReceipt(ref) || isWebReceiptLink(ref)) {
      keys.add(ref.trim());
    }
  }
  const msgId = gmailMessageIdOf(row);
  if (msgId) keys.add('mail:' + msgId.trim());
  const hash = String(row.fileHash || row.receiptHash || '').trim().toLowerCase();
  if (hash) keys.add('hash:' + hash);
  return [...keys].sort();
}

/**
 * Scans all loaded books and Tax Centre business expenses for any non-voided
 * entry that shares a receipt source key with `candidate`.
 */
export function findDuplicateReceiptMatches(
  candidate,
  { books = {}, states = {}, businessExpenses = [], excludeOperationId = '' } = {},
) {
  const wanted = new Set(receiptSourceKeys(candidate));
  if (!wanted.size) return [];

  const matches = [];
  const check = (row, scope, bookId) => {
    if (!row || row.voided || row.deleted || row.id == null) return;
    if (excludeOperationId && row.operationId === excludeOperationId) return;
    const shared = receiptSourceKeys(row).filter(k => wanted.has(k));
    if (!shared.length) return;
    matches.push({
      scope,
      bookId,
      id: row.id,
      date: String(row.date || ''),
      amount: Number(row.amount) || 0,
      currency: String(row.currency || ''),
      // Kind-only tags keep raw mailbox IDs and file paths out of summaries.
      matchedKinds: [...new Set(shared.map(k => (
        k.startsWith('mail:') ? 'email'
          : k.startsWith('hash:') ? 'file'
            : k.startsWith('local://') ? 'local-receipt'
              : 'receipt-link'
      )))],
    });
  };

  for (const row of businessExpenses || []) check(row, 'business', '');
  for (const id of Object.keys(books || {})) {
    const st = states?.[id];
    if (!st || st._loadFailed || !Array.isArray(st.expenses)) continue;
    for (const row of st.expenses) check(row, 'book', id);
  }
  return matches;
}

/** Deterministic fingerprint of the approved values checked right before saving. */
export function approvedExpenseFingerprint(op) {
  const v = op?.approvedValues || {};
  return JSON.stringify({
    bookId: String(op?.bookId || ''),
    bookCurrency: String(op?.bookCurrency || ''),
    desc: String(v.desc || '').trim(),
    cat: String(v.cat || '').trim(),
    amount: roundCents(Number(v.amount) || 0),
    currency: normalizeCurrencyCode(v.currency, op?.bookCurrency || 'CAD'),
    origAmount: roundCents(Number(v.origAmount ?? v.amount) || 0),
    origCurrency: normalizeCurrencyCode(v.origCurrency || v.currency, op?.bookCurrency || 'CAD'),
    date: String(v.date || '').slice(0, 10),
    ref: String(v.ref || '').trim(),
    bankLine: String(v.bankLine || '').trim(),
    bankAccount: String(v.bankAccount || '').trim(),
    emailMsgId: String(v.emailMsgId || '').trim(),
    fileHash: String(v.fileHash || '').trim().toLowerCase(),
  });
}

/** Builds a permanent book-expense operation record ready to store in the journal. */
export function buildBookExpenseOperation(/** @type {{ operationId?: any, proposalId?: string, bookId?: string, book?: import('../types/ledger').Book, expense?: import('../types/ledger').ExpenseRow, bankLine?: string, bankAccount?: string, receiptRefs?: any[], emailMsgId?: string, fileHash?: string, hasFileToUpload?: boolean, allowSharedReceipt?: boolean, now?: any }} */ {
  operationId,
  proposalId = '',
  bookId,
  book,
  expense = {},
  bankLine = '',
  bankAccount = '',
  receiptRefs = [],
  emailMsgId = '',
  fileHash = '',
  hasFileToUpload = false,
  allowSharedReceipt = false,
  now = Date.now(),
}) {
  const opId = String(operationId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `op-${now}`));
  const bookCurrency = getBookCurrencyCode(book);
  const currency = normalizeCurrencyCode(expense.currency || bookCurrency, bookCurrency);
  const origCurrency = normalizeCurrencyCode(expense.origCurrency || currency, currency);
  const amount = roundCents(Number(expense.amount) || 0);
  const origAmount = roundCents(Number(expense.origAmount ?? amount) || 0);
  const expenseId = expense.id != null && String(expense.id) !== '' ? expense.id : `op-${opId}`;
  const cleanRefs = Array.isArray(receiptRefs) ? receiptRefs.filter(Boolean).map(String) : [];

  const approvedValues = {
    desc: String(expense.desc || '').trim(),
    cat: String(expense.cat || 'Other').trim(),
    amount,
    currency,
    origAmount,
    origCurrency,
    fxRate: Number.isFinite(Number(expense.fxRate)) && Number(expense.fxRate) > 0 ? Number(expense.fxRate) : null,
    baseAmount: expense.baseAmount == null ? null : roundCents(Number(expense.baseAmount) || 0),
    fxMissing: !!expense.fxMissing,
    date: String(expense.date || '').slice(0, 10),
    ref: String(expense.ref || '').trim(),
    bankLine: String(bankLine || expense.bankLine || '').trim(),
    bankAccount: String(bankAccount || expense.bankAccount || '').trim(),
    emailMsgId: String(emailMsgId || expense.emailMsgId || '').trim(),
    fileHash: String(fileHash || expense.fileHash || '').trim().toLowerCase(),
  };

  return {
    id: 'op-' + opId,
    executionId: 'execution-' + opId,
    kind: 'receipt',
    opType: BOOK_EXPENSE_OP_TYPE,
    operationId: opId,
    proposalId: String(proposalId || ''),
    name: `${approvedValues.desc || 'Book expense'} · ${approvedValues.amount.toFixed(2)} ${approvedValues.currency}`,
    bookId: String(bookId || ''),
    bookTitle: String(book?.title || bookId || ''),
    bookCurrency,
    expenseId,
    sheetsId: expenseSheetId(String(bookId || ''), { id: expenseId }),
    approvedValues,
    allowSharedReceipt: !!allowSharedReceipt,
    expenseStatus: 'pending',
    receiptStatus: hasFileToUpload ? 'pending' : (cleanRefs.length ? 'saved' : 'none'),
    receiptRefs: cleanRefs,
    receiptMatches: [],
    sheetExportStatus: 'pending',
    sheetExportError: '',
    sheetExportAt: null,
    verifiedAt: null,
    atomic: false,
    duplicatePrevented: false,
    status: 'Pending approval',
    summary: `${approvedValues.cat} · ${approvedValues.date} · ${approvedValues.amount.toFixed(2)} ${approvedValues.currency}`,
    checkItems: [],
    updated: now,
  };
}

/** Materializes the book expense object stamped with its permanent `operationId`. */
export function buildExpenseRecord(op, nowIso = new Date().toISOString()) {
  const v = op.approvedValues;
  /** @type {import('../types/ledger').ExpenseRow} */
  const row = {
    id: op.expenseId,
    operationId: op.operationId,
    desc: v.desc,
    cat: v.cat,
    amount: v.amount,
    currency: v.currency,
    origAmount: v.origAmount,
    origCurrency: v.origCurrency,
    date: v.date,
    ref: v.ref,
    fxRate: v.fxRate,
    baseAmount: v.baseAmount,
    ...(v.fxMissing ? { fxMissing: true } : {}),
    ...(v.bankLine ? { bankLine: v.bankLine } : {}),
    ...(v.bankAccount ? { bankAccount: v.bankAccount } : {}),
    ...(v.emailMsgId ? { emailMsgId: v.emailMsgId } : {}),
    ...(v.fileHash ? { fileHash: v.fileHash } : {}),
  };
  writeReceiptRefs(row, op.receiptRefs || []);
  if ((op.receiptRefs || []).some(isOurCloudReceipt)) row.receiptCloudAt = nowIso;
  return row;
}

/**
 * Distinguishes definite rejection errors (safe to treat as not saved) from
 * ambiguous network/timeout/server errors whose outcome must be verified.
 */
export function isAmbiguousSaveError(err) {
  if (!err) return true;
  if (err.definite === true) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err || '');
  if (NON_RETRYABLE_PATTERNS.test(code) || NON_RETRYABLE_PATTERNS.test(msg)) return false;
  return true;
}

/**
 * Validates publisher authority, book/currency integrity, locked bank periods,
 * approved value stability, and duplicate receipt proof at the point of saving.
 */
export function checkBookExpensePreconditions(op, env = {}) {
  if (typeof env.authorized === 'function' && !env.authorized()) {
    return { ok: false, reason: 'unauthorized', message: 'Publisher session changed. Sign in as the publisher to continue.' };
  }
  if (typeof env.ready === 'function' && !env.ready()) {
    return { ok: false, reason: 'not-ready', message: 'Wait until your current records finish loading before saving.' };
  }
  const book = env.books?.[op.bookId];
  const state = env.states?.[op.bookId];
  if (!book || !state || state._loadFailed) {
    return { ok: false, reason: 'book-unavailable', message: 'The selected book is not loaded. Refresh and review again.' };
  }
  const liveCurrency = getBookCurrencyCode(book);
  if (liveCurrency !== op.bookCurrency) {
    return {
      ok: false,
      reason: 'currency-changed',
      message: `Book currency changed from ${op.bookCurrency} to ${liveCurrency}. Review a fresh proposal before saving.`,
    };
  }
  const v = op.approvedValues || {};
  if (!String(v.desc || '').trim() || !(Number(v.amount) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(v.date || ''))) {
    return { ok: false, reason: 'invalid-values', message: 'Check the description, amount, and date before saving.' };
  }
  if (env.expectedFingerprint && approvedExpenseFingerprint(op) !== env.expectedFingerprint) {
    return {
      ok: false,
      reason: 'values-changed',
      message: 'Approved values changed before saving. Review a fresh proposal.',
    };
  }
  const locked = lockedBankPeriodFor(
    { date: v.date, bankLine: v.bankLine, bankAccount: v.bankAccount },
    env.bankData,
  );
  if (locked) {
    return { ok: false, reason: 'locked-period', message: locked.reason, lockedRecon: locked.recon };
  }
  const candidate = {
    receiptFiles: op.receiptRefs || [],
    ref: v.ref,
    emailMsgId: v.emailMsgId,
    fileHash: v.fileHash,
  };
  const matches = findDuplicateReceiptMatches(candidate, {
    books: env.books,
    states: env.states,
    businessExpenses: env.businessExpenses || [],
    excludeOperationId: op.operationId,
  });
  if (matches.length && !op.allowSharedReceipt) {
    return {
      ok: false,
      reason: 'duplicate-receipt',
      message: `This receipt already appears on ${matches.length} existing ${matches.length === 1 ? 'expense' : 'expenses'}. Review the existing entry before logging another.`,
      matches,
    };
  }
  return { ok: true, book, state };
}

function verifiedMatchesOp(op, verified) {
  const exp = verified?.expense;
  if (!verified?.record || !exp) return false;
  if (exp.operationId !== op.operationId) return false;
  if (String(exp.date || '').slice(0, 10) !== op.approvedValues.date) return false;
  if (normalizeCurrencyCode(exp.currency, op.bookCurrency) !== op.approvedValues.currency) return false;
  if (Math.abs((Number(exp.amount) || 0) - op.approvedValues.amount) >= 0.005) return false;
  return true;
}

function expenseUnknownChecks(op) {
  const execId = op.executionId || ('execution-' + op.operationId);
  return [
    `Open ${op.bookTitle} → Expenses and check for "${op.approvedValues.desc}" on ${op.approvedValues.date} (${op.approvedValues.amount.toFixed(2)} ${op.approvedValues.currency}).`,
    `Check Activity for completion record ${execId}.`,
    'Choose Check saved records to verify the outcome before trying to log this expense again.',
  ];
}

function exportUnknownChecks(op) {
  return [
    `Check the "${op.bookTitle}" tab in your Google Sheet for row ${op.sheetsId} (${op.approvedValues.date} · ${op.approvedValues.amount.toFixed(2)} ${op.approvedValues.currency}).`,
    'The expense itself is already verified in your books; only the Sheet export needs checking.',
  ];
}

/**
 * Executes an approved book expense operation with strict phase isolation:
 *   1. Preconditions (auth, ready, book, currency, locked period, approved values, duplicate receipt)
 *   2. Receipt upload (tracked separately, re-checks preconditions after upload)
 *   3. Atomic Firestore commit of expense + completion record (where supported)
 *   4. Independent server read-back verification outside the commit transaction
 *   5. Separate Sheet export (failures never unwind or re-create the expense)
 */
export async function executeBookExpenseOp(inputOp, deps = {}) {
  const now = deps.now || (() => Date.now());
  const op = { ...inputOp, approvedValues: { ...inputOp.approvedValues }, receiptRefs: [...(inputOp.receiptRefs || [])], checkItems: [] };
  const persist = async () => {
    op.updated = now();
    if (typeof deps.persist === 'function') await deps.persist({ ...op });
  };
  const env = () => ({
    authorized: deps.authorized,
    ready: deps.ready,
    books: typeof deps.getBooks === 'function' ? deps.getBooks() : deps.books,
    states: typeof deps.getStates === 'function' ? deps.getStates() : deps.states,
    businessExpenses: typeof deps.getBusinessExpenses === 'function' ? deps.getBusinessExpenses() : deps.businessExpenses,
    bankData: typeof deps.getBankData === 'function' ? deps.getBankData() : deps.bankData,
    expectedFingerprint: deps.expectedFingerprint,
  });

  // 1. Preconditions at the point of saving
  const pre = checkBookExpensePreconditions(op, env());
  if (!pre.ok) {
    op.expenseStatus = 'blocked';
    if (pre.reason === 'duplicate-receipt') {
      op.receiptStatus = 'duplicate';
      op.receiptMatches = pre.matches || [];
      op.status = 'Receipt flagged';
    } else if (pre.reason === 'locked-period') {
      op.status = 'Blocked — locked period';
    } else {
      op.status = 'Blocked';
    }
    op.summary = pre.message;
    await persist();
    return op;
  }

  // 2. Receipt step (tracked independently, before ledger commit)
  const stopped = await saveReceiptFirst({ deps, op, persist, env });
  if (stopped) return stopped;

  // 3. Atomic expense + completion record commit (where supported)
  if (!deps.supportsAtomic || typeof deps.commitAtomic !== 'function') {
    op.expenseStatus = 'blocked';
    op.status = 'Use existing form';
    op.summary = 'This book or offline session does not support atomic approval saves yet. Use the Expenses tab while reconnecting.';
    await persist();
    return op;
  }

  const expenseRecord = buildExpenseRecord(op, new Date(now()).toISOString());
  const execId = op.executionId || ('execution-' + op.operationId);
  const completionRecord = {
    id: execId,
    revision: 0,
    payload: JSON.stringify({
      ...op,
      id: execId,
      executionId: execId,
      expenseStatus: 'saved',
      atomic: true,
      status: 'Saved — verifying',
      updated: now(),
    }),
  };

  let commitResult;
  try {
    commitResult = await deps.commitAtomic({
      uid: deps.uid,
      bookId: op.bookId,
      expectedCurrency: op.bookCurrency,
      record: completionRecord,
      expense: expenseRecord,
    });
  } catch (err) {
    if (isAmbiguousSaveError(err)) {
      op.expenseStatus = 'unknown';
      op.status = 'Unknown — check before retry';
      op.checkItems = expenseUnknownChecks(op);
      op.summary = 'Connection dropped before the save finished. Check saved records before retrying.';
    } else {
      op.expenseStatus = 'failed';
      op.status = 'Failed';
      op.summary = err?.message || 'Could not save the expense.';
    }
    await persist();
    return op;
  }

  op.atomic = true;
  op.expenseStatus = 'saved';
  if (commitResult?.alreadyCommitted) {
    op.duplicatePrevented = true;
    op.summary = 'Already approved on another device — duplicate entry prevented.';
  }

  // 4. Independent read-back verification (outside the transaction)
  let verified;
  try {
    verified = await deps.verifyExpense({
      uid: deps.uid,
      bookId: op.bookId,
      operationId: op.operationId,
    });
  } catch {
    verified = null;
  }
  if (!verifiedMatchesOp(op, verified)) {
    op.expenseStatus = 'unknown';
    op.status = 'Unknown — check before retry';
    op.checkItems = expenseUnknownChecks(op);
    op.summary = 'Saved response arrived, but independent verification could not confirm the entry. Check saved records before retrying.';
    await persist();
    return op;
  }

  op.expenseStatus = 'verified';
  op.expenseId = verified.expense.id;
  op.sheetsId = expenseSheetId(op.bookId, { id: op.expenseId });
  op.verifiedAt = new Date(now()).toISOString();
  op.status = 'Verified';
  op.checkItems = [];
  await persist();

  if (typeof deps.onVerified === 'function') {
    await deps.onVerified(op.bookId, verified.expense);
  }

  // 5. Separate Sheet export step (never rolls back or duplicates the expense)
  return runSheetExportStep(op, pre.book, verified.expense, deps, now, persist);
}

/** Keeps the receipt before anything is written. Gives the job back when it has to stop here. */
async function saveReceiptFirst({ deps, op, persist, env }) {
  if (op.receiptStatus === 'pending' && typeof deps.uploadReceipt === 'function') {
    try {
      const uploaded = await deps.uploadReceipt(op);
      if (uploaded?.refs?.length) {
        op.receiptRefs = [...new Set([...op.receiptRefs, ...uploaded.refs])];
        op.receiptStatus = 'saved';
      } else if (uploaded?.status === 'unknown') {
        op.receiptStatus = 'unknown';
        op.expenseStatus = 'blocked';
        op.status = 'Unknown — check receipt';
        op.checkItems = ['Check your receipt folder or cloud storage before uploading this receipt again.'];
        op.summary = 'The receipt upload outcome could not be confirmed. Expense was not saved.';
        await persist();
        return op;
      } else {
        op.receiptStatus = 'failed';
        op.expenseStatus = 'blocked';
        op.status = 'Receipt failed';
        op.summary = uploaded?.error || 'Could not save the receipt. Expense was not saved.';
        await persist();
        return op;
      }
      await persist();
    } catch (err) {
      const unknown = isAmbiguousSaveError(err);
      op.receiptStatus = unknown ? 'unknown' : 'failed';
      op.expenseStatus = 'blocked';
      op.status = unknown ? 'Unknown — check receipt' : 'Receipt failed';
      if (unknown) {
        op.checkItems = ['Check your receipt folder or cloud storage before uploading this receipt again.'];
      }
      op.summary = err?.message || 'Could not save the receipt. Expense was not saved.';
      await persist();
      return op;
    }

    // Re-check auth, book, currency, locked period, and duplicate refs after async upload
    const postUpload = checkBookExpensePreconditions(op, env());
    if (!postUpload.ok) {
      op.expenseStatus = 'blocked';
      if (postUpload.reason === 'duplicate-receipt') {
        op.receiptStatus = 'duplicate';
        op.receiptMatches = postUpload.matches || [];
        op.status = 'Receipt flagged';
      } else {
        op.status = 'Blocked';
      }
      op.summary = postUpload.message;
      await persist();
      return op;
    }
  }
  return null;
}

async function runSheetExportStep(op, book, expense, deps, now, persist) {
  if (!deps.hasSheets || typeof deps.exportExpenseRow !== 'function') {
    op.sheetExportStatus = 'skipped';
    op.sheetExportError = '';
    op.status = 'Verified';
    await persist();
    return op;
  }
  const payload = expenseRowPayload(book, op.bookId, expense);
  op.sheetsId = payload.sheetsId;
  try {
    const out = await deps.exportExpenseRow(payload);
    if (out?.skipped) {
      op.sheetExportStatus = 'skipped';
      op.sheetExportError = '';
      op.status = 'Verified';
      op.checkItems = [];
    } else if (out?.queued) {
      // Waiting in the outbox. settleQueuedExport marks it once it has gone.
      op.sheetExportStatus = 'queued';
      op.sheetExportError = '';
      op.status = 'Verified';
      op.checkItems = [];
    } else if (out === 'unknown' || out?.status === 'unknown') {
      op.sheetExportStatus = 'unknown';
      op.sheetExportError = 'Export sent, but the Sheet reply could not be read.';
      op.status = 'Check Sheet export';
      op.checkItems = exportUnknownChecks(op);
    } else {
      op.sheetExportStatus = 'exported';
      op.sheetExportError = '';
      op.sheetExportAt = new Date(now()).toISOString();
      op.status = 'Verified';
      op.checkItems = [];
    }
  } catch (err) {
    const unknown = isAmbiguousSaveError(err);
    op.sheetExportStatus = unknown ? 'unknown' : 'failed';
    op.sheetExportError = err?.message || 'Google Sheet export failed.';
    op.status = unknown ? 'Check Sheet export' : 'Needs export retry';
    if (unknown) op.checkItems = exportUnknownChecks(op);
  }
  await persist();
  return op;
}

/**
 * Re-checks an `'unknown'` book-expense operation via independent read-back.
 * Never writes a new expense row.
 */
export async function verifyBookExpenseOp(inputOp, deps = {}) {
  if (typeof deps.authorized === 'function' && !deps.authorized()) {
    throw Error('Publisher session changed.');
  }
  const now = deps.now || (() => Date.now());
  const op = { ...inputOp, checkItems: [...(inputOp.checkItems || [])] };
  const persist = async () => {
    op.updated = now();
    if (typeof deps.persist === 'function') await deps.persist({ ...op });
  };
  let verified;
  try {
    verified = await deps.verifyExpense({
      uid: deps.uid,
      bookId: op.bookId,
      operationId: op.operationId,
    });
  } catch {
    op.expenseStatus = 'unknown';
    op.status = 'Unknown — check before retry';
    op.checkItems = expenseUnknownChecks(op);
    op.summary = 'Could not reach the server to verify. Wait until online and check again.';
    await persist();
    return op;
  }
  if (verifiedMatchesOp(op, verified)) {
    op.expenseStatus = 'verified';
    op.expenseId = verified.expense.id;
    op.sheetsId = expenseSheetId(op.bookId, { id: op.expenseId });
    op.verifiedAt = new Date(now()).toISOString();
    op.checkItems = op.sheetExportStatus === 'unknown' ? exportUnknownChecks(op) : [];
    op.status = op.sheetExportStatus === 'failed'
      ? 'Needs export retry'
      : (op.sheetExportStatus === 'unknown' ? 'Check Sheet export' : 'Verified');
    op.summary = 'Independent check confirmed this expense is saved once.';
    if (typeof deps.onVerified === 'function') await deps.onVerified(op.bookId, verified.expense);
    await persist();
    return op;
  }
  if (verified?.found === false) {
    op.expenseStatus = 'not_found';
    op.status = 'Not saved — safe to review again';
    op.checkItems = [];
    op.summary = 'Independent check found no saved expense for this action. You can review and approve it again.';
    await persist();
    return op;
  }
  op.expenseStatus = 'unknown';
  op.status = 'Unknown — check before retry';
  op.checkItems = expenseUnknownChecks(op);
  op.summary = 'Verification found mismatched or incomplete data. Check the book ledger before retrying.';
  await persist();
  return op;
}

/**
 * Moves a queued Sheet export on once the outbox has dealt with its row.
 * `row` is 'sent', 'failed' or 'pending'. Returns null when nothing changed.
 */
export function settleQueuedExport(op, row, now = Date.now()) {
  if (op?.sheetExportStatus !== 'queued') return null;
  if (row === 'sent')
    return { ...op, sheetExportStatus: 'exported', sheetExportAt: new Date(now).toISOString(), updated: now };
  if (row === 'failed')
    return {
      ...op,
      sheetExportStatus: 'failed',
      sheetExportError: 'The Google Sheet did not accept this row.',
      status: 'Needs export retry',
      updated: now,
    };
  return null;
}

/**
 * Retries ONLY the Google Sheet export step for an already-verified expense.
 * Never re-uploads receipts or re-creates the ledger expense.
 */
export async function retryBookExpenseExport(inputOp, deps = {}) {
  if (typeof deps.authorized === 'function' && !deps.authorized()) {
    throw Error('Publisher session changed.');
  }
  if (typeof deps.ready === 'function' && !deps.ready()) {
    throw Error('Wait until current records finish loading before retrying export.');
  }
  const op = { ...inputOp, checkItems: [...(inputOp.checkItems || [])] };
  if (op.expenseStatus !== 'verified') {
    throw Error('Verify the saved expense before retrying the Google Sheet export.');
  }
  if (op.sheetExportStatus === 'exported') {
    return op;
  }
  const now = deps.now || (() => Date.now());
  const persist = async () => {
    op.updated = now();
    if (typeof deps.persist === 'function') await deps.persist({ ...op });
  };
  const books = typeof deps.getBooks === 'function' ? deps.getBooks() : deps.books;
  const book = books?.[op.bookId];
  if (!book) throw Error('The target book is not loaded.');
  if (getBookCurrencyCode(book) !== op.bookCurrency) {
    throw Error('Book currency changed since approval. Check the ledger before exporting.');
  }
  let expense = null;
  if (typeof deps.verifyExpense === 'function') {
    const verified = await deps.verifyExpense({ uid: deps.uid, bookId: op.bookId, operationId: op.operationId });
    if (verifiedMatchesOp(op, verified)) expense = verified.expense;
  }
  if (!expense) {
    const states = typeof deps.getStates === 'function' ? deps.getStates() : deps.states;
    expense = (states?.[op.bookId]?.expenses || []).find(e => e && e.operationId === op.operationId) || null;
  }
  if (!expense) {
    op.expenseStatus = 'unknown';
    op.status = 'Unknown — check before retry';
    op.checkItems = expenseUnknownChecks(op);
    await persist();
    throw Error('Could not find the verified expense row. Check saved records first.');
  }
  return runSheetExportStep(op, book, expense, deps, now, persist);
}

/** UI capabilities derived from an operation's current independent phase statuses. */
export function recoveryActionsForOp(op) {
  if (!op || op.opType !== BOOK_EXPENSE_OP_TYPE) {
    return { canVerify: false, canRetryExport: false, canRetryExpense: false, checkItems: [] };
  }
  const unknownExpense = op.expenseStatus === 'unknown';
  const verified = op.expenseStatus === 'verified';
  return {
    canVerify: unknownExpense,
    canRetryExport: verified && (op.sheetExportStatus === 'failed' || op.sheetExportStatus === 'unknown'),
    canRetryExpense: op.expenseStatus === 'not_found' || op.expenseStatus === 'failed',
    checkItems: Array.isArray(op.checkItems) ? op.checkItems : [],
  };
}
