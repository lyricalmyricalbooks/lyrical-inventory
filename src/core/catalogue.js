// The catalogue: every book's details, loaded and saved as one document.
import { BOOKS, refreshBookList, setBooks } from './store.js';
import { parkSyncItemsForMissingBooks } from './waiting-changes.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { cloud } from '../data/cloud.js';

// BOOKS / BOOK_LIST live in ./core/store.js (setBooks keeps them in step).
// IDs of DEFAULT_BOOKS that the user has explicitly removed. Persisted in the
// catalog Firebase doc so the merge below doesn't resurrect them on next load.
export let deletedDefaultIds = [];

// POS-only books. These live entirely outside BOOKS so they never touch the
// catalog, inventory, ledger, financials, or history (all of which iterate
// BOOKS). They surface only at the Point of Sale, the printable sales tracker,
// and the printable payment-QR sheet. Keyed by id. Each carries an isolated
// `sold`/`revenue` tally updated at checkout. Persisted in the catalog doc
// under `_posExtra` so it syncs across devices and survives offline.
export let posExtraBooks = {};

// Build the rules-readable ownership map from the live catalog. Keyed by book
// id → owning author's (lowercased) Google email; books with no author are left
// out so they stay publisher-only.
// The test profile renders purple throughout, so a screen full of seeded mock
// data is never mistaken for real sales.
//
// This used to be enforced by src/test-profile-tint-fix.js, a separate script
// loaded after the app that ran two MutationObservers: one watched
// documentElement's style attribute and rewrote the accent variables just after
// switchBook had set them, and one watched the whole of document.body with
// subtree:true and re-coloured dots on every DOM change anywhere in the app —
// in a UI that assigns innerHTML in 300-odd places, so it ran constantly.
//
// None of that is needed. Every accent variable and every coloured dot already
// derives from book.accent, so normalising that single property once at load
// time produces the same appearance with no observers and no repainting after
// the fact.
const TEST_BOOK_ACCENT = '#8b5cf6';
const TEST_BOOK_ACCENT_BG = 'rgba(139, 92, 246, 0.1)';

function normalizeTestBookAccents() {
  Object.values(BOOKS || {}).forEach(b => {
    if (isTestBook(b)) {
      b.accent = TEST_BOOK_ACCENT;
      b.accentBg = TEST_BOOK_ACCENT_BG;
    }
  });
  refreshBookList();
}

export function ownersFromBooks() {
  const owners = {};
  Object.keys(BOOKS).forEach(id => {
    const email = (BOOKS[id].authorEmail || '').toLowerCase().trim();
    if (email) owners[id] = email;
  });
  return owners;
}

export let catalogLoadFailed = false;

// Open until the server's catalogue is in (loadCatalog); see showStartupPreview.
let _startupPreviewOpen = true;
let _startupPreviewShown = false;

/** Is the server's catalogue still to come, so this device's own copy may stand in for it? */
export function catalogueStillToCome() { return _startupPreviewOpen; }

/** Was this device's own copy shown while the server's was on its way? */
export function catalogueCopyShown() { return _startupPreviewShown; }

export function noteCatalogueCopyShown() { _startupPreviewShown = true; }

/** What follows a saved catalogue. @type {Array<() => void>} */
const afterCatalogueSave = [];

/** @param {() => void} fn */
export function onCatalogueSaved(fn) { afterCatalogueSave.push(fn); }

export function saveCatalogWithDeletions() {
  // The last catalog read failed, so BOOKS may be the built-in defaults rather
  // than the real catalog. Writing it would overwrite the real one.
  if (catalogLoadFailed) {
    showToast('⚠ Not saving — the book catalog never loaded. Reload first.', 'err', 6000);
    return Promise.resolve();
  }
  // Still the device's copy from startup: the server's may hold changes this
  // one lacks, and saving now would overwrite them.
  if (_startupPreviewShown && _startupPreviewOpen) {
    showToast('Still loading the latest catalogue — try again in a moment', 'warn', 4000);
    return Promise.resolve(false);
  }
  // Keep the rules-readable ownership map in step with the catalog so the
  // tightened security rules can verify author→book ownership. Publisher-only —
  // authors can't write settings (rules reject), so skip to avoid noisy errors.
  if (window.IS_PUBLISHER && typeof cloud.saveBookOwners === 'function') {
    cloud.saveBookOwners(ownersFromBooks());
  }
  return Promise.resolve(cloud.saveCatalog({ ...BOOKS, _deletedDefaults: deletedDefaultIds, _posExtra: posExtraBooks }))
    .then(saved => {
      if (saved) afterCatalogueSave.forEach((fn) => fn());
      return saved;
    });
}

/** Put a whole catalog back from a copy, and save it. A copy made before version 2.6 has no POS-only books: those stay as they are. */
export function putBackCatalog(books, posExtra) {
  if (posExtra && typeof posExtra === 'object') posExtraBooks = posExtra;
  setBooks(books);
  // Rebuild the default-deletion tombstones from the restored catalog so
  // defaults missing from the backup don't reappear after the next load.
  deletedDefaultIds = Object.keys(DEFAULT_BOOKS).filter(id => !BOOKS[id]);
  return saveCatalogWithDeletions();
}

/** Put one book's catalog entry back from a copy, every other book untouched, and save. */
export function putBackCatalogBook(bid, book) {
  BOOKS[bid] = JSON.parse(JSON.stringify(book));
  refreshBookList();
  // If this id was a tombstoned default, un-delete it so the restore sticks
  // (otherwise loadCatalog would filter the default back out next reload).
  deletedDefaultIds = deletedDefaultIds.filter(x => x !== bid);
  return saveCatalogWithDeletions();
}

export const DEFAULT_BOOKS = {
  altrove: { id: 'altrove', title: 'Un Fantastico Altrove', author: 'Silvia Clo Di Gregorio', isbn: '—', maxPrint: 120, listPrice: 40, currency: '€', threshold: 15, productionCost: 0, paymentLink: 'https://paypal.me/lyricalmyricalbooks', accent: '#c8913a', accentBg: 'rgba(200,145,58,.1)', urlParam: 'altrove' },
  hound: { id: 'hound', title: 'The Hound', author: '', isbn: '—', maxPrint: 300, listPrice: 65, currency: 'CA$', threshold: 30, productionCost: 15000, paymentLink: 'https://paypal.me/lyricalmyricalbooks', accent: '#3a7cc8', accentBg: 'rgba(58,124,200,.1)', urlParam: 'hound' },
  archaeology: { id: 'archaeology', title: 'Archaeology of Presence', author: 'Ilaria di Benedetto', isbn: '—', maxPrint: 80, listPrice: 40, currency: '€', threshold: 10, productionCost: 0, paymentLink: 'https://paypal.me/lyricalmyricalbooks', accent: '#7a5c3a', accentBg: 'rgba(122,92,58,.1)', urlParam: 'archaeology' },
  sistema: { id: 'sistema', title: 'Sistema_non_autorizzato', author: 'Maria Luna Tucci', isbn: '—', maxPrint: 60, listPrice: 40, currency: '€', threshold: 8, productionCost: 0, paymentLink: 'https://paypal.me/lyricalmyricalbooks', accent: '#2a7a5c', accentBg: 'rgba(42,122,92,.1)', urlParam: 'sistema' },
  collective: { id: 'collective', title: 'Collective Photobook', author: 'Lyricalmyrical Books', isbn: '—', maxPrint: 100, listPrice: 40, currency: '€', threshold: 10, productionCost: 0, paymentLink: 'https://paypal.me/lyricalmyricalbooks', accent: '#c8913a', accentBg: 'rgba(200,145,58,.1)', urlParam: 'collective' }
};

// `early` is a catalog read startup began before the mode flags arrived, from
// the store they then confirmed (initStartup); otherwise this reads it now.
export async function loadCatalog(early = null) {
  try {
    const stored = await (early || cloud.loadCatalog()); // handles FS → RTDB fallback internally
    catalogLoadFailed = false;
    // The server's catalog is in: the on-device preview (showStartupPreview)
    // must not paint over it from here on.
    _startupPreviewOpen = false;
    if (stored) {
      if (applyStoredCatalog(stored)) await saveCatalogWithDeletions();
    } else {
      setBooks({ ...DEFAULT_BOOKS });
      normalizeTestBookAccents();
      deletedDefaultIds = [];
      posExtraBooks = {};
      await saveCatalogWithDeletions();
    }
    // The catalogue just read is the cloud's: a queued change for a book it
    // lacks is waiting on something that will never come back.
    parkSyncItemsForMissingBooks();
  } catch (e) {
    console.error('Critical error loading catalog', e);
    _startupPreviewOpen = false;
    // A failed read is not an empty catalog: never save from here. Keep any
    // catalog already in memory; only fall back to the defaults on a cold start.
    catalogLoadFailed = true;
    if (!BOOKS || !Object.keys(BOOKS).length) {
      setBooks({ ...DEFAULT_BOOKS });
      normalizeTestBookAccents();
      deletedDefaultIds = [];
      posExtraBooks = {};
    }
    showToast('⚠ Could not load the book catalog — showing what is saved on this device. Reload once you are back online.', 'err', 7000);
  }
}

// Install a stored catalog as BOOKS. Returns true when built-in titles had to
// be added to it (the caller saves that back). Writes nothing itself, so the
// startup preview can use it on the device's cached copy.
export function applyStoredCatalog(stored) {
  deletedDefaultIds = Array.isArray(stored._deletedDefaults) ? stored._deletedDefaults.slice() : [];
  posExtraBooks = (stored._posExtra && typeof stored._posExtra === 'object') ? { ...stored._posExtra } : {};
  const storedBooks = { ...stored };
  delete storedBooks._deletedDefaults;
  delete storedBooks._posExtra;
  const filteredDefaults = {};
  // The Test Profile holds sample books only; the built-in titles are real ones.
  if (!TEST_PROFILE_ACTIVE) Object.keys(DEFAULT_BOOKS).forEach(id => {
    if (!deletedDefaultIds.includes(id)) filteredDefaults[id] = DEFAULT_BOOKS[id];
  });
  setBooks({ ...filteredDefaults, ...storedBooks });
  normalizeTestBookAccents();
  return Object.keys(BOOKS).length > Object.keys(storedBooks).length;
}
