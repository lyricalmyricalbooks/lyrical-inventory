// Drawing the page on screen again after something changed: only the page being looked at, and once for a burst of changes.
import { bookNetScreen, moneyScreen } from '../core/lazy-screens.js';
import { visibleTabName } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { activeBook, onBookEvent } from '../core/store.js';
import { refreshing } from '../lib/draw.js';
import { guardScreen } from '../lib/guarded-screen.js';
import { updateAllOverview } from '../features/all-books.js';
import { refreshAppSwitch } from '../features/app-switch.js';
import { renderArtistReimburseBanner } from '../features/author-owed.js';
import { renderExpenses } from '../features/book-expenses.js';
import { renderLedger } from '../features/bookshop-ledger.js';
import { renderStores } from '../features/bookshops.js';
import { _revMemo, updateDash } from '../features/dashboard.js';
import { renderPendingExpenses } from '../features/expense-card.js';
import { updateHeader } from '../features/header-figures.js';
import { renderHist } from '../features/history-page.js';
import { renderInvoices } from '../features/invoices.js';
import { scheduleMoneyOutSheetSync } from '../features/sheets-bridge.js';
import { renderTodaySoFar } from '../features/today-page.js';
import { renderTodoTab, updateTodoBadge } from '../features/todo-screens.js';
import { renderOrders } from '../features/website-orders.js';
import { cloud } from '../data/cloud.js';

// Which renderers own which tab.
//
// Checked against index.html: every one of these writes only into the panel of
// the tab it is listed under. renderArtistReimburseBanner appears twice because
// it genuinely writes into both the dashboard and the expenses panel.
//
// Nothing else in the app renders into a book tab, so a tab that is not on
// screen gains nothing from being rebuilt.
const TAB_RENDERERS = {
  dashboard: () => { updateDash(); renderArtistReimburseBanner(); renderPendingExpenses(); },
  // The scan strip counts are per-book and go stale the moment an order is
  // applied, so the queue has to repaint on a state change like every other
  // visible tab. Cheap: this only fires while Website orders is on screen.
  website: () => { renderOrders(); },
  consignment: () => { renderStores(); renderLedger(); renderInvoices(); },
  history: () => { renderHist(); },
  expenses: () => { renderExpenses(); renderArtistReimburseBanner(); },
};

export function renderAll() {
  _revMemo.clear();
  // Each step is guarded so one broken panel can't stop the header, the To-do
  // badge and the action banner from updating on every sync after it.
  if (visibleTabName() === 'today') guardScreen('today-so-far', renderTodaySoFar);
  if (activeBook === 'all') {
    // The To-do tab is reached from the all-books screen, so it sits inside this
    // branch rather than in TAB_RENDERERS below — which never runs while
    // activeBook is 'all'. Without this it would go stale the moment a sale or a
    // restock changed the very thing it is reporting on.
    if (visibleTabName() === 'todo') guardScreen('tab:todo', renderTodoTab);
    else guardScreen('all-overview', updateAllOverview);
    guardScreen('header', updateHeader);
    return;
  }
  // Only the visible tab. This used to rebuild all eight panels on every state
  // change, so recording a sale at a market walked the full history and the
  // full consignment ledger to repaint panels nobody was looking at — on the
  // POS tab, which is not in this map at all, every one of those eight was
  // pure waste. switchTab() already renders a tab when you arrive at it, so
  // the hidden ones lose nothing by being left alone.
  const render = TAB_RENDERERS[visibleTabName()];
  if (render) guardScreen('tab:' + visibleTabName(), render);
  scheduleTodoBadgeRefresh();
}

// The sidebar To-do badge and notification bell are otherwise only repainted
// from the all-books screen, so a sale inside a book (or a synced change) left
// them stale. One trailing refresh after the burst of renders, off the sale's
// critical path.
let _todoBadgeTimer = null;

export function scheduleTodoBadgeRefresh() {
  if (isAuthor() || _todoBadgeTimer) return;
  _todoBadgeTimer = setTimeout(() => {
    _todoBadgeTimer = null;
    try { updateTodoBadge(); } catch (e) { console.warn('[todo badge] refresh failed', e); }
  }, 400);
}

export function renderCurrent() {
  if (activeBook === 'all') { guardScreen('all-overview', updateAllOverview); guardScreen('header', updateHeader); }
  else renderAll();
  if (visibleTabName() === 'money') guardScreen('tab:money', () => moneyScreen.module()?.renderMoney());
  if (visibleTabName() === 'booknet') guardScreen('tab:booknet', () => bookNetScreen.module()?.refreshBookNet());
  // A sale the website shipped (or a new one) changes the switcher's count.
  try { refreshAppSwitch(); } catch (_) { /* next render picks it up */ }

  // Firestore DB status indicator update
  const fsBtn = document.getElementById('fs-toggle-btn');
  if (fsBtn && activeBook && activeBook !== 'all') {
    const isFS = cloud.bookIsMoved(activeBook);
    if (isFS) {
      fsBtn.innerHTML = '✓ Using Firestore<br><span style="font-size:12.5px;font-weight:normal">Click to fallback to old Database</span>';
      fsBtn.className = 'btn';
      fsBtn.style.background = '#e8f5e9';
      fsBtn.style.color = '#2e7d32';
      fsBtn.style.borderColor = '#c8e6c9';
    } else {
      fsBtn.innerHTML = 'Enable Firestore Mode';
      fsBtn.className = 'btn gold';
      fsBtn.style = '';
    }
  }
}

// Coalesce bursts of render requests into a single paint. Firestore delivers
// each watched doc as its own snapshot, so a single remote save can fire the
// watch callback many times in a few milliseconds; without this, each one
// triggers a full renderCurrent(). rAF collapses all of them into one render
// on the next frame. State is mutated synchronously before each call, so the
// single deferred render always reflects the latest data.
// What follows a change to a book, in one place. Actions announce the change
// once (saveState, the live listener — see core/store.js); they no longer each
// have to remember the sheet sync and the header.
//
// The header counts, the To-do badge, the needs-you line and the app
// switcher's count sit outside every tab. They and the page that is showing
// follow any change to the book on screen, whoever made it: a screen that
// changes a book does not have to know which others show it. What somebody is
// typing or has opened stays (refreshing, in lib/draw.js).
let _chromeScheduled = false;

function scheduleChromeRefresh() {
  if (_chromeScheduled) return;
  _chromeScheduled = true;
  const run = () => {
    _chromeScheduled = false;
    try { updateHeader(); } catch (e) { console.warn('[header] refresh failed', e); }
    try { refreshAppSwitch(); } catch (_) { /* next render picks it up */ }
    scheduleTodoBadgeRefresh();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

function wireBookEvents() {
  onBookEvent('book-changed', ({ bookId }) => {
    // The revenue worked out before the change: without this it stayed on the page until something else drew it all.
    _revMemo.clear();
    // Expenses and artist payments reach the Google Sheet whichever device
    // changed them; the sheet gets the difference.
    scheduleMoneyOutSheetSync(bookId);
    if (activeBook === bookId || activeBook === 'all') { scheduleChromeRefresh(); scheduleRender(); }
  });
}

let _renderScheduled = false;

export function scheduleRender() {
  if (_renderScheduled) return;
  _renderScheduled = true;
  const run = () => {
    _renderScheduled = false;
    // A part left alone because of an open form catches up once the form is closed, which takes a press.
    if (refreshing(renderCurrent)) document.addEventListener('click', scheduleRender, { once: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

/** Follow every change to a book, whoever made it. */
export function startRepaint() {
  wireBookEvents();
}
