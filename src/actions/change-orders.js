// Changing what a sale says about its parcel: sent or not, tracking, postage, address. One order can have a line in
// several books, so an order is changed in every book it is in.
import { changeBook } from './change-book.js';

/**
 * Change some sales, each in its own book. Each book is changed and saved once, however many of its sales are in the list.
 * @template {{ bookId: string, entry: any }} T
 * @param {T[]} found
 * @param {string} what in plain words, as for changeBook
 * @param {(entry: any, found: T) => void} change
 * @returns {Promise<any>} settles once every book is saved
 */
export function changeOrders(found, what, change) {
  return Promise.all([...new Set(found.map((f) => f.bookId))].map((bookId) =>
    changeBook(bookId, what, () => { for (const f of found) if (f.bookId === bookId) change(f.entry, f); }).saved));
}
