// The list of books in Settings › Catalogue, and the changes made to it from outside the book form: a detail taken from the
// website, a book the assistant adds, and removing one.
import { forgetBookSync, saveState } from '../core/book-saves.js';
import { BOOKS, BOOK_LIST, activeBook, defaultState, refreshBookList, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import { forgetProfitBook } from './profit-settings.js';
import { queueSheetsRename } from './sheets-bridge.js';
import { on } from '../lib/actions.js';
import { hexToRgba } from '../lib/color.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { sheetTabKey } from '../lib/sheet-sync.js';
import { DEFAULT_BOOKS, catalogLoadFailed, deletedDefaultIds, saveCatalogWithDeletions } from '../core/catalogue.js';
import { renderCurrent, switchBook } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import { buildBookSwitcher } from './book-menu.js';
import { persistProductionCosts } from '../core/book-payment-settings.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

/**
 * "Use the website's" on Website orders › Details that differ from the website:
 * change ONE field of one book (title, author, ISBN or list price) through the
 * same catalogue save the Edit book form uses — the latest catalogue is read
 * first, the cloud write is queued while offline, and a new title moves the
 * book's rows on the Google Sheet with it.
 *
 * `stillDiffers(book)` is asked after the latest catalogue is in, so a value
 * another device changed meanwhile is never overwritten.
 * Returns { ok: true } or { ok: false, reason, twin? }.
 * @param {string} bookId @param {Record<string, any>} patch @param {(book: any) => boolean} [stillDiffers]
 * @returns {Promise<{ ok: boolean, reason?: string, twin?: string }>}
 */
export async function applyBookDetailFromWebsite(bookId, patch, stillDiffers = () => true) {
  if (!window.IS_PUBLISHER || !patch || !Object.keys(patch).length) return { ok: false, reason: 'missing' };
  await syncCatalog();
  if (catalogLoadFailed) return { ok: false, reason: 'catalog' };
  const current = BOOKS[bookId];
  if (!current) return { ok: false, reason: 'missing' };
  if (!stillDiffers(current)) return { ok: false, reason: 'changed' };
  if (patch.title) {
    // Two books with one title share one tab on the Google Sheet (see saveBookFromModal).
    const titleKey = sheetTabKey(patch.title);
    const twin = Object.values(BOOKS).find(b => b && b.id !== bookId && !isTestBook(b) && sheetTabKey(b.title) === titleKey);
    if (twin) return { ok: false, reason: 'twin', twin: twin.title };
  }
  const previousTitle = String(current.title || '').trim();
  BOOKS[bookId] = { ...current, ...patch };
  refreshBookList();
  // As the Edit book form does: a failed cloud write says so itself (toast) and
  // the change stays on this device.
  await saveCatalogWithDeletions();
  const book = BOOKS[bookId];
  if (patch.title && previousTitle && previousTitle !== book.title && !isTestBook(book)) queueSheetsRename(previousTitle, book.title, book.accent);
  buildBookSwitcher();
  renderCatalogList();
  screens.renderProfitSettings();
  if (activeBook === bookId) {
    const lbl = $('book-dropdown-label'); if (lbl) lbl.textContent = book.title;
  }
  renderCurrent();
  return { ok: true };
}

/**
 * A book's new book checklist (features/book-checklist.js): whether it is on, and the steps left out. `change` is given the
 * latest saved one, so what another device did stays.
 * @param {string} bookId @param {(now: any) => any} change @returns {Promise<{ ok: boolean }>}
 */
export async function saveBookChecklist(bookId, change) {
  if (!window.IS_PUBLISHER) return { ok: false };
  await syncCatalog();
  const book = BOOKS[bookId];
  if (catalogLoadFailed || !book) return { ok: false };
  const next = change(book.checklist);
  if (next === book.checklist) return { ok: true };
  BOOKS[bookId] = { ...book, checklist: next };
  refreshBookList();
  await saveCatalogWithDeletions();
  renderCurrent();
  return { ok: true };
}

/** Add one book with the Add book form's own defaults (the assistant's card, once approved). { ok } or { ok: false, reason }. */
export async function addBookRecord(details) {
  if (!window.IS_PUBLISHER || !details?.id || !details.title) return { ok: false, reason: 'missing' };
  await syncCatalog();
  if (catalogLoadFailed) return { ok: false, reason: 'catalog' };
  const { id } = details;
  const titleKey = sheetTabKey(details.title);
  if (BOOKS[id] || Object.values(BOOKS).some(b => b && !isTestBook(b) && sheetTabKey(b.title) === titleKey)) return { ok: false, reason: 'taken' };
  BOOKS[id] = {
    threshold: 10, pubGratuity: 0, authorGratuity: 0, paymentLink: 'https://paypal.me/lyricalmyricalbooks', stripeLink: '',
    accent: '#E8402A', accentBg: hexToRgba('#E8402A', 0.1), urlParam: id, authorEmail: '', profitTiers: [],
    acceptedMethods: ['stripe', 'paypal', 'interac', 'cash_card'], useGlobalMethods: true,
    shipLength: null, shipWidth: null, shipHeight: null, shipDimUnit: 'cm', shipWeight: null, shipWeightUnit: 'kg', shipHsCode: '490199', checklist: { on: true },
    ...details,
  };
  refreshBookList();
  states[id] = defaultState(BOOKS[id]);
  const tombstone = deletedDefaultIds.indexOf(id);
  if (tombstone !== -1) deletedDefaultIds.splice(tombstone, 1);
  await persistProductionCosts();
  await saveCatalogWithDeletions();
  await saveState(id);
  buildBookSwitcher();
  renderCatalogList();
  screens.renderProfitSettings();
  renderCurrent();
  return { ok: true };
}

// One title's row in Settings → Catalogue. Live and test books share it, so
// the two lists can't drift apart.
function catalogCardHtml(b) {
  return `
      <div class="catalog-card">
         <div style="display:flex;align-items:center;gap:14px;">
           ${coverHtml(b, BOOK_LIST.indexOf(b))}
           <div class="catalog-info">
             <h4>${escapeHtml(b.title)}</h4>
             <p>${escapeHtml(b.author || b.id)} · <strong class="tnum">${b.currency}${b.listPrice}</strong></p>
           </div>
         </div>
         <div class="catalog-actions">
           <button class="btn sm" ${on.click('openEditBookModal', String(b.id))}>Edit</button>
           <button class="btn sm danger-btn" ${on.click('deleteBook', String(b.id))}>Remove</button>
         </div>
      </div>`;
}

export function renderCatalogList() {
  const container = $('catalog-list');
  if (!container) return;

  const testContainer = $('test-catalog-list');

  // Find test books (e.g. title or id contains "test")
  const testBooks = BOOK_LIST.filter(isTestBook);
  const regularBooks = BOOK_LIST.filter(b => !isTestBook(b));

  if (regularBooks.length === 0) {
    draw(container, `
      <div class="empty-state sys-empty" style="padding:32px; text-align:center;">
        <div class="e-icon" aria-hidden="true">📚</div>
        <strong style="color:var(--os-ink); font-size:14px;">No books yet</strong>
        <p>Add your first title to start counting stock and sales.</p>
        <button class="btn gold lg" ${on.click('openAddBookModal')}>+ Add your first book</button>
      </div>`);
  } else {
    draw(container, regularBooks.map(catalogCardHtml).join(''));
  }

  if (testContainer) {
    if (testBooks.length === 0) {
      draw(testContainer, `
        <div class="empty-state" style="padding:16px;text-align:center;">
          <div class="e-icon" aria-hidden="true">🧪</div>
          <strong style="color:var(--os-ink);font-size:13px;">No test books</strong>
          <p>Put “test” in a book’s title to keep it here.</p>
          <button type="button" class="btn sm" ${on.click('openAddBookModal')}>+ Add a test book</button>
        </div>`);
    } else {
      draw(testContainer, testBooks.map(catalogCardHtml).join(''));
    }
  }
}

export async function deleteBook(id) {
  await syncCatalog();
  if (!BOOKS[id]) {
    showToast('Book already removed or does not exist', 'warn');
    buildBookSwitcher();
    renderCatalogList();
    screens.renderProfitSettings();
    return;
  }
  if (!(await confirmDialog(`Permanently remove "${BOOKS[id].title}" and all its inventory records?`, { danger: true, okLabel: 'Remove book' }))) return;
  await dropBookRecord(id);
  showToast('Book removed');
}

/** Take a book off this device and the cloud. Whoever calls it has already asked. */
export async function dropBookRecord(id, { fresh = false } = {}) {
  if (fresh) await syncCatalog();
  if (!BOOKS[id]) return;
  delete BOOKS[id];
  refreshBookList();
  delete states[id];
  forgetBookSync(id);
  if (DEFAULT_BOOKS[id] && !deletedDefaultIds.includes(id)) {
    deletedDefaultIds.push(id);
  }
  await saveCatalogWithDeletions();
  if (typeof cloud.deleteBook === 'function') {
    try { await cloud.deleteBook(id); } catch (e) {
      console.warn('fbDeleteBook failed', e);
      showToast('⚠ Cloud delete failed — local data removed but cloud copy may remain', 'err', 5000);
    }
  }
  buildBookSwitcher();
  renderCatalogList();
  forgetProfitBook(id);
  screens.renderProfitSettings();
  // If the deleted book was being viewed, fall back to the All Books overview.
  if (activeBook === id) switchBook('all');
  else renderCurrent();
}
