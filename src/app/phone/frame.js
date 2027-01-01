// A page of the desktop app, shown as it is under the phone app's top bar. Every page that has no phone screen of its own opens
// this way, and so do the older forms, which work on the book that is on screen.
import { switchBook, switchTab } from '../../core/navigation.js';
import { BOOKS, activeBook } from '../../core/store.js';
import { activePOSSubTab, openFairKitModal, switchPOSSubTab } from '../../features/fair-setup.js';
import { go, hashOf, placeFrom, top } from './nav.js';

/** Pages about one book: which book is part of their address. */
const OF_A_BOOK = new Set(['dashboard', 'website', 'manual', 'consignment', 'history', 'expenses', 'opencall']);
/** Pages the phone has its own screen for. */
const OWN = { today: 'today', 'all-overview': 'books', pos: 'sell', intel: 'ask', todo: 'todo', booknet: 'booknet', customers: 'people', opencall: 'call' };
const AFTER_A_PRESS_MS = 4000;
const SETTLE_MS = 60, SAME_PRESS_MS = 500;

let ours = false, pressedAt = 0, followedAt = 0, timer = 0;
/** The page that is already open behind the phone app, so arriving there doesn't open it again. */
let open = '';

/** What is pressed here opens pages because we asked, so nothing follows. @param {() => void} run */
export function quietly(run) {
  const was = ours; ours = true;
  try { run(); } finally { ours = was; }
}
/** An older form works on the book that is on screen, so put it there first. @param {string} bookId @param {() => void} run */
export function inBook(bookId, run) { quietly(() => { if (BOOKS[bookId] && activeBook !== bookId) switchBook(bookId); run(); }); }

/** @param {string} arg "history", or "history/<book>" */
export function showPage(arg) {
  if (open === arg) { open = ''; return; }
  const [tab, bookId] = arg.split('/');
  quietly(() => {
    if (bookId && BOOKS[bookId] && activeBook !== bookId) switchBook(bookId);
    if (tab === 'all-overview') switchBook('all');
    else if (tab === 'fairkit') openFairKitModal();
    else { switchTab(tab); if (tab === 'pos') switchPOSSubTab('register'); }
  });
  window.scrollTo?.(0, 0);
}

export const pressed = () => { pressedAt = Date.now(); };
/** Something else opened a page: a to-do's button, a search result, a link from the website. @param {string} name */
export function followPage(name) {
  if (ours) return;
  // The app opens pages for itself as it starts, and redraws them; only a person's press, or a link that was followed, moves the phone.
  if (Date.now() - pressedAt > AFTER_A_PRESS_MS && placeFrom(location.hash)) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const own = OWN[name], now = top(), kit = name === 'pos' && activePOSSubTab === 'fairkit';
    if (own && !kit) { if (now?.place.screen !== own) go(hashOf(own), now?.place.screen === 'page'); return; }
    const arg = kit ? 'fairkit' : OF_A_BOOK.has(name) && activeBook && activeBook !== 'all' ? `${name}/${activeBook}` : name;
    if (now?.place.screen === 'page' && now.place.arg === arg) return;
    open = arg;
    // One press can open a book and then a page of it: that is one step back, not two.
    go(hashOf('page', arg), now?.place.screen === 'page' && Date.now() - followedAt < SAME_PRESS_MS);
    followedAt = Date.now();
  }, SETTLE_MS);
}
export const stopFollowing = () => { clearTimeout(timer); open = ''; };
