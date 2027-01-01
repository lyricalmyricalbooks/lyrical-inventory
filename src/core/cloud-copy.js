// What this device knows of each book's copy in the cloud: what it last held, when it was last written, and the copy the
// screen was built on.
import { cloud } from '../data/cloud.js';

/** Each book as the cloud last confirmed it, as JSON. @type {Record<string, string>} */
export const lastSavedHashes = Object.create(null);
/** When each book was last written from this device (ms). @type {Record<string, number>} */
export const lastSaveTimes = Object.create(null);

// The cloud copy (per part, as saveBook stores it) that each book's screen was last built on. It is the merge base for the
// next save of that screen. The live base in data/firebase/records.js (savedCopies) moves on whenever the cloud does, including when
// a change this screen never showed uploads (one queued in an earlier session, say); merging against it then made that change
// look like part of our own starting point, and the next sale wrote over it.
/** @type {Map<string, Record<string, string>>} */
const screenBases = new Map();

/** @param {string} bookId @param {Record<string, string> | undefined} base */
export function noteScreenBase(bookId, base) {
  if (base && typeof base === 'object' && Object.keys(base).length) screenBases.set(bookId, { ...base });
  else screenBases.delete(bookId);
}

/** @param {string} bookId */
export function screenBaseFor(bookId) {
  const base = screenBases.get(bookId);
  return base ? { ...base } : undefined;
}

/** What the cloud holds of a book by now, as the next save will compare it. @param {string} bookId */
export const liveBaseFor = (bookId) => (typeof cloud.baseFor === 'function' ? cloud.baseFor(bookId) : undefined);

/**
 * The cloud copy this screen was built on is about to be deleted: a book re-added under the same id must not merge against it,
 * or its first save would treat everything the old book also had as deleted.
 * @param {string} bookId
 */
export function forgetCloudCopy(bookId) {
  screenBases.delete(bookId);
  delete lastSavedHashes[bookId];
}

/** True once the cloud can be read and written. Until then every change waits on this device. */
export let cloudReady = false;
export function noteCloudReady() { cloudReady = true; }
