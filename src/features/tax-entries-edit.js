// Changing a cost that is already filed, and its receipts.
import { changeBook } from '../actions/change-book.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { BOOKS, states } from '../core/store.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { ledgerSaleIndexForHistMirror } from '../lib/consignment.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { dropFilesIntoInput, setDropzoneDrag } from '../lib/dropzone.js';
import { canonicalExpenseCategory } from '../lib/expense-categories.js';
import { receiptRefName } from '../lib/expense-receipts.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM, promptDialog, refreshUnsavedMarkers } from '../lib/modal.js';
import { roundCents, setSelectCurrency } from '../lib/money.js';
import { typedGst } from '../lib/receipt-gst.js';
import { followableUrl } from '../lib/receipt-links.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import { showToast } from '../lib/toast.js';
import { editArtistPayout } from './dashboard.js';
import { openEditHist, openEditLedger } from './edit-entry.js';
import { receipts, saveReceiptBestEffort } from './receipts-door.js';
import { TC_CATEGORIES } from './tax-entries-rules.js';
import { _tcOpenTripName, showCategoryDetail, showTripDetail } from './tax-entries-trips.js';
import { renderTaxCenter } from './taxcentre-door.js';

export let _editingExpense = null;

export function renderEditExpenseReceipts() {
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

export async function relinkEditExpenseReceipt(idx) {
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

export function removeEditExpenseReceipt(idx) {
  if (!_editingExpense) return;
  _editingExpense.files.splice(idx, 1);
  renderEditExpenseReceipts();
  refreshUnsavedMarkers();
}

export function openEditSale(bid, itemId) {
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
export function openArtistPayoutEditor(bid, payoutId) {
  switchBook(bid);
  switchTab('dashboard');
  // switchTab repaints the dashboard, which rebuilds the payout form markup —
  // load the row afterwards or the fields would be wiped by that render.
  editArtistPayout(bid, payoutId);
}

/** The forms ask for GST/HST only once the owner has said the business is registered. */
export function showGstFields(taxCenter) {
  const on = taxCenter?.gst?.registered === 'yes';
  document.querySelectorAll('.gst-field').forEach((el) => { el.hidden = !on; });
}

export function openEditExpense(type, bid, id) {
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

export function clearEditExpFile() {
  const input = $('edit-exp-file');
  if (input) input.value = '';
  receipts.module()?.setPendingWebcamReceipt(null);
  const preview = $('edit-exp-file-preview');
  if (preview) preview.textContent = '';
  syncEditExpFileName();
}

export function _tcWireEditExpenseFile() {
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

export async function saveExpenseEdit() {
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
    const setGst = (e) => { if (!gstChanged) return; if (gst == null) { delete e.gst; delete e.tax; } else e.gst = gst; };
    await updateSavedCost({ type, bid, id, desc, cat, currency, amount, date, trip, fxRate, baseAmount, setGst });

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
async function updateSavedCost({ type, bid, id, desc, cat, currency, amount, date, trip, fxRate, baseAmount, setGst }) {
  let exp = null;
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
