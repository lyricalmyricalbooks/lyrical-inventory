// What the buttons on a to-do item do: open the thing it is about, or deal with it on the spot. One handler serves every
// surface the items appear on, because those are redrawn whole each time and a listener per button would pile up.
import { openSyncConflicts } from './sync-review.js';
import { retrySyncNow } from '../core/book-saves.js';
import { changeBook } from '../actions/change-book.js';
import { BOOKS, states } from '../core/store.js';
import { openWebsiteDetailDiffs, openWebsiteShopBooks } from './app-switch.js';
import { forgetDismissedSignals, rememberDismissedSignal } from './attention.js';
import { openEditBookModal, switchBookModalTab } from './book-form.js';
import { setConSection } from './bookshop-ledger.js';
import { reviewNotification } from './notifications-panel.js';
import { openReviewInbox } from './review-inbox.js';
import { readPendingRefundReversals, reverseSalesWithUndo, writePendingRefundReversals } from './stripe-reversals.js';
import { openInvoiceFromAlert } from './stripe-watch.js';
import { taxCentre } from './taxcentre-door.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { _prefersReducedMotion, closeM, confirmDialog } from '../lib/modal.js';
import { readStoredList } from '../lib/stored-list.js';
import { STORE_REVERSAL_PENDING_KEY } from '../lib/store-reversals.js';
import { today } from '../lib/calendar-day.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { shopBoxes, taxDatesFeature } from '../core/lazy-screens.js';
import { screens } from '../core/screens.js';

const scrollBehavior = () => (_prefersReducedMotion() ? 'auto' : 'smooth');

// ── Putting an item away

/** @param {string} id */
function dismissTodoSignal(id) {
  if (!id) return;
  try {
    rememberDismissedSignal(id);
  } catch (e) {
    console.error('Could not dismiss that', e);
  }
  screens.refreshAttentionSurfaces();
  showToast('Dismissed — restore it anytime from the bottom of the list', 'ok', 3200);
}

export function restoreDismissedTodoSignals() {
  try {
    forgetDismissedSignals();
  } catch (e) {
    console.error('Could not restore dismissed items', e);
  }
  screens.refreshAttentionSurfaces();
  showToast('✓ Dismissed items are back', 'ok', 3000);
}

// ── Opening what it is about

/** The book-settings fields a to-do item can open straight onto. A fixed list: ids arrive as page data. */
const EDIT_BOOK_FIELDS = { cost: 'nb-prod', print: 'nb-max', isbn: 'nb-isbn', paylink: 'nb-payment-link' };

/** Open a book's settings with the missing field in view and ready to type in. @param {string} bookId @param {string} field */
export function openEditBookField(bookId, field) {
  if (!BOOKS[bookId]) return;
  openEditBookModal(bookId);
  const input = $(EDIT_BOOK_FIELDS[field] || '');
  if (!input) return;
  // The field may be on another tab than the one the window opens at.
  const tab = input.closest('[id^="book-panel-"]')?.id.replace('book-panel-', '');
  if (tab) switchBookModalTab(tab);
  setTimeout(() => {
    input.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
    if (typeof input.select === 'function' && (input.value === '—' || input.value === '0')) input.select();
  }, 80);
}

/**
 * Open the To-do tab on one item: scrolled into view and picked out for a
 * moment, so a link from a notification lands on the thing it was about
 * instead of the top of the list. Falls back to the list when the item has
 * since been dealt with.
 * @param {string} signalId
 */
export function openTodoItem(signalId) {
  switchTab('todo');
  setTimeout(() => {
    const rows = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#todo-groups .todo-row[data-signal]'));
    const row = [...rows].find(el => el.dataset.signal === signalId);
    if (!row) { showToast('That one is already dealt with — here is the rest of your to-do list'); return; }
    row.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    row.classList.add('is-spotlit');
    setTimeout(() => row.classList.remove('is-spotlit'), 2400);
  }, 60);
}

function openBookTab(bookId, tab, section) {
  // switchBook first: switchTab alone cannot leave the all-books screen.
  switchBook(bookId);
  if (!tab) return;
  setTimeout(() => {
    switchTab(tab);
    // Land on the part of the tab the item is about, not its first section.
    if (tab === 'consignment' && section) {
      setConSection(section);
      $(`${section}-section`)?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    }
  }, 50);
}

// ── Dealing with it on the spot

/** Tick one order off as sent, from the to-do list or the landing page. */
function markOrderSentFromTodo(bookId, num) {
  const row = (states[bookId]?.hist || []).find(h => h && h.num === num && h.chan === 'Website' && !h.voided);
  if (!row) { showToast('That order is no longer in your ledger', 'warn'); return; }
  if (row.shipped) { showToast(`${num} is already marked as sent`); screens.refreshAttentionSurfaces(); return; }
  changeBook(bookId, 'Order marked as sent', () => { row.shipped = true; row.shippedDate = today(); });
  screens.refreshAttentionSurfaces();
  screens.renderHist();
  pushAppAlert({
    id: 'order-marked-sent',
    icon: '📦',
    title: `${num} marked as sent`,
    detail: `${row.shipName || 'The customer'}’s order won’t be flagged as waiting any more.`,
    actionLabel: 'Undo',
    action: ['undoMarkOrderSent', bookId, num],
    log: false,
  });
}

/** @param {string} bookId @param {string} num */
export function undoMarkOrderSent(bookId, num) {
  dismissAppAlert('order-marked-sent');
  const row = (states[bookId]?.hist || []).find(h => h && h.num === num && h.chan === 'Website');
  if (!row || !row.shipped) return;
  changeBook(bookId, 'Order back on the waiting list', () => { delete row.shipped; delete row.shippedDate; });
  screens.refreshAttentionSurfaces();
  screens.renderHist();
  showToast(`${num} is back on the waiting list`);
}

// A printed-QR register sale whose payment the owner has now seen in Stripe.
// One checkout can span several books, so every row with that number clears.
function confirmPrintedQrArrived(num) {
  if (!num) return;
  let cleared = 0;
  for (const [bookId, s] of Object.entries(states)) {
    const waiting = (s?.hist || []).filter(h => h.num === num && !h.qrConfirmed && String(h.notes || '').startsWith('Stripe QR (printed code'));
    if (!waiting.length) continue;
    changeBook(bookId, 'Printed QR payment arrived', () => { waiting.forEach(h => { h.qrConfirmed = true; }); });
    cleared += waiting.length;
  }
  screens.refreshAttentionSurfaces();
  showToast(cleared ? '✓ Marked as paid' : 'Already marked as paid', 'ok');
}

async function reverseRefundedSales() {
  const refunds = readPendingRefundReversals();
  const all = [...refunds, ...readStoredList(STORE_REVERSAL_PENDING_KEY).filter(item => item.full)];
  if (!all.length) { showToast('Nothing left to reverse', 'ok'); return; }
  const copies = all.reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  const ok = await confirmDialog(
    `Reverse ${all.length} refunded sale${all.length === 1 ? '' : 's'}?\n\nThis puts ${copies} cop${copies === 1 ? 'y' : 'ies'} back in stock and takes the sale${all.length === 1 ? '' : 's'} out of your earnings. You can undo it straight afterwards.`,
    { title: 'Reverse refunded sales', okLabel: 'Reverse them' },
  );
  if (!ok) return;
  writePendingRefundReversals([]);
  try { localStorage.setItem(STORE_REVERSAL_PENDING_KEY, '[]'); } catch (_) { /* storage blocked */ }
  dismissAppAlert('stripe-refunds');
  dismissAppAlert('store-reversals');
  reverseSalesWithUndo(all, 'Refunded');
  screens.refreshAttentionSurfaces();
}

// Named actions from the automations. A fixed list, so nothing a publisher types can ever choose what runs.
const TODO_ACTIONS = {
  'mark-shipped': ({ bookId, num }) => markOrderSentFromTodo(bookId, num),
  // Receipts and labels the app found are reviewed one at a time in the review
  // inbox; `num` says which kind to open it on.
  'review-inbox': ({ num }) => openReviewInbox({ filter: num === 'receipt' || num === 'label' ? num : 'all' }),
  'file-ready-receipts': () => openReviewInbox({ filter: 'receipt' }),
  'receipt-inbox': () => openReviewInbox({ filter: 'receipt' }),
  'shipping-worklist': () => openReviewInbox({ filter: 'label' }),
  'shop-boxes': () => shopBoxes.call('openBox'),
  'tax-done': ({ num }) => taxDatesFeature.module()?.markTaxDone(num),
  'qr-arrived': ({ num }) => confirmPrintedQrArrived(num),
  'sync-conflicts': () => openSyncConflicts(),
  // The website's books that aren't in this app yet, on the Website orders card.
  'website-shop-books': () => openWebsiteShopBooks(),
  'website-detail-diffs': () => openWebsiteDetailDiffs(),
  'reverse-sales': () => reverseRefundedSales(),
};

// ── The one handler

/** @param {DOMStringMap} data what the pressed button carries (lib/todo-html.js fixAttrs) */
function followFix({ fix, fixBook = '', fixTab = '', fixNum = '', fixSection = '' }) {
  if (fix === 'retry-sync') retrySyncNow();
  // One invoice, or the Stripe payments waiting for a book: open the thing itself.
  else if (fix === 'invoice' && fixNum) openInvoiceFromAlert(fixNum);
  else if (fix === 'payments') void window.openMoneyRecord?.({ to: 'payments' });
  // Money work waiting: the bank check, or one year's Stripe fees.
  else if (fix === 'money' && fixTab) void window.openMoneyRecord?.(fixNum ? { to: fixTab, year: fixNum } : { to: fixTab });
  else if (fix === 'tab' && fixTab) switchTab(fixTab);
  else if (fix === 'book' && fixBook) openBookTab(fixBook, fixTab, fixSection);
  else if (fix === 'edit-book' && fixBook) openEditBookField(fixBook, fixTab);
  else if (fix === 'taxcenter') {
    switchTab('taxcenter');
    if (fixTab) setTimeout(() => taxCentre.call('switchTaxCenterSubTab', fixTab), 50);
  } else if (fix === 'action' && Object.hasOwn(TODO_ACTIONS, fixTab)) TODO_ACTIONS[fixTab]({ bookId: fixBook, num: fixNum });
}

/** Once, as the app starts. */
export function startTodoActions() {
  document.addEventListener('click', (event) => {
    const target = /** @type {Element} */ (event.target);
    const find = (selector) => /** @type {HTMLElement | null} */ (target.closest?.(selector) || null);
    const dismissBtn = find('[data-dismiss-signal]');
    if (dismissBtn) { dismissTodoSignal(dismissBtn.dataset.dismissSignal); return; }

    const todoBtn = find('[data-open-todo]');
    const btn = todoBtn || find('[data-fix]');
    if (!btn) return;
    // Count the message it came from as seen, and get the notifications window
    // out of the way of where the button leads.
    if (btn.dataset.notifKind) reviewNotification(btn.dataset.notifKind);
    if (btn.closest('#m-notifications')) closeM('notifications');
    if (todoBtn) openTodoItem(todoBtn.dataset.openTodo);
    else followFix(btn.dataset);
  });
}
