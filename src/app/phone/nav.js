// Moving around the phone app. The address is the truth: going forward is a new address, the phone's own Back button (or the
// arrow) goes back one, and an open sheet is one Back step too. Screens under the top one stay, so a list is where it was left.

/** @typedef {{ screen: string, arg: string }} Place */
/** @typedef {{ hash: string, place: Place, move: string, leaving?: boolean, id: number }} Layer */

const SLIDE_MS = 360;
const KEEP = 7;
export const HOME = '#m/today';
const TABS = new Set(['today', 'books', 'shops', 'money']);
/** These come up from the bottom, over what was there, and have a cross in place of the arrow. */
const RISES = new Set(['sell', 'charge', 'sold', 'count', 'visit', 'send', 'payout']);

/** @param {string} hash @returns {Place | null} null for an address that isn't the phone app's */
export function placeFrom(hash) {
  if (!hash || hash === '#') return { screen: 'today', arg: '' };
  const m = /^#m\/([a-z-]+)(?:\/(.*))?$/.exec(hash);
  if (!m) return null;
  let arg = m[2] || '';
  try { arg = decodeURIComponent(arg); } catch (_) { /* not ours to read: take it as it is */ }
  return { screen: m[1], arg };
}
/** @param {string} screen @param {string} [arg] */
export const hashOf = (screen, arg = '') => `#m/${screen}${arg === '' ? '' : `/${encodeURIComponent(arg)}`}`;
/** @param {Place} p */
const rises = (p) => RISES.has(p.screen);

const urlFor = (/** @type {string} */ hash) => location.pathname + location.search + hash;
const sheetMark = () => history.state?.phSheet === true;

/** @type {{ layers: Layer[], sheet: boolean }} */
const at = { layers: [], sheet: false };
/** @type {{ paint: () => void, sheet: (open: boolean) => void }} */
let view = { paint() {}, sheet() {} };
let ids = 0, swapping = false, started = false;
/** @type {(() => void) | undefined} */
let after;

const shown = () => at.layers.filter((l) => !l.leaving);
export const layers = () => at.layers;
export const top = () => shown().at(-1) || null;
export const under = () => shown().at(-2) || null;

/** @param {string} hash */
function arrive(hash) {
  const place = placeFrom(hash);
  if (!place) return;
  const list = shown(), now = list.at(-1), below = list.at(-2);
  if (now && placeKey(now.place) === placeKey(place)) return;
  const swap = swapping; swapping = false;
  if (!swap && now && below && placeKey(below.place) === placeKey(place)) {
    const how = rises(now.place) ? 'down' : 'pop';
    at.layers = [...list.slice(0, -2), { ...below, move: how }, { ...now, leaving: true, move: `out-${how}` }];
    setTimeout(() => { at.layers = at.layers.filter((l) => l.id !== now.id || !l.leaving); view.paint(); }, SLIDE_MS);
  } else {
    const how = swap ? 'fade' : rises(place) ? 'up' : 'push';
    const layer = { id: ++ids, hash, place, move: now ? how : '' };
    at.layers = swap || !now ? [...list.slice(0, -1), layer] : [...list.slice(-KEEP, -1), { ...now, move: `out-${how}` }, layer];
  }
  view.paint();
}
const placeKey = (/** @type {Place} */ p) => `${p.screen}/${p.arg}`;

function read() {
  if (at.sheet && !sheetMark()) {
    at.sheet = closing = false; view.sheet(false);
    const then = after; after = undefined;
    then?.();
  }
  arrive(location.hash);
}

/** @param {typeof view} parts */
export function startNav(parts) {
  view = parts;
  if (!started) {
    started = true;
    window.addEventListener('hashchange', read);
    window.addEventListener('popstate', read);
  }
  if (!top()) arrive(placeFrom(location.hash) ? location.hash : '');
}
export function stopNav() {
  if (!started) return;
  started = false;
  window.removeEventListener('hashchange', read);
  window.removeEventListener('popstate', read);
  if (placeFrom(location.hash)) history.replaceState(null, '', urlFor(''));
  at.layers = []; at.sheet = false; after = undefined;
}

let closing = false;
/** Closes the sheet, then does the next thing. @param {() => void} [then] */
export function closeSheet(then) {
  if (!at.sheet) { then?.(); return; }
  after = then;
  // A second tap before the browser has gone back must not go back a whole screen as well.
  if (sheetMark()) { if (!closing) { closing = true; history.back(); } } else { at.sheet = false; view.sheet(false); after = undefined; then?.(); }
}
export function openSheet() {
  if (at.sheet) return;
  at.sheet = true; closing = false;
  history.pushState({ phSheet: true }, '', urlFor(location.hash));
}
export const sheetIsOpen = () => at.sheet;

/** Opens a screen. `swap` puts it in place of the one on screen. @param {string} hash @param {boolean} [swap] */
export function go(hash, swap = false) {
  closeSheet(() => {
    const place = placeFrom(hash), now = top();
    if (!place || (now && placeKey(now.place) === placeKey(place))) return;
    // The four places along the bottom take each other's place: Back from any of them leaves for Today, not the last one seen.
    swapping = swap || (TABS.has(place.screen) && !!now && TABS.has(now.place.screen));
    if (swapping) { history.replaceState(null, '', urlFor(hash)); arrive(hash); }
    else location.hash = hash;
  });
}
export function back() {
  closeSheet(() => { if (shown().length > 1) history.back(); else go(HOME, true); });
}
/** Back to a screen further down, or to it from scratch. @param {string} screen @param {string} [arg] */
export function backTo(screen, arg = '') {
  const list = shown(), i = list.findLastIndex((l) => l.place.screen === screen && (!arg || l.place.arg === arg));
  if (i < 0 || i === list.length - 1) { go(hashOf(screen, arg), true); return; }
  closeSheet(() => {
    const gone = list.length - 1 - i;
    at.layers = [...list.slice(0, i + 1), list[list.length - 1]];
    history.go(-gone);
  });
}
