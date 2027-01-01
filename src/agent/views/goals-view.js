// The goals list, and the form that adds or changes one.
import { escapeHtml } from '../../lib/html.js';
import { emptyStateHtml, statusBadge } from '../ui-primitives.js';

const PRIORITY_ORDER = { urgent: 2, high: 1, normal: 0 };

const PRIORITY_TONE = {
  urgent: 'blocked',
  high: 'unknown',
  normal: 'open',
};

const GOAL_STATUS_TONE = {
  active: 'verified',
  paused: 'postponed',
  cancelled: 'cancelled',
};

function makeEsc(esc) {
  const fn = typeof esc === 'function' ? esc : escapeHtml;
  return (value) => fn(String(value ?? ''));
}

function defaultOptions(safeEsc) {
  return (items, value) =>
    Object.entries(items || {})
      .map(([k, v]) => `<option value="${safeEsc(k)}" ${k === value ? 'selected' : ''}>${safeEsc(v)}</option>`)
      .join('');
}

function defaultField(safeEsc) {
  return (key, label, value = '', type = 'number') =>
    `<label>${safeEsc(label)}<input name="${safeEsc(key)}" type="${safeEsc(type)}" value="${safeEsc(value)}" ${type === 'number' ? 'min="0" step="' + (['unit', 'season'].includes(key) ? '0.01' : '1') + '" max="100000"' : ''}></label>`;
}

function defaultBtn(safeEsc) {
  return (action, label, id = '', primary = false) =>
    `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${safeEsc(action)}" data-key="${safeEsc(id)}">${safeEsc(label)}</button>`;
}

function defaultCard(safeEsc) {
  return (title, content, buttons = '') =>
    `<article class="ag-card"><h3>${safeEsc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;
}

/** Pure renderer for creating or editing a standing goal (`#ag-goal`). */
export function renderGoalForm(/** @type {{ edit?: any, books?: Record<string, any>, areas?: Record<string, any>, esc?: any, options?: any, field?: any, btn?: any }} */ {
  edit = null,
  books = {},
  areas = {},
  esc = escapeHtml,
  options,
  field,
  btn,
} = {}) {
  const safeEsc = makeEsc(esc);
  const safeOptions = typeof options === 'function' ? options : defaultOptions(safeEsc);
  const safeField = typeof field === 'function' ? field : defaultField(safeEsc);
  const safeBtn = typeof btn === 'function' ? btn : defaultBtn(safeEsc);
  const g = edit || {};
  const bookMap = Object.fromEntries(
    Object.entries(books || {}).map(([id, b]) => [id, typeof b === 'string' ? b : b?.title || id]),
  );

  return `<form class="ag-card" id="ag-goal"><h3>${g.id ? 'Edit goal' : 'New standing goal'}</h3>
      <label>Goal<input name="name" required maxlength="160" placeholder="Protect stock for the Toronto fair" value="${safeEsc(g.name)}"></label>
      <div class="ag-fields"><label>Check<select name="area">${safeOptions(areas, g.area)}</select></label>
      <label>Title<select name="bookId">${safeOptions({ '': 'All titles', ...bookMap }, g.bookId)}</select></label>
      <label>Repeat<select name="cadence">${safeOptions({ daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }, g.cadence)}</select></label>
      <label>Priority<select name="priority">${safeOptions({ normal: 'Normal', high: 'High', urgent: 'Urgent' }, g.priority)}</select></label>
      ${safeField('deadline', 'Deadline', g.deadline, 'date')}${safeField('followUpDate', 'Follow-up date', g.followUpDate, 'date')}${safeField('store', 'Store name', g.store, 'text')}</div>
      ${safeField('success', 'What would count as done?', g.success, 'text')}
      <details data-fold="goal-planning" ${g.area === 'inventory' ? 'open' : ''}><summary>Fair and reprint planning</summary>
      <p>Choose one title. Enter only commitments that have not already reduced stock. Incoming copies must have a confirmed arrival date.</p>
      <div class="ag-fields">${Object.entries({
        target: 'Fair target',
        reserved: 'Unrecorded commitments',
        buffer: 'Keep in reserve',
        incoming: 'Incoming copies',
        lead: 'Printing days',
        minimum: 'Minimum run',
        unit: 'Cost per copy',
        season: 'Seasonal multiplier',
      })
        .map(([k, l]) => safeField(k, l, g[k] ?? (k === 'season' ? 1 : '')))
        .join('')}${safeField('arrival', 'Delivery date', g.arrival, 'date')}</div></details>
      <div class="ag-line"><button type="submit" class="btn gold sys-target">Save and check</button>${safeBtn('cancel-edit', 'Cancel')}</div></form>`;
}

/** Pure renderer for the standing Goals tab. */
export function renderGoalsView(/** @type {{ edit?: any, goals?: any[], books?: Record<string, any>, areas?: Record<string, any>, esc?: any, options?: any, field?: any, btn?: any, card?: any }} */ {
  edit = null,
  goals = [],
  books = {},
  areas = {},
  esc = escapeHtml,
  options,
  field,
  btn,
  card,
} = {}) {
  const safeEsc = makeEsc(esc);
  const safeBtn = typeof btn === 'function' ? btn : defaultBtn(safeEsc);
  const safeCard = typeof card === 'function' ? card : defaultCard(safeEsc);
  const head = edit ? renderGoalForm({ edit, books, areas, esc: safeEsc, options, field, btn: safeBtn }) : safeBtn('new', 'Add a goal', '', true);
  const sorted = [...(Array.isArray(goals) ? goals : [])].sort(
    (a, b) => (PRIORITY_ORDER[b?.priority] || 0) - (PRIORITY_ORDER[a?.priority] || 0),
  );
  if (!sorted.length && !edit) {
    return head + emptyStateHtml('No standing goals yet', 'Add a goal to watch fair stock, quiet stores, or overdue invoices on a schedule.');
  }
  const listHtml = sorted
    .map((g) => {
      const areaLabel = areas?.[g.area] || g.area || 'Check';
      const statusBadgeHtml = statusBadge(GOAL_STATUS_TONE[g.status] || 'open', g.status || 'active');
      const prioBadgeHtml = statusBadge(PRIORITY_TONE[g.priority] || 'open', `${g.priority || 'normal'} priority`);
      return safeCard(
        g.name,
        `<div class="ag-line">${statusBadgeHtml}${prioBadgeHtml}</div>
      <p>${safeEsc(areaLabel)} · ${safeEsc(g.cadence)}${g.store ? ' · ' + safeEsc(g.store) : ''}</p>
      <p>${safeEsc(g.success)} ${g.deadline ? 'Due ' + safeEsc(g.deadline) : ''}${g.followUpDate ? ' · Follow up ' + safeEsc(g.followUpDate) : ''}</p><p>${safeEsc(g.summary || 'Waiting for the first check')}</p>`,
        safeBtn('check', 'Check now', g.id) +
          safeBtn('edit', 'Edit', g.id) +
          safeBtn('pause', g.status === 'paused' ? 'Resume' : 'Pause', g.id) +
          safeBtn('cancel', 'Cancel goal', g.id),
      );
    })
    .join('');
  return head + listHtml;
}
