// The app's own calendar, on a computer, in place of the browser's grey one. The <input type="date"> (or "month") stays
// the field: typing in it works as before, and the calendar only sets its value and says so with input and change.
// A phone keeps its own date wheel.
import { draw } from './draw.js';
import { localDay } from './calendar-day.js';
import { escapeHtml } from './html.js';

const FIELDS = 'input[type="date"], input[type="month"]';
const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const wide = () => !!window.matchMedia?.('(min-width: 769px)').matches;

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (/** @type {Date} */ d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Noon, so no clock change can move the day. */
const dateOf = (/** @type {string} */ key) => new Date(`${key.length === 7 ? `${key}-01` : key}T12:00:00`);
const say = (/** @type {Date} */ d, /** @type {Intl.DateTimeFormatOptions} */ how) => d.toLocaleDateString('en-CA', how);

/** The day `by` months away, kept inside the month it lands in: 31 January and one month is 28 February. */
export function addMonths(/** @type {string} */ key, /** @type {number} */ by) {
  const d = dateOf(key), day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + by);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return keyOf(d);
}
export function addDays(/** @type {string} */ key, /** @type {number} */ by) {
  const d = dateOf(key);
  d.setDate(d.getDate() + by);
  return keyOf(d);
}
/** The days a month's page shows: whole weeks, Sunday first. */
export function monthPage(/** @type {string} */ key) {
  const first = dateOf(`${key.slice(0, 7)}-01`);
  const start = addDays(keyOf(first), -first.getDay());
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((first.getDay() + last) / 7) * 7 }, (_, i) => addDays(start, i));
}

/** @type {HTMLElement | null} */ let box = null;
/** @type {HTMLInputElement | null} */ let field = null;
let at = '', months = false;
/** The field whose calendar the same press has just closed, so that press doesn't open it again. */
let justClosed = /** @type {HTMLInputElement | null} */ (null);

const onlyMonths = () => field?.type === 'month';
/** Outside the field's own first and last day. `key` may be a whole month. */
function barred(/** @type {string} */ key) {
  const { min = '', max = '' } = field || {};
  const n = key.length;
  return !!((min && key < min.slice(0, n)) || (max && key > max.slice(0, n)));
}

function pageHtml() {
  const now = localDay(), chosen = field?.value || '';
  const head = (/** @type {string} */ words, /** @type {string} */ unit) => `<div class="bn-cal-head">
      <button type="button" class="bn-cal-title" data-cal="months"${onlyMonths() || months ? ' disabled' : ''} aria-live="polite">${words}</button>
      <button type="button" class="bn-cal-step" data-cal="back" aria-label="Previous ${unit}"><svg class="ic" aria-hidden="true"><use href="#ic-chevron-down"/></svg></button>
      <button type="button" class="bn-cal-step is-next" data-cal="next" aria-label="Next ${unit}"><svg class="ic" aria-hidden="true"><use href="#ic-chevron-down"/></svg></button>
    </div>`;
  const cell = (/** @type {string} */ key, /** @type {string} */ words, /** @type {string} */ label, out = false) => {
    const here = at.startsWith(key);
    const cls = [out && 'is-out', now.startsWith(key) && 'is-today'].filter(Boolean).join(' ');
    return `<button type="button"${cls ? ` class="${cls}"` : ''} data-day="${key}" aria-label="${escapeHtml(label)}" aria-pressed="${!!chosen && chosen.startsWith(key)}" tabindex="${here ? 0 : -1}"${barred(key) ? ' disabled' : ''}>${words}</button>`;
  };
  const foot = `<div class="bn-cal-foot"><button type="button" class="btn sm" data-cal="today"${barred(onlyMonths() ? now.slice(0, 7) : now) ? ' disabled' : ''}>${onlyMonths() ? 'This month' : 'Today'}</button>${field?.required ? '' : '<button type="button" class="btn sm quiet" data-cal="clear">Clear</button>'}</div>`;
  if (onlyMonths() || months) {
    const year = at.slice(0, 4);
    return `${head(year, 'year')}<div class="bn-cal-months">${Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${pad(i + 1)}`;
      return cell(key, say(dateOf(key), { month: 'short' }), say(dateOf(key), { month: 'long', year: 'numeric' }));
    }).join('')}</div>${foot}`;
  }
  return `${head(say(dateOf(at), { month: 'long', year: 'numeric' }), 'month')}
    <div class="bn-cal-days"><span aria-hidden="true">${WEEK.join('</span><span aria-hidden="true">')}</span>${monthPage(at).map((key) =>
      cell(key, String(Number(key.slice(8))), say(dateOf(key), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), key.slice(0, 7) !== at.slice(0, 7))).join('')}</div>${foot}`;
}

/** Never on a day that can't be picked: a button that can't be pressed can't hold the keyboard either. */
function keepInRange() {
  if (field?.max && at > field.max) at = keyOf(dateOf(field.max));
  if (field?.min && at < field.min) at = keyOf(dateOf(field.min));
}

function show(focus = true) {
  if (!box) return;
  keepInRange();
  draw(box, pageHtml());
  if (focus) /** @type {HTMLElement | null} */ (box.querySelector('[data-day][tabindex="0"]'))?.focus();
}

/** Under the field, or over it when there is no room below. */
function place() {
  if (!box || !field) return;
  const f = field.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  const below = f.bottom + 6 + h <= window.innerHeight - 8 || f.top < h + 14;
  box.style.left = `${Math.max(8, Math.min(f.left, window.innerWidth - w - 8))}px`;
  box.style.top = `${Math.max(8, below ? Math.min(f.bottom + 6, window.innerHeight - h - 8) : f.top - h - 6)}px`;
}

function close() { box?.hidePopover?.(); }

function pick(/** @type {string} */ value) {
  const to = field;
  close();
  if (!to) return;
  to.focus();
  if (to.value === value) return;
  to.value = value;
  to.dispatchEvent(new Event('input', { bubbles: true }));
  to.dispatchEvent(new Event('change', { bubbles: true }));
}

function step(/** @type {number} */ by, focus = false) {
  at = addMonths(at, onlyMonths() || months ? by * 12 : by);
  show(focus);
  place();
}

function choose(/** @type {string} */ key) {
  if (onlyMonths() || !months) { pick(key); return; }
  at = key + at.slice(7);
  if (Number.isNaN(dateOf(at).getTime()) || keyOf(dateOf(at)) !== at) at = `${key}-01`;
  months = false;
  show();
  place();
}

function onBoxClick(/** @type {MouseEvent} */ e) {
  const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('button'));
  if (!b) return;
  if (b.dataset.day) choose(b.dataset.day);
  else if (b.dataset.cal === 'back' || b.dataset.cal === 'next') {
    const on = b.dataset.cal;
    step(on === 'back' ? -1 : 1);
    /** @type {HTMLElement | null} */ (box?.querySelector(`[data-cal="${on}"]`))?.focus();
  } else if (b.dataset.cal === 'months') { months = true; show(); place(); }
  else if (b.dataset.cal === 'today') pick(onlyMonths() ? localDay().slice(0, 7) : localDay());
  else if (b.dataset.cal === 'clear') pick('');
}

function onBoxKey(/** @type {KeyboardEvent} */ e) {
  if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation(); // the page's own shortcuts are not for the calendar
  if (!(/** @type {HTMLElement} */ (e.target)).dataset.day) return;
  const wholeMonths = onlyMonths() || months;
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: wholeMonths ? -4 : -7, ArrowDown: wholeMonths ? 4 : 7 }[e.key];
  if (by) at = wholeMonths ? addMonths(at, by) : addDays(at, by);
  else if (e.key === 'PageUp' || e.key === 'PageDown') at = addMonths(at, (e.key === 'PageUp' ? -1 : 1) * (wholeMonths ? 12 : 1));
  else return;
  e.preventDefault();
  show();
  place();
}

function makeBox() {
  const el = document.createElement('div');
  el.className = 'bn-cal';
  el.setAttribute('popover', 'auto');
  el.setAttribute('role', 'dialog');
  el.addEventListener('click', onBoxClick);
  el.addEventListener('keydown', onBoxKey);
  el.addEventListener('toggle', (/** @type {any} */ e) => { if (e.newState === 'closed') field = null; });
  document.body.append(el);
  return el;
}

/** Open the calendar for a date field. False where the browser's own should open instead. @param {HTMLInputElement} input */
export function openCalendar(input) {
  if (!wide() || !HTMLElement.prototype.showPopover || input.disabled || input.readOnly) return false;
  box ||= makeBox();
  close();
  field = input;
  months = false;
  at = input.value ? keyOf(dateOf(input.value)) : localDay();
  keepInRange();
  const name = input.labels?.[0]?.firstChild?.textContent?.trim() || input.getAttribute('aria-label') || 'Date';
  box.setAttribute('aria-label', `Calendar for ${name}`);
  draw(box, pageHtml());
  box.showPopover();
  place();
  show();
  return true;
}

/** The calendar button at the right end of a date field. */
const onButton = (/** @type {MouseEvent} */ e, /** @type {HTMLElement} */ input) => e.clientX > input.getBoundingClientRect().right - 40;

export function startDatePicker() {
  const fieldOf = (/** @type {Event} */ e) => /** @type {HTMLInputElement | null} */ (e.target instanceof Element && e.target.matches(FIELDS) ? e.target : null);
  document.addEventListener('pointerdown', (e) => { justClosed = field && fieldOf(e) === field ? field : null; }, true);
  document.addEventListener('click', (e) => {
    const input = fieldOf(e);
    if (!input || !onButton(e, input) || !wide()) return;
    if (input === justClosed) { justClosed = null; e.preventDefault(); return; }
    if (openCalendar(input)) e.preventDefault();
  }, true);
  document.addEventListener('keydown', (e) => {
    const input = fieldOf(e);
    if (input && (e.key === ' ' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) && openCalendar(input)) e.preventDefault();
  }, true);
  // It is fixed to the window, so it goes when the page under it moves.
  const gone = (/** @type {Event} */ e) => { if (field && !(e.target instanceof Node && box?.contains(e.target))) close(); };
  document.addEventListener('scroll', gone, true);
  window.addEventListener('resize', gone);
}
