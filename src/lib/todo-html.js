// The to-do list's rows and cards as HTML: its "fix this" buttons, the cards on the landing page, and one line of activity.
//
// A button's destination travels as DATA and is acted on by one handler (features/todo-actions.js); it never lands in an
// onclick. escapeHtml() stops a value breaking out of an attribute, but the browser decodes those entities before it reads
// code, so a book id with a quote in it would run. Book ids are free text from the Add-book form.
import { on } from './actions.js';
import { WEBSITE_TAB_NAME } from './app-switch.js';
import { escapeHtml } from './html.js';

/**
 * @typedef {{ kind?: string, label?: string, href?: string, bookId?: string, tab?: string, num?: string, section?: string }} Fix
 * @typedef {{ id?: string, icon?: string, label?: string, detail?: string, status?: string, fix?: Fix, quick?: Fix,
 *   items?: Array<{ label?: string, quick?: Fix }> }} Signal
 */

/** @param {Fix} fix */
export function fixAttrs(fix) {
  return `data-fix="${escapeHtml(fix.kind || '')}"`
    + (fix.bookId ? ` data-fix-book="${escapeHtml(fix.bookId)}"` : '')
    + (fix.tab ? ` data-fix-tab="${escapeHtml(fix.tab)}"` : '')
    + (fix.num ? ` data-fix-num="${escapeHtml(fix.num)}"` : '')
    + (fix.section ? ` data-fix-section="${escapeHtml(fix.section)}"` : '');
}

/**
 * A fix that opens the website (its own to-do items, website orders not sent
 * yet) is a real link: the app switch (features/app-switch.js) handles the
 * click so the website's tab is reused, and long-press / middle-click work.
 * Only website addresses reach here (lib/website-todo.js isWebsiteHref).
 * @param {Fix | null | undefined} fix @param {string} cls
 */
export function fixControlHtml(fix, cls, { quick = false } = {}) {
  if (!fix) return '';
  if (fix.kind === 'website' && fix.href) {
    return `<a class="${cls}${quick ? ' is-quick' : ''}" href="${escapeHtml(fix.href)}" target="${WEBSITE_TAB_NAME}" data-open-website="todo">${escapeHtml(fix.label)} <span aria-hidden="true">↗</span></a>`;
  }
  return `<button type="button" class="${cls}${quick ? ' is-quick' : ''}" ${fixAttrs(fix)}>${escapeHtml(fix.label)}</button>`;
}

/**
 * The one-tap extras on a signal: a quick action that does the thing right
 * here (file these receipts, reverse these sales), and — for a signal about
 * several orders — a line per order with its own button.
 * @param {Signal} sig @param {string} btnClass
 */
function signalExtrasHtml(sig, btnClass) {
  const quick = sig.quick ? fixControlHtml(sig.quick, btnClass, { quick: true }) : '';
  const items = sig.items?.length
    ? `<ul class="signal-items">${sig.items.map(item => `<li>
          <span>${escapeHtml(item.label)}</span>
          ${item.quick ? `<button type="button" class="${btnClass} is-quick" ${fixAttrs(item.quick)}>${escapeHtml(item.quick.label)}</button>` : ''}
        </li>`).join('')}</ul>`
    : '';
  return { quick, items };
}

/** A link straight to one item's row in the To-do tab. @param {string} [signalId] */
export function openTodoItemButton(signalId, cls = 'notif-action') {
  return `<button type="button" class="${cls}" data-open-todo="${escapeHtml(signalId || '')}">See it in your to-do list</button>`;
}

/** One row of the To-do tab. @param {Signal} sig @param {string} [cover] the cover of the book it is about, drawn by the screen */
export function todoRowHtml(sig, cover = '') {
  const tone = sig.status === 'blocked' ? 'red' : sig.status === 'warn' ? 'amber' : 'gray';
  const action = sig.fix ? fixControlHtml(sig.fix, 'btn sm ghost todo-fix') : '';
  const extras = signalExtrasHtml(sig, 'btn sm todo-fix');
  return `<div class="todo-row tone-${tone}${cover ? ' has-cover' : ''}" data-signal="${escapeHtml(sig.id || '')}">
      <span class="todo-ico" aria-hidden="true">${escapeHtml(sig.icon || '')}</span>${cover}
      <div class="todo-copy">
        <div class="todo-label">${escapeHtml(sig.label || '')}</div>
        <div class="todo-detail">${escapeHtml(sig.detail || '')}</div>
        ${extras.items}
      </div>
      <div class="todo-row-actions">
        ${extras.quick}
        ${action}
        <button type="button" class="todo-dismiss" data-dismiss-signal="${escapeHtml(sig.id || '')}" title="Not relevant — dismiss" aria-label="Dismiss: ${escapeHtml(sig.label || 'this item')}">✕</button>
      </div>
    </div>`;
}

/** One notification card. Tone follows the house amber/red/blue convention. @param {Signal} sig */
export function notificationHtml(sig) {
  const tone = sig.status === 'blocked' ? 'red' : sig.status === 'warn' ? 'amber' : 'blue';
  // Every item leads somewhere: its own fix when it has one, otherwise its row
  // in the to-do list, picked out, rather than the top of a long list.
  const action = sig.fix ? fixControlHtml(sig.fix, 'notif-action') : openTodoItemButton(sig.id);
  const extras = signalExtrasHtml(sig, 'notif-action');
  return `<div class="notif-item tone-${tone}" data-signal="${escapeHtml(sig.id || '')}">
      <span class="notif-ico" aria-hidden="true">${escapeHtml(sig.icon || '')}</span>
      <div class="notif-body">
        <div class="notif-source">From To-do list</div>
        <div class="notif-title">${escapeHtml(sig.label || '')}</div>
        <div class="notif-detail">${escapeHtml(sig.detail || '')}</div>
        ${extras.items}
        ${action || extras.quick ? `<div class="notif-meta">${extras.quick}${action}</div>` : ''}
      </div>
    </div>`;
}

/** The landing page's card for everything waiting in the review inbox. @param {{ needsYou?: unknown, headline?: string, detail?: string }} review */
export function reviewCardHtml(review) {
  const tone = review.needsYou ? 'amber' : 'blue';
  return `<div class="notif-item tone-${tone} notif-review">
      <span class="notif-ico" aria-hidden="true">📥</span>
      <div class="notif-body">
        <div class="notif-source">Review inbox</div>
        <div class="notif-title">${escapeHtml(review.headline)}</div>
        <div class="notif-detail">${escapeHtml(review.detail)} Nothing goes into your books until you press a button.</div>
        <div class="notif-meta"><button type="button" class="btn gold sm" ${on.click('openReviewInbox')}>Start reviewing</button></div>
      </div>
    </div>`;
}
