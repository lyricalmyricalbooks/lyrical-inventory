// The Add book and Edit book form: its three steps, the running figures beside it, and saving it. Changing a book's currency is
// book-currency.js; adding up what it cost to print is production-cost.js; the list of books is book-catalogue.js.
import { bookDotStyle } from './bento.js';
import { BOOKS, BOOK_LIST, activeBook, defaultState, refreshBookList, states } from '../core/store.js';
import { applyCurrencyResult, offerSheetsResyncAfterRestate, openCurrencyChangeDialog } from './book-currency.js';
import { confirmBreakEvenTierMoves, confirmProductionCostsCleared } from './book-payments.js';
import { queueSheetsRename } from './sheets-bridge.js';
import { applyBreakEvenTierMove, breakEvenTierMove, readProductionCostInput } from '../lib/breakeven.js';
import { hexToRgba } from '../lib/color.js';
import { attemptCloseModal, closeM, fieldError, openM, refreshUnsavedMarkers, validateFields } from '../lib/modal.js';
import { normalizeCurrencyCode, setSelectCurrency } from '../lib/money.js';
import { storageSet } from '../data/device.js';
import { sheetTabKey } from '../lib/sheet-sync.js';
import { DEFAULT_BOOKS, catalogLoadFailed, deletedDefaultIds, saveCatalogWithDeletions } from '../core/catalogue.js';
import { renderCurrent } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { isTestBook } from '../lib/test-book.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { updateModalAccentPreview } from '../lib/accent-preview.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import { applyBookAccentTokens } from './book-accent.js';
import { buildBookSwitcher } from './book-menu.js';
import { persistProductionCosts } from '../core/book-payment-settings.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

/** The book the form is editing, or null while adding one. @type {string | null} */
let editingBookId = null;

const BOOK_MODAL_TABS = ['general', 'sales', 'costs'];

const BOOK_MODAL_SUBTITLES = {
  general: 'Step 1 of 3: the book and who made it',
  sales: 'Step 2 of 3: what it sells for and how it ships',
  costs: 'Step 3 of 3: what it cost and who has copies'
};

const BOOK_PARCEL_PRESETS = {
  trade: { length: 22, width: 15, height: 2, dimUnit: 'cm', weight: 0.45, weightUnit: 'kg' },
  monograph: { length: 30, width: 24, height: 3, dimUnit: 'cm', weight: 1.10, weightUnit: 'kg' },
  zine: { length: 21, width: 14, height: 0.5, dimUnit: 'cm', weight: 0.12, weightUnit: 'kg' },
  boxset: { length: 32, width: 26, height: 8, dimUnit: 'cm', weight: 2.50, weightUnit: 'kg' }
};

function selectBookAccentPreset(color) {
  const accentInput = $('nb-accent');
  if (accentInput) {
    accentInput.value = color;
    onCustomAccentInput(color);
  }
}

function onCustomAccentInput(color) {
  const hexDisplay = $('nb-accent-hex');
  if (hexDisplay) hexDisplay.textContent = color;

  // Match on the stored hex (data-accent), not the swatch's CSS colour: the
  // swatches are painted with ink tokens, so their inline colour never equals a hex.
  const wanted = String(color || '').toLowerCase();
  let matchedName = '';
  const swatches = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#nb-accent-swatches .accent-swatch-btn'));
  swatches.forEach(btn => {
    const isSelected = (btn.dataset.accent || '').toLowerCase() === wanted;
    btn.classList.toggle('active', isSelected);
    btn.setAttribute('aria-pressed', String(isSelected));
    if (isSelected) matchedName = btn.dataset.name || '';
  });
  const nameEl = $('nb-accent-name');
  if (nameEl) nameEl.textContent = matchedName || 'Custom colour';

  const accentInput = $('nb-accent');
  if (accentInput) updateModalAccentPreview(accentInput);
}

function onBookTitleInput(val) {
  if (!editingBookId) {
    const idInput = $('nb-id');
    if (idInput && (!idInput.dataset.manual || !idInput.value.trim())) {
      const slug = (val || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      idInput.value = slug;
    }
  }
}

function applyBookParcelPreset(presetKey) {
  const p = BOOK_PARCEL_PRESETS[presetKey];
  if (!p) return;
  if ($('nb-ship-length')) $('nb-ship-length').value = p.length;
  if ($('nb-ship-width')) $('nb-ship-width').value = p.width;
  if ($('nb-ship-height')) $('nb-ship-height').value = p.height;
  if ($('nb-ship-dim-unit')) $('nb-ship-dim-unit').value = p.dimUnit;
  if ($('nb-ship-weight')) $('nb-ship-weight').value = p.weight;
  if ($('nb-ship-weight-unit')) $('nb-ship-weight-unit').value = p.weightUnit;
  showToast(`✓ Applied parcel preset: ${presetKey.toUpperCase()}`);
}

function updateBookModalFinancials() {
  const listPrice = parseFloat($('nb-price')?.value) || 0;
  const printRun = parseInt($('nb-max')?.value) || 0;
  const prodCost = parseFloat($('nb-prod')?.value) || 0;
  const curSymbol = $('nb-cur')?.value || '€';

  const grossPotential = listPrice * printRun;
  const unitCost = printRun > 0 ? (prodCost / printRun) : 0;
  const unitMargin = listPrice - unitCost;
  const marginPercent = listPrice > 0 ? Math.round((unitMargin / listPrice) * 100) : 0;
  const breakevenCopies = listPrice > 0 ? Math.ceil(prodCost / listPrice) : 0;

  const grossEl = $('bm-metric-gross');
  const unitCostEl = $('bm-metric-unitcost');
  const marginEl = $('bm-metric-margin');
  const breakevenEl = $('bm-metric-breakeven');

  if (grossEl) grossEl.textContent = `${curSymbol}${grossPotential.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (unitCostEl) unitCostEl.textContent = `${curSymbol}${unitCost.toFixed(2)}`;
  if (marginEl) marginEl.textContent = `${curSymbol}${unitMargin.toFixed(2)} (${marginPercent}%)`;
  if (breakevenEl) breakevenEl.textContent = `${breakevenCopies} ${breakevenCopies === 1 ? 'copy' : 'copies'}`;
}

function switchBookModalTab(tabName) {
  const updateDom = () => {
    BOOK_MODAL_TABS.forEach(t => {
      const btn = $('book-modal-tab-' + t);
      const panel = $('book-panel-' + t);
      if (btn && panel) {
        btn.classList.toggle('active', t === tabName);
        btn.setAttribute('aria-selected', String(t === tabName));
        panel.style.display = t === tabName ? '' : 'none';
      }
    });

    if ($('book-modal-subtitle')) {
      $('book-modal-subtitle').textContent = BOOK_MODAL_SUBTITLES[tabName] || 'Book Settings';
    }

    const prevBtn = $('book-modal-prev-btn');
    const nextBtn = $('book-modal-next-btn');

    if (tabName === 'general') {
      if (prevBtn) prevBtn.style.display = 'none';
      if (nextBtn) {
        nextBtn.style.display = '';
        nextBtn.textContent = 'Next: price and shipping';
      }
    } else if (tabName === 'sales') {
      if (prevBtn) prevBtn.style.display = '';
      if (nextBtn) {
        nextBtn.style.display = '';
        nextBtn.textContent = 'Next: costs and copies';
      }
    } else if (tabName === 'costs') {
      if (prevBtn) prevBtn.style.display = '';
      if (nextBtn) nextBtn.style.display = 'none';
    }

    // A new book goes on to the next step; an old one is opened to change something and save.
    nextBtn?.parentElement?.classList.toggle('is-stepping', !editingBookId && tabName !== 'costs');

    updateBookModalFinancials();
  };

  if (typeof document !== 'undefined' && document.startViewTransition) {
    // A second switch right after the first skips its animation, never its change.
    document.startViewTransition(updateDom).ready?.catch(() => {});
  } else {
    updateDom();
  }
}

function stepBookModal(delta) {
  let currentIdx = 0;
  BOOK_MODAL_TABS.forEach((t, i) => {
    if ($('book-modal-tab-' + t)?.classList.contains('active')) currentIdx = i;
  });
  const targetIdx = Math.max(0, Math.min(BOOK_MODAL_TABS.length - 1, currentIdx + delta));
  switchBookModalTab(BOOK_MODAL_TABS[targetIdx]);
}

function resetBookForm() {
  editingBookId = null;
  if ($('nb-booknet')) $('nb-booknet').hidden = true;
  // A website book offered here is linked only when its form is saved; a
  // closed or cancelled form forgets it.
  _bookFromWebsiteKey = '';
  if ($('book-modal-badge')) $('book-modal-badge').textContent = '✨ New Release';
  $('add-book-modal-title').textContent = 'Add new book';
  $('add-book-save-btn').textContent = 'Save book';
  $('nb-id').disabled = false;
  $('nb-id').value = '';
  if ($('nb-id')) $('nb-id').dataset.manual = '';
  $('nb-title').value = '';
  $('nb-author').value = '';
  $('nb-isbn').value = '';
  $('nb-max').value = '100';
  $('nb-price').value = '40';
  $('nb-cur').value = '€';
  $('nb-thresh').value = '10';
  $('nb-accent').value = '#E8402A';
  onCustomAccentInput('#E8402A');
  $('nb-pw').value = '';
  $('nb-prod').value = '0';
  if ($('nb-pub-grat')) $('nb-pub-grat').value = '0';
  if ($('nb-author-grat')) $('nb-author-grat').value = '0';
  if ($('nb-author-stock')) $('nb-author-stock').value = '0';
  $('nb-paylink').value = '';
  if ($('nb-payment-link')) $('nb-payment-link').value = 'https://paypal.me/lyricalmyricalbooks';
  $('nb-ship-length').value = '';
  $('nb-ship-width').value = '';
  $('nb-ship-height').value = '';
  $('nb-ship-dim-unit').value = 'cm';
  $('nb-ship-weight').value = '';
  $('nb-ship-weight-unit').value = 'kg';
  $('nb-ship-hs').value = '490199';
  switchBookModalTab('general');
  updateBookModalFinancials();
}

function openAddBookModal() {
  resetBookForm();
  updateModalAccentPreview($('nb-accent'));
  openM('add-book');
}

// The website edition ("<bookId>|<variantId>") the open Add new book form was
// filled from, so its save can ask the website to link the two. Empty otherwise.
let _bookFromWebsiteKey = '';

/**
 * "Add to the app" on a book the website sells that isn't here yet: the usual
 * Add new book form, filled with its name, author, ISBN and price in CA$. The
 * print run is left empty for the owner, who checks everything and saves as
 * usual — nothing is added until they do.
 */
function openAddBookFromWebsite(prefill, key) {
  if (!isPublisherSession() || isAuthor()) return;
  resetBookForm();
  const p = prefill || {};
  if ($('book-modal-badge')) $('book-modal-badge').textContent = '🛍 From your website';
  $('nb-title').value = p.title || '';
  onBookTitleInput($('nb-title').value);
  $('nb-author').value = p.author || '';
  $('nb-isbn').value = p.isbn || '';
  if (p.price !== '' && p.price != null) $('nb-price').value = String(p.price);
  setSelectCurrency($('nb-cur'), p.currency || 'CA$');
  // The print run is the owner's to fill in: the form won't save without it.
  $('nb-max').value = '';
  _bookFromWebsiteKey = String(key || '');
  updateModalAccentPreview($('nb-accent'));
  updateBookModalFinancials();
  openM('add-book');
}

function openEditBookModal(id) {
  const book = BOOKS[id];
  if (!book) return;
  editingBookId = id;
  if ($('book-modal-badge')) $('book-modal-badge').textContent = '📖 Project Settings';
  $('add-book-modal-title').textContent = `Edit book · ${book.title}`;
  if ($('nb-booknet')) $('nb-booknet').hidden = false;
  $('add-book-save-btn').textContent = 'Save changes';
  $('nb-id').disabled = true;
  $('nb-id').value = book.id || '';
  if ($('nb-id')) $('nb-id').dataset.manual = 'true';
  $('nb-title').value = book.title || '';
  $('nb-author').value = book.author || '';
  $('nb-isbn').value = book.isbn || '—';
  $('nb-max').value = book.maxPrint ?? 100;
  $('nb-price').value = book.listPrice ?? 40;
  setSelectCurrency($('nb-cur'), book.currency || '€');
  $('nb-thresh').value = book.threshold ?? 10;
  $('nb-accent').value = book.accent || '#E8402A';
  onCustomAccentInput(book.accent || '#E8402A');
  $('nb-pw').value = book.authorEmail || '';
  $('nb-prod').value = book.productionCost ?? 0;
  if ($('nb-pub-grat')) $('nb-pub-grat').value = book.pubGratuity ?? 0;
  if ($('nb-author-grat')) $('nb-author-grat').value = book.authorGratuity ?? 0;
  if ($('nb-author-stock')) $('nb-author-stock').value = (states[id] && Number.isFinite(states[id].authorStock)) ? states[id].authorStock : 0;
  $('nb-paylink').value = book.stripeLink || '';
  if ($('nb-payment-link')) $('nb-payment-link').value = book.paymentLink || 'https://paypal.me/lyricalmyricalbooks';
  $('nb-ship-length').value = book.shipLength ?? '';
  $('nb-ship-width').value = book.shipWidth ?? '';
  $('nb-ship-height').value = book.shipHeight ?? '';
  $('nb-ship-dim-unit').value = book.shipDimUnit || 'cm';
  $('nb-ship-weight').value = book.shipWeight ?? '';
  $('nb-ship-weight-unit').value = book.shipWeightUnit || 'kg';
  $('nb-ship-hs').value = book.shipHsCode || '490199';
  switchBookModalTab('general');
  updateModalAccentPreview($('nb-accent'));
  updateBookModalFinancials();
  openM('add-book');
}

// Cancel used to drop a half-written book on the floor — the footer flagged the
// unsaved changes and then discarded them anyway. Route it through the same
// guard Esc and the backdrop already use, and only reset the form once the
// dialog has actually closed.
async function closeAddBookModal() {
  if (await attemptCloseModal('add-book')) resetBookForm();
}

function isValidPaymentLink(str) {
  if (!str) return true; // Optional/cleared is fine
  // Email regex
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // URL validation
  let isUrl = false;
  try {
    const url = new URL(str);
    isUrl = url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    isUrl = false;
  }
  return emailRegex.test(str) || isUrl;
}

// Kept as the Add Book form's named entry point, but the logic now lives in
// lib/modal.js so every dialog raises the same flag from the same code.
function updateUnsavedIndicator() {
  refreshUnsavedMarkers();
}

/** Check what was typed. Opens the step with the first problem; false means don't save. */
function bookFormIsValid() {
  // Validate fields and automatically switch to the correct tab if validation fails
  const isValid = validateFields([
    { id: 'nb-id', test: val => val.trim().length > 0, msg: 'Book ID is required' },
    { id: 'nb-title', test: val => val.trim().length > 0, msg: 'Title is required' },
    { id: 'nb-payment-link', test: val => isValidPaymentLink(val.trim()), msg: 'Must be a valid URL or email address' },
    // A blank or nonsense price/print run used to be saved silently as 40 / 100.
    // A price of 0 is allowed (a free or giveaway title); a print run must be at
    // least 1 because unit cost and break-even divide by it.
    { id: 'nb-price', test: val => val.trim() !== '' && Number.isFinite(Number(val)) && Number(val) >= 0, msg: 'Enter a list price (0 for a free title)' },
    { id: 'nb-max', test: val => /^\s*\d+\s*$/.test(val) && parseInt(val, 10) >= 1, msg: 'Print run must be a whole number of at least 1' }
  ]);
  if (isValid) return true;

  const invalid = (fid) => !!$(fid)?.closest('.form-group')?.classList.contains('invalid');
  const badPanel = ['nb-price', 'nb-max'].find(invalid);
  if (badPanel && !invalid('nb-payment-link') && !invalid('nb-id') && !invalid('nb-title')) {
    const panelId = $(badPanel).closest('[id^="book-panel-"]')?.id || '';
    const tab = panelId.replace('book-panel-', '');
    if (BOOK_MODAL_TABS.includes(tab)) switchBookModalTab(tab);
  } else if (invalid('nb-payment-link')) {
    switchBookModalTab('costs');
  } else if (invalid('nb-id') || invalid('nb-title')) {
    switchBookModalTab('general');
  }
  return false;
}

/** The book as the form now has it. */
function bookFromForm(id, currentBook) {
  const thresholdInput = parseInt($('nb-thresh').value, 10);
  return {
    // Start from the stored book so fields this form doesn't list survive an edit.
    ...currentBook,
    // A book added from now on starts with the new book checklist.
    ...(editingBookId ? {} : { checklist: { on: true } }),
    id,
    title: $('nb-title').value.trim(),
    author: $('nb-author').value.trim(),
    isbn: $('nb-isbn').value.trim() || '—',
    maxPrint: parseInt($('nb-max').value, 10),
    listPrice: parseFloat($('nb-price').value),
    currency: $('nb-cur').value || '€',
    threshold: Number.isFinite(thresholdInput) && thresholdInput >= 0 ? thresholdInput : 10,
    productionCost: parseFloat($('nb-prod').value) || 0,
    pubGratuity: parseInt($('nb-pub-grat')?.value) || 0,
    authorGratuity: parseInt($('nb-author-grat')?.value) || 0,
    paymentLink: $('nb-payment-link') ? $('nb-payment-link').value.trim() || 'https://paypal.me/lyricalmyricalbooks' : currentBook.paymentLink || 'https://paypal.me/lyricalmyricalbooks',
    stripeLink: $('nb-paylink').value.trim(),
    accent: $('nb-accent').value,
    accentBg: hexToRgba($('nb-accent').value, 0.1),
    urlParam: currentBook.urlParam || id,
    authorEmail: ($('nb-pw').value || '').toLowerCase().trim(),
    profitTiers: currentBook.profitTiers || [],
    acceptedMethods: currentBook.acceptedMethods || ['stripe', 'paypal', 'interac', 'cash_card'],
    useGlobalMethods: currentBook.useGlobalMethods ?? true,
    shipLength: parseFloat($('nb-ship-length').value) || null,
    shipWidth: parseFloat($('nb-ship-width').value) || null,
    shipHeight: parseFloat($('nb-ship-height').value) || null,
    shipDimUnit: $('nb-ship-dim-unit').value || 'cm',
    shipWeight: parseFloat($('nb-ship-weight').value) || null,
    shipWeightUnit: $('nb-ship-weight-unit').value || 'kg',
    shipHsCode: $('nb-ship-hs').value.trim() || '490199'
  };
}

async function saveBookFromModal() {
  if (!bookFormIsValid()) return;

  // Book id doubles as a database key and is used in URLs/handlers, so
  // restrict it to a safe slug (lowercase letters, digits, dashes).
  const rawId = $('nb-id').value.trim();
  const id = rawId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  await syncCatalog();
  if (catalogLoadFailed) {
    showToast('⚠ Could not reach the catalog, so nothing was saved. Check your connection and try again.', 'err', 5000);
    return;
  }

  // An id that already belongs to a different book must never be overwritten
  // (adding "The Hound" twice, or renaming one book onto another's id).
  if (BOOKS[id] && editingBookId !== id) {
    showToast(`⚠ A book with the id "${id}" already exists — choose a different Book ID.`, 'err', 5000);
    switchBookModalTab('general');
    return;
  }

  // Two books with one title share one tab on the Google Sheet, so their sales
  // and expenses mix there (the sheet tells books apart by title alone).
  const titleKey = sheetTabKey($('nb-title').value);
  const titleTwin = Object.values(BOOKS).find(b => b && b.id !== editingBookId && b.id !== id && !isTestBook(b) && sheetTabKey(b.title) === titleKey);
  if (titleTwin) {
    fieldError('nb-title', `“${titleTwin.title}” already has this title. Add something to tell them apart, such as the edition — your Google Sheet keeps one tab per title.`);
    switchBookModalTab('general');
    $('nb-title').focus();
    return;
  }

  /** @type {Record<string, any>} */
  const currentBook = BOOKS[editingBookId] || BOOKS[id] || {};
  const previousTitle = editingBookId ? String(currentBook.title || '').trim() : '';
  const book = bookFromForm(id, currentBook);

  // A currency change re-denominates every figure already on the books, so ask
  // what to do with the history BEFORE committing the edit. Cancelling here
  // aborts the whole save and leaves the modal open, so the book is never left
  // half-changed. Book-level prices the user retyped in this same save are
  // excluded from the conversion — those are already in the new currency.
  const prevCurrency = currentBook.currency;
  let currencyResult = null;
  if (editingBookId && prevCurrency && prevCurrency !== book.currency) {
    const targetState = states[editingBookId] || states[id];
    const manualBookFields = [];
    if ((currentBook.listPrice ?? null) !== book.listPrice) manualBookFields.push('List price');
    if ((currentBook.productionCost ?? null) !== book.productionCost) manualBookFields.push('Production cost');

    currencyResult = await openCurrencyChangeDialog({
      book, state: targetState,
      from: prevCurrency, to: book.currency, manualBookFields,
      title: `Change currency · ${book.title}`,
      intro: `This book's stored amounts are all in ${normalizeCurrencyCode(prevCurrency, 'EUR')}. `
        + `Switching to ${normalizeCurrencyCode(book.currency, 'CAD')} without restating them would leave every past sale, `
        + `total and payout carrying the new symbol but the old number.`
        + (manualBookFields.length ? ` (${manualBookFields.join(' and ')} won't be converted — you just edited ${manualBookFields.length === 1 ? 'it' : 'them'} by hand.)` : ''),
    });
    if (!currencyResult) return;   // cancelled — nothing is saved
  }

  // A cost that had a value and is now saved blank would quietly mark the
  // book as already broken even, so give the owner a way back first.
  const previousCost = currentBook.productionCost || 0;
  const costInput = readProductionCostInput($('nb-prod').value, previousCost);
  if (costInput.suspicious && !(await confirmProductionCostsCleared([book.title]))) {
    switchBookModalTab('costs');
    return;
  }

  // Asked here, after the currency dialog, so cancelling that leaves the
  // tier untouched, and applied after the currency conversion below so the
  // target lands on the cost exactly as typed.
  const tierMove = previousCost !== book.productionCost
    ? breakEvenTierMove(book.profitTiers, previousCost, book.productionCost)
    : null;
  const moveTier = tierMove ? await confirmBreakEvenTierMoves([{ book, move: tierMove }]) : false;

  if (editingBookId && editingBookId !== id) {
    delete BOOKS[editingBookId];
    if (states[editingBookId]) {
      states[id] = states[editingBookId];
      delete states[editingBookId];
    }
  }
  BOOKS[id] = book;
  refreshBookList();
  if (!states[id]) states[id] = defaultState(book);

  const inputAuthorStock = parseInt($('nb-author-stock')?.value, 10);
  if (Number.isFinite(inputAuthorStock) && inputAuthorStock >= 0) {
    await changeBook(id, 'Copies with the author set', (s) => { s.authorStock = inputAuthorStock; }).saved;
  }

  if (currencyResult) {
    // Rollups (revenue, chStats) are re-derived from the now-converted prices,
    // so the headline figures agree with the individual rows.
    await changeBook(id, 'Book restated in another currency', (s) => { applyCurrencyResult(currencyResult, book, s); }).saved;
  }
  if (moveTier) applyBreakEvenTierMove(book.profitTiers, tierMove);
  // Re-adding a previously-deleted default removes it from the tombstone list.
  if (DEFAULT_BOOKS[id]) {
    const i = deletedDefaultIds.indexOf(id);
    if (i !== -1) deletedDefaultIds.splice(i, 1);
  }

  // Compile and sync productionCosts & paymentLinks to Firebase/localStorage for backward compatibility
  await persistProductionCosts();
  const payLinks = {};
  BOOK_LIST.forEach(b => { payLinks[b.id] = b.paymentLink || ''; });
  await cloud.saveSettings('paymentLinks', payLinks);
  // The device copy is a convenience; a full device must not stop the save.
  storageSet('lm-payment-links', JSON.stringify(payLinks));

  await saveCatalogWithDeletions();
  // The book's rows on the Google Sheet follow the new title.
  if (previousTitle && previousTitle !== book.title && !isTestBook(book)) queueSheetsRename(previousTitle, book.title, book.accent);

  if ($('add-book-unsaved-indicator')) $('add-book-unsaved-indicator').classList.remove('show');

  // A new book filled in from the website: ask the website to link its edition
  // to this book (read before the form closes, which forgets it).
  const fromWebsiteKey = !editingBookId ? _bookFromWebsiteKey : '';
  _bookFromWebsiteKey = '';

  showToast(editingBookId ? '✓ Book updated' : '✓ Book added to catalog');
  // Saved, so there is nothing to lose: close without the unsaved-changes question.
  closeM('add-book');
  resetBookForm();
  if (fromWebsiteKey) screens.noteBookAddedFromWebsite(fromWebsiteKey, id);
  buildBookSwitcher();
  screens.renderCatalogList();
  screens.renderProfitSettings();
  // Refresh the dropdown header (label/dot/accent) if the active book was edited.
  if (activeBook && activeBook !== 'all' && BOOKS[activeBook]) {
    const ab = BOOKS[activeBook];
    const lbl = $('book-dropdown-label'); if (lbl) lbl.textContent = ab.title;
    const dt = $('book-dropdown-dot'); if (dt) dt.style.cssText = bookDotStyle(activeBook);
    applyBookAccentTokens(activeBook);
  }
  renderCurrent();

  // Asked last, once the book modal is out of the way, so the two dialogs
  // don't stack.
  if (currencyResult) await offerSheetsResyncAfterRestate(currencyResult.to);
}

export {
  applyBookParcelPreset, closeAddBookModal, editingBookId, isValidPaymentLink, onBookTitleInput, onCustomAccentInput,
  openAddBookFromWebsite, openAddBookModal, openEditBookModal, resetBookForm, saveBookFromModal, selectBookAccentPreset,
  stepBookModal, switchBookModalTab, updateBookModalFinancials, updateUnsavedIndicator,
};
