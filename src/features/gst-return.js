// Tax Centre › Year end › GST/HST: the return on the CRA's own lines, with the
// sales and receipts behind each one, and a list of receipts whose tax was
// never written down. A shop that isn't registered sees how near it is to
// having to be. It changes no sale; the only thing it writes on an expense is
// the tax the owner types. The sums are in src/lib/gst-return.js.
import { BOOKS, states } from '../core/store.js';
import { showGstFields } from './tax-entries.js';
import { registerActions } from '../lib/actions.js';
import { toCsv } from '../lib/csv.js';
import { fmtD } from '../lib/dates.js';
import { downloadCsv } from '../lib/download.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { REGISTER_AT, buildReturn, currentPeriod, invoiceTaxOf, periodsFor, returnCsvRows, salesOf, smallSupplier, suggestedGst } from '../lib/gst-return.js';
import { escapeHtml } from '../lib/html.js';
import { redrawInPlace } from '../lib/redraw-in-place.js';
import { typedGst } from '../lib/receipt-gst.js';
import { isTestBookEntry } from '../lib/test-book.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

const OFTEN = [['year', 'Once a year'], ['quarter', 'Every three months'], ['month', 'Every month'], ['other', 'Other dates']];
const HOW = [['in', '5% is in the price'], ['on', '5% was added on top'], ['none', 'No tax was charged'], ['own', 'Other, I’ll type the tax']];
const ROWS = 40;
const FIRST = 6;

let periodId = '';
let openLine = '';
let openGroup = '';
let asking = false;      // the two questions, opened again
let shownMissing = FIRST;
let last = null;         // the receipt filled in a moment ago, for Undo
let saveTimer = null;
let wired = false;

const root = () => document.getElementById('gst-root');
const settings = () => (TAX_CENTER.gst && typeof TAX_CENTER.gst === 'object' ? TAX_CENTER.gst : {});
const cad = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;
const records = () => ({ books: BOOKS, states, taxCenter: TAX_CENTER, rates: _fxRateCache, skip: isTestBookEntry });

function save(patch) {
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return false; }
  TAX_CENTER.gst = { ...settings(), ...patch };
  queueSave();
  return true;
}
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!(await saveTaxCenter())) showToast('That was not saved. Check your connection and try again.', 'err', 6000);
  }, 600);
}

/** The periods to choose from, and the one on screen. */
function periodNow() {
  const s = settings();
  if (s.often === 'other') {
    const year = today().slice(0, 4);
    const from = s.from || `${year}-01-01`, to = s.to || `${year}-12-31`;
    return { list: [], period: { id: `${from}:${to}`, from, to, label: `${fmtD(from)} to ${fmtD(to)}` } };
  }
  const list = periodsFor(s.often, today());
  return { list, period: list.find((p) => p.id === periodId) || currentPeriod(list, today()) };
}

const theReturn = (period = periodNow().period) => buildReturn({ sales: salesOf(records()), invoices: invoiceTaxOf(records()), expenses: allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => e._scope === 'business' || !isTestBookEntry(e._bookId, BOOKS[e._bookId])), period, settings: settings() });

/** Every return that covers `year`, oldest first, or none when the shop isn't registered. The tax pack uses it. */
function gstReturns(year) {
  const s = settings();
  if (s.registered !== 'yes') return [];
  const periods = s.often === 'other' ? [periodNow().period].filter((p) => p.from <= `${year}-12-31` && p.to >= `${year}-01-01`)
    : periodsFor(s.often, `${year}-12-31`).filter((p) => p.from.startsWith(String(year)) && p.from <= today()).reverse();
  return periods.map(theReturn);
}

/* ── The two questions ── */
function questionsHtml() {
  const s = settings();
  const choice = (name, value, label, on) => `<button type="button" data-action="${name}" data-value="${value}" aria-pressed="${on}">${label}</button>`;
  const yes = s.registered === 'yes';
  return `<section class="card yc-card gst-ask" aria-labelledby="gst-q1">
    <div><h2 id="gst-q1">Are you registered for GST/HST?</h2><p>You have a GST/HST number and send the CRA a return.</p></div>
    <div class="gst-choices" role="group" aria-labelledby="gst-q1">${choice('gst.registered', 'yes', 'Yes', yes)}${choice('gst.registered', 'no', 'No', s.registered === 'no')}</div>
    ${yes ? `<div><h2 id="gst-q2">How often do you file?</h2><p>It’s on your last return.</p></div>
    <div class="gst-choices" role="group" aria-labelledby="gst-q2">${OFTEN.map(([id, label]) => choice('gst.often', id, label, s.often === id)).join('')}</div>
    ${s.often ? `<label class="gst-since">Registered during the year? Add the day it started.<input type="date" id="gst-since" data-on-change="gst.since" value="${escapeHtml(s.since || '')}"></label>
    <div class="yc-acts"><button type="button" class="btn gold" data-action="gst.done">Show my return</button></div>` : ''}` : ''}
  </section>`;
}

/* ── What stands behind a line ── */
const more = (n) => (n > ROWS ? `<p class="gst-more">And ${count(n - ROWS, 'more', 'more')} in the Excel download.</p>` : '');

function saleRows(g, key) {
  if (!g.rows.length) return '';
  return `<ul class="gst-rows">${g.rows.slice(0, ROWS).map((r) => `<li><span>${escapeHtml(r.titles.join(', '))}<small>${[r.date ? fmtD(r.date) : 'No date', r.num && !r.titles[0].includes(r.num) ? escapeHtml(String(r.num)) : ''].filter(Boolean).join(' · ')}</small></span><b>${cad(r[key])}</b></li>`).join('')}</ul>${more(g.rows.length)}`;
}

function groupHtml(g, key) {
  const id = `${key}-${g.id}`;
  const open = openGroup === id;
  const pick = key === 'tax' && g.guessed ? `<div class="gst-how"><label for="gst-how-${g.id}">${g.guessed === g.rows.length ? 'How they were priced' : `${count(g.guessed, 'sale has', 'sales have')} no tax written down`}</label>
      <select id="gst-how-${g.id}" data-group="${g.id}" data-on-change="gst.how">${HOW.map(([v, label]) => `<option value="${v}"${g.how === v ? ' selected' : ''}>${label}</option>`).join('')}</select>
      ${g.how === 'own' ? `<input type="number" inputmode="decimal" min="0" step="0.01" id="gst-own-${g.id}" data-group="${g.id}" data-on-change="gst.own" value="${g.own ? g.own.toFixed(2) : ''}" placeholder="0.00" aria-label="Tax on these sales, in dollars">` : ''}</div>` : '';
  return `<div class="gst-group"><button type="button" data-action="gst.group" data-group="${id}" aria-expanded="${open}"><span>${g.name}<small>${g.id === 'invoices' ? count(g.rows.length, 'invoice') : g.id === 'income' ? count(g.rows.length, 'payment') : count(g.rows.length, 'sale')}</small></span><b>${cad(g[key])}</b></button>${pick}${open ? saleRows(g, key) : ''}</div>`;
}

const expenseRef = (e) => `data-scope="${e._scope}" data-book="${escapeHtml(e._bookId || '')}" data-id="${escapeHtml(String(e.id))}"`;

function behind(line, r) {
  if (line === '101') return r.groups.filter((g) => g.net).map((g) => groupHtml(g, 'net')).join('') || '<p>No sales in these dates.</p>';
  if (line === '103') return r.groups.filter((g) => g.tax || g.guessed).map((g) => groupHtml(g, 'tax')).join('') || '<p>No tax collected in these dates.</p>';
  if (!r.claimed.length) return '<p>No receipts with GST or HST on them in these dates.</p>';
  return `<ul class="gst-rows">${r.claimed.slice(0, ROWS).map((c) => `<li><button type="button" data-action="gst.edit" ${expenseRef(c.e)}>${escapeHtml(c.e.desc || 'Expense')}<small>${fmtD(c.e.date)} · ${cad(c.cad)}${c.e._cat === 'Meals & Entertainment' ? ' · half counts for meals' : ''}</small></button><b>${cad(c.claim)}</b></li>`).join('')}</ul>${more(r.claimed.length)}`;
}

function lineHtml(no, name, value, r) {
  const open = openLine === no;
  return `<div class="gst-line${open ? ' is-open' : ''}"><button type="button" data-action="gst.line" data-line="${no}" aria-expanded="${open}"><i>${no}</i><span>${name}</span><b>${cad(value)}</b></button>${open ? `<div class="gst-behind">${behind(no, r)}</div>` : ''}</div>`;
}

/* ── Receipts with no tax filled in ── */
function missingHtml(r) {
  const undo = last ? `<p class="gst-last" role="status"><span>${escapeHtml(last.desc)}: ${last.gst ? `${cad(last.gst)} filled in` : 'no tax'}</span><button type="button" class="btn sm" data-action="gst.undo">Undo</button></p>` : '';
  if (!r.missing.length) return last ? `<section class="card yc-card"><div><h2>Every receipt has its tax</h2></div>${undo}</section>` : '';
  const rows = r.missing.slice(0, shownMissing).map(({ e, cad: paid }) => {
    const key = `${e._scope}-${e._bookId || ''}-${e.id}`.replace(/[^\w-]/g, '_');
    const guess = suggestedGst(paid);
    return `<li ${expenseRef(e)}><button type="button" class="gst-what" data-action="gst.edit" ${expenseRef(e)}>${escapeHtml(e.desc || 'Expense')}<small>${fmtD(e.date)} · ${cad(paid)}</small></button>
      <div class="gst-fill"><input type="number" inputmode="decimal" min="0" step="0.01" class="yc-in" id="gst-m-${key}" data-on-change="gst.fill" placeholder="Tax" aria-label="GST or HST on ${escapeHtml(e.desc || 'this expense')}">
      <button type="button" class="btn" data-action="gst.use" data-gst="${guess}">13% is ${cad(guess)}</button><button type="button" class="btn" data-action="gst.none">No tax</button></div></li>`;
  }).join('');
  const left = r.missing.length - shownMissing;
  return `<section class="card yc-card" aria-labelledby="gst-mh"><div><h2 id="gst-mh">${count(r.missing.length, 'receipt has', 'receipts have')} no tax filled in</h2><p>Type the GST or HST printed on each one and you get it back. Biggest first.</p></div>${undo}
    <ul class="gst-missing">${rows}</ul>${left > 0 ? `<div><button type="button" class="btn" data-action="gst.more">Show ${Math.min(left, 20)} more</button></div>` : ''}</section>`;
}

function returnHtml() {
  const { list, period } = periodNow();
  const r = theReturn();
  const back = r.l109 < 0;
  const dates = list.length
    ? `<label class="gst-period"><span class="sr-only">Which return</span><select id="gst-period" data-on-change="gst.period">${list.map((p) => `<option value="${p.id}"${p.id === period.id ? ' selected' : ''}>${p.label}</option>`).join('')}</select></label>`
    : `<div class="gst-period"><input type="date" id="gst-from" aria-label="First day" data-on-change="gst.dates" value="${period.from}"><span>to</span><input type="date" id="gst-to" aria-label="Last day" data-on-change="gst.dates" value="${period.to}"></div>`;
  const worked = r.groups.reduce((n, g) => n + (g.how === 'in' || g.how === 'on' ? g.guessed : 0), 0);
  const notes = [
    period.to >= today() ? 'So far. This return isn’t finished yet.' : '',
    r.from !== period.from ? `Counted from ${fmtD(r.from)}, when you registered.` : '',
    worked ? `${count(worked, 'sale has', 'sales have')} no tax written down, so it’s worked out at 5%. Check how under line 103.` : '',
    r.noRate ? `${count(r.noRate, 'sale is', 'sales are')} waiting for an exchange rate.` : '',
  ].filter(Boolean).join(' ');
  return `<div class="gst-top">${dates}<button type="button" class="btn" data-action="gst.ask">Change my answers</button></div>
    <div class="gst-sum${back ? ' is-back' : ''}"><span>${back ? 'You get back' : 'To pay'}</span><strong>${cad(Math.abs(r.l109))}</strong><small>${notes || 'What goes on your GST/HST return.'}</small></div>
    <section class="card yc-card" aria-labelledby="gst-h"><div><h2 id="gst-h">Your return, line by line</h2><p>Tap a line to see what’s behind it.</p></div>
      <div class="gst-lines">${lineHtml('101', 'Sales, without tax', r.l101, r)}${lineHtml('103', 'Tax you collected', r.l103, r)}${lineHtml('106', 'Tax you paid', r.l106, r)}
      <div class="gst-line is-total"><div><i>109</i><span>${back ? 'You get back' : 'To pay'}</span><b>${cad(r.l109)}</b></div></div></div>
      <details class="gst-help"><summary>How it’s worked out</summary><p>Readers in Ontario, Nova Scotia, New Brunswick, Newfoundland and Labrador and PEI pay only the 5% on printed books. The shop takes the rest off at the till, so line 103 has the 5% and line 107 stays empty.</p><p>Sales sent or made outside Canada carry no tax. Meals give back half. Tax you paid in another country, PST and QST don’t count.</p><p>These are the regular lines, not the Quick Method.</p></details>
      <div class="yc-acts"><button type="button" class="btn" data-action="gst.excel">Download for Excel</button></div></section>
    ${missingHtml(r)}`;
}

function notRegisteredHtml() {
  const s = smallSupplier(salesOf(records()), today());
  const part = Math.min(100, Math.round((s.total / REGISTER_AT) * 100));
  return `<div class="gst-sum${s.over ? ' is-over' : ''}"><span>Sales in the last four quarters</span><strong>${cad(s.total)}</strong>
      <div class="gst-bar" role="img" aria-label="${part}% of $30,000"><i style="width:${part}%"></i></div>
      <small>${s.over ? 'You went over $30,000, so you have to register for GST/HST.' : `${cad(s.left)} left before you have to register, at $30,000.`}</small></div>
    <section class="card yc-card" aria-labelledby="gst-h"><div><h2 id="gst-h">You don’t file a GST/HST return</h2><p>You have to register once your sales pass $30,000 in one quarter, or in four in a row. Sales abroad count too.</p></div>
      <ul class="gst-rows">${s.quarters.map((q) => `<li><span>${q.label}</span><b>${cad(q.total)}</b></li>`).join('')}</ul>
      <div class="yc-acts"><button type="button" class="btn" data-action="gst.ask">I’m registered now</button></div></section>`;
}

/** Draw the page. A background repaint leaves it alone while a number is being typed. */
function renderGst({ fresh = false } = {}) {
  const el = root();
  if (!el || isAuthor()) return;
  wire();
  const s = settings();
  const ready = s.registered === 'no' || (s.registered === 'yes' && s.often);
  redrawInPlace(el, () => (asking || !ready ? questionsHtml() : s.registered === 'yes' ? returnHtml() : notRegisteredHtml()), { fresh });
}

const redraw = () => setTimeout(() => renderGst({ fresh: true }), 0); // after the focus has moved on

/* ── Filling in one receipt ── */
const ofRow = (el) => (el.closest('[data-scope]') || el).dataset;
function findExpense({ scope, book, id }) {
  const list = scope === 'book' ? states[book]?.expenses : TAX_CENTER.businessExpenses;
  return (list || []).find((e) => e && String(e.id) === id) || null;
}
function writeGst(ref, gst) {
  const e = findExpense(ref);
  if (!e || TAX_CENTER._preview) { showToast('That expense changed somewhere else. Try again in a moment.', 'warn'); return null; }
  const write = () => { if (gst == null) delete e.gst; else e.gst = gst; };
  if (ref.scope === 'book') changeBook(ref.book, 'GST on an expense', write); else { write(); queueSave(); }
  return e;
}
function fill(el, gst) {
  const { scope, book, id } = ofRow(el);
  const ref = { scope, book, id };
  const e = writeGst(ref, gst);
  if (e) last = { ref, gst, desc: e.desc || 'Expense' };
  redraw();
}

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'gst.registered': (el) => {
      if (!save({ registered: el.dataset.value })) return;
      asking = el.dataset.value === 'yes';
      showGstFields(TAX_CENTER);
      redraw();
    },
    'gst.often': (el) => { if (save({ often: el.dataset.value })) { periodId = ''; asking = true; redraw(); } },
    'gst.since': (el) => { save({ since: el.value || '' }); },
    'gst.done': () => { asking = false; redraw(); },
    'gst.ask': () => { asking = true; redraw(); },
    'gst.period': (el) => { periodId = el.value; openGroup = ''; shownMissing = FIRST; last = null; redraw(); },
    'gst.dates': () => {
      const [from, to] = ['gst-from', 'gst-to'].map((id) => document.getElementById(id).value);
      if (!from || !to || from > to) { showToast('The first day has to come before the last day.', 'warn'); return; }
      if (save({ from, to })) redraw();
    },
    'gst.line': (el) => { openLine = openLine === el.dataset.line ? '' : el.dataset.line; openGroup = ''; redraw(); },
    'gst.group': (el) => { openGroup = openGroup === el.dataset.group ? '' : el.dataset.group; redraw(); },
    'gst.how': (el) => { if (save({ how: { ...settings().how, [el.dataset.group]: el.value } })) redraw(); },
    'gst.own': (el) => {
      const n = Number(el.value);
      if (el.validity?.badInput || !(n >= 0)) { showToast('Type an amount, such as 12.50.', 'err'); return; }
      if (save({ own: { ...settings().own, [`${periodNow().period.id}|${el.dataset.group}`]: n } })) redraw();
    },
    'gst.fill': (el) => {
      if (!el.value.trim() && !el.validity?.badInput) return;
      const e = findExpense(ofRow(el));
      const gst = typedGst(el.value, e?.origAmount ?? e?.amount);
      if (gst == null) { showToast('The tax has to be less than what you paid.', 'err'); el.value = ''; return; }
      fill(el, gst);
    },
    'gst.use': (el) => fill(el, Number(el.dataset.gst)),
    'gst.none': (el) => fill(el, 0),
    'gst.undo': () => { if (last && writeGst(last.ref, null)) last = null; redraw(); },
    'gst.more': () => { shownMissing += 20; redraw(); },
    'gst.edit': (el) => { const { scope, book, id } = el.dataset; screens.openEditExpense(scope === 'book' ? 'bookExpense' : 'businessExpense', book || null, id); },
    'gst.excel': () => {
      const r = theReturn();
      downloadCsv(toCsv(returnCsvRows(r), { bom: true }), `GST_HST_return_${r.from}_to_${r.period.to}.csv`);
      showToast('✓ GST/HST return downloaded');
    },
  });
}

export { gstReturns, renderGst };
