// The notification history: the bell and its count, the window that lists everything, the latest few on the landing page, and
// where a pressed phone notification leads. Every pop-up is also written to this history (lib/notification-log.js), so news
// the publisher missed, or dismissed, can be read again.
import { BOOKS } from '../core/store.js';
import { visibleAttentionResult, whenBooksLoaded } from './attention.js';
import { reviewInboxIsOpen, reviewQueueSnapshot } from './review-inbox.js';
import { shippingScreen } from './shipping-door.js';
import { openInvoiceFromAlert } from './stripe-watch.js';
import { webScanRelativeTime } from './website-orders.js';
import { callList, now, on } from '../lib/actions.js';
import { isUrgent } from '../lib/attention-signals.js';
import { initDeviceNotify, renderDeviceNotifySwitches, setAppIconBadge, setDeviceNotifyOpener } from '../lib/device-notify.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog, openM } from '../lib/modal.js';
import {
  clearNotificationLog, markInformationalNotificationsRead, markNotificationKindRead, notificationDayLabel, notificationSource,
  readNotificationLog, removeNotification, unreadNotificationCount,
} from '../lib/notification-log.js';
import { reviewTaskStillOpen } from '../lib/review-queue.js';
import { fixControlHtml, openTodoItemButton } from '../lib/todo-html.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { screens } from '../core/screens.js';

/** How many to-do items the landing page shows before deferring to the To-do tab. */
export const RAIL_NOTIFICATION_LIMIT = 5;
const RAIL_LATEST_LIMIT = 3;

// ── One message

/**
 * What a logged message about receipts or labels should offer now.
 *
 * A message is a record of a moment ago; the work behind it may be finished, or
 * have grown. So its button is rebuilt from what is waiting right now: a
 * finished task says so instead of offering a button that leads nowhere, and an
 * open one always says how many are left and opens the review inbox.
 */
function reviewTaskForNotification(item, review) {
  const open = reviewTaskStillOpen(item.kind, review);
  if (open === null) return null;
  if (!open) return { done: true };
  const isReceipt = item.kind === 'receipt-sweep' || item.kind === 'todo:orders-receipts';
  const n = isReceipt ? review.receipts : review.labels;
  const noun = isReceipt ? 'receipt' : 'label';
  return { done: false, label: `Review ${n} ${noun}${n === 1 ? '' : 's'}`, action: ['openReviewInbox', { filter: noun }] };
}

/**
 * What a logged to-do message should offer now: the item's own fix while it is
 * still open (the same button the to-do list shows), a link to its row when it
 * has no fix, or "done" once it is gone — never a generic "Open to-do".
 */
function todoActionForNotification(item, signals) {
  if (!signals || !String(item.kind || '').startsWith('todo:')) return null;
  const sig = signals.get(item.kind.slice(5));
  if (!sig) return { done: true };
  const kindAttr = ` data-notif-kind="${escapeHtml(item.kind)}"`;
  const html = sig.fix ? fixControlHtml(sig.fix, 'notif-action') : openTodoItemButton(sig.id);
  // Both builders open with `<a class=` or `<button type="button" class=`; tag
  // the opening element so the click also marks this message as seen.
  return { done: false, html: html.replace(/^<(a|button)\b/, `<$1${kindAttr}`) };
}

/** The open to-do items by id, for messages that point at one. */
function openSignalsById(result = visibleAttentionResult()) {
  return new Map(result.signals.map(sig => [sig.id, sig]));
}

function notificationLogItemHtml(item, review = { receipts: 0, labels: 0 }, signals = null) {
  const tone = item.tone === 'pending' || item.tone === 'warn' ? 'amber' : item.tone === 'failed' ? 'red' : 'blue';
  const when = webScanRelativeTime(new Date(item.at).toISOString()) || new Date(item.at).toLocaleString();
  const finished = (words) => `<span class="notif-done"><span aria-hidden="true">✓</span> ${words} Nothing left to do here.</span>`;
  // It closes the panel before it does what the message is about.
  const button = (what, label) => `<button type="button" class="notif-action" ${on.click(['reviewNotification', item.kind], ['closeM', 'notifications'], ...callList(what))}>${escapeHtml(label)}</button>`;
  const task = reviewTaskForNotification(item, review);
  const todo = task ? null : todoActionForNotification(item, signals);
  const done = !!(task || todo)?.done;
  let action = item.action && item.actionLabel ? button(item.action, item.actionLabel) : '';
  if (task) action = task.done ? finished('All reviewed.') : button(task.action, task.label);
  else if (todo) action = todo.done ? finished('Done.') : todo.html;
  return `<div class="notif-item tone-${done ? 'blue' : tone}${item.read || done ? '' : ' is-unread'}${done ? ' is-done' : ''}">
      <span class="notif-ico" aria-hidden="true">${escapeHtml(item.icon || '🔔')}</span>
      <button type="button" class="notif-clear" data-uid="${escapeHtml(item.uid)}" ${on.click('dismissNotification', now('data.uid'))} title="Clear this notification" aria-label="Clear: ${escapeHtml(item.title)}">✕</button>
      <div class="notif-body">
        <div class="notif-source">From ${escapeHtml(notificationSource(item))}</div>
        <div class="notif-title">${item.read ? '' : '<span class="notif-new-dot" aria-label="New"></span>'}${escapeHtml(item.title)}</div>
        ${item.detail ? `<div class="notif-detail">${escapeHtml(item.detail)}</div>` : ''}
        <div class="notif-meta"><span class="notif-when">${escapeHtml(when)}</span>${action}</div>
      </div>
    </div>`;
}

// ── The bell, the latest few and the window

export function renderNotificationBell() {
  const unread = unreadNotificationCount();
  // The same count on the installed app's icon, where the device shows one.
  setAppIconBadge(unread);
  document.querySelectorAll('.notif-unread-badge').forEach(node => {
    const el = /** @type {HTMLElement} */ (node);
    el.textContent = unread > 99 ? '99+' : String(unread);
    el.hidden = unread === 0;
  });
  const btn = $('notif-header-btn');
  if (btn) {
    const label = unread ? `Notifications — ${unread} new` : 'Notifications';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
}

export function renderRailLatestNotifications() {
  const wrap = $('all-notif-latest-wrap');
  const host = $('all-notif-latest');
  if (!wrap || !host) return;
  const result = visibleAttentionResult();
  const signals = openSignalsById(result);
  // A to-do item already listed under "Needs you now" is not repeated here:
  // the same words twice in one card read as two different problems.
  const shownAbove = new Set(result.signals.filter(isUrgent).slice(0, RAIL_NOTIFICATION_LIMIT).map(sig => `todo:${sig.id}`));
  const latest = readNotificationLog().filter(item => !shownAbove.has(item.kind)).slice(0, RAIL_LATEST_LIMIT);
  wrap.hidden = !latest.length;
  const review = reviewQueueSnapshot().summary;
  draw(host, latest.map(item => notificationLogItemHtml(item, review, signals)).join(''));
}

function renderNotificationsPanel() {
  const host = $('notif-log-list');
  if (!host) return;
  const list = readNotificationLog();
  const review = reviewQueueSnapshot().summary;
  if (!list.length) {
    draw(host, `<div class="empty-state rail-empty">
        <div class="e-icon" aria-hidden="true">🔔</div>
        <strong>No notifications yet</strong>
        <span>When the app records an order, follows a parcel, files a receipt or needs you for something, it will be listed here.</span>
      </div>`);
    return;
  }
  const signals = openSignalsById();
  let lastDay = '';
  draw(host, list.map(item => {
    const day = notificationDayLabel(item.at);
    const head = day !== lastDay ? `<div class="notif-log-day">${escapeHtml(day)}</div>` : '';
    lastDay = day;
    return head + notificationLogItemHtml(item, review, signals);
  }).join(''));
}

/** Everywhere the history shows, after it changed. The window only while it is open. */
export function refreshNotifications() {
  renderNotificationBell();
  renderRailLatestNotifications();
  if ($('m-notifications')?.style.display === 'flex') renderNotificationsPanel();
}

// ── Its buttons

export function openNotificationsPanel() {
  renderNotificationsPanel();
  renderDeviceNotifySwitches();
  openM('notifications');
  // Tasks stay unread until the publisher opens their review destination.
  markInformationalNotificationsRead();
  renderNotificationBell();
  renderRailLatestNotifications();
}

/** @param {string} kind */
export function reviewNotification(kind) {
  markNotificationKindRead(kind);
  renderNotificationBell();
  renderRailLatestNotifications();
}

/** The ✕ on one message: clear just that one. @param {string} uid */
export function dismissNotification(uid) {
  if (!removeNotification(uid)) return;
  renderNotificationBell();
  renderRailLatestNotifications();
  renderNotificationsPanel();
}

export async function clearNotificationHistory() {
  const ok = await confirmDialog('Clear the notification history on this device?\n\nNothing in your books changes — this only empties this list.', { title: 'Clear history', okLabel: 'Clear it' });
  if (!ok) return;
  clearNotificationLog();
  renderNotificationsPanel();
  renderNotificationBell();
  renderRailLatestNotifications();
}

// ── Pressed on the phone or desktop

/**
 * Go where a pressed phone/desktop notification points: the invoice that was
 * paid, the book an author paid for, the labels that filed themselves, or the
 * screen the news is about. It may have just reopened the app from closed, so
 * it waits for the books to load before looking anything up. With nowhere in
 * particular to go, it shows the list of what was said.
 */
async function openNotificationTarget(target) {
  await whenBooksLoaded();
  if (isAuthor()) return;
  if (!target) { openNotificationsPanel(); return; }
  if (target.to === 'invoice') { openInvoiceFromAlert(target.id); return; }
  if (target.to === 'labels') { shippingScreen.call('openShippingReconciliationFromAlert', null, target.source); return; }
  if (target.to === 'book' && Object.prototype.hasOwnProperty.call(BOOKS, target.book)) switchBook(target.book);
  switchTab(target.tab);
}

/** Once, as the app starts. */
export function startNotifications() {
  setDeviceNotifyOpener(openNotificationTarget);
  initDeviceNotify();
  // lib/app-alert.js and lib/device-space.js call this after writing to the history.
  window.onNotificationLogged = () => {
    refreshNotifications();
    // New finds can arrive while the inbox is open; keep its list honest.
    if (reviewInboxIsOpen()) screens.renderReviewInbox();
  };
}
