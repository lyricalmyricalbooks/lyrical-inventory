// Where the to-do list shows: its own tab, the landing page's rail with what has just happened, the "needs you" line on every
// page and the counts in the menu. What is on the list comes from attention.js; what its buttons do is in todo-actions.js.
import { states } from '../core/store.js';
import { attentionBooks, automationTodoInput, booksReady, visibleAttentionResult } from './attention.js';
import { bookCoverHtml, todoBoardHtml } from './bento.js';
import { moneyWaiting } from './money-nav.js';
import { initNeedsYou, renderNeedsYou } from './needs-you.js';
import {
  RAIL_NOTIFICATION_LIMIT, refreshNotifications, renderNotificationBell, renderRailLatestNotifications,
} from './notifications-panel.js';
import { receipts } from './receipts-door.js';
import { drawTodayWaiting } from './today-waiting.js';
import { reviewQueueSnapshot } from './review-inbox.js';
import { webScanRelativeTime } from './website-orders.js';
import { on } from '../lib/actions.js';
import { buildActivityFeed } from '../lib/activity-feed.js';
import { GROUP_LABELS, SIGNAL_GROUPS, isUrgent } from '../lib/attention-signals.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { fmtD } from '../lib/money.js';
import {
  dropFalseStockNotifications, logNotification, newlyUrgent, pruneResolvedNotifications, readSeenUrgent, writeSeenUrgent,
} from '../lib/notification-log.js';
import { storageRead, storageSet } from '../data/device.js';
import { fixControlHtml, notificationHtml, reviewCardHtml, todoRowHtml } from '../lib/todo-html.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { visibleTabName } from '../core/navigation.js';
import { screens } from '../core/screens.js';

/** How many past events the rail's activity panel shows. */
const RAIL_ACTIVITY_LIMIT = 12;

/** @param {string} selector @param {(el: HTMLElement) => void} fn */
const eachElement = (selector, fn) => /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(selector)).forEach(fn);

export function refreshAttentionSurfaces() {
  renderTodoTab();
  renderOverviewRail();
}

// ── The menu's counts

const SIDEBAR_ALERTS_HIDDEN_KEY = 'lm-sidebar-alerts-hidden';
let _sidebarAlertsHidden = false;

/**
 * Lets the publisher quiet the red menu badges without pretending the work is
 * fixed. This is deliberately a display preference: the To-do items and
 * integration details remain available inside their tabs, and the same button
 * can restore the badges at any time.
 */
function renderSidebarAlertPreference() {
  const button = $('sidebar-alert-toggle');
  const label = $('sidebar-alert-toggle-label');
  $('pub-sidebar')?.classList.toggle('nav-alerts-hidden', _sidebarAlertsHidden);
  if (button) {
    button.setAttribute('aria-checked', String(_sidebarAlertsHidden));
    button.title = _sidebarAlertsHidden
      ? 'Show the red notification badges in this menu'
      : 'Hide the red notification badges in this menu';
  }
  if (label) label.textContent = _sidebarAlertsHidden ? 'Show menu alerts' : 'Hide menu alerts';
}

export function toggleSidebarAlerts() {
  _sidebarAlertsHidden = !_sidebarAlertsHidden;
  storageSet(SIDEBAR_ALERTS_HIDDEN_KEY, String(_sidebarAlertsHidden));
  renderSidebarAlertPreference();
  screens.refreshAppSwitch();
  showToast(_sidebarAlertsHidden ? 'Navigation alerts hidden' : 'Navigation alerts are visible again', 'ok', 2600);
}

/**
 * Anything newly urgent on the to-do list goes into the notification history
 * too, once, so that list is a complete record of what needed attention —
 * not only of the things some check happened to raise a pop-up for.
 */
function logNewlyUrgentSignals(result) {
  // Nor before receipts have loaded: "none waiting" would clear away messages about ones that are.
  if (!result || isAuthor() || !booksReady() || !receipts.module()) return;
  let changed = dropFalseStockNotifications(result.signals.map(sig => sig.id)) > 0;
  // Work that has been dealt with clears its own message away.
  const review = reviewQueueSnapshot().summary;
  if (pruneResolvedNotifications({ signalIds: new Set(result.signals.map(sig => sig.id)), review })) changed = true;
  if (changed) refreshNotifications();
  const { fresh, remember } = newlyUrgent(result.signals, readSeenUrgent());
  writeSeenUrgent(remember);
  if (!fresh.length) return;
  fresh.slice(0, 5).forEach(sig => logNotification({
    id: `todo:${sig.id}`,
    icon: sig.icon || '⚠',
    title: sig.label,
    detail: sig.detail,
    tone: sig.status === 'blocked' ? 'failed' : 'pending',
    actionLabel: 'Open to-do',
    action: ['switchTab', 'todo'],
  }));
  renderNotificationBell();
  renderRailLatestNotifications();
}

/**
 * The count on every nav badge. Urgent only: a badge that counted the whole
 * to-do list would sit permanently at some large number and stop meaning
 * anything, which is the failure mode of every notification badge ever built.
 */
export function updateTodoBadge(result = visibleAttentionResult()) {
  logNewlyUrgentSignals(result);
  const count = result ? result.urgent : 0;
  eachElement('.todo-nav-badge', el => {
    el.textContent = count > 99 ? '99+' : String(count);
    el.hidden = count === 0;
  });
  drawNeedsYou(result);
  updateMoneyBadges();
}

/** A row with the cover of its book in front, when it is about one. */
const rowWithCover = (sig) => todoRowHtml(sig, sig.bookId ? bookCoverHtml(sig.bookId) : '');

export function drawNeedsYou(result = visibleAttentionResult()) {
  renderNeedsYou(result, { tab: visibleTabName(), hidden: isAuthor() || !isPublisherSession(), rowHtml: rowWithCover, fixHtml: (fix, cls) => fixControlHtml(fix, cls) });
}

// Counts beside Receipts and Stripe in the menu: the same numbers the To-do
// list words ("4 bank charges need an answer"), so the two never disagree.
// Today's workspace rows get theirs from the same reading.
// The phone's More sheet copies the menu, badges included.
export function updateMoneyBadges() {
  if (!window.IS_PUBLISHER || isAuthor()) {
    eachElement('[data-money-badge]', el => { el.hidden = true; });
    return;
  }
  const input = (() => { try { return automationTodoInput(); } catch (_) { return null; } })();
  drawTodayWaiting(input);
  /** @type {Record<string, number>} */
  const counts = {
    receipts: Number(input?.bankChargesToSort) || 0,
    stripe: (Number(input?.cardPaymentsToMatch) || 0) + (Array.isArray(input?.stripeFeeYearsToFile) ? input.stripeFeeYearsToFile.length : 0),
  };
  counts.money = Math.max(moneyWaiting(), counts.receipts + counts.stripe);
  eachElement('[data-money-badge]', el => {
    const n = counts[el.dataset.moneyBadge] || 0;
    el.textContent = n > 99 ? '99+' : String(n);
    el.hidden = n === 0;
  });
}

/** Keep the global Review inbox shortcut honest about the work waiting inside. */
function renderReviewInboxButton() {
  const btn = $('review-inbox-header-btn');
  const badge = $('review-inbox-header-badge');
  if (!btn || !badge) return;
  const total = reviewQueueSnapshot().summary.total;
  badge.textContent = total > 99 ? '99+' : String(total);
  badge.hidden = total === 0;
  const label = total
    ? `Review inbox — ${total} item${total === 1 ? '' : 's'} waiting`
    : 'Review inbox — nothing waiting';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  // The phone side menu's copy of the same shortcut.
  const drawerBadge = $('more-sheet-review-badge');
  if (drawerBadge) { drawerBadge.textContent = badge.textContent; drawerBadge.hidden = badge.hidden; }
}

// ── The landing page's rail

// Which slice of "What's been happening" the rail shows: everything, or only
// what the app did on its own this week. Remembered on this device.
const ACTIVITY_FILTER_KEY = 'lm-activity-filter';
let _activityFilter = 'all';

/** @param {string} value */
export function setActivityFilter(value) {
  _activityFilter = value === 'auto' ? 'auto' : 'all';
  storageSet(ACTIVITY_FILTER_KEY, _activityFilter);
  renderOverviewRail();
}

/** What a line's icon stands for, which gives its colour on a computer: money in, a parcel, money out, or something that came back or waits. */
const ACTIVITY_COLOUR = {
  sale: 'in', 'sale-auto': 'in', 'consign-sale': 'in', 'invoice-paid': 'in', 'invoice-part': 'in',
  shipped: 'parcel', delivered: 'parcel', 'consign-shipment': 'parcel', 'stock-transfer': 'parcel',
  expense: 'out', payout: 'out', gratuity: 'out',
  invoice: 'wait', 'invoice-reminder': 'wait', 'payout-request': 'wait',
};

/** A day without its year while it is clear which one is meant, as the times beside it are written. @param {string} date */
function recentDay(date) {
  const full = fmtD(date);
  return Date.now() - new Date(date).getTime() < 300 * 86400000 ? full.replace(/,? \d{4}$/, '') : full;
}

/** One line of history. The amount keeps its own currency — never a total. */
function activityHtml(ev) {
  const toneClass = ev.tone === 'pos' ? ' is-pos' : ev.tone === 'neg' ? ' is-neg' : '';
  const autoChip = ev.auto ? '<span class="activity-auto" title="Done by the app on its own">Automatic</span>' : '';
  const amount = ev.amount
    ? `<span class="activity-amt${toneClass} mono-num">${escapeHtml(ev.amount)}</span>`
    : '';
  const when = ev.timestamp ? webScanRelativeTime(ev.timestamp) : recentDay(ev.date);
  return `<div class="activity-item" data-kind="${ACTIVITY_COLOUR[ev.kind] || ''}">
      <span class="activity-dot" aria-hidden="true">${escapeHtml(ev.icon || '')}</span>
      <div class="activity-body">
        <div class="activity-text">${autoChip}${escapeHtml(ev.text || '')}</div>
        <div class="activity-side">${amount}<span class="activity-time mono-num">${escapeHtml(when)}</span></div>
      </div>
    </div>`;
}

const railEmptyHtml = (icon, title, text) => `<div class="empty-state rail-empty">
           <div class="e-icon" aria-hidden="true">${icon}</div>
           <strong>${title}</strong>
           <span>${text}</span>
         </div>`;

function renderRailNeedsYou(result) {
  const host = $('all-notifications');
  if (!host) return;
  const urgent = result.signals.filter(isUrgent);
  const shown = urgent.slice(0, RAIL_NOTIFICATION_LIMIT);
  // Receipts and labels the app found are tasks too. They used to sit below
  // this card, so a screen could say "Nothing needs you" directly above a
  // receipt waiting to be filed. Now they are counted here, and led with.
  const review = reviewQueueSnapshot().summary;
  const attentionCount = urgent.length + (review.total ? 1 : 0);
  draw(host, attentionCount
    ? (review.total ? reviewCardHtml(review) : '') + shown.map(notificationHtml).join('')
    : railEmptyHtml('✓', 'Nothing needs you right now', 'Stock, money owed and your connections all look healthy.'));

  const countEl = $('all-notif-count');
  if (countEl) {
    countEl.textContent = String(attentionCount);
    countEl.hidden = attentionCount === 0;
  }
  const moreEl = $('all-notif-more');
  if (moreEl) {
    // Say what kind of "more" it is: more that need you, or only the
    // calmer items. "1 more" under a count of 1 read as a contradiction.
    const rest = result.total - shown.length;
    const urgentLeft = urgent.length - shown.length;
    moreEl.hidden = rest <= 0;
    moreEl.textContent = urgentLeft > 0
      ? `${urgentLeft} more ${urgentLeft === 1 ? 'needs' : 'need'} you · see all ${result.total} in your to-do list`
      : `${rest} less urgent ${rest === 1 ? 'item' : 'items'} in your to-do list`;
  }
  // Permanent live region — only its TEXT changes, so screen readers keep it.
  const statusEl = $('all-notif-status');
  if (statusEl) {
    statusEl.textContent = attentionCount
      ? `${attentionCount} ${attentionCount === 1 ? 'thing needs' : 'things need'} your attention.`
      : 'Nothing needs your attention.';
  }
}

function renderRailActivity() {
  const host = $('all-activity');
  if (!host) return;
  const autoOnly = _activityFilter === 'auto';
  eachElement('[data-activity-filter]', btn => {
    const chosen = btn.dataset.activityFilter === _activityFilter;
    btn.classList.toggle('is-active', chosen);
    btn.setAttribute('aria-pressed', String(chosen));
  });
  // "Done for you": everything the app did on its own in the last week — the
  // quick weekly glance at what happened without anyone pressing a button.
  const weekAgo = Date.now() - 7 * 86400000;
  const events = buildActivityFeed(attentionBooks(), states, { limit: autoOnly ? 0 : RAIL_ACTIVITY_LIMIT, businessExpenses: TAX_CENTER.businessExpenses });
  const feed = autoOnly ? events.filter(ev => ev.auto && ev.sortKey >= weekAgo).slice(0, 30) : events;
  if (feed.length) draw(host, feed.map(activityHtml).join(''));
  else if (autoOnly) draw(host, railEmptyHtml('⚡', 'Nothing done automatically this week', 'Orders the app records and parcels it sees delivered will show up here.'));
  else draw(host, railEmptyHtml('🕘', 'Nothing has happened yet', 'Sales, shipments and expenses will show up here as you record them.'));
}

/** The landing page's right-hand rail: what needs doing, and what just happened. */
export function renderOverviewRail() {
  if (isAuthor()) return;
  const result = visibleAttentionResult();
  updateTodoBadge(result);
  renderReviewInboxButton();
  renderNotificationBell();
  renderRailLatestNotifications();
  renderRailNeedsYou(result);
  renderRailActivity();
}

// ── The To-do tab

/** Every signal, grouped, with the urgent ones first in each group. */
export function renderTodoTab() {
  if (isAuthor()) return;
  const host = $('todo-groups');
  if (!host) return;

  const result = visibleAttentionResult();
  updateTodoBadge(result);

  const chip = $('todo-total-chip');
  if (chip) chip.textContent = result.total === 0 ? 'All clear' : `${result.total} to do`;
  const statusEl = $('todo-status');
  if (statusEl) {
    statusEl.textContent = result.total === 0
      ? 'Your to-do list is empty.'
      : `${result.total} ${result.total === 1 ? 'item' : 'items'} on your to-do list, ${result.urgent} needing attention soon.`;
  }

  const hiddenNote = result.hiddenCount
    ? `<p class="todo-hidden">${result.hiddenCount} ${result.hiddenCount === 1 ? 'item is' : 'items are'} dismissed.
         <button type="button" class="btn ghost sm" ${on.click('restoreDismissedTodoSignals')}>Show them again</button></p>`
    : '';

  if (!result.total) {
    draw(host, `<div class="empty-state sys-empty">
        <div class="e-icon" aria-hidden="true">✅</div>
        <strong>You're all caught up</strong>
        <span>Every book has its details filled in, nobody owes you money, and your connections are working. Anything new will appear here on its own.</span>
      </div>${hiddenNote}`);
    return;
  }

  draw(host, todoBoardHtml(result, SIGNAL_GROUPS, GROUP_LABELS, rowWithCover) + hiddenNote);
}

/** Once, as the app starts. */
export function startTodoScreens() {
  _sidebarAlertsHidden = storageRead(SIDEBAR_ALERTS_HIDDEN_KEY) === 'true';
  _activityFilter = storageRead(ACTIVITY_FILTER_KEY) === 'auto' ? 'auto' : 'all';
  renderSidebarAlertPreference();
  initNeedsYou(() => drawNeedsYou());
  // The website link's waiting orders and storage check feed the To-do list.
  window.addEventListener('website-link-todo', () => { try { refreshAttentionSurfaces(); } catch (_) { /* next render picks it up */ } });
}
