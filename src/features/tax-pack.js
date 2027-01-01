// Tax Centre › Year end › Overview: the year's four big numbers, what is still
// missing, and one download with everything in it. It only reads; the one
// thing it saves is the day a pack was downloaded. The sums and the summary
// page are in src/lib/tax-pack.js.
import { BOOKS, states } from '../core/store.js';
import { authorSlips } from './author-slips.js';
import { gstReturns } from './gst-return.js';
import { incomeReturn } from './income-tax.js';
import { collectReceiptFiles, ensureReceiptFolderPermission, receiptsForExport } from './receipts.js';
import { stockRowsAt, stockWorthAt } from './stock-count.js';
import { datesFor, markTaxDone } from './tax-dates.js';
import { tcFilterLedgerByReceiptStorage } from './taxcentre.js';
import { registerActions } from '../lib/actions.js';
import { slipCsvRows } from '../lib/author-slips.js';
import { toCsv } from '../lib/csv.js';
import { fmtD } from '../lib/dates.js';
import { downloadBlob } from '../lib/download.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { returnCsvRows, salesOf } from '../lib/gst-return.js';
import { incomeCsvRows, onlyOnPaper } from '../lib/income-tax.js';
import { expenseMissingReceipt, isLocalReceipt } from '../lib/receipt-storage.js';
import { redrawInPlace } from '../lib/redraw-in-place.js';
import { countYear } from '../lib/stock-count.js';
import { keepUntil, packMissing, summaryHtml, transactionRows } from '../lib/tax-pack.js';
import { dueText } from '../lib/tax-dates.js';
import { isTestBookEntry } from '../lib/test-book.js';
import { createZip, textEntry } from '../lib/zip.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';

let year = 0;
let working = '';
let wired = false;

const root = () => document.getElementById('pack-root');
const cad = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const yearNow = () => year || countYear(today());
const isReal = (bookId) => !bookId || !isTestBookEntry(bookId, BOOKS[bookId]);

/** Everything the year holds, from the four pages. */
function gather(y) {
  const stock = { open: { ...stockWorthAt(y - 1), canCount: !!stockRowsAt(y - 1) }, close: { ...stockWorthAt(y), canCount: !!stockRowsAt(y) } };
  const gst = { registered: TAX_CENTER.gst?.registered || '', returns: gstReturns(y) };
  const income = incomeReturn(y);
  const slips = authorSlips(y);
  const noReceipt = allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => String(e.date || '').startsWith(String(y)) && isReal(e._bookId) && !onlyOnPaper(e) && !String(e.ref || '').startsWith('stripe-') && expenseMissingReceipt(e)).length;
  return { year: y, stock, gst, income, slips, missing: packMissing({ year: y, stock, gst, income, incomeType: TAX_CENTER.incomeTax?.type, slips, noReceipt }) };
}

/* ── The page ── */
function tilesHtml(p) {
  const owed = p.gst.returns.reduce((n, r) => n + r.l109, 0);
  const tile = (page, tone, name, value, small) => `<button type="button" class="yc-tile is-${tone}" data-action="yearEnd.page" data-page="${page}"><span>${name}</span><strong>${value}</strong><small>${small}</small></button>`;
  const slips = p.slips.t5.length + p.slips.nr4.length;
  return `<div class="yc-tiles pack-tiles">
    ${tile('income', 'end', p.income.profit < 0 ? 'Loss' : 'Profit', cad(Math.abs(p.income.profit)), 'Before income tax')}
    ${p.gst.returns.length ? tile('gst', 'end', owed < 0 ? 'GST/HST you get back' : 'GST/HST to pay', cad(Math.abs(owed)), p.gst.returns.length > 1 ? `Over ${p.gst.returns.length} returns` : 'One return') : tile('gst', 'end', 'GST/HST', p.gst.registered === 'no' ? 'None' : '?', p.gst.registered === 'no' ? 'You’re not registered' : 'Are you registered?')}
    ${tile('stock', 'end', `Stock on 31 December`, p.stock.close.worth == null ? '?' : cad(p.stock.close.worth), p.stock.close.saved ? 'Counted and saved' : 'Not counted yet')}
    ${tile('authors', slips || p.slips.ask.length ? 'apricot' : 'end', 'Paid to authors', cad(p.slips.total), slips ? `${slips} ${slips === 1 ? 'slip' : 'slips'} to send` : p.slips.ask.length ? 'Slips not worked out yet' : 'No slips to send')}</div>`;
}

function missingHtml(p) {
  if (!p.missing.length) return '<section class="gst-sum pack-ready"><strong>Everything is in</strong><small>Nothing is missing. Your pack is ready to download.</small></section>';
  const button = (m) => (!m.page ? '' : m.page === 'receipts' ? '<button type="button" class="btn" data-action="pack.receipts">Show them</button>' : `<button type="button" class="btn" data-action="yearEnd.page" data-page="${m.page}">Open</button>`);
  return `<section class="card yc-card" aria-labelledby="pack-m"><div><h2 id="pack-m">Still missing</h2><p>You can download the pack without these. They’ll be listed on its first page.</p></div>
    <ul class="gst-rows inc-todo">${p.missing.map((m) => `<li><span>${m.text}<small>${m.small}</small></span>${button(m)}</li>`).join('')}</ul></section>`;
}

function datesHtml(y) {
  const button = (d) => (d.own ? '' : `<button type="button" class="btn" ${d.done ? 'data-action="pack.undone"' : 'data-action="pack.done"'} data-id="${d.id}" aria-label="${d.done ? 'Undo' : 'Mark as done'}: ${d.name}">${d.done ? 'Undo' : 'Mark as done'}</button>`);
  const line = (d) => `<li><span>${d.name}<small>${d.done ? `✓ Done${d.doneOn ? ` ${fmtD(d.doneOn)}` : ''}` : dueText(d, today())}</small></span>${button(d)}</li>`;
  return `<section class="card yc-card" aria-labelledby="pack-d"><div><h2 id="pack-d">Your dates</h2><p>Each one also shows on Today and in To-do when it’s near.</p></div>
    <ul class="gst-rows inc-todo">${datesFor(y).filter((d) => !d.id.startsWith('ask:')).map(line).join('')}</ul></section>`;
}

function pageHtml() {
  const p = gather(yearNow());
  const latest = countYear(today());
  const had = TAX_CENTER.taxPacks?.[p.year];
  return `<div class="gst-top"><label class="gst-period"><span class="sr-only">Which year</span><select id="pack-year" data-on-change="pack.year">${[latest, latest - 1].map((y) => `<option value="${y}"${y === p.year ? ' selected' : ''}>${y}</option>`).join('')}</select></label></div>
    ${tilesHtml(p)}${missingHtml(p)}${datesHtml(p.year)}
    <section class="card yc-card" aria-labelledby="pack-h"><div><h2 id="pack-h">Your ${p.year} tax pack</h2><p>A summary to print, a spreadsheet for each return, every sale and cost, and your receipts. Keep it until the end of ${keepUntil(p.year)}, in case the CRA asks.</p></div>
      <div class="yc-acts pack-go"><button type="button" class="btn gold" data-action="pack.get"${working ? ' disabled' : ''}>Download the tax pack</button><span id="pack-state" role="status">${working || (had ? `Last downloaded ${fmtD(had)}` : '')}</span></div></section>`;
}

/** Draw the page. */
function renderTaxPack({ fresh = false } = {}) {
  const el = root();
  if (!el || isAuthor()) return;
  wire();
  redrawInPlace(el, pageHtml, { fresh });
}
const redraw = () => setTimeout(() => renderTaxPack({ fresh: true }), 0); // after the focus has moved on
const say = (text) => { working = text; const at = document.getElementById('pack-state'); if (at) at.textContent = text; };

/* ── The download ── */
async function download() {
  if (working) return;
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return; }
  const y = yearNow();
  say('Getting your numbers ready…');
  redraw();
  try {
    const rows = receiptsForExport(y).filter((r) => !r.exp.voided && isReal(r.bookId));
    // Asked first, while the tap still counts as the owner's permission.
    if (rows.some((r) => isLocalReceipt(r.ref))) await ensureReceiptFolderPermission();
    const folder = `Tax pack ${y}`;
    const got = await collectReceiptFiles(rows, (n) => say(`Adding receipt ${n} of ${rows.length}…`), 'Receipts');
    say('Putting it together…');
    const p = gather(y);
    const sheet = (name, list) => textEntry(`${folder}/${name}.csv`, toCsv(list, { bom: true }));
    const sales = salesOf({ books: BOOKS, states, taxCenter: TAX_CENTER, rates: _fxRateCache, skip: isTestBookEntry });
    const stock = [[`1 January ${y}`, stockRowsAt(y - 1)], [`31 December ${y}`, stockRowsAt(y)]].filter(([, list]) => list);
    const files = [
      textEntry(`${folder}/1 Summary.html`, summaryHtml({ ...p, madeOn: today(), receipts: { files: got.files.length, missing: got.missing } })),
      sheet('2 Income tax', incomeCsvRows(p.income)),
      ...p.gst.returns.map((r) => sheet(`3 GST HST ${r.period.from} to ${r.period.to}`, returnCsvRows(r))),
      ...stock.map(([day, list]) => sheet(`4 Stock on ${day}`, list)),
      sheet('5 Author slips', slipCsvRows(p.slips)),
      sheet('6 All transactions', transactionRows({ income: p.income, sales, rates: _fxRateCache, paths: got.paths })),
      ...got.files.map((f) => ({ ...f, name: `${folder}/${f.name}` })),
    ];
    downloadBlob(createZip(files), `Tax_pack_${y}.zip`);
    TAX_CENTER.taxPacks = { ...TAX_CENTER.taxPacks, [y]: today() };
    saveTaxCenter();
    showToast(got.missing ? `✓ Tax pack downloaded. ${got.missing} ${got.missing === 1 ? 'receipt' : 'receipts'} could not be put in, and ${got.missing === 1 ? 'is' : 'are'} marked in the list of transactions.` : '✓ Tax pack downloaded', got.missing ? 'warn' : 'ok', 6000);
  } catch (e) {
    console.error('Tax pack failed', e);
    showToast('The tax pack could not be made. Try again, and if your receipts are very large, use a computer.', 'err', 7000);
  } finally {
    say('');
    redraw();
  }
}

/** Shown at once, and again after the save, in case it had to be put back. */
async function tick(id, done) {
  const saved = markTaxDone(id, done);
  redraw();
  await saved;
  redraw();
}

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'pack.year': (el) => { year = Number(el.value); redraw(); },
    'pack.get': download,
    'pack.done': (el) => tick(el.dataset.id, true),
    'pack.undone': (el) => tick(el.dataset.id, false),
    'pack.receipts': () => tcFilterLedgerByReceiptStorage('missing', true),
  });
}

export { renderTaxPack };
