// Costs in the Tax Centre: adding one, and taking one out. Changing one, trips, rules and the year’s file are in the tax-entries-*.js files.
//
// Tax Centre — entering and correcting the ledger: the add-expense form, the
// phone receipt snap and AI receipt scan, the edit dialogs for expenses,
// sales, author payouts and trip assignments, removing a ledger line, the trip
// and category drill-downs, the ledger search shortcuts, and the full
// tax-season CSV export.
import { changeBook } from '../actions/change-book.js';
import { voidSale } from '../actions/sales-ledger.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { states } from '../core/store.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { WEBSITE_SALE_LOCKED } from '../core/website-sale.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { payoutNetted } from '../lib/earnings.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { typedGst } from '../lib/receipt-gst.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';
import { showToast } from '../lib/toast.js';
import { findArtistPayout, settlePayoutRequests, undoRecordedArtistSettlement } from './dashboard.js';
import { receipts, saveReceiptBestEffort } from './receipts-door.js';
import { _tcWireEditExpenseFile } from './tax-entries-edit.js';
import { _tcWireSmartCategory, resetCategoryAutofill } from './tax-entries-rules.js';
import { _tcCloseTripPickersOnOutsideClick } from './tax-entries-trips.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';

export { _tcGuessCategory, TC_CATEGORIES, TAX_CATEGORIES, renderExpenseRules, resetCategoryAutofill } from './tax-entries-rules.js';
export {
  clearEditExpFile, _editingExpense, openEditSale, openArtistPayoutEditor, openEditExpense, showGstFields,
  relinkEditExpenseReceipt, removeEditExpenseReceipt, renderEditExpenseReceipts, saveExpenseEdit,
} from './tax-entries-edit.js';
export {
  _tcEditTripId, _tcOpenTripName, openEditTrip, showTripDetail, showCategoryDetail, exportTripCSV, renameTripPrompt,
  saveTripAssignment, setTripBudgetPrompt,
} from './tax-entries-trips.js';
export { snapReceipt, snapReceiptChosen, scanReceiptWithAI } from './tax-entries-snap.js';
export { downloadFullTaxSeasonExport } from './tax-entries-year.js';

export function changeExpenseCategory(itemId, newCat) {
  const exp = (TAX_CENTER.businessExpenses || []).find(e => String(e.id) === String(itemId));
  if (!exp) return;
  if (exp.cat === newCat) return;
  exp.cat = newCat;
  saveTaxCenter();
  renderTaxCenter();
  showToast(`✓ Moved to ${newCat}`);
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

export async function removeLedgerEntry(type, bid, id) {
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
  if (!(await confirmDialog('It comes out of your records and your tax figures for good.', { title: 'Delete this entry?', okLabel: 'Delete entry', danger: true }))) return;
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
export async function recordBusinessExpense({ desc, cat, currency = 'CAD', amount, date, receipt = '', receiptStorage = 'none', trip = '', gst = null }, { save = true } = {}) {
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

export async function submitTaxExpense() {
  const desc = ($('tc-exp-desc').value || '').trim();
  const cat = $('tc-exp-cat').value;
  const currency = $('tc-exp-cur').value || 'CAD';
  const amount = parseFloat($('tc-exp-amount').value) || 0;
  const date = $('tc-exp-date').value || today();

  if (!desc) { showToast('⚠ Please enter a description', 'warn'); $('tc-exp-desc').focus(); return; }
  if (!amount) { showToast('⚠ Please enter an amount', 'warn'); $('tc-exp-amount').focus(); return; }

  const submitBtn = $('tc-submit-exp-btn');
  if (submitBtn?.disabled) return;
  const oldText = submitBtn ? submitBtn.textContent : 'Log business expense';
  if (submitBtn) submitBtn.disabled = true;

  try {
    const fileInput = $('tc-exp-file');
    let receiptUrl = '';
    let receiptStorage = 'none';
    if (fileInput && fileInput.files.length > 0) {
      const file = fileInput.files[0];
      // Webcam captures are written to the local folder immediately on
      // "Use photo", so reuse that path instead of writing the same bytes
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

// Called once at start-up: closes trip pickers on an outside click, wires the edit-expense file
// name and the smart category guess once the page has loaded, and installs the
// ledger search shortcuts.
export function initTaxEntries() {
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
