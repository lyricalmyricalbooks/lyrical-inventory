// Is this book a practice one? By id, for code that has only that.
import { BOOKS } from './store.js';
import { isTestBook } from '../lib/test-book.js';

export function isTestBookId(bid) {
  if (!bid) return false;
  const str = String(bid).toLowerCase().trim();
  if (isTestBook({ id: str })) return true;
  if (BOOKS && BOOKS[bid]) return isTestBook(BOOKS[bid]);
  if (BOOKS) {
    const found = Object.values(BOOKS).find(b => (b.id && String(b.id).toLowerCase() === str) || (b.title && String(b.title).toLowerCase() === str));
    if (found) return isTestBook(found);
  }
  return false;
}
