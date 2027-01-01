// The app's start-up, and nothing else: it loads the parts, tells them about each other and starts them in order.
// A page's own code is in features/, what the whole app knows is in core/, and going from page to page is in app/.

// Must stay the first import: isolates the Test Profile before anything else runs.
import './test-profile-boot.js';
// Next, so a fault while the rest of the app loads is caught too.
import { describeAppInErrors, reportClientError } from './lib/client-errors.js';
// The app's one look, shared with the website's admin (src/styles/CLAUDE.md).
import './styles/index.css';
import './firebase.js';
import { cloud } from './data/cloud.js';
import { onCatalogueSaved } from './core/catalogue.js';
import { startNavigation } from './core/navigation.js';
import { authorIsSignedIn } from './core/session.js';
import { activeBook } from './core/store.js';
import { startTaxBook, TAX_CENTER } from './core/tax-book.js';
import { watchAccentPickers } from './lib/accent-preview.js';
import { startDeviceSpaceWatch } from './lib/device-space.js';
import { $ } from './lib/dom.js';
import { initFolioIcons } from './lib/folio-icons.js';
import { installGasAuth } from './lib/gas-auth.js';
import { initPhoneLayouts } from './lib/phone-layout.js';
import { initPhoneWorkspace, observeSidebarBadges } from './lib/phone-workspace.js';
import { initStickyOffset } from './lib/sticky-header.js';
import { startAllBooks, updateAllOverview } from './features/all-books.js';
import { startAppSearch } from './features/app-search.js';
import { startAppSwitch } from './features/app-switch.js';
import { startAppUpdates } from './features/app-update.js';
import { startAuthorApprovals } from './features/author-approvals.js';
import { startAuthorMoney } from './features/author-money.js';
import { startAuthorOwed } from './features/author-owed.js';
import { startBookMenu } from './features/book-menu.js';
import { initBookshops } from './features/bookshop-ledger.js';
import { startChannelChart } from './features/channel-chart.js';
import { startBookChecklist } from './features/book-checklist.js';
import { startCloudCosts } from './features/cloud-costs.js';
import { startConsignmentTable } from './features/consignment-table.js';
import { startEditEntry } from './features/edit-entry.js';
import { startExpenseCard } from './features/expense-card.js';
import { initFairSetup } from './features/fair-setup.js';
import { startGratuity } from './features/gratuity.js';
import { updateHeader } from './features/header-figures.js';
import { startHeaderMenus } from './features/header-menus.js';
import { startHelpPage } from './features/help-page.js';
import { startHistoryPage } from './features/history-page.js';
import { startManualSale } from './features/manual-sale.js';
import { startMoneyOpeners } from './features/money-openers.js';
import { drawMoneyMenu } from './features/money-nav.js';
import { refreshMoreDot, startMoreSheet } from './features/more-sheet.js';
import { startNotifications } from './features/notifications-panel.js';
import { startDropLists } from './features/drop-lists.js';
import { refreshPhoneSegs, startPhoneForms } from './features/phone-forms.js';
import { startDatePicker } from './lib/date-picker.js';
import { startHoverTips } from './lib/hover-tips.js';
import { initPos } from './features/pos.js';
import { startPracticeBooks } from './features/practice-books.js';
import { startRoleView } from './features/role-view.js';
import { startSalesImport } from './features/sales-import.js';
import { startSheetRestore } from './features/sheet-restore.js';
import { refreshCloudStatus, startSheetsConnection } from './features/sheets-connection.js';
import { startStockTransfer } from './features/stock-transfer.js';
import { reportMergeOutcome, startSyncReview } from './features/sync-review.js';
import { startSyncStatus } from './features/sync-status.js';
import { initTaxEntries } from './features/tax-entries.js';
import { setRatesUpdating } from './features/tax-rates.js';
import { processRecurringExpenses } from './features/tax-records.js';
import { startTheme } from './features/theme-controls.js';
import { renderTodayLedger } from './features/today-page.js';
import { startTodoActions } from './features/todo-actions.js';
import { startTodoScreens } from './features/todo-screens.js';
import { startWebAnalytics } from './features/web-analytics.js';
import { scheduleWebsiteFeedPublish } from './features/website-link.js';
import { startActions } from './app/actions.js';
import { startIntegrations } from './app/integrations.js';
import { startLoadBooks } from './app/load-books.js';
import { lastChanges } from './actions/change-book.js';
import { startMoveToFirestore } from './app/move-to-firestore.js';
import { switchBook, switchTab } from './app/pages.js';
import { startPageNames } from './app/page-names.js';
import { startPopUps } from './app/pop-ups.js';
import { renderAll, renderCurrent, scheduleRender, startRepaint } from './app/repaint.js';
import { startScreens } from './app/screens.js';
import { initStartup, startSignIn } from './app/sign-in.js';

// Tells the boot watchdog in index.html that the bundle and every import it needs loaded, so it stands down instead of
// reporting a failed start.
window.__lmAppLoaded = true;
describeAppInErrors({ role: () => (authorIsSignedIn() ? 'author' : 'anon'), book: () => activeBook, changes: lastChanges });
installGasAuth(() => cloud.getIdToken());

// ── How the pieces reach each other
startNavigation({ switchTab, switchBook, renderAll, renderCurrent, scheduleRender, updateAllOverview, updateHeader });
startScreens();
startActions();
startLoadBooks();
startRepaint();
startTaxBook({ postRecurring: processRecurringExpenses, ratesUpdating: setRatesUpdating });
// A reprint changes a book's print run, and so the stock the website follows.
onCatalogueSaved(() => scheduleWebsiteFeedPublish('all'));
startSyncStatus({
  redraw: renderCurrent,
  merged: reportMergeOutcome,
  problem: reportClientError,
  // Today's "waiting to upload" line follows the queue as it fills and drains.
  follow: () => { if ($('tab-today')?.classList.contains('active')) renderTodayLedger(); },
});
startSyncReview();
startMoveToFirestore();

// ── The frame around every page. This file is fetched after the page is read, so nothing here waits for it.
initPhoneWorkspace(document.getElementById('pw-app'));
// Body, not #pw-app: the pop-up windows are siblings of the app shell.
initPhoneLayouts(document.body);
initFolioIcons(document.body);
startTheme();
startAppUpdates();
// Twice a day: is this device running out of room for the app?
startDeviceSpaceWatch();
watchAccentPickers(['nb-accent', 'pb-accent']);
// The height of the app's header, so a table's column labels can stay just below it.
initStickyOffset();
startBookMenu();
startHeaderMenus();
startRoleView();
startMoreSheet();
// Badges light up when a sync or a background check finishes, not only when the owner changes page, so the More dot follows them.
observeSidebarBadges(document.getElementById('pub-sidebar'), refreshMoreDot);
refreshPhoneSegs();
startPhoneForms();
startDropLists();
startDatePicker();
startHoverTips();
startPopUps();
// The Website · Inventory switcher, and links from the website to one of its orders (#website-order=<id>).
startAppSwitch();
// One search box (top bar, Ctrl/⌘ K, "/"): this app's books and the website's.
startAppSearch({ moneySources: () => ({ businessExpenses: TAX_CENTER.businessExpenses || [] }) });

// ── The pages
startAllBooks();
startConsignmentTable();
startChannelChart();
startTodoScreens();
startTodoActions();
startNotifications();
startHistoryPage();
startSalesImport();
startManualSale();
startEditEntry();
startGratuity();
startBookChecklist();
startStockTransfer();
startExpenseCard();
startAuthorOwed();
startAuthorApprovals();
startAuthorMoney();
startMoneyOpeners();
drawMoneyMenu();
initBookshops();
initTaxEntries();
initPos();
initFairSetup();
startWebAnalytics();
startHelpPage({ openTab: switchTab });
startPracticeBooks({ switchBook });
startIntegrations();
startSheetRestore();
startSheetsConnection();
startCloudCosts();
document.addEventListener('firebase-ready', () => { void refreshCloudStatus(); }, { once: true });
startPageNames();

// ── Sign-in, and then the books
startSignIn();
if (cloud.ready) { initStartup(); }
else { document.addEventListener('firebase-ready', initStartup); }
