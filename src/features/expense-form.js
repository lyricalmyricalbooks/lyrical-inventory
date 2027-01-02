/** The expense form, and dropping a receipt file on it. */
import { BOOKS, states, activeBook, getState, getBook } from '../core/store.js';
import { resetCategoryAutofill } from './tax-entries.js';
import { notifyPublisherSubmission } from './sheets-bridge.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { dropFilesIntoInput, setDropzoneDrag } from '../lib/dropzone.js';
import { followableUrl } from '../lib/receipt-links.js';
import { MAX_RECEIPT_PICKS, mergeReceiptPicks, removeReceiptPick } from '../lib/receipt-picks.js';
import { receiptAdditionPayload, receiptLooksLikeImage, receiptRefName, removeExpenseReceipt } from '../lib/expense-receipts.js';
import { fmt, fmtD, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { confirmDialog, openM } from '../lib/modal.js';
import { isLocalReceipt, isOurCloudReceipt, localRefPath, receiptRefsOf, writeReceiptRefs } from '../lib/receipt-storage.js';
import { typedGst } from '../lib/receipt-gst.js';
import { storageSet } from '../data/device.js';
import { _expenseFxRate, _expenseFxRateCur, _hydrateReceiptThumbs, _receiptThumbKey } from './book-expenses.js';
import { now, on } from '../lib/actions.js';
import { warmReceiptScan } from './receipt-ai.js';
import { uploadReceiptToCloud, saveReceiptBestEffort } from './receipt-files.js';
import { clearReceiptScanReview, _runReceiptScan } from './receipt-scan.js';
import { today } from '../lib/calendar-day.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { reportClientError } from '../lib/client-errors.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { addLog } from '../lib/busy-button.js';
import { isPermissionDenied } from '../lib/permission-denied.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';
import { noneHtml } from '../lib/parts.js';

// ── RECEIPT CAPTURE ─────────────────────────────────────────────────────
// The dropzone, the email/Gmail receipt import, the AI scan and batch expense
// entry. Moved here in the step after the filing half, which is why the AI
// scanner no longer crosses the seam: the organiser calls it directly now.

// ── Receipt dropzone (expense form) — one chip per receipt + drag-and-drop.
// An expense can carry several receipts (an invoice and its packing slip, a
// two-page bill). A file input forgets its last pick each time it reopens, so
// the running list lives in _expReceiptPicks and is mirrored back into
// #exp-file, keeping `files[0]` the receipt the AI scan reads.
let _expReceiptPicks = [];

function _syncExpFileInput() {
  const input = $('exp-file');
  if (!input) return;
  try {
    const dt = new DataTransfer();
    _expReceiptPicks.forEach(f => dt.items.add(f));
    input.files = dt.files;
  } catch (_) { /* no DataTransfer: submit reads _expReceiptPicks directly */ }
}

function renderExpFileList() {
  const list = $('exp-file-list'), dz = $('exp-dropzone'), title = $('exp-dropzone-title');
  const n = _expReceiptPicks.length;
  if (list) {
    draw(list, _expReceiptPicks.map((f, i) => `<div class="dz-file">
      <div class="dz-thumb" aria-hidden="true">${/pdf/i.test(f.type || f.name) ? '📄' : '🧾'}</div>
      <div class="dz-fname" title="${escapeHtml(f.name)}">${n > 1 ? `${i + 1}. ` : ''}${escapeHtml(f.name)}</div>
      <button class="dz-remove" type="button" title="Remove this receipt" aria-label="Remove receipt ${escapeHtml(f.name)}" ${on.click('expFileClear', now('event'), i)}>×</button>
    </div>`).join(''));
  }
  if (dz) {
    dz.style.display = n >= MAX_RECEIPT_PICKS ? 'none' : 'flex';
    dz.classList.toggle('is-compact', n > 0);
  }
  if (title) title.textContent = n ? 'Add another receipt' : 'Add a receipt';
}

// Picked receipts live only in this page until the expense is logged. Closing
// or reloading the tab with some still waiting asks first, so a pile of files
// gathered from three folders isn't lost to one stray tap. Wired on the first
// pick, not at import, so the guard costs nothing on pages that never use it.
let _expUnloadGuarded = false;
function _guardUnloggedReceipts() {
  if (_expUnloadGuarded || typeof window === 'undefined') return;
  _expUnloadGuarded = true;
  window.addEventListener('beforeunload', (ev) => {
    if (!_expReceiptPicks.length) return;
    ev.preventDefault();
    ev.returnValue = '';
  });
}

function expFileChosen() {
  _guardUnloggedReceipts();
  const input = $('exp-file');
  const before = _expReceiptPicks.slice();
  const picked = input && input.files ? Array.from(input.files) : [];
  // The mirrored list comes back through `change` on some browsers; only
  // files not already in the list are new.
  const { files, overLimit } = mergeReceiptPicks(_expReceiptPicks, picked);
  _expReceiptPicks = files;
  if (overLimit) showToast(`One expense takes up to ${MAX_RECEIPT_PICKS} receipts — ${overLimit} left off`, 'warn');
  _syncExpFileInput();
  renderExpFileList();
  _expReceiptsChanged(before);
}
// A summary of the last reading must never sit beside a different set of
// receipts, and the scan reads them all, so any change to the list clears it.
function _expReceiptsChanged(before) {
  const now = _expReceiptPicks;
  if (now.length === before.length && now.every((f, i) => f === before[i])) return;
  clearReceiptScanReview('exp-scan-read');
  now.forEach(f => { if (!before.includes(f)) warmReceiptScan(f); });
}
function expFileClear(ev, index) {
  if (ev) ev.preventDefault();
  const before = _expReceiptPicks.slice();
  _expReceiptPicks = Number.isInteger(index) ? removeReceiptPick(_expReceiptPicks, index) : [];
  const input = $('exp-file');
  if (input) input.value = '';
  _syncExpFileInput();
  renderExpFileList();
  _expReceiptsChanged(before);
}
function expFileDragOver(ev) { setDropzoneDrag(ev, 'exp-dropzone', true); }
function expFileDragLeave(ev) { setDropzoneDrag(ev, 'exp-dropzone', false); }
function expFileDrop(ev) {
  if (dropFilesIntoInput(ev, 'exp-dropzone', 'exp-file')) expFileChosen();
}

// Project-ledger receipt scan. The shared runner also fills category and ref,
// which this form has but the old 3-key prompt never asked for.
async function scanProjectReceiptWithAI() {
  return _runReceiptScan({
    fileId: 'exp-file', btnId: 'exp-ai-btn',
    descId: 'exp-desc', dateId: 'exp-date', amountId: 'exp-amount',
    curId: 'exp-cur', catId: 'exp-cat', refId: 'exp-ref',
    gstId: 'exp-gst', resultId: 'exp-scan-read', dest: 'project', allFiles: true
  });
}

// ── EXPENSE FORM & LEDGER ───────────────────────────────────────────────
// The expense form and the ledger table that lists what it records. They live
// with the receipts because a receipt only exists as an attachment to one of
// these rows — keeping them apart meant a change to either could break the
// other with nothing to catch it.

// Logging now waits for the expense date's exchange rate, so a second tap
// during that wait would log the same expense twice.
let _expenseSubmitting = false;
async function submitExpense() {
  if (_expenseSubmitting) return;
  _expenseSubmitting = true;
  try { return await _submitExpenseNow(); } finally { _expenseSubmitting = false; }
}

async function _submitExpenseNow() {
  if (!activeBook) { showToast('⚠ Error: No active book selected', 'err'); return; }
  const bookId = activeBook;
  const uid = cloud.auth?.currentUser?.uid;
  const author = isAuthor();
  const publisher = window.IS_PUBLISHER;
  const desc = ($('exp-desc').value || '').trim();
  const cat = $('exp-cat').value;
  const date = $('exp-date').value || today();
  const ref = ($('exp-ref').value || '').trim();
  const book = getBook();

  const curField = $('exp-cur');
  const rawAmount = parseFloat($('exp-amount').value) || 0;
  const gst = typedGst($('exp-gst')?.value, rawAmount);
  const cur = curField ? curField.value : book.currency;
  const native = getBookCurrencyCode(book);

  function stillCurrent() {
    if (activeBook === bookId && BOOKS[bookId] && states[bookId] &&
        getBookCurrencyCode(BOOKS[bookId]) === native && uid === cloud.auth?.currentUser?.uid &&
        author === isAuthor() && publisher === window.IS_PUBLISHER) return true;
    showToast('The book or account changed. Review the expense before trying again.', 'warn');
    return false;
  }

  let amount = rawAmount;
  let currency = native;
  let fxNote = "";

  // Only a rate that belongs to the currency now selected may convert the
  // amount — the previous currency's rate can still be sitting there while a
  // new lookup is in flight, and the form can open on a remembered foreign
  // currency without ever having fetched one. In that case look it up now.
  // The rate fetched while the form was open is today's, so it only stands in
  // for an expense dated today; a back-dated one is looked up for its own date.
  let expenseFxRate = (_expenseFxRateCur === cur && date >= today()) ? _expenseFxRate : null;
  if (cur !== native && !expenseFxRate && rawAmount) {
    try { expenseFxRate = (await resolveExpenseRate(cur, date, native)) || null; } catch (_) { expenseFxRate = null; }
  }

  if (cur !== native && expenseFxRate) {
    amount = rawAmount * expenseFxRate;
    fxNote = ` (Paid ${cur} ${rawAmount.toFixed(2)})`;
  } else {
    currency = cur; // If no FX used, use the selected currency (should match native anyway)
  }

  const finalDesc = desc + fxNote;

  if (!desc) { showToast('⚠ Please enter a description', 'warn'); $('exp-desc').focus(); return; }
  if (!rawAmount) { showToast('⚠ Please enter an amount', 'warn'); $('exp-amount').focus(); return; }

  if (!stillCurrent()) return;
  const matches = () => (states[bookId].expenses || []).filter(e =>
    e.date === date &&
    [desc, finalDesc].some(label => label.toLowerCase() === String(e.desc || '').trim().toLowerCase()) &&
    Math.abs((e.origAmount ?? e.amount) - rawAmount) < 0.005
  );
  const reviewed = new Set(matches().map(e => e.id ?? e));
  if (reviewed.size) {
    const proceed = await confirmDialog(
      `An expense dated ${fmtD(date)} for "${desc}" (${fmt(rawAmount, cur)}) is already in the books.`,
      { title: 'Possible duplicate expense', okLabel: 'Log it again' }
    );
    if (!proceed || !stillCurrent()) return;
  }

  const fileInput = $('exp-file');
  // Every picked receipt is saved; the first stays in `receipt` for the screens
  // and exports that only read that field (writeReceiptRefs keeps both shapes).
  const picks = _expReceiptPicks.length
    ? _expReceiptPicks.slice()
    : (fileInput && fileInput.files ? Array.from(fileInput.files) : []);
  const receiptRefs = [];
  if (await saveReceipts({ bookId, cat, date, book, rawAmount, cur, stillCurrent, finalDesc, picks, receiptRefs })) return;

  // Store original payment info for ledger display
  const origAmount = rawAmount;
  const origCurrency = cur;

  // Calculate CAD equivalence for publisher reporting (only once, at submission time)
  // The CAD rate for the expense's own date — today's cached rate would value
  // a back-dated expense wrongly for good.
  let cadRate = 1;
  if (currency !== 'CAD') {
    try { cadRate = (await resolveExpenseRate(currency, date, 'CAD')) || null; } catch (_) { cadRate = null; }
  }
  // No CAD rate known: leave the CAD value empty (like the batch path) and flag
  // it so the Tax Centre fills it in at the expense's date's rate — never 1:1.
  const baseAmount = cadRate ? roundCents(amount * cadRate) : null;
  const newExpense = { id: Date.now(), desc: finalDesc, cat, amount, currency, origAmount, origCurrency, date, ref, fxRate: cur !== native ? expenseFxRate : null, baseAmount };
  if (!cadRate) newExpense.fxMissing = true;
  if (gst != null) newExpense.gst = gst;
  writeReceiptRefs(newExpense, receiptRefs);
  // Starts the clock the Tax Centre reads when it counts what's waiting.
  if (receiptRefs.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();

  if (!stillCurrent()) return;
  if (matches().some(e => !reviewed.has(e.id ?? e))) {
    showToast('A matching expense arrived while you were saving. Check the ledger before trying again.', 'warn', 6000);
    return;
  }
  if (author) {
    try {
      await cloud.submitActivity(bookId, 'expenses', newExpense);
      if (activeBook !== bookId || uid !== cloud.auth?.currentUser?.uid || !isAuthor()) return;
      addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)} (Submitted)`, 'ok');
      showToast('✓ Expense submitted for approval');
      notifyPublisherSubmission('Expense', newExpense, `${cat}: ${desc} — ${fmt(amount, currency)}`);
    } catch (e) {
      console.error("Submission error:", e);
      reportClientError('submit-expense-failed', e && e.message, { stack: e && e.stack });
      showToast(isPermissionDenied(e)
        ? '⚠ Permission denied — this book is not linked to your account. Nothing was submitted.'
        : '⚠ Could not submit the expense — nothing was recorded. Check your connection and try again.', 'err', 6000);
    }
  } else {
    changeBook(bookId, 'Expense added', (s) => { (s.expenses ||= []).unshift(newExpense); });
    addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)}`, 'ok');
    showToast('✓ Expense logged');
  }

  storageSet('lastExpenseCategory', cat);
  storageSet('lastExpenseCurrency', cur);

  screens.renderExpenses();
  screens.updateDash();
  $('exp-desc').value = ''; $('exp-amount').value = ''; $('exp-ref').value = ''; $('exp-date').value = today(); $('exp-gst').value = '';
  resetCategoryAutofill('exp-cat', 'exp-cat-hint');
  expFileClear();
  $('exp-desc').focus();
}

/** Keeps each receipt. True when the book or account changed meanwhile. */
async function saveReceipts({ bookId, cat, date, book, rawAmount, cur, stillCurrent, finalDesc, picks, receiptRefs }) {
  let anyCloud = false;
  let lost = 0;
  if (picks.length) {
    const submitBtn = $('submit-exp-btn');
    const oldText = submitBtn.textContent;
    submitBtn.disabled = true;
    for (let i = 0; i < picks.length; i++) {
      if (!stillCurrent()) {
        submitBtn.textContent = oldText;
        submitBtn.disabled = false;
        return true;
      }
      const file = picks[i];
      const of = picks.length > 1 ? ` ${i + 1} of ${picks.length}` : '';
      if (window.IS_PUBLISHER) {
        // Folder first, cloud as the safety net — same deal as the Tax Centre.
        // A publisher on a machine with no folder connected used to lose the
        // receipt here without a word.
        submitBtn.textContent = `Saving receipt${of}…`;
        const saved = await saveReceiptBestEffort(file, book.title, {
          date, desc: finalDesc, cat, amount: rawAmount, currency: cur, book: book.title, index: i,
        });
        if (saved.ref) receiptRefs.push(saved.ref); else lost++;
        if (saved.storage === 'cloud') anyCloud = true;
      } else {
        submitBtn.textContent = `Uploading receipt${of}…`;
        try {
          const url = await uploadReceiptToCloud(file, bookId);
          if (url) { receiptRefs.push(url); anyCloud = true; } else lost++;
        } catch (e) {
          console.error(e);
          lost++;
        }
      }
    }
    submitBtn.textContent = oldText; submitBtn.disabled = false;
    if (lost) {
      showToast(lost === picks.length
        ? `⚠ ${picks.length > 1 ? 'The receipts' : 'The receipt'} could not be saved — logging the expense without ${picks.length > 1 ? 'them' : 'it'}`
        : `⚠ ${lost} of ${picks.length} receipts could not be saved — logging the expense with the rest`, 'err', 5000);
    } else if (anyCloud && window.IS_PUBLISHER) {
      showToast('Receipt saved to the cloud — it moves to your folder when it\'s available', 'warn', 5000);
    }
  }
  return false;
}

// Save picked files as receipts for an expense already logged. Folder first
// with the cloud as the fallback for the publisher; the cloud for an artist.
async function _saveReceiptsForExpense(target, files, startIndex) {
  const book = BOOKS[activeBook] || getBook();
  const refs = [];
  let inCloud = false;
  const errors = [];
  for (let i = 0; i < files.length; i++) {
    if (window.IS_PUBLISHER && !isAuthor()) {
      const saved = await saveReceiptBestEffort(files[i], book.title, {
        date: target.date, desc: target.desc, cat: target.cat,
        amount: target.origAmount ?? target.amount, currency: target.origCurrency || target.currency,
        book: book.title, index: startIndex + i,
      });
      if (saved.ref) refs.push(saved.ref);
      else if (saved.error) errors.push(saved.error);
      if (saved.storage === 'cloud') inCloud = true;
    } else {
      try {
        const url = await uploadReceiptToCloud(files[i], activeBook);
        if (url) { refs.push(url); inCloud = true; }
      } catch (e) {
        console.error(e);
        if (e?.message) errors.push(e.message);
      }
    }
  }
  return { refs, inCloud, error: errors[0] || '' };
}

function _pickReceiptFiles() {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,.pdf';
    input.multiple = true;
    let done = false;
    const finish = (list) => {
      if (done) return;
      done = true;
      resolve(list);
    };
    input.onchange = () => finish(Array.from(input.files || []));
    input.addEventListener('cancel', () => finish([]), { once: true });
    input.click();
  });
}

// Attach one or more receipts to an expense already in the ledger. The
// publisher's go straight onto the expense; an artist's go to the publisher
// as a request, and join the expense once approved.
async function addReceiptsToExpense(id) {
  const bid = activeBook;
  const target = (getState().expenses || []).find(x => x.id === id);
  if (!target) return;
  const picked = await _pickReceiptFiles();
  const existing = receiptRefsOf(target);
  const room = Math.max(0, MAX_RECEIPT_PICKS - existing.length);
  const files = picked.slice(0, room);
  if (!files.length) return;
  const skipped = picked.length - files.length;

  const modalAddBtn = _openReceiptsExpenseId === id ? $('exp-receipts-add-btn') : null;
  const oldBtnText = modalAddBtn ? modalAddBtn.textContent : '';
  if (modalAddBtn) { modalAddBtn.disabled = true; modalAddBtn.textContent = 'Saving…'; }
  showToast(files.length > 1 ? `Saving ${files.length} receipts…` : 'Saving receipt…', 'ok', 4000);

  let added = [], inCloud = false, error = '';
  try {
    ({ refs: added, inCloud, error } = await _saveReceiptsForExpense(target, files, existing.length));
  } finally {
    if (modalAddBtn) {
      modalAddBtn.textContent = oldBtnText;
      const curExp = (states[bid]?.expenses || []).find(x => x.id === id);
      modalAddBtn.disabled = receiptRefsOf(curExp || target).length >= MAX_RECEIPT_PICKS;
    }
  }

  if (!added.length) {
    showToast(`⚠ ${error || 'The receipt could not be saved — nothing was attached'}`, 'err', 5000);
    return;
  }
  const over = skipped > 0 ? ` (${skipped} over the ${MAX_RECEIPT_PICKS}-receipt limit left off)` : '';

  if (isAuthor()) {
    const payload = receiptAdditionPayload(target, added);
    try {
      await cloud.submitActivity(bid, 'expenses', payload);
      showToast(`✓ ${added.length} receipt${added.length === 1 ? '' : 's'} sent to the publisher to add${over}`, 'ok');
      notifyPublisherSubmission('Expense receipts', payload, `${payload.desc} — ${added.length} receipt${added.length === 1 ? '' : 's'}`);
      screens.renderExpenses();
    } catch (e) {
      console.error('Receipt request failed', e);
      showToast(isPermissionDenied(e)
        ? '⚠ Permission denied — this book is not linked to your account. Nothing was sent.'
        : '⚠ The receipts were not sent — try again once you are back online.', 'err', 6000);
    }
    return;
  }

  // Re-read: the ledger may have re-rendered (or synced) while files saved.
  const exp = (states[bid]?.expenses || []).find(x => x.id === id);
  if (!exp) { showToast('⚠ That expense was removed while the receipt saved', 'warn'); return; }
  await changeBook(bid, 'Receipts added to an expense', () => {
    writeReceiptRefs(exp, [...receiptRefsOf(exp), ...added]);
    if (inCloud && added.some(isOurCloudReceipt) && !exp.receiptCloudAt) exp.receiptCloudAt = new Date().toISOString();
  }).saved;
  if (bid === activeBook) screens.renderExpenses();
  if (_openReceiptsExpenseId === id) _renderExpenseReceiptsModal();
  showToast(`✓ ${added.length} receipt${added.length === 1 ? '' : 's'} attached${over}`, 'ok');
}

// ── The receipts on one expense (publisher): see each one, add more, or take
// off one that was attached by mistake.
let _openReceiptsExpenseId = null;

function _renderExpenseReceiptsModal() {
  const body = $('exp-receipts-list'), sub = $('exp-receipts-sub'), addBtn = $('exp-receipts-add-btn');
  const exp = (getState().expenses || []).find(x => x.id === _openReceiptsExpenseId);
  if (!body) return;
  if (!exp) { draw(body, noneHtml({ title: 'This cost is no longer in your records' })); return; }
  if (sub) sub.textContent = `${exp.desc || 'Expense'} · ${fmtD(exp.date) ?? ''} · ${fmt(exp.origAmount ?? exp.amount, exp.origCurrency || exp.currency)}`;
  const refs = receiptRefsOf(exp);
  if (addBtn) addBtn.disabled = refs.length >= MAX_RECEIPT_PICKS;
  draw(body, refs.length ? refs.map((r, i) => {
    const name = receiptRefName(r);
    const open = isLocalReceipt(r)
      ? `<button type="button" class="btn sm" ${on.click('viewLocalReceipt', localRefPath(r))}>Open</button>`
      : (followableUrl(r) ? `<a class="btn sm" href="${escapeHtml(followableUrl(r))}" target="_blank" rel="noopener">Open</a>` : '');
    return `<div class="exp-receipt-item">
      <span class="exp-receipt-thumb exp-receipt-thumb--lg" data-thumb-key="${_receiptThumbKey(r)}" aria-hidden="true">${receiptLooksLikeImage(r) || isLocalReceipt(r) ? '🧾' : '📄'}</span>
      <div class="exp-receipt-name"><strong>${refs.length > 1 ? `${i + 1}. ` : ''}${escapeHtml(name)}</strong><span>${isLocalReceipt(r) ? 'In your receipts folder' : (isOurCloudReceipt(r) ? 'Saved in the cloud' : 'Linked file')}</span></div>
      <div class="exp-receipt-actions">${open}<button type="button" class="btn sm danger-btn" ${on.click('removeReceiptFromExpense', i)} aria-label="Remove receipt ${escapeHtml(name)}">Remove</button></div>
    </div>`;
  }).join('') : '<div class="exp-receipts-empty">No receipts on this expense yet.</div>');
  _hydrateReceiptThumbs(body);
}

function openExpenseReceipts(id) {
  _openReceiptsExpenseId = id;
  _renderExpenseReceiptsModal();
  openM('exp-receipts');
}

async function addReceiptsFromModal() {
  if (_openReceiptsExpenseId == null) return;
  await addReceiptsToExpense(_openReceiptsExpenseId);
}

// Unlinks only: the file itself stays in the folder or the cloud, so a receipt
// taken off by mistake is still there to attach again.
async function removeReceiptFromExpense(index) {
  const bid = activeBook;
  const exp = (states[bid]?.expenses || []).find(x => x.id === _openReceiptsExpenseId);
  if (!exp) return;
  const ref = receiptRefsOf(exp)[index];
  if (!ref) return;
  const ok = await confirmDialog(
    `Take "${receiptRefName(ref)}" off "${exp.desc}"? The file itself is kept — only its link to this expense is removed.`,
    { title: 'Remove receipt', okLabel: 'Remove', danger: true }
  );
  if (!ok) return;
  const { result, saved } = changeBook(bid, 'Receipt taken off an expense', () => ({ ok: removeExpenseReceipt(exp, ref) }));
  if (!result.ok) return;
  await saved;
  screens.renderExpenses();
  _renderExpenseReceiptsModal();
  showToast('Receipt removed from this expense', 'ok');
}

export {
  addReceiptsFromModal, addReceiptsToExpense, expFileChosen, expFileClear, expFileDragLeave, expFileDragOver,
  expFileDrop, openExpenseReceipts, removeReceiptFromExpense, scanProjectReceiptWithAI, submitExpense,
};
