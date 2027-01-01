// A fair, planned: which books go in the boxes, what they cost at the door,
// what else has to come along, and what should come home again. Pure rules,
// no DOM and no storage (see fair-plan-store.js for both devices agreeing).
//
// A plan never touches stock or money; what was missing afterwards is put right
// with ordinary sales and write-offs (fair-setup.js). The register reads it for the fair's
// name, currency and door prices, and the sales themselves stay in the ledger.

import { registerSalesForDay } from './fair-mode.js';
import { roundCents } from './money.js';

/** What a first fair needs besides books. The owner's own list replaces it. */
/** @type {Array<[string, string[]]>} */
export const DEFAULT_CHECKLIST = [
  ['For selling', ['Card reader, charged', 'Phone charger and power bank', 'Cash float', 'Bags']],
  ['For the table', ['Tablecloth', 'Book stands', 'Tape and scissors', 'Banner']],
  ['Paper', ['Printed sheets', 'Pens', 'Business cards', 'Mailing list sign-up']],
  ['For you', ['Exhibitor pass', 'Water and snacks']],
];
export const CHECK_GROUPS = DEFAULT_CHECKLIST.map(([group]) => group);

/** The sheets a kit can print, in printing order. */
export const FAIR_SHEETS = ['packing', 'prices', 'codes', 'tally'];

/** What can explain a book that doesn't match, by which way it is out. */
export const WHY_MISSING = ['cash', 'card', 'gift', 'lost', 'packed'];
export const WHY_EXTRA = ['packed'];

/** Copies suggested for a book no fair has seen yet. */
export const NEW_BOOK_COPIES = 10;
/** A little more than last time, so a good weekend doesn't sell out on day one. */
const HEADROOM = 1.25;
/** Fewer copies than this in one go was a stray sale at the till, not a fair. */
const FAIR_MIN_COPIES = 5;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const day = (v) => (DAY.test(String(v || '')) ? String(v) : '');
const copies = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : 0; };
/** A count back: 0 is an answer, blank is not. */
const count = (v) => { const n = Number(v); return v !== '' && v != null && Number.isInteger(n) && n >= 0 ? Math.min(n, 9999) : null; };
const price = (v) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) && n > 0 ? roundCents(n) : null; };
const code = (v) => (/^[A-Z]{3}$/.test(String(v || '').toUpperCase()) ? String(v).toUpperCase() : 'CAD');
let seq = 0;
export const newId = (prefix = 'f') => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);
/** Whole days from one yyyy-mm-dd to another. */
export const daysBetween = (from, to) => Math.round((dayMs(to) - dayMs(from)) / 86400000);

export function defaultChecks() {
  return DEFAULT_CHECKLIST.flatMap(([group, items]) => items.map((label, i) => ({
    id: `d-${CHECK_GROUPS.indexOf(group)}-${i}`, group, label, done: false,
  })));
}

/** Any stored or half-built plan as one the screen can use, or null. Never throws. */
export function normalizePlan(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  let start = day(raw.start);
  let end = day(raw.end) || start;
  if (!start) start = end;
  if (end < start) end = start;
  const books = {};
  for (const [id, b] of Object.entries(raw.books || {})) {
    const row = { qty: copies(b?.qty), price: price(b?.price) };
    if (row.qty || row.price) books[id] = row;
  }
  const extras = (Array.isArray(raw.extras) ? raw.extras : []).map((x) => ({
    id: String(x?.id || newId('x')), title: text(x?.title), author: text(x?.author), qty: copies(x?.qty), price: price(x?.price),
  })).filter((x) => x.title);
  const checks = (Array.isArray(raw.checks) ? raw.checks : defaultChecks()).map((c) => ({
    id: String(c?.id || newId('c')), group: CHECK_GROUPS.includes(c?.group) ? c.group : CHECK_GROUPS[0], label: text(c?.label), done: c?.done === true,
  })).filter((c) => c.label);
  const counts = {};
  for (const [id, c] of Object.entries(raw.counts || {})) {
    const n = count(c?.n);
    if (n != null) counts[id] = { n, why: WHY_MISSING.includes(c.why) ? c.why : '' };
  }
  const links = {};
  for (const [id, l] of Object.entries(raw.links || {})) {
    if (price(l?.price) && /^https:\/\//.test(l.url || '')) links[id] = { price: price(l.price), currency: code(l.currency), url: String(l.url) };
  }
  const s = raw.sheets || {};
  const off = Array.isArray(s.off) ? s.off.filter((x) => FAIR_SHEETS.includes(x)) : [];
  const within = (v, lo, hi, fallback) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback; };
  return {
    id: String(raw.id),
    name: text(raw.name, 80),
    start, end,
    currency: code(raw.currency),
    float: price(raw.float) || 0,
    tripId: raw.tripId ? String(raw.tripId) : '',
    books, extras, checks, links, counts,
    sheets: {
      off,
      tallyCols: within(s.tallyCols, 1, 30, 10),
      tallyPrices: s.tallyPrices === true,
      codeCols: within(s.codeCols, 1, 6, 3),
      codeCurrencies: Array.isArray(s.codeCurrencies) ? s.codeCurrencies.filter((c) => /^[A-Z]{3}$/.test(c)) : ['EUR', 'CAD', 'USD'],
      codesOnePage: s.codesOnePage !== false,
    },
  };
}

export function newPlan(fields = {}) {
  return normalizePlan({ ...fields, id: fields.id || newId('fair-') });
}

// ── ONE SHARED RECORD ───────────────────────────────────────────────────
// Each fair is spread over a few flat keys, with its books and checklist as
// rows that carry an id. The app's shared-settings merge works key by key and
// row by row, so a tick on the phone and a copy count typed on the computer
// both survive when the two devices meet.
export function plansToDoc(plans) {
  const doc = {};
  for (const p of plans) {
    const { id, books, extras, checks, links, counts, sheets, ...info } = p;
    doc[`fair:${id}`] = info;
    doc[`books:${id}`] = Object.keys(books).sort().map((bookId) => ({ id: bookId, ...books[bookId] }));
    doc[`extras:${id}`] = extras;
    doc[`checks:${id}`] = checks;
    doc[`sheets:${id}`] = sheets;
    if (Object.keys(links).length) doc[`links:${id}`] = links;
    if (Object.keys(counts).length) doc[`counts:${id}`] = Object.keys(counts).sort().map((bookId) => ({ id: bookId, ...counts[bookId] }));
  }
  return doc;
}

export function plansFromDoc(doc) {
  if (!doc || typeof doc !== 'object') return [];
  const plans = [];
  for (const [key, info] of Object.entries(doc)) {
    if (!key.startsWith('fair:') || !info || typeof info !== 'object') continue;
    const id = key.slice(5);
    const books = {};
    for (const row of doc[`books:${id}`] || []) if (row?.id) books[row.id] = row;
    const counts = {};
    for (const row of doc[`counts:${id}`] || []) if (row?.id) counts[row.id] = row;
    const plan = normalizePlan({ ...info, id, books, counts, extras: doc[`extras:${id}`], checks: doc[`checks:${id}`], sheets: doc[`sheets:${id}`], links: doc[`links:${id}`] });
    if (plan) plans.push(plan);
  }
  return plans;
}

/** "15 to 17 January 2027". The year is left out when it is the year of `today`; paper always gets it. */
export function fairDates(start, end, today = '') {
  if (!start) return '';
  const say = (d, parts) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', parts);
  const long = { day: 'numeric', month: 'long' };
  const last = end || start;
  const year = last.slice(0, 4) === today.slice(0, 4) ? '' : ` ${last.slice(0, 4)}`;
  if (start === last) return say(start, long) + year;
  return `${say(start, start.slice(0, 7) === last.slice(0, 7) ? { day: 'numeric' } : long)} to ${say(last, long)}${year}`;
}

// ── WHICH FAIR, AND WHEN ────────────────────────────────────────────────
export function fairPhase(plan, today) {
  if (!plan?.start) return { phase: 'undated', days: 0 };
  if (today < plan.start) return { phase: 'before', days: daysBetween(today, plan.start) };
  if (today > plan.end) return { phase: 'after', days: daysBetween(plan.end, today) };
  return { phase: 'during', days: 0, dayNo: daysBetween(plan.start, today) + 1, of: daysBetween(plan.start, plan.end) + 1 };
}

/** The named fair that is on today, or null. */
export function fairOnDay(plans, today) {
  return plans.find((p) => p.name && fairPhase(p, today).phase === 'during') || null;
}

/** What the page opens on: today's fair, else the next, else one just finished, else one with no dates yet. */
export function pickPlan(plans, today, wantedId = '') {
  const wanted = plans.find((p) => p.id === wantedId);
  if (wanted) return wanted;
  const live = fairOnDay(plans, today);
  if (live) return live;
  const next = plans.filter((p) => fairPhase(p, today).phase === 'before').sort((a, b) => a.start.localeCompare(b.start))[0];
  if (next) return next;
  const last = plans.filter((p) => { const s = fairPhase(p, today); return s.phase === 'after' && s.days <= 14; }).sort((a, b) => b.end.localeCompare(a.end))[0];
  return last || plans.find((p) => !p.start && !p.id.startsWith('old-')) || null;
}

/** Coming trips no fair has been set up for yet, soonest first. */
export function tripsToPlan(trips, plans, today) {
  const names = new Set(plans.map((p) => p.name.toLowerCase()));
  const used = new Set(plans.map((p) => p.tripId).filter(Boolean));
  return (Array.isArray(trips) ? trips : [])
    .filter((t) => t?.name && day(t.startDate) && (day(t.endDate) || t.startDate) >= today)
    .filter((t) => !used.has(String(t.id || '')) && !names.has(String(t.name).trim().toLowerCase()))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** Fairs worth copying from: they hold copies, newest first. */
export function plansToCopy(plans, current) {
  return plans.filter((p) => p.id !== current?.id && packTotals(p).copies > 0)
    .sort((a, b) => (b.start || '').localeCompare(a.start || '') || a.name.localeCompare(b.name));
}

/**
 * The same set-up again: books, copies, extras, checklist (unticked), float and
 * sheets. Prices only come along when both fairs charge in the same currency:
 * CA$20 must never turn into €20.
 */
export function copyPlan(plan, from) {
  const samePrices = plan.currency === from.currency;
  const strip = (row) => (samePrices ? { ...row } : { ...row, price: null });
  return normalizePlan({
    ...plan,
    float: samePrices ? from.float : plan.float,
    books: Object.fromEntries(Object.entries(from.books).map(([id, b]) => [id, strip(b)])),
    extras: from.extras.map((x) => ({ ...strip(x), id: newId('x') })),
    checks: from.checks.map((c) => ({ ...c, done: false })),
    sheets: { ...from.sheets },
  });
}

// ── BOOKS ───────────────────────────────────────────────────────────────
export function packTotals(plan) {
  let copyCount = 0;
  let titles = 0;
  for (const row of [...Object.values(plan.books), ...plan.extras]) {
    if (row.qty > 0) { copyCount += row.qty; titles++; }
  }
  return { copies: copyCount, titles };
}

/**
 * The books the sheets list. Copies decide it: a book with none stays home.
 * Before any copies are typed every book is listed, so a sheet can be printed
 * without counting first.
 */
export function goingIds(plan, allIds) {
  const packed = allIds.filter((id) => plan.books[id]?.qty > 0);
  if (packed.length || plan.extras.some((x) => x.qty > 0)) return packed;
  return allIds.slice();
}

/** Copies to suggest, never more than there are. `onHand` null means not counted. */
export function suggestCopies({ sold = null, onHand = null } = {}) {
  const want = sold == null ? NEW_BOOK_COPIES : sold > 0 ? Math.ceil(sold * HEADROOM) : Math.ceil(NEW_BOOK_COPIES / 2);
  return onHand == null ? want : Math.max(0, Math.min(want, Math.floor(onHand)));
}

/** One line per book that needs a second look before the boxes close. */
export function packWarnings(rows) {
  const out = [];
  for (const { title, qty, onHand, sold } of rows) {
    if (onHand != null && qty > onHand) out.push({ kind: 'over', title, text: `${title}: you are packing ${qty} but have ${Math.max(0, onHand)}.` });
    else if (sold > 0 && onHand != null && onHand < sold) out.push({ kind: 'short', title, text: `${title} sold ${sold} last time and only ${Math.max(0, onHand)} ${onHand === 1 ? 'is' : 'are'} left. It may run out.` });
    else if (sold > 0 && !qty) out.push({ kind: 'missing', title, text: `${title} sold ${sold} last time and is not packed.` });
  }
  const order = ['over', 'short', 'missing'];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

// ── WHAT SOLD ───────────────────────────────────────────────────────────
const fairRow = (h) => h && !h.voided && h.chan === 'Book Fair' && DAY.test(h.date || '');

/** Register sales from one day to another: copies per book, money per currency, cash apart. */
export function fairSales(books, from, to) {
  const out = { byBook: {}, copies: 0, given: 0, sales: 0, totals: {}, cash: {} };
  if (!from || !to) return out;
  const days = new Set();
  for (const b of books) for (const h of b.hist || []) if (fairRow(h) && h.date >= from && h.date <= to) days.add(h.date);
  // A day at a time: checkout numbers start over every few minutes, so the
  // same number on two days is two customers.
  for (const d of days) {
    const one = registerSalesForDay(books, d);
    out.copies += one.units;
    out.sales += one.sales.length;
    for (const sale of one.sales) {
      for (const line of sale.lines) out.byBook[line.bookId] = (out.byBook[line.bookId] || 0) + line.qty;
      if (sale.method === 'Comp/Gift') out.given += sale.units;
      for (const [cur, amount] of Object.entries(sale.totals)) {
        out.totals[cur] = roundCents((out.totals[cur] || 0) + amount);
        if (sale.method === 'Cash') out.cash[cur] = roundCents((out.cash[cur] || 0) + amount);
      }
    }
  }
  return out;
}

/**
 * The last fair before `before`: register days no more than two apart belong to
 * one fair. Returns { from, to, byBook, seen } where `seen` holds every book any
 * fair has ever sold, so a book that sold none last time isn't called new.
 */
export function lastFair(books, before) {
  const perDay = new Map();
  const seen = new Set();
  for (const b of books) {
    for (const h of b.hist || []) {
      if (!fairRow(h) || (before && h.date >= before)) continue;
      const qty = Number(h.qty) || 0;
      perDay.set(h.date, (perDay.get(h.date) || 0) + qty);
      if (qty > 0) seen.add(b.id);
    }
  }
  const runs = [];
  for (const d of [...perDay.keys()].sort()) {
    const run = runs[runs.length - 1];
    if (run && daysBetween(run.to, d) <= 2) { run.to = d; run.copies += perDay.get(d); }
    else runs.push({ from: d, to: d, copies: perDay.get(d) });
  }
  const run = runs.filter((r) => r.copies >= FAIR_MIN_COPIES).pop() || runs.pop();
  if (!run) return { from: '', to: '', byBook: {}, seen };
  return { from: run.from, to: run.to, byBook: fairSales(books, run.from, run.to).byBook, seen };
}

/** Copies sold last time: a number (0 for a book that stayed on the table), or null for one no fair has seen. */
export function soldLastTime(last, bookId) {
  return last.byBook[bookId] ?? (last.seen.has(bookId) ? 0 : null);
}

/** What should come home: packed less sold, book by book, biggest pile first. */
export function comeHome(plan, sales, titleOf) {
  const rows = [];
  for (const id of new Set([...Object.keys(plan.books), ...Object.keys(sales.byBook)])) {
    const packed = plan.books[id]?.qty || 0;
    const sold = sales.byBook[id] || 0;
    if (!packed && !sold) continue;
    rows.push({ id, title: titleOf(id), packed, sold, left: Math.max(0, packed - sold), over: Math.max(0, sold - packed) });
  }
  for (const x of plan.extras) if (x.qty) rows.push({ id: x.id, title: x.title, packed: x.qty, sold: null, left: null, over: 0 });
  return rows.sort((a, b) => b.packed - a.packed || a.title.localeCompare(b.title));
}

/**
 * What really came home against what should have. `rows` is comeHome(), `lost`
 * the copies already written off for this fair. A missed sale or a write-off is
 * read back from the records, so once it is saved the gap closes by itself and
 * can't be put right twice; void it and the gap is back.
 */
export function countBack(plan, rows, lost = {}) {
  const out = rows.map((r) => {
    const n = plan.counts[r.id]?.n ?? null;
    if (r.sold == null) return { ...r, lost: 0, n, due: null, gap: 0, why: '' };
    const gone = lost[r.id] || 0;
    const due = r.packed - r.sold - gone;
    const gap = n == null ? 0 : n - due;
    const why = plan.counts[r.id]?.why || '';
    return { ...r, lost: gone, n, due, gap, why: gap && (gap < 0 ? WHY_MISSING : WHY_EXTRA).includes(why) ? why : '' };
  });
  const wanted = out.filter((r) => r.packed);
  const off = out.filter((r) => r.gap);
  return { rows: out, total: wanted.length, counted: wanted.filter((r) => r.n != null).length, off, ready: off.filter((r) => r.why) };
}

// ── FAIRS SAVED THE OLD WAY ─────────────────────────────────────────────
// "Saved fairs" used to live on one device as two halves (tally sheet and code
// sheet). Each becomes a plan with no dates, there to copy from.
export function plansFromPresets(tallies, codes) {
  const byId = new Map();
  for (const st of tallies || []) byId.set(st.id, { st });
  for (const qr of codes || []) byId.set(qr.id, { ...byId.get(qr.id), qr });
  return [...byId.entries()].map(([id, { st, qr }]) => {
    const currency = qr && qr.baseCur !== 'auto' ? qr.baseCur : st?.currencyCode;
    const books = {};
    for (const [bookId, qty] of Object.entries(st?.qtyBrought || {})) if (!st.bookIds.length || st.bookIds.includes(bookId)) books[bookId] = { qty };
    // Prices typed "in each book's own currency" can't be read as one currency.
    if (qr && qr.baseCur !== 'auto') for (const [bookId, p] of Object.entries(qr.overrides || {})) books[bookId] = { ...books[bookId], price: p };
    return newPlan({
      id: `old-${id}`, name: (st || qr).name, currency, books, extras: st?.customBooks,
      sheets: { tallyCols: st?.cols, tallyPrices: st?.includeNotes, codeCols: qr?.cols, codeCurrencies: qr?.currencies, codesOnePage: qr?.fitOnePage },
    });
  });
}
