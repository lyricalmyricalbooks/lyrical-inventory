// Correcting an order’s shipping: what was paid, what it cost, which label it was, and setting it aside.
import { changeBook } from '../actions/change-book.js';
import { changeOrders } from '../actions/change-orders.js';
import { screens } from '../core/screens.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { now, on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { withAutoLocalPickup } from '../lib/local-pickup.js';
import { confirmDialog, promptDialog } from '../lib/modal.js';
import {
  findPostageByKey, isPostageExpense, isPostageLinked, postageExpenseKey, postageRecipientName, suggestPostageMatches,
} from '../lib/postage-matching.js';
import { normalizeShippingOrderNumber, persistManualShippingLink } from '../lib/shipping-reconciliation.js';
import { showToast } from '../lib/toast.js';
import { markOrderJustSaved } from './shipping-filters.js';
import { findShippingLedgerOrder, getShippingReconciliationOrders } from './shipping-orders.js';

export async function editPostageCost(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  const current = /** @type {any} */ (h.postagePaid || 0);
  const input = await promptDialog(`What did you pay to ship order ${h.num}, in Canadian dollars?`, current, { title: 'Postage paid', okLabel: 'Save', inputType: 'number' });
  if (input === null) return;

  const val = Number(input);
  if (isNaN(val) || val < 0) {
    showToast('Invalid postage cost amount', 'err');
    return;
  }

  await changeBook(bookId, 'Postage cost changed', () => {
    h.postagePaid = val;
    h.manualPostagePaid = true;
  }).saved;
  showToast('Postage cost updated', 'ok');
  screens.renderShippingAnalysisHub();
}

export async function unlinkManualPostage(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Postage cost cleared', () => {
    delete h.postagePaid;
    delete h.manualPostagePaid;
    delete h.localPickup;
  }).saved;
  showToast('Manual postage cleared', 'ok');
  screens.renderShippingAnalysisHub();
}

export async function dismissShippingAnalysisOrder(bookId, orderIdentifier, { asked = false } = {}) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  const ok = asked || await confirmDialog(`Order ${h.num} is hidden here and left out of the shipping figures.`, {
    title: 'Leave this order out?',
    danger: false,
    okLabel: 'Leave it out'
  });
  if (!ok) return;

  await changeBook(bookId, 'Order left out of shipping', () => {
    h.excludeFromShipping = true;
  }).saved;
  showToast('Order dismissed from shipping', 'ok');
  screens.renderShippingAnalysisHub();
}

// A local pick-up order never gets a label: the customer collects it in
// person, so there is no postage to link. Recording it as a $0 manual postage
// keeps every total and margin that already understands manual postage
// correct, and the flag lets the row say *why* it is zero.
export async function markShippingOrderLocalPickup(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Order marked as local pick-up', () => {
    h.localPickup = true;
    delete h.pickupDeclined;
    h.manualPostagePaid = true;
    h.postagePaid = 0;
  }).saved;
  showToast(`Order ${h.num} marked as local pick-up`, 'ok');
  screens.renderShippingAnalysisHub();
}

// Orders whose checkout option says pick-up are treated as $0-postage
// pick-ups in the hub without the owner clicking anything. Derived on the
// in-memory copies, never saved, so an owner's own choice always wins.
export function applyAutoLocalPickups(orders) {
  const linkedNumbers = new Set((TAX_CENTER.businessExpenses || [])
    .filter(e => isPostageExpense(e) && e.shippingMatchStatus === 'matched')
    .map(e => normalizeShippingOrderNumber(e.shippingOrderNumber))
    .filter(Boolean));
  orders.forEach((o, i) => {
    orders[i] = withAutoLocalPickup(o, linkedNumbers.has(normalizeShippingOrderNumber(o.num)));
  });
}

export async function unmarkShippingOrderLocalPickup(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Order no longer a local pick-up', () => {
    delete h.localPickup;
    if (h.manualPostagePaid && !Number(h.postagePaid)) {
      delete h.postagePaid;
      delete h.manualPostagePaid;
    }
    // Remembered so an order whose checkout option says pick-up is not
    // re-recognised as one the next time the ledger draws.
    h.pickupDeclined = true;
  }).saved;
  showToast(`Order ${h.num} is no longer a local pick-up`, 'ok');
  screens.renderShippingAnalysisHub();
}

export async function restoreShippingAnalysisOrder(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Order back in shipping', () => {
    delete h.excludeFromShipping;
  }).saved;
  showToast('Order restored to shipping ledger', 'ok');
  screens.renderShippingAnalysisHub();
}

export function toggleAllShipAnalysisOrders(checked) {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox');
  checkboxes.forEach(cb => cb.checked = checked);
  updateShipAnalysisBatchActionUI();
}

export function updateShipAnalysisBatchActionUI() {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox:checked');
  const batchActions = $('ship-analysis-batch-actions');
  if (!batchActions) return;
  if (checkboxes.length > 0) {
    batchActions.style.display = 'flex';
    $('ship-analysis-batch-count').textContent = checkboxes.length;
  } else {
    batchActions.style.display = 'none';
    $('selectAllShipOrders').checked = false;
  }
}

export async function batchDismissShippingAnalysisOrders() {
  const checkboxes = document.querySelectorAll('.ship-order-checkbox:checked');
  if (checkboxes.length === 0) return;

  const ok = await confirmDialog('They are hidden here and left out of the shipping figures.', {
    title: `Leave ${checkboxes.length} ${checkboxes.length === 1 ? 'order' : 'orders'} out?`,
    danger: false,
    okLabel: 'Leave them out'
  });
  if (!ok) return;

  const picked = Array.from(checkboxes).map(cb => {
    const [bookId, orderIdentifier] = cb.value.split('|');
    return { bookId, entry: findShippingLedgerOrder(bookId, orderIdentifier) };
  }).filter(line => line.entry);
  await changeOrders(picked, 'Orders left out of shipping', (sale) => { sale.excludeFromShipping = true; });

  showToast(`Dismissed ${checkboxes.length} orders`, 'ok');
  screens.renderShippingAnalysisHub();
}

export async function onInlinePostageChange(inputEl) {
  const bookId = inputEl.dataset.bookId;
  const orderIdentifier = inputEl.dataset.orderId;
  const val = parseFloat(inputEl.value);

  if (isNaN(val) || val < 0) {
    showToast('Invalid postage cost amount', 'err');
    // Restore previous value
    screens.renderShippingAnalysisHub();
    return;
  }

  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Postage cost changed', () => {
    h.postagePaid = val;
    h.manualPostagePaid = true;
  }).saved;

  markOrderJustSaved(orderIdentifier);
  showToast(`Postage cost updated for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  screens.renderShippingAnalysisHub();
}

export async function onInlineShippingPaidChange(inputEl) {
  const bookId = inputEl.dataset.bookId;
  const orderIdentifier = inputEl.dataset.orderId;
  const val = parseFloat(inputEl.value);

  if (isNaN(val) || val < 0) {
    showToast('Invalid shipping paid amount', 'err');
    screens.renderShippingAnalysisHub();
    return;
  }

  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Shipping the customer paid changed', () => {
    h.shippingPaid = val;
    h.manualShippingPaid = true;
  }).saved;

  markOrderJustSaved(orderIdentifier);
  showToast(`Customer paid amount updated for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  screens.renderShippingAnalysisHub();
}

export async function unlinkManualShippingPaid(bookId, orderIdentifier) {
  const h = findShippingLedgerOrder(bookId, orderIdentifier);
  if (!h) return;

  await changeBook(bookId, 'Shipping the customer paid cleared', () => {
    delete h.manualShippingPaid;
  }).saved;

  showToast(`Cleared manual customer paid amount for Order #${String(h.num || '').replace(/^#/, '')}`, 'ok');
  screens.renderShippingAnalysisHub();
}

export async function confirmSuggestedShippoLink(orderNum, expenseKey) {
  // By identity, not `ref`: the suggestion pool now includes counter receipts,
  // which are created with a blank ref.
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('That postage receipt was not found. Try re-syncing Shippo.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';
  try {
    await persistManualShippingLink(expense, orderNum, () => saveTaxCenter());
    showToast(`Linked ${orderNum} to ${label} ✓`);
    screens.renderShippingAnalysisHub();

    const row = document.getElementById(`shipping-ledger-row-${escapeHtml(orderNum)}`);
    if (row) {
      row.classList.add('flash-highlight');
      setTimeout(() => row.classList.remove('flash-highlight'), 2000);
    }
  } catch (err) {
    console.error('confirmSuggestedShippoLink failed', err);
    showToast('Could not save link. Please try again.', 'err');
  }
}

export function openManualShippoLinkModal(orderNum) {
  // Any unlinked postage receipt, not only a Shippo one. A counter receipt is
  // the same kind of evidence and belongs in the same picker.
  const unlinkedExpenses = (TAX_CENTER.businessExpenses || []).filter(e =>
    isPostageExpense(e) && !isPostageLinked(e) && e.shippingMatchStatus !== 'dismissed'
  );
  // Best-first, so the surname the owner is looking for is usually the top row
  // rather than something to hunt for in date order.
  const order = getShippingReconciliationOrders().find(o =>
    normalizeShippingOrderNumber(o.num) === normalizeShippingOrderNumber(orderNum));
  const ranked = order
    ? unlinkedExpenses
      .map(e => ({ e, score: (suggestPostageMatches(e, [order], { limit: 1 })[0]?.score) ?? -1 }))
      .sort((a, b) => b.score - a.score)
    : unlinkedExpenses.map(e => ({ e, score: -1 }));

  const rows = ranked.map(({ e, score }) => {
    const reference = String(e.ref || '').replace(/^shippo:/, '') || 'No reference';
    const amount = (Number(e.baseAmount) || Number(e.amount) || 0).toFixed(2);
    const recipientRaw = postageRecipientName(e);
    const recipient = escapeHtml(recipientRaw || 'Unknown recipient');
    const date = escapeHtml(e.date || '—');
    const hint = score >= 100
      ? '<span class="manual-link-hint strong">Likely match</span>'
      : score >= 65
        ? '<span class="manual-link-hint">Possible match</span>'
        : '';
    return `
      <tr class="shippo-link-row" data-key="${escapeHtml(postageExpenseKey(e))}" data-name="${escapeHtml(recipientRaw.toLowerCase())}">
        <td class="mono">${escapeHtml(reference.slice(0, 20))}${reference.length > 20 ? '…' : ''}</td>
        <td>${recipient}${hint}</td>
        <td>${date}</td>
        <td style="text-align:right; font-weight:600;">CA$${amount}</td>
        <td style="text-align:right; width:60px;">
          <button class="manual-link-btn" ${on.click('doManualShippoLink', String(orderNum), String(postageExpenseKey(e)))}>Link</button>
        </td>
      </tr>`;
  }).join('');

  const modalHtml = `
    <div id="manual-link-modal-backdrop" class="manual-link-backdrop" ${on.click(['$self'], ['closeManualShippoLinkModal'])}>
      <div class="manual-link-modal">
        <div class="manual-link-header">
          <div>
            <div class="manual-link-eyebrow">Link postage</div>
            <div class="manual-link-title">Attach a paid receipt → <span>${escapeHtml(orderNum)}</span></div>
          </div>
          <button class="manual-link-close" ${on.click('closeManualShippoLinkModal')} aria-label="Close">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="manual-link-body">
          <input type="text" class="manual-link-search" placeholder="Search by recipient surname…" ${on.input('filterManualShippoLinkRows', now('value'))} />
          ${rows ? `
            <div class="manual-link-table-container">
              <table class="manual-link-table">
                <thead>
                  <tr>
                    <th>Shippo ID</th>
                    <th>Recipient</th>
                    <th>Date</th>
                    <th style="text-align:right;">Amount</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody id="manual-link-modal-rows">
                  ${rows}
                </tbody>
              </table>
            </div>` : `<div class="manual-link-empty">Every postage receipt in your ledger is already linked to an order. Import from Shippo, or log a counter receipt in the Tax Centre, to see more here.</div>`}
        </div>
      </div>
    </div>`;

  const backdrop = document.createElement('div');
  backdrop.innerHTML = modalHtml;
  document.body.appendChild(backdrop.firstElementChild);
}

export function filterManualShippoLinkRows(query) {
  const tbody = $('manual-link-modal-rows');
  if (!tbody) return;
  const q = (query || '').toLowerCase().trim();
  tbody.querySelectorAll('.shippo-link-row').forEach(row => {
    const name = (row.dataset.name || '').toLowerCase();
    row.style.display = (!q || name.includes(q)) ? '' : 'none';
  });
}

export async function doManualShippoLink(orderNum, expenseKey) {
  // Keyed by identity, not by `ref`: a counter receipt is created with an
  // empty ref, so `e.ref === txRef` matched whichever ref-less expense came
  // first — and linked that one's money to this order.
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('Expense not found.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';
  try {
    await persistManualShippingLink(expense, orderNum, () => saveTaxCenter());
    showToast(`Linked ${orderNum} to ${label} ✓`);
    closeManualShippoLinkModal();
    screens.renderShippingAnalysisHub();

    const row = document.getElementById(`shipping-ledger-row-${escapeHtml(orderNum)}`);
    if (row) {
      row.classList.add('flash-highlight');
      setTimeout(() => row.classList.remove('flash-highlight'), 2000);
    }
  } catch (err) {
    console.error('doManualShippoLink failed', err);
    showToast('Could not save link. Please try again.', 'err');
  }
}

export function closeManualShippoLinkModal() {
  const el = $('manual-link-modal-backdrop');
  if (el) el.remove();
}

export async function unlinkShippoExpense(expenseKey) {
  const expense = findPostageByKey(TAX_CENTER.businessExpenses || [], expenseKey);
  if (!expense) {
    showToast('Expense not found.', 'err');
    return;
  }
  const label = String(expense.ref || '').replace('shippo:', '') || 'that receipt';

  delete expense.shippingOrderNumber;
  delete expense.shippingMatchMethod;
  expense.shippingMatchStatus = 'unmatched';

  try {
    await saveTaxCenter();
    showToast(`Unlinked ${label}`, 'ok');
    screens.renderShippingAnalysisHub();
    return true;
  } catch (err) {
    console.error('unlinkShippoExpense failed', err);
    showToast('Could not unlink. Please try again.', 'err');
  }
}
