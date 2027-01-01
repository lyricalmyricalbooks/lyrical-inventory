// The read API the Intelligence panel hands to the model.
//
// Every tool here is a THIN WRAPPER over an aggregation the app already trusts
// — inventoryBreakdown, expenseLedgerTotals, canonicalExpenseCategory, the tax
// centre's own cross-book ledger. None of them recompute the business's money.
// That is deliberate and it is the whole safety argument for this feature: if
// the panel disagreed with the Tax Centre about a figure, the panel would be
// wrong, and nobody would know which. Wrapping the same functions the screens
// use means an answer here and the screen it came from cannot drift apart.
//
// This module is a leaf: it imports only from src/lib, never from main.js or a
// feature. Anything it needs from up there (the cross-book ledger builder, the
// trips rollup, recognised revenue) arrives on `ctx`, injected by
// src/features/intel.js. That is what makes the whole tool surface testable
// against fixtures with no DOM and no Firebase.
//
// Nothing in here writes. proposeCorrection is the closest it comes, and all it
// does is validate that a change is possible and describe it — the publisher
// approves it in the panel, and the panel writes through the app's ordinary
// save path.

import { canonicalExpenseCategory } from './expense-categories.js';
import { findDeductionGaps as scanDeductionGaps } from './deduction-gaps.js';
import { expenseLedgerTotals } from './expense-totals.js';
import { expensesRepaidBySettlement, expensesWithSettlements } from './receipt-storage.js';
import { deriveOnHand, deriveStockBreakdown, inventoryBreakdown } from './inventory.js';
import { calculateBreakEven } from './breakeven.js';
import { IN_PERSON_CHANNELS, channelMixRows } from './channel-mix.js';

// Re-exported so the assistant's event tools keep naming what they count as in person.
export { IN_PERSON_CHANNELS };
import { filterHistoryRows } from './order-history-search.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from './money.js';
import {
  WRITABLE_FIELDS,
  WRITE_TARGETS,
  fieldsForTarget,
  prepareFieldValue,
} from './intel-write-registry.js';

// How many individual rows any one tool may hand back.
//
// Totals are ALWAYS computed over the whole match set and only the row list is
// cut — a truncated total would be a wrong answer about money, delivered with
// no sign that it was wrong. Every capped result says so in `truncated` and
// reports how many rows it matched, so the model can say "of 412 rows" rather
// than quietly describing 200 of them as if they were all of them.
export const MAX_TOOL_ROWS = 200;


// How many changes may be put up for approval at once.
//
// High enough for a real job — ISBNs for a whole catalogue, a year's expenses
// recategorised — and low enough that the approval card stays something a
// person actually reads rather than scrolls past and waves through. A larger
// job comes back as several batches, which is also how it should be reviewed.
export const MAX_EDITS_PER_BATCH = 50;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const lower = (v) => str(v).trim().toLowerCase();

/** ISO dates sort as text, so a plain string compare is a date compare here. */
function inDateRange(date, from, to) {
  const d = str(date);
  if (!d) return !from && !to;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

/**
 * Cut a row list to the cap while reporting the true size.
 *
 * `matched` is the real count and never the length of what came back. Callers
 * pass totals they computed over the FULL set, before this is called.
 */
function capRows(rows) {
  const matched = rows.length;
  return {
    rows: rows.slice(0, MAX_TOOL_ROWS),
    matched,
    returned: Math.min(matched, MAX_TOOL_ROWS),
    truncated: matched > MAX_TOOL_ROWS,
  };
}

/** Sum into a per-currency map without ever converting between currencies. */
function addToCurrency(map, code, fields) {
  const key = normalizeCurrencyCode(code, 'CAD');
  let bucket = map.get(key);
  if (!bucket) { bucket = { code: key, units: 0, revenue: 0, count: 0 }; map.set(key, bucket); }
  for (const [k, v] of Object.entries(fields)) bucket[k] = (bucket[k] || 0) + v;
  bucket.count += 1;
  return bucket;
}

function currencyTotals(map) {
  return [...map.values()]
    // Round the accumulated figure rather than each addition, matching what
    // expenseLedgerTotals does — a few hundred rows of cents must not drift.
    .map(b => ({ ...b, revenue: roundCents(b.revenue) }))
    .sort((a, b) => (b.revenue - a.revenue) || (a.code < b.code ? -1 : 1));
}

/** The books this call is about: one if named, otherwise all of them. */
function selectedBooks(ctx, bookId) {
  const books = ctx.books || {};
  if (bookId && books[bookId]) return [[bookId, books[bookId]]];
  return Object.entries(books);
}

function stateFor(ctx, bookId) {
  return (ctx.states || {})[bookId] || null;
}

// ── SALES ────────────────────────────────────────────────────────────────────

/**
 * Classify a book's sales exactly the way inventoryBreakdown does.
 *
 * This is the one rule in the whole file worth stating twice: a consignment
 * sale is recorded in BOTH places — canonically as a `Sale` row on the store
 * ledger, and mirrored into history carrying `consignmentLink` so the History
 * tab can show it. Counting both double-counts the money. The ledger row is the
 * canonical one (it carries the publisher's actual cut in `amountDue`, after
 * the store's commission), so history mirrors are skipped here, matching
 * activity-feed.js and inventoryBreakdown.
 */
function salesRowsForBook(ctx, bookId, book, args) {
  const s = stateFor(ctx, bookId);
  if (!s) return [];
  const cur = getBookCurrencyCode(book);
  const wantChannel = lower(args.channel);
  const out = [];

  for (const h of (s.hist || [])) {
    if (!h || h.voided) continue;
    if (h.consignmentLink) continue;           // the ledger row below is the real one
    if (h.gratuity && !args.includeGratuities) continue;
    if (!inDateRange(h.date, args.dateFrom, args.dateTo)) continue;
    const chan = str(h.chan) || 'Direct';
    if (wantChannel && lower(chan) !== wantChannel) continue;
    const qty = num(h.qty);
    const price = num(h.price ?? h.unitPrice);
    out.push({
      bookId, book: str(book.title), date: str(h.date), channel: chan,
      kind: h.gratuity ? 'gratuity' : 'direct',
      orderNum: str(h.num), qty,
      unitPrice: h.gratuity ? 0 : price,
      revenue: h.gratuity ? 0 : roundCents(qty * price),
      currency: normalizeCurrencyCode(h.cur, cur),
      notes: str(h.notes),
    });
  }

  for (const e of (s.ledger || [])) {
    if (!e || e.voided || e.type !== 'Sale') continue;
    if (!inDateRange(e.date, args.dateFrom, args.dateTo)) continue;
    if (wantChannel && wantChannel !== 'consignment' && wantChannel !== 'store') continue;
    const qty = num(e.qty);
    out.push({
      bookId, book: str(book.title), date: str(e.date), channel: 'Consignment',
      kind: 'consignment',
      store: str(e.storeName), qty,
      // The publisher's cut after the store's commission, which is what
      // "revenue" means for a consignment sale — not the shelf price.
      revenue: roundCents(num(e.amountDue)),
      unitPrice: qty > 0 ? roundCents(num(e.amountDue) / qty) : 0,
      currency: normalizeCurrencyCode(e.cur, cur),
      paid: str(e.paid) || str(e.status),
      notes: str(e.notes),
    });
  }

  return out;
}

function querySales(args = {}, ctx = {}) {
  let rows = [];
  for (const [bookId, book] of selectedBooks(ctx, args.bookId)) {
    rows = rows.concat(salesRowsForBook(ctx, bookId, book, args));
  }

  if (args.text) {
    // Reuse the History tab's own matcher so "what did I sell at Word on the
    // Street" finds exactly the rows that screen would show for that search.
    rows = filterHistoryRows(
      rows.map(r => ({ ...r, chan: r.channel, num: r.orderNum, price: r.unitPrice })),
      args.text
    ).map(({ chan: _c, num: _n, price: _p, ...rest }) => rest);
  }

  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const byCurrency = new Map();
  const byChannel = new Map();
  const byBook = new Map();
  for (const r of rows) {
    addToCurrency(byCurrency, r.currency, { units: r.qty, revenue: r.revenue });
    const ch = byChannel.get(r.channel) || { channel: r.channel, units: 0, revenue: 0, count: 0, currencies: new Set() };
    ch.units += r.qty; ch.revenue += r.revenue; ch.count += 1; ch.currencies.add(r.currency);
    byChannel.set(r.channel, ch);
    const bk = byBook.get(r.bookId) || { bookId: r.bookId, book: r.book, units: 0, revenue: 0, currency: r.currency };
    bk.units += r.qty; bk.revenue += r.revenue;
    byBook.set(r.bookId, bk);
  }

  const capped = capRows(rows);
  return {
    totalsByCurrency: currencyTotals(byCurrency),
    byChannel: [...byChannel.values()]
      .map(c => ({ ...c, revenue: roundCents(c.revenue), currencies: [...c.currencies] }))
      .sort((a, b) => b.revenue - a.revenue),
    byBook: [...byBook.values()].map(b => ({ ...b, revenue: roundCents(b.revenue) })),
    ...capped,
    note: 'Revenue is reported in each row\'s own currency and never converted. '
      + 'Consignment revenue is the publisher\'s cut after the store commission, not the shelf price. '
      + 'For a single cross-book figure in CAD, use queryLedger instead.',
  };
}

// ── LEDGER ───────────────────────────────────────────────────────────────────

function queryLedger(args = {}, ctx = {}) {
  if (typeof ctx.buildLedger !== 'function') {
    return { error: 'The cross-book ledger is not available in this session.' };
  }
  const year = args.year || 'all';
  const built = ctx.buildLedger(year) || {};
  const all = Array.isArray(built.allLedger) ? built.allLedger : [];

  const wantCat = lower(args.category);
  const wantTrip = lower(args.trip);
  const wantSource = lower(args.sourceType);
  const text = lower(args.text);

  const rows = all.filter(r => {
    if (!r) return false;
    if (!inDateRange(r.date, args.dateFrom, args.dateTo)) return false;
    if (wantSource && lower(r.sourceType) !== wantSource) return false;
    if (wantCat && lower(canonicalExpenseCategory(r.cat, '')) !== lower(canonicalExpenseCategory(args.category, ''))) return false;
    if (wantTrip && lower(r.trip) !== wantTrip) return false;
    if (args.includeVoided !== true && r.voided) return false;
    if (text) {
      const hay = [r.desc, r.cat, r.ref, r.invoiceNum, r.trip, r.type].map(lower).join(' ');
      if (!hay.includes(text)) return false;
    }
    return true;
  });

  // Totals over every matching row, computed before the cap below.
  let income = 0, expenses = 0, rateErrors = 0;
  for (const r of rows) {
    const base = num(r.baseAmount);
    if (r.isIncome) income += base; else expenses += base;
    if (r.hasRateError) rateErrors += 1;
  }

  const slim = rows.map(r => ({
    date: str(r.date), type: str(r.type), desc: str(r.desc),
    category: canonicalExpenseCategory(r.cat, ''), trip: str(r.trip),
    ref: str(r.ref), invoice: str(r.invoiceNum),
    isIncome: !!r.isIncome, sourceType: str(r.sourceType),
    amountCAD: roundCents(num(r.baseAmount)),
    nativeAmount: roundCents(num(r.origAmount)), nativeCurrency: str(r.origCurrency),
    qty: num(r.qty),
    ...(r.hasRateError ? { rateMissing: true } : {}),
  }));

  return {
    scope: { year, dateFrom: args.dateFrom || null, dateTo: args.dateTo || null },
    totals: {
      incomeCAD: roundCents(income),
      expensesCAD: roundCents(expenses),
      netCAD: roundCents(income - expenses),
      rowsWithMissingRate: rateErrors,
    },
    yearTotals: {
      grossSalesCAD: roundCents(num(built.totalGrossSales)),
      operatingExpensesCAD: roundCents(num(built.totalOperatingExpenses)),
    },
    ...capRows(slim),
    note: 'Amounts are the CAD figures stamped on each row when it was written; they are never re-converted. '
      + 'Rows flagged rateMissing had no exchange rate at the time and their CAD figure is unreliable.',
  };
}

// ── EXPENSES ─────────────────────────────────────────────────────────────────

function expenseRow(e, scope, bookId, bookTitle, fallbackCur) {
  const storedCat = str(e.cat);
  const canonical = canonicalExpenseCategory(storedCat, 'Other');
  return {
    id: str(e.id), scope, bookId: bookId || null, book: bookTitle || null,
    date: str(e.date), description: str(e.desc),
    category: canonical,
    ...(storedCat && storedCat !== canonical ? { storedCategory: storedCat } : {}),
    amount: roundCents(num(e.amount)),
    currency: normalizeCurrencyCode(e.currency, fallbackCur),
    ...(e.baseAmount != null ? { amountCAD: roundCents(num(e.baseAmount)) } : {}),
    trip: str(e.trip),
    hasReceipt: !!(e.receipt || e.receiptCloudAt || (Array.isArray(e.receiptFiles) && e.receiptFiles.length)),
    ...(e.fxMissing ? { rateMissing: true } : {}),
    ...(e.amountUnknown ? { amountUnknown: true } : {}),
    ...(e.voided ? { voided: true } : {}),
  };
}

/**
 * Every expense in scope, each paired with the record it came from.
 *
 * The raw record is carried alongside the reported row because two things need
 * it that the reported shape has deliberately dropped: expenseLedgerTotals(),
 * which reads `received`/`pendingAuth`/gratuity flags to work out who is still
 * owed money, and the approval flow, which has to write back to the actual
 * object. Callers report `row` and never leak `raw` into a tool result.
 */
function collectExpenses(ctx, args) {
  const scope = args.scope || 'all';
  const out = [];
  if (scope === 'all' || scope === 'business') {
    const cur = ctx.taxCenter?.settings?.baseCurrency || 'CAD';
    for (const e of (ctx.taxCenter?.businessExpenses || [])) {
      if (e) out.push({ row: expenseRow(e, 'business', null, null, cur), raw: e, bookId: null, bookCode: cur });
    }
  }
  if (scope === 'all' || scope === 'book') {
    for (const [bookId, book] of selectedBooks(ctx, args.bookId)) {
      const s = stateFor(ctx, bookId);
      const cur = getBookCurrencyCode(book);
      // `view` reads an expense a settlement paid back as received; `raw`
      // stays the stored row, which is what a write goes to.
      const view = expensesWithSettlements(s);
      (s?.expenses || []).forEach((e, i) => {
        if (e) out.push({ row: expenseRow(e, 'book', bookId, str(book.title), cur), raw: e, view: view[i], bookId, bookCode: cur });
      });
    }
  }
  return out;
}

function queryExpenses(args = {}, ctx = {}) {
  const wantCat = args.category ? lower(canonicalExpenseCategory(args.category, '')) : '';
  const wantTrip = lower(args.trip);
  const text = lower(args.text);

  const matches = collectExpenses(ctx, args).filter(({ row: r }) => {
    if (r.voided && args.includeVoided !== true) return false;
    if (!inDateRange(r.date, args.dateFrom, args.dateTo)) return false;
    if (wantCat && lower(r.category) !== wantCat) return false;
    if (wantTrip && lower(r.trip) !== wantTrip) return false;
    if (args.missingReceiptOnly && r.hasReceipt) return false;
    if (text && ![r.description, r.category, r.trip, r.book].map(lower).join(' ').includes(text)) return false;
    return true;
  });
  const rows = matches.map(m => m.row);

  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  // Who is still owed money, using the app's own definition of that rather than
  // a second one invented here: expenseLedgerTotals is what the Expenses
  // footer reads, so this figure and that footer cannot disagree. Gifted copies
  // and unapproved author submissions are excluded there, and so they are here.
  const reimbursement = [];
  const rawByBook = new Map();
  for (const m of matches) {
    if (m.row.scope !== 'book') continue;
    const bucket = rawByBook.get(m.bookId) || { bookId: m.bookId, book: m.row.book, code: m.bookCode, raw: [] };
    bucket.raw.push(m.view);
    rawByBook.set(m.bookId, bucket);
  }
  for (const b of rawByBook.values()) {
    for (const t of expenseLedgerTotals(b.raw, b.code)) {
      if (t.outstanding > 0 || t.settled > 0) reimbursement.push({ bookId: b.bookId, book: b.book, ...t });
    }
  }

  const byCurrency = new Map();
  const byCategory = new Map();
  let cadTotal = 0, cadRows = 0;
  for (const r of rows) {
    addToCurrency(byCurrency, r.currency, { revenue: r.amount });
    const c = byCategory.get(r.category) || { category: r.category, total: 0, count: 0, currencies: new Set() };
    // Prefer the stamped CAD figure so a category total is comparable across
    // currencies; fall back to the native amount and say so below.
    c.total += r.amountCAD != null ? r.amountCAD : r.amount;
    c.count += 1; c.currencies.add(r.currency);
    byCategory.set(r.category, c);
    if (r.amountCAD != null) { cadTotal += r.amountCAD; cadRows += 1; }
  }

  return {
    scope: args.scope || 'all',
    totalsByCurrency: currencyTotals(byCurrency).map(({ units: _u, ...rest }) => rest),
    totalCAD: roundCents(cadTotal),
    rowsWithCadFigure: cadRows,
    byCategory: [...byCategory.values()]
      .map(c => ({ ...c, total: roundCents(c.total), currencies: [...c.currencies] }))
      .sort((a, b) => b.total - a.total),
    reimbursement,
    missingReceipts: rows.filter(r => !r.hasReceipt).length,
    ...capRows(rows),
    note: 'Categories are folded onto their canonical names for reporting; storedCategory shows the raw value '
      + 'when it differs. Category totals use each row\'s stamped CAD figure where one exists — '
      + `${cadRows} of ${rows.length} rows have one.`,
  };
}

// ── EVENTS (fairs, markets, trips) ───────────────────────────────────────────
//
// There is no events collection in this app, so "the Toronto fair" has to be
// assembled from three places that were never designed to be joined:
//   1. the trip a business expense was tagged with, plus its declared record
//      (destination, dates) and its budget, if one was set;
//   2. sales made face to face, which are ordinary history rows whose channel
//      is one of IN_PERSON_CHANNELS;
//   3. the trip's name appearing in a sale's notes or order number, which is
//      how a sale gets tied to an event that ran outside the declared dates.
//
// Spend is in CAD because that is what the tax centre stamps. Sales are in each
// book's own currency. Where they agree, a margin is reported; where they do
// not, both figures come back with an explicit note rather than a number that
// silently added two currencies together.

function tripDateRange(bucket) {
  const rec = bucket.record || {};
  let from = str(rec.startDate);
  let to = str(rec.endDate);
  for (const item of (bucket.items || [])) {
    const d = str(item.date);
    if (!d) continue;
    if (!from || d < from) from = d;
    if (!to || d > to) to = d;
  }
  return { from, to };
}

function eventSales(ctx, name, range) {
  const key = lower(name);
  const rows = [];
  for (const [bookId, book] of Object.entries(ctx.books || {})) {
    const s = stateFor(ctx, bookId);
    if (!s) continue;
    const cur = getBookCurrencyCode(book);
    for (const h of (s.hist || [])) {
      if (!h || h.voided || h.gratuity || h.consignmentLink) continue;
      const chan = str(h.chan);
      const inPerson = IN_PERSON_CHANNELS.includes(chan);
      const named = key && (lower(h.notes).includes(key) || lower(h.num).includes(key));
      // Either it happened in person while the event was running, or it names
      // the event outright. A named sale counts even outside the dates: a
      // pre-order taken for a fair is still that fair's.
      const dated = inPerson && range.from && inDateRange(h.date, range.from, range.to);
      if (!dated && !named) continue;
      const qty = num(h.qty);
      const price = num(h.price ?? h.unitPrice);
      rows.push({
        bookId, book: str(book.title), date: str(h.date), channel: chan || 'Direct',
        qty, revenue: roundCents(qty * price),
        currency: normalizeCurrencyCode(h.cur, cur),
        // Date is the stronger evidence, so a sale that both fell inside the
        // event and named it counts as dated. salesMatchedByName exists to
        // flag the LOOSER inferences, and a row with both is not one of them.
        matchedBy: dated ? 'date' : 'name',
      });
    }
  }
  return rows;
}

function queryEvents(args = {}, ctx = {}) {
  const summary = ctx.tripsSummary || {};
  const budgets = ctx.taxCenter?.tripBudgets || {};
  const wantName = lower(args.name);
  const events = [];

  for (const [name, bucket] of Object.entries(summary)) {
    if (wantName && !lower(name).includes(wantName)) continue;
    const range = tripDateRange(bucket || {});
    if (args.year && args.year !== 'all') {
      const stamp = range.from || range.to || str(bucket.latestDate);
      if (!stamp.startsWith(String(args.year))) continue;
    }
    if (args.dateFrom || args.dateTo) {
      // An event overlaps the window if either end of it falls inside.
      const a = range.from || range.to;
      const b = range.to || range.from;
      if (!(inDateRange(a, args.dateFrom, args.dateTo) || inDateRange(b, args.dateFrom, args.dateTo))) continue;
    }

    const spendCAD = roundCents(num(bucket.total));
    const budget = budgets[name] != null ? roundCents(num(budgets[name])) : null;
    const sales = args.includeSales === false ? [] : eventSales(ctx, name, range);

    const byCurrency = new Map();
    for (const r of sales) addToCurrency(byCurrency, r.currency, { units: r.qty, revenue: r.revenue });
    const salesTotals = currencyTotals(byCurrency);
    const onlyCad = salesTotals.length === 1 && salesTotals[0].code === 'CAD';

    const rec = bucket.record || {};
    events.push({
      name,
      destination: str(rec.destination),
      purpose: str(rec.purpose),
      startDate: range.from || null,
      endDate: range.to || null,
      spendCAD,
      expenseCount: num(bucket.count),
      budgetCAD: budget,
      budgetVarianceCAD: budget == null ? null : roundCents(budget - spendCAD),
      spendByCategory: Object.entries(bucket.categories || {})
        .map(([cat, total]) => ({ category: canonicalExpenseCategory(cat, 'Other'), total: roundCents(num(total)) }))
        .sort((a, b) => b.total - a.total),
      salesUnits: sales.reduce((n, r) => n + r.qty, 0),
      salesByCurrency: salesTotals,
      marginCAD: onlyCad ? roundCents(salesTotals[0].revenue - spendCAD) : null,
      marginNote: onlyCad
        ? null
        : (salesTotals.length === 0
          ? 'No sales matched this event, so only its costs are known.'
          : 'Sales spanned more than one currency, so no single margin figure is given — the costs are CAD and the takings are listed per currency.'),
      salesMatchedByName: sales.filter(r => r.matchedBy === 'name').length,
    });
  }

  events.sort((a, b) => str(b.startDate).localeCompare(str(a.startDate)) || b.spendCAD - a.spendCAD);

  return {
    ...capRows(events),
    note: 'Costs come from expenses tagged with the trip and are CAD. Sales are matched either by happening '
      + 'in person inside the event\'s dates, or by naming the event in the order notes.',
  };
}

// ── CATALOG & STOCK ──────────────────────────────────────────────────────────

function queryCatalog(args = {}, ctx = {}) {
  const rows = [];
  for (const [bookId, book] of selectedBooks(ctx, args.bookId)) {
    const s = stateFor(ctx, bookId);
    if (!s) continue;
    const cur = getBookCurrencyCode(book);
    const breakdown = inventoryBreakdown(s, book);
    const stock = deriveStockBreakdown(s, book);
    /** @type {Record<string, any>} */
    const row = {
      bookId, title: str(book.title), author: str(book.author), isbn: str(book.isbn),
      currency: cur,
      listPrice: num(book.listPrice),
      productionCost: num(book.productionCost),
      printRun: num(book.maxPrint),
      lowStockThreshold: num(book.threshold),
      publisherSplitPct: num(book.pubGratuity),
      authorSplitPct: num(book.authorGratuity),
      onHand: deriveOnHand(s, book),
      publisherOnHand: num(stock.publisherOnHand),
      authorHeld: num(stock.authorHeld),
      ...breakdown,
      channelMix: channelMixRows(s.chStats).rows
        .map(r => ({ channel: r.chan, units: r.units, revenue: roundCents(r.revenue), sharePct: Math.round(r.share) })),
    };

    // Break-even is only meaningful once a production cost exists, which is the
    // same condition the dashboard block uses before it will render.
    const cost = num(book.productionCost);
    if (args.includeBreakEven !== false && cost > 0 && typeof ctx.recognizedRevenue === 'function') {
      const be = calculateBreakEven({
        cost, recognizedRev: num(ctx.recognizedRevenue(s)),
        listPrice: num(book.listPrice), sold: num(s.sold), stock: num(s.stock), currency: cur,
      });
      row.breakEven = {
        recovered: !!be.broken,
        percentRecovered: Math.round(num(be.pctBe)),
        stillToRecover: roundCents(num(be.remaining)),
        copiesNeededAtListPrice: num(be.unitsNeededAtList),
        copiesNeededAtAveragePrice: num(be.unitsNeededAtAvg),
      };
    }
    rows.push(row);
  }
  rows.sort((a, b) => str(a.title).localeCompare(str(b.title)));
  return {
    ...capRows(rows),
    note: 'Stock figures are derived from the ledger, not stored, so they always agree with the Catalog screen. '
      + 'Prices are in each book\'s own currency.',
  };
}

// ── ANOMALIES ────────────────────────────────────────────────────────────────
//
// Deliberately NOT a classifier. Everything here is a rule that can be checked
// and shown to be true, so an answer can always point at the row that triggered
// it. The model's job is to explain what turned up, never to decide what counts
// as wrong — a language model guessing at which expenses look miscategorised is
// exactly the failure mode this design is trying to avoid in a financial ledger.

/** Above this, an expense with no receipt attached is worth mentioning. */
const RECEIPT_EXPECTED_ABOVE = 25;

function findAnomalies(args = {}, ctx = {}) {
  const rows = collectExpenses(ctx, { scope: args.scope || 'all' })
    .map(m => m.row)
    .filter(r => !r.voided && inDateRange(r.date, args.dateFrom, args.dateTo));

  const findings = [];
  const add = (kind, severity, row, detail, fix) => findings.push({
    kind, severity, detail,
    expenseId: row.id, scope: row.scope, bookId: row.bookId,
    date: row.date, description: row.description,
    amount: row.amount, currency: row.currency,
    ...(fix ? { suggestedFix: fix } : {}),
  });

  const seen = new Map();
  for (const r of rows) {
    if (r.storedCategory) {
      add('category-alias', 'medium', r,
        `Filed as "${r.storedCategory}", which is another spelling of "${r.category}". `
        + 'Reports fold it correctly, but the stored value is inconsistent.',
        { target: r.scope === 'business' ? 'businessExpense' : 'bookExpense', field: 'category', value: r.category });
    }
    if (r.rateMissing) {
      add('missing-exchange-rate', 'high', r,
        'No exchange rate was recorded, so this row\'s CAD figure cannot be trusted in any total.');
    }
    if (r.amountUnknown) {
      add('amount-unknown', 'high', r, 'The amount was never filled in, so this cost is missing from every total.');
    }
    if (!r.hasReceipt && r.amount > RECEIPT_EXPECTED_ABOVE) {
      add('missing-receipt', 'low', r, `No receipt is attached to a ${r.currency} ${r.amount.toFixed(2)} expense.`);
    }
    // Same day, same money, same words: two entries of one cost is the single
    // most common way a ledger drifts, and it is cheap to spot exactly.
    const key = [r.scope, r.bookId, r.date, r.amount, r.currency, lower(r.description)].join('|');
    if (seen.has(key)) {
      add('possible-duplicate', 'medium', r,
        `Same date, amount and description as another entry (${seen.get(key)}).`);
    } else {
      seen.set(key, r.id || r.description);
    }
  }

  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => (order[a.severity] - order[b.severity]) || str(b.date).localeCompare(str(a.date)));

  // Whatever the app's own to-do list already knows, folded in unchanged so the
  // panel and the To-do tab cannot disagree about what needs attention.
  const signals = (ctx.attentionSignals?.signals || []).map(sig => ({
    group: str(sig.group), status: str(sig.status),
    label: str(sig.label), detail: str(sig.detail),
  }));

  return {
    scanned: rows.length,
    byKind: findings.reduce((acc, f) => { acc[f.kind] = (acc[f.kind] || 0) + 1; return acc; }, {}),
    ...capRows(findings),
    appAttentionSignals: signals.slice(0, 40),
    note: 'Every finding is a checked rule, not a judgement. Where a finding carries a suggestedFix you can '
      + 'stage it with proposeEdits, using the expenseId as the id; the publisher still approves it before '
      + 'anything is written.',
  };
}

// ── PROPOSING CHANGES ────────────────────────────────────────────────────────
//
// This writes NOTHING. It resolves each record, works out what the change would
// actually be, and hands back a description of it. The panel renders that as a
// card the publisher approves, and the write then goes through the app's
// ordinary save path — offline queue, three-way merge and all.
//
// Keeping the write out of here is the whole safety argument. What the model can
// ask for is bounded by intel-write-registry.js: it can change any field listed
// there and nothing else, so a hallucinated property name is a rejected edit
// with a reason rather than a junk key quietly added to a record.
//
// A batch is partially acceptable on purpose. Twelve ISBNs where one has a bad
// check digit should stage the eleven good ones and report the twelfth, because
// the alternative — refusing all twelve — means the publisher does the whole job
// by hand over one typo.

/** Locate the record an edit names, across every family the registry covers. */
function resolveRecord(ctx, target, id, bookId) {
  const wanted = str(id);
  if (!wanted) return null;

  if (target === 'book') {
    const book = (ctx.books || {})[wanted];
    return book ? { record: book, bookId: wanted, label: str(book.title) || wanted } : null;
  }

  if (target === 'businessExpense') {
    const hit = (ctx.taxCenter?.businessExpenses || []).find(e => e && str(e.id) === wanted);
    return hit ? { record: hit, bookId: null, label: str(hit.desc) || `expense ${wanted}` } : null;
  }

  if (target === 'bookExpense' || target === 'store') {
    const list = target === 'store' ? 'stores' : 'expenses';
    for (const [id2, book] of selectedBooks(ctx, bookId)) {
      const hit = (stateFor(ctx, id2)?.[list] || []).find(e => e && str(e.id) === wanted);
      if (hit) {
        return {
          record: hit, bookId: id2,
          label: (target === 'store' ? str(hit.name) : str(hit.desc)) || wanted,
          bookTitle: str(book.title),
        };
      }
    }
    return null;
  }

  if (target === 'tripBudget') {
    // A budget is a value on a map rather than a record, so the trip name is
    // the id and one that has never had a budget is still a valid target.
    const budgets = ctx.taxCenter?.tripBudgets || {};
    const known = Object.prototype.hasOwnProperty.call(budgets, wanted)
      || Object.prototype.hasOwnProperty.call(ctx.tripsSummary || {}, wanted)
      || (ctx.taxCenter?.trips || []).some(t => t && t.name === wanted);
    return known ? { record: budgets, bookId: null, label: wanted, mapKey: wanted } : null;
  }

  return null;
}

/**
 * Changing what an expense cost, or what currency it was in, invalidates the
 * Canadian figure stamped on it when it was written.
 *
 * Leaving a stale one behind is the worst outcome available here: every report
 * reads `baseAmount` in preference to the native amount, so the edit would look
 * applied on the expense screen and change nothing in the totals. Where the rate
 * is still known the figure is recomputed; where the currency itself changed
 * there is no rate to reuse, so it is cleared and flagged, which surfaces the
 * row in findAnomalies until somebody supplies a rate.
 */
function currencySideEffect(record, spec, value) {
  if (spec.key !== 'amount' && spec.key !== 'currency') return null;

  // The expense editor reads origAmount / origCurrency before amount / currency
  // and the ledger shows them as "original", so they have to move with the edit
  // or the next save of that form quietly puts the old figure back.
  const orig = {};
  if (spec.key === 'amount') {
    if (record.origAmount != null) orig.origAmount = value;
    if (record.amountUnknown) orig.amountUnknown = false;
  } else if (record.origCurrency != null) {
    orig.origCurrency = value;
  }
  const hasOrig = Object.keys(orig).length > 0;
  if (record.baseAmount == null) {
    return hasOrig ? { patch: orig, note: 'the original figure shown on the expense form is updated to match' } : null;
  }

  if (spec.key === 'amount') {
    const rate = Number(record.fxRate);
    if (Number.isFinite(rate) && rate > 0) {
      return { patch: { ...orig, baseAmount: roundCents(value * rate) }, note: 'its Canadian figure is recalculated at the rate already recorded' };
    }
    // Book expenses never store a rate, but the rate they were converted at is
    // still implied by the old Canadian and native figures.
    const oldAmount = Number(record.amount);
    const oldBase = Number(record.baseAmount);
    if (oldAmount > 0 && oldBase > 0) {
      return { patch: { ...orig, baseAmount: roundCents(value * (oldBase / oldAmount)) }, note: 'its Canadian figure is recalculated at the same exchange rate as before' };
    }
    const cur = String(record.currency || 'CAD').toUpperCase();
    if (cur === 'CAD') {
      return { patch: { ...orig, baseAmount: roundCents(value) }, note: 'its Canadian figure follows the new amount' };
    }
    return {
      patch: { ...orig, baseAmount: null, fxMissing: true },
      note: 'its Canadian figure is cleared, because no exchange rate is on record — it will show as needing one',
    };
  }
  return {
    patch: { ...orig, baseAmount: null, fxMissing: true },
    note: 'its Canadian figure is cleared, because the old one was for the previous currency — it will show as needing an exchange rate',
  };
}

function proposeEdits(args = {}, ctx = {}) {
  const requested = Array.isArray(args.edits) ? args.edits : [];
  if (!requested.length) {
    return { ok: false, error: 'No changes were given. Each change needs a record, a field and a new value.' };
  }
  if (requested.length > MAX_EDITS_PER_BATCH) {
    return { ok: false, error: `That is ${requested.length} changes at once; ${MAX_EDITS_PER_BATCH} is the most that can be put up for approval in one go.` };
  }

  const items = [];
  const rejected = [];
  const seen = new Set();

  requested.forEach((edit, i) => {
    const at = `change ${i + 1}`;
    const target = str(edit && edit.target);
    if (!WRITE_TARGETS[target]) {
      rejected.push({ at, reason: `"${target}" is not a kind of record this app can change. Use one of: ${Object.keys(WRITE_TARGETS).join(', ')}.` });
      return;
    }
    const found = resolveRecord(ctx, target, edit.id, edit.bookId);
    if (!found) {
      rejected.push({ at, reason: `No ${WRITE_TARGETS[target].label.toLowerCase()} with id "${str(edit.id)}" exists, so nothing can be changed.` });
      return;
    }
    const prepared = prepareFieldValue(target, edit.field, edit.value, ctx);
    if (!prepared.ok) { rejected.push({ at, reason: prepared.error }); return; }

    const { value, spec } = prepared;
    // One field on one record, once per batch. Two edits to the same field
    // would apply in array order and silently discard the first.
    const slot = `${target}|${found.bookId || ''}|${str(edit.id)}|${spec.key || 'value'}`;
    if (seen.has(slot)) {
      rejected.push({ at, reason: `${spec.label} on "${found.label}" is already being changed by an earlier item in this batch.` });
      return;
    }
    seen.add(slot);

    // Paid back by an author settlement: that record is what says so, and
    // marking the row by hand as well would read as a second payment.
    const repaid = target === 'bookExpense' && spec.key === 'received'
      && expensesRepaidBySettlement(stateFor(ctx, found.bookId)?.artistPayouts).get(str(edit.id));
    if (repaid) {
      rejected.push({ at, reason: `"${found.label}" was paid back in the author settlement of ${repaid.date}. Undo that settlement on the book's dashboard to change this.` });
      return;
    }

    const before = spec.key === null ? found.record[found.mapKey] : found.record[spec.key];
    if (String(before ?? '') === String(value ?? '')) {
      rejected.push({ at, reason: `${spec.label} on "${found.label}" is already "${spec.format(value)}", so there is nothing to change.` });
      return;
    }

    const side = (target === 'businessExpense' || target === 'bookExpense')
      ? currencySideEffect(found.record, spec, value)
      : null;

    items.push({
      ref: `e${items.length + 1}`,
      target, id: str(edit.id), bookId: found.bookId, mapKey: found.mapKey || null,
      record: found.label, book: found.bookTitle || null,
      field: spec.key, fieldName: str(edit.field).replace(/^.*\./, ''), fieldLabel: spec.label,
      risk: spec.risk,
      before: before ?? null, beforeText: spec.format(before),
      after: value, afterText: spec.format(value),
      ...(side ? { sideEffect: side.note, sidePatch: side.patch } : {}),
      reason: str(edit.reason),
    });
  });

  if (!items.length) {
    return { ok: false, error: 'None of those changes could be made.', rejected };
  }

  const moneyEdits = items.filter(it => it.risk === 'money');
  const warnings = [];

  // The two shares are what an author is paid out of a sale. Changing one and
  // not the other leaves a split that no longer adds up, and nothing downstream
  // would complain — it would just pay the wrong amount from then on.
  for (const it of items.filter(x => x.target === 'book' && (x.field === 'pubGratuity' || x.field === 'authorGratuity'))) {
    const book = (ctx.books || {})[it.id] || {};
    const other = it.field === 'pubGratuity' ? 'authorGratuity' : 'pubGratuity';
    const pairEdit = items.find(x => x.target === 'book' && x.id === it.id && x.field === other);
    const total = num(it.after) + num(pairEdit ? pairEdit.after : book[other]);
    if (Math.round(total) !== 100) {
      warnings.push(`On "${it.record}" the publisher and author shares would add up to ${Math.round(total)}%, not 100%.`);
    }
  }

  return {
    ok: true,
    batch: {
      summary: str(args.summary),
      items,
      rejected,
      moneyEditCount: moneyEdits.length,
      warnings: [...new Set(warnings)],
    },
    note: 'Nothing has been changed yet. These are shown to the publisher as a list they approve or dismiss, '
      + 'and they can untick any single one before approving.'
      + (rejected.length ? ` ${rejected.length} could not be staged — tell the publisher which and why.` : ''),
  };
}


// ── COSTS WITH NO RECORD ─────────────────────────────────────────────────────

/**
 * Wrap the deduction-gap scan so the panel can be asked "what am I missing?".
 *
 * Same arrangement as findAnomalies: the finding is a checked rule and the
 * model only explains it. The difference is what is being checked — findAnomalies
 * looks at rows that exist and asks whether they are right, this looks at
 * activity that costs money and asks whether the cost is there at all.
 */
function findMissingCosts(args = {}, ctx = {}) {
  const out = scanDeductionGaps({ ...ctx, today: str(args.today) || undefined });
  const rows = out.gaps.map(g => ({
    id: g.id, kind: g.kind, category: g.category,
    title: g.title, detail: g.detail,
    likelyAmount: g.estimate, amountBasis: g.estimateBasis,
    evidence: g.evidence, suggestion: g.prompt,
  }));
  return {
    ...capRows(rows),
    totalLikelyAmount: out.totalEstimate,
    snoozedOrDismissed: out.hidden,
    note: out.note + ' Report these as gaps in the records, never as tax advice, and never say a cost is claimable.',
  };
}

// ── THE TOOL SURFACE HANDED TO THE MODEL ─────────────────────────────────────
//
// Descriptions are written for a reader who knows nothing about this codebase,
// because that is exactly what the model is. Where a field means something
// specific to this business — that consignment revenue is the publisher's cut,
// that an "event" is assembled rather than stored — the description says so,
// since a wrong assumption there produces a confident wrong answer.

// Built from the registry rather than written out here, so the list the model is
// given and the list the code enforces cannot drift apart — a field added to one
// is a field added to both.
const WRITABLE_TARGET_SUMMARY = Object.entries(WRITE_TARGETS)
  .map(([target, meta]) => `- ${target} (${meta.label}): ${fieldsForTarget(target).join(', ')}`)
  .join('\n');

// Which of those change money rather than wording, so the panel can say so.
export const MONEY_FIELDS = Object.entries(WRITABLE_FIELDS)
  .filter(([, spec]) => spec.risk === 'money')
  .map(([name]) => name);

const DATE = { type: 'STRING', description: 'A date as YYYY-MM-DD.' };
const BOOK_ID = { type: 'STRING', description: 'Restrict to one book by its id. Omit for every book.' };

export const INTEL_TOOL_SCHEMAS = [
  {
    name: 'queryLedger',
    description:
      'The single cross-book money ledger in Canadian dollars: sales, shipping income, book expenses, '
      + 'artist payouts and business expenses together. Use this whenever the question is about totals, '
      + 'profit or a comparison across books, because it is the only tool whose figures are all in one currency.',
    parameters: {
      type: 'OBJECT',
      properties: {
        year: { type: 'STRING', description: 'A four-digit year, or "all". Defaults to "all".' },
        dateFrom: DATE, dateTo: DATE, bookId: BOOK_ID,
        sourceType: {
          type: 'STRING',
          description: 'Narrow to one kind of row: sale, shippingIncome, bookExpense, artistPayout or businessExpense.',
        },
        category: { type: 'STRING', description: 'An expense category name.' },
        trip: { type: 'STRING', description: 'The name of a trip or event.' },
        text: { type: 'STRING', description: 'Free text matched against description, category, reference and invoice.' },
        includeVoided: { type: 'BOOLEAN', description: 'Include cancelled rows. Defaults to false.' },
      },
    },
  },
  {
    name: 'querySales',
    description:
      'Individual sales with their channel, quantity and takings, in each book\'s own currency. '
      + 'Use it for "what sold, where, and how much of it" questions. Consignment rows report the '
      + 'publisher\'s cut after the store\'s commission, not the shelf price. Amounts are never converted '
      + 'between currencies here, so do not add different currencies together.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookId: BOOK_ID,
        channel: { type: 'STRING', description: 'One channel, e.g. Website, POS, Fair, Consignment.' },
        dateFrom: DATE, dateTo: DATE,
        text: { type: 'STRING', description: 'Free text matched the way the History screen searches.' },
        includeGratuities: { type: 'BOOLEAN', description: 'Include gifted copies, which earn nothing. Defaults to false.' },
      },
    },
  },
  {
    name: 'queryExpenses',
    description:
      'Costs, either the publisher\'s own business expenses or the ones attached to a book. '
      + 'Returns a per-category breakdown and flags rows with no receipt attached.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING', description: '"business", "book" or "all". Defaults to "all".' },
        bookId: BOOK_ID,
        category: { type: 'STRING', description: 'An expense category name.' },
        trip: { type: 'STRING', description: 'The name of a trip or event.' },
        dateFrom: DATE, dateTo: DATE,
        missingReceiptOnly: { type: 'BOOLEAN', description: 'Only rows with no receipt attached.' },
        text: { type: 'STRING', description: 'Free text matched against description, category and trip.' },
        includeVoided: { type: 'BOOLEAN', description: 'Include cancelled rows. Defaults to false.' },
      },
    },
  },
  {
    name: 'queryEvents',
    description:
      'Fairs, markets and business trips: what each one cost, what was budgeted for it, what sold there, '
      + 'and the margin where both sides are in the same currency. This app does not store events as such — '
      + 'each one is assembled from expenses tagged with the trip and from sales made in person during its '
      + 'dates or naming it in the order notes. Use this for any "how did we do at X" question.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Part of an event name, e.g. "Toronto". Omit for every event.' },
        year: { type: 'STRING', description: 'A four-digit year, or "all".' },
        dateFrom: DATE, dateTo: DATE,
        includeSales: { type: 'BOOLEAN', description: 'Match sales to each event. Defaults to true.' },
      },
    },
  },
  {
    name: 'queryCatalog',
    description:
      'Each book: price, production cost, print run, how many copies are where, the split between '
      + 'publisher and author, the mix of sales by channel, and progress towards covering its production cost.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookId: BOOK_ID,
        includeBreakEven: { type: 'BOOLEAN', description: 'Include break-even progress. Defaults to true.' },
      },
    },
  },
  {
    name: 'findAnomalies',
    description:
      'Checks the expense records against fixed rules and reports what fails: a category stored under an old '
      + 'spelling, a foreign-currency row with no exchange rate, a missing amount, a sizeable expense with no '
      + 'receipt, and entries that look like the same cost recorded twice. These are checked rules, not opinions — '
      + 'report exactly what comes back and do not add findings of your own.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING', description: '"business", "book" or "all". Defaults to "all".' },
        dateFrom: DATE, dateTo: DATE,
      },
    },
  },
  {
    name: 'findMissingCosts',
    description:
      'Find money the business almost certainly spent and never recorded — a table paid for in cash at a fair, '
      + 'postage bought over a counter, a subscription that went out on a month with no entry. It works by looking '
      + 'for activity that costs money and checking whether the matching cost is there: a fair with takings and no '
      + 'expenses did not happen for free.\n\n'
      + 'Every finding is a checked rule about the publisher\'s own records, and every amount is the middle of what '
      + 'THEY have spent on comparable things before — never an industry figure. Report exactly what comes back.\n\n'
      + 'This is not tax advice and must never be presented as any. Do not say a cost is deductible, claimable or '
      + 'worth a refund, and do not estimate tax saved; whether something can be claimed is their accountant\'s call. '
      + 'Say what is missing from the records and what it is likely to have cost.',
    parameters: {
      type: 'OBJECT',
      properties: {
        today: { type: 'STRING', description: 'Treat this date as today, as YYYY-MM-DD. Rarely needed.' },
      },
    },
  },
  {
    name: 'proposeEdits',
    description:
      'Change information in the publisher\'s records — one field, or many at once. This does NOT write '
      + 'anything: each change is checked and then shown to the publisher as a list they approve, dismiss, or '
      + 'untick item by item. Use it whenever they ask you to set, add, correct or fill in information, for '
      + 'example handing you a list of ISBNs to put on their books.\n\n'
      + 'Get the record ids from the read tools first — queryCatalog gives bookId, queryExpenses gives each '
      + 'expense an id. Put every change from one request in a single call so the publisher approves it once.\n\n'
      + 'What can be changed, by kind of record:\n'
      + WRITABLE_TARGET_SUMMARY
      + '\n\nAnything else, including an author\'s email or password, cannot be changed here and never should be — '
      + 'say so plainly if asked. Values are given as text and converted for you, so "CA$1,299.00" is a fine price. '
      + 'An ISBN is checked against its own check digit and a wrong one is refused, so pass it exactly as given to you.',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: {
          type: 'STRING',
          description: 'One short line the publisher reads above the list, e.g. "Add ISBNs to four books".',
        },
        edits: {
          type: 'ARRAY',
          description: 'The changes to stage. Each one names a record, a field and the new value.',
          items: {
            type: 'OBJECT',
            properties: {
              target: { type: 'STRING', description: `The kind of record: ${Object.keys(WRITE_TARGETS).join(', ')}.` },
              id: { type: 'STRING', description: 'The record\'s id — a bookId, an expense id, a shop id, or a trip name for a budget.' },
              bookId: { type: 'STRING', description: 'Which book the expense or shop belongs to. Helps find it faster; optional.' },
              field: { type: 'STRING', description: 'The field to change, named as the read tools name it, e.g. isbn or listPrice.' },
              value: { type: 'STRING', description: 'The new value, as text.' },
              reason: { type: 'STRING', description: 'One short phrase the publisher reads explaining this one change.' },
            },
            required: ['target', 'id', 'field', 'value'],
          },
        },
      },
      required: ['edits'],
    },
  },
];

const HANDLERS = {
  queryLedger, querySales, queryExpenses, queryEvents, queryCatalog, findAnomalies, findMissingCosts,
  proposeEdits,
};

export const INTEL_TOOL_NAMES = Object.keys(HANDLERS);

/**
 * Run one tool by name.
 *
 * A model naming a tool that does not exist, or handing a tool something it
 * cannot use, is an ordinary event rather than a crash: the error comes back as
 * a normal result so the loop can feed it in and let the model correct itself.
 * Throwing here would end the turn with nothing to show for it.
 */
export function runIntelTool(name, args = {}, ctx = {}) {
  const fn = HANDLERS[name];
  if (!fn) {
    return { error: `There is no tool called "${str(name)}". Available: ${INTEL_TOOL_NAMES.join(', ')}.` };
  }
  try {
    return fn(args && typeof args === 'object' ? args : {}, ctx);
  } catch (e) {
    return { error: `${name} could not be answered: ${str(e && e.message) || 'unknown error'}` };
  }
}
