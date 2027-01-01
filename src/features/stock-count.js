// Tax Centre › Year end: the stock count for the tax return.
//
// Two days, one list each: 1 January (last year's closing stock, worked out
// from dated records for the owner to confirm) and 31 December (counted by
// hand). What is typed is kept as it is typed, one record per book, so a phone
// at the shelf and a laptop at the desk both keep their books. Saving makes a
// dated copy that later sales don't touch. Nothing here changes a book, a sale
// or an expense. The sums are in src/lib/stock-count.js.
import { BOOKS, BOOK_LIST, defaultState, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import { posCadRate } from './pos.js';
import { registerActions } from '../lib/actions.js';
import { toCsv } from '../lib/csv.js';
import { fmtD, fmtLongDate } from '../lib/dates.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { datedCadRate } from '../lib/sale-fx.js';
import {
  changedSince, countCsvRows, countEntry, countTotals, countYear, firstRecordDay, lineWorth, shelfOn, stockOn, unitCostOf, writtenDownFor,
} from '../lib/stock-count.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';

let showing = 'end';          // 'start' = 1 January, 'end' = 31 December
const changing = new Set();   // saved counts opened again, by year
let saveTimer = null;
let drawn = '';
let wired = false;

const root = () => document.getElementById('yc-root');
const cad = (n) => `$${n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const copiesOf = (n) => `${n.toLocaleString('en-CA')} ${n === 1 ? 'copy' : 'copies'}`;
const booksOf = (n) => `${n} ${n === 1 ? 'book' : 'books'}`;
const longDay = (day) => fmtLongDate(new Date(`${day}T12:00:00`), 'en-GB');

/** The two counts of the return being prepared. `year` is the year that ends on `day`. */
function counts() {
  const year = countYear(today());
  return {
    start: { key: 'start', year: year - 1, day: `${year - 1}-12-31`, title: `1 January ${year}`, returnYear: year },
    end: { key: 'end', year, day: `${year}-12-31`, title: `31 December ${year}`, returnYear: year },
  };
}

const entries = () => (Array.isArray(TAX_CENTER.stockCounts) ? TAX_CENTER.stockCounts : []);
const entryFor = (year, bookId) => entries().find((e) => e && e.id === `${year}:${bookId}`) || null;
const savedCount = (year) => (TAX_CENTER.stockCountsSaved || []).find((c) => c && c.id === String(year)) || null;

/** What the app knows about a copy's cost, in CAD, and how it got there. */
function knownCost(book, day) {
  const run = Number(book.maxPrint) || 0;
  const unit = unitCostOf(book, run);
  if (!(unit.cost > 0)) return { cost: null, why: '' };
  // A whole bill with no print run to share it over says nothing about one copy.
  if (unit.copies === 1 && run <= 1 && unit.total > (Number(book.listPrice) || 0) * 2) return { cost: null, why: '' };
  const cur = getBookCurrencyCode(book);
  if (cur === 'CAD') {
    return { cost: roundCents(unit.cost), why: unit.copies > 1 ? `${cad(unit.total)} for ${copiesOf(unit.copies)}` : '' };
  }
  const dated = datedCadRate(cur, day, _fxRateCache);
  const rate = dated.missing ? posCadRate(cur) || 0 : dated.rate;
  if (!(rate > 0)) return { cost: null, why: `${unit.cost.toFixed(2)} ${cur}, no exchange rate yet` };
  return { cost: roundCents(unit.cost * rate), why: `${unit.cost.toFixed(2)} ${cur} at ${rate.toFixed(4)}` };
}

function lineFor(count, book) {
  const s = states[book.id] || defaultState(book);
  const entry = entryFor(count.year, book.id);
  const said = stockOn(s, book, count.day);
  const both = counts();
  const twin = entryFor(count.key === 'end' ? both.start.year : both.end.year, book.id);
  const known = knownCost(book, count.day);
  const typed = entry?.cost ?? twin?.cost ?? null;
  const first = firstRecordDay(s);
  // On 1 January, a book whose first sale came later may not have been printed yet.
  const isNew = count.key === 'start' && first > count.day;
  const stock = isNew ? { shelf: 0, shops: 0, author: 0 } : said;
  const shelf = isNew && entry?.n == null ? 0 : shelfOn(s, book, entry, count.day);
  const cost = typed ?? known.cost;
  const writtenDown = writtenDownFor(TAX_CENTER.businessExpenses, book.id, count.year);
  const line = { id: book.id, title: book.title || 'Untitled', isbn: book.isbn && book.isbn !== '—' ? book.isbn : '', shelf, shops: stock.shops, author: stock.author, counted: entry?.n != null, cost, writtenDown };
  const now = count.key === 'end' ? stockOn(s, book, today()).shelf : stock.shelf;
  return { ...line, ...lineWorth(line, cost, writtenDown), entry, now, why: typed == null ? known.why : 'Typed by you', isNew, first, noRecords: !first };
}

const books = () => BOOK_LIST.filter((b) => b && !isTestBook(b));
const linesFor = (count) => books().map((b) => lineFor(count, b));
/** Stock at the end of `year`, in CAD: the saved count, else what the app works out, else null when it can't. */
function stockWorthAt(year) {
  const kept = savedCount(year);
  if (kept) return { saved: true, worth: kept.worth ?? countTotals(kept.lines || []).worth };
  const count = Object.values(counts()).find((c) => c.year === year);
  return { saved: false, worth: count ? countTotals(linesFor(count)).worth : null };
}
/** The spreadsheet of the stock at the end of `year`: the saved count, else the one being made, else null. */
function stockRowsAt(year) {
  const kept = savedCount(year);
  const count = Object.values(counts()).find((c) => c.year === year);
  if (!kept && !count) return null;
  return countCsvRows({ day: `${year}-12-31`, lines: kept ? kept.lines || [] : linesFor(count).map(recordOf), savedOn: kept ? kept.on : '' });
}
/** Only what belongs in the kept record. */
const recordOf = (l) => ({ id: l.id, title: l.title, isbn: l.isbn, shelf: l.shelf, shops: l.shops, author: l.author, counted: l.counted, cost: l.copies ? l.cost : null, writtenDown: l.copies ? l.writtenDown : 0, copies: l.copies, worth: l.worth });

/** The small line under a title: only what the owner should know about this number. */
function noteFor(count, l) {
  if (count.key === 'start') {
    if (l.isNew) return l.counted ? '' : `First sale or delivery was ${fmtD(l.first)}. Type a number if you already had copies.`;
    return l.noRecords && !l.counted && l.copies ? 'No dated sales to work from. Check this one.' : '';
  }
  const notes = [];
  if (l.counted) {
    const gap = Number(l.entry.n) - Number(l.entry.was);
    if (gap) notes.push(`${Math.abs(gap)} ${gap < 0 ? 'fewer' : 'more'} than the app said on ${fmtD(l.entry.on)}`);
    if (l.shelf !== l.entry.n) notes.push(`${copiesOf(l.shelf)} on ${longDay(count.day)}`);
  } else if (l.shelf !== l.now) notes.push(`${copiesOf(l.shelf)} on ${longDay(count.day)}`);
  if (l.writtenDown && l.copies) notes.push(`Less ${cad(l.writtenDown)} written down`);
  return notes.join('. ');
}

const awayText = (l) => [l.shops ? `${l.shops} in shops` : '', l.author ? `${l.author} with the author` : ''].filter(Boolean).join(', ') || 'None';
const worthText = (l) => (l.worth == null ? 'Needs a cost' : cad(l.worth));

function rowHtml(count, l, locked) {
  const id = escapeHtml(l.id);
  const start = count.key === 'start';
  const cover = coverHtml({ id: l.id, title: l.title, author: BOOKS[l.id]?.author }, BOOK_LIST.findIndex((b) => b.id === l.id));
  const name = escapeHtml(l.title);
  const typed = l.entry?.n ?? '';
  const shelf = locked ? `<b>${l.shelf}</b>${l.counted ? '' : '<small>Not counted by hand</small>'}`
    : `<input type="number" inputmode="numeric" min="0" step="1" class="yc-in" id="yc-n-${id}" data-id="${id}" data-on-change="yearEnd.count" value="${typed}" placeholder="${l.now}" aria-label="${start ? 'Copies on the shelf' : 'Copies you counted'}, ${name}">`;
  const cost = locked ? `<b>${l.cost == null ? '—' : cad(l.cost)}</b>`
    : `<input type="number" inputmode="decimal" min="0" step="0.01" class="yc-in yc-money" id="yc-c-${id}" data-id="${id}" data-on-change="yearEnd.cost" value="${l.cost == null ? '' : l.cost.toFixed(2)}" placeholder="Add" aria-label="Cost of one copy in Canadian dollars, ${name}"><small data-cell="why">${escapeHtml(l.why)}</small>`;
  return `<tr data-row="${id}"${l.worth == null ? ' class="is-missing"' : ''}>
    <td class="yc-title"><div>${cover}<span><strong>${name}</strong><small data-cell="note">${escapeHtml(locked ? '' : noteFor(count, l))}</small></span></div></td>
    <td data-label="${start ? 'On the shelf' : 'You counted'}">${shelf}</td>
    <td data-label="Elsewhere"><span data-cell="away">${awayText(l)}</span></td>
    <td data-label="Cost of one">${cost}</td>
    <td class="yc-worth" data-label="Worth"><b data-cell="worth">${worthText(l)}</b></td></tr>`;
}

function tableHtml(count, lines, locked) {
  const head = `<thead><tr><th>Book</th><th>${count.key === 'start' ? 'On the shelf' : 'You counted'}</th><th>Elsewhere</th><th>Cost of one (CA$)</th><th class="yc-worth">Worth</th></tr></thead>`;
  const has = (l) => l.copies > 0 || l.now > 0 || l.counted || (l.isNew && !locked);
  const [some, none] = [lines.filter(has), lines.filter((l) => !has(l))];
  const body = (rows) => `<table class="yc-table">${head}<tbody>${rows.map((l) => rowHtml(count, l, locked)).join('')}</tbody></table>`;
  return `${some.length ? body(some) : ''}${none.length ? `<details class="yc-none"><summary>${booksOf(none.length)} with no copies</summary>${body(none)}</details>` : ''}`;
}

/** What stands under each day's figure on its tile. */
function tileState(count, saved, totals) {
  if (saved && !changing.has(count.year)) return `Saved ${fmtD(saved.on)}`;
  if (totals.noCost) return `${booksOf(totals.noCost)} ${totals.noCost === 1 ? 'needs' : 'need'} a cost`;
  if (count.key === 'start') return 'Check and save';
  return today() < count.day ? `${totals.counted} counted so far` : 'Not saved yet';
}

const locked = (count) => !!savedCount(count.year) && !changing.has(count.year);
const linesShown = (count, live) => (locked(count) ? savedCount(count.year).lines.map((l) => ({ ...l, now: l.shelf, entry: null, why: '' })) : live);

function tilesHtml(both, shown) {
  return ['start', 'end'].map((key) => {
    const totals = countTotals(shown[key]);
    return `<button type="button" class="yc-tile is-${key}" data-action="yearEnd.show" data-day="${key}" aria-pressed="${showing === key}">
      <span>Stock on ${both[key].title}</span><strong data-total="${key}">${cad(totals.worth)}</strong><small data-state="${key}">${tileState(both[key], savedCount(both[key].year), totals)}</small></button>`;
  }).join('');
}

const footText = (t) => [`${copiesOf(t.shelf)} on the shelf`, t.shops ? `${t.shops} in shops` : '', t.author ? `${t.author} with authors` : ''].filter(Boolean).join(', ');

function introFor(count) {
  if (locked(count)) return `Saved ${fmtD(savedCount(count.year).on)}. Later sales don’t change it.`;
  if (count.key === 'start') return 'Worked out from your dated sales and deliveries. Correct anything that’s wrong, then save it.';
  if (today() < count.day) return `Count now if you like. Sales up to ${longDay(count.day)} are taken off for you, and you can save it from that day.`;
  return `Count what’s on your shelf today. The app works back to ${longDay(count.day)}.`;
}

function changedHtml(count, live) {
  if (!locked(count)) return '';
  const moved = changedSince(savedCount(count.year).lines, live);
  if (!moved.length) return '';
  const some = moved.slice(0, 3).map((m) => `${escapeHtml(m.title)} is now ${m.now}, not ${m.was}`).join('. ');
  return `<p class="yc-moved"><span>Your records before this day have changed since you saved. ${some}${moved.length > 3 ? `, and ${moved.length - 3} more` : ''}.</span></p>`;
}

function actionsHtml(count) {
  const excel = '<button type="button" class="btn" data-action="yearEnd.excel">Download for Excel</button>';
  if (locked(count)) return `${excel}<button type="button" class="btn" data-action="yearEnd.change">Change this count</button>`;
  if (count.key === 'end' && today() < count.day) return excel;
  const back = changing.has(count.year) ? '<button type="button" class="btn" data-action="yearEnd.keep">Go back to the saved count</button>' : '';
  return `${excel}${back}<button type="button" class="btn gold" data-action="yearEnd.save">Save this count</button>`;
}

/** Draw the tab, or only refresh its figures when its list is already there (so typing is never interrupted). */
function renderYearEnd({ fresh = false } = {}) {
  const el = root();
  if (!el || isAuthor()) return;
  wire();
  const both = counts();
  const live = { start: linesFor(both.start), end: linesFor(both.end) };
  const shown = { start: linesShown(both.start, live.start), end: linesShown(both.end, live.end) };
  const count = both[showing];
  const lines = shown[showing];
  const sign = JSON.stringify([showing, count.day, today(), locked(count), savedCount(count.year)?.at, lines.map((l) => [l.id, l.title])]);
  if (!fresh && sign === drawn && el.firstElementChild) return refresh(el, both, shown, live);
  drawn = sign;
  if (!lines.length) {
    draw(el, '<div class="card yc-card"><h2>Your books show here</h2><p>Add a book, and you can count it for your tax return.</p></div>');
    return;
  }
  const t = countTotals(lines);
  draw(el, `
    <div class="yc-tiles" role="group" aria-label="Which day">${tilesHtml(both, shown)}</div>
    <section class="card yc-card" aria-labelledby="yc-h">
      <div class="yc-head"><div><h2 id="yc-h">Stock on ${count.title}</h2><p>${introFor(count)}</p></div></div>
      <div id="yc-moved">${changedHtml(count, live[showing])}</div>
      ${tableHtml(count, lines, locked(count))}
      <div class="yc-foot"><div><strong data-foot="worth">${cad(t.worth)}</strong><span data-foot="copies">${footText(t)}</span></div><div class="yc-acts">${actionsHtml(count)}</div></div>
    </section>`);
}

function refresh(el, both, shown, live) {
  const put = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  for (const key of ['start', 'end']) {
    const t = countTotals(shown[key]);
    put(el.querySelector(`[data-total="${key}"]`), cad(t.worth));
    put(el.querySelector(`[data-state="${key}"]`), tileState(both[key], savedCount(both[key].year), t));
  }
  const count = both[showing];
  const lines = new Map(shown[showing].map((l) => [l.id, l]));
  const isLocked = locked(count);
  el.querySelectorAll('[data-row]').forEach((row) => {
    const l = lines.get(row.dataset.row);
    if (!l) return;
    const cell = (name) => row.querySelector(`[data-cell="${name}"]`);
    row.classList.toggle('is-missing', l.worth == null);
    put(cell('worth'), worthText(l));
    put(cell('away'), awayText(l));
    if (isLocked) return;
    put(cell('note'), noteFor(count, l));
    put(cell('why'), l.why);
    const [n, c] = row.querySelectorAll('input');
    if (n !== document.activeElement) { n.value = l.counted ? String(l.entry.n) : ''; n.placeholder = String(l.now); }
    if (c !== document.activeElement) c.value = l.cost == null ? '' : l.cost.toFixed(2);
  });
  const t = countTotals(shown[showing]);
  put(el.querySelector('[data-foot="worth"]'), cad(t.worth));
  put(el.querySelector('[data-foot="copies"]'), footText(t));
  const moved = el.querySelector('#yc-moved');
  const html = changedHtml(count, live[showing]);
  if (moved && moved.innerHTML !== html) draw(moved, html);
}

/** Keep one book's typed number. An emptied box goes back to the app's own number. */
function keep(count, bookId, patch) {
  const id = `${count.year}:${bookId}`;
  const next = { ...(entryFor(count.year, bookId) || { id }), ...patch };
  const empty = next.n == null && next.cost == null;
  const list = entries().filter((e) => e && e.id !== id);
  TAX_CENTER.stockCounts = empty ? list : [...list, next];
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveTaxCenter, 800);
}

function typeCount(el) {
  const count = counts()[showing];
  const book = BOOKS[el.dataset.id];
  if (!book || locked(count)) return;
  const text = el.value.trim();
  const n = Number(text);
  if ((!text && el.validity?.badInput) || (text && !(Number.isInteger(n) && n >= 0))) {
    showToast('Type a whole number of copies, such as 12.', 'err');
    el.value = '';
    return;
  }
  const s = states[book.id] || defaultState(book);
  if (!text) keep(count, book.id, { n: null, on: undefined, was: undefined, prev: undefined });
  else keep(count, book.id, count.key === 'end' ? countEntry(s, book, n, today()) : { n });
  renderYearEnd();
}

function typeCost(el) {
  const count = counts()[showing];
  const book = BOOKS[el.dataset.id];
  if (!book || locked(count)) return;
  const text = el.value.trim();
  const cost = Number(text);
  if ((!text && el.validity?.badInput) || (text && !(cost >= 0))) {
    showToast('Type what one copy cost to make, such as 9.50.', 'err');
    el.value = '';
    return;
  }
  keep(count, book.id, { cost: text ? roundCents(cost) : null });
  renderYearEnd();
}

async function saveCount() {
  const count = counts()[showing];
  if (locked(count) || (count.key === 'end' && today() < count.day)) return;
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return; }
  const lines = linesFor(count);
  const missing = lines.filter((l) => l.worth == null);
  if (missing.length) {
    showToast(`Add what one copy cost for ${missing.length === 1 ? missing[0].title : booksOf(missing.length)}. Type 0 if you paid nothing.`, 'warn', 6000);
    document.getElementById(`yc-c-${missing[0].id}`)?.focus();
    return;
  }
  const t = countTotals(lines);
  const left = lines.filter((l) => l.copies > 0 && !l.counted).length;
  const ok = await confirmDialog(
    `${cad(t.worth)} for ${copiesOf(t.copies)}.${count.key === 'end' && left ? ` You haven’t counted ${booksOf(left)} by hand, so ${left === 1 ? 'it uses' : 'they use'} the app’s number.` : ''} Later sales won’t change it, and you can open it again.`,
    { title: `Save your stock on ${count.title}?`, okLabel: 'Save this count' },
  );
  if (!ok) return;
  const before = TAX_CENTER.stockCountsSaved;
  const record = { id: String(count.year), day: count.day, on: today(), at: Date.now(), worth: t.worth, copies: t.copies, lines: linesFor(count).map(recordOf) };
  TAX_CENTER.stockCountsSaved = [...(before || []).filter((c) => c && c.id !== record.id), record];
  clearTimeout(saveTimer);
  if (!(await saveTaxCenter())) {
    TAX_CENTER.stockCountsSaved = before || [];
    showToast('Your count was not saved. Check your connection and try again.', 'err', 6000);
    return;
  }
  changing.delete(count.year);
  renderYearEnd({ fresh: true });
  showToast(`✓ Stock on ${count.title} saved`);
}

function downloadCount() {
  const count = counts()[showing];
  const saved = locked(count) ? savedCount(count.year) : null;
  const rows = countCsvRows({ day: count.day, lines: saved ? saved.lines : linesFor(count).map(recordOf), savedOn: saved ? saved.on : '' });
  downloadCsv(toCsv(rows, { bom: true }), `Stock_count_${count.day}.csv`);
  showToast('✓ Stock count downloaded');
}

/** Wired on the first draw, so nothing runs while the file loads. */
function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'yearEnd.show': (el) => {
      showing = el.dataset.day === 'start' ? 'start' : 'end';
      renderYearEnd({ fresh: true });
      root()?.querySelector(`[data-day="${showing}"]`)?.focus();
    },
    'yearEnd.count': typeCount,
    'yearEnd.cost': typeCost,
    'yearEnd.save': saveCount,
    'yearEnd.excel': downloadCount,
    'yearEnd.keep': () => { changing.delete(counts()[showing].year); renderYearEnd({ fresh: true }); },
    'yearEnd.change': () => { changing.add(counts()[showing].year); renderYearEnd({ fresh: true }); },
  });
}

export { renderYearEnd, stockRowsAt, stockWorthAt };
