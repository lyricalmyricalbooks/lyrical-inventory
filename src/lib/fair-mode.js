// Fair Mode: the phone register used at a stall. Pure helpers plus the
// screen wake lock; the sale itself still goes through posConfirmSale().

import { getLocalStorage } from '../data/device.js';
import { escapeHtml as esc } from './html.js';
import { getBookCurrencyCode, roundCents } from './money.js';
import { on } from './actions.js';

/** Payment choices on the charge sheet, in thumb order. `value` is what the
 *  sale records, and must match the register's payment <select>. */
export const FAIR_METHODS = [
  { value: 'Card', label: 'Card reader', icon: '💳' },
  { value: 'Stripe QR', label: 'QR / Stripe', icon: '▦' },
  { value: 'Bank Transfer', label: 'E-transfer', icon: '⇄', other: true },
  { value: 'Cash', label: 'Cash', icon: '＄', other: true },
  { value: 'Comp/Gift', label: 'Comp', icon: '♡', other: true },
];

/** How long the "Sold — Undo" bar stays up. Long enough to catch a wrong tap
 *  while the customer is still at the table, short enough not to linger. */
export const FAIR_UNDO_MS = 8000;

/** Above this many titles the phone keeps the search box. */
export const FAIR_SEARCH_OVER = 15;

const METHOD_KEY = 'lm-fair-last-method';

/** Is this way of "paying" a giveaway? A comp is recorded as a gratuity: the
 *  copies leave stock but nothing is earned. The note may carry the fair's
 *  name after it ("Comp/Gift · Toronto Art Book Fair"). */
export function isCompMethod(method) {
  return String(method || '').startsWith('Comp/Gift');
}

/**
 * The marketing expense a comp books (Julian, 2026-11-04: "comp sales shall be
 * counted as a marketing expense"). Valued at what the copies cost to print —
 * production cost over the print run, the same unit cost the gratuity backfill
 * uses — in the book's own currency, filed under Marketing & Advertising and
 * tied to the register sale by its number, so voiding the comp takes it back.
 * A CAD book has its CAD value now; another currency is left flagged for the
 * rate healer, never booked 1:1. Null when the book has no cost to go on.
 */
export function compExpense(book, /** @type {{ qty?: number, date?: string, num?: string, fair?: string }} */ { qty, date, num, fair = '' } = {}) {
  const cost = Number(book && book.productionCost);
  const run = Number(book && book.maxPrint);
  const copies = Number(qty);
  if (!(cost > 0) || !(run > 0) || !(copies > 0)) return null;
  const amount = roundCents((cost / run) * copies);
  if (!(amount > 0)) return null;
  const currency = getBookCurrencyCode(book);
  const isCad = String(currency).toUpperCase() === 'CAD';
  return {
    id: Date.now() + Math.floor(Math.random() * 1000),
    desc: `Comp: ${copies} ${copies === 1 ? 'copy' : 'copies'} given away${fair ? ` at ${fair}` : ''}`,
    cat: 'Marketing & Advertising',
    amount,
    currency,
    origAmount: amount,
    origCurrency: currency,
    baseAmount: isCad ? amount : null,
    ...(isCad ? {} : { fxMissing: true }),
    date,
    ref: num,
    received: false,
    gratuity: true,
    comp: true,
  };
}

export function readLastMethod(storage = getLocalStorage()) {
  try {
    const v = storage?.getItem(METHOD_KEY);
    return FAIR_METHODS.some(m => m.value === v) ? v : 'Card';
  } catch { return 'Card'; }
}

export function rememberMethod(value, storage = getLocalStorage()) {
  if (!FAIR_METHODS.some(m => m.value === value)) return;
  try { storage?.setItem(METHOD_KEY, value); } catch { /* private mode: fine */ }
}

/** Is an undo for a sale recorded at `at` still allowed at `now`? */
export function undoOpen(at, now = Date.now(), windowMs = FAIR_UNDO_MS) {
  return Number.isFinite(at) && now >= at && now - at <= windowMs;
}

/** "Sold 2 books · €40.00" */
export function soldLabel(count, totalText) {
  const n = Math.max(0, Math.floor(count) || 0);
  return `Sold ${n} ${n === 1 ? 'book' : 'books'}${totalText ? ` · ${totalText}` : ''}`;
}

/** "1 book" / "3 books", for the charge bar. */
export function countLabel(count) {
  const n = Math.max(0, Math.floor(count) || 0);
  return `${n} ${n === 1 ? 'book' : 'books'}`;
}

/**
 * One register row. The row itself adds a copy; beside it a − / count / +
 * stepper (the − only once something is in the cart) changes the count in
 * place. `stock` is a posStockView() result; `accent` is the book's colour,
 * drawn as a small cover swatch. `atTable` is how many of the copies packed for
 * this fair are left once this sale is done, or null when none were counted in.
 */
export function fairTileHtml({ id, title, priceText, qty = 0, stock = null, accent = '', atTable = null }) {
  const bookId = String(id);
  const left = stock && stock.tracked ? Math.max(0, stock.remaining) : null;
  const out = left === 0 && qty === 0 && stock?.onHand === 0;
  // Records say every copy is already sold or in this sale: ask before adding.
  const noneLeft = left !== null && left <= 0;
  const add = noneLeft ? on.click('fairTileNoneLeft', bookId) : on.click('posUpdateQty', bookId, 1);
  const stockText = atTable !== null && !noneLeft ? (atTable > 0 ? `${atTable} at the table` : 'None at the table') : left === null ? '' : out ? 'Sold out' : left === 1 ? 'Last copy' : `${left} left`;
  const cls = ['fm-tile', qty > 0 ? 'is-in-cart' : '', out ? 'is-out' : '', stock?.level === 'short' ? 'is-short' : '', stock?.level === 'low' || stock?.level === 'last' || (atTable !== null && atTable <= 3) ? 'is-low' : ''].filter(Boolean).join(' ');
  // Only a plain colour value reaches the style attribute.
  const cover = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(String(accent).trim()) ? String(accent).trim() : '';
  return `<div class="${cls}" role="listitem">
  <button type="button" class="fm-tile-add" ${add} aria-label="${noneLeft ? 'None left' : 'Add one'}: ${esc(title)}, ${esc(priceText)}${qty ? `, ${qty} in sale` : ''}">
    <span class="fm-tile-cover" aria-hidden="true"${cover ? ` style="background:${cover}"` : ''}></span>
    <span class="fm-tile-title">${esc(title)}</span>
    <span class="fm-tile-meta"><span class="fm-tile-price">${esc(priceText)}</span>${stockText ? `<span class="fm-tile-stock">${esc(stockText)}</span>` : ''}</span>
  </button>
  <span class="fm-tile-step">
    ${qty > 0 ? `<button type="button" class="fm-tile-minus" ${on.click('posUpdateQty', String(bookId), -1)} aria-label="Remove one: ${esc(title)}">−</button>` : '<span class="fm-step-off" aria-hidden="true">−</span>'}
    <span class="fm-tile-qty" aria-hidden="true">${qty}</span>
    <button type="button" class="fm-tile-plus" ${add} tabindex="-1" aria-hidden="true">+</button>
  </span>
</div>`;
}

/**
 * Keep the screen on while selling. Browsers drop the lock whenever the page
 * is hidden, so it is re-requested on return. Returns a release function.
 */
export function keepScreenAwake(nav = globalThis.navigator, doc = globalThis.document) {
  if (!nav?.wakeLock?.request || !doc) return () => {};
  let lock = null;
  let active = true;
  const grab = async () => {
    if (!active || doc.visibilityState !== 'visible' || lock) return;
    try {
      lock = await nav.wakeLock.request('screen');
      lock.addEventListener?.('release', () => { lock = null; });
    } catch { lock = null; /* low battery or not allowed: selling still works */ }
  };
  const onVis = () => { grab(); };
  doc.addEventListener('visibilitychange', onVis);
  grab();
  return () => {
    active = false;
    doc.removeEventListener('visibilitychange', onVis);
    lock?.release?.().catch?.(() => {});
    lock = null;
  };
}

/**
 * The register's always-visible upload pill. Unlike the app-wide sync chip it
 * also shows the good news, because at a stall "is it saved?" is asked all day.
 */
export function fairSyncPill({ online = true, pending = 0, retrying = false, atRisk = false } = {}) {
  const n = Math.max(0, Math.floor(Number(pending) || 0));
  const waiting = n ? `${n} ${n === 1 ? 'change' : 'changes'} waiting to upload` : '';
  if (atRisk && n) {
    return { tone: 'failed', text: `Keep the app open · ${waiting}`, srText: `This phone could not store ${waiting}. Keep the app open until they upload.` };
  }
  if (online === false) {
    return { tone: 'offline', text: n ? `No signal · ${n} saved on this phone` : 'No signal · sales save on this phone', srText: `No signal. ${n ? `${waiting}; they are saved on this phone.` : 'Sales are saved on this phone and upload later.'}` };
  }
  if (n) {
    return { tone: retrying ? 'failed' : 'pending', text: retrying ? `Retrying · ${waiting}` : `Uploading · ${waiting}`, srText: `${waiting}.` };
  }
  return { tone: 'ok', text: 'All uploaded ✓', srText: 'Every sale has been uploaded.' };
}

/**
 * Today's register sales, one entry per checkout, newest first. `books` is
 * [{ id, title, currency, hist }]; only Book Fair rows from `day` that are
 * still live count. Totals are kept per currency, never converted here.
 */
export function registerSalesForDay(books, day) {
  const byNum = new Map();
  for (const book of books || []) {
    for (const h of book.hist || []) {
      if (!h || h.voided || h.chan !== 'Book Fair' || h.date !== day || !h.num) continue;
      let sale = byNum.get(h.num);
      if (!sale) { sale = { num: h.num, at: 0, method: saleMethod(h.notes), lines: [], totals: {}, units: 0 }; byNum.set(h.num, sale); }
      sale.at = Math.max(sale.at, eventTime(h.sheetsId));
      const qty = Number(h.qty) || 0;
      // What the customer actually handed over: a sale rung up in another
      // currency (euros for a CAD book) records it on the payment. Rows
      // without one fall back to the list price in the book's currency.
      const pay = h.payment;
      const paid = !!pay?.currency && pay.amount != null && pay.amount !== '' && Number.isFinite(Number(pay.amount));
      const amount = paid ? Number(pay.amount) : qty * (Number(h.price) || 0);
      const cur = paid ? pay.currency : (h.cur || book.currency || 'CAD');
      sale.lines.push({ bookId: book.id, title: book.title || 'Untitled', qty, amount, cur });
      sale.totals[cur] = (sale.totals[cur] || 0) + amount;
      sale.units += qty;
    }
  }
  // Sale numbers are only a timestamp's last six digits and wrap every ~17
  // minutes, so order by the row's event id, which starts with the full time.
  const sales = [...byNum.values()].sort((a, b) => b.at - a.at);
  const totals = {};
  let units = 0;
  for (const s of sales) {
    units += s.units;
    for (const [cur, amt] of Object.entries(s.totals)) totals[cur] = (totals[cur] || 0) + amt;
  }
  return { sales, totals, units };
}

// Guest and consignment titles (register-only books) never enter the ledger,
// so the register keeps its own short log of their sales, saved with the book
// in the shared catalogue. Today's totals, Void and the end-of-day summary
// read it; the newest REGISTER_LOG_LIMIT entries are kept.
export const REGISTER_LOG_LIMIT = 100;

/** Add one register-only sale line to a book's log, keeping it bounded. */
export function appendRegisterLog(log, entry) {
  const list = Array.isArray(log) ? log.slice() : [];
  list.push(entry);
  return list.slice(-REGISTER_LOG_LIMIT);
}

/** The log as the ledger-shaped rows registerSalesForDay() reads. */
export function registerLogAsHist(log) {
  return (Array.isArray(log) ? log : []).filter(Boolean).map((e) => {
    const qty = Number(e.qty) || 0;
    const amount = Number(e.amount) || 0;
    return {
      num: e.num,
      chan: 'Book Fair',
      date: e.date,
      qty,
      price: qty ? amount / qty : 0,
      cur: e.cur,
      notes: e.method || '',
      payment: { currency: e.cur, amount },
      sheetsId: `evt-${Math.max(0, Number(e.at) || 0).toString(36)}-reg`,
    };
  });
}

/**
 * Take one sale's lines out of a register-only book: drops them from its log
 * and lowers its sold count and takings by what they added. Returns the
 * number of copies taken back (0 when the sale isn't in the log).
 */
export function removeRegisterSale(pb, saleNum) {
  if (!pb || !Array.isArray(pb.registerLog)) return 0;
  const hits = pb.registerLog.filter((e) => e && e.num === saleNum);
  if (!hits.length) return 0;
  pb.registerLog = pb.registerLog.filter((e) => !(e && e.num === saleNum));
  let qty = 0;
  for (const e of hits) {
    const q = Number(e.qty) || 0;
    qty += q;
    pb.sold = Math.max(0, (Number(pb.sold) || 0) - q);
    pb.revenue = Math.max(0, roundCents((Number(pb.revenue) || 0) - q * (Number(e.unit) || 0)));
  }
  return qty;
}

/** Epoch ms from an `evt-<base36 time>-<random>` id; 0 when absent. */
export function eventTime(id) {
  const m = /^evt-([0-9a-z]+)-/.exec(String(id || ''));
  const t = m ? parseInt(m[1], 36) : 0;
  return Number.isFinite(t) ? t : 0;
}

/** Which way of paying a register row's note records ("Card · …" → "Card"). */
// Longest first, so "Stripe QR (printed …)" is not read as something shorter.
// Sorted once here: saleMethod runs for every checkout in the day's register.
const METHODS_LONGEST_FIRST = [...FAIR_METHODS].sort((a, b) => b.value.length - a.value.length);

export function saleMethod(notes) {
  const text = String(notes || '');
  const hit = METHODS_LONGEST_FIRST.find((m) => text.startsWith(m.value));
  return hit ? hit.value : 'Other';
}

export function methodLabel(value) {
  return FAIR_METHODS.find((m) => m.value === value)?.label || 'Other';
}

/**
 * End-of-day summary from registerSalesForDay() output. `leftById` maps a
 * book id to copies on hand now (or null when untracked). Totals stay per
 * currency; nothing is converted here.
 */
export function fairDaySummary(day, leftById = {}) {
  const titles = new Map();
  const methods = new Map();
  for (const sale of day.sales || []) {
    const m = methods.get(sale.method) || { method: sale.method, label: methodLabel(sale.method), sales: 0, totals: {} };
    m.sales++;
    for (const [cur, amt] of Object.entries(sale.totals)) m.totals[cur] = (m.totals[cur] || 0) + amt;
    methods.set(sale.method, m);
    for (const line of sale.lines) {
      const t = titles.get(line.bookId) || { bookId: line.bookId, title: line.title, units: 0, totals: {}, left: leftById[line.bookId] ?? null };
      t.units += line.qty;
      t.totals[line.cur] = (t.totals[line.cur] || 0) + line.amount;
      titles.set(line.bookId, t);
    }
  }
  const order = FAIR_METHODS.map((m) => m.value);
  return {
    titles: [...titles.values()].sort((a, b) => b.units - a.units || a.title.localeCompare(b.title)),
    methods: [...methods.values()].sort((a, b) => order.indexOf(a.method) - order.indexOf(b.method)),
    totals: day.totals || {},
    units: day.units || 0,
    sales: (day.sales || []).length,
  };
}

const FAIR_KEY = 'lm-fair-current';

/** The fair this phone is selling at today, or null. Forgotten the next day. */
export function readCurrentFair(dayStr, storage = getLocalStorage()) {
  try {
    const v = JSON.parse(storage?.getItem(FAIR_KEY) || 'null');
    return v && v.day === dayStr && typeof v.name === 'string' && v.name.trim() ? { name: v.name.trim(), day: v.day } : null;
  } catch { return null; }
}

export function saveCurrentFair(name, dayStr, storage = getLocalStorage()) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  try {
    // An empty name is kept too: it says "not at a fair today" even when the
    // fair kit has one planned for this day (fairNameOff below).
    storage?.setItem(FAIR_KEY, JSON.stringify({ name: clean, day: dayStr }));
  } catch { /* private mode: the name just isn't remembered */ }
  return clean || null;
}

/** Did the seller clear the fair's name on this phone today? */
export function fairNameOff(dayStr, storage = getLocalStorage()) {
  try {
    const v = JSON.parse(storage?.getItem(FAIR_KEY) || 'null');
    return !!v && v.day === dayStr && v.name === '';
  } catch { return false; }
}
