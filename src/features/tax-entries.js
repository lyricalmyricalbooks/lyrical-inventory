// Tax Centre — entering and correcting the ledger: the add-expense form, the
// phone receipt snap and AI receipt scan, the edit dialogs for expenses,
// sales, author payouts and trip assignments, removing a ledger line, the trip
// and category drill-downs, the ledger search shortcuts, and the full
// tax-season CSV export.
//
// The rest of the Tax Centre screen (rendering, filtering, paging, trips,
// recurring expenses, the other exports) lives in taxcentre.js; this is the
// part that was still in src/main.js. Lifted out verbatim apart from two
// things: the three inline handlers became plain function declarations
// (main.js puts them on window), and the four listeners that used to be
// installed as main.js evaluated (outside-click for trip pickers, two
// page-load wirings, the ledger shortcuts) are now installed by
// initTaxEntries(), which main.js calls at that same point in start-up. With
// those gone, nothing here runs at module-evaluation time, which is what makes
// the main.js <-> feature import cycle safe.
//
// TAX_CENTER stays in main.js (see taxcentre.js for why) and is only mutated
// here. _editingExpense, _tcEditTripId and _tcOpenTripName are owned and
// reassigned here; receipts.js and taxcentre.js read them as live bindings.
//
// eslint's no-undef (an error, checked in CI) is what keeps the import list
// honest: an identifier that isn't imported fails the build rather than
// throwing at click time.
import { BOOK_LIST, BOOKS, defaultState, states } from '../core/store.js';
import { changeBook } from '../actions/change-book.js';
import { voidSale } from '../actions/sales-ledger.js';
import { calculateArtistEarnings } from './profit-settings.js';
import { editArtistPayout, findArtistPayout, settlePayoutRequests, undoRecordedArtistSettlement } from './dashboard.js';
import { ledgerSaleIndexForHistMirror } from '../lib/consignment.js';
import { csvCell, toCsv } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { payoutNetted } from '../lib/earnings.js';
import { canonicalExpenseCategory } from '../lib/expense-categories.js';
import { addExpenseRule, cleanExpenseRules, findExpenseRule, removeExpenseRule } from '../lib/expense-rules.js';
import { now, on, registerActions } from '../lib/actions.js';
import { dropFilesIntoInput, setDropzoneDrag } from '../lib/dropzone.js';
import { receiptRefName } from '../lib/expense-receipts.js';
import { expensesRepaidBySettlement, isOurCloudReceipt } from '../lib/receipt-storage.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM, promptDialog, refreshUnsavedMarkers } from '../lib/modal.js';
import { fmt, getBookCurrencyCode, getSym, roundCents, setSelectCurrency } from '../lib/money.js';
import { typedGst } from '../lib/receipt-gst.js';
import { followableUrl } from '../lib/receipt-links.js';
import { datedCadRate, saleCadAmounts } from '../lib/sale-fx.js';
import { receipts, saveReceiptBestEffort } from './receipts-door.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';
import { _tcFindTripRecord, tcCloseTripDropdown } from './tax-records.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache, resolveExpenseRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { isTestBookId } from '../core/test-books.js';
import { filterArtistEarningsByYear, isExpenseAwaitingRate } from '../core/financials.js';
import { openEditHist, openEditLedger } from './edit-entry.js';
import { WEBSITE_SALE_LOCKED } from '../core/website-sale.js';

// ── TAX CENTER LOGIC
const TC_CATEGORIES = [
  'Software & Subscriptions', 'Marketing & Advertising', 'Printing & Production',
  'Editorial & Proofreading', 'Illustration & Photography', 'Rights & Permissions',
  'ISBN, Barcodes & Cataloging', 'Shipping & Postage', 'Warehousing & Fulfillment',
  'Packaging Materials', 'Office Supplies', 'Home Office', 'Travel', 'Meals & Entertainment', 'Professional Services',
  'Books, Research & Reference', 'Events & Exhibitions', 'Artist Royalties',
  'Inventory Valuation Adjustment', 'Other'
];

function changeExpenseCategory(itemId, newCat) {
  const exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(itemId));
  if (!exp) return;
  if (exp.cat === newCat) return;
  exp.cat = newCat;
  saveTaxCenter();
  renderTaxCenter();
  showToast(`✓ Moved to ${newCat}`);
}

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
function _tcCloseTripPickersOnOutsideClick(e) {
  if (!e.target.closest('.tc-trip-picker-wrapper')) {
    ['tc-exp-trip', 'tc-edit-trip-input', 'edit-exp-trip'].forEach(tcCloseTripDropdown);
  }
}

function exportTripCSV(tripName = _tcOpenTripName) {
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

async function setTripBudgetPrompt(tripName = _tcOpenTripName) {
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

// Escape a value for safe interpolation into an SVG/HTML attribute or text node.

// Build a delta chip ("▲ 12% vs 2024" / "new" / "—") for a headline stat.
// `goodWhenUp` flips colour semantics for expenses (a rise is bad / red).

// Render the redesigned Cash Flow Summary card. Pulls headline figures from the
// totals renderTaxCenter already computed, derives period-over-period deltas and
// secondary KPIs via the pure cashflow helpers, and draws an inline-SVG mini
// chart. No external libraries; everything is a string built here.

// Build a responsive inline-SVG paired-bar chart (green income / red expenses)
// from the ledger. Months for a single year, years for "All Time". Returns ''
// when there is nothing to plot so the chart hides gracefully.

/**
 * Delete exactly one row, even when its key is not unique.
 *
 * History entries are never given an `id` — nothing in the app sets one — so
 * these deletes key on `num`, and `num` is not unique. A consignment sale's
 * number ends in the last four digits of the clock (see recordSale), which
 * recycle every ten seconds, and a manual sale's number is free text the owner
 * types. `filter` removed EVERY match: two sales to the same store ten seconds
 * apart, and deleting one silently deleted both — two stock reversals and two
 * revenue reversals for one intended deletion, with nothing on screen to say
 * so.
 *
 * Splicing the first match keeps the delete to the one row the owner asked
 * about. It does not make the key unique — a duplicate number still means the
 * wrong one of the two may go — but it can no longer destroy a record the
 * owner never selected.
 */
function removeOneByKey(list, id) {
  const wanted = String(id);
  const idx = list.findIndex(entry => String(entry?.id ?? entry?.num) === wanted);
  if (idx !== -1) list.splice(idx, 1);
  return idx !== -1;
}

async function removeLedgerEntry(type, bid, id) {
  if ((type === 'artistPayout' || type === 'artistDebtRecovery') && findArtistPayout(bid, id)?.settlement) {
    await undoRecordedArtistSettlement(bid, id);
    renderTaxCenter();
    return;
  }
  if (type === 'sale' && (states[bid]?.hist || []).find(h => String(h.id ?? h.num) === String(id))?.artistSettlementId) {
    showToast('Undo the author settlement before deleting this sale.', 'warn'); return;
  }
  if (type === 'bookExpense' && expensesRepaidBySettlement(states[bid]?.artistPayouts).has(String(id))) {
    showToast('Undo the author settlement that paid this expense back before deleting it.', 'warn'); return;
  }
  if (type === 'sale' && (states[bid]?.hist || []).some(h => String(h.id ?? h.num) === String(id) && h.webOrderId)) {
    showToast(WEBSITE_SALE_LOCKED, 'warn', 5000); return;
  }
  if (!(await confirmDialog('Are you sure you want to permanently delete this entry from the ledger?', { okLabel: 'Delete entry', danger: true }))) return;
  let reopenedDebt = false;

  if (type === 'businessExpense') {
    TAX_CENTER.businessExpenses = (TAX_CENTER.businessExpenses || []).filter(e => String(e.id) !== String(id));
    saveTaxCenter();
  } else if (type === 'businessIncome') {
    TAX_CENTER.businessIncome = (TAX_CENTER.businessIncome || []).filter(e => String(e.id) !== String(id));
    saveTaxCenter();
  } else if (type === 'bookExpense') {
    const s = states[bid];
    if (s && s.expenses) changeBook(bid, 'Expense deleted', () => { s.expenses = s.expenses.filter(e => String(e.id) !== String(id)); });
  } else if (type === 'artistPayout') {
    // These ledger rows are built from `artistPayouts` (the recorded payments),
    // not `artistTransfers` (cash the artist is still holding) — deleting from
    // the wrong array left the row on screen and removed an unrelated transfer.
    const s = states[bid];
    if (s && s.artistPayouts) {
      const gone = s.artistPayouts.find(p => String(p.id) === String(id));
      if (payoutNetted(gone) > 0.005) reopenedDebt = true;
      changeBook(bid, 'Author payment deleted', () => {
        removeOneByKey(s.artistPayouts, id);
        settlePayoutRequests(bid);
      });
    }
  } else if (type === 'sale') {
    const s = states[bid];
    if (s && s.hist) {
      // A live sale is reversed exactly like Void (stock, sold, revenue,
      // channel totals, Sheets row) before the row goes; an already-voided
      // one has nothing left to reverse.
      const h = s.hist.find(x => String(x.id ?? x.num) === String(id));
      changeBook(bid, 'Sale deleted', () => {
        if (h && !h.voided && !h.consignmentLink) voidSale(bid, h);
        removeOneByKey(s.hist, id);
      });
    }
  } else if (type === 'shippingIncome') {
    // Shipping income is derived from the sale's shippingPaid; clear it there.
    const s = states[bid];
    const sid = String(id).replace(/-shipping-income$/, '');
    const h = s?.hist?.find(x => String(x.id ?? x.num) === sid);
    if (h) changeBook(bid, 'Shipping income removed', () => { h.shippingPaid = 0; });
  }

  renderTaxCenter();
  showToast(reopenedDebt ? '✓ Entry removed — the debt it netted is owed again' : '✓ Entry removed from ledger');
}

let _tcEditTripId = null;
let _tcOpenTripName = null;

function openEditTrip(itemId) {
  const exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(itemId));
  if (!exp) return;
  _tcEditTripId = itemId;
  $('tc-edit-trip-context').textContent = `${exp.desc || 'Expense'} · ${exp.date || ''}`;
  $('tc-edit-trip-input').value = exp.trip || '';
  openM('tc-edit-trip');
  setTimeout(() => $('tc-edit-trip-input').focus(), 50);
}

function saveTripAssignment() {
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

let _editingExpense = null;

function renderEditExpenseReceipts() {
  const container = $('edit-exp-receipts-preview');
  const sig = $('edit-exp-receipts-sig');
  if (!container || !_editingExpense) return;
  if (sig) sig.value = JSON.stringify(_editingExpense.files);
  if (!_editingExpense.files.length) {
    draw(container, '<span style="color:var(--os-muted);font-size:12.5px;">No receipts attached</span>');
    return;
  }

  draw(container, _editingExpense.files.map((r, idx) => {
    let name = 'Receipt';
    let viewLink = '';
    if (typeof r === 'string' && r.startsWith('local://')) {
      const fn = r.replace('local://', '');
      const base = fn.split('/').pop();
      name = base;
      viewLink = `<a href="#" class="edit-exp-receipt-link" ${on.click(['$prevent'], ['viewLocalReceipt', fn])}>${escapeHtml(base)}</a>`;
    } else {
      name = receiptRefName(r) || 'Remote Receipt';
      const href = followableUrl(r);
      // Unfollowable and unescaped before: a stored value with a quote in it
      // broke out of the attribute, and one with no usable scheme rendered a
      // link that did nothing.
      viewLink = href
        ? `<a href="${escapeHtml(href)}" class="edit-exp-receipt-link" target="_blank" rel="noopener">${escapeHtml(name)}</a>`
        : `<span title="This receipt reference cannot be opened" style="color:var(--os-muted);">${escapeHtml(name)}</span>`;
    }
    return `<div class="edit-exp-receipt-row">
      <span class="edit-exp-receipt-name" title="${escapeHtml(name)}">📄 ${viewLink}</span>
      <div class="edit-exp-receipt-actions">
        <button class="btn tx sm" type="button" ${on.click('relinkEditExpenseReceipt', idx)} style="color:var(--os-ink);" title="Change or edit this receipt link">✏️ Relink</button>
        <button class="btn tx sm" type="button" ${on.click('removeEditExpenseReceipt', idx)} style="color:var(--os-text-bad);" title="Remove receipt attachment">Remove</button>
      </div>
    </div>`;
  }).join(''));
}

async function relinkEditExpenseReceipt(idx) {
  if (!_editingExpense) return;
  const currentPath = String(_editingExpense.files[idx] || '');
  // A receipt is either a path in the connected folder or a real URL, and the
  // two must not be confused. Stripping `local://` unconditionally and
  // re-adding it turned a cloud receipt into `local://https://…` — a reference
  // that resolves to nothing, so relinking a perfectly good cloud receipt
  // destroyed it.
  const isLocal = currentPath.startsWith('local://');
  const currentValue = isLocal ? currentPath.slice('local://'.length) : currentPath;

  const newPath = await promptDialog(
    isLocal
      ? `Enter the correct relative filename or path in your connected receipts folder:\n(e.g., "Business/2026-06-03_receipt.jpg" or "receipt_123.pdf")`
      : 'Enter the correct web address for this receipt, or a filename in your connected receipts folder.',
    currentValue,
    { title: 'Relink Receipt File', okLabel: 'Update Link', cancelLabel: 'Cancel' }
  );

  if (newPath !== null && newPath.trim()) {
    const entered = newPath.trim();
    // Keep whatever kind the owner actually typed: a web address stays a web
    // address, anything else is a path in the folder.
    _editingExpense.files[idx] = /^(https?:|data:|blob:)/i.test(entered)
      ? entered
      : `local://${entered.replace(/^local:\/\//, '')}`;
    renderEditExpenseReceipts();
    refreshUnsavedMarkers();
    showToast('✓ Receipt link updated — click Save changes to apply', 'ok');
  }
}

function removeEditExpenseReceipt(idx) {
  if (!_editingExpense) return;
  _editingExpense.files.splice(idx, 1);
  renderEditExpenseReceipts();
  refreshUnsavedMarkers();
}

function openEditSale(bid, itemId) {
  switchBook(bid);
  const s = states[bid];
  if (!s || !Array.isArray(s.hist)) return;
  const idx = s.hist.findIndex(h => String(h.id || h.num) === String(itemId));
  if (idx !== -1) {
    const h = s.hist[idx];
    if (h.consignmentLink) {
      const lIdx = ledgerSaleIndexForHistMirror(s, h);
      if (lIdx !== -1) {
        openEditLedger(lIdx);
        return;
      }
    }
    openEditHist(idx);
  } else {
    showToast('⚠ Sale record not found', 'err');
  }
}

// Entry point for the Tax Centre's ledger-row edit button. Artist payouts live
// on the book's dashboard, so this lands the publisher on that panel with the
// row already loaded into the payout form.
function openArtistPayoutEditor(bid, payoutId) {
  switchBook(bid);
  switchTab('dashboard');
  // switchTab repaints the dashboard, which rebuilds the payout form markup —
  // load the row afterwards or the fields would be wiped by that render.
  editArtistPayout(bid, payoutId);
}

/** The forms ask for GST/HST only once the owner has said the business is registered. */
function showGstFields(taxCenter) {
  const on = taxCenter?.gst?.registered === 'yes';
  document.querySelectorAll('.gst-field').forEach((el) => { el.hidden = !on; });
}

function openEditExpense(type, bid, id) {
  let exp = null;
  if (type === 'businessExpense') {
    exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(id));
  } else if (type === 'bookExpense') {
    const s = states[bid];
    if (s && s.expenses) {
      exp = s.expenses.find(e => String(e.id) === String(id));
    }
  }
  if (!exp) {
    showToast('⚠ Expense entry not found', 'err');
    return;
  }

  // Populate dynamic category dropdown
  const catSelect = $('edit-exp-cat');
  if (catSelect) {
    draw(catSelect, TC_CATEGORIES.map(c => `<option value="${c.replace(/"/g, '&quot;')}">${c}</option>`).join(''));
    // Fold legacy names (e.g. "Travel & Meals") so the picker preselects the current one.
    const editCat = canonicalExpenseCategory(exp.cat, 'Other');
    if (!TC_CATEGORIES.includes(editCat)) {
      catSelect.innerHTML += `<option value="${editCat.replace(/"/g, '&quot;')}">${editCat}</option>`;
    }
    catSelect.value = editCat;
  }

  _editingExpense = {
    type,
    bid,
    id,
    files: Array.isArray(exp.receiptFiles) ? [...exp.receiptFiles] : (exp.receipt ? [exp.receipt] : [])
  };

  const badge = $('edit-exp-modal-type-badge');
  if (badge) {
    badge.textContent = type === 'bookExpense'
      ? `${BOOKS[bid]?.title || 'Book'} · Book Expense`
      : 'Business Expense';
  }
  const tripGroup = $('edit-exp-trip-group');
  if (tripGroup) tripGroup.hidden = type !== 'businessExpense';

  $('edit-exp-desc').value = exp.desc || '';
  setSelectCurrency($('edit-exp-cur'), exp.origCurrency || exp.currency || 'CAD');
  $('edit-exp-amount').value = exp.amountUnknown ? '' : (exp.origAmount != null ? exp.origAmount : (exp.amount || 0));
  $('edit-exp-date').value = exp.date || today();
  $('edit-exp-gst').value = $('edit-exp-gst').defaultValue = String(exp.gst ?? ((exp.origCurrency || exp.currency || 'CAD') === 'CAD' ? exp.tax : null) ?? '');
  showGstFields(TAX_CENTER);
  $('edit-exp-trip').value = exp.trip || '';
  $('edit-exp-file').value = '';
  syncEditExpFileName();
  if ($('edit-exp-file-preview')) $('edit-exp-file-preview').textContent = '';

  renderEditExpenseReceipts();
  openM('edit-expense');
}

// The receipt picker is a button-styled label over a visually hidden file input,
// so the chosen file's name is written beside the button here.
function syncEditExpFileName() {
  const name = $('edit-exp-file-name');
  const clearBtn = $('edit-exp-file-clear');
  const files = $('edit-exp-file')?.files;
  const count = files ? files.length : 0;
  if (name) {
    name.textContent = count > 1
      ? `${count} files chosen`
      : (count === 1 ? files[0].name : 'No file chosen');
  }
  if (clearBtn) clearBtn.hidden = !count;
  refreshUnsavedMarkers();
}
function clearEditExpFile() {
  const input = $('edit-exp-file');
  if (input) input.value = '';
  receipts.module()?.setPendingWebcamReceipt(null);
  const preview = $('edit-exp-file-preview');
  if (preview) preview.textContent = '';
  syncEditExpFileName();
}
function _tcWireEditExpenseFile() {
  $('edit-exp-file')?.addEventListener('change', syncEditExpFileName);
  $('edit-exp-file-clear')?.addEventListener('click', clearEditExpFile);
  const dropGroup = $('edit-exp-file-group');
  if (dropGroup && !dropGroup.dataset.dropWired) {
    dropGroup.dataset.dropWired = '1';
    dropGroup.addEventListener('dragover', ev => setDropzoneDrag(ev, 'edit-exp-file-group', true));
    dropGroup.addEventListener('dragleave', ev => setDropzoneDrag(ev, 'edit-exp-file-group', false));
    dropGroup.addEventListener('drop', ev => {
      if (dropFilesIntoInput(ev, 'edit-exp-file-group', 'edit-exp-file')) syncEditExpFileName();
    });
  }
}

async function saveExpenseEdit() {
  if (!_editingExpense) return;
  const { type, bid, id } = _editingExpense;

  const desc = ($('edit-exp-desc').value || '').trim();
  const cat = $('edit-exp-cat').value;
  const currency = $('edit-exp-cur').value || 'CAD';
  const amount = parseFloat($('edit-exp-amount').value) || 0;
  const date = $('edit-exp-date').value || today();
  const trip = ($('edit-exp-trip').value || '').trim();
  const gstText = $('edit-exp-gst').value;
  const gst = typedGst(gstText, amount);
  // An untouched box writes nothing: the figure in it may be an emailed receipt's whole tax.
  const gstChanged = gstText !== $('edit-exp-gst').defaultValue;

  if (!desc) { showToast('⚠ Please enter a description', 'warn'); $('edit-exp-desc').focus(); return; }
  if (!amount) { showToast('⚠ Please enter an amount', 'warn'); $('edit-exp-amount').focus(); return; }
  if (gstChanged && gstText.trim() && gst == null) { showToast('⚠ The GST or HST has to be less than the amount', 'warn'); $('edit-exp-gst').focus(); return; }

  const submitBtn = $('m-edit-expense').querySelector('.modal-footer .gold');
  if (submitBtn?.disabled) return;
  const oldText = submitBtn ? submitBtn.textContent : 'Save changes';
  if (submitBtn) { submitBtn.textContent = 'Saving...'; submitBtn.disabled = true; }

  let shouldClose = false;
  try {
    const fileInput = $('edit-exp-file');
    const pickedFiles = fileInput && fileInput.files ? Array.from(fileInput.files) : [];
    const addedRefs = [];
    let anyCloud = false;
    const failedErrors = [];
    const subfolder = type === 'bookExpense' && BOOKS[bid] ? BOOKS[bid].title : 'General';
    const meta = {
      date, desc, cat, amount, currency,
      ...(type === 'bookExpense' && BOOKS[bid] ? { book: BOOKS[bid].title } : {}),
    };

    for (let i = 0; i < pickedFiles.length; i++) {
      const file = pickedFiles[i];
      const pendingCam = receipts.module()?.getPendingWebcamReceipt();
      if (pendingCam && pendingCam.name === file.name && pendingCam.size === file.size) {
        addedRefs.push(pendingCam.url);
        continue;
      }
      if (submitBtn) {
        submitBtn.textContent = pickedFiles.length > 1
          ? `Saving receipt ${i + 1} of ${pickedFiles.length}…`
          : 'Saving receipt…';
      }
      const saved = await saveReceiptBestEffort(file, subfolder.replace(/[^a-zA-Z0-9.\-_]/g, '_'), {
        ...meta,
        index: _editingExpense.files.length + addedRefs.length,
      });
      if (saved.ref) {
        addedRefs.push(saved.ref);
        if (saved.storage === 'cloud') anyCloud = true;
      } else {
        failedErrors.push(saved.error || `Could not save "${file.name}".`);
      }
    }

    if (failedErrors.length > 0) {
      if (submitBtn) { submitBtn.textContent = oldText; submitBtn.disabled = false; }
      const detail = failedErrors[0];
      const proceed = await confirmDialog(
        `${failedErrors.length > 1 ? `${failedErrors.length} receipts could not be saved` : 'The receipt could not be saved'}: ${detail}\n\nSave your other changes without ${addedRefs.length ? 'the failed receipt(s)' : 'it'}?`,
        { title: 'Receipt could not be saved', okLabel: 'Save without receipt', cancelLabel: 'Keep editing' }
      );
      if (!proceed) return;
      if (submitBtn) { submitBtn.textContent = 'Saving...'; submitBtn.disabled = true; }
    } else if (submitBtn) {
      submitBtn.textContent = 'Saving...';
    }

    if (addedRefs.length) {
      _editingExpense.files.push(...addedRefs);
    }

    // Recalculate converted CAD total at the expense's own date's rate. No rate
    // found (offline) means no CAD value yet, flagged — never a silent 1:1.
    const fxRate = await resolveExpenseRate(currency, date);
    const baseAmount = fxRate ? roundCents(amount * fxRate) : null;

    // Find and update item
    let exp = null;
    const setGst = (e) => { if (!gstChanged) return; if (gst == null) { delete e.gst; delete e.tax; } else e.gst = gst; };
    exp = await updateSavedCost({ type, bid, id, desc, cat, currency, amount, date, trip, fxRate, baseAmount, exp, setGst });

    // If active modals (trip detail, category detail) are open, re-render them too
    const tripModal = $('m-tc-trip-detail');
    const catModal = $('m-tc-cat-detail');
    if (tripModal && tripModal.style.display !== 'none' && _tcOpenTripName) {
      renderTaxCenter();
      showTripDetail(_tcOpenTripName);
    } else if (catModal && catModal.style.display !== 'none') {
      const activeCatName = $('tc-cat-detail-title').textContent;
      renderTaxCenter();
      if (activeCatName) showCategoryDetail(activeCatName);
    } else {
      renderTaxCenter();
    }

    shouldClose = true;
    closeM('edit-expense');
    showToast(
      anyCloud
        ? '✓ Expense updated — receipt saved to the cloud'
        : '✓ Expense updated successfully',
      'ok',
      anyCloud ? 5000 : undefined
    );
  } catch (e) {
    console.error('Error saving expense edit', e);
    showToast('⚠ Error saving changes', 'err');
  } finally {
    if (submitBtn) { submitBtn.textContent = oldText; submitBtn.disabled = false; }
    if (shouldClose) {
      _editingExpense = null;
      receipts.module()?.setPendingWebcamReceipt(null);
    }
  }
}

/** Puts the changes onto the cost, wherever it is kept. */
async function updateSavedCost({ type, bid, id, desc, cat, currency, amount, date, trip, fxRate, baseAmount, exp, setGst }) {
  if (type === 'businessExpense') {
    exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(id));
    if (exp) {
      exp.desc = desc;
      exp.cat = cat;
      exp.currency = currency;
      exp.origCurrency = currency;
      exp.amount = amount;
      if (exp.amountUnknown) exp.amountUnknown = false;
      exp.origAmount = amount;
      exp.fxRate = fxRate || null;
      exp.baseAmount = baseAmount;
      exp.fxMissing = !fxRate;
      exp.date = date;
      exp.trip = trip;
      setGst(exp);
      exp.receiptFiles = [..._editingExpense.files];
      exp.receipt = _editingExpense.files[0] || '';
      if (exp.receiptFiles.some(isOurCloudReceipt)) {
        if (!exp.receiptCloudAt) exp.receiptCloudAt = new Date().toISOString();
      } else {
        delete exp.receiptCloudAt;
      }
      await saveTaxCenter();
    }
  } else if (type === 'bookExpense') {
    const s = states[bid];
    if (s && s.expenses) {
      exp = s.expenses.find(e => String(e.id) === String(id));
      if (exp) await changeBook(bid, 'Expense corrected', () => {
        const prevAmount = exp.amount, prevCurrency = exp.currency;
        exp.desc = desc;
        exp.cat = cat;
        exp.currency = currency;
        exp.origCurrency = currency;
        exp.amount = amount;
        exp.origAmount = amount;
        // Offline with no cached rate: keep the saved CAD value if nothing it depends on changed, instead of blanking it.
        const sameBasis = !fxRate && exp.baseAmount != null && exp.amount === prevAmount && exp.currency === prevCurrency;
        if (!sameBasis) {
          exp.fxRate = fxRate || null;
          exp.baseAmount = baseAmount;
          exp.fxMissing = !fxRate;
        }
        exp.date = date;
        setGst(exp);
        exp.receiptFiles = [..._editingExpense.files];
        exp.receipt = _editingExpense.files[0] || '';
        if (exp.receiptFiles.some(isOurCloudReceipt)) {
          if (!exp.receiptCloudAt) exp.receiptCloudAt = new Date().toISOString();
        } else {
          delete exp.receiptCloudAt;
        }
      }).saved;
    }
  }
  return exp;
}

function showTripDetail(tripName) {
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

async function renameTripPrompt() {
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

function showCategoryDetail(catName) {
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

// Tax Center receipt scan. `keyId` lets a first-time user scan with the key
// still sitting unsaved in the Config box.
async function scanReceiptWithAI() {
  return receipts.call('_runReceiptScan', {
    fileId: 'tc-exp-file', btnId: 'tc-ai-scan-btn', keyId: 'tc-api-key',
    descId: 'tc-exp-desc', dateId: 'tc-exp-date', amountId: 'tc-exp-amount',
    curId: 'tc-exp-cur', catId: 'tc-exp-cat',
    gstId: 'tc-exp-gst', resultId: 'tc-exp-scan-read', dest: 'business'
  });
}

// Shippo label URLs can expire, so try to save a permanent copy to the local
// receipts folder. Best-effort: returns a local:// path on success, otherwise
// null so the caller keeps the original URL. May fail on CORS or no folder.

// A receipt snapped with no signal is read the moment the signal returns, as
// long as it is still the photo on the form and nothing has been typed yet —
// the scan never overwrites what the owner filled in by hand.
var _snapPendingFile = null;
function _snapReadWhenOnline(file) {
  const first = !_snapPendingFile;
  _snapPendingFile = file;
  if (!first) return;
  window.addEventListener('online', async function onBack() {
    window.removeEventListener('online', onBack);
    const pending = _snapPendingFile;
    _snapPendingFile = null;
    const attached = $('tc-exp-file')?.files?.[0];
    const untouched = !($('tc-exp-desc')?.value || '').trim() && !($('tc-exp-amount')?.value || '').trim();
    const hasKey = anyAiReady(TAX_CENTER.settings);
    if (!pending || attached !== pending || !untouched || !hasKey) return;
    showToast('📶 Back online — reading your receipt…', 'ok');
    await scanReceiptWithAI();
  });
}

// ── Snap a receipt (phones) ────────────────────────────────────────────────
// One tap from Today: the phone's own camera, then the same AI scan and
// expense form as the Tax Centre, so nothing is saved until you've checked it.
function snapReceipt() {
  $('snap-receipt-input')?.click();
}

async function snapReceiptChosen(input) {
  const file = input?.files?.[0];
  if (input) input.value = ''; // the same photo can be picked again
  if (!file) return;
  switchTab('taxcenter');
  taxCentre.call('switchTaxCenterSubTab', 'ledger');
  const fileInput = $('tc-exp-file');
  if (!fileInput) return;
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  $('tc-exp-file-group')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  if (navigator.onLine === false) {
    showToast('📷 Photo attached. No signal — it will be read as soon as you\'re back online. Keep the app open.', 'warn', 6000);
    _snapReadWhenOnline(file);
    return;
  }
  const hasKey = anyAiReady(TAX_CENTER.settings);
  if (!hasKey) {
    showToast('📷 Photo attached. To have it read automatically, add an AI key in Settings › AI and receipts.', 'warn', 6000);
    return;
  }
  await scanReceiptWithAI();
  // The scan's own message says what it read and what to check.
  $('tc-exp-desc')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/**
 * The one way a business expense enters the Tax Centre: the expense form and
 * Quick log ("spent 18 dollars on postage") both come through here. The CAD
 * value is worked out at the rate for the expense's own date; with no rate to
 * be had (offline) it is left empty and flagged, and the Tax Centre fills it in
 * the next time it's online. It used to fall back to 1:1, so US$100 went in as
 * CA$100 for good. Saves unless `save: false` (the form clears a pending note
 * first, then saves both in one write); callers repaint. Returns the entry and
 * the rate used.
 */
async function recordBusinessExpense({ desc, cat, currency = 'CAD', amount, date, receipt = '', receiptStorage = 'none', trip = '', gst = null }, { save = true } = {}) {
  date = date || today();
  const fxRate = await resolveExpenseRate(currency, date);
  const baseAmount = fxRate ? roundCents(amount * fxRate) : null;
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const entry = { id: Date.now(), desc, cat, currency, amount, fxRate: fxRate || null, baseAmount, date, ref: '', receipt, trip };
  if (!fxRate) entry.fxMissing = true;
  if (gst != null) entry.gst = gst;
  // Stamped only on the cloud path, and it is what tells the Tax Centre how
  // long this receipt has been waiting to come home.
  if (receiptStorage === 'cloud') entry.receiptCloudAt = new Date().toISOString();
  TAX_CENTER.businessExpenses.unshift(entry);
  if (save) saveTaxCenter();
  return { entry, fxRate };
}

async function submitTaxExpense() {
  const desc = ($('tc-exp-desc').value || '').trim();
  const cat = $('tc-exp-cat').value;
  const currency = $('tc-exp-cur').value || 'CAD';
  const amount = parseFloat($('tc-exp-amount').value) || 0;
  const date = $('tc-exp-date').value || today();

  if (!desc) { showToast('⚠ Please enter a description', 'warn'); $('tc-exp-desc').focus(); return; }
  if (!amount) { showToast('⚠ Please enter an amount', 'warn'); $('tc-exp-amount').focus(); return; }

  const submitBtn = $('tc-submit-exp-btn');
  if (submitBtn?.disabled) return;
  const oldText = submitBtn ? submitBtn.textContent : 'Log Business Expense';
  if (submitBtn) submitBtn.disabled = true;

  try {
    const fileInput = $('tc-exp-file');
    let receiptUrl = '';
    let receiptStorage = 'none';
    if (fileInput && fileInput.files.length > 0) {
      const file = fileInput.files[0];
      // Webcam captures are written to the local folder immediately on
      // "Use Photo", so reuse that path instead of writing the same bytes
      // a second time (which would create a duplicate file).
      const pendingCam = receipts.module()?.getPendingWebcamReceipt();
      if (pendingCam && pendingCam.name === file.name && pendingCam.size === file.size) {
        receiptUrl = pendingCam.url;
        receiptStorage = 'local';
      } else {
        if (submitBtn) submitBtn.textContent = 'Saving receipt…';
        // Folder first, cloud second. The folder is unreachable more often than
        // it looks — permission lapses on every browser restart, and a phone or
        // a borrowed laptop has no folder at all. Before this fallback the
        // expense saved and the receipt quietly went nowhere.
        const saved = await saveReceiptBestEffort(file, 'General', { date, desc, cat, amount, currency });

        receiptUrl = saved.ref;
        receiptStorage = saved.storage;

        if (receiptStorage === 'none') {
          if (submitBtn) { submitBtn.textContent = oldText; submitBtn.disabled = false; }
          const reason = saved.error ? `${saved.error}\n\n` : '';
          const proceed = await confirmDialog(
            `${reason}Log the expense without the receipt? You can attach the receipt later from the ledger.`,
            { title: 'Receipt could not be saved', okLabel: 'Log without receipt', cancelLabel: 'Cancel' }
          );
          if (!proceed) return;
          if (submitBtn) submitBtn.disabled = true;
        }
      }
    }

    if (submitBtn) submitBtn.textContent = 'Saving…';

    // Multi-currency calculation, at the rate for the expense's date. With no
    // rate to be had (offline), the expense is logged without a CAD value and
    // flagged; the Tax Centre fills it in the next time it's online. It used to
    // fall back to 1:1, so US$100 went in as CA$100 for good.
    const trip = ($('tc-exp-trip')?.value || '').trim();
    const { fxRate } = await recordBusinessExpense({ desc, cat, currency, amount, date, receipt: receiptUrl, receiptStorage, trip, gst: typedGst($('tc-exp-gst').value, amount) }, { save: false });

    // If this submit came from "Confirm & log" on a pending note, that note's
    // job is done — clear it so the reminder doesn't fire again for an expense
    // that is now actually in the ledger.
    const clearedPending = taxCentre.module()?._tcClearConfirmedPending() || null;

    saveTaxCenter();
    renderTaxCenter();
    if (!fxRate) {
      // Logged, but with no CAD value yet: say so, rather than a plain "Logged".
      showToast(`✓ Logged — no ${currency} exchange rate is available right now, so its CAD value will be filled in next time you open the Tax Centre online`, 'warn', 7000);
    } else if (receiptStorage === 'cloud') {
      // Say it plainly rather than letting a "✓ Logged" imply the receipt is
      // filed where the owner expects to find it.
      showToast('✓ Logged — receipt saved to the cloud until your folder is available', 'ok', 5000);
    } else {
      showToast(clearedPending
        ? `✓ Logged — pending note cleared${trip ? ` · ${trip}` : ''}`
        : (trip ? `✓ Logged to trip: ${trip}` : '✓ Business Expense logged'));
    }
    $('tc-exp-desc').value = ''; $('tc-exp-amount').value = ''; $('tc-exp-date').value = today(); $('tc-exp-gst').value = '';
    resetCategoryAutofill('tc-exp-cat', 'tc-exp-cat-hint');
    if ($('tc-exp-trip')) $('tc-exp-trip').value = '';
    if (fileInput) fileInput.value = '';
    if (typeof window.tcExpFileChosen === 'function') window.tcExpFileChosen();
    const filePreview = $('tc-exp-file-preview');
    if (filePreview) filePreview.textContent = '';
    receipts.module()?.setPendingWebcamReceipt(null);
  } catch (e) {
    console.error('Error logging business expense', e);
    showToast('⚠ Error logging expense', 'err');
  } finally {
    if (submitBtn) { submitBtn.textContent = oldText; submitBtn.disabled = false; }
  }
}

// addRecurring() used to live here, reading a five-field inline form. Both the
// add and the edit path now go through the shared editor sheet in
// src/features/taxcentre.js (openRecurringEditor / saveRecurringEditor), which
// is where the cadence, end-date and pause fields it never had are validated.

// Smart categorization listener
const TAX_CATEGORIES = {
  'squarespace': 'Software & Subscriptions',
  'shopify': 'Software & Subscriptions',
  'google': 'Software & Subscriptions',
  'hosting': 'Software & Subscriptions',
  'domain': 'Software & Subscriptions',
  'adobe': 'Software & Subscriptions',
  'meta': 'Marketing & Advertising',
  'facebook': 'Marketing & Advertising',
  'instagram': 'Marketing & Advertising',
  'ads': 'Marketing & Advertising',
  'mailchimp': 'Marketing & Advertising',
  'usps': 'Shipping & Postage',
  'fedex': 'Shipping & Postage',
  'ups': 'Shipping & Postage',
  'royal mail': 'Shipping & Postage',
  'post office': 'Shipping & Postage',
  'stamps': 'Shipping & Postage',
  'postage': 'Shipping & Postage',
  'paper': 'Office Supplies',
  'ink': 'Office Supplies',
  'boxes': 'Office Supplies',
  'mailers': 'Office Supplies',
  'flight': 'Travel',
  'uber': 'Travel',
  'hotel': 'Travel',
  'dinner': 'Meals & Entertainment',
  'lunch': 'Meals & Entertainment',
  'restaurant': 'Meals & Entertainment',
  'catering': 'Meals & Entertainment',
  'accountant': 'Professional Services',
  'legal': 'Professional Services',
  'lawyer': 'Professional Services',
  'printer': 'Printing & Production',
  'printing': 'Printing & Production',
  'proof': 'Editorial & Proofreading',
  'editor': 'Editorial & Proofreading',
  'copyedit': 'Editorial & Proofreading',
  'illustration': 'Illustration & Photography',
  'illustrator': 'Illustration & Photography',
  'photo': 'Illustration & Photography',
  'photographer': 'Illustration & Photography',
  'licensing': 'Rights & Permissions',
  'rights': 'Rights & Permissions',
  'permission': 'Rights & Permissions',
  'isbn': 'ISBN, Barcodes & Cataloging',
  'barcode': 'ISBN, Barcodes & Cataloging',
  'cataloging': 'ISBN, Barcodes & Cataloging',
  'warehouse': 'Warehousing & Fulfillment',
  'fulfillment': 'Warehousing & Fulfillment',
  'packaging': 'Packaging Materials',
  'bubble wrap': 'Packaging Materials',
  'research': 'Books, Research & Reference',
  'reference': 'Books, Research & Reference',
  'museum': 'Events & Exhibitions',
  'exhibition': 'Events & Exhibitions',
  'fair': 'Events & Exhibitions',
};

/**
 * The category an expense description suggests, or '' for none. A keyword
 * counts only as a whole word (a plural 's'/'es' allowed), so "ink" doesn't
 * fire inside "Drinks"; and the longest matching keyword wins, so "Uber Eats
 * lunch" is a meal, not travel — the rule categoryFromName uses.
 */
function _tcGuessCategory(text) {
  const hay = String(text || '').toLowerCase();
  let best = '';
  let bestLen = 0;
  for (const keyword in TAX_CATEGORIES) {
    if (keyword.length <= bestLen) continue;
    const word = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^a-z0-9])${word}(?:e?s)?(?![a-z0-9])`).test(hay)) {
      best = TAX_CATEGORIES[keyword];
      bestLen = keyword.length;
    }
  }
  return best;
}

/** The categories a <select> offers, as their visible names. */
function _offeredCategories(sel) {
  return Array.from(sel?.options || []).map(o => (o.value || o.textContent || '').trim());
}

/**
 * Pre-fill an expense form's category as its description is typed: the
 * owner's own sorting rules first, then (on the Tax Centre form only) the
 * built-in keyword list.
 *
 * The owner always has the last word. Once the picker is changed by anything
 * other than this listener (a tap, or a receipt scan's choice), typing stops
 * moving it until the expense is logged and the form is reset.
 */
function _wireCategoryAutofill(descId, catId, hintId, { keywords = false } = {}) {
  const descInput = document.getElementById(descId);
  const catSelect = document.getElementById(catId);
  if (!descInput || !catSelect || descInput.dataset.categoryAutofill) return;
  descInput.dataset.categoryAutofill = '1';
  const hint = document.getElementById(hintId);
  const say = text => { if (hint) { hint.textContent = text; hint.hidden = !text; } };

  catSelect.addEventListener('change', () => {
    if (catSelect.value === catSelect.dataset.autoValue) return;
    catSelect.dataset.handPicked = '1';
    say('');
  });
  descInput.addEventListener('input', (e) => {
    if (catSelect.dataset.handPicked || catSelect.dataset.scanPicked) return;
    const text = e.target.value;
    const set = cat => { catSelect.value = cat; catSelect.dataset.autoValue = catSelect.value; };
    const hit = findExpenseRule(TAX_CENTER.expenseRules, { description: text }, { allowed: _offeredCategories(catSelect) });
    if (hit) {
      set(hit.category);
      say(`Sorted by your rule for "${hit.rule.match}". You can still pick another.`);
      return;
    }
    say('');
    if (keywords) {
      const cat = _tcGuessCategory(text);
      if (cat) set(cat);
    }
  });
}

/** After an expense is logged: typing may pre-fill the category again. */
function resetCategoryAutofill(catId, hintId) {
  const catSelect = document.getElementById(catId);
  if (catSelect) { delete catSelect.dataset.handPicked; delete catSelect.dataset.autoValue; delete catSelect.dataset.scanPicked; }
  const hint = document.getElementById(hintId);
  if (hint) { hint.textContent = ''; hint.hidden = true; }
}

function _tcWireSmartCategory() {
  _wireCategoryAutofill('tc-exp-desc', 'tc-exp-cat', 'tc-exp-cat-hint', { keywords: true });
  _wireCategoryAutofill('exp-desc', 'exp-cat', 'exp-cat-hint');
}


// ── Sorting rules card ─────────────────────────────────────────────────
// Where the owner says which category a shop's expenses go under. The
// matching itself is pure and lives in src/lib/expense-rules.js; this only
// draws the list and saves changes. Handlers are registered on the first
// render, so nothing here runs at import time.
let _rulesWired = false;

/** Every category an expense form offers, "Other" last. */
function ruleCategories() {
  const all = [...new Set([..._offeredCategories($('tc-exp-cat')), ...TC_CATEGORIES])].filter(c => c && c !== 'Other');
  return [...all, 'Other'];
}

function categoryOptions(selected) {
  const cats = ruleCategories();
  // A rule saved under a category that has since been renamed keeps showing it.
  if (selected && !cats.includes(selected)) cats.unshift(selected);
  return cats.map(c => `<option${c === selected ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
}

// Saved the way every other Tax Centre change is: the rule shows at once, and
// the save reports its own trouble (offline it waits on the device and
// uploads later), so a failed upload never takes a rule off the screen.
function commitRules(rules, message) {
  TAX_CENTER.expenseRules = rules;
  renderExpenseRules();
  saveTaxCenter();
  if (message) showToast(message);
}

function addRuleFromForm() {
  const input = document.getElementById('tc-rule-match');
  const select = document.getElementById('tc-rule-cat');
  if (!input || !select) return;
  const result = addExpenseRule(TAX_CENTER.expenseRules, { match: input.value, cat: select.value });
  if (result.error) {
    showToast(`⚠ ${result.error}`, 'warn');
    input.focus();
    return;
  }
  const { rule, replaced } = result;
  commitRules(result.rules, replaced
    ? `✓ "${rule.match}" now goes under ${rule.cat} (was ${replaced})`
    : `✓ New expenses mentioning "${rule.match}" will go under ${rule.cat}`);
  input.value = '';
  input.focus();
}

async function removeRule(id) {
  const rule = cleanExpenseRules(TAX_CENTER.expenseRules).find(r => String(r.id) === String(id));
  if (!rule) return;
  const ok = await confirmDialog(
    `Stop sorting "${rule.match}" under ${rule.cat}?\n\nExpenses already logged keep their category.`,
    { title: 'Remove this rule?', okLabel: 'Remove rule', cancelLabel: 'Keep it' },
  );
  if (!ok) return;
  commitRules(removeExpenseRule(TAX_CENTER.expenseRules, id), `✓ Rule for "${rule.match}" removed`);
}

function recategorizeRule(id, cat) {
  const rules = cleanExpenseRules(TAX_CENTER.expenseRules);
  const rule = rules.find(r => String(r.id) === String(id));
  if (!rule || !cat || rule.cat === cat) return;
  const next = rules.map(r => (r === rule ? { ...r, cat, updatedAt: new Date().toISOString() } : r));
  commitRules(next, `✓ "${rule.match}" now goes under ${cat}`);
}

function _wireRulesCard() {
  if (_rulesWired) return;
  _rulesWired = true;
  registerActions({
    'rules.add': () => addRuleFromForm(),
    'rules.remove': el => removeRule(el.dataset.id),
    'rules.recat': el => recategorizeRule(el.dataset.id, el.value),
  });
  // Enter in the text box adds the rule, the same as the button.
  document.getElementById('tc-rule-match')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addRuleFromForm(); }
  });
}

/** Draw the card's add form options and its list of rules. */
function renderExpenseRules() {
  const list = document.getElementById('tc-rules-list');
  if (!list) return;
  _wireRulesCard();

  const select = document.getElementById('tc-rule-cat');
  if (select && !select.options.length) draw(select, categoryOptions('Software & Subscriptions'));

  const rules = cleanExpenseRules(TAX_CENTER.expenseRules);
  if (!rules.length) {
    draw(list, '<div class="empty-state" style="padding:1rem;">No rules yet. Try one for a shop you buy from often, like "Canva" under Software &amp; Subscriptions.</div>');
    return;
  }
  const rows = [...rules]
    .sort((a, b) => a.match.localeCompare(b.match, undefined, { sensitivity: 'base' }))
    .map(r => {
      const id = escapeHtml(String(r.id));
      const name = escapeHtml(r.match);
      return `<li class="tc-rule-row">
        <span class="tc-rule-name">${name}</span>
        <select class="tc-rule-row-cat" aria-label="Category for ${name}" data-on-change="rules.recat" data-id="${id}">${categoryOptions(r.cat)}</select>
        <button type="button" class="btn danger-btn sm" data-action="rules.remove" data-id="${id}" aria-label="Remove the rule for ${name}">Remove</button>
      </li>`;
    }).join('');
  draw(list, `<ul class="tc-rules" aria-label="Your sorting rules">${rows}</ul>`);
}

// ── Tax Centre keyboard shortcuts ──────────────────────────────────────
// /      → focus Tax Centre ledger search input
// Escape → clear and blur Tax Centre ledger search
function _tcKeyboardShortcuts(e) {
  const tcPanel = $('tab-taxcentre');
  if (!tcPanel || tcPanel.style.display === 'none') return;
  const tag = (document.activeElement || {}).tagName || '';
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const inModal = document.activeElement && document.activeElement.closest('.modal, .overlay');

  const ledgerSearch = $('tc-ledger-search');
  if (e.key === '/' && !inInput && !inModal && ledgerSearch) {
    e.preventDefault();
    ledgerSearch.focus();
    ledgerSearch.select();
    return;
  }
  if (e.key === 'Escape' && !inModal && ledgerSearch && document.activeElement === ledgerSearch) {
    e.preventDefault();
    ledgerSearch.value = '';
    if (typeof window.tcLedgerSearchInput === 'function') window.tcLedgerSearchInput('');
    ledgerSearch.blur();
  }
}

// ── TAX SEASON EXPORT ──
function downloadFullTaxSeasonExport() {
  const yearSelect = document.getElementById('tc-year');
  const year = yearSelect ? yearSelect.value : 'all';
  const isAllTime = (year === 'all');

  const csv = ['Lyricalmyrical Tax Season Export\n'];
  csv.push('Generated on: ' + today() + '\n');
  csv.push('Tax Year: ' + (isAllTime ? 'All Time' : year) + '\n\n');

  const esc = csvCell;
  // Track books exported with no saved CAD rate (fell back to 1.0 — a silently
  // wrong tax figure). Keyed by book id so a book is listed at most once.
  const rateWarnings = new Map();
  // Foreign expenses still waiting for a CAD value count 0 here (never 1:1);
  // each is counted once in the notice so the totals aren't mistaken for final.
  const waitingExpenses = new Set();
  const getAmt = (e) => {
    if (isExpenseAwaitingRate(e)) { waitingExpenses.add(e); return 0; }
    return parseFloat(e.baseAmount || e.amountCAD || e.amount || 0);
  };
  const flagRateIfMissing = (book, cur, rateMissing, hasAmount) => {
    if (hasAmount && cur && cur !== 'CAD' && rateMissing) rateWarnings.set(book.id, { title: book.title, cur });
  };

  // Section 1: Revenue by Book
  csv.push('--- REVENUE BY BOOK ---\n');
  csv.push('Book Title,Gross Revenue (CAD; incl. customer shipping),Net Revenue (after COGS & Royalty),Total Units Sold\n');

  addRevenueByBook({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing });

  // Section 2: All Expenses & Payouts
  csv.push('\n--- ALL EXPENSES & PAYOUTS ---\n');
  // The last column marks a book expense an author settlement already paid
  // back, so an accountant doesn't count the cost and the repayment twice.
  csv.push('Date,Book/Entity,Category,Description,Amount (CAD),Receipt Link,Paid back in author settlement\n');

  // 2a. Book-level expenses & payouts
  addBookExpenses({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing });

  // 2b. Include Tax Center business expenses (General Publisher Expenses)
  const ledger = TAX_CENTER.businessExpenses || [];
  ledger.filter(l => {
    if (l.voided) return false;
    if (isAllTime) return true;
    return l.date && l.date.startsWith(year);
  }).forEach(l => {
    csv.push(`${l.date},"Publisher (General)",${esc(l.cat)},${esc(l.desc)},${getAmt(l).toFixed(2)},${esc(l.receipt)},""\n`);
  });

  // Actual settlement transfers are separate from royalty credits and sales.
  addSettlementCash({ year, isAllTime, csv, esc });

  // Section 3: FX rate warnings — surface any book exported at 1.0 because no
  // CAD rate was saved, so a wrong tax figure can't slip through unnoticed.
  if (rateWarnings.size) {
    csv.push('\n--- ⚠ FX RATE WARNINGS ---\n');
    csv.push(`${esc('No saved CAD exchange rate for these books — their amounts above were exported UNCONVERTED (rate 1.0) and are NOT correct. Refresh FX rates (POS cart → Rates), then re-export.')}\n`);
    csv.push('Book Title,Currency,Rate Used\n');
    rateWarnings.forEach(w => { csv.push(`${esc(w.title)},${esc(w.cur)},1.00\n`); });
  }

  if (waitingExpenses.size) {
    const n = waitingExpenses.size;
    csv.push('\n--- ⚠ EXPENSES WAITING FOR AN EXCHANGE RATE ---\n');
    csv.push(`${esc(`${n} expense${n === 1 ? ' is' : 's are'} still waiting for an exchange rate — counted as 0.00 CAD above, so the expense totals are NOT final. Open the Tax Centre while online to fill them in, then re-export.`)}\n`);
  }

  downloadCsv('﻿' + csv.join(''), `Lyrical_Tax_Season_${isAllTime ? 'AllTime' : year}_Export.csv`);

  if (waitingExpenses.size) {
    const n = waitingExpenses.size;
    showToast(`⚠ ${n} expense${n === 1 ? ' is' : 's are'} still waiting for an exchange rate — totals not final.`, 'warn', 7000);
  }
  if (rateWarnings.size) {
    const names = Array.from(rateWarnings.values()).map(w => `${w.title} (${w.cur})`).join(', ');
    showToast(`⚠ Exported, but ${rateWarnings.size} book${rateWarnings.size === 1 ? '' : 's'} had no CAD rate — shown unconverted: ${names}. Refresh FX rates and re-export.`, 'warn', 7000);
  }
}

/** What each book brought in. */
function addRevenueByBook({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing }) {
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    // Sales are recorded in the book's native currency. Each is converted to
    // CAD at its own date's rate, and customer shipping (already CAD, never
    // converted) is added, exactly as the Tax Centre's gross sales are
    // (lib/sale-fx.js), so the two figures agree for the same year.
    const cur = getBookCurrencyCode(book);
    // Royalty is a running total with no single date, so it stays at today's rate.
    const rawRate = cur === 'CAD' ? 1 : _fxRateCache[`${cur}_CAD`];
    const hRate = rawRate || 1;

    // ⚡ Bolt Optimization: Loop Fusion - Compute sold and revenue in a single pass without intermediate array allocation
    let sold = 0;
    let revenueCAD = 0;
    let saleRateMissing = false;
    for (let i = 0; i < s.hist.length; i++) {
      const h = s.hist[i];
      if (h.voided) continue;
      if (h.artistPending) continue; // not in the Tax Centre's gross sales either
      if (!isAllTime && (!h.date || !h.date.startsWith(year))) continue;
      const fx = saleCadAmounts(h, cur, _fxRateCache);
      revenueCAD = roundCents(revenueCAD + fx.merchandiseCad + fx.shippingCad);
      if (fx.missing && fx.merchandise > 0) saleRateMissing = true;
      if (!h.gratuity) sold += (Number(h.qty) || 0);
    }

    // ⚡ Bolt Optimization: Loop Fusion - Compute expTotal in a single pass without intermediate array allocation
    let expTotal = 0;
    const expenses = s.expenses || [];
    for (let i = 0; i < expenses.length; i++) {
      const e = expenses[i];
      if (e.voided) continue;
      if (!isAllTime && (!e.date || !e.date.startsWith(year))) continue;
      expTotal += getAmt(e);
    }

    // Royalty
    let shares = 0;
    if (isAllTime) {
      /** @type {any} */
      const earn = calculateArtistEarnings(book.id);
      shares = (earn && typeof earn === 'object') ? (earn.totalArtistEarned || 0) : (earn || 0);
    } else {
      shares = filterArtistEarningsByYear(book.id, parseInt(year));
    }

    // expTotal is already CAD (uses each expense's stored baseAmount); convert
    // the native-currency royalty before subtracting so net is all-CAD.
    const sharesCAD = shares * hRate;
    const net = revenueCAD - expTotal - sharesCAD;
    flagRateIfMissing(book, cur, saleRateMissing, true);
    flagRateIfMissing(book, cur, !rawRate, shares > 0);
    csv.push(`${esc(book.title)},${revenueCAD.toFixed(2)},${net.toFixed(2)},${sold}\n`);
  });
}

/** Each book's costs, and what its author was paid. */
function addBookExpenses({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing }) {
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    const cur = getBookCurrencyCode(book);
    const repaid = expensesRepaidBySettlement(s.artistPayouts);

    // Book Expenses
    (s.expenses || []).filter(e => {
      if (e.voided) return false;
      if (isAllTime) return true;
      return e.date && e.date.startsWith(year);
    }).forEach(e => {
      const repaidOn = repaid.get(String(e.id))?.date || '';
      csv.push(`${e.date},${esc(book.title)},${esc(e.cat)},${esc(e.desc)},${getAmt(e).toFixed(2)},${esc(e.receipt)},${esc(repaidOn)}\n`);
    });

    // Artist Payouts — the payments actually recorded against the book.
    //
    // This used to export `artistTransfers`, which is cash the artist has
    // COLLECTED and is still holding, not money the publisher paid out. Those
    // rows are also deleted when a transfer is settled, so the export both
    // named the wrong figure and lost it as soon as it was reconciled.
    (s.artistPayouts || []).filter(p => {
      if (p.voided) return false;
      if (isAllTime) return true;
      return p.date && p.date.startsWith(year);
    }).forEach(p => {
      // `amount` is in the book's native currency — convert to CAD to match the
      // column header, at the payout's own date's rate as the Tax Centre does.
      // A forgiven cut ("artist keeps all") left the business with the share.
      const forgiven = Number(p.forgivenCut) || 0;
      const payoutRaw = roundCents((parseFloat(p.amount || 0) || 0) + forgiven);
      const pFx = datedCadRate(cur, p.date, _fxRateCache);
      const hRate = pFx.rate;
      flagRateIfMissing(book, cur, pFx.missing, payoutRaw > 0);
      const payoutCAD = roundCents(payoutRaw * hRate);
      if (p.settlement) {
        csv.push(`${p.date},${esc(book.title)},"Earnings settled",${esc('Royalty credit including earnings retained from held sales; see settlement cash section for the actual payment')},${payoutCAD.toFixed(2)},"",""\n`);
        return;
      }
      // Only the cash is a cash outflow; a netted slice is noted so the row
      // explains itself (a fully netted payment shows 0.00 with the reason).
      const netted = payoutNetted(p);
      const desc = [p.method || 'Payment to artist',
        forgiven > 0.005 ? `includes ${(forgiven * hRate).toFixed(2)} publisher cut forgiven` : '',
        netted > 0.005 ? `plus ${(netted * hRate).toFixed(2)} netted against money the artist owed` : ''].filter(Boolean).join(' — ');
      csv.push(`${p.date},${esc(book.title)},"Artist Payout",${esc(desc)},${payoutCAD.toFixed(2)},"",""\n`);
    });
  });
}

/** Money that changed hands with authors, apart from sales and costs. */
function addSettlementCash({ year, isAllTime, csv, esc }) {
  csv.push('\n--- AUTHOR SETTLEMENT CASH (NOT ADDITIONAL SALES OR EXPENSES) ---\n');
  csv.push('Date,Book,Currency,Money Held,Author Cut Kept,Remaining Earnings,Expenses Repaid,Other Debt Repaid,Overpayment Recovered,Cash Received,Cash Sent,Method\n');
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    (states[book.id]?.artistPayouts || []).forEach(p => {
      if (!p.settlement || p.voided || (!isAllTime && !p.date?.startsWith(year))) return;
      const b = p.settlement.balance;
      csv.push([p.date, esc(book.title), esc(p.settlement.cur), b.heldGross, b.heldShare, b.royaltiesOwed,
        b.expensesOwed || 0, b.otherDebt, b.overpaid, b.direction === 'to-publisher' ? b.amount : 0,
        b.direction === 'to-artist' ? b.amount : 0, esc(p.method || '')].join(',') + '\n');
    });
  });
}

// Called once by main.js, at the point in start-up where this code used to run
// inline: closes trip pickers on an outside click, wires the edit-expense file
// name and the smart category guess once the page has loaded, and installs the
// ledger search shortcuts.
function initTaxEntries() {
  document.addEventListener('click', _tcCloseTripPickersOnOutsideClick);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _tcWireEditExpenseFile);
    document.addEventListener('DOMContentLoaded', _tcWireSmartCategory);
  } else {
    _tcWireEditExpenseFile();
    _tcWireSmartCategory();
  }
  document.addEventListener('keydown', _tcKeyboardShortcuts);
}

export {
  recordBusinessExpense,
  _tcGuessCategory,
  TC_CATEGORIES,
  changeExpenseCategory,
  clearEditExpFile,
  removeLedgerEntry,
  _tcEditTripId,
  _tcOpenTripName,
  openEditTrip,
  _editingExpense,
  openEditSale,
  openArtistPayoutEditor,
  openEditExpense,
  showGstFields,
  showTripDetail,
  showCategoryDetail,
  TAX_CATEGORIES,
  initTaxEntries,
  renderExpenseRules,
  resetCategoryAutofill,
  snapReceipt,
  snapReceiptChosen,
  downloadFullTaxSeasonExport,
  exportTripCSV,
  relinkEditExpenseReceipt,
  removeEditExpenseReceipt,
  renameTripPrompt,
  renderEditExpenseReceipts,
  saveExpenseEdit,
  saveTripAssignment,
  scanReceiptWithAI,
  setTripBudgetPrompt,
  submitTaxExpense,
};
