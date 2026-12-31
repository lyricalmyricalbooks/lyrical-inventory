// The next box for each shop that is running out: which books, and how many.
// Read from the consignment ledger alone, and only a suggestion: nothing leaves
// the stock count until the owner presses Send. Pure.

import { dayMs, localDay } from './calendar-day.js';

/** A shop with this many copies or fewer left of a book gets more. */
export const LOW_LEFT = 2;
/** A box holds about this many months of sales. */
export const BOX_MONTHS = 2;
/** A shop later than this with a payment gets no box. */
export const LATE_DAYS = 60;
const TERMS_DAYS = 30;    // a sale with no invoice is due a month after it
const LOOK_BACK = 180;    // the pace is read from the last six months
const DAY = 86400000, MONTH = 30;

const shopName = s => String(s || '').trim().toLowerCase();
const qtyOf = e => Math.max(0, Math.round(Number(e.qty) || 0));

/** What one shop did with one book, from its ledger rows. */
function readShelf(rows, today) {
  let sent = 0, sold = 0, returned = 0, recent = 0, first = Infinity;
  for (const e of rows) {
    const day = dayMs(e.date), qty = qtyOf(e);
    if (e.type === 'Shipment') { sent += qty; if (day < first) first = day; }
    else if (e.type === 'Return') returned += qty;
    else if (e.type === 'Sale') { sold += qty; if (today - day <= LOOK_BACK * DAY && day <= today) recent += qty; }
  }
  const days = Math.min(LOOK_BACK, Math.max(MONTH, (today - first) / DAY));
  return { left: sent - sold - returned, sold, recent, pace: Number.isFinite(days) ? recent / (days / MONTH) : 0 };
}

/** Days past due of the oldest sale the shop hasn't paid for. */
function daysLate(rows, invoices, today) {
  let late = 0;
  for (const e of rows) {
    if (e.type !== 'Sale' || e.status !== 'pending' || !(Number(e.amountDue) > 0)) continue;
    const inv = invoices.find(i => i && !i.voided && ((e.invoiceId && i.id === e.invoiceId) || (e.invoiceNum && i.num === e.invoiceNum)));
    const due = Number.isFinite(dayMs(inv?.dueDate)) ? dayMs(inv.dueDate) : dayMs(e.date) + TERMS_DAYS * DAY;
    if (Number.isFinite(due)) late = Math.max(late, Math.floor((today - due) / DAY));
  }
  return late;
}

/**
 * @param {object} o
 * @param {{ id: string, title?: string }[]} o.books  the real books
 * @param {Record<string, any>} o.states
 * @param {Record<string, number>} [o.notNow]  shop name in small letters → copies it had sold when a box was turned down
 * @param {string | number | Date} [o.now]
 * @returns {{ boxes: { key: string, store: string, copies: number, sold: number, books: { bookId: string, title: string, storeId: any, left: number, pace: number, qty: number, withYou: number }[] }[], late: { key: string, store: string, days: number }[] }}
 */
export function planBoxes({ books, states, notNow = {}, now = Date.now() }) {
  const today = dayMs(localDay(now));
  const shops = new Map();
  for (const book of books || []) {
    const state = states?.[book?.id];
    if (!state) continue;
    const rows = new Map();
    for (const e of state.ledger || []) {
      if (!e || e.voided) continue;
      const key = shopName(e.storeName);
      rows.set(key, [...(rows.get(key) || []), e]);
    }
    for (const store of state.stores || []) {
      const key = shopName(store?.name);
      if (!key) continue;
      const mine = rows.get(key) || [], shelf = readShelf(mine, today);
      const shop = shops.get(key) || { key, store: String(store.name).trim(), sold: 0, late: 0, wants: [] };
      shop.sold += shelf.sold;
      shop.late = Math.max(shop.late, daysLate(mine, state.invoices || [], today));
      // Below nothing means the shop's rows don't add up: say nothing rather than guess.
      if (shelf.left >= 0 && shelf.left <= LOW_LEFT && shelf.recent >= 2) {
        const qty = Math.ceil(Math.round(shelf.pace * BOX_MONTHS * 100) / 100) - shelf.left;
        if (qty > 0) shop.wants.push({ bookId: book.id, title: book.title || book.id, storeId: store.id, left: shelf.left, pace: shelf.pace, qty, withYou: Math.max(0, Math.floor(Number(state.stock) || 0)) });
      }
      shops.set(key, shop);
    }
  }

  const boxes = [], late = [], free = new Map();
  // The shop that sells fastest is served first when there isn't enough for all.
  const speed = s => s.wants.reduce((sum, w) => sum + w.pace, 0);
  for (const shop of [...shops.values()].filter(s => s.wants.length).sort((a, b) => speed(b) - speed(a) || a.store.localeCompare(b.store))) {
    if (shop.late > LATE_DAYS) { late.push({ key: shop.key, store: shop.store, days: shop.late }); continue; }
    if (notNow[shop.key] != null && shop.sold <= notNow[shop.key]) continue;
    const picked = [];
    for (const want of shop.wants) {
      const spare = free.has(want.bookId) ? free.get(want.bookId) : want.withYou;
      const qty = Math.min(want.qty, spare);
      if (qty <= 0) continue;
      free.set(want.bookId, spare - qty);
      picked.push({ ...want, qty });
    }
    if (picked.length) boxes.push({ key: shop.key, store: shop.store, sold: shop.sold, copies: picked.reduce((n, b) => n + b.qty, 0), books: picked });
  }
  return { boxes, late };
}

export const boxCopies = rows => rows.reduce((n, r) => n + r.qty, 0);

/** "5 Harbour Lights, 3 Meadow Hymns" */
export const boxLine = box => box.books.map(b => `${b.qty} ${b.title}`).join(', ');

/** "sells 3 a month", "sells 1 or 2 a month", "sells 1 every 3 months" */
export function paceWords(pace) {
  if (!(pace > 0)) return 'none sold lately';
  const every = Math.round(1 / pace);
  if (pace < 0.75 && every > 1) return `sells 1 every ${every} months`;
  const low = Math.floor(pace), part = pace - low;
  return low && part > 0.25 && part < 0.75 ? `sells ${low} or ${low + 1} a month` : `sells ${Math.max(1, Math.round(pace))} a month`;
}
