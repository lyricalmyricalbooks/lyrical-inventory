// Many receipts at once: the window, adding files and rows, and the changes made to all of them.
import { isAuthor } from '../core/session.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { setDropzoneDrag } from '../lib/dropzone.js';
import { escapeHtml } from '../lib/html.js';
import { openM } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { _batchExpenseProgress, _onBatchExpenseModalClose, renderBatchExpenseRows } from './receipt-batch-rows.js';
import {
  _batchExpenseCategories, _batchExpenseDefaultCurrency, _batchExpenseDuplicate, _batchExpenseNewRow, _batchExpenseRow,
  batch, batchExpenseDestinations,
} from './receipt-batch-state.js';
import { _buildDuplicateExpenseIndex } from './receipt-duplicates.js';

export { batchExpenseDestinations } from './receipt-batch-state.js';
export { closeBatchExpenseModal, renderBatchExpenseRows } from './receipt-batch-rows.js';
export { applyBatchScanFix, scanAllBatchExpenses, rescanBatchExpenseRow } from './receipt-batch-read.js';
export { submitBatchExpenses } from './receipt-batch-save.js';

export function openBatchExpenseModal(dest) {
  // Reopening mid-run would clear the rows the running batch is still walking.
  if (batch.busy) { showToast('⚠ The batch is still working — give it a moment', 'warn'); return; }
  const options = batchExpenseDestinations();
  if (!options.length) { showToast('⚠ Pick a book first', 'warn'); return; }
  batch.dest = options.some(o => o.id === dest) ? dest : options[0].id;
  batch.rows = [];
  const fileInput = $('bx-files');
  if (fileInput) fileInput.value = '';
  if ($('bx-trip')) $('bx-trip').value = '';
  _batchExpenseProgress(0, 0, '');
  renderBatchExpenseModal();
  // Esc and a backdrop tap route through closeM, not through the Cancel
  // button, so the abort has to hang off the close event or a cancelled modal
  // would leave a scan burning API calls against rows nobody can see.
  const overlay = $('m-batch-expense');
  if (overlay) overlay.addEventListener('modal-close', _onBatchExpenseModalClose, { once: true });
  openM('batch-expense');
}

/** Destination picker, trip field and category dropdown for the chosen ledger. */
export function renderBatchExpenseModal() {
  const options = batchExpenseDestinations();
  const destWrap = $('bx-dest');
  if (destWrap) {
    // Built with DOM calls rather than an innerHTML template, because the one
    // value here that isn't ours is the book's own title. Going through
    // textContent means a title containing a quote or an angle bracket is
    // never markup at any point, instead of relying on an escape being applied
    // at every interpolation forever.
    destWrap.textContent = '';
    if (options.length < 2) {
      const one = options[0] || { label: '', sub: '' };
      const line = document.createElement('div');
      line.className = 'bx-dest-single';
      line.append('Logging to ');
      const name = document.createElement('strong');
      name.textContent = one.label;
      line.append(name, ` · ${one.sub}`);
      destWrap.append(line);
    } else {
      options.forEach(o => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bx-dest-btn' + (o.id === batch.dest ? ' active' : '');
        const label = document.createElement('span');
        label.className = 'bx-dest-label';
        label.textContent = o.label;
        const sub = document.createElement('span');
        sub.className = 'bx-dest-sub';
        sub.textContent = o.sub;
        btn.append(label, sub);
        btn.addEventListener('click', () => setBatchExpenseDest(o.id));
        destWrap.append(btn);
      });
    }
  }

  // Trips group a whole batch far more often than a single receipt — a fair,
  // a signing weekend — so it is asked once for the pile, not once per row.
  const tripWrap = $('bx-trip-wrap');
  if (tripWrap) tripWrap.style.display = batch.dest === 'business' ? '' : 'none';
  const tripList = $('bx-trip-options');
  if (tripList) {
    const trips = Array.from(new Set((TAX_CENTER.businessExpenses || []).map(e => e.trip).filter(Boolean)));
    draw(tripList, trips.map(t => `<option value="${escapeHtml(t)}"></option>`).join(''));
  }

  const bulkCat = $('bx-bulk-cat');
  if (bulkCat) {
    draw(bulkCat, `<option value="">Set category…</option>`
      + _batchExpenseCategories().map(c => `<option>${escapeHtml(c)}</option>`).join(''));
  }

  // Scanning needs a key, and an author has no Tax Centre to keep one in.
  const canScan = anyAiReady(TAX_CENTER.settings) && !isAuthor();
  const scanBtn = $('bx-scan-btn');
  if (scanBtn) scanBtn.style.display = canScan ? '' : 'none';
  const scanHint = $('bx-scan-hint');
  if (scanHint) {
    scanHint.textContent = canScan
      ? 'Reads the vendor, date, total, currency and category off every receipt you added.'
      : 'Add a Gemini or OpenRouter key in Settings › AI and receipts to read receipts automatically.';
  }

  renderBatchExpenseRows();
}

export function setBatchExpenseDest(dest) {
  if (batch.busy) { showToast('⚠ Finish the batch first', 'warn'); return; }
  if (dest === batch.dest) return;
  batch.dest = dest;
  // The two ledgers keep money in different currencies and use different
  // category lists, so re-point anything still holding the old defaults.
  const fallbackCur = _batchExpenseDefaultCurrency();
  const cats = _batchExpenseCategories();
  batch.rows.forEach(r => {
    if (!r.currency) r.currency = fallbackCur;
    if (r.category && !cats.includes(r.category)) r.category = '';
  });
  renderBatchExpenseModal();
}

function _batchExpenseAddFiles(files) {
  const added = Array.from(files || []).filter(Boolean);
  if (!added.length) return;
  added.forEach(f => batch.rows.push(_batchExpenseNewRow(f)));
  renderBatchExpenseRows();
  showToast(`Added ${added.length} receipt${added.length > 1 ? 's' : ''}`);
}

export function batchExpenseFilesChosen() {
  const input = $('bx-files');
  if (!input || !input.files) return;
  _batchExpenseAddFiles(input.files);
  // Cleared so re-picking the same file still fires `change` — the rows own
  // the File objects now, the input is only a doorway.
  input.value = '';
}

export function batchExpenseDragOver(ev) { setDropzoneDrag(ev, 'bx-dropzone', true); }

export function batchExpenseDragLeave(ev) { setDropzoneDrag(ev, 'bx-dropzone', false); }

export function batchExpenseDrop(ev) {
  setDropzoneDrag(ev, 'bx-dropzone', false);
  if (ev.dataTransfer && ev.dataTransfer.files) _batchExpenseAddFiles(ev.dataTransfer.files);
}

export function batchExpenseAddBlankRow() {
  batch.rows.push(_batchExpenseNewRow(null));
  renderBatchExpenseRows();
  const el = document.querySelector(`[data-bx-uid="${batch.rows[batch.rows.length - 1].uid}"][data-bx-field="vendor"]`);
  if (el) el.focus();
}

export function removeBatchExpenseRow(uid) {
  const row = _batchExpenseRow(uid);
  if (!row) return;
  if (row.status === 'scanning') { showToast('⚠ That receipt is still being read', 'warn'); return; }
  batch.rows = batch.rows.filter(r => r.uid !== uid);
  renderBatchExpenseRows();
}

export function toggleAllBatchExpenses(on) {
  batch.rows.forEach(r => { r.include = !!on; });
  renderBatchExpenseRows();
}

export function deselectDuplicateBatchExpenses() {
  let n = 0;
  const dupIndex = batch.dest === 'business' ? _buildDuplicateExpenseIndex() : null;
  // Snapshot first: unticking as we go changes what _batchExpenseDuplicate
  // sees for the rows after it, so a run of three copies would only lose one.
  const flagged = batch.rows.filter(r => r.include !== false && _batchExpenseDuplicate(r, dupIndex));
  flagged.forEach(r => { r.include = false; n++; });
  renderBatchExpenseRows();
  showToast(n ? `Deselected ${n} likely duplicate${n > 1 ? 's' : ''}` : 'No duplicates flagged', n ? 'ok' : 'warn');
}

/** Apply the toolbar's category (or date) to every selected row at once. */
export function applyBatchExpenseBulk(field) {
  const src = field === 'date' ? $('bx-bulk-date') : $('bx-bulk-cat');
  const value = src?.value || '';
  if (!value) { showToast(`⚠ Choose a ${field === 'date' ? 'date' : 'category'} first`, 'warn'); return; }
  let n = 0;
  batch.rows.forEach(r => {
    if (r.include === false) return;
    if (field === 'date') r.date = value;
    else { r.category = value; r.categoryPicked = true; }
    n++;
  });
  renderBatchExpenseRows();
  showToast(n ? `Applied to ${n} row${n > 1 ? 's' : ''}` : 'No rows selected', n ? 'ok' : 'warn');
}
