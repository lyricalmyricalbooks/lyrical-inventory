// Going from page to page, and from book to book.
import { bookNetScreen, intelScreen, moneyScreen, openCallScreen, sheetsTab } from '../core/lazy-screens.js';
import { isAuthor } from '../core/session.js';
import { usePracticeSheet, useRealSheet } from '../core/sheet-address.js';
import { BOOKS, BOOK_LIST, activeBook, isSafeKey, setActiveBook } from '../core/store.js';
import { showHelperDesk } from './helper-desk.js';
import { scheduleTodoBadgeRefresh } from './repaint.js';
import { pressPasses } from '../lib/actions.js';
import { triggerCardAnimations } from '../lib/card-animations.js';
import { $ } from '../lib/dom.js';
import { guardScreen } from '../lib/guarded-screen.js';
import { AUTHOR_ONLY_TABS, PUBLISHER_ONLY_TABS } from '../lib/help-guide.js';
import { escapeHtml } from '../lib/html.js';
import { getBookCurrencyCode, putCurrencyFirst } from '../lib/money.js';
import { notePageOpened } from './phone-door.js';
import { createPhonePageMemory } from '../lib/phone-workspace.js';
import { isTestBook } from '../lib/test-book.js';
import { updateAllOverview } from '../features/all-books.js';
import { renderArtistReimburseBanner } from '../features/author-owed.js';
import { bookDotStyle, coverHtml } from '../features/bento.js';
import { applyBookAccentTokens } from '../features/book-accent.js';
import { renderExpenses, updateExpenseForm } from '../features/book-expenses.js';
import { closeBookDropdown } from '../features/book-menu.js';
import { renderLedger } from '../features/bookshop-ledger.js';
import { renderStores } from '../features/bookshops.js';
import { renderCustomers } from '../features/customers.js';
import { updateDash } from '../features/dashboard.js';
import { renderPendingExpenses } from '../features/expense-card.js';
import { activePOSSubTab, switchPOSSubTab } from '../features/fair-setup.js';
import { updateHeader } from '../features/header-figures.js';
import { closeHeaderMenus, closeSideAccount } from '../features/header-menus.js';
import { openHelpPage } from '../features/help-page.js';
import { renderHist } from '../features/history-page.js';
import { renderInvoices } from '../features/invoices.js';
import { updateManualForm } from '../features/manual-sale.js';
import { isInMoney, renderMoneyStrip } from '../features/money-nav.js';
import { syncMoreNavState } from '../features/more-sheet.js';
import { setPageHead } from '../features/page-head.js';
import { renderAllQRCodes, renderAuthorQRPage } from '../features/payment-qr.js';
import { renderReconcile } from '../features/payments-list.js';
import { refreshPhoneSegs } from '../features/phone-forms.js';
import { fairSetAwake, renderPOS, renderPOSFxStatus } from '../features/pos.js';
import { updateProfileTabs } from '../features/practice-books.js';
import { renderProfitSettings } from '../features/profit-settings.js';
import { syncRoleUI, updateRoleToggleButton } from '../features/role-view.js';
import { activeSettingsSubTab, switchSettingsSubTab } from '../features/settings-home.js';
import { loadGasCode, renderSheetsLog } from '../features/sheets-bridge.js';
import { _cloudStatusCache, refreshCloudStatus, updateSheetsBadge } from '../features/sheets-connection.js';
import { shippingScreen } from '../features/shipping-door.js';
import { refreshSyncConflictUi } from '../features/sync-review.js';
import { refreshTaxCentreRates } from '../features/tax-rates.js';
import { openTaxCentre, taxCentre } from '../features/taxcentre-door.js';
import { renderTodayHub } from '../features/today-page.js';
import { renderTodoTab } from '../features/todo-screens.js';
import { renderWebAnalytics } from '../features/web-analytics.js';
import { renderOrders } from '../features/website-orders.js';

const phonePages = createPhonePageMemory(window);

export function switchBook(bookId) {
  if (!isSafeKey(bookId)) return;
  // Author sessions are locked to a single book; never switch them.
  if (isAuthor() && bookId !== activeBook) return;
  // If a non-'all' bookId no longer exists (e.g. just deleted), fall back to 'all'.
  if (bookId !== 'all' && !BOOKS[bookId]) bookId = 'all';
  closeBookDropdown();
  setActiveBook(bookId);
  // Update custom dropdown label + dot
  const label = $('book-dropdown-label');
  const dot = $('book-dropdown-dot');
  if (dot) dot.hidden = bookId === 'all';
  if (bookId === 'all') {
    if (label) label.textContent = 'All books';
  } else {
    const book = BOOKS[bookId];
    if (label) label.textContent = book.title;
    if (dot) dot.style.cssText = bookDotStyle(bookId);
    // Put the book's own currency first in the price pickers.
    putCurrencyFirst($('m-price-cur'), getBookCurrencyCode(book));
    putCurrencyFirst($('exp-cur'), getBookCurrencyCode(book));
  }
  // Highlight active item in menu (buildBookSwitcher() also rebuilds this fresh
  // on next open, but keep it in sync in case the menu is still in the DOM).
  document.querySelectorAll('.book-dd-item').forEach(el => {
    const isActive = el.dataset.id === bookId;
    el.classList.toggle('active', isActive);
    el.setAttribute('aria-selected', String(isActive));
  });

  // Point the Sheets address at the mock or the real sheet FIRST, before any
  // screen is drawn: if drawing failed after this point, sales recorded next
  // must still go to the right sheet (test sales never to the real one).
  // Also syncs the Active Book / Test Profile tabs.
  const testBook = BOOK_LIST.find(isTestBook);
  if (testBook && bookId === testBook.id) {
    updateProfileTabs('test');
    usePracticeSheet();
  } else {
    updateProfileTabs('active');
    if (bookId !== (testBook ? testBook.id : '')) {
      window.lastActiveBookId = bookId;
    }
    useRealSheet();
  }

  if (bookId === 'all') {
    // Show combined overview, hide per-book tabs
    document.querySelectorAll('.tab-panel').forEach(p => { p.classList.remove('active'); p.style.display = 'none'; });
    const overview = $('tab-all-overview');
    if (overview) { overview.classList.add('active'); overview.style.display = 'block'; }
    $('tab-bar').style.display = 'none';
    // All-books overview isn't a sidebar destination; clear active nav + title.
    document.querySelectorAll('.snav.active').forEach(b => b.classList.remove('active'));
    setPageHead('all-overview', 'All books');
    applyBookAccentTokens('all');
    guardScreen('all-overview', updateAllOverview);
    guardScreen('header', updateHeader);
    syncMoreNavState('all-overview');
    notePageOpened('all-overview');
  } else {
    $('tab-bar').style.display = '';
    applyBookAccentTokens(bookId);
    switchTab('dashboard');
    guardScreen('header', updateHeader);
  }
  sheetsTab.call('updateSheetsTabUI');

  updateRoleToggleButton();
  syncRoleUI();
  triggerCardAnimations();
}

// ── TABS
// Friendly destination labels for the publisher app-shell top bar (#shell-page-title).
// Pages with their own row in Settings instead of a place in the menu: Settings stays lit on them.
const IN_SETTINGS = new Set(['booknet', 'backups']);

const SHELL_TAB_LABELS = {
  'all-overview': 'All books',
  dashboard: 'Books', website: 'Website orders', manual: 'Add a sale',
  consignment: 'Bookshops', history: 'History', expenses: 'Expenses',
  pos: 'Sell', money: 'Money', taxcenter: 'Tax Centre', receipts: 'Receipts', reconcile: 'Stripe', qrcodes: 'QR codes',
  customers: 'Customers', opencall: 'Open Call', sheets: 'Settings', backups: 'Backups',
  myqr: 'My QR Code', webanalytics: 'Web analytics', shipping: 'Shipping',
  booknet: 'BookNet', todo: 'To-do', intel: 'Intelligence', today: 'Today', help: 'Help'
};

// What each page draws when it is opened. Some also bring in the part of the app they need.
const DRAW_ON_ARRIVAL = {
  dashboard: () => { updateDash(); renderArtistReimburseBanner(); renderPendingExpenses(); },
  today: () => renderTodayHub(),
  manual: () => { refreshPhoneSegs(); updateManualForm(); },
  history: () => renderHist(),
  // The queue and its counts are drawn on every visit: orders applied since the last one must not still show as new.
  website: () => renderOrders(),
  consignment: () => { renderStores(); renderLedger(); renderInvoices(); },
  // The reimbursement banner is on this page as well as the dashboard.
  expenses: () => { renderExpenses(); renderArtistReimburseBanner(); updateExpenseForm(); },
  opencall: () => openCallScreen.call('renderOpenCall'),
  money: () => moneyScreen.call('renderMoney'),
  reconcile: () => renderReconcile(),
  customers: () => renderCustomers(),
  receipts: () => taxCentre.call('renderReceiptsPage'),
  taxcenter: () => { openTaxCentre(); refreshTaxCentreRates(); },
  sheets: () => {
    loadGasCode(); renderSheetsLog(); renderProfitSettings(); updateSheetsBadge(); switchSettingsSubTab(activeSettingsSubTab);
    sheetsTab.call('updateSheetsTabUI');
    if (!_cloudStatusCache.loaded) void refreshCloudStatus();
  },
  qrcodes: () => renderAllQRCodes(),
  booknet: () => bookNetScreen.call('renderBookNet'),
  myqr: () => renderAuthorQRPage(),
  pos: () => { renderPOS(); renderPOSFxStatus(); switchPOSSubTab(activePOSSubTab); },
  webanalytics: () => renderWebAnalytics(),
  shipping: () => shippingScreen.call('initShippingTab'),
  todo: () => renderTodoTab(),
  intel: () => intelScreen.call('renderIntel'),
  backups: () => refreshSyncConflictUi(),
  help: () => openHelpPage(),
};

export function switchTab(name) {
  // publisher-only tabs redirect authors to dashboard
  if (isAuthor() && PUBLISHER_ONLY_TABS.has(name)) name = 'dashboard';
  // publisher redirected away from author-only myqr tab
  if (!isAuthor() && AUTHOR_ONLY_TABS.has(name)) name = 'dashboard';
  // a page the app no longer has (a link saved before it was taken out) opens the dashboard, not a blank screen
  if (!$('tab-' + name)) name = 'dashboard';

  const phoneScope = `${isAuthor() ? 'author' : 'publisher'}:${activeBook}:`;
  const previousPanel = document.querySelector('.tab-panel.active');
  phonePages.leave(previousPanel ? previousPanel.dataset.phoneViewKey || phoneScope + previousPanel.id : null);
  if (previousPanel?.id === 'tab-receipts' && name !== 'receipts' && typeof window.closeEmailReceiptImportModal === 'function') {
    window.closeEmailReceiptImportModal();
  }

  // Dashboard in All books is the combined inventory overview, not a book panel.
  if (name === 'dashboard' && activeBook === 'all') {
    switchBook('all');
    const overviewKey = phoneScope + 'tab-all-overview';
    if ($('tab-all-overview')) $('tab-all-overview').dataset.phoneViewKey = overviewKey;
    phonePages.enter(overviewKey);
    return;
  }
  notePageOpened(name);

  const needsBook = activeBook === 'all' && BOOK_SCOPED_TABS.has(name);

  // Selecting a destination closes any open header category menu (and the
  // sidebar footer account menu, if open).
  closeHeaderMenus();
  closeSideAccount();

  const home = IN_SETTINGS.has(name) ? 'sheets' : isInMoney(name) ? 'money' : name;
  document.querySelectorAll('.tab-btn, .header-action-btn, .header-menu-item, .snav, .mnav-btn').forEach((b) => {
    b.classList.toggle('active', pressPasses(b, home));
  });

  syncMoreNavState(name);

  // Keep the active sidebar item visible if the rail overflows on short screens
  // (no-op when the sidebar/active item is absent — e.g. authors / mobile).
  document.querySelector('#pub-sidebar .snav.active')?.scrollIntoView({ block: 'nearest' });

  setPageHead(name, SHELL_TAB_LABELS[isInMoney(name) ? 'money' : name]);

  // Reflect the active destination on the parent category trigger so a grouped
  // tool (e.g. Payments under Money) still lights its menu button.
  document.querySelectorAll('.header-menu').forEach((m) => {
    m.classList.toggle('has-active', !!m.querySelector('.header-menu-item.active'));
  });

  // Hide all tab panels 
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.remove('active');
    p.style.display = 'none';
  });

  const overview = $('tab-all-overview');
  if (overview) {
    overview.classList.remove('active');
    overview.style.display = 'none';
  }

  const panel = $(needsBook ? 'tab-select-book' : 'tab-' + name);
  if (panel) { panel.style.display = 'block'; panel.classList.add('active'); }
  // Return to this page's own position after its content is rendered.
  const phoneViewKey = phoneScope + (panel?.id || name);
  if (panel) panel.dataset.phoneViewKey = phoneViewKey;
  phonePages.enter(phoneViewKey);
  renderMoneyStrip();

  if (needsBook) {
    showBookChoice(name);
    return;
  }

  // The panel is already showing; draw it. A failure here must not leave the
  // rest of the switch undone (Fair Mode's keep-awake, below) or fail silently.
  guardScreen('tab:' + name, () => {
    DRAW_ON_ARRIVAL[name]?.();
    showHelperDesk(name);
  });
  fairSetAwake(name === 'pos');
  scheduleTodoBadgeRefresh();
}

const BOOK_SCOPED_TABS = new Set(['website', 'manual', 'consignment', 'history', 'expenses', 'opencall']);

function showBookChoice(tabName) {
  const descriptions = {
    website: 'Its website orders open next.',
    manual: 'The one you sold.',
    consignment: 'The shops that hold it open next.',
    history: 'Every sale of it opens next.',
    expenses: 'What was spent on it opens next.',
    opencall: 'The people in it open next.',
  };
  const description = $('select-book-description');
  if (description) description.textContent = descriptions[tabName] || 'Choose the title you want to work with.';
  const actions = $('select-book-actions');
  if (!actions) return;
  actions.replaceChildren();
  const books = BOOK_LIST.filter(book => !isTestBook(book));
  const count = $('select-book-count');
  if (count) count.textContent = `${books.length} ${books.length === 1 ? 'title' : 'titles'}`;
  books.forEach((book) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'book-choice-card';
    button.innerHTML = `${coverHtml(book, BOOK_LIST.indexOf(book))}
      <span class="book-choice-details"><span class="book-choice-title">${escapeHtml(book.title)}</span>
      <span class="book-choice-author">${escapeHtml(book.author || 'View this title')}</span></span>
      <span class="book-choice-arrow" aria-hidden="true">›</span>`;
    button.setAttribute('aria-label', `${book.title} —${SHELL_TAB_LABELS[tabName]}`);
    button.addEventListener('click', () => {
      switchBook(book.id);
      switchTab(tabName);
    });
    actions.appendChild(button);
  });
  if (!books.length) actions.textContent = 'Your catalogue is empty. Add a book in Sheets settings to get started.';
}
