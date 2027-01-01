// Website orders: what is known about the link right now, and the small questions every part of it asks.
import { BOOKS, states } from '../core/store.js';
import { SEEN_KEY } from '../core/website-sale.js';
import { cloud } from '../data/cloud.js';
import { storageGet, storageRead, storageSet } from '../data/device.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import { websiteQuietSince } from '../lib/website-link.js';

export const site = {
  started: false,
  wired: false,
  docs: new Map(),           // orderId → pending websiteOrders doc
  ordersSeen: false,
  docsFromCache: false,      // the last snapshot came from this device's cache
  link: { website: null, app: null, catalog: null },
  linkKnown: false,
  linkFromServer: false,     // the heartbeat has been read from the server, not only this device's copy
  importError: '',           // the last import failed; cleared by the next one that works
  publishLasting: false,     // _publishError needs the owner (rules, old storage), not just a retry
  watchError: '',
  publishError: '',
  running: false,
  again: false,
  importTimer: null,
  publishTimer: null,
  publishChain: null,
  publishBooks: new Set(),
  publishAll: false,
  decisions: {},             // orderId → { bookId: { choice, key } }
  later: new Set(),          // orderIds set aside this session
  storage: null,             // the last storage check: { at, books: [...], extras }
  storageRunning: false,
  todoSig: '',               // what the To-do list was last told
  review: [],                // plans that need a person
  tests: [],                 // rehearsal orders (dry run)
  blockedBooks: new Set(),
  moreWaiting: 0,
  waitingOnLoad: 0,
  lastRun: null,             // { at, added, linked, updated }
  refusedMarks: 0,           // orders the last publish couldn't mark done yet
  lastFeedAt: '',
  lastImportAt: '',
  appTodoSig: null,          // what websiteLink/app.todo says (as last written or read)
  appTodoRefused: false,     // the rules refused it: stop until the app reloads
  asking: new Set(),         // link requests being sent right now
  setAside: [],              // books set aside this session, for Undo: [{ key, name }]
  shopOpen: false,           // the long list of website books is unfolded
  detailsOpen: false,        // the long list of differing details is unfolded
  keptCloud: {},             // "Leave as is" choices read from the app's settings
  applying: new Set(),       // differences being copied right now
};
export const UNLINKED_KEY = 'lm-website-unlinked';
const DEVICE_KEY = 'lm-website-link-device';
export const QUIET_CHECK_MS = 5 * 60 * 1000;

// ── Small helpers ──────────────────────────────────────────────────────────

export function online() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function linkAllowed() {
  if (!window.IS_PUBLISHER) return false;
  if (typeof cloud.watchWebsiteOrders !== 'function') return false;
  return typeof cloud.appIsMoved !== 'function' || cloud.appIsMoved();
}

export function build() {
  return typeof __GIT_COMMIT_DATE__ === 'string' ? __GIT_COMMIT_DATE__ : '';
}

export function deviceLabel() {
  let id = '';
  id = storageGet(DEVICE_KEY);
  if (!id) { id = Math.random().toString(36).slice(2, 8); storageSet(DEVICE_KEY, id); }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const kind = /iPhone|iPad|Android|Mobile/i.test(ua) ? 'Phone' : /Mac/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows' : 'Computer';
  return `${kind}${id ? ' ' + id : ''}`;
}

export function titleOf(bookId) {
  return (BOOKS[bookId] && BOOKS[bookId].title) || bookId;
}

export function copies(n) {
  return `${n} ${n === 1 ? 'copy' : 'copies'}`;
}

/** Milliseconds for an ISO string, a Firestore Timestamp or a number; NaN when none. */
function timeOf(value) {
  if (!value) return NaN;
  if (typeof value === 'number') return value;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return Date.parse(String(value));
}

/** "just now", "4 min ago", "3 hours ago", "2 days ago". */
export function ago(when) {
  const t = timeOf(when);
  if (!Number.isFinite(t)) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

export function canWriteBook(bookId) {
  return typeof cloud.bookIsMoved !== 'function' || cloud.bookIsMoved(bookId);
}

export function bookLoaded(bookId) {
  return !!states[bookId] && !states[bookId]._loadFailed;
}

export function noteLinkSeen() {
  if (!storageRead(SEEN_KEY)) storageSet(SEEN_KEY, new Date().toISOString());
}

/** Every website row in every book, grouped by order. Always read fresh. */
export function websiteRowsByOrder() {
  const out = new Map();
  Object.entries(states).forEach(([bookId, s]) => (s && s.hist || []).forEach(h => {
    if (!h || !h.webOrderId) return;
    if (!out.has(h.webOrderId)) out.set(h.webOrderId, []);
    out.get(h.webOrderId).push({ ...h, _bookId: bookId });
  }));
  return out;
}

/** When the website last checked in, if it has gone quiet; else ''. */
export function quietSince() {
  // A copy saved on this device can hold yesterday's check-in: only judge from the server's.
  if (!site.linkFromServer) return '';
  return websiteQuietSince(site.link.website && site.link.website.at, { online: online() });
}

/** Real (not rehearsal) pending orders not yet brought in at their current version, with their books. */
export function heldOrders() {
  return [...site.docs.values()]
    .filter(d => d && d.web && d.web.test !== true)
    .filter(d => !(d.imported && d.imported.hash && d.imported.hash === d.web.hash))
    .map(d => ({ orderId: d.id, books: Object.keys(d.web.books || {}) }));
}

export function bookTitle(id) {
  return (BOOKS[id] && BOOKS[id].title) || id;
}

// ── One to-do list, and books from the website ─────────────────────────────
// docs/website-link.md › "One to-do list and new books". Publisher only, in
// their own view; never in the Test Profile (nothing reaches the website from it).

/**
 * The publisher, outside the Test Profile. Author view needs no check here:
 * the To-do list and the Website orders tab are never drawn in it, and the
 * Add new book form refuses to open there (openAddBookFromWebsite).
 */
export function shopHere() {
  return site.started && !!window.IS_PUBLISHER && !isTestProfileActive();
}

export function denied(e) {
  return !!e && (e.code === 'permission-denied' || e.code === 'PERMISSION_DENIED');
}
