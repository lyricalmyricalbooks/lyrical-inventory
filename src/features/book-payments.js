// What each book cost to make and how it can be paid for: the production cost and payment link of every book, and the payment
// methods accepted everywhere or for one book. Read once at start-up and written to the cloud and this device together.
import { BOOKS, BOOK_LIST, activeBook } from '../core/store.js';
import { renderArtistTransfers } from './author-money.js';
import { updateDash } from './dashboard.js';
import { applyBreakEvenTierMove, breakEvenTierMove, readProductionCostInput } from '../lib/breakeven.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { fmt } from '../lib/money.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { now, on } from '../lib/actions.js';
import { saveCatalogWithDeletions } from '../core/catalogue.js';
import { updateAllOverview } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { syncCatalog } from './catalogue-refresh.js';

let WEBSITE_PAYMENT_METHODS = ['stripe', 'paypal', 'interac', 'cash_card'];
let pmSelectedBookId = '';

const PAYMENT_METHODS = [
  { id: 'stripe', title: 'Stripe Checkout', desc: 'Accept credit card payments via Stripe links.' },
  { id: 'paypal', title: 'PayPal', desc: 'Accept PayPal payments.' },
  { id: 'interac', title: 'Interac e-Transfer', desc: 'Accept email bank transfers.' },
  { id: 'cash_card', title: 'Cash/Card (local)', desc: 'Accept physical cash/cards for manual checkouts.' }
];

// ── Production costs ───────────────────────────────────────────────────────
function _renderProductionCostFields() {
  const container = $('production-cost-fields');
  if (!container) return;
  container.innerHTML = BOOK_LIST.map(book => `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;min-width:220px;">
        <div style="width:8px;height:8px;border-radius:50%;background:${escapeHtml(book.accent || '')};flex-shrink:0;"></div>
        <span style="font-size:14px;font-weight:600;color:var(--os-ink);">${escapeHtml(book.title)}</span>
        <span style="font-size:12.5px;color:var(--os-muted);">${book.currency}</span>
      </div>
      <div class="form-group" style="flex:1;margin:0;">
        <div class="price-wrap">
          <span class="sym">${book.currency}</span>
          <input type="number" inputmode="decimal" id="pc-${book.id}" value="${book.productionCost || ''}" placeholder="0.00" step="0.01" min="0">
        </div>
      </div>
    </div>`).join('');
}

// The per-book cost map mirrors the catalog, so both save paths write every
// book — not just the ones on screen — and the device copy never lags the cloud.
async function persistProductionCosts() {
  const stored = {};
  BOOK_LIST.forEach(b => { stored[b.id] = b.productionCost || 0; });
  await window._fbSaveSettings('productionCosts', stored);
  storageSet('lm-production-costs', JSON.stringify(stored));
}

function confirmProductionCostsCleared(titles) {
  const which = titles.length === 1 ? `"${titles[0]}"` : `${titles.length} books`;
  return confirmDialog(
    `The production cost for ${which} is now blank or zero. Saved like this, `
    + `${titles.length === 1 ? 'it' : 'they'} will show as already broken even.`,
    {
      title: 'Save a zero production cost?',
      details: titles.length > 1 ? titles.map(t => [t, 'No cost']) : [],
      okLabel: 'Save anyway',
      cancelLabel: 'Go back',
      danger: true,
    }
  );
}

// Moving a break-even target changes the progress bar the owner watches, so
// it is never done silently. Declining keeps the targets and still saves.
function confirmBreakEvenTierMoves(changes) {
  return confirmDialog(
    'Your break-even target follows the production cost. Update it to match the new cost?',
    {
      title: changes.length === 1 ? 'Update the break-even target?' : 'Update break-even targets?',
      details: changes.map(({ book, move }) => [
        book.title,
        `${fmt(move.from, book.currency)} → ${fmt(move.to, book.currency)}`,
      ]),
      okLabel: changes.length === 1 ? 'Update target' : 'Update targets',
      cancelLabel: 'Keep my target' + (changes.length === 1 ? '' : 's'),
    }
  );
}

async function saveProductionCosts() {
  await syncCatalog();
  const edits = [];
  BOOK_LIST.forEach(book => {
    const inp = $('pc-' + book.id);
    if (!inp) return;
    const previousCost = book.productionCost || 0;
    edits.push({ book, previousCost, ...readProductionCostInput(inp.value, previousCost) });
  });

  const cleared = edits.filter(e => e.suspicious);
  if (cleared.length && !(await confirmProductionCostsCleared(cleared.map(e => e.book.title)))) {
    $('pc-' + cleared[0].book.id)?.focus();
    return;
  }

  const moves = edits
    .filter(e => e.previousCost !== e.value)
    .map(e => ({ book: e.book, move: breakEvenTierMove(e.book.profitTiers, e.previousCost, e.value) }))
    .filter(c => c.move);
  const moveTiers = moves.length ? await confirmBreakEvenTierMoves(moves) : false;

  edits.forEach(e => { e.book.productionCost = e.value; });
  if (moveTiers) moves.forEach(({ book, move }) => applyBreakEvenTierMove(book.profitTiers, move));

  await persistProductionCosts();
  // Persist synced profitTiers so the threshold survives a page reload
  await saveCatalogWithDeletions();
  showToast('✓ Break-even targets saved');
  if (activeBook && activeBook !== 'all') updateDash();
  else updateAllOverview();
}

async function loadProductionCosts() {
  try {
    // Try Firebase first
    const stored = await window._fbLoadSettings('productionCosts');
    if (stored) { BOOK_LIST.forEach(b => { if (stored[b.id] != null) b.productionCost = stored[b.id]; }); return; }
  } catch (_) { }
  // Fallback to localStorage
  try {
    const stored = JSON.parse(storageRead('lm-production-costs') || '{}');
    BOOK_LIST.forEach(b => { if (stored[b.id] != null) b.productionCost = stored[b.id]; });
  } catch (_) { }
}

// ── Payment links ──────────────────────────────────────────────────────────
function _renderPaymentLinkFields() {
  const container = $('payment-link-fields');
  if (!container) return;
  container.innerHTML = BOOK_LIST.map(book => `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;min-width:200px;">
        <div style="width:8px;height:8px;border-radius:50%;background:${escapeHtml(book.accent || '')};flex-shrink:0;"></div>
        <span style="font-size:14px;font-weight:600;color:var(--os-ink);">${escapeHtml(book.title)}</span>
      </div>
      <div class="form-group" style="flex:1;margin:0;">
        <input type="text" id="pl-${book.id}" value="${escapeHtml(book.paymentLink || '')}" placeholder="https://paypal.me/… or email@interac.ca">
      </div>
    </div>`).join('');
}

async function savePaymentLinks() {
  await syncCatalog();
  BOOK_LIST.forEach(book => {
    const inp = $('pl-' + book.id);
    if (inp) book.paymentLink = inp.value.trim();
  });
  const stored = {};
  BOOK_LIST.forEach(b => stored[b.id] = b.paymentLink || '');
  // Save to Firebase (syncs across all devices) + localStorage as fallback
  await window._fbSaveSettings('paymentLinks', stored);
  storageSet('lm-payment-links', JSON.stringify(stored));
  showToast('✓ Payment links saved');
  if (activeBook && activeBook !== 'all') renderArtistTransfers();
}

async function loadPaymentLinks() {
  try {
    // Try Firebase first
    const stored = await window._fbLoadSettings('paymentLinks');
    if (stored) { BOOK_LIST.forEach(b => { if (stored[b.id]) b.paymentLink = stored[b.id]; }); return; }
  } catch (_) { }
}

// The book's own payment link, but only one whose method the book accepts:
// Stripe first, then a PayPal link, then an Interac e-Transfer email. Empty
// when none qualifies. Shared by the book's checkout links and by invoices
// that carry no link of their own, so the two always pick the same one.
function acceptedBookPaymentLink(book, acceptedMethods) {
  if (acceptedMethods.includes('stripe') && book.stripeLink) return book.stripeLink;
  if (acceptedMethods.includes('paypal') && book.paymentLink && /paypal/i.test(book.paymentLink)) return book.paymentLink;
  if (acceptedMethods.includes('interac') && book.paymentLink && /^[^\s@]+@[^\s@]+$/.test(book.paymentLink)) return book.paymentLink;
  return '';
}

function getEffectiveBookPaymentLink(book) {
  if (!book) return '';
  const url = acceptedBookPaymentLink(book, getAcceptedPaymentMethodsForBook(book.id));
  return url || book.stripeLink || book.paymentLink || '';
}

// ── Payment methods ────────────────────────────────────────────────────────
async function loadWebsitePaymentMethods() {
  try {
    // Strict: a failed read keeps the methods already loaded instead of
    // resetting to all four (which the next save would write to the cloud).
    const stored = await window._fbLoadSettings('websitePaymentMethods', { strict: true });
    if (stored && Array.isArray(stored)) {
      WEBSITE_PAYMENT_METHODS = stored;
    } else {
      WEBSITE_PAYMENT_METHODS = ['stripe', 'paypal', 'interac', 'cash_card'];
    }
  } catch (e) {
    console.warn('Failed to load website payment methods', e);
  }
}

async function saveWebsitePaymentMethods() {
  if (isAuthor()) return;
  try {
    await window._fbSaveSettings('websitePaymentMethods', WEBSITE_PAYMENT_METHODS);
  } catch (e) {
    console.error('Failed to save website payment methods', e);
  }
}

function getAcceptedPaymentMethodsForBook(bookId) {
  const book = BOOKS[bookId];
  if (!book) return WEBSITE_PAYMENT_METHODS;
  if (book.useGlobalMethods ?? true) {
    return WEBSITE_PAYMENT_METHODS;
  }
  return book.acceptedMethods || ['stripe', 'paypal', 'interac', 'cash_card'];
}

function renderPaymentConfig() {
  // Global Website list
  const globalList = $('pm-global-list');
  if (globalList) {
    globalList.innerHTML = PAYMENT_METHODS.map(m => {
      const checked = WEBSITE_PAYMENT_METHODS.includes(m.id) ? 'checked' : '';
      return `
        <label class="pm-toggle-row">
          <div class="pm-toggle-label">
            <span class="pm-toggle-title">${m.title}</span>
            <span class="pm-toggle-desc">${m.desc}</span>
          </div>
          <span class="pm-switch">
            <input type="checkbox" class="pm-global-checkbox" value="${m.id}" ${checked} ${on.change('updateGlobalPaymentMethod', String(m.id), now('checked'))}>
            <span class="pm-track"></span>
          </span>
        </label>
      `;
    }).join('');
  }

  // Populate book selector dropdown
  const bookSelect = $('pm-book-select');
  if (bookSelect) {
    const currentVal = bookSelect.value || pmSelectedBookId || (BOOK_LIST[0]?.id || '');
    bookSelect.innerHTML = BOOK_LIST.map(b => `<option value="${b.id}">${escapeHtml(b.title)}</option>`).join('');
    bookSelect.value = currentVal;
    pmSelectedBookId = currentVal;
  }

  renderBookPaymentConfig();
}

function updateGlobalPaymentMethod(id, checked) {
  if (checked) {
    if (!WEBSITE_PAYMENT_METHODS.includes(id)) WEBSITE_PAYMENT_METHODS.push(id);
  } else {
    WEBSITE_PAYMENT_METHODS = WEBSITE_PAYMENT_METHODS.filter(m => m !== id);
  }
  // Sync the UI if any books are using global settings
  renderBookPaymentConfig();
}

function renderBookPaymentConfig() {
  const bookId = $('pm-book-select')?.value;
  if (!bookId) return;
  pmSelectedBookId = bookId;
  const book = BOOKS[bookId];
  if (!book) return;

  const useGlobal = book.useGlobalMethods ?? true;
  const globalCb = $('pm-book-use-global');
  if (globalCb) globalCb.checked = useGlobal;

  const bookList = $('pm-book-list');
  if (bookList) {
    const activeMethods = useGlobal ? WEBSITE_PAYMENT_METHODS : (book.acceptedMethods || ['stripe', 'paypal', 'interac', 'cash_card']);

    bookList.innerHTML = PAYMENT_METHODS.map(m => {
      const checked = activeMethods.includes(m.id) ? 'checked' : '';
      const disabled = useGlobal ? 'disabled' : '';
      return `
        <label class="pm-toggle-row ${useGlobal ? 'disabled' : ''}">
          <div class="pm-toggle-label">
            <span class="pm-toggle-title">${m.title}</span>
            <span class="pm-toggle-desc">${m.desc}</span>
          </div>
          <span class="pm-switch">
            <input type="checkbox" class="pm-book-checkbox" value="${m.id}" ${checked} ${disabled}>
            <span class="pm-track"></span>
          </span>
        </label>
      `;
    }).join('');
  }
}

function toggleBookUseGlobal() {
  const bookId = pmSelectedBookId;
  if (!bookId || !BOOKS[bookId]) return;
  const useGlobal = $('pm-book-use-global').checked;
  BOOKS[bookId].useGlobalMethods = useGlobal;
  renderBookPaymentConfig();
}

async function savePaymentConfig() {
  if (isAuthor()) return;

  const bookId = pmSelectedBookId;
  if (bookId && BOOKS[bookId]) {
    const book = BOOKS[bookId];
    book.useGlobalMethods = $('pm-book-use-global').checked;
    if (!book.useGlobalMethods) {
      const bookCheckboxes = document.querySelectorAll('.pm-book-checkbox');
      const selected = [];
      bookCheckboxes.forEach(cb => {
        if (cb.checked) selected.push(cb.value);
      });
      book.acceptedMethods = selected;
    }
  }

  // Save global website settings
  const globalCheckboxes = document.querySelectorAll('.pm-global-checkbox');
  const globalSelected = [];
  globalCheckboxes.forEach(cb => {
    if (cb.checked) globalSelected.push(cb.value);
  });
  WEBSITE_PAYMENT_METHODS = globalSelected;

  await saveWebsitePaymentMethods();
  await saveCatalogWithDeletions();

  showToast('✓ Payment methods saved successfully');
  renderPaymentConfig();
}

export {
  _renderPaymentLinkFields,
  _renderProductionCostFields,
  acceptedBookPaymentLink,
  confirmBreakEvenTierMoves,
  confirmProductionCostsCleared,
  getAcceptedPaymentMethodsForBook,
  getEffectiveBookPaymentLink,
  loadPaymentLinks,
  loadProductionCosts,
  loadWebsitePaymentMethods,
  persistProductionCosts,
  renderBookPaymentConfig,
  renderPaymentConfig,
  savePaymentConfig,
  savePaymentLinks,
  saveProductionCosts,
  saveWebsitePaymentMethods,
  toggleBookUseGlobal,
  updateGlobalPaymentMethod,
};
