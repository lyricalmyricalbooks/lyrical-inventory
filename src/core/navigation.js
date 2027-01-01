// Moving around the app, and asking it to draw itself again.
//
// Any screen can ask for these. What they do is decided by the app's shell, which draws every screen and so can't be
// imported by one: it hands the real ones over at start-up (startNavigation).

/**
 * @typedef {object} Shell
 * @property {(tab: string) => void} switchTab
 * @property {(bookId: string) => void} switchBook
 * @property {() => void} renderAll
 * @property {() => void} renderCurrent
 * @property {() => void} scheduleRender
 * @property {() => void} updateAllOverview
 * @property {() => void} updateHeader
 */

/** @type {Partial<Shell>} */
let shell = {};

/** @param {Shell} parts */
export function startNavigation(parts) { shell = parts; }

/** Open a page by name ("history", "pos"). @param {string} tab */
export function switchTab(tab) { shell.switchTab?.(tab); }

/** Put a book, or 'all', on screen. @param {string} bookId */
export function switchBook(bookId) { shell.switchBook?.(bookId); }

/** Draw the page that is showing. */
export function renderAll() { shell.renderAll?.(); }

/** Draw whatever is on screen: the page that is showing, or All books. */
export function renderCurrent() { shell.renderCurrent?.(); }

/** Draw once on the next frame, however many changes ask for it. */
export function scheduleRender() { shell.scheduleRender?.(); }

/** Draw the All books page. */
export function updateAllOverview() { shell.updateAllOverview?.(); }

/** Draw the top bar's figures. */
export function updateHeader() { shell.updateHeader?.(); }

// Read from the DOM rather than tracked in a variable, so it cannot drift from
// the panel the user is actually looking at.
export function visibleTabName() {
  const panel = document.querySelector('.tab-panel.active');
  return panel && panel.id.startsWith('tab-') ? panel.id.slice(4) : '';
}
