// Tax Centre › Year end › Author slips: who was paid what, which CRA slip each
// author gets, and what to type in its boxes. The owner says once where each
// author lives. A social insurance number is never asked for or kept here.
// The sums are in src/lib/author-slips.js.
import { BOOKS, states } from '../core/store.js';
import { registerActions } from '../lib/actions.js';
import { PAPER_LIMIT, SLIP_FROM, buildSlips, slipBoxes, slipCsvRows } from '../lib/author-slips.js';
import { toCsv } from '../lib/csv.js';
import { fmtD } from '../lib/dates.js';
import { downloadCsv } from '../lib/download.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { escapeHtml } from '../lib/html.js';
import { authorPayments } from '../lib/income-tax.js';
import { redrawInPlace } from '../lib/redraw-in-place.js';
import { countYear } from '../lib/stock-count.js';
import { isTestBookEntry } from '../lib/test-book.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

const HOMES = [['ca', 'Canada'], ['abroad', 'Another country'], ['none', 'Other, no slip needed']];
const FORM_OPENS = '2027-01-11'; // for 2026 slips
const WEB_FORMS = 'https://canada.ca/filing-info-returns';

let year = 0;
let openId = '';
let saveTimer = null;
let wired = false;

const root = () => document.getElementById('slip-root');
const settings = () => (TAX_CENTER.authorSlips && typeof TAX_CENTER.authorSlips === 'object' ? TAX_CENTER.authorSlips : {});
const cad = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;

function save(patch) {
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return false; }
  TAX_CENTER.authorSlips = { ...settings(), ...patch };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!(await saveTaxCenter())) showToast('That was not saved. Check your connection and try again.', 'err', 6000);
  }, 600);
  return true;
}

/** Everyone paid in one year and the slip each gets. The tax pack uses it too. */
function authorSlips(forYear = year || countYear(today())) {
  const s = settings();
  return buildSlips({
    year: forYear, books: BOOKS, home: s.home || {}, who: s.who || {}, rates: _fxRateCache, skip: isTestBookEntry,
    payments: authorPayments({ books: BOOKS, states, rates: _fxRateCache, skip: isTestBookEntry }),
    expenses: allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => e._scope === 'business' || !isTestBookEntry(e._bookId, BOOKS[e._bookId])),
  });
}

/* ── The questions ── */
function askHtml(r) {
  if (!r.ask.length) return '';
  return `<section class="card yc-card" aria-labelledby="slip-ask"><div><h2 id="slip-ask">Where do they live?</h2><p>It decides which slip they get. You’re only asked once for each author.</p></div>
    <ul class="gst-rows slip-ask">${r.ask.map((p) => `<li><span id="slip-q-${r.people.indexOf(p)}">${escapeHtml(p.name)}<small>${cad(p.cad)} in ${r.year}</small></span><div class="gst-choices" role="group" aria-labelledby="slip-q-${r.people.indexOf(p)}">${HOMES.map(([id, label]) => `<button type="button" data-action="slip.home" data-id="${escapeHtml(p.id)}" data-value="${id}">${label}</button>`).join('')}</div></li>`).join('')}</ul></section>`;
}

const costText = (x) => `<button type="button" data-action="slip.edit" data-scope="${x.e._scope}" data-book="${escapeHtml(x.e._bookId || '')}" data-id="${escapeHtml(String(x.e.id))}">${escapeHtml(x.desc)}<small>${fmtD(x.date)} · ${x.missing ? 'waiting for an exchange rate' : cad(x.cad)}</small></button>`;
function unplacedHtml(r) {
  if (!r.unplaced.length) return '';
  return `<section class="card yc-card" aria-labelledby="slip-un"><div><h2 id="slip-un">Who was this paid to?</h2><p>You logged ${r.unplaced.length === 1 ? 'this' : 'these'} under Artist Royalties, without saying which author.</p></div>
    <ul class="gst-rows slip-ask">${r.unplaced.map((x, i) => `<li>${costText(x)}<select class="slip-who" id="slip-who-${i}" data-key="${escapeHtml(x.key)}" data-on-change="slip.who" aria-label="Author for ${escapeHtml(x.desc)}"><option value="">Pick an author</option>${r.authors.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('')}<option value="none">Other, not one of my authors</option></select></li>`).join('')}</ul></section>`;
}

/* ── The slips ── */
function rowsHtml(p) {
  return `<ul class="gst-rows">${p.rows.map((x) => {
    const small = [fmtD(x.date), x.kept ? `${cad(x.kept)} of it kept against what they owed` : '', x.missing ? 'waiting for an exchange rate' : ''].filter(Boolean).join(' · ');
    return `<li>${x.e ? `${costText(x)}<button type="button" class="btn" data-action="slip.back" data-value="${escapeHtml(x.key)}">Not them</button>` : `<span>${escapeHtml(x.desc)}<small>${small}</small></span><b>${cad(x.cad)}</b>`}</li>`;
  }).join('')}</ul>`;
}

function personHtml(p, i) {
  const open = openId === p.id;
  const why = p.slip !== 'none' ? count(p.rows.length, 'payment') : p.small ? `Under $${SLIP_FROM}` : 'You said no slip is needed';
  const hints = [
    p.several ? 'If this is more than one person, each gets a slip for their own share.' : '',
    p.sameEmail.length ? `Same email as ${escapeHtml(p.sameEmail.join(' and '))}. If they’re one person, send one slip for both amounts.` : '',
  ].filter(Boolean);
  return `<div class="gst-group"><button type="button" data-action="slip.open" data-id="${escapeHtml(p.id)}" aria-expanded="${open}"><span>${escapeHtml(p.name)}<small>${why}</small></span><b>${cad(p.cad)}</b></button>
    ${open ? `${hints.map((h) => `<p class="slip-hint">${h}</p>`).join('')}
      ${p.slip === 'none' ? '' : `<div class="slip-boxes" role="group" aria-label="What to type in each box">${slipBoxes(p, cad).map(([no, name, v]) => `<div class="gst-line"><div><i>${no}</i><span>${name}</span><b>${v}</b></div></div>`).join('')}</div>`}
      ${rowsHtml(p)}
      <div class="gst-how"><label for="slip-home-${i}">Lives in</label><select id="slip-home-${i}" data-id="${escapeHtml(p.id)}" data-on-change="slip.home">${p.home ? '' : '<option value="">Not answered</option>'}${HOMES.map(([id, label]) => `<option value="${id}"${p.home === id ? ' selected' : ''}>${label}</option>`).join('')}</select></div>` : ''}</div>`;
}

function slipCard(r, kind) {
  const list = r[kind];
  if (!list.length) return '';
  const t5 = kind === 't5';
  return `<section class="card yc-card" aria-labelledby="slip-${kind}"><div><h2 id="slip-${kind}">${t5 ? 'T5 slips, for authors in Canada' : 'NR4 slips, for authors abroad'}</h2>
      <p>Due ${fmtD(r.due[kind])}. ${t5 ? 'Ask each author for their full name, address and social insurance number.' : 'Ask each author for their full name and address. No tax is held back on book royalties, but the slip is still needed.'}</p></div>
    <div class="slip-people">${list.map((p) => personHtml(p, r.people.indexOf(p))).join('')}</div>
    ${list.length > PAPER_LIMIT ? `<p>You have more than ${PAPER_LIMIT}, so they have to go in online.</p>` : ''}</section>`;
}

function fileHtml(r) {
  if (!r.t5.length && !r.nr4.length) return '';
  return `<section class="card yc-card slip-go" aria-labelledby="slip-file"><div><h2 id="slip-file">Send them in</h2><p>Tap a name above to see what goes in each box. The CRA’s own form is free${today() < FORM_OPENS ? `, and opens ${fmtD(FORM_OPENS)}` : ''}. It also makes the copy you send the author.</p>${r.t5.length ? '<p>Type a social insurance number only into the CRA’s form. It isn’t kept in this app.</p>' : ''}</div>
    <a class="btn gold" href="${WEB_FORMS}" target="_blank" rel="noopener">Open the CRA’s form</a></section>`;
}

function noneHtml(r) {
  if (!r.none.length && !r.aside.length) return '';
  return `<section class="card yc-card" aria-labelledby="slip-none"><div><h2 id="slip-none">No slip needed</h2></div><div class="slip-people">${r.none.map((p) => personHtml(p, r.people.indexOf(p))).join('')}
    ${r.aside.length ? `<ul class="gst-rows">${r.aside.map((x) => `<li>${costText(x)}<button type="button" class="btn" data-action="slip.back" data-value="${escapeHtml(x.key)}">Change</button></li>`).join('')}</ul>` : ''}</div></section>`;
}

function pageHtml() {
  const r = authorSlips();
  const latest = countYear(today());
  const slips = [r.t5.length ? count(r.t5.length, 'T5 slip') : '', r.nr4.length ? count(r.nr4.length, 'NR4 slip') : ''].filter(Boolean).join(' and ');
  const notes = [
    slips ? `${slips} to send.` : r.people.length && !r.ask.length ? 'No slips to send.' : '',
    r.ask.length ? `${count(r.ask.length, 'author still needs', 'authors still need')} an answer.` : '',
    r.year >= Number(today().slice(0, 4)) ? 'So far. The year isn’t finished yet.' : '',
    r.waiting ? `${count(r.waiting, 'payment is', 'payments are')} waiting for an exchange rate.` : '',
  ].filter(Boolean).join(' ');
  const any = r.people.length || r.unplaced.length || r.aside.length;
  return `<div class="gst-top"><label class="gst-period"><span class="sr-only">Which year</span><select id="slip-year" data-on-change="slip.year">${[latest, latest - 1].map((y) => `<option value="${y}"${y === r.year ? ' selected' : ''}>${y}</option>`).join('')}</select></label>${any ? '<button type="button" class="btn" data-action="slip.excel">Download for Excel</button>' : ''}</div>
    <div class="gst-sum"><span>Paid to authors in ${r.year}</span><strong>${cad(r.total)}</strong>${notes ? `<small>${notes}</small>` : ''}</div>
    ${any ? `${askHtml(r)}${unplacedHtml(r)}${slipCard(r, 't5')}${slipCard(r, 'nr4')}${fileHtml(r)}${noneHtml(r)}` : `<section class="card yc-card"><div><h2>Nobody was paid in ${r.year}</h2><p>When you record a payment to an author on their book’s page, it’s added up here.</p></div></section>`}`;
}

/** Draw the page. */
function renderAuthorSlips({ fresh = false } = {}) {
  const el = root();
  if (!el || isAuthor()) return;
  wire();
  redrawInPlace(el, pageHtml, { fresh });
}
const redraw = () => setTimeout(() => renderAuthorSlips({ fresh: true }), 0); // after the focus has moved on

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'slip.home': (el) => {
      const value = el.dataset.value || el.value;
      if (!value || !save({ home: { ...settings().home, [el.dataset.id]: value } })) return;
      redraw();
    },
    'slip.who': (el) => { if (el.value && save({ who: { ...settings().who, [el.dataset.key]: el.value } })) redraw(); },
    // An empty answer, not a missing one: a saved key that is only left out would come back.
    'slip.back': (el) => { if (save({ who: { ...settings().who, [el.dataset.value]: '' } })) redraw(); },
    'slip.open': (el) => { openId = openId === el.dataset.id ? '' : el.dataset.id; redraw(); },
    'slip.year': (el) => { year = Number(el.value); openId = ''; redraw(); },
    'slip.edit': (el) => { const { scope, book, id } = el.dataset; screens.openEditExpense(scope === 'book' ? 'bookExpense' : 'businessExpense', book || null, id); },
    'slip.excel': () => {
      const r = authorSlips();
      downloadCsv(toCsv(slipCsvRows(r), { bom: true }), `Author_slips_${r.year}.csv`);
      showToast('✓ Author slips downloaded');
    },
  });
}

export { authorSlips, renderAuthorSlips };
