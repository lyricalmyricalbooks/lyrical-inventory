// The register: what it is holding right now, and the books it can sell. Every file of the register reads and changes it here.
import { posExtraBooks } from '../core/catalogue.js';
import { isAuthor } from '../core/session.js';
import { activeBook, BOOKS } from '../core/store.js';
import { today } from '../lib/calendar-day.js';
import { fairNameOff, readCurrentFair } from '../lib/fair-mode.js';
import { fairToday } from '../lib/fair-plan-store.js';

export const till = {
  // ── EVENT POS ──
  cart: {},
  // Per-book custom unit price (in the book's native currency), keyed by book id.
  // Set via the "Adjust price" control on a cart line. Lets the seller discount
  // or hand-price a title at the table. Cleared when the item is removed or the
  // sale completes.
  prices: {},
  pricing: null,
  pending: null,
  // Filled from this device's saved rates by initPos(), when main.js starts the
  // register.
  rates: {},
  // Seeded in initPos(): the default reads the catalog, which is filled first.
  currency: 'EUR',
  // True while the currency comes from the fair kit's fair rather than this device.
  followsFair: false,
  // ── #2: POS keyboard search state ─────────────────────────────────────
  search: '',
  // The most recent register sale, for Fair Mode's Undo.
  lastSale: null,
};

// ── POS-ONLY BOOK RESOLUTION ──
// The POS, sales tracker and QR sheet all draw from catalog books PLUS the
// POS-only extras. These helpers keep that merge in one place so the three
// surfaces stay consistent. Authors only ever see their single active book, so
// POS-only extras (a publisher tool) are excluded for them.
export function posBooksMap() {
  if (isAuthor() && activeBook !== 'all') {
    return BOOKS[activeBook] ? { [activeBook]: BOOKS[activeBook] } : {};
  }
  return { ...BOOKS, ...posExtraBooks };
}

export function posResolveBook(id) {
  return BOOKS[id] || posExtraBooks[id] || null;
}

export function isPosOnlyBook(id) {
  return !!posExtraBooks[id] && !BOOKS[id];
}

// ── THE FAIR SET UP IN THE FAIR KIT ───────────────────────────────────────
// On its days the kit's fair names the sales, sets the currency and gives the
// door prices, so nothing has to be typed at the table. A name typed on this
// phone today wins; if it is another fair, that plan's prices don't apply.
export function fairHere() {
  const day = today();
  const plan = fairToday(day);
  const typed = readCurrentFair(day);
  if (typed) return { name: typed.name, plan: plan && plan.name.toLowerCase() === typed.name.toLowerCase() ? plan : null };
  return plan && !fairNameOff(day) ? { name: plan.name, plan } : null;
}
