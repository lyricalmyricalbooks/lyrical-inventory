// Drawing the rows of the window and what each one still needs.
import { on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { closeM } from '../lib/modal.js';
import { fmt, setSelectCurrency } from '../lib/money.js';
import { isCurrencyCode } from '../lib/receipt-scan-checks.js';
import { normalizeReceiptDate } from './receipt-ai.js';
import {
  _batchExpenseCategories, _batchExpenseCurrencies, _batchExpenseDefaultCurrency, _batchExpenseDuplicate,
  _batchExpenseRow, batch,
} from './receipt-batch-state.js';
import { _buildDuplicateExpenseIndex } from './receipt-duplicates.js';
import { noneHtml } from '../lib/parts.js';

export function _onBatchExpenseModalClose() {
  if (batch.scanAbort) { batch.scanAbort.abort(); batch.scanAbort = null; }
}

export function closeBatchExpenseModal() {
  if (batch.scanAbort) { batch.scanAbort.abort(); batch.scanAbort = null; }
  closeM('batch-expense');
}

const BATCH_STATUS_LABEL = {
  ready: 'Not read yet',
  scanning: 'Reading…',
  scanned: 'Read',
  failed: 'Could not read',
  manual: 'Typed in'
};

function _batchExpenseStatusCell(row, ledgerIndex) {
  const dup = _batchExpenseDuplicate(row, ledgerIndex);
  const conf = Number(row.confidence);
  const bits = [`<span class="bx-status bx-status-${row.status}">${BATCH_STATUS_LABEL[row.status] || ''}</span>`];
  if (row.status === 'scanned' && Number.isFinite(conf) && conf > 0 && conf < 0.5) {
    bits.push(`<span class="bx-flag">hard to read, check the total</span>`);
  }
  if (dup === 'ledger') bits.push(`<span class="bx-flag bx-flag-warn">already in the ledger</span>`);
  if (dup === 'batch') bits.push(`<span class="bx-flag bx-flag-warn">same as a row above</span>`);
  (row.scanFlags || []).forEach((f, i) => {
    const fix = f.fix
      ? ` <button class="btn sm bx-fix" type="button" ${on.click('applyBatchScanFix', String(row.uid), i)}>${escapeHtml(f.fix.label)}</button>`
      : '';
    bits.push(`<span class="bx-flag${f.tone === 'note' ? '' : ' bx-flag-warn'}">${escapeHtml(f.text)}${fix}</span>`);
  });
  if (row.error) bits.push(`<span class="bx-flag bx-flag-bad">${escapeHtml(row.error)}</span>`);
  return bits.join('');
}

export function renderBatchExpenseRows() {
  const wrap = $('bx-rows');
  if (!wrap) return;
  const rows = batch.rows;
  wrap.closest?.('.modal')?.classList.toggle('is-bx-empty', !rows.length);

  if (!rows.length) {
    wrap.innerHTML = noneHtml({ title: 'Nothing here yet', line: 'Drop your receipts above, or add a row and type one in.' });
    _updateBatchExpenseSummary();
    return;
  }

  const cats = _batchExpenseCategories();
  const catOptions = (sel) => `<option value="">Category…</option>`
    + cats.map(c => `<option${c === sel ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
  const currencies = _batchExpenseCurrencies();
  const curOptions = (sel) => (currencies.includes(sel) ? currencies : [sel, ...currencies])
    .filter(Boolean)
    .map(c => `<option${c === sel ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
  // Built once for the whole table, not once per row — see _batchExpenseDuplicate.
  const dupIndex = batch.dest === 'business' ? _buildDuplicateExpenseIndex() : null;

  wrap.innerHTML = `
    <div class="tbl-wrap bx-tbl-wrap">
      <table class="tbl bx-tbl">
        <thead><tr>
          <th class="bx-col-check"></th>
          <th>Receipt</th><th>Date</th><th>Vendor / what it was</th><th>Category</th><th>Ref</th>
          <th class="r bx-col-amount">Amount</th><th class="bx-col-actions"></th>
        </tr></thead>
        <tbody>
        ${rows.map(r => `
          <tr data-bx-row="${r.uid}"${_batchExpenseDuplicate(r, dupIndex) ? ' class="bx-dup"' : ''}>
            <td class="bx-col-check"><input type="checkbox" data-bx-include="${r.uid}" ${r.include !== false ? 'checked' : ''} aria-label="Include this expense"></td>
            <td class="bx-cell-file">
              <div class="bx-fname" title="${escapeHtml(r.fileName || 'No receipt attached')}">${r.file ? escapeHtml(r.fileName) : '<span class="bx-nofile">No receipt</span>'}</div>
              <div class="bx-status-wrap" data-bx-status="${r.uid}">${_batchExpenseStatusCell(r, dupIndex)}</div>
            </td>
            <td><input type="date" data-bx-uid="${r.uid}" data-bx-field="date" value="${escapeHtml(r.date || '')}" aria-label="Date"></td>
            <td class="bx-cell-desc">
              <input type="text" data-bx-uid="${r.uid}" data-bx-field="vendor" value="${escapeHtml(r.vendor || '')}" placeholder="Vendor" aria-label="Vendor">
              <input type="text" data-bx-uid="${r.uid}" data-bx-field="description" value="${escapeHtml(r.description || '')}" placeholder="What it was" aria-label="Description">
            </td>
            <td><select data-bx-uid="${r.uid}" data-bx-field="category" aria-label="Category">${catOptions(r.category)}</select></td>
            <td><input type="text" data-bx-uid="${r.uid}" data-bx-field="reference" value="${escapeHtml(r.reference || '')}" placeholder="Ref" aria-label="Reference"></td>
            <td class="r bx-cell-amount">
              <select data-bx-uid="${r.uid}" data-bx-field="currency" aria-label="Currency">${curOptions(r.currency)}</select>
              <input type="number" inputmode="decimal" step="0.01" min="0" data-bx-uid="${r.uid}" data-bx-field="amount" value="${r.amount === '' ? '' : escapeHtml(String(r.amount))}" placeholder="0.00" aria-label="Amount">
            </td>
            <td class="bx-col-actions">
              ${r.file ? `<button class="btn sm" type="button" title="Read this receipt again" aria-label="Read this receipt again" ${on.click('rescanBatchExpenseRow', String(r.uid))}><span class="lead-emoji" aria-hidden="true">✨</span></button>` : ''}
              <button class="btn sm" type="button" title="Remove this row" aria-label="Remove this row" ${on.click('removeBatchExpenseRow', String(r.uid))}><span class="lead-emoji" aria-hidden="true">🗑️</span></button>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;

  wrap.querySelectorAll('[data-bx-field]').forEach(el => {
    el.addEventListener('change', () => {
      const row = _batchExpenseRow(el.getAttribute('data-bx-uid'));
      if (!row) return;
      const field = el.getAttribute('data-bx-field');
      let v = el.value;
      if (field === 'currency') v = String(v).toUpperCase();
      if (field === 'date') v = normalizeReceiptDate(v) || v;
      row[field] = v;
      // A category picked by hand always wins over a later AI read.
      if (field === 'category') row.categoryPicked = true;
      // Editing a row is how a wrongly-flagged duplicate gets cleared, and how
      // a mistyped amount creates a new one — so the flags follow every edit.
      row.error = '';
      if (row.scanFlags) row.scanFlags = row.scanFlags.filter(f => f.field !== field);
      _repaintBatchExpenseStatuses();
      _updateBatchExpenseSummary();
    });
  });
  wrap.querySelectorAll('[data-bx-include]').forEach(cb => {
    cb.addEventListener('change', () => {
      const row = _batchExpenseRow(cb.getAttribute('data-bx-include'));
      if (row) row.include = !!cb.checked;
      _repaintBatchExpenseStatuses();
      _updateBatchExpenseSummary();
    });
  });

  _updateBatchExpenseSummary();
}

/**
 * Refresh only the status/flag cells and the duplicate tint.
 * A full re-render here would throw away whatever the owner is mid-way through
 * typing in another row, which is exactly when a scan tends to land.
 */
export function _repaintBatchExpenseStatuses() {
  const dupIndex = batch.dest === 'business' ? _buildDuplicateExpenseIndex() : null;
  batch.rows.forEach(row => {
    const cell = document.querySelector(`[data-bx-status="${row.uid}"]`);
    if (cell) draw(cell, _batchExpenseStatusCell(row, dupIndex));
    const tr = document.querySelector(`[data-bx-row="${row.uid}"]`);
    if (tr) tr.classList.toggle('bx-dup', !!_batchExpenseDuplicate(row, dupIndex));
  });
}

/** Push a scanned row's values back into its inputs without redrawing the table. */
export function _paintBatchExpenseRow(row) {
  const set = (field, value) => {
    const el = document.querySelector(`[data-bx-uid="${row.uid}"][data-bx-field="${field}"]`);
    if (!el) return;
    // A <select> silently ignores a value it has no <option> for, which is how
    // an AUD receipt used to end up logged as Canadian. A real currency the
    // reader found gets its option; anything else leaves the field alone and
    // the row's own warning says so.
    if (el.tagName === 'SELECT' && !Array.from(el.options).some(o => (o.value || o.textContent).trim() === value)) {
      if (field !== 'currency' || !isCurrencyCode(value)) return;
      setSelectCurrency(el, value);
      return;
    }
    el.value = value;
  };
  set('date', row.date || '');
  set('vendor', row.vendor || '');
  set('description', row.description || '');
  set('category', row.category || '');
  set('reference', row.reference || '');
  set('currency', row.currency || '');
  set('amount', row.amount === '' ? '' : String(row.amount));
  _repaintBatchExpenseStatuses();
  _updateBatchExpenseSummary();
}

/** Selected-row count and per-currency totals, so the pile can be sanity-checked. */
export function _updateBatchExpenseSummary() {
  const el = $('bx-summary');
  const submit = $('bx-submit-btn');
  const selected = batch.rows.filter(r => r.include !== false);
  const totals = {};
  selected.forEach(r => {
    const amt = Number(r.amount) || 0;
    if (!amt) return;
    const cur = String(r.currency || '').toUpperCase() || _batchExpenseDefaultCurrency();
    totals[cur] = (totals[cur] || 0) + amt;
  });
  // Currency code spelled out: two of these share a "$", and a batch summary
  // that reads "$340.19 + $55.00" hides which pile is which.
  const parts = Object.keys(totals).sort().map(c => `${fmt(totals[c], c)} ${c}`);
  if (el) {
    el.textContent = selected.length
      ? `${selected.length} selected${parts.length ? ` · ${parts.join(' + ')}` : ''}`
      : 'Nothing selected';
  }
  if (submit) {
    submit.disabled = !selected.length || batch.busy;
    if (!batch.busy) {
      submit.textContent = selected.length
        ? `Log ${selected.length} expense${selected.length > 1 ? 's' : ''}`
        : 'Log expenses';
    }
  }
  const unscanned = batch.rows.filter(r => r.file && r.status !== 'scanned').length;
  const scanBtn = $('bx-scan-btn');
  if (scanBtn && !batch.busy) {
    scanBtn.textContent = unscanned ? `✨ AI Scan ${unscanned} receipt${unscanned > 1 ? 's' : ''}` : '✨ AI Scan';
    scanBtn.disabled = !unscanned;
  }
}

export function _batchExpenseProgress(done, total, label) {
  const wrap = $('bx-progress');
  const bar = $('bx-progress-bar');
  const text = $('bx-progress-text');
  if (!wrap) return;
  if (total <= 0) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  if (bar) bar.style.width = `${Math.round((done / total) * 100)}%`;
  if (text) text.textContent = `${label} ${done} of ${total}`;
}
