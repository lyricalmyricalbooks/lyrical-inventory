// What happens when a form on the assistant's pages is sent, or one of its fields changes.
// `hq` is what desk.js shares with the files beside it.
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { applyFieldCorrection } from './proposal-graph.js';
import { prepareWork } from './work.js';
import { buildBookExpenseOperation, executeBookExpenseOp } from './expense-op.js';
import { cloud } from '../data/cloud.js';
import { confirmDialog } from '../lib/modal.js';
import { normalizeGoal } from './reconcile.js';

export function changeField(hq, e) {
  if (e.target.id === 'ag-stock-book') {
    hq.edit = { ...(hq.edit || {}), bookId: e.target.value, area: 'inventory' };
    hq.stockCaseNotice = '';
    hq.report = { ...(hq.report || {}), area: 'inventory' };
    hq.draw({ preserveDrafts: false });
    return;
  }
  if (e.target.name === 'field' && e.target.form?.id === 'ag-inline-edit' && hq.inlineEdit?.mode === 'pg') {
    const g = hq.get(hq.inlineEdit.graphId);
    const it = g?.items?.find((row) => row.id === hq.inlineEdit.itemId);
    const nextField = e.target.value;
    const beforeVal = it?.after?.[nextField] ?? '';
    hq.inlineEdit = {
      ...hq.inlineEdit,
      fieldName: nextField,
      fieldLabel: nextField,
      beforeValue: beforeVal,
      value: String(beforeVal),
      expectedFieldVersion: Number(it?.fieldVersions?.[nextField] || 0),
      inputType: hq.isNumericField(nextField, beforeVal) ? 'number' : 'text',
      error: '',
    };
    hq.draw({ preserveDrafts: false });
  }
}

/** The bulk edit was sent, but the records moved on or a value was refused: shows which one, and why. */
function editRefused(hq, out, values) {
  const mismatchIdx = out.batch?.items?.findIndex(
    (v, i) => v.before !== hq.inlineEdit.items[i].before || v.bookId !== hq.inlineEdit.items[i].bookId,
  ) ?? -1;
  if (!out.ok || out.batch.items.length !== hq.inlineEdit.items.length || mismatchIdx >= 0) {
    const rejected = out.batch?.rejected?.[0] || out.rejected?.[0];
    const failIdx =
      Number.isInteger(rejected?.at) && rejected.at >= 0 && rejected.at < hq.inlineEdit.items.length
        ? rejected.at
        : mismatchIdx >= 0
          ? mismatchIdx
          : hq.inlineEdit.itemIndex;
    const reason =
      rejected?.reason ||
      out.error ||
      'Records have changed. Review the current values before proceeding.';
    hq.inlineEdit = { ...hq.intelInlineState({ ...hq.inlineEdit, values }, failIdx), error: reason };
    hq.draw({ preserveDrafts: false });
    return true;
  }
  return false;
}

/** One value of a bulk edit: steps to the next one, and after the last puts the corrected edit up for approval. */
function reviseBulkEdit(hq, fd, rawValue) {
  const liveBatch = hq.approvalMap?.get(hq.inlineEdit.batchId);
  if (!liveBatch || liveBatch.status !== 'open') {
    hq.inlineEdit = null;
    hq.error = 'This proposal is no longer open. Refresh approvals and try again.';
    hq.draw({ preserveDrafts: false });
    return;
  }
  const values = [...hq.inlineEdit.values];
  values[hq.inlineEdit.itemIndex] = rawValue;
  if (hq.inlineEdit.itemIndex + 1 < hq.inlineEdit.items.length) {
    hq.inlineEdit = hq.intelInlineState({ ...hq.inlineEdit, values }, hq.inlineEdit.itemIndex + 1);
    hq.draw({ preserveDrafts: false });
    return;
  }
  const edits = hq.inlineEdit.items.map((it, idx) => ({
    target: it.target,
    id: it.id,
    bookId: it.bookId,
    field: it.fieldName,
    value: values[idx],
  }));
  const out = runIntelTool('proposeEdits', { edits, summary: 'Revised changes' }, hq.intel.intelContext());
  if (editRefused(hq, out, values)) return;
  if (hq.approvalMap?.get(hq.inlineEdit.batchId)?.status !== 'open') {
    hq.inlineEdit = null;
    hq.error = 'This proposal is no longer open. Refresh approvals and try again.';
    hq.draw({ preserveDrafts: false });
    return;
  }
  hq.intel.stageAgentBatch(out.batch, hq.inlineEdit.agentId);
  hq.intel.dismissIntelProposal(hq.inlineEdit.batchId);
  hq.inlineEdit = null;
  hq.navigate('approvals');
  void hq.sync();
}

/** One field of a plan that waits for approval. */
async function correctPlanField(hq, fd, rawValue) {
  const g = hq.get(hq.inlineEdit.graphId);
  if (!g) throw Error('Proposal plan is no longer available.');
  const fieldName = String(fd.get('field') || hq.inlineEdit.fieldName);
  const updated = applyFieldCorrection(g, hq.inlineEdit.itemId, fieldName, rawValue, {
    expectedFieldVersion: hq.inlineEdit.expectedFieldVersion,
    ctx: { ...hq.app.context(), bankData: hq.app.bankData?.() || null },
  });
  await hq.save({ ...updated, kind: 'proposal-graph', name: updated.summary, status: 'open' });
  hq.inlineEdit = null;
  hq.draw();
  void hq.sync();
}

/** The words of a draft that waits for approval. */
async function rewriteDraft(hq, fd, rawValue) {
  const w = hq.get(hq.inlineEdit.workId);
  if (!w?.step) throw Error('Draft item is no longer available.');
  if (!rawValue.trim()) {
    hq.inlineEdit = { ...hq.inlineEdit, value: rawValue, error: 'Enter revised text before staging.' };
    hq.draw();
    return;
  }
  const [step] = prepareWork([{ ...w.step, draft: rawValue }], hq.app.context());
  await hq.save({ ...w, step });
  hq.inlineEdit = null;
  hq.draw();
  void hq.sync();
}

const INLINE_EDITS = { intel: reviseBulkEdit, pg: correctPlanField, rewrite: rewriteDraft };

async function sendInlineEdit(hq, form) {
  try {
    const fd = new FormData(form);
    const rawValue = String(fd.get('value') ?? '');
    if (hq.inlineEdit.inputType === 'number') {
      const num = Number(rawValue.trim());
      if (!rawValue.trim() || !Number.isFinite(num)) {
        hq.inlineEdit = { ...hq.inlineEdit, value: rawValue, error: 'Enter a valid number.' };
        hq.draw();
        return;
      }
    }
    await INLINE_EDITS[hq.inlineEdit.mode]?.(hq, fd, rawValue);
  } catch (err) {
    hq.inlineEdit = { ...hq.inlineEdit, error: err.message || String(err) };
    hq.draw();
  }
}

/** What the book-expense form holds, as the one operation that saves it. */
function expenseOperation(fd, { operationId, bookId, book, fileHash, hasFile }) {
  return buildBookExpenseOperation({
    operationId,
    bookId,
    book,
    expense: {
      desc: String(fd.get('desc') || '').trim(),
      cat: String(fd.get('cat') || 'Other').trim(),
      date: String(fd.get('date') || ''),
      amount: Number(fd.get('amount') || 0),
      ref: String(fd.get('ref') || '').trim(),
    },
    bankAccount: String(fd.get('bankAccount') || '').trim(),
    bankLine: String(fd.get('bankLine') || '').trim(),
    emailMsgId: String(fd.get('emailMsgId') || '').trim(),
    fileHash,
    hasFileToUpload: hasFile,
  });
}

function askToSaveExpense(op, book, fileName, supportsAtomic) {
  return confirmDialog(
    `Save this book expense to ${book.title}?` +
      (supportsAtomic ? ' The expense and its completion record save together.' : ' Atomic save is unavailable right now, so this will stop before writing.'),
    {
      title: 'Approve book expense',
      okLabel: 'Save expense',
      details: [
        ['Book', book.title],
        ['Date', op.approvedValues.date],
        ['Description', op.approvedValues.desc],
        ['Category', op.approvedValues.cat],
        ['Amount', `${op.approvedValues.amount.toFixed(2)} ${op.approvedValues.currency}`],
        ['Receipt', fileName || (op.approvedValues.emailMsgId ? 'Linked email ID' : 'None')],
      ],
    },
  );
}

async function sendExpense(hq, form) {
  try {
    const fd = new FormData(form);
    const bookId = String(fd.get('bookId') || '');
    const ctx = hq.app.context();
    const book = ctx.books[bookId];
    if (!book) throw Error('Select a loaded title.');
    const file = fd.get('receiptFile');
    const hasFile = file instanceof File && file.size > 0;
    const fileHash = hasFile ? await hq.hashFile(file) : '';
    const op = expenseOperation(fd, { operationId: hq.expenseDraft?.operationId || crypto.randomUUID(), bookId, book, fileHash, hasFile });
    const supportsAtomic = !!(
      cloud.desk?.commitBookExpense &&
      navigator.onLine &&
      hq.app.isFirestoreBook?.(bookId)
    );
    const ok = await askToSaveExpense(op, book, hasFile ? file.name : '', supportsAtomic);
    if (!ok || !hq.authorized()) return;
    const out = await executeBookExpenseOp(op, {
      ...hq.expenseDeps(hasFile ? file : null),
      supportsAtomic,
    });
    hq.expenseDraft = null;
    hq.notice = out.summary;
    hq.navigate('activity');
    void hq.sync();
  } catch (err) {
    hq.warn(err);
  }
}

async function sendGoal(hq, form) {
  try {
    const data = Object.fromEntries(new FormData(form));
    if (
      !data.bookId &&
      ['reserved', 'buffer', 'incoming', 'target', 'minimum', 'unit'].some((k) => Number(data[k]))
    )
      throw Error('Choose one title for your packing plan.');
    const g = normalizeGoal({ ...data, kind: 'goal', id: hq.edit?.id || crypto.randomUUID(), status: 'active' });
    const earlier = hq.get(g.id);
    hq.report = await hq.check(g);
    hq.edit = g;
    if (earlier) hq.offerUndo(earlier, g.id, 'Goal saved.');
    hq.navigate('approvals');
    void hq.sync();
  } catch (err) {
    hq.warn(err);
  }
}

export async function submitForm(hq, e) {
  e.preventDefault();
  if (!hq.authorized()) return;
  if (e.target.id === 'ag-inline-edit' && hq.inlineEdit) await sendInlineEdit(hq, e.target);
  else if (e.target.id === 'ag-expense') await sendExpense(hq, e.target);
  else if (e.target.id === 'ag-goal') await sendGoal(hq, e.target);
}

export async function takeFile(hq, e) {
  if (e.target.id !== 'ag-file' || !hq.authorized()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const name = String(file.name || 'upload');
    if (/\.csv$/i.test(name) || file.type === 'text/csv') {
      const text = await file.text();
      const rows = text.split(/\r?\n/).filter(Boolean).length;
      await hq.save({
        id: 'draft-' + crypto.randomUUID(),
        kind: 'work',
        name: 'CSV import draft',
        status: 'open',
        step: { area: 'bank', bookId: '', reason: `Review ${Math.max(0, rows - 1)} CSV rows from ${name}`, draft: '' },
        summary: `Uploaded ${name} (${Math.max(0, rows - 1)} rows). Open Bank Check to import.`,
      });
      hq.notice = `Saved CSV draft (${name}) in Approvals.`;
      hq.drawer.close();
      hq.navigate('approvals');
    } else {
      const ctx = hq.app.context();
      const bid = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
        ? ctx.activeBook
        : Object.keys(ctx.books)[0] || '';
      hq.inlineEdit = null;
      hq.expenseDraft = {
        operationId: crypto.randomUUID(),
        bookId: bid,
        date: ctx.today,
        desc: name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 120),
      };
      hq.notice = `Prepared book-expense draft from ${name}. Attach and approve in Approvals.`;
      hq.drawer.close();
      hq.navigate('approvals');
    }
  } catch (err) {
    hq.warn(err);
  }
}
