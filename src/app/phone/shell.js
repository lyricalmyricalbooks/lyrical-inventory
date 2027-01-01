// What holds the phone's screens: the layers that slide, the dock, the sheet that comes up, and the message with Undo. It only
// draws; where we are is in nav.js, and what each screen says is in the file it is named after.
import { on } from '../../lib/actions.js';
import { draw } from '../../lib/draw.js';
import { S, btn, ic, pageTop } from './kit.js';
import { closeSheet, layers, openSheet, sheetIsOpen, top } from './nav.js';

/** @typedef {import('./kit.js').Screen} Screen @typedef {import('./kit.js').Sheet} Sheet @typedef {import('./nav.js').Place} Place */
const TABS = /** @type {[string, string, string][]} */ ([['today', 'Today', 'today'], ['books', 'Books', 'books'], ['shops', 'Shops', 'shop'], ['money', 'Money', 'money']]);
const TOAST_MS = 3200, UNDO_MS = 8000;

/** @type {HTMLElement | null} */
let root = null;
/** @type {{ screen: (p: Place) => Screen, sheet: (name: string, args: any[]) => Sheet, shown: (p: Place, id: number) => void }} */
let parts;
/** @type {{ name: string, args: any[] } | null} */
let sheetNow = null;
/** @type {Map<number, HTMLElement>} */
const made = new Map();
/** @type {{ screen: string, run: () => void } | null} */
let arriving = null;
let lastShown = -1, timer = 0;
/** @type {(() => void) | null} */
let undo = null;
/** @type {Element | null} */
let before = null;

const part = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (root).querySelector(sel));

/** @param {typeof parts} given @returns {HTMLElement} */
export function mount(given) {
  parts = given;
  root = document.createElement('div');
  root.id = 'ph-app'; root.className = 'ph';
  draw(root, `<div class="stage"><main class="view" id="ph-main"></main>
    <div class="dock"><nav aria-label="Main"><i class="ind"></i>${TABS.map(([id, name, icon]) => `<button type="button" data-tab="${id}" ${on.click('openPhoneTab', id)}>${ic(icon)}${name}</button>`).join('')}</nav><button type="button" class="go" ${on.click('openPhoneScreen', 'sell', '')}>${ic('tag')}Sell</button></div>
    <div class="told" role="status"><span></span><button type="button" ${on.click('phoneUndo')}>Undo</button></div>
    <div class="scrim" ${on.click('closePhoneSheet')}></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="ph-sheet-t"><div class="gr"><div><h2 id="ph-sheet-t" tabindex="-1"></h2><button type="button" class="rb" ${on.click('closePhoneSheet')} aria-label="Close">${ic('x')}</button></div></div><div class="in"></div><div class="ft"></div></div></div>`);
  document.body.append(root);
  root.addEventListener('scroll', onScroll, true);
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetIsOpen()) { e.stopPropagation(); closeSheet(); } });
  wireDrag(part('.sheet .gr'));
  return root;
}
export function unmount() {
  clearTimeout(timer); clearTimeout(soon); soon = 0;
  root?.remove(); root = null; made.clear(); sheetNow = null; arriving = null; undo = null; lastShown = -1;
}
export const mounted = () => !!root;

/** @param {Event} e */
function onScroll(e) {
  const bd = /** @type {HTMLElement} */ (e.target);
  if (bd.classList?.contains('bd')) bd.parentElement?.toggleAttribute('data-moved', bd.scrollTop > 30);
}

/** A screen that breaks says so, and the rest of the app keeps working. @param {Place} place @returns {Screen} */
function build(place) {
  try { return parts.screen(place); } catch (e) {
    console.error(`The phone screen "${place.screen}" failed`, e);
    return { hd: pageTop(''), bd: '<div class="card"><h2>This screen stopped working</h2><p class="sm in1">Nothing was changed. Try it again, or go back.</p></div>', ft: btn('Try again', on.click('openPhoneAgain'), 'k w') };
  }
}
/** @param {Screen} s */
const inside = (s) => `${s.hd || ''}${s.raw ?? `<div class="bd">${s.bd || ''}</div>`}${s.ft ? `<div class="ft">${s.ft}</div>` : ''}`;

/** Every layer where nav.js has it. The ones underneath keep what they showed, so Back finds them as they were. */
export function paint() {
  if (!root) return;
  const view = part('.view'), list = layers(), now = top();
  for (const [id, el] of made) if (!list.some((l) => l.id === id)) { el.remove(); made.delete(id); }
  for (const l of list) {
    const isTop = l.id === now?.id;
    let el = made.get(l.id);
    if (!el) { el = document.createElement('div'); el.dataset.id = String(l.id); view.append(el); made.set(l.id, el); }
    if (isTop) {
      const s = build(l.place);
      draw(el, inside(s));
      el.dataset.cls = s.cls || ''; el.dataset.tab = s.tab || '';
      if (lastShown !== l.id) { lastShown = l.id; parts.shown(l.place, l.id); }
    }
    const cls = ['scr', el.dataset.cls, el.dataset.tab && 'dk', l.move, !isTop && !l.leaving && 'rest'].filter(Boolean).join(' ');
    if (el.className !== cls) el.className = cls;
    el.toggleAttribute('inert', !isTop);
  }
  dock();
  if (arriving && now?.place.screen === arriving.screen) { const { run } = arriving; arriving = null; setTimeout(run, 0); }
}
function dock() {
  const now = top(), tab = now && !sheetNow ? made.get(now.id)?.dataset.tab || '' : '', bar = part('.dock');
  bar.classList.toggle('off', !tab); bar.toggleAttribute('inert', !tab);
  part('.told').classList.toggle('low', !tab);
  for (const b of bar.querySelectorAll('[data-tab]')) { if (b.getAttribute('data-tab') === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  const at = TABS.findIndex(([id]) => id === tab);
  if (at >= 0) part('.ind').style.transform = `translateX(${at * 100}%)`;
}
/** Draw what is on screen again, and the sheet over it. */
export function redraw() {
  if (!root) return;
  paint();
  if (sheetNow) fill();
}
let soon = 0;
/** The same, once, however many changes ask. */
export function redrawSoon() { if (!soon && root) soon = window.setTimeout(() => { soon = 0; redraw(); }, 60); }
/** Only the list under a search field, so the field keeps its cursor. @param {string} html */
export function redrawList(html) { const now = top(), bd = now && made.get(now.id)?.querySelector('.bd'); if (bd) draw(bd.querySelector('[data-found]') || bd, html); }
/** Do this once the screen with this name is the one showing. @param {string} screen @param {() => void} run */
export function whenAt(screen, run) { if (top()?.place.screen === screen && !sheetIsOpen()) run(); else arriving = { screen, run }; }
export const scrollToTop = () => { const now = top(); (now && made.get(now.id)?.querySelector('.bd'))?.scrollTo?.({ top: 0, behavior: 'smooth' }); };

// ── The sheet ──────────────────────────────────────────

function fill() {
  if (!sheetNow) return;
  /** @type {Sheet} */
  let s;
  try { s = parts.sheet(sheetNow.name, sheetNow.args); } catch (e) { console.error(`The phone sheet "${sheetNow.name}" failed`, e); s = { t: 'Something went wrong', b: '<p class="under1">Nothing was changed. Close this and try again.</p>' }; }
  draw(part('#ph-sheet-t'), s.t);
  draw(part('.sheet .in'), s.b); draw(part('.sheet .ft'), s.f || '');
  part('.sheet .ft').hidden = !s.f;
}
/** @param {string} name @param {any[]} args */
export function showSheet(name, args) {
  if (!root) return;
  if (!sheetNow) before = document.activeElement;
  const fresh = sheetNow?.name !== name;
  sheetNow = { name, args };
  if (fresh) for (const k of ['cash', 'price']) delete S.typed[k];
  fill();
  root.classList.add('up'); part('.stage').classList.add('open'); part('.sheet').toggleAttribute('inert', false); part('.view').toggleAttribute('inert', true);
  part('.sheet').style.transform = ''; part('.sheet .in').scrollTop = 0;
  openSheet(); dock();
  part('#ph-sheet-t').focus({ preventScroll: true });
}
/** nav.js says the sheet has gone. */
export function sheetGone() {
  sheetNow = null;
  if (!root) return;
  // It is still sliding away: a second tap on its button must not do the thing twice.
  root.classList.remove('up'); part('.stage').classList.remove('open'); part('.sheet').toggleAttribute('inert', true); part('.view').toggleAttribute('inert', false); part('.sheet').style.transform = '';
  dock();
  if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
  before = null;
}
/** Pull it down to close it. @param {HTMLElement} grip */
function wireDrag(grip) {
  let from = 0, by = 0, held = false;
  const sheet = part('.sheet');
  grip.addEventListener('pointerdown', (e) => { if (/** @type {Element} */ (e.target).closest('button')) return; held = true; from = e.clientY; by = 0; sheet.style.transition = 'none'; grip.setPointerCapture?.(e.pointerId); });
  grip.addEventListener('pointermove', (e) => { if (!held) return; by = Math.max(0, e.clientY - from); sheet.style.transform = `translateY(${by}px)`; });
  const end = () => { if (!held) return; held = false; sheet.style.transition = ''; if (by > 90) closeSheet(); else sheet.style.transform = ''; };
  grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
}

// ── The message ────────────────────────────────────────

/** @param {string} text @param {{ undo?: () => void, bad?: boolean }} [more] */
export function say(text, more = {}) {
  if (!root) return;
  const el = part('.told');
  document.getElementById('toast')?.classList.remove('show');
  undo = more.undo || null;
  /** @type {HTMLElement} */ (el.firstElementChild).textContent = text;
  /** @type {HTMLElement} */ (el.lastElementChild).hidden = !undo;
  el.classList.toggle('err', !!more.bad); el.classList.add('on');
  clearTimeout(timer);
  timer = window.setTimeout(hush, undo ? UNDO_MS : more.bad ? 6500 : TOAST_MS);
}
export function hush() { undo = null; if (root) part('.told').classList.remove('on'); }
export function takeUndo() { const run = undo; hush(); run?.(); }
/** @type {Set<string>} */
const going = new Set();
/** One at a time: a second tap while the first is still saving does nothing. @param {string} key @param {() => Promise<any>} run */
export async function alone(key, run) { if (going.has(key)) return; going.add(key); try { await run(); } finally { going.delete(key); } }
/** Something was written down: say so, with the app's own way back from it. @param {string} text @param {(() => void) | undefined} undo */
export const saved = (text, undo) => say(text, undo ? { undo: () => { undo(); redraw(); say('Taken back'); } } : {});
