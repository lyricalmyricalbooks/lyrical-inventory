/** Dropping a receipt file on a cost, or on the Log a business expense form. */
import { BOOKS, states } from '../core/store.js';
import { dropFilesIntoInput, setDropzoneDrag } from '../lib/dropzone.js';
import {
  clearReceiptScanReview, getPendingWebcamReceipt, saveReceiptBestEffort, setPendingWebcamReceipt, warmReceiptScan,
} from './receipts.js';
import { MAX_RECEIPT_PICKS } from '../lib/receipt-picks.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { renderTaxCenter } from './taxcentre-door.js';

function tcExpenseRowDragOver(e, row) {
  e.preventDefault();
  e.stopPropagation();
  if (row) {
    row.style.outline = '2px dashed var(--os-ink)';
    row.style.background = 'rgba(232,  64,  42, 0.12)';
  }
}

function tcExpenseRowDragLeave(e, row) {
  e.preventDefault();
  e.stopPropagation();
  if (row) {
    row.style.outline = '';
    row.style.background = '';
  }
}

async function tcExpenseRowDrop(e, row, sourceType, sourceId, itemId) {
  e.preventDefault();
  e.stopPropagation();
  if (row) {
    row.style.outline = '';
    row.style.background = '';
  }

  const dropped = Array.from(e.dataTransfer?.files || []);
  if (!dropped.length) return;

  let exp = null;
  let subfolder = 'General';
  let bookTitle = '';

  if (sourceType === 'businessExpense') {
    exp = (TAX_CENTER.businessExpenses || []).find(x => String(x.id) === String(itemId));
  } else if (sourceType === 'bookExpense') {
    const s = states[sourceId];
    if (s && s.expenses) {
      exp = s.expenses.find(x => String(x.id) === String(itemId));
      if (BOOKS[sourceId]) {
        bookTitle = BOOKS[sourceId].title;
        subfolder = bookTitle.replace(/[^a-zA-Z0-9.\-_]/g, '_');
      }
    }
  }

  if (!exp) {
    showToast('⚠ Expense entry not found', 'err');
    return;
  }

  if (!Array.isArray(exp.receiptFiles)) exp.receiptFiles = exp.receipt ? [exp.receipt] : [];
  const room = Math.max(0, MAX_RECEIPT_PICKS - exp.receiptFiles.length);
  const files = dropped.slice(0, room);
  if (!files.length) {
    showToast(`This expense already has ${MAX_RECEIPT_PICKS} receipts`, 'warn');
    return;
  }

  showToast(files.length > 1 ? `Saving ${files.length} receipts…` : 'Saving receipt…', 'ok', 4000);

  const added = [];
  let anyCloud = false;
  let lastError = '';
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const meta = {
      date: exp.date,
      desc: exp.desc,
      cat: exp.cat,
      amount: exp.origAmount ?? exp.amount,
      currency: exp.origCurrency || exp.currency || 'CAD',
      ...(bookTitle ? { book: bookTitle } : {}),
      index: exp.receiptFiles.length + added.length,
    };
    const saved = await saveReceiptBestEffort(file, subfolder, meta);
    if (saved.storage === 'none' || !saved.ref) {
      if (saved.error) lastError = saved.error;
      continue;
    }
    added.push(saved.ref);
    if (saved.storage === 'cloud') anyCloud = true;
  }

  if (!added.length) {
    showToast(`⚠ ${lastError || `Could not save "${files[0].name}" — nothing was attached`}`, 'err', 5000);
    return;
  }

  const attach = () => {
    exp.receiptFiles.push(...added);
    exp.receipt = exp.receiptFiles[0] || '';
    if (anyCloud && !exp.receiptCloudAt) exp.receiptCloudAt = new Date().toISOString();
  };
  if (sourceType === 'bookExpense') {
    await changeBook(sourceId, 'Receipts added to an expense', attach).saved;
  } else {
    attach();
    if (sourceType === 'businessExpense') await saveTaxCenter();
  }

  renderTaxCenter();
  const label = files.length === 1 ? `"${files[0].name}"` : `${added.length} receipts`;
  showToast(
    anyCloud
      ? `✓ Attached ${label} — saved to the cloud until your folder is available`
      : `✓ Attached ${label} to "${exp.desc || 'Expense'}"`,
    'ok',
    anyCloud ? 5000 : undefined
  );
}

// ── LOG BUSINESS EXPENSE: RECEIPT DROPZONE ──────────────────────────────
// These target #tc-exp-file, this tab's own receipt field. They sat in main.js
// next to the project-ledger dropzone they were copied from, and followed the
// receipts out of it by proximity rather than by ownership.

// Same dropzone treatment for the Tax Center's Log Business Expense receipt
// field (#tc-exp-file). Kept separate from expFileChosen/etc above since
// that pair is wired to the plain ledger expense form's #exp-file ids.
// These three sites used to read and write `window._pendingWebcamReceipt`,
// which is a DIFFERENT property from the module-scoped `_pendingWebcamReceipt`
// that useReceiptPhoto() sets and that submitExpense/saveExpenseEdit read.
// Nothing ever wrote the window one, so the read was always falsy and the write
// cleared nothing. They now go through the accessors, which is plainly what the
// code was written to do: clearing the receipt field clears the pending capture.
function tcExpFileChosen() {
  const input = $('tc-exp-file'), chip = $('tc-exp-file-chip'), nameEl = $('tc-exp-file-name'), dz = $('tc-exp-dropzone');
  const pending = getPendingWebcamReceipt();
  const hasFile = (input && input.files && input.files.length > 0) || !!pending;
  if (nameEl && hasFile) nameEl.textContent = input?.files?.[0]?.name || pending?.name || 'receipt';
  if (chip) chip.style.display = hasFile ? 'flex' : 'none';
  if (dz) dz.style.display = hasFile ? 'none' : 'flex';
  const aiBtn = $('tc-ai-scan-btn');
  if (aiBtn) {
    aiBtn.disabled = !hasFile;
    aiBtn.title = hasFile ? 'Scan receipt with Gemini AI' : 'Select or capture a receipt first to enable AI scanning';
  }
  // The reason the button is greyed out, visible on a phone (which never shows a title tooltip).
  const aiHint = $('tc-ai-scan-hint');
  if (aiHint) aiHint.style.display = hasFile ? 'none' : '';
  // A summary of the last receipt read must never sit beside a different one.
  clearReceiptScanReview('tc-exp-scan-read');
  // Get the photo ready now, while the rest of the form is being filled in.
  if (input?.files?.[0]) warmReceiptScan(input.files[0]);
}
function tcExpFileClear(ev) {
  if (ev) ev.preventDefault();
  const input = $('tc-exp-file');
  if (input) input.value = '';
  setPendingWebcamReceipt(null);
  tcExpFileChosen();
}
function tcExpFileDragOver(ev) { setDropzoneDrag(ev, 'tc-exp-dropzone', true); }
function tcExpFileDragLeave(ev) { setDropzoneDrag(ev, 'tc-exp-dropzone', false); }
function tcExpFileDrop(ev) {
  if (dropFilesIntoInput(ev, 'tc-exp-dropzone', 'tc-exp-file')) tcExpFileChosen();
}

export {
  tcExpFileChosen, tcExpFileClear, tcExpFileDragLeave, tcExpFileDragOver, tcExpFileDrop, tcExpenseRowDragLeave,
  tcExpenseRowDragOver, tcExpenseRowDrop,
};
