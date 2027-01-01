// The shop helper's desk: fetched once the publisher opens Intelligence or has it switched on, and told what the app knows.
import { catalogLoadFailed } from '../core/catalogue.js';
import { intelScreen, quickLogFeature } from '../core/lazy-screens.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { startupPreviewActive } from '../core/startup-state.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { today } from '../lib/calendar-day.js';
import { hasBackend, isCloudRoute, queueSheetsOutbox } from '../lib/cloud-api.js';
import { storageGet } from '../lib/safe-storage.js';
import { loadFxHistory } from '../lib/sale-fx.js';
import { getLocalStorage } from '../lib/sync-queue-store.js';
import { showToast } from '../lib/toast.js';
import { fixControlHtml } from '../lib/todo-html.js';
import { attentionInput, visibleAttentionResult } from '../features/attention.js';
import { onlineCopies } from '../features/backups.js';
import { removeBookExpense, renderExpenses } from '../features/book-expenses.js';
import { updateDash } from '../features/dashboard.js';
import { openFairKitModal } from '../features/fair-setup.js';
import { remindInvoiceFromList } from '../features/payment-reminders.js';
import { saveReceiptBestEffort } from '../features/receipts-door.js';
import { postToSheets } from '../core/sheet-queue.js';
import { openSyncClashes } from '../features/sync-review.js';
import { openEditBookField, openTodoItem } from '../features/todo-actions.js';
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { cloud } from '../data/cloud.js';

export function showHelperDesk(name) {
  if (TEST_PROFILE_ACTIVE || !(name === 'intel' || window.shopAgent || storageGet('lm-agent-enabled') === '1')) return;
  if (!isPublisherSession() || isAuthor()) { window.shopAgent?.hide(); return; }
  import('../agent/desk.js').then(({mount}) => mount({
    allowed: () => isPublisherSession() && !isAuthor() && !window.isAuthor?.(),
    ready: () => !catalogLoadFailed && !startupPreviewActive() && !TAX_CENTER?._preview,
    context: () => ({books:BOOKS, states, today:today(), input:attentionInput(), activeBook}),
    monthEndFeeds: () => {
      const safeRead = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
      const storage = safeRead(() => getLocalStorage(), null);
      return {
        systemBackups: onlineCopies(),
        fxHistory: safeRead(() => loadFxHistory(storage), {}),
        bigCartelOrdersCache: safeRead(() => storage?.getItem?.('lm-bigcartel-orders-cache') || null, null),
        stripeFeesReport: safeRead(() => storage?.getItem?.('lm-stripe-fees-report') || null, null),
        authorSubmissions: window.authorSubmissions || null,
        syncConflictCount: safeRead(() => openSyncClashes().length, 0),
      };
    },
    intel: () => intelScreen.get(), switchTab, switchBook, editBook: openEditBookField, openTodoItem, openFairKitModal, attention: visibleAttentionResult, remindInvoice: remindInvoiceFromList,
    fixControl: (fix, cls) => fixControlHtml(fix, cls),
    sheets: () => sheetsUrl,
    hasSheets: () => hasBackend('sheets', sheetsUrl),
    isFirestoreBook: (bookId) => !!cloud.bookIsMoved?.(bookId),
    bankData: () => {
      try {
        const uid = cloud.auth?.currentUser?.uid || '';
        return JSON.parse(localStorage.getItem(`lyrical-bank-check-v1:${uid}`) || 'null');
      } catch { return null; }
    },
    saveReceipt: (file, bookTitle, meta) => saveReceiptBestEffort(file, bookTitle, meta),
    exportExpenseRow: async (payload) => {
      if (isTestBookId(payload?.book)) return { skipped: true };
      if (isCloudRoute('sheets')) {
        const out = await queueSheetsOutbox(payload.sheetsId, payload);
        return out?.skipped ? out : { queued: true };
      }
      if (!sheetsUrl) throw Object.assign(Error('No Google Sheet connected'), { definite: true });
      try {
        return await postToSheets({
          version: 2,
          eventId: payload.sheetsId,
          action: 'add',
          sentAt: new Date().toISOString(),
          payload,
        }, sheetsUrl, { simulate: false });
      } catch (err) {
        const msg = String(err?.message || '');
        if (/rejected/i.test(msg)) err.definite = true;
        throw err;
      }
    },
    sheetRowState: (id) => cloud.sheetsOutboxState?.(id),
    removeExpense: removeBookExpense,
    onExpenseSaved: (bookId, expense) => {
      const st = states[bookId];
      if (!st) return;
      st.expenses ||= [];
      if (!st.expenses.some(e => e && e.operationId === expense.operationId)) {
        st.expenses.unshift(expense);
      }
      if (activeBook === bookId) renderExpenses();
      updateDash();
    },
    quick: () => quickLogFeature.get(), showToast,
  })).catch(e => console.warn('Agent unavailable',e));
}
