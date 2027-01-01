// Who is using the app: the publisher, or an author locked to their own book.
//
// Decided at sign-in from the account's email. The publisher can also preview
// a book as its author sees it ("Author view"), remembered for this browser
// tab only.
import { activeBook } from './store.js';

const VIEW_KEY = 'lm-author-view-overrides';

let authorSignedIn = false;
let authorBook = null;
let authorViewByBook = {};

// Must match the address the Firestore, Storage and Database rules and the Apps
// Script trust, or the publisher's screens would open for an account the
// database then refuses.
const PUBLISHER_EMAIL = 'lyricalmyricalbooks@gmail.com';

/** Is this signed-in Google account the publisher's, with its address confirmed by Google? @param {{ email?: string | null, emailVerified?: boolean } | null} user */
export function isPublisherAccount(user) {
  return (user?.email || '').toLowerCase().trim() === PUBLISHER_EMAIL && user?.emailVerified === true;
}

/** The publisher signed in. */
export function startPublisherSession() {
  window.IS_PUBLISHER = true;
  authorSignedIn = false;
}

/** An author signed in: they see this one book. @param {string} bookId */
export function startAuthorSession(bookId) {
  window.IS_PUBLISHER = false;
  authorSignedIn = true;
  authorBook = bookId;
}

/** True when an author's own account is signed in (not the publisher's preview). */
export function authorIsSignedIn() {
  return authorSignedIn;
}

/** The one book the signed-in author is locked to, or null. */
export function lockedBook() {
  return authorBook;
}

// The runtime flag set at sign-in is the source of truth. The old 'lm-unlocked'
// key is never written, so relying on it here once hid the "Author view"
// button from every signed-in publisher.
export function isPublisherSession() {
  return !!window.IS_PUBLISHER;
}

/** Is the screen showing what an author sees: an author, or the publisher previewing one book? */
export function isAuthor() {
  if (authorSignedIn) return true;
  const s = sessionStorage.getItem('lm-unlocked') || '';
  if (s.startsWith('author:')) return true;
  return !!(isPublisherSession() && activeBook && activeBook !== 'all' && authorViewByBook[activeBook]);
}

/** Is the publisher previewing this book as its author? @param {string | null} bookId */
export function inAuthorPreview(bookId) {
  return !!(bookId && authorViewByBook[bookId]);
}

export function loadAuthorViewOverrides() {
  try {
    authorViewByBook = JSON.parse(sessionStorage.getItem(VIEW_KEY) || '{}') || {};
  } catch (_) {
    authorViewByBook = {};
  }
}

export function saveAuthorViewOverrides() {
  sessionStorage.setItem(VIEW_KEY, JSON.stringify(authorViewByBook));
}

/** Switch one book between the publisher's view and its author's. @param {string} bookId @returns {boolean} now previewing */
export function toggleAuthorPreview(bookId) {
  authorViewByBook[bookId] = !authorViewByBook[bookId];
  saveAuthorViewOverrides();
  return authorViewByBook[bookId];
}
