// Trips in the Tax Centre: one trip’s costs, its budget, its name and its file. Also one category’s costs.
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { now, on } from '../lib/actions.js';
import { toCsv } from '../lib/csv.js';
import { $ } from '../lib/dom.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, openM, promptDialog } from '../lib/modal.js';
import { fmt, getSym } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { receipts } from './receipts-door.js';
import { TC_CATEGORIES } from './tax-entries-rules.js';
import { _tcFindTripRecord, tcCloseTripDropdown } from './tax-records.js';
import { renderTaxCenter } from './taxcentre-door.js';

// Persist the ledger view (year + search + type) so a tax session survives a
// reload or PWA relaunch. Restored once, lazily, on the first Tax Center render.

// Debounced free-text search over the Master Ledger (description / ref / category / type).

// Sales-only / Expenses-only toggle for the Master Ledger.

// Year dropdown change — reset to page 1 (the inline handler used to set a stray
// global instead of the module's _tcLedgerPage) and persist the choice.
// Canonical year-filter handler. Both the Cash Flow Summary select (#tc-year)
// and the Master Ledger select (#tc-year-ledger) call this so they stay in sync
// and drive the same render. renderTaxCenter() reads #tc-year, so push the new
// value there too in case the change came from the ledger control.

// Retained for backward-compatibility (older inline handlers / persisted code
// paths may still call it). Delegates to the canonical handler using the
// current #tc-year value.

// Clear the Master Ledger search + type filter in one click. The year is left
// alone — it has its own visible dropdown and scopes the summary cards too.

// Apply the active search + type filter to the full (year-filtered) ledger array.

// A click anywhere outside a trip picker closes its dropdown (installed by
// initTaxEntries).
export function _tcCloseTripPickersOnOutsideClick(e) {
  if (!e.target.closest('.tc-trip-picker-wrapper')) {
    ['tc-exp-trip', 'tc-edit-trip-input', 'edit-exp-trip'].forEach(tcCloseTripDropdown);
  }
}

export function exportTripCSV(tripName = _tcOpenTripName) {
  const detail = window._tcTripDetail;
  if (!detail || !detail.byName || !detail.byName[tripName]) {
    showToast('⚠ Trip details not found', 'warn');
    return;
  }

  const { baseCurrency, byName } = detail;
  const { items } = byName[tripName];

  const rows = [
    ['Date', 'Description', 'Tax Category', 'Reference', 'Original Currency', 'Original Amount', `Base Amount (${baseCurrency})`, 'Receipt URL'],
    ...items.map(item => [
      item.date || '',
      item.desc || '',
      item.cat || '',
      item.ref || '',
      item.origCurrency || 'CAD',
      Number(item.origAmount || 0).toFixed(2),
      Number(item.baseAmount || 0).toFixed(2),
      item.receipt || '',
    ]),
  ];

  const safeFilename = `trip_expenses_${tripName.replace(/[^a-zA-Z0-9_\-]/g, '_')}.csv`;
  downloadCsv(toCsv(rows), safeFilename);
  showToast(`✓ Exported ${items.length} expenses to ${safeFilename}`);
}

export async function setTripBudgetPrompt(tripName = _tcOpenTripName) {
  if (!tripName) return;
  if (!TAX_CENTER.tripBudgets) TAX_CENTER.tripBudgets = {};
  const currentBudget = TAX_CENTER.tripBudgets[tripName] || '';
  const input = await promptDialog(`How much do you plan to spend on “${tripName}”, in Canadian dollars? Leave it blank for no budget.`, currentBudget, { title: 'Trip budget', okLabel: 'Save', inputType: 'number' });
  if (input === null) return;

  const val = parseFloat(input.trim());
  if (!isNaN(val) && val > 0) {
    TAX_CENTER.tripBudgets[tripName] = val;
    showToast(`✓ Budget set to ${fmt(val, TAX_CENTER.settings?.baseCurrency || 'CAD')} for ${tripName}`);
  } else {
    delete TAX_CENTER.tripBudgets[tripName];
    showToast(`✓ Budget cleared for ${tripName}`);
  }

  await saveTaxCenter();
  renderTaxCenter();
  if (_tcOpenTripName === tripName) {
    showTripDetail(tripName);
  }
}

export let _tcEditTripId = null;
export let _tcOpenTripName = null;

export function openEditTrip(itemId) {
  const exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(itemId));
  if (!exp) return;
  _tcEditTripId = itemId;
  $('tc-edit-trip-context').textContent = `${exp.desc || 'Expense'} · ${exp.date || ''}`;
  $('tc-edit-trip-input').value = exp.trip || '';
  openM('tc-edit-trip');
  setTimeout(() => $('tc-edit-trip-input').focus(), 50);
}

export function saveTripAssignment() {
  if (_tcEditTripId === null) return;
  const newTrip = ($('tc-edit-trip-input').value || '').trim();
  const exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(_tcEditTripId));
  if (!exp) return;
  exp.trip = newTrip;
  saveTaxCenter();
  closeM('tc-edit-trip');
  _tcEditTripId = null;
  renderTaxCenter();
  showToast(newTrip ? `✓ Assigned to ${newTrip}` : '✓ Removed from trip');
}

export function showTripDetail(tripName) {
  const detail = window._tcTripDetail;
  if (!detail || !detail.byName[tripName]) return;
  const { baseCurrency } = detail;
  const { items, total, count, categories } = detail.byName[tripName];
  _tcOpenTripName = tripName;

  // ⚡ Bolt Optimization: Use string comparison instead of parsing to Date for sorting "YYYY-MM-DD" formatted dates
  const sorted = items.slice().sort((a, b) => {
    const dateA = a.date || '';
    const dateB = b.date || '';
    return dateA > dateB ? 1 : dateA < dateB ? -1 : 0;
  });

  const catPills = Object.entries(categories || {}).map(([cat, amt]) => {
    return `<span style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);padding:2px 8px;border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);">${escapeHtml(cat)}: <b>-${fmt(amt, baseCurrency)}</b></span>`;
  }).join(' ');

  const rows = sorted.map(item => {
    const refCell = receipts.module()?._localReceiptCell(item) ?? '';
    const origSym = getSym(item.origCurrency || 'CAD');
    const origDisplay = `${origSym}${Number(item.origAmount || 0).toFixed(2)}`;
    return `
      <tr style="color:var(--os-text-bad);">
        <td style="font-size:13px;">${item.date || '—'}</td>
        <td style="font-size:13px;">${escapeHtml(item.desc)}</td>
        <td style="font-size:13px;">${escapeHtml(item.cat)}</td>
        <td style="font-size:13px;">${refCell}</td>
        <td class="r" style="font-size:13px;">${origDisplay}</td>
        <td class="r" style="font-weight:600;">- ${fmt(item.baseAmount, baseCurrency)}</td>
        <td style="display:flex;gap:4px;align-items:center;justify-content:flex-end;">
          <button class="btn" style="font-size:12.5px;padding:3px 8px;" ${on.click('openEditTrip', String(item.id))} title="Move to a different trip">Move</button>
          <button class="btn-icon" aria-label="Edit entry" ${on.click('openEditExpense', 'businessExpense', '', String(item.id))} title="Edit entry">✏️</button>
          <button class="btn-icon" aria-label="Delete entry" ${on.click('removeLedgerEntry', 'businessExpense', '', String(item.id))} title="Delete entry">🗑️</button>
        </td>
      </tr>`;
  }).join('');

  const rec = _tcFindTripRecord(tripName);
  const recBits = [];
  if (rec?.destination) recBits.push(`📍 ${escapeHtml(rec.destination)}`);
  if (rec?.startDate || rec?.endDate) recBits.push(`🗓 ${escapeHtml([rec.startDate, rec.endDate].filter(Boolean).join(' → '))}`);
  if (rec?.purpose) recBits.push(`🎯 ${escapeHtml(rec.purpose)}`);

  $('tc-trip-detail-title').textContent = `✈ ${tripName}`;
  draw($('tc-trip-detail-summary'), `
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div>${count} expense${count === 1 ? '' : 's'} &bull; <span style="color:var(--os-dot-bad);font-weight:bold;">Trip total: -${fmt(total, baseCurrency)}</span></div>
      ${recBits.length ? `<div style="display:flex;flex-wrap:wrap;gap:10px;font-size:13px;color:var(--os-muted);">${recBits.join('<span>·</span>')}</div>` : ''}
      ${rec?.notes ? `<div style="font-size:13px;color:var(--os-muted);font-style:italic;">${escapeHtml(rec.notes)}</div>` : ''}
      ${catPills ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${catPills}</div>` : ''}
    </div>
  `);
  draw($('tc-trip-detail-body'), rows
    || `<tr><td colspan="7" style="text-align:center;color:var(--os-muted);padding:26px 12px;font-size:13px;">
          <div style="margin-bottom:10px;">No expenses assigned to this trip yet.</div>
          <button class="btn gold" ${on.click('logExpenseForTrip')}>➕ Log the first expense</button>
        </td></tr>`);
  openM('tc-trip-detail');
}

export async function renameTripPrompt() {
  if (!_tcOpenTripName) return;
  const next = (await promptDialog('What should this trip be called?', _tcOpenTripName, { title: 'Rename trip', okLabel: 'Rename' }) || '').trim();
  if (!next || next === _tcOpenTripName) return;
  let changed = 0;
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    if ((e.trip || '') === _tcOpenTripName) { e.trip = next; changed++; }
  });
  // A declared trip can have zero expenses, so the record — not the expense
  // count — decides whether the rename actually happened.
  const rec = _tcFindTripRecord(_tcOpenTripName);
  if (rec) rec.name = next;
  if (TAX_CENTER.tripBudgets?.[_tcOpenTripName] != null) {
    TAX_CENTER.tripBudgets[next] = TAX_CENTER.tripBudgets[_tcOpenTripName];
    delete TAX_CENTER.tripBudgets[_tcOpenTripName];
  }
  if (changed === 0 && !rec) return;
  saveTaxCenter();
  closeM('tc-trip-detail');
  _tcOpenTripName = null;
  renderTaxCenter();
  showToast(`✓ Renamed trip (${changed} expense${changed === 1 ? '' : 's'})`);
}

export function showCategoryDetail(catName) {
  const detail = window._tcCategoryDetail;
  if (!detail || !detail.byName[catName]) return;
  const { baseCurrency } = detail;
  const { items, total, count, spent, rate } = detail.byName[catName];

  // ⚡ Bolt Optimization: Use string comparison instead of parsing to Date for sorting "YYYY-MM-DD" formatted dates
  const sorted = items.slice().sort((a, b) => {
    const dateA = a.date || '';
    const dateB = b.date || '';
    return dateA > dateB ? -1 : dateA < dateB ? 1 : 0;
  });

  const rows = sorted.map(item => {
    // Receipt links AND the reference number together — a ref must never
    // hide the saved receipt files.
    let displayRef = item.ref != null ? String(item.ref) : '';
    let legacyReceipt = '';
    if (displayRef && displayRef.includes('local://')) {
      const match = displayRef.match(/href="([^"]+)"/);
      if (match) legacyReceipt = match[1];
      displayRef = '';
    }
    const cell = (row) => receipts.module()?._localReceiptCell(row) ?? '';
    const links = cell(item) || (legacyReceipt ? cell({ receipt: legacyReceipt }) : '');
    const refCell = [
      links,
      displayRef ? `<span style="font-size:12.5px;color:var(--os-muted);">${displayRef}</span>` : '',
      item.invoiceNum ? `<span style="font-size:12.5px;color:var(--os-ink);">🧾 ${escapeHtml(item.invoiceNum)}</span>` : ''
    ].filter(Boolean).join('<br>');
    const origSym = getSym(item.origCurrency || 'CAD');
    const origDisplay = `${origSym}${Number(item.origAmount || 0).toFixed(2)}`;
    const moveCell = item.sourceType === 'businessExpense'
      ? `<select ${on.change('changeExpenseCategory', String(item.itemId), now('value'))} style="font-size:12.5px;padding:2px 4px;border-radius:var(--os-r-field);max-width:170px;" title="Move to another category">
          ${TC_CATEGORIES.map(c => `<option value="${escapeHtml(c)}"${c === item.cat ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>`
      : '<span style="font-size:12.5px;color:var(--os-muted);">—</span>';
    const showEdit = (item.sourceType === 'businessExpense' || item.sourceType === 'bookExpense');
    const editBtn = showEdit ? `<button class="btn-icon" aria-label="Edit entry" ${on.click('openEditExpense', String(item.sourceType), String(item.sourceId || ''), String(item.itemId))} title="Edit entry" style="margin-right:4px;">✏️</button>` : '';
    const deleteBtn = item.itemId ? `<button class="btn-icon" aria-label="Delete entry" ${on.click('removeLedgerEntry', String(item.sourceType), String(item.sourceId || ''), String(item.itemId))} title="Delete entry">🗑️</button>` : '';
    return `
      <tr style="color:var(--os-text-bad);">
        <td style="font-size:13px;white-space:nowrap;">${item.date || '—'}</td>
        <td><span class="tag amber">${escapeHtml(item.type)}</span></td>
        <td style="font-size:13px;">${escapeHtml(item.desc)}</td>
        <td style="font-size:13px;">${refCell}</td>
        <td class="r" style="font-size:13px;">${origDisplay}</td>
        <td class="r" style="font-weight:600;">- ${fmt(item.baseAmount, baseCurrency)}</td>
        <td>${moveCell}</td>
        <td class="r" style="white-space:nowrap;">${editBtn}${deleteBtn}</td>
      </tr>`;
  }).join('');

  $('tc-cat-detail-title').textContent = catName;
  // Rows below show what was spent; a limited category (Meals & Entertainment)
  // says up front that only part of it is deductible, so the header total
  // doesn't look like it disagrees with the rows.
  const limitNote = rate < 1
    ? ` · <span style="color:var(--os-muted);">Spent ${fmt(spent, baseCurrency)}, ${Math.round(rate * 100)}% deductible (CRA limit)</span>`
    : '';
  draw($('tc-cat-detail-summary'), `${count} transaction${count === 1 ? '' : 's'} · <span style="color:var(--os-text-bad);font-weight:bold;">${rate < 1 ? 'Deductible' : 'Total'}: - ${fmt(total, baseCurrency)}</span>${limitNote}`);
  draw($('tc-cat-detail-body'), rows);
  openM('tc-cat-detail');
}
