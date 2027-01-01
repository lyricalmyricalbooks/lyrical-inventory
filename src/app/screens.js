// Every screen another screen may ask to draw itself or open a record (see core/screens.js). A new one goes here and in src/types/screens.d.ts.
import { offerScreens } from '../core/screens.js';
import { renderPhoneBooks } from '../features/all-books.js';
import { refreshAppSwitch } from '../features/app-switch.js';
import { renderArtistTransfers } from '../features/author-money.js';
import { renderCatalogList } from '../features/book-catalogue.js';
import { renderBookChecklist } from '../features/book-checklist.js';
import { renderExpenses } from '../features/book-expenses.js';
import { renderPaymentConfig } from '../features/book-payments.js';
import { renderLedger, setConTabCount } from '../features/bookshop-ledger.js';
import { openConsignPayment, updateReturnPreview } from '../features/bookshop-sales.js';
import { renderStores } from '../features/bookshops.js';
import { renderCustomersStat } from '../features/customers-stat.js';
import { renderProfitSharingBreakdown, updateDash } from '../features/dashboard.js';
import { renderPendingExpenses } from '../features/expense-card.js';
import { renderHist } from '../features/history-page.js';
import { openCreateInvoice, renderInvoices, viewInvoice } from '../features/invoices.js';
import { invoicesAwaitingReminder, sweepPaymentReminders } from '../features/payment-reminders.js';
import { reconcileSync } from '../features/payments-list.js';
import { renderProfitSettings } from '../features/profit-settings.js';
import { renderReviewInbox } from '../features/review-inbox.js';
import { refreshSettingsHome } from '../features/settings-home.js';
import { pruneScope, renderSheetsLog, updateBulkProgress } from '../features/sheets-bridge.js';
import { checkSheetsVersion } from '../features/sheets-connection.js';
import { sweepStripeInvoicePayments } from '../features/stripe-watch.js';
import { openSyncClashes } from '../features/sync-review.js';
import { openEditExpense } from '../features/tax-entries.js';
import { refreshAttentionSurfaces } from '../features/todo-screens.js';
import { noteBookAddedFromWebsite, noteWebsiteTodo, renderWebsiteLinkCard } from '../features/website-link.js';

export function startScreens() {
  offerScreens({
    renderPhoneBooks,
    refreshAppSwitch,
    renderArtistTransfers,
    renderCatalogList,
    renderBookChecklist,
    renderExpenses,
    renderPaymentConfig,
    renderLedger, setConTabCount,
    openConsignPayment, updateReturnPreview,
    renderStores,
    renderCustomersStat,
    renderProfitSharingBreakdown, updateDash,
    renderPendingExpenses,
    renderHist,
    openCreateInvoice, renderInvoices, viewInvoice,
    invoicesAwaitingReminder, sweepPaymentReminders,
    reconcileSync,
    renderProfitSettings,
    renderReviewInbox,
    refreshSettingsHome,
    pruneScope, renderSheetsLog, updateBulkProgress,
    checkSheetsVersion,
    sweepStripeInvoicePayments,
    openSyncClashes,
    openEditExpense,
    refreshAttentionSurfaces,
    noteBookAddedFromWebsite, noteWebsiteTodo, renderWebsiteLinkCard,
  });
}
