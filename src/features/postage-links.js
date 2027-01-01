// Which order each postage cost belongs to: linking, setting aside, clearing
// copies of the same label, and recording a website order the books are missing.
import { activeBook, BOOK_LIST, BOOKS, states } from '../core/store.js';
import { renderPostageMatchWorklist } from './postage-match.js';
import { cpText } from './postage-sweeps.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { getShippingReconciliationOrders, renderShippingReconciliationWorklist } from './shipping-orders.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { commitRecoveredWebsiteOrder, renderOrders } from './website-orders.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { escapeHtml } from '../lib/html.js';
import { buildRecoveredOrderEntry, recoveredOrderPrefill, validateRecoveredOrder } from '../lib/manual-website-order.js';
import { clearFieldErrors, closeM, confirmDialog, fieldError, openM } from '../lib/modal.js';
import { fmt, fmtD, getBookCurrencyCode } from '../lib/money.js';
import { absorbDuplicatePostage, duplicatePostageRows } from '../lib/postage-intake.js';
import {
  autoLinkConfidentShippingMatches, isUnresolvedShippoPostage, needsAmountAttention, normalizeShippingOrderNumber,
  persistManualShippingLink, reconcileShippingExpense, writeShippingLink,
} from '../lib/shipping-reconciliation.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { orders } from '../core/scanned-orders.js';
import { screens } from '../core/screens.js';

function knownImportedPostageRefs() {
  return new Set([
    ...(TAX_CENTER.businessExpenses || []).map(expense => cpText(expense?.ref)),
    ...(TAX_CENTER.discardedPostageRefs || []),
  ].filter(Boolean));
}

/**
 * Remove second copies of a label (same tracking number, filed again from an
 * email or receipt) and fold their order link and receipt into the row that
 * stays. Returns how many were removed. The removed refs are remembered so a
 * later sweep doesn't file them again.
 */
function dropDuplicatePostage() {
  const list = TAX_CENTER.businessExpenses || [];
  const pairs = duplicatePostageRows(list);
  if (!pairs.length) return 0;
  const dropped = new Set();
  pairs.forEach(({ keep, drop }) => {
    absorbDuplicatePostage(keep, drop);
    dropped.add(drop);
  });
  TAX_CENTER.businessExpenses = list.filter(expense => !dropped.has(expense));
  // What was removed, so it can be checked later (Tax Centre has no undo for it).
  const at = new Date().toISOString();
  TAX_CENTER.removedDuplicatePostage = [
    ...pairs.map(({ keep, drop }) => ({
      id: `dup-${cpText(drop.ref) || drop.id}-${at}`,
      ref: cpText(drop.ref), desc: cpText(drop.desc), amount: Number(drop.amount) || 0, currency: cpText(drop.currency) || 'CAD',
      date: cpText(drop.date), keptRef: cpText(keep.ref), removedAt: at,
    })),
    ...(TAX_CENTER.removedDuplicatePostage || []),
  ].slice(0, 100);
  const total = pairs.reduce((sum, { drop }) => sum + (Number(drop.baseAmount ?? drop.amount) || 0), 0);
  pushAppAlert({
    id: 'postage-duplicates-removed',
    icon: '📮',
    title: `${pairs.length} shipping cost${pairs.length === 1 ? ' was' : 's were'} counted twice`,
    detail: `The same label had been filed twice (from an email, or by two devices at once). The extra cost${pairs.length === 1 ? '' : 's'} (${total.toFixed(2)} CAD in all) ${pairs.length === 1 ? 'was' : 'were'} removed; the Shippo or Canada Post record stays, with its order link and receipt.`,
  });
  TAX_CENTER.discardedPostageRefs = [...new Set([
    ...(TAX_CENTER.discardedPostageRefs || []),
    ...[...dropped].map(expense => cpText(expense.ref)).filter(Boolean),
  ])];
  return dropped.size;
}

async function discardImportedPostageExpense(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item =>
    String(item.ref) === String(ref) && needsAmountAttention(item));
  if (!expense) {
    renderShippingReconciliationWorklist();
    showToast('This label is no longer waiting for review.', 'warn');
    return;
  }
  const accepted = await confirmDialog(
    `Discard "${expense.desc || 'shipping label'}"?\n\nThis removes its expense from Shipping & Postage and prevents this label from being imported again. Tracking already saved on an order will remain.`,
    { title: 'Discard imported label', okLabel: 'Discard label', danger: true },
  );
  if (!accepted) return;

  const priorExpenses = TAX_CENTER.businessExpenses;
  const priorDiscarded = TAX_CENTER.discardedPostageRefs;
  TAX_CENTER.businessExpenses = priorExpenses.filter(item => item !== expense);
  TAX_CENTER.discardedPostageRefs = [...new Set([...(priorDiscarded || []), String(expense.ref)])];
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    TAX_CENTER.businessExpenses = priorExpenses;
    TAX_CENTER.discardedPostageRefs = priorDiscarded;
    console.error('Imported postage discard failed', error);
    showToast('Could not discard that label. Please try again.', 'err');
    return;
  }
  dismissAppAlert(`postage-sweep-${expense.postageSource === 'email' ? 'your-email' : 'canada-post'}`);
  renderTaxCenter();
  renderShippingAnalysisHub();
  renderPostageMatchWorklist();
  showToast('Imported label discarded and removed from Shipping & Postage', 'ok');
}

async function clearShippingReconciliationList() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!expenses.length) {
    showToast('The reconciliation list is already clear', 'warn');
    return;
  }
  const accepted = await confirmDialog(
    `Dismiss ${expenses.length} unmatched Shippo postage item${expenses.length === 1 ? '' : 's'} from this list?\n\n` +
    'The expenses will stay in your Shipping & Postage ledger.',
    { title: 'Clear shipping reconciliation list', okLabel: 'Clear list' },
  );
  if (!accepted) return;
  const priorStatuses = expenses.map(expense => ({ expense, hadStatus: Object.prototype.hasOwnProperty.call(expense, 'shippingMatchStatus'), status: expense.shippingMatchStatus }));
  expenses.forEach(expense => { expense.shippingMatchStatus = 'dismissed'; });
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    priorStatuses.forEach(({ expense, hadStatus, status }) => {
      if (hadStatus) expense.shippingMatchStatus = status;
      else delete expense.shippingMatchStatus;
    });
    console.error('Shipping reconciliation clear failed', error);
    showToast('Could not clear the reconciliation list. Please try again.', 'err');
    return;
  }
  renderShippingReconciliationWorklist();
  showToast(`Cleared ${expenses.length} reconciliation item${expenses.length === 1 ? '' : 's'}`);
}

// ── RECOVERING A MISSING WEBSITE ORDER ──────────────────────────────────
//
// The reconciliation worklist can only offer orders the app already knows
// about. When the Gmail scan missed the confirmation email, there is nothing to
// offer and the postage is stuck: the customer exists on the label and nowhere
// else. These three functions turn the label back into the order — prefilled
// from the recipient Shippo already gave us, written to the ledger through the
// same path a scanned order takes, and linked to its postage on the way out.

// The worklist row that opened the intake form, so the save can find its way
// back to the expense without threading the ref through the DOM.
let _recoverOrderRef = '';

/**
 * Every order number the app already holds, across all books and both the
 * applied ledger and the not-yet-applied Gmail queue. Re-using one of these
 * would double-count a sale, so the recovery form refuses it. Built here from
 * state this module already reads rather than crossing back into main.js for
 * one more name.
 */
function ledgerOrderNumbers() {
  const nums = new Set();
  Object.values(states).forEach(state => (state?.hist || []).forEach(entry => {
    if (entry?.num) nums.add(String(entry.num));
  }));
  (orders || []).forEach(order => { if (order?.orderNum) nums.add(String(order.orderNum)); });
  return Array.from(nums);
}

function findShippoExpense(ref) {
  return (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
}

function openRecoverWebsiteOrder(ref) {
  const expense = findShippoExpense(ref);
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  if (!BOOK_LIST.length) { showToast('Add a book to your catalogue first', 'warn'); return; }
  _recoverOrderRef = String(ref);

  const prefill = recoveredOrderPrefill(expense);
  const bookId = BOOKS[activeBook] ? activeBook : (BOOK_LIST[0]?.id || '');
  const bookOptions = BOOK_LIST.map(b =>
    `<option value="${escapeHtml(b.id)}"${b.id === bookId ? ' selected' : ''}>${escapeHtml(b.title)}</option>`
  ).join('');
  const bookSelect = $('rwo-book');
  if (bookSelect) bookSelect.innerHTML = bookOptions;

  const set = (id, value) => { const el = $(id); if (el) el.value = value ?? ''; };
  set('rwo-num', prefill.orderNumber);
  set('rwo-date', prefill.date || today());
  set('rwo-customer', prefill.customer);
  set('rwo-email', prefill.email);
  set('rwo-addr1', prefill.addr1);
  set('rwo-addr2', prefill.addr2);
  set('rwo-city', prefill.city);
  set('rwo-province', prefill.province);
  set('rwo-postal', prefill.postal);
  set('rwo-country', prefill.country);
  set('rwo-qty', 1);
  set('rwo-shipping-paid', '0.00');
  onRecoverWebsiteOrderBookChange();

  const summary = $('rwo-postage-summary');
  if (summary) {
    const tracking = expense.trackingUrl ? ' · tracking saved' : '';
    summary.textContent = `${fmt(expense.amount || 0, expense.currency || 'CAD')} postage paid ${fmtD(expense.date) || 'on an unknown date'}${tracking}. Saving links it to this order.`;
  }
  openM('recover-website-order');
}

// The price field follows whichever book is selected, so the publisher is
// correcting a real list price rather than typing one from memory.
function onRecoverWebsiteOrderBookChange() {
  const bookId = $('rwo-book')?.value || '';
  const book = BOOKS[bookId];
  const priceEl = $('rwo-price');
  const symEl = $('rwo-price-sym');
  if (book && priceEl) priceEl.value = Number(book.listPrice || 0).toFixed(2);
  if (book && symEl) symEl.textContent = getBookCurrencyCode(book);
  const stockEl = $('rwo-stock-hint');
  if (stockEl) {
    const stock = Number(states[bookId]?.stock ?? 0);
    const qty = Math.max(1, parseInt($('rwo-qty')?.value || '1', 10) || 1);
    stockEl.textContent = book
      ? `${book.title} stock ${stock} → ${Math.max(0, stock - qty)} after saving`
      : '';
  }
}

const commitRecovered = (form) => commitRecoveredWebsiteOrder(form.bookId, form, ({ stockAfter }) => buildRecoveredOrderEntry(form, { stockAfter }));
/** Write down a website order the app never saw, and tie its postage to it. False when only the link did not save. */
async function recordRecoveredOrder(expense, form) {
  const entry = commitRecovered(form);
  let linked = true;
  try {
    await persistManualShippingLink(expense, entry.num, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed after recovery', error);
    linked = false;
  }
  renderShippingReconciliationWorklist();
  renderOrders();
  screens.renderHist();
  renderTaxCenter();
  return linked;
}
const recoveredOrderProblem = (form) => validateRecoveredOrder(form, { takenOrderNumbers: ledgerOrderNumbers() })[0]?.message || '';

async function saveRecoverWebsiteOrder() {
  const expense = findShippoExpense(_recoverOrderRef);
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  const overlay = $('m-recover-website-order');
  clearFieldErrors(overlay || document);

  const form = {
    orderNumber: ($('rwo-num')?.value || '').trim(),
    bookId: $('rwo-book')?.value || '',
    date: ($('rwo-date')?.value || '').trim(),
    qty: parseInt($('rwo-qty')?.value || '1', 10),
    price: parseFloat($('rwo-price')?.value || '0'),
    shippingPaid: parseFloat($('rwo-shipping-paid')?.value || '0'),
    customer: ($('rwo-customer')?.value || '').trim(),
    email: ($('rwo-email')?.value || '').trim(),
    addr1: ($('rwo-addr1')?.value || '').trim(),
    addr2: ($('rwo-addr2')?.value || '').trim(),
    city: ($('rwo-city')?.value || '').trim(),
    province: ($('rwo-province')?.value || '').trim(),
    postal: ($('rwo-postal')?.value || '').trim(),
    country: ($('rwo-country')?.value || '').trim(),
    phone: '',
  };

  const errors = validateRecoveredOrder(form, { takenOrderNumbers: ledgerOrderNumbers() });
  if (errors.length) {
    const fieldIds = {
      orderNumber: 'rwo-num', bookId: 'rwo-book', qty: 'rwo-qty', price: 'rwo-price',
      shippingPaid: 'rwo-shipping-paid', date: 'rwo-date', customer: 'rwo-customer',
    };
    errors.forEach(error => fieldError(fieldIds[error.field] || 'rwo-num', error.message));
    showToast(errors[0].message, 'warn');
    return;
  }

  const btn = $('rwo-save-btn');
  if (btn) btn.disabled = true;
  let entry;
  try {
    entry = commitRecovered(form);
  } catch (error) {
    console.error('Recovered order save failed', error);
    if (btn) btn.disabled = false;
    showToast('Could not save that order. Please try again.', 'err');
    return;
  }

  // The order exists now, so the postage has something to point at. A failure
  // here leaves the order in the ledger and the label in the worklist — the
  // publisher can retry the link, and nothing is double-counted.
  try {
    await persistManualShippingLink(expense, entry.num, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed after recovery', error);
    if (btn) btn.disabled = false;
    closeM('recover-website-order');
    renderShippingReconciliationWorklist();
    renderOrders();
    screens.renderHist();
    showToast(`${entry.num} was added, but linking the postage failed. Try Link postage again.`, 'warn');
    return;
  }

  if (btn) btn.disabled = false;
  closeM('recover-website-order');
  _recoverOrderRef = '';
  renderShippingReconciliationWorklist();
  renderOrders();
  screens.renderHist();
  renderTaxCenter();
  showToast(`✓ ${entry.num} added and postage linked`);
}

/**
 * Link any stranded postage to an order that has just been added to the ledger.
 *
 * When a website order was missing, its paid label sat in the reconciliation
 * worklist as "unmatched" — there was literally nothing to match it to. The
 * moment the order exists, that label usually has an unambiguous home: the
 * order number is in the label's own metadata, or the recipient and date line
 * up. Rather than making the publisher go back to the worklist and re-link by
 * hand, this runs the same matcher the import uses, restricted to the one new
 * order, and links whatever it is confident about.
 *
 * Only exact metadata matches and single-candidate recipient matches are taken.
 * An ambiguous label is left in the worklist for a human, because attaching the
 * wrong postage to an order quietly misstates that sale's margin.
 *
 * Returns the number of labels linked. Never throws: this is a convenience on
 * top of a save that has already succeeded, and a failure here must not read as
 * the order failing to save.
 */
async function autoLinkPostageForOrder(order) {
  if (!order || !order.num) return 0;
  const candidates = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!candidates.length) return 0;

  let linked = 0;
  for (const expense of candidates) {
    const verdict = reconcileShippingExpense({
      sourceOrderNumber: expense.sourceOrderNumber || expense.shippingOrderNumber,
      sourceOrderMethod: expense.sourceOrderMethod,
      recipientEmail: expense.recipientEmail,
      recipientName: expense.recipientName,
      recipientPostal: expense.recipientPostal,
      date: expense.date,
    }, [order]);
    const match = verdict.shippingOrderNumber || verdict.shippingSuggestedOrderNumber;
    if (!match) continue;
    try {
      await persistManualShippingLink(expense, match, () => saveTaxCenter({ rethrow: true }));
      linked++;
    } catch (error) {
      console.warn('Could not auto-link postage to ' + order.num, error);
    }
  }
  if (linked) renderShippingReconciliationWorklist();
  return linked;
}

async function linkShippingExpense(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense) { showToast('Shipping expense was not found', 'err'); return; }
  const domId = String(expense.ref).replace(/[^A-Za-z0-9_-]/g, '-');
  await linkPostageToOrder(ref, $(domId)?.value);
}

/**
 * Link one label's postage to an order. Shared by the Tax Centre worklist
 * (which reads the order from its dropdown) and the review inbox (which reads
 * it from its own), so the two can never link differently.
 */
async function linkPostageToOrder(ref, orderNumber) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense) { showToast('Shipping expense was not found', 'err'); return false; }
  const number = normalizeShippingOrderNumber(orderNumber);
  if (!number) { showToast('Choose an order before linking postage', 'warn'); return false; }
  try {
    await persistManualShippingLink(expense, number, () => saveTaxCenter({ rethrow: true }));
  } catch (error) {
    console.error('Shipping link save failed', error);
    renderShippingReconciliationWorklist();
    showToast('Could not save the shipping link. Please try again.', 'err');
    return false;
  }
  renderShippingReconciliationWorklist();
  renderOrders();
  screens.renderHist();
  renderTaxCenter();
  showToast(`Postage linked to ${number}`);
  return true;
}

/**
 * Stop asking about one label's order without touching its cost.
 *
 * For a label that was never for a website order — a hand sale, a personal
 * parcel. The expense stays in Shipping & Postage exactly as it was; only the
 * "needs an order" flag is set aside, the same mark the worklist's Clear list
 * button puts on many at once.
 */
async function setAsideLabelFromReview(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item => String(item.ref) === String(ref));
  if (!expense || !isUnresolvedShippoPostage(expense)) return false;
  const hadStatus = Object.prototype.hasOwnProperty.call(expense, 'shippingMatchStatus');
  const prior = expense.shippingMatchStatus;
  expense.shippingMatchStatus = 'dismissed';
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    if (hadStatus) expense.shippingMatchStatus = prior;
    else delete expense.shippingMatchStatus;
    console.error('Setting a label aside failed', error);
    showToast('Could not save that. Please try again.', 'err');
    return false;
  }
  renderShippingReconciliationWorklist();
  renderTaxCenter();
  showToast('Done. The cost stays in your books; it just stops asking for an order.', 'ok');
  return true;
}

function reconciliationBacklog() {
  return (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage).length;
}

/**
 * Link every label whose order is beyond reasonable doubt, and report how many.
 *
 * In-memory only. Both callers save immediately afterwards — the importer once
 * for everything it wrote, the worklist button once for the batch — and a link
 * that persisted itself here would turn one write into a dozen.
 *
 * Run over the whole ledger rather than one import's batch, because the guard
 * that matters (no two labels claiming one order) cannot be judged from a batch
 * alone, and because a label imported last week whose order only turned up
 * today has exactly as much claim on being linked as one bought a minute ago.
 */
function applyConfidentShippingLinks() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isUnresolvedShippoPostage);
  if (!expenses.length) return 0;
  const links = autoLinkConfidentShippingMatches(expenses, getShippingReconciliationOrders());
  links.forEach(({ expense, orderNumber }) => writeShippingLink(expense, orderNumber, 'recipient-auto'));
  return links.length;
}

/**
 * Link the confident matches sitting in the worklist right now.
 *
 * The list already had a clear-all, which dismisses rows rather than resolving
 * them — useful for a backlog of labels that will never have an order, useless
 * for the ordinary case where most of them plainly do. This is its counterpart:
 * one press for everything the app would have linked on its own had it been
 * watching at the time.
 */
async function linkConfidentShippingMatchesNow() {
  const linked = applyConfidentShippingLinks();
  if (!linked) {
    showToast('Nothing here is a certain enough match to link on its own', 'warn');
    return;
  }
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    console.error('Saving automatic postage links failed', error);
    showToast('Could not save those links — please try again', 'err');
    return;
  }
  renderTaxCenter();
  renderShippingAnalysisHub();
  const left = reconciliationBacklog();
  showToast(`✓ Linked ${linked} label${linked === 1 ? '' : 's'}${left ? ` — ${left} still need${left === 1 ? 's' : ''} you` : ''}`);
}

export {
  applyConfidentShippingLinks,
  autoLinkPostageForOrder,
  clearShippingReconciliationList,
  discardImportedPostageExpense,
  dropDuplicatePostage,
  knownImportedPostageRefs,
  linkConfidentShippingMatchesNow,
  linkPostageToOrder,
  linkShippingExpense,
  onRecoverWebsiteOrderBookChange,
  openRecoverWebsiteOrder,
  reconciliationBacklog,
  recordRecoveredOrder,
  recoveredOrderProblem,
  saveRecoverWebsiteOrder,
  setAsideLabelFromReview,
};
