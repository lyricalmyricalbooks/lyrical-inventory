// Tax Centre › Year end › Income tax: the year on the CRA's own lines, with the
// sales, costs and author payments behind each one. The owner can move a kind
// of cost to another line and type the few numbers only they know. It changes
// no sale and no expense. The sums are in src/lib/income-tax.js.
import { BOOKS, states } from '../core/store.js';
import { stockWorthAt } from './stock-count.js';
import { registerActions } from '../lib/actions.js';
import { toCsv } from '../lib/csv.js';
import { fmtD } from '../lib/dates.js';
import { downloadCsv } from '../lib/download.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { salesOf } from '../lib/gst-return.js';
import { escapeHtml } from '../lib/html.js';
import { LEAVE_OUT, authorPayments, buildIncomeReturn, incomeCsvRows, linesFor } from '../lib/income-tax.js';
import { redrawInPlace } from '../lib/redraw-in-place.js';
import { countYear } from '../lib/stock-count.js';
import { isTestBookEntry } from '../lib/test-book.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

const TYPES = [['sole', 'Me, on my own tax return'], ['corp', 'A corporation, on a T2'], ['other', 'Other, such as a partnership']];
const OWN = [
  ['home', 'Home office', 'The part of your rent, heat and internet that’s for the business.'],
  ['car', 'Car', 'Gas, insurance and repairs, for the business share of your driving.'],
  ['equipment', 'Equipment', 'This year’s share of computers, cameras and furniture (CCA).'],
];
const ROWS = 40;

let year = 0;
let openLine = '';
let openCat = '';
let asking = false;
let saveTimer = null;
let wired = false;

const root = () => document.getElementById('inc-root');
const settings = () => (TAX_CENTER.incomeTax && typeof TAX_CENTER.incomeTax === 'object' ? TAX_CENTER.incomeTax : {});
const cad = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;
const yearNow = () => year || countYear(today());

function save(patch) {
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return false; }
  TAX_CENTER.incomeTax = { ...settings(), ...patch };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!(await saveTaxCenter())) showToast('That was not saved. Check your connection and try again.', 'err', 6000);
  }, 600);
  return true;
}

/** The return for one year, from everything the app holds. The tax pack uses it too. */
function incomeReturn(forYear = yearNow()) {
  const records = { books: BOOKS, states, taxCenter: TAX_CENTER, rates: _fxRateCache, skip: isTestBookEntry };
  const s = settings();
  return buildIncomeReturn({
    year: forYear, type: s.type === 'corp' ? 'corp' : 'sole', sales: salesOf(records), payments: authorPayments(records),
    expenses: allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => e._scope === 'business' || !isTestBookEntry(e._bookId, BOOKS[e._bookId])),
    stock: { open: stockWorthAt(forYear - 1).worth, close: stockWorthAt(forYear).worth },
    gst: TAX_CENTER.gst || {}, map: s.map || {}, own: s.own?.[forYear] || {}, rates: _fxRateCache,
  });
}

function questionHtml() {
  return `<section class="card yc-card gst-ask" aria-labelledby="inc-q"><div><h2 id="inc-q">Who files for the business?</h2><p>It decides which form your numbers go on.</p></div>
    <div class="gst-choices" role="group" aria-labelledby="inc-q">${TYPES.map(([id, label]) => `<button type="button" data-action="inc.type" data-value="${id}" aria-pressed="${settings().type === id}">${label}</button>`).join('')}</div></section>`;
}

/* ── What's still missing ── */
function toFinish(r) {
  const y = r.year;
  const item = (text, small, page, label) => `<li><span>${text}<small>${small}</small></span><button type="button" class="btn" data-action="yearEnd.page" data-page="${page}">${label}</button></li>`;
  const [open, close] = [stockWorthAt(y - 1), stockWorthAt(y)];
  const guess = (s) => (s.worth == null ? 'Left at nothing for now.' : `Using the app’s own number for now, ${cad(s.worth)}.`);
  const list = [
    open.saved ? '' : item(`Check your stock on 1 January ${y}`, guess(open), 'stock', 'Check it'),
    close.saved ? '' : item(`Count your stock on 31 December ${y}`, guess(close), 'stock', 'Count it'),
    TAX_CENTER.gst?.registered ? '' : item('Say if you’re registered for GST/HST', 'If you are, that tax comes out of these numbers.', 'gst', 'Answer'),
  ].filter(Boolean);
  if (!list.length) return '';
  return `<section class="card yc-card" aria-labelledby="inc-th"><div><h2 id="inc-th">Before you file</h2></div><ul class="gst-rows inc-todo">${list.join('')}</ul></section>`;
}

/* ── The lines ── */
const more = (n) => (n > ROWS ? `<p class="gst-more">And ${n - ROWS} more in the Excel download.</p>` : '');
const rowText = (x) => `${escapeHtml(x.desc)}<small>${[x.date ? fmtD(x.date) : '', x.num && !x.desc.includes(x.num) ? escapeHtml(String(x.num)) : ''].filter(Boolean).join(' · ')}</small>`;
const rowsHtml = (rows) => `<ul class="gst-rows">${rows.slice(0, ROWS).map((x) => `<li>${x.e ? `<button type="button" data-action="inc.edit" data-scope="${x.e._scope}" data-book="${escapeHtml(x.e._bookId || '')}" data-id="${escapeHtml(String(x.e.id))}">${rowText(x)}</button>` : `<span>${rowText(x)}</span>`}<b>${cad(x.cad)}</b></li>`).join('')}</ul>${more(rows.length)}`;

function catHtml(c, r) {
  const open = openCat === c.cat;
  const id = `inc-map-${c.cat.replace(/[^a-z0-9]/gi, '_')}`;
  return `<div class="gst-group"><button type="button" data-action="inc.cat" data-cat="${escapeHtml(c.cat)}" aria-expanded="${open}"><span>${escapeHtml(c.cat)}<small>${count(c.rows.length, 'payment')}${c.cad !== c.spent ? `, half of ${cad(c.spent)}` : ''}</small></span><b>${cad(c.cad)}</b></button>
    ${open ? `<div class="gst-how"><label for="${id}">Goes on line</label><select id="${id}" data-cat="${escapeHtml(c.cat)}" data-on-change="inc.map">${linesFor(r.type).map(([no, name]) => `<option value="${no}"${c.line === no ? ' selected' : ''}>${no} ${name}</option>`).join('')}<option value="${LEAVE_OUT}"${c.line === LEAVE_OUT ? ' selected' : ''}>Leave it off the return</option></select></div>${rowsHtml(c.rows)}` : ''}</div>`;
}
const costsBehind = (l, r) => `${l.cats.map((c) => catHtml(c, r)).join('')}${l.extra ? `<ul class="gst-rows"><li><span>Typed by you</span><b>${cad(l.extra)}</b></li></ul>` : ''}`;

function lineHtml(no, name, value, behind) {
  const open = !!behind && openLine === no;
  const inner = `<i>${/^\d/.test(no) ? no : ''}</i><span>${name}</span><b>${value == null ? 'Missing' : cad(value)}</b>`;
  return `<div class="gst-line${open ? ' is-open' : ''}">${behind ? `<button type="button" data-action="inc.line" data-line="${no}" aria-expanded="${open}">${inner}</button>` : `<div>${inner}</div>`}${open ? `<div class="gst-behind">${behind()}</div>` : ''}</div>`;
}
const total = (no, name, value) => `<div class="gst-line is-total"><div><i>${no}</i><span>${name}</span><b>${cad(value)}</b></div></div>`;
const part = (title, html) => `<div class="inc-part"><h3>${title}</h3><div class="gst-lines">${html}</div></div>`;

function formHtml(r) {
  const corp = r.type === 'corp';
  const cost = (l) => lineHtml(l.no, l.name, l.cad, () => costsBehind(l, r));
  return `<section class="card yc-card" aria-labelledby="inc-h"><div><h2 id="inc-h">Your ${corp ? 'T2, Schedule 125' : 'T2125'}, line by line</h2><p>Tap a line to see what’s behind it, or to move it.</p></div>
    ${part('Income', `${lineHtml('8000', 'Sales', r.l8000, r.sold.length ? () => rowsHtml(r.sold) : null)}${r.other.length ? lineHtml('8230', 'Other income', r.l8230, () => rowsHtml(r.other)) : ''}${total('8299', 'All income', r.l8299)}`)}
    ${part('Cost of the books you sold', `${lineHtml('8300', 'Stock on 1 January', r.stock.open)}${r.bookCosts.map(cost).join('')}${lineHtml('8500', 'Less stock on 31 December', r.stock.close)}${total('8518', 'Cost of the books you sold', r.l8518)}`)}
    ${part('Expenses', `${r.costs.map(cost).join('') || '<p>No expenses this year.</p>'}${total(corp ? '9367' : '9368', 'All expenses', r.l9368)}`)}
    ${part('Profit or loss', `${lineHtml('8519', 'Left after the cost of books', r.l8519)}${r.home ? `${lineHtml('9369', 'Before home office', r.l9369)}${lineHtml('9945', 'Less home office', r.l9945, () => costsBehind(r.home, r))}` : ''}${total(corp ? '9369' : '9946', r.profit < 0 ? 'Your loss' : 'Your profit', r.profit)}`)}
    ${r.leftOut.length ? part('Left off the return', lineHtml(LEAVE_OUT, 'Not on any line', r.leftOut.reduce((n, c) => n + c.cad, 0), () => r.leftOut.map((c) => catHtml(c, r)).join(''))) : ''}
    <details class="gst-help"><summary>How it’s worked out</summary><p>Books still on your shelf or in shops on 31 December aren’t a cost yet. So your print bills count through the two stock counts, and only the books that left are taken off.</p>
      <p>${corp ? 'Meals are here in full. Half of them is added back on Schedule 1.' : 'Half of what you spent on meals counts.'} Author payments count on the day you paid them, with any money you kept against what they owed.</p>
      <p>Something that lasts for years, such as a laptop, isn’t an office expense. Leave it off and type this year’s share under Equipment.</p></details>
    <div class="yc-acts"><button type="button" class="btn" data-action="inc.excel">Download for Excel</button></div></section>`;
}

function ownHtml(r) {
  const own = settings().own?.[r.year] || {};
  const logged = r.home?.cats.reduce((n, c) => n + c.cad, 0) || 0;
  return `<section class="card yc-card" aria-labelledby="inc-oh"><div><h2 id="inc-oh">Numbers only you know</h2><p>For all of ${r.year}. Leave a box empty if it doesn’t apply.</p></div>
    <div class="inc-own">${OWN.map(([id, name, hint]) => `<label for="inc-own-${id}"><b>${name}</b><small>${hint}${id === 'home' && logged ? ` On top of the ${cad(logged)} already in your expenses.` : ''}</small><input type="number" inputmode="decimal" min="0" step="0.01" class="yc-in" id="inc-own-${id}" data-own="${id}" data-on-change="inc.own" value="${own[id] ? Number(own[id]).toFixed(2) : ''}" placeholder="0.00"></label>`).join('')}</div></section>`;
}

function returnHtml() {
  const r = incomeReturn();
  const latest = countYear(today());
  const notes = [
    r.year >= Number(today().slice(0, 4)) ? 'So far. The year isn’t finished yet.' : '',
    settings().type === 'other' ? 'For the whole business, before it’s shared out.' : '',
    r.waiting ? `${count(r.waiting, 'amount is', 'amounts are')} waiting for an exchange rate.` : '',
    r.homeLater ? `${cad(r.homeLater)} of home office waits for next year, since it can’t make a loss.` : '',
    r.mealsBack ? `Add ${cad(r.mealsBack)} back for meals on Schedule 1.` : '',
  ].filter(Boolean).join(' ');
  return `<div class="gst-top"><label class="gst-period"><span class="sr-only">Which year</span><select id="inc-year" data-on-change="inc.year">${[latest, latest - 1].map((y) => `<option value="${y}"${y === r.year ? ' selected' : ''}>${y}</option>`).join('')}</select></label><button type="button" class="btn" data-action="inc.ask">Change who files</button></div>
    <div class="gst-sum${r.profit < 0 ? ' is-over' : ''}"><span>${r.profit < 0 ? 'Loss' : 'Profit'}, before income tax</span><strong>${cad(Math.abs(r.profit))}</strong><small>${notes || `Line ${r.type === 'corp' ? '9369' : '9946'} of your return.`}</small></div>
    ${toFinish(r)}${formHtml(r)}${ownHtml(r)}`;
}

/** Draw the page. A background repaint leaves it alone while a number is being typed. */
function renderIncomeTax({ fresh = false } = {}) {
  const el = root();
  if (!el || isAuthor()) return;
  wire();
  redrawInPlace(el, () => (asking || !settings().type ? questionHtml() : returnHtml()), { fresh });
}
const redraw = () => setTimeout(() => renderIncomeTax({ fresh: true }), 0); // after the focus has moved on

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'inc.type': (el) => { if (save({ type: el.dataset.value })) { asking = false; redraw(); } },
    'inc.ask': () => { asking = true; redraw(); },
    'inc.year': (el) => { year = Number(el.value); openCat = ''; redraw(); },
    'inc.line': (el) => { openLine = openLine === el.dataset.line ? '' : el.dataset.line; openCat = ''; redraw(); },
    'inc.cat': (el) => { openCat = openCat === el.dataset.cat ? '' : el.dataset.cat; redraw(); },
    'inc.map': (el) => {
      if (!save({ map: { ...settings().map, [el.dataset.cat]: el.value } })) return;
      openLine = el.value;
      showToast(el.value === LEAVE_OUT ? `✓ ${el.dataset.cat} is left off the return` : `✓ ${el.dataset.cat} is on line ${el.value} now`);
      redraw();
    },
    'inc.own': (el) => {
      const n = Number(el.value);
      if (el.validity?.badInput || !(n >= 0)) { showToast('Type an amount, such as 450.', 'err'); return; }
      const own = settings().own || {}, y = yearNow();
      if (save({ own: { ...own, [y]: { ...own[y], [el.dataset.own]: n } } })) redraw();
    },
    'inc.edit': (el) => { const { scope, book, id } = el.dataset; screens.openEditExpense(scope === 'book' ? 'bookExpense' : 'businessExpense', book || null, id); },
    'inc.excel': () => {
      const r = incomeReturn();
      downloadCsv(toCsv(incomeCsvRows(r), { bom: true }), `Income_tax_${r.year}.csv`);
      showToast('✓ Income tax numbers downloaded');
    },
  });
}

export { incomeReturn, renderIncomeTax };
