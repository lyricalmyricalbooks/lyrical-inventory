// Choosing a book: the menu in the top bar.
import { switchBook } from '../core/navigation.js';
import { BOOK_LIST, activeBook } from '../core/store.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { bookCoverHtml, bookDotStyle } from './bento.js';
import { isTestBook } from '../lib/test-book.js';

let _bookDropdownOutsideHandler = null;

function bookSwitcherItems() {
  return [{ id: 'all', title: 'All books', accent: 'rgba(255,255,255,.25)' }]
    .concat(BOOK_LIST.filter(b => !isTestBook(b)).map(b => ({ id: b.id, title: b.title, accent: b.accent })));
}

// The phone's book picker: a row of outlined chips (the side menu and Today
// both use it), each a plain button with the book's colour square. The
// header dropdown above stays the desktop control; both call switchBook().
/** @param {HTMLElement | null} container @param {{ onPick?: () => void }} [opts] */
export function renderBookChips(container, { onPick } = {}) {
  if (!container) return;
  const active = activeBook || 'all';
  container.replaceChildren(...bookSwitcherItems().map((it) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'book-chip' + (it.id === active ? ' is-on' : '');
    chip.setAttribute('aria-pressed', String(it.id === active));
    if (it.id !== 'all') {
      const sw = document.createElement('span');
      sw.className = 'book-chip-sw';
      sw.setAttribute('aria-hidden', 'true');
      sw.style.background = it.accent;
      chip.appendChild(sw);
    }
    chip.append(it.title);
    chip.addEventListener('click', () => { switchBook(it.id); onPick?.(); });
    return chip;
  }));
}

export function buildBookSwitcher() {
  const menu = $('book-dropdown-menu');
  if (!menu) return;
  menu.innerHTML = '';

  const items = bookSwitcherItems();

  items.forEach((it) => {
    const isActive = (activeBook || 'all') === it.id;
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'book-dd-item' + (isActive ? ' active' : '');
    item.dataset.id = it.id;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(isActive));
    item.onclick = (e) => { e.stopPropagation(); switchBook(it.id); closeBookDropdown(); };
    item.innerHTML = `${bookCoverHtml(it.id)}<span class="book-dd-dot" style="${escapeHtml(bookDotStyle(it.id))}"></span>${escapeHtml(it.title)}`;
    menu.appendChild(item);
  });
}

export function toggleBookDropdown() {
  const wrap = $('book-dropdown');
  if (!wrap) return;
  if (wrap.classList.contains('open')) {
    closeBookDropdown();
  } else {
    // Rebuild so highlight reflects current activeBook
    buildBookSwitcher();
    wrap.classList.add('open');
    $('book-dropdown-btn')?.setAttribute('aria-expanded', 'true');
    // Defer outside-click listener so it doesn't fire on the click that opened the menu
    setTimeout(() => {
      if (_bookDropdownOutsideHandler) {
        document.removeEventListener('click', _bookDropdownOutsideHandler, true);
      }
      _bookDropdownOutsideHandler = (e) => {
        if (!wrap.contains(e.target)) closeBookDropdown();
      };
      document.addEventListener('click', _bookDropdownOutsideHandler, true);
    }, 0);
  }
}

export function closeBookDropdown() {
  const wrap = $('book-dropdown');
  if (wrap) wrap.classList.remove('open');
  $('book-dropdown-btn')?.setAttribute('aria-expanded', 'false');
  if (_bookDropdownOutsideHandler) {
    document.removeEventListener('click', _bookDropdownOutsideHandler, true);
    _bookDropdownOutsideHandler = null;
  }
}

/** Let the page's buttons reach this. */
export function startBookMenu() {
  exposeToPage({ toggleBookDropdown });
}
