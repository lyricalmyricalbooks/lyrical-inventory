// Buttons that name an action instead of carrying code.
//
//   <button data-action="intel.apply" data-batch="b1">Make this change</button>
//   registerActions({ 'intel.apply': (el) => applyIntelProposal(el.dataset.batch) });
//
// One listener on the page runs the named action for whatever was clicked,
// changed or typed into, however recently that markup was drawn:
//
//   data-action="name"     on click
//   data-on-change="name"  on change (checkboxes, selects)
//   data-on-input="name"   on input (typing)
//
// Why not an inline click handler with the value pasted into its call: that
// attribute is code the browser compiles from the page. Anything interpolated
// into it — a book title, an order id, a suggestion the assistant wrote — is
// one stray quote away from running as script, and escaping it for HTML doesn't help, because the browser decodes
// the HTML before it runs the JS. Values here travel in data-* attributes,
// which are only ever read as text. Once no inline handlers are left, the page
// can also ask the browser to refuse inline script altogether.
//
// A handler gets (element, event). Names are global, so prefix them with the
// screen (`intel.`, `bc.`); registering a name twice is an error.
//
// ── Calling a page function ──
// A button that only has to call one of the app's own functions says which,
// and what to pass, as a list:
//
//   <button data-action='["switchTab","shipping"]'>     in index.html
//   `<button ${on.click('openEditHist', i)}>`           in a template
//
// Only functions given to `exposeToPage` can be called, and the values are
// data, never code. Several calls in a row are a list of lists. "$value",
// "$checked", "$this" and "$event" stand for the field's value, its tick, the
// element and the event, "$open" for whether a <details> is open, and
// "$data.uid" for its data-uid. These do small things without a function:
// "$stop", "$prevent", "$select", ["$press","some-id"], ["$mark","manual"]
// (sets data-manual="1"), "$fold" (closes the <details> around it) and "$self"
// (what follows runs only when the element itself was pressed, not something
// in it: the backdrop of a pop-up). Calls also run on the other events in
// EVENTS, as data-on-…, and:
//
//   data-on-enter='[…]'   when Enter is pressed in a field
//   data-keys             Enter and the space bar press this one too (for
//                         something with role="button" that isn't a button)
//
// Calls run the way inline handlers did: from what was clicked outwards until
// one stops the event, and never held back while an earlier press is saving.

import { escapeHtml } from './html.js';

const registry = new Map();
const callable = new Set();
const pending = new WeakSet();
let reportFailure;

export function onActionFailure(handler) {
  reportFailure = handler;
}

function failed(name, error) {
  console.error(`[actions] ${name} failed`, error);
  try { reportFailure?.(name); } catch (_) { /* reporting must never block another action */ }
}

/** Each event, and the attribute read for it. */
const EVENTS = {
  click: 'data-action', change: 'data-on-change', input: 'data-on-input', keydown: 'data-on-keydown', submit: 'data-on-submit',
  paste: 'data-on-paste', mousedown: 'data-on-mousedown', dragover: 'data-on-dragover', dragleave: 'data-on-dragleave', drop: 'data-on-drop',
  focus: 'data-on-focus', blur: 'data-on-blur', toggle: 'data-on-toggle',
};
let wired = false;

/** @param {Record<string, (el: HTMLElement, event: Event) => unknown>} handlers */
export function registerActions(handlers) {
  for (const [name, fn] of Object.entries(handlers)) {
    if (registry.has(name)) throw new Error(`Action "${name}" is already registered`);
    if (typeof fn !== 'function') throw new Error(`Action "${name}" is not a function`);
    registry.set(name, fn);
  }
  wire();
}

/** For tests: the names currently registered. */
export function registeredActions() {
  return [...registry.keys()];
}

/**
 * Let the page's markup call these by name. They go on `window`, where a
 * screen that loads later puts its own function in place of its stand-in.
 * @param {Record<string, unknown>} functions
 */
export function exposeToPage(functions) {
  for (const name of Object.keys(functions)) callable.add(name);
  Object.assign(window, functions);
  wire();
}

/** The same for functions that are on `window` already. @param {string[]} names */
export function allowOnPage(names) {
  for (const name of names) callable.add(name);
  wire();
}

/** For tests: whether the page may call this name. */
export const isExposed = (name) => callable.has(name);

class StandIn {
  constructor(name) { this.name = `$${name}`; }
}

/** What the element or event holds at the time: `now('value')`, `now('checked')`, `now('this')`, `now('event')`, `now('open')`, `now('data.uid')`. */
export const now = (name) => new StandIn(name);

// Text that starts with $ is marked, so a title or an id is never taken for a stand-in.
function pack(v) {
  if (v instanceof StandIn) return v.name;
  if (v === undefined) return '$undefined';
  return typeof v === 'string' && v.startsWith('$') ? `$${v}` : v;
}

/** One call, `calls('fn', 1)`, or several, `calls(['fn', 1], ['other'])`, as the text of an attribute (not escaped). */
export function calls(...list) {
  const one = (/** @type {any[]} */ [name, ...args]) => [name, ...args.map(pack)];
  return JSON.stringify(Array.isArray(list[0]) ? list.map(one) : one(list));
}

/** The whole attribute, for a template: `on.click('openEditHist', i)`, `on.change('setYear', now('value'))`. */
export const on = Object.fromEntries([...Object.entries(EVENTS), ['enter', 'data-on-enter']]
  .map(([type, attr]) => [type, (...list) => `${attr}="${escapeHtml(calls(...list))}"`]));

/**
 * What a button should do, kept as data until it is drawn: one call,
 * `['fn', 1]`, or several, `[['fn', 1], ['other']]`. Always given back as several.
 * @param {any} action
 * @returns {any[][]}
 */
export const callList = (action) => (!Array.isArray(action) || !action.length ? [] : Array.isArray(action[0]) ? action : [action]);

/** The calls an element makes, each as [name, ...values]. Empty when it names an action, or does nothing. */
export function callsOf(el, attr = EVENTS.click) {
  const text = el?.getAttribute(attr) || '';
  if (text[0] !== '[') return [];
  try {
    const list = JSON.parse(text);
    return Array.isArray(list[0]) ? list : [list];
  } catch (err) {
    failed(text.slice(0, 60), err);
    return [];
  }
}

/** Whether pressing the element passes this value on, such as the page a menu button opens. */
export const pressPasses = (el, value) => callsOf(el).some(([, ...args]) => args.includes(value));

/** The page a menu button opens, or ''. */
export const pageOpenedBy = (el) => String(callsOf(el).find(([name]) => name === 'switchTab')?.[1] || '');

function unpack(v, el, event) {
  if (typeof v !== 'string' || v[0] !== '$') return v;
  if (v[1] === '$') return v.slice(1);
  if (v.startsWith('$data.')) return el.dataset[v.slice(6)];
  return { $value: el.value, $checked: el.checked, $open: el.open, $this: el, $event: event }[v];
}

/** @type {Map<string, (el: any, event: Event, ...rest: any[]) => void>} */
const BUILT_IN = new Map([
  ['$stop', (el, event) => event.stopPropagation()],
  ['$prevent', (el, event) => event.preventDefault()],
  ['$select', (el) => el.select()],
  ['$press', (_el, _event, id) => document.getElementById(id)?.click()],
  ['$mark', (el, _event, name) => { el.dataset[name] = '1'; }],
  ['$fold', (el) => { el.closest('details').open = false; }],
]);

function runCalls(el, attr, event) {
  for (const [name, ...args] of callsOf(el, attr)) {
    try {
      if (name === '$self') { if (event.target !== el) return; } else if (BUILT_IN.has(name)) BUILT_IN.get(name)?.(el, event, ...args);
      else if (callable.has(name) && typeof window[name] === 'function') /** @type {(...a: any[]) => any} */ (window[name])(...args.map((v) => unpack(v, el, event)));
      else failed(name, new Error('No such page function'));
    } catch (err) {
      failed(name, err);
      return; // the calls after it were written to follow it
    }
  }
}

function wire() {
  if (wired || typeof document === 'undefined') return;
  wired = true;
  for (const [type, attr] of Object.entries(EVENTS)) {
    document.addEventListener(type, prepare, true);
    document.addEventListener(type, (event) => {
      const el = event.target instanceof Element && event.target.closest(`[${attr}]:not([${attr}^="["])`);
      if (el) runNamed(el.getAttribute(attr), el, event);
    });
  }
}

/** @type {WeakMap<Element, Set<string>>} */
const listening = new WeakMap();

// An event passes here first, on its way down. What it is about to reach gets
// a listener of its own for its calls, so they run where an inline handler
// did: after what is inside it, before what is around it, and not at all once
// something inside has stopped the event.
/** @param {Event} event */
function prepare(event) {
  for (let el = event.target instanceof Element ? event.target : null; el; el = el.parentElement) {
    const calls = el.getAttribute(EVENTS[event.type])?.[0] === '[';
    if (!calls && !(event.type === 'keydown' && (el.hasAttribute('data-keys') || el.hasAttribute('data-on-enter')))) continue;
    const types = listening.get(el) || new Set();
    if (types.has(event.type)) continue;
    listening.set(el, types.add(event.type));
    el.addEventListener(event.type, own);
  }
}

/** @param {Event} event */
function own(event) {
  const el = /** @type {Element} */ (event.currentTarget);
  runCalls(el, EVENTS[event.type], event);
  if (event.type !== 'keydown' || event.target !== el) return;
  const { key } = /** @type {KeyboardEvent} */ (event);
  const press = el.hasAttribute('data-keys') && (key === 'Enter' || key === ' ');
  if (!press && !(el.hasAttribute('data-on-enter') && key === 'Enter')) return;
  event.preventDefault();
  runCalls(el, press ? EVENTS.click : 'data-on-enter', event);
}

function runNamed(name, el, event) {
  const fn = registry.get(name);
  if (!fn) {
    // Receipt Finder handles its own unqualified names inside its panel.
    if (name.includes('.')) failed(name, new Error('No registered action'));
    return;
  }
  // Deduplicate only clicks on the same button. Input events, other rows
  // and separate Stop/Cancel buttons must remain responsive.
  const button = event.type === 'click' && el.matches('button');
  if (button && (pending.has(el) || el.matches(':disabled'))) return;
  const busy = el.getAttribute('aria-busy');
  try {
    const out = fn(el, event);
    if (!out || typeof out.then !== 'function') return;
    if (button) {
      pending.add(el);
      el.setAttribute('aria-busy', 'true');
    }
    const release = () => {
      if (!button) return;
      pending.delete(el);
      if (busy === null) el.removeAttribute('aria-busy');
      else el.setAttribute('aria-busy', busy);
    };
    Promise.resolve(out).then(release, err => {
      release();
      failed(name, err);
    });
  } catch (err) {
    failed(name, err);
  }
}
