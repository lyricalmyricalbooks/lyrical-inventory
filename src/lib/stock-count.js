// The year-end stock count: how many copies there were on a past day, what
// they cost to make, and the record kept for the tax return. Pure sums, no
// DOM and no saving. The screen is src/features/stock-count.js.
//
// A past day is worked out backwards from today: today's copies, plus what
// left since, minus what came in since. That way a book with no print run
// (whose stored count is its only count) works the same as one with.
import { deriveOnHandRaw, deriveStockBreakdown, stockToReturn, authorStockToReturn } from './inventory.js';
import { roundCents } from './money.js';

/** @typedef {import('../types/ledger').BookState} BookState */
/** @typedef {import('../types/ledger').Book} Book */
/** @typedef {{ shelf: number, shops: number, author: number }} Stock Copies here, in shops, and with the author. */
/**
 * One book's line while counting. In a closing count `n` is what was on the
 * shelf on day `on`; `was` and `prev` are what the app said then, for that
 * day and for the evening before it. In an opening count `n` is the shelf on
 * the year-end day itself and the rest is left out.
 * @typedef {{ id: string, n?: number | null, on?: string, was?: number, prev?: number, cost?: number | null }} Entry
 */

const num = (v) => Number(v) || 0;
const dayOf = (r) => String((r && r.date) || '').slice(0, 10);

/** The day before a YYYY-MM-DD day. */
export function dayBefore(day) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Where a book's copies were at the end of `day`. A row with no date counts
 * as old, so it is never taken for something that happened since.
 * @param {BookState} s @param {Book} book @param {string} day
 * @returns {Stock}
 */
export function stockOn(s, book, day) {
  let here = deriveOnHandRaw(s, book);
  let shops = 0;
  for (const st of (s && s.stores) || []) shops += Math.max(0, num(st.outstanding));
  let author = deriveStockBreakdown(s, book).authorHeld;

  const printRun = !!book && Number.isFinite(book.maxPrint);
  for (const h of (s && s.hist) || []) {
    if (!h || h.voided || h.consignmentLink || dayOf(h) <= day) continue;
    here += printRun ? num(h.qty) : stockToReturn(h);
    if (h.directToArtist || h.enteredBy === 'Artist') author += authorStockToReturn(h);
  }
  for (const e of (s && s.ledger) || []) {
    if (!e || e.voided || dayOf(e) <= day) continue;
    const qty = num(e.qty);
    if (e.type === 'Shipment') { here += qty; shops -= qty; }
    else if (e.type === 'Sale') shops += qty;
    else if (e.type === 'Return') { shops += qty; if (e.status === 'restocked') here -= qty; }
    else if (e.type === 'Inventory Disposal') here += qty;
  }
  for (const t of (s && s.stockTransfers) || []) if (dayOf(t) > day) author -= num(t.delta);

  here = Math.max(0, here);
  author = Math.min(here, Math.max(0, author));
  return { shelf: here - author, shops: Math.max(0, shops), author };
}

/** The day of a book's first dated sale or shop delivery, or '' when it has none. */
export function firstRecordDay(s) {
  let first = '';
  for (const r of [...((s && s.hist) || []), ...((s && s.ledger) || [])]) {
    const day = r && !r.voided ? dayOf(r) : '';
    if (day && (!first || day < first)) first = day;
  }
  return first;
}

/**
 * What one copy cost to make, in the book's currency. The book page asks for
 * the whole print run's bill, but some books hold the price of one copy: a
 * figure under twice the cover price can only be that.
 * @returns {{ cost: number, total: number, copies: number }} `copies` is 1 when the figure was read as one copy's price
 */
export function unitCostOf(book, printRun) {
  const total = Number.parseFloat(book && book.productionCost) || 0;
  const list = Number.parseFloat(book && book.listPrice) || 0;
  const run = Number(printRun) || 0;
  return total > 0 && run > 1 && total > list * 2
    ? { cost: total / run, total, copies: run }
    : { cost: total, total, copies: 1 };
}

/** What to keep when the owner types a shelf count today. */
export function countEntry(s, book, n, today) {
  return { n, on: today, was: stockOn(s, book, today).shelf, prev: stockOn(s, book, dayBefore(today)).shelf };
}

/**
 * The shelf on the year-end day, from a count made on another day.
 *
 * The count says how far off the app was; that gap is carried to the year-end
 * day. A sale typed in later but dated before the count was already missing
 * from the shelf when it was counted, so it moves `prev` and closes the gap
 * instead of being taken off twice.
 * @param {BookState} s @param {Book} book @param {Entry | null | undefined} entry @param {string} day
 */
export function shelfOn(s, book, entry, day) {
  const said = stockOn(s, book, day).shelf;
  if (!entry || entry.n == null) return said;
  if (!entry.on) return entry.n;
  const late = stockOn(s, book, dayBefore(entry.on)).shelf - num(entry.prev);
  return Math.max(0, said + entry.n - (num(entry.was) + late));
}

/**
 * Written-down value for a year (Tax Centre section 10 records), so a title
 * worth less than it cost isn't counted at full cost.
 */
export function writtenDownFor(expenses, bookId, year) {
  let latest = null;
  for (const e of expenses || []) {
    const a = e && e.inventoryAdjustment;
    if (!a || a.type !== 'section10' || a.bookId !== bookId || String(e.date).slice(0, 4) !== String(year)) continue;
    if (!latest || String(e.date) > String(latest.date)) latest = e;
  }
  const a = latest && latest.inventoryAdjustment;
  return a ? Math.max(0, num(a.closingWriteDownCAD ?? a.writeDownCAD)) : 0;
}

/**
 * Finish a line: copies in all and what they are worth. A line with copies and
 * no cost has no worth yet (null), never $0.00.
 * @param {Stock} stock @param {number | null} cost CAD a copy @param {number} writtenDown
 */
export function lineWorth({ shelf, shops, author }, cost, writtenDown = 0) {
  const copies = shelf + shops + author;
  if (!copies) return { copies, worth: 0 };
  if (cost == null) return { copies, worth: null };
  return { copies, worth: Math.max(0, roundCents(roundCents(copies * cost) - writtenDown)) };
}

/** Totals over finished lines. */
export function countTotals(lines) {
  const t = { shelf: 0, shops: 0, author: 0, copies: 0, worth: 0, noCost: 0, counted: 0 };
  for (const l of lines) {
    t.shelf += l.shelf; t.shops += l.shops; t.author += l.author; t.copies += l.copies;
    if (l.worth == null) t.noCost += 1; else t.worth = roundCents(t.worth + l.worth);
    if (l.counted) t.counted += 1;
  }
  return t;
}

/** Books whose copies on the day no longer match the saved record, because something dated before it was added since. */
export function changedSince(savedLines, lines) {
  const before = new Map((savedLines || []).map((l) => [l.id, l]));
  return lines.filter((l) => (before.get(l.id)?.copies ?? 0) !== l.copies)
    .map((l) => ({ id: l.id, title: l.title, was: before.get(l.id)?.copies ?? 0, now: l.copies }));
}

/** The year being counted: this year from November, last year until then. */
export function countYear(today) {
  const year = Number(today.slice(0, 4));
  return Number(today.slice(5, 7)) >= 11 ? year : year - 1;
}

/** Rows of the spreadsheet of one count. */
export function countCsvRows({ day, lines, savedOn }) {
  const t = countTotals(lines);
  return [
    ['Stock count for', day], ['Saved', savedOn || 'Not saved yet'], [],
    ['Book', 'ISBN', 'On the shelf', 'Counted by hand', 'In shops', 'With the author', 'Copies in all', 'Cost of one copy (CAD)', 'Written down (CAD)', 'Worth (CAD)'],
    ...lines.map((l) => [l.title, l.isbn || '', l.shelf, l.counted ? 'Yes' : 'No', l.shops, l.author, l.copies,
      l.cost == null ? 'missing' : l.cost.toFixed(2), l.writtenDown ? l.writtenDown.toFixed(2) : '', l.worth == null ? 'missing' : l.worth.toFixed(2)]),
    ['Total', '', t.shelf, '', t.shops, t.author, t.copies, '', '', t.worth.toFixed(2)],
  ];
}
