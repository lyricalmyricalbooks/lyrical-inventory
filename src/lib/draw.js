// Drawing markup on the page without rebuilding what has not changed.
//
//   draw(el, `<ul>…</ul>`)     in place of   el.innerHTML = `<ul>…</ul>`
//
// The page ends up exactly as if everything inside had been thrown away and made again, but the parts that came out the
// same stay as they were: a list keeps its place, a picture doesn't load twice, and a field somebody is in keeps its
// cursor. Anything that looks or reads differently, down to a tick or a half-typed number, is replaced.
//
// Because what stays is the same element, a listener put on something *inside* `el` by hand would be added twice. Name
// what a button does in the markup instead (src/lib/actions.js), or listen on `el` itself.

const FIELDS = 'input, select, textarea';
/** A row is replaced whole: its "Details" button and labels (src/lib/phone-layout.js) are made from all of its cells. */
const WHOLE = new Set(['TR', 'INPUT', 'SELECT', 'TEXTAREA', 'svg']);

let following = false;
let left = false;

/**
 * Redraw a page nobody asked to see redrawn: another device sold a copy. A fold somebody opened stays open, and a part of
 * the page where somebody is filling something in is left until they are done: the rest of a form (the rate beside an
 * amount in dollars) goes with what they have picked so far. So is a form somebody opened, typed in or not: opening a
 * payout to correct it fills it in by code.
 * @param {() => void} render
 * @returns {boolean} whether a part was left as it was, so it still shows what it did before
 */
export function refreshing(render) {
  const before = following;
  following = true;
  left = false;
  try { render(); } finally { following = before; }
  return left;
}

/** Fields a person has typed in or changed. Code that fills one in says nothing. @type {WeakSet<EventTarget>} */
const touched = new WeakSet();
if (typeof document !== 'undefined') {
  for (const type of ['input', 'change']) document.addEventListener(type, ({ target }) => { if (target) touched.add(target); }, true);
}

const asDrawn = (/** @type {any} */ field) => {
  if (field.type === 'checkbox' || field.type === 'radio') return field.checked === field.defaultChecked;
  if (field.tagName !== 'SELECT') return field.value === field.defaultValue;
  const chosen = [...field.options].findLastIndex((option) => option.defaultSelected);
  return field.selectedIndex === Math.max(0, chosen);
};

const beingFilledIn = (/** @type {Element} */ el) => [...el.querySelectorAll(FIELDS)].some((field) => touched.has(field) && !asDrawn(field));

/** A form the markup draws shut, that somebody has opened. */
const openedForm = (/** @type {Element} */ el, /** @type {Element} */ next) => [...next.querySelectorAll('[id][hidden]')].some((shut) => (
  shut.querySelector(FIELDS) && el.querySelector(`#${CSS.escape(shut.id)}:not([hidden])`)));

/** @param {any} field what it holds now, beyond its markup */
const held = (field) => (field.type === 'checkbox' || field.type === 'radio' ? field.checked
  : field.type === 'file' ? field.files.length : field.tagName === 'SELECT' ? field.selectedIndex : field.value);

function sameFields(/** @type {any} */ now, /** @type {any} */ next) {
  if (now.matches(FIELDS)) return held(now) === held(next);
  const a = now.querySelectorAll(FIELDS);
  const b = next.querySelectorAll(FIELDS);
  for (let i = 0; i < a.length; i++) if (held(a[i]) !== held(b[i])) return false;
  return true;
}

// What src/lib/phone-layout.js adds to a table row once it is on the page. It is no reason to draw the row again.
const ADDED = new Set(['role', 'data-phone-label']);
const ADDED_CLASS = /^(phone-.*|is-selectable|has-label-button)$/;
const isAdded = (/** @type {any} */ node) => node.nodeType === 1 && node.classList.contains('phone-record-toggle');
const ownClasses = (/** @type {Element} */ el) => [...el.classList].filter((name) => !ADDED_CLASS.test(name)).join(' ');
const ownAttributes = (/** @type {Element} */ el) => [...el.attributes]
  .filter(({ name, value }) => !ADDED.has(name) && name !== 'class' && !(name === 'id' && value.startsWith('phone-record-field-')));

function sameRowPart(/** @type {any} */ now, /** @type {any} */ next) {
  if (now.nodeType !== next.nodeType || now.nodeName !== next.nodeName) return false;
  if (now.nodeType !== 1) return now.nodeValue === next.nodeValue;
  const attributes = ownAttributes(now);
  if (attributes.length !== ownAttributes(next).length || ownClasses(now) !== ownClasses(next)
    || attributes.some(({ name, value }) => next.getAttribute(name) !== value)) return false;
  const children = [...now.childNodes].filter((child) => !isAdded(child));
  return children.length === next.childNodes.length && children.every((child, i) => (
    now.nodeName === 'TR' ? sameRowPart(child, next.childNodes[i]) : child.isEqualNode(next.childNodes[i])));
}

function same(/** @type {any} */ now, /** @type {any} */ next) {
  const alike = now.isEqualNode(next) || (now.nodeName === 'TR' && next.nodeName === 'TR' && sameRowPart(now, next));
  return alike && (now.nodeType !== 1 || sameFields(now, next));
}

/** The same box with something else in it, so only the inside needs drawing. */
function sameBox(/** @type {any} */ now, /** @type {any} */ next) {
  if (now.nodeType !== 1 || now.nodeName !== next.nodeName || WHOLE.has(now.nodeName)) return false;
  if (following && now.nodeName === 'DETAILS') next.open = now.open;
  return now.cloneNode(false).isEqualNode(next.cloneNode(false));
}

/** @param {Element} el @param {Element} next */
function drawInside(el, next) {
  const was = [...el.childNodes];
  const will = [...next.childNodes];
  let start = 0;
  while (start < was.length && start < will.length && same(was[start], will[start])) start++;
  let wasEnd = was.length;
  let willEnd = will.length;
  while (wasEnd > start && willEnd > start && same(was[wasEnd - 1], will[willEnd - 1])) { wasEnd--; willEnd--; }
  const after = was[wasEnd] || null;
  for (let i = start; i < Math.max(wasEnd, willEnd); i++) {
    const now = i < wasEnd ? was[i] : null;
    const then = i < willEnd ? will[i] : null;
    if (!then) now?.remove();
    else if (!now) el.insertBefore(then, after);
    else if (same(now, then)) continue;
    else if (sameBox(now, then)) drawInside(/** @type {Element} */ (now), /** @type {Element} */ (then));
    else el.replaceChild(then, now);
  }
}

/** @type {Document | undefined} A page that is never shown, so pictures in the markup don't load before they are needed. */
let aside;

/**
 * Put `html` inside `el`, touching only what is different from what is there.
 * @param {Element} el @param {string} html
 */
export function draw(el, html) {
  if (!el.firstElementChild || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') { el.innerHTML = html; return; }
  aside ??= document.implementation.createHTMLDocument('');
  const next = aside.importNode(el, false);
  next.innerHTML = html;
  if (following && (beingFilledIn(el) || openedForm(el, next))) { left = true; return; }
  const at = /** @type {any} */ (el.ownerDocument.activeElement);
  const place = at && at !== el && el.contains(at) && at.id ? { id: at.id, tag: at.tagName } : null;
  // A list of choices drawn on its own: the one picked is not in any choice, so it goes back to the one the markup picks.
  // A page that is only following a change leaves what somebody chose, if it is still there.
  const list = /** @type {any} */ (el.tagName === 'SELECT' ? el : null);
  const chosen = list && following && touched.has(el) && !asDrawn(el) ? list.value : null;
  const picked = list && /** @type {any} */ (next).selectedIndex;
  drawInside(el, next);
  if (list) {
    list.selectedIndex = picked;
    if (chosen !== null && [...list.options].some((option) => option.value === chosen)) list.value = chosen;
  }
  // The field somebody is in had to be replaced: put them back in the new one.
  if (place && !el.contains(at)) {
    const again = /** @type {HTMLElement | null} */ (el.querySelector(`#${CSS.escape(place.id)}`));
    if (again?.tagName === place.tag && !again.hasAttribute('data-on-focus')) again.focus({ preventScroll: true });
  }
}
