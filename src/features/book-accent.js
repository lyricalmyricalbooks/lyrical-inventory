// The open book's own colour.
import { BOOKS } from '../core/store.js';

/** The open book's own colour, used for its dot. Everything else on a page is ink. */
export function applyBookAccentTokens(bookId) {
  const book = bookId && bookId !== 'all' ? BOOKS[bookId] : null;
  document.documentElement.style.setProperty('--book-accent', book?.accent || 'var(--os-ink)');
}
