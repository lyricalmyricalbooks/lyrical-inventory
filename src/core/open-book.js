// The one place a saved book is opened: read from the cloud, sent by another device, kept on this one, or waiting to upload.
//
// A book saved by an older version of the app lacks what came later, and a list emptied on two devices at once can come
// back as nothing at all. Both are put right here, and every figure is worked out again from the records, so the screens
// and the changes can count on every list being there. When the shape of a book changes, bring older ones up to date here
// and nowhere else. Nothing is saved by opening a book: what was filled in goes along with the next change to it.
import { recomputeAfters } from './recompute.js';
import { defaultState } from './store.js';

/** @typedef {import('../types/ledger').BookState} BookState */
/** @typedef {import('../types/ledger').Book} Book */

/**
 * A book with everything it should hold, without working anything out.
 * @param {Book} book
 * @param {any} [saved] the book as it was saved; nothing for one that never was
 * @returns {BookState}
 */
export function completeBook(book, saved) {
  const empty = /** @type {Record<string, any>} */ (defaultState(book));
  const s = { ...empty, ...saved };
  // Only what is missing. Anything odd but present is somebody's record, and stays for a person to look at.
  for (const [name, start] of Object.entries(empty)) if (typeof start === 'object' && !s[name]) s[name] = start;
  return s;
}

/** A saved book, brought up to date and ready for the screen. @param {Book} book @param {any} [saved] @returns {BookState} */
export function openBook(book, saved) {
  const s = completeBook(book, saved);
  recomputeAfters(s, book);
  return s;
}
