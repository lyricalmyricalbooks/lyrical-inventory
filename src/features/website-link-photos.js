// The photos of the books that the website sends with its list, for the phone app's covers.
import { site } from './website-link-state.js';

/** The list the website last sent, which `coverPhoto` has read. @type {any} */
let readFrom = null;
/** @type {Map<string, string>} */
let photos = new Map();

const bareIsbn = (/** @type {any} */ v) => String(v || '').replace(/[^0-9Xx]/g, '').toUpperCase();
const photoAddress = (/** @type {any} */ v) => { const s = String(v || '').trim(); return /^https:\/\/[^\s"'<>]+$/i.test(s) || s.startsWith(`${location.origin}/`) ? s : ''; };

/** A book's photo, where the website has sent one: for the edition linked to it, or one with the same ISBN. Empty when there is none. @param {any} book */
export function coverPhoto(book) {
  const list = site.link.catalog;
  if (!list || !book) return '';
  if (readFrom !== list) {
    readFrom = list; photos = new Map();
    const keep = (/** @type {string} */ key, /** @type {any} */ raw) => { const url = photoAddress(raw?.cover); if (key && url && !photos.has(key)) photos.set(key, url); };
    for (const b of list.linked || []) keep(`id:${b?.inventoryBookId}`, b);
    for (const b of [...(list.linked || []), ...(list.books || [])]) { const isbn = bareIsbn(b?.isbn); if (isbn) keep(`isbn:${isbn}`, b); }
  }
  const isbn = bareIsbn(book.isbn);
  return photos.get(`id:${book.id}`) || (isbn && photos.get(`isbn:${isbn}`)) || '';
}
