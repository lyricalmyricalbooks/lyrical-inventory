// Fair set-up: the register's "Fair kit" page. One fair at a time, in four
// steps: which books go in the boxes, what else to bring, what to print, and
// what should come home. The rules are in lib/fair-plan.js, the saving in
// lib/fair-plan-store.js and the paper in fair-kit.js; this file is the screen.
//
// Every tap and keystroke is saved at once. A keystroke never redraws the list
// (a phone would drop its keyboard): it saves, then update() refreshes the
// numbers around the field.
import { moreIconHtml } from '../lib/more-icons.js';
import { states } from '../core/store.js';
import { draw } from '../lib/draw.js';
import { deriveOnHand } from '../lib/inventory.js';
import { registerActions } from '../lib/actions.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { readJson, storageSet } from '../data/device.js';
import {
  CHECK_GROUPS, FAIR_SHEETS, WHY_EXTRA, WHY_MISSING, comeHome, copyPlan, countBack, fairDates, fairPhase, fairSales, goingIds, lastFair, newId, newPlan,
  normalizePlan, packTotals, packWarnings, pickPlan, plansToCopy, soldLastTime, suggestCopies, tripsToPlan,
} from '../lib/fair-plan.js';
import { fairPlans, loadFairPlans, onFairPlans, removeFairPlan, saveFairPlan } from '../lib/fair-plan-store.js';
import { coverHtml } from './bento.js';
import {
  canTakeCode, openPrintWindow, packingListHtml, payCodeCards, payCodesHtml, priceSignHtml, signPrice, tallySheetHtml,
} from './fair-kit.js';
import {
  _getPosDefaultCurrency, convertCurrency, currencyToCode, figuresReady, getPOSCurrencies, isPosOnlyBook, posBooksMap, posFormat, recordRegisterLine, registerBooks, renderPOS,
  repaintAfterSale,
} from './pos.js';
import { today } from '../lib/calendar-day.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';

const OPEN_KEY = 'lm-fair-open';
const SEARCH_OVER = 12;
const STEPS = [['books', 'Books'], ['checks', 'Checklist'], ['print', 'Print'], ['after', 'After the fair']];
const SHEETS = {
  packing: { title: 'Packing list', sub: 'One line per book, with boxes to tick', tone: 'apricot', art: '<path d="M14 24h8v8h-8zM14 44h8v8h-8zM14 64h8v8h-8zM14 84h8v8h-8z" stroke-width="2"/><path d="M30 28h42M30 48h36M30 68h42M30 88h30" stroke-width="3"/>' },
  prices: { title: 'Price sign', sub: 'Large prices for the table', tone: 'mint', art: '<path d="M14 26h38M14 48h32M14 70h40M14 92h28" stroke-width="4"/><path d="M61 26h13M61 48h13M61 70h13M61 92h13" stroke-width="7"/>' },
  codes: { title: 'Pay by phone codes', sub: 'One code per book', tone: 'sky', art: '<path d="M14 18h24v24H14zM48 18h24v24H48zM14 62h24v24H14zM48 62h24v24H48z" stroke-width="3"/><path d="M22 26h8v8h-8zM56 26h8v8h-8zM22 70h8v8h-8zM56 70h8v8h-8z" stroke-width="4"/><path d="M14 50h24M48 50h24M14 95h24M48 95h24" stroke-width="3"/>' },
  tally: { title: 'Tally sheet', sub: 'Count sales by hand if the phone dies', tone: 'lilac', art: '<path d="M12 20h62v76H12zM12 39h62M12 58h62M12 77h62M36 20v76M46 20v76M55 20v76M64 20v76" stroke-width="2"/>' },
};

let activePOSSubTab = 'register';
let step = 'books';
let shownId = '';
let blank = null;       // a fair nobody has typed anything into yet
let asked = false;      // it was asked for, so it stays when other fairs turn up
let editing = false;    // the name and dates form is open
let removing = false;   // the checklist shows its remove buttons
let addingTo = '';      // the checklist group with an open "add" box
let query = '';
let quiet = false;      // this change came from a field that must not be redrawn
let settling = false;   // missing copies are being written to the records
let view = null;        // what the last draw worked out about each book

const root = () => document.getElementById('m-fair-kit');
const showing = () => activePOSSubTab === 'fairkit' && !!root();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const typedNumber = (v) => Number(String(v).replace(',', '.').replace(/[^\d.]/g, ''));

// ── WHICH FAIR ──────────────────────────────────────────────────────────
function openId() {
  const v = readJson(OPEN_KEY, null); return v?.day === today() ? v.id : '';
}
function remember(id) { storageSet(OPEN_KEY, JSON.stringify({ id, day: today() })); }

function current() {
  if (blank && asked) return blank;
  // An empty one drawn because there was nothing yet gives way to a fair that
  // arrives from another device.
  const plan = pickPlan(fairPlans(), today(), openId());
  if (plan) { blank = null; return plan; }
  asked = false;
  return blank ||= newPlan({ currency: _getPosDefaultCurrency() });
}

/** Change the fair on screen and save it. `still` leaves the screen as it is. */
function edit(change, still = false) {
  const plan = structuredClone(current());
  change(plan);
  const next = normalizePlan(plan);
  // Its name and dates are still being filled in: keep that form open.
  if (blank) { editing = true; shownId = next.id; }
  blank = null;
  remember(next.id);
  quiet = still;
  try { saveFairPlan(next); } finally { quiet = false; }
}

function openPlan(plan) {
  blank = null;
  if (fairPlans().some((p) => p.id === plan.id)) remember(plan.id); else { blank = plan; asked = true; }
  editing = false; removing = false; addingTo = ''; query = '';
  render();
}

// ── WHAT WE KNOW ABOUT EACH BOOK ────────────────────────────────────────
function onHand(book) {
  try {
    const state = states[book.id];
    const n = state ? deriveOnHand(state, book) : NaN;
    return Number.isFinite(n) ? Math.max(0, n) : null;
  } catch { return null; }
}

/** The list price in the fair's currency, or null with no exchange rate or no price. */
function listPrice(book, currency) {
  const n = book.listPrice > 0 ? convertCurrency(book.listPrice, currencyToCode(book.currency), currency) : null;
  return n == null ? null : roundCents(n);
}

function look(plan) {
  const sold = registerBooks();
  const last = lastFair(sold, plan.start);
  const sales = fairSales(sold, plan.start, plan.end);
  const books = Object.values(posBooksMap()).map((book, i) => {
    const have = onHand(book);
    return {
      id: book.id, book, i, title: book.title || 'Untitled',
      // Copies this fair already sold were in the boxes too.
      onHand: have == null ? null : have + (sales.byBook[book.id] || 0),
      sold: soldLastTime(last, book.id),
      list: listPrice(book, plan.currency),
    };
  });
  return { last, sales, books };
}

/** What is known about each book for this fair, for the assistant: on hand, sold last time, list price. */
export const bookRows = (plan) => look(plan).books;

const priceOf = (plan, row) => plan.books[row.id]?.price ?? row.list;

function worth(plan) {
  let total = 0;
  for (const row of view.books) total += (plan.books[row.id]?.qty || 0) * (priceOf(plan, row) || 0);
  for (const x of plan.extras) total += x.qty * (x.price || 0);
  return roundCents(total);
}

function going(plan) {
  const ids = new Set(goingIds(plan, view.books.map((b) => b.id)));
  return view.books.filter((b) => ids.has(b.id));
}
/** Titles from outside the catalogue follow the same rule: none packed stays home, unless nothing is counted yet. */
function goingExtras(plan) {
  return packTotals(plan).copies ? plan.extras.filter((x) => x.qty > 0) : plan.extras;
}

const sheetsOn = (plan) => FAIR_SHEETS.filter((s) => !plan.sheets.off.includes(s));

// ── WORDS ───────────────────────────────────────────────────────────────
const dates = (start, end) => fairDates(start, end, today());

function bookNote(row) {
  const history = row.sold == null ? 'New to this fair' : row.sold ? `${row.sold} sold last time` : 'None sold last time';
  return row.onHand == null ? history : `${history}, ${row.onHand} on hand`;
}

function codesNote(plan) {
  if (plan.sheets.off.includes('codes')) return '';
  const without = going(plan).filter((b) => !canTakeCode(b.book, priceOf(plan, b))).map((b) => b.title);
  if (!without.length) return '';
  const names = without.length > 3 ? plural(without.length, 'book') : without.join(', ');
  return `${names} won't get a code: no payment link and no card account connected here.`;
}

const words = {
  books: (p) => plural(packTotals(p).copies, 'copy', 'copies'),
  checks: (p) => `${p.checks.filter((c) => c.done).length} of ${p.checks.length} ready`,
  print: (p) => plural(sheetsOn(p).length, 'sheet'),
  after: (p) => {
    if (fairPhase(p, today()).phase === 'before') return 'Count back';
    const t = canCount(p) ? tally(p) : null;
    return t?.counted ? `${t.counted} of ${t.total} counted` : `${view.sales.copies} sold`;
  },
  packed: (p) => String(packTotals(p).copies),
  packedOf: (p) => { const t = packTotals(p); return t.copies ? `${t.copies === 1 ? 'copy' : 'copies'} of ${plural(t.titles, 'title')} to pack` : 'copies to pack'; },
  worth: (p) => { const n = worth(p); return n ? `Worth ${signPrice(n, p.currency)} at the door if everything sells.` : 'Type how many of each book you are bringing, or let the app suggest it.'; },
  ready: (p) => String(p.checks.filter((c) => c.done).length),
  printing: (p) => { const n = sheetsOn(p).length; return n ? `Print ${plural(n, 'sheet')}` : 'Pick a sheet to print'; },
};

function warningsHtml(plan) {
  const over = fairPhase(plan, today()).phase === 'after' || !packTotals(plan).copies;
  const list = over ? [] : packWarnings(view.books.map((b) => ({ ...b, qty: plan.books[b.id]?.qty || 0 })));
  if (!list.length) return `<p>${packTotals(plan).copies ? 'Nothing. Every count fits what you have.' : 'Counts that look wrong will show here.'}</p>`;
  const rest = list.length - 4;
  return `<ul>${list.slice(0, 4).map((w) => `<li class="is-${w.kind}">${escapeHtml(w.text)}</li>`).join('')}</ul>${rest > 0 ? `<p>And ${plural(rest, 'more book')}.</p>` : ''}`;
}

// ── DRAWING ─────────────────────────────────────────────────────────────
const say = (key, plan) => `<span data-say="${key}">${escapeHtml(words[key](plan))}</span>`;
const field = (id, label, input) => `<div class="fs-field"><label for="${id}">${label}</label>${input}</div>`;

function currencyOptions(plan) {
  const codes = [...new Set([...getPOSCurrencies(), 'GBP', plan.currency])];
  return codes.map((c) => `<option value="${c}"${c === plan.currency ? ' selected' : ''}>${c}</option>`).join('');
}

function formHtml(plan, fresh) {
  const trips = fresh && !isAuthor() ? tripsToPlan(TAX_CENTER.trips, fairPlans(), today()).slice(0, 3) : [];
  return `<section class="fs-fair is-form" aria-label="Fair details">
    <h2>${fresh ? 'Which fair are you getting ready for?' : 'Fair details'}</h2>
    ${trips.length ? `<div class="fs-trips"><span>From your trips</span>${trips.map((t) => `<button type="button" class="btn" data-action="fair.trip" data-id="${escapeHtml(t.id)}">${escapeHtml(t.name)}<small>${dates(t.startDate, t.endDate || t.startDate)}</small></button>`).join('')}</div>` : ''}
    <div class="fs-fields">
      ${field('fs-name', 'Name of the fair', `<input type="text" id="fs-name" maxlength="80" autocomplete="off" placeholder="Toronto Art Book Fair" value="${escapeHtml(plan.name)}" data-on-input="fair.name">`)}
      ${field('fs-start', 'First day', `<input type="date" id="fs-start" value="${plan.start}" data-on-change="fair.dates">`)}
      ${field('fs-end', 'Last day', `<input type="date" id="fs-end" value="${plan.end}"${plan.start ? ` min="${plan.start}"` : ''} data-on-change="fair.dates">`)}
      ${field('fs-currency', 'Prices in', `<select id="fs-currency" data-on-change="fair.currency">${currencyOptions(plan)}</select>`)}
    </div>
    <div class="fs-fair-acts">${fresh && fairPlans().some((p) => !p.id.startsWith('old-')) ? '<button type="button" class="btn" data-action="fair.cancel">Cancel</button>' : ''}<button type="button" class="btn gold" data-action="fair.done">${fresh ? 'Set up this fair' : 'Done'}</button></div>
  </section>`;
}

function countdownHtml(plan) {
  const at = fairPhase(plan, today());
  if (at.phase === 'before') return `<b>${at.days}</b> ${at.days === 1 ? 'day' : 'days'} to go`;
  if (at.phase === 'during') return at.of > 1 ? `Day <b>${at.dayNo}</b> of ${at.of}` : '<b>Today</b>';
  if (at.phase === 'after') return at.days === 1 ? 'Ended yesterday' : `Ended ${at.days} days ago`;
  return '';
}

function moreMenuHtml(plan) {
  const others = fairPlans().filter((p) => p.id !== plan.id && !p.id.startsWith('old-')).sort((a, b) => (b.start || '9').localeCompare(a.start || '9')).slice(0, 6);
  const trips = isAuthor() ? [] : tripsToPlan(TAX_CENTER.trips, fairPlans(), today()).slice(0, 3);
  const item = (action, label, id = '', icon = 'pencil') => `<button type="button" class="cl-menu-item" data-action="${action}"${id ? ` data-id="${escapeHtml(id)}"` : ''}>${moreIconHtml(icon)}${escapeHtml(label)}</button>`;
  return `<button type="button" class="btn" popovertarget="fs-more">More</button><div id="fs-more" class="cl-menu" popover>
    ${item('fair.details', 'Change name or dates')}${trips.map((t) => item('fair.trip', `Set up ${t.name}`, t.id, 'plane')).join('')}${item('fair.new', 'Set up another fair', '', 'plus')}
    ${others.map((p) => item('fair.open', `Open ${p.name || 'fair without a name'}`, p.id, 'folder')).join('')}${item('fair.delete', 'Delete this set-up', '', 'trash')}</div>`;
}

function copyHtml(plan) {
  const from = plansToCopy(fairPlans(), plan).slice(0, 8);
  if (!from.length || fairPhase(plan, today()).phase === 'after') return '';
  if (from.length === 1) return `<button type="button" class="btn" data-action="fair.copy" data-id="${escapeHtml(from[0].id)}">Same as ${escapeHtml(from[0].name || 'last time')}</button>`;
  return `<button type="button" class="btn" popovertarget="fs-copy">Same as last time</button><div id="fs-copy" class="cl-menu" popover>${from.map((p) => `<button type="button" class="cl-menu-item" data-action="fair.copy" data-id="${escapeHtml(p.id)}"><span>${escapeHtml(p.name || 'Fair without a name')}<small>${plural(packTotals(p).copies, 'copy', 'copies')}${p.start ? `, ${dates(p.start, p.end)}` : ''}</small></span></button>`).join('')}</div>`;
}

function fairHtml(plan) {
  const count = countdownHtml(plan);
  return `<section class="fs-fair" aria-label="The fair">
    <div class="fs-fair-id"><h2>${escapeHtml(plan.name || 'Fair without a name')}</h2><p>${plan.start ? dates(plan.start, plan.end) : 'No dates yet'}, prices in ${plan.currency}</p></div>
    ${count ? `<div class="fs-count">${count}</div>` : ''}
    <div class="fs-fair-acts">${plan.name && plan.start ? '' : '<button type="button" class="btn" data-action="fair.details">Add name and dates</button>'}${copyHtml(plan)}${moreMenuHtml(plan)}</div>
  </section>`;
}

function stepperHtml(kind, id, qty, title) {
  const t = escapeHtml(title);
  const key = `data-kind="${kind}" data-id="${escapeHtml(id)}"`;
  return `<div class="fs-step"><button type="button" data-action="fair.less" ${key} aria-label="One less ${t}">−</button><input type="text" inputmode="numeric" autocomplete="off" class="fs-qty" id="fs-q-${escapeHtml(id)}" ${key} value="${qty || ''}" placeholder="0" aria-label="Copies of ${t}" data-on-input="fair.qty"><button type="button" data-action="fair.more" ${key} aria-label="One more ${t}">+</button></div>`;
}

function priceHtml(kind, id, price, list, plan, title) {
  return `<input type="text" inputmode="decimal" autocomplete="off" class="fs-price" id="fs-p-${escapeHtml(id)}" data-kind="${kind}" data-id="${escapeHtml(id)}" value="${price ? price.toFixed(2) : ''}" placeholder="${list ? list.toFixed(2) : 'Price'}" aria-label="Door price of ${escapeHtml(title)} in ${plan.currency}" data-on-input="fair.price" data-on-change="fair.tidy">`;
}

function booksHtml(plan) {
  const rows = view.books.map((b) => {
    const row = plan.books[b.id] || {};
    return `<div class="fs-book" data-row="${escapeHtml(b.id)}" data-find="${escapeHtml(`${b.title} ${b.book.author || ''}`.toLowerCase())}">${coverHtml(b.book, b.i)}
      <div class="fs-book-id"><b>${escapeHtml(b.title)}</b><small>${escapeHtml(bookNote(b))}</small></div>${stepperHtml('book', b.id, row.qty, b.title)}${priceHtml('book', b.id, row.price, b.list, plan, b.title)}</div>`;
  }).join('');
  const extras = plan.extras.map((x) => `<div class="fs-book" data-find="${escapeHtml(`${x.title} ${x.author}`.toLowerCase())}">${coverHtml(x, 3)}
      <div class="fs-book-id"><b>${escapeHtml(x.title)}</b><small>Not in your catalogue. <button type="button" class="fs-link" data-action="fair.extraGone" data-id="${escapeHtml(x.id)}" aria-label="Remove ${escapeHtml(x.title)}">Remove</button></small></div>${stepperHtml('extra', x.id, x.qty, x.title)}${priceHtml('extra', x.id, x.price, null, plan, x.title)}</div>`).join('');
  return `<div class="fs-two"><section class="fs-tile fs-books" aria-label="Which books, how many">
      <div class="fs-head"><div><h3>Which books, how many</h3><p>Copies to bring, then the door price in ${plan.currency}. A pale price is the list price.</p></div><button type="button" class="btn${plan === blank || editing ? '' : ' gold'}" data-action="fair.fill">Fill in for me</button></div>
      ${view.books.length > SEARCH_OVER ? `<input type="search" id="fs-search" class="fs-search" placeholder="Find a book" aria-label="Find a book" value="${escapeHtml(query)}" data-on-input="fair.search">` : ''}
      <div class="fs-list">${rows || '<p class="fs-none">No books in your catalogue yet. Add one first, or add a title just for this fair below.</p>'}${extras}<p class="fs-none" id="fs-nomatch" hidden>No book matches that.</p></div>
      <details class="fs-extra" id="fs-extra"><summary>Add a title that isn't in your catalogue</summary><div class="fs-fields">
        ${field('fs-x-title', 'Title', '<input type="text" id="fs-x-title" maxlength="120" autocomplete="off">')}${field('fs-x-author', 'Author', '<input type="text" id="fs-x-author" maxlength="120" autocomplete="off">')}${field('fs-x-qty', 'Copies', '<input type="text" inputmode="numeric" id="fs-x-qty" autocomplete="off">')}
        <button type="button" class="btn" data-action="fair.extra">Add</button></div><p class="fs-note">It goes on the packing list, price sign and tally sheet. The till can't sell it.</p></details>
    </section>
    <aside class="fs-rail"><div class="fs-tile is-apricot"><p class="fs-big">${say('packed', plan)}</p><p>${say('packedOf', plan)}</p><p class="fs-gap">${say('worth', plan)}</p></div>
      <div class="fs-tile fs-worth"><h3>Worth a look</h3><div id="fs-warn">${warningsHtml(plan)}</div></div></aside></div>`;
}

function checksHtml(plan) {
  const groups = CHECK_GROUPS.map((g, gi) => {
    const items = plan.checks.filter((c) => c.group === g);
    return `<section class="fs-tile" aria-label="${g}"><h3>${g}</h3>${items.map((c) => `<div class="fs-check"><label><input type="checkbox" data-on-change="fair.tick" data-id="${escapeHtml(c.id)}"${c.done ? ' checked' : ''}><span>${escapeHtml(c.label)}</span></label>${removing ? `<button type="button" class="fs-link" data-action="fair.checkGone" data-id="${escapeHtml(c.id)}" aria-label="Remove ${escapeHtml(c.label)}">Remove</button>` : ''}</div>`).join('') || '<p>Nothing here.</p>'}
      ${addingTo === g ? `<form class="fs-add" data-group="${gi}"><input type="text" id="fs-add" maxlength="120" autocomplete="off" aria-label="Add to ${g}" placeholder="What else?"><button type="submit" class="btn">Add</button></form>` : `<button type="button" class="fs-link fs-addlink" data-action="fair.addTo" data-group="${gi}" aria-label="Add something to ${g}">Add something</button>`}</section>`;
  }).join('');
  const done = plan.checks.filter((c) => c.done).length;
  return `<div class="fs-two"><div class="fs-checks">${groups}</div>
    <aside class="fs-rail"><div class="fs-tile is-apricot"><p class="fs-big">${say('ready', plan)}</p><p>of ${plural(plan.checks.length, 'thing')} ready</p><div class="fs-bar"><i id="fs-bar" style="width:${plan.checks.length ? (done / plan.checks.length) * 100 : 0}%"></i></div></div>
      <div class="fs-tile"><h3><label for="fs-float">Cash float</label></h3><p>Change you start the cash box with, in ${plan.currency}.</p><input type="text" inputmode="decimal" autocomplete="off" id="fs-float" class="fs-wide" value="${plan.float ? plan.float.toFixed(2) : ''}" placeholder="0.00" data-on-input="fair.float"></div>
      <div class="fs-tile"><h3>Yours to keep</h3><p>This list comes back for the next fair, unticked, when you choose "Same as last time".</p><button type="button" class="btn fs-soft" data-action="fair.editList">${removing ? 'Done' : 'Remove items'}</button></div></aside></div>`;
}

function printHtml(plan) {
  const s = plan.sheets;
  const note = codesNote(plan);
  const cards = FAIR_SHEETS.map((id) => {
    const { title, sub, tone, art } = SHEETS[id];
    return `<button type="button" class="fs-sheet" data-action="fair.sheet" data-id="${id}" aria-pressed="${!s.off.includes(id)}"><span class="fs-paper is-${tone}" aria-hidden="true"><svg viewBox="0 0 86 112"><rect width="86" height="112" rx="3"/>${art}</svg></span><b>${title}</b><small>${sub}</small><span class="fs-on" aria-hidden="true"></span></button>`;
  }).join('');
  const num = (key, label, lo, hi) => field(`fs-${key}`, label, `<input type="number" inputmode="numeric" id="fs-${key}" min="${lo}" max="${hi}" value="${s[key]}" data-key="${key}" data-on-change="fair.setting">`);
  const box = (key, label, on, extra = '') => `<label class="fs-tick"><input type="checkbox" data-key="${key}"${extra}${on ? ' checked' : ''} data-on-change="fair.setting"><span>${label}</span></label>`;
  return `<div class="fs-sheets">${cards}</div>
    ${note ? `<p class="fs-tile is-alert">${escapeHtml(note)}</p>` : ''}
    <div class="fs-printbar"><button type="button" class="btn gold" id="fs-print" data-action="fair.print"${sheetsOn(plan).length ? '' : ' disabled'}>${say('printing', plan)}</button><p>${packTotals(plan).copies ? `For the ${plural(going(plan).length + goingExtras(plan).length, 'title')} you are packing.` : 'No copies typed yet, so every book is listed.'} Tap a sheet to leave it out.</p></div>
    <details class="fs-tile fs-settings"><summary>Sheet settings</summary><div class="fs-settings-in">
      <div><h3>Tally sheet</h3>${num('tallyCols', 'Boxes per book', 1, 30)}${box('tallyPrices', 'Leave room to write the price paid', s.tallyPrices)}</div>
      <div><h3>Pay by phone codes</h3>${num('codeCols', 'Codes across the page', 1, 6)}${box('codesOnePage', 'Fit them all on one page', s.codesOnePage)}</div>
      <div><h3>Prices shown under each code</h3>${[...new Set(['EUR', 'CAD', 'USD', 'MXN', plan.currency])].map((c) => box('codeCurrencies', c, s.codeCurrencies.includes(c), ` data-code="${c}"`)).join('')}</div></div></details>`;
}

function afterHtml(plan) {
  const at = fairPhase(plan, today());
  const { sales } = view;
  if (at.phase === 'undated') return '<div class="fs-tile fs-wait"><h3>When is the fair?</h3><p>With its dates, this page counts back for you: what should come home and what the cash box should hold.</p><button type="button" class="btn gold" data-action="fair.details">Add the dates</button></div>';
  if (at.phase === 'before') return '<div class="fs-tile fs-wait"><h3>This fills in at the fair</h3><p>Every sale on the till is counted against what you packed. On the last evening you will see how many of each book should be left, and what the cash box should hold.</p></div>';
  const back = tally(plan);
  const { rows } = back;
  const left = rows.reduce((n, r) => n + (r.left || 0), 0);
  const table = rows.length ? `<table><thead><tr><th scope="col">Book</th><th scope="col">Packed</th><th scope="col">Sold</th><th scope="col">Should be left</th></tr></thead><tbody>${rows.map((r) => `<tr><th scope="row">${escapeHtml(r.title)}${r.over ? `<small>${r.packed ? `${r.over} more sold than packed` : 'Sold but not on the packing list'}</small>` : ''}</th><td>${r.packed || '–'}</td><td>${r.sold ?? '–'}</td><td><b>${r.sold == null ? 'Count it' : r.packed ? r.left : '–'}</b></td></tr>`).join('')}</tbody></table>` : '<p>Nothing was packed or sold for these days.</p>';
  const cash = roundCents(plan.float + (sales.cash[plan.currency] || 0));
  const others = Object.entries(sales.cash).filter(([c, n]) => c !== plan.currency && n);
  const taken = Object.entries(sales.totals).filter(([, n]) => n).sort(([a], [b]) => Number(b === plan.currency) - Number(a === plan.currency));
  const counting = canCount(plan) && rows.length > 0;
  const list = counting
    ? `<div class="fs-head"><div><h3>Count what came home</h3><p>${plural(left, 'copy', 'copies')} should be in the boxes. Type what you really have.</p></div><button type="button" class="btn" id="fs-rest" data-action="fair.countRest">${restWords(back)}</button></div><div class="fs-list">${rows.map((r) => countRowHtml(r, plan)).join('')}</div>`
    : `<div class="fs-head"><div><h3>${at.phase === 'during' ? 'Still at the table' : 'What should come home'}</h3><p>${rows.length ? `${plural(left, 'copy', 'copies')} should still be there, going by what the till has sold. On the last day you can count them here.` : ''}</p></div></div><div class="fs-tablewrap">${table}</div>`;
  return `<div class="fs-two"><section class="fs-tile" aria-label="What should come home">${list}</section>
    <aside class="fs-rail">${counting ? `<div id="fs-counted">${countTileHtml(back)}</div>` : ''}<div class="fs-tile is-sky"><h3>Cash box should hold</h3><p class="fs-big">${escapeHtml(posFormat(cash, plan.currency))}</p>${others.map(([c, n]) => `<p class="fs-mid">and ${escapeHtml(posFormat(n, c))}</p>`).join('')}<p>${plan.float ? `${escapeHtml(posFormat(plan.float, plan.currency))} float and ${escapeHtml(posFormat(sales.cash[plan.currency] || 0, plan.currency))} cash sales` : 'Cash sales only. Add your float on the checklist to include it.'}</p></div>
      <div class="fs-tile is-lilac"><h3>${at.phase === 'during' ? 'Taken so far' : 'Taken at the fair'}</h3>${taken.length ? taken.map(([c, n], i) => `<p class="${i ? 'fs-mid' : 'fs-big'}">${i ? 'and ' : ''}${escapeHtml(posFormat(n, c))}</p>`).join('') : '<p class="fs-big">0</p>'}<p>${plural(sales.copies, 'copy', 'copies')} in ${plural(sales.sales, 'sale')}${sales.given ? `, ${sales.given} given away` : ''}</p></div></aside></div>`;
}

// ── COUNTING WHAT CAME HOME ─────────────────────────────────────────────
const WHYS = {
  cash: ['Sold for cash, not rung up', 'sold for cash'],
  card: ['Sold by card, not rung up', 'sold by card'],
  gift: ['Given away', 'given away'],
  lost: ['Lost, damaged or stolen', 'written off'],
  packed: ['I packed a different number', 'packed'],
};
const METHOD = { cash: 'Cash', card: 'Card', gift: 'Comp/Gift' };

/** From the last day on: before that the till is still selling from the table. */
const canCount = (plan) => !!plan.start && today() >= plan.end;

/** Copies already written off for this fair, read from the books' own records. */
function lostAt(plan) {
  const out = {};
  for (const id of Object.keys(plan.books)) {
    for (const e of states[id]?.ledger || []) {
      if (e.type === 'Inventory Disposal' && !e.voided && e.fair === plan.id) out[id] = (out[id] || 0) + (Number(e.qty) || 0);
    }
  }
  return out;
}

function tally(plan) {
  const titles = new Map([...registerBooks(), ...view.books].map((b) => [b.id, b.title]));
  return countBack(plan, comeHome(plan, view.sales, (id) => titles.get(id) || 'A book no longer listed'), lostAt(plan));
}

/** What can be picked for a row. A guest title has no stock here, and an author keeps no tax records. */
function whysFor(row) {
  if (row.gap > 0) return WHY_EXTRA;
  if (!states[row.id] || isPosOnlyBook(row.id) || !view.books.some((b) => b.id === row.id)) return ['packed'];
  return WHY_MISSING.filter((w) => w !== 'lost' || !isAuthor());
}

function countNote(r) {
  if (r.sold == null) return `${r.packed} packed, not sold on the till.${r.n == null ? '' : r.n > r.packed ? ' More than you packed.' : ` So ${r.packed - r.n} sold or gone.`}`;
  const went = `${r.packed ? `${r.packed} packed` : 'Not on the packing list'}, ${r.sold} sold${r.lost ? `, ${r.lost} written off` : ''}`;
  return r.n != null && !r.gap ? `${went}. All there.` : `${went}.`;
}

function gapHtml(r) {
  if (!r.gap) return '';
  const id = `fs-w-${escapeHtml(r.id)}`;
  return `<div class="fs-gaprow"><label for="${id}">${r.gap < 0 ? `${-r.gap} missing. What happened?` : `${r.gap} more than expected. What happened?`}</label>
    <select id="${id}" data-id="${escapeHtml(r.id)}" data-on-change="fair.why"><option value="">Pick one</option>${whysFor(r).map((w) => `<option value="${w}"${w === r.why ? ' selected' : ''}>${WHYS[w][0]}</option>`).join('')}</select>${r.gap > 0 ? '<p>Or a sale went on the wrong book. Void it in the History of that book and this puts itself right.</p>' : ''}</div>`;
}

function countRowHtml(r, plan) {
  const at = view.books.findIndex((b) => b.id === r.id);
  const id = escapeHtml(r.id);
  const title = escapeHtml(r.title);
  const due = r.due == null ? '' : Math.max(0, r.due);
  return `<div class="fs-book fs-back" data-count="${id}">${coverHtml(at < 0 ? plan.extras.find((x) => x.id === r.id) || { title: r.title } : view.books[at].book, at < 0 ? 3 : at)}
    <div class="fs-book-id"><b>${title}</b><small></small></div>
    <p class="fs-due">${r.due == null ? '' : `<b>${due}</b> should be left`}</p>
    <div class="fs-step"><button type="button" data-action="fair.countLess" data-id="${id}" aria-label="One less ${title}">−</button><input type="text" inputmode="numeric" autocomplete="off" class="fs-qty" id="fs-c-${id}" data-id="${id}" value="${r.n ?? ''}" placeholder="${due === '' ? '?' : due}" aria-label="Copies of ${title} that came home" data-on-input="fair.count"><button type="button" data-action="fair.countMore" data-id="${id}" aria-label="One more ${title}">+</button></div>
    <div class="fs-gapslot"></div></div>`;
}

const restWords = (t) => (t.rows.some((r) => r.n != null) ? 'The rest are right' : 'They are all right');

function countTileHtml(t) {
  const open = t.off.length - t.ready.length;
  const done = t.counted === t.total && !t.off.length;
  const words = !t.counted && !t.off.length ? 'Type how many you really have. The pale number is what should be left.'
    : done ? 'Every copy is accounted for.'
      : !t.off.length ? 'Everything counted so far is right.'
        : `${plural(t.off.length, "book doesn't match", "books don't match")}. ${open ? `Pick what happened under ${t.off.length === 1 ? 'it' : 'each one'}.` : 'Save it to put your stock right.'}`;
  return `<div class="fs-tile ${done ? 'is-mint' : 'is-apricot'}" aria-live="polite"><h3>${done ? 'All counted' : 'Counted so far'}</h3><p class="fs-big">${t.counted} of ${t.total}</p><p>${words}</p>${t.off.length ? `<button type="button" class="btn gold fs-wide" id="fs-settle" data-action="fair.settle"${t.ready.length && !settling ? '' : ' disabled'}>${settling ? 'Saving…' : `Put ${plural(t.ready.length || t.off.length, 'book')} right`}</button>` : ''}</div>`;
}

/** The notes, gaps and totals around the counts, without touching the field being typed in. */
function updateCounts(plan) {
  const slot = document.getElementById('fs-counted');
  if (!slot) return;
  const t = tally(plan);
  for (const r of t.rows) {
    const row = root().querySelector(`[data-count="${CSS.escape(r.id)}"]`);
    if (!row) continue;
    row.classList.toggle('is-right', r.n != null && r.due != null && !r.gap);
    row.classList.toggle('is-over', !!r.gap);
    row.querySelector('.fs-book-id small').textContent = countNote(r);
    const gap = row.querySelector('.fs-gapslot');
    const html = gapHtml(r);
    if (gap.dataset.is !== `${r.gap}${r.why}` && !gap.contains(document.activeElement)) { draw(gap, html); gap.dataset.is = `${r.gap}${r.why}`; }
  }
  draw(slot, countTileHtml(t));
  const rest = document.getElementById('fs-rest');
  if (rest) rest.textContent = restWords(t);
  if (rest) rest.hidden = !t.rows.some((r) => r.n == null && r.due >= 0 && r.packed && r.due != null);
}

function setCount(id, n) {
  edit((p) => { p.counts[id] = { ...p.counts[id], n }; }, true);
}

function countBy(el, by) {
  const r = tally(current()).rows.find((x) => x.id === el.dataset.id);
  if (!r) return;
  // The first tap starts from what should be there.
  const n = Math.max(0, (r.n ?? Math.max(0, r.due ?? r.packed)) + by);
  setCount(r.id, n);
  const input = document.getElementById(`fs-c-${r.id}`);
  if (input) input.value = n;
}


/** A missed sale as the register would have written it: the fair's price, its name and its last day. */
function missedSale(plan, r) {
  const { book } = view.books.find((b) => b.id === r.id);
  const sourceCode = currencyToCode(book.currency);
  const door = plan.books[r.id]?.price;
  const native = door ? convertCurrency(door, plan.currency, sourceCode) : null;
  const sourceUnit = native == null ? book.listPrice || 0 : roundCents(native);
  return { book, qty: -r.gap, sourceCode, sourceUnit, listUnit: book.listPrice || 0, convertedUnit: door && native != null ? door : listPrice(book, plan.currency) };
}

function lineWords(plan, r) {
  if (r.why === 'packed') return `packed ${r.packed - r.due + r.n}, not ${r.packed}`;
  const said = `${-r.gap} ${WHYS[r.why][1]}`;
  if (!['cash', 'card'].includes(r.why)) return said;
  const { qty, convertedUnit, sourceUnit, sourceCode } = missedSale(plan, r);
  return `${said}, ${convertedUnit == null ? posFormat(qty * sourceUnit, sourceCode) : posFormat(qty * convertedUnit, plan.currency)}`;
}

async function settle() {
  if (settling) return;
  let plan = current();
  const { ready } = tally(plan);
  if (!ready.length) return;
  if (!figuresReady()) return;
  const unpriced = ready.find((r) => ['cash', 'card'].includes(r.why) && !(missedSale(plan, r).sourceUnit > 0));
  if (unpriced) { showToast(`${unpriced.title} has no price. Type its door price on the Books step first.`, 'warn', 6000); return; }
  const has = (...whys) => ready.some((r) => whys.includes(r.why));
  const notes = [
    has('cash', 'card') && `Missed sales are recorded at the door price, dated ${dates(plan.end, '')}.`,
    has('card') && 'If a card payment is still waiting in Payments, record it there instead, or it counts twice.',
    has('gift') && 'Copies given away count as a marketing cost.',
    has('lost') && 'Lost copies leave your stock and go in the Tax Centre at what they cost to print.',
  ].filter(Boolean);
  if (!await confirmDialog(notes.join(' '), { title: `Put ${plural(ready.length, 'book')} right?`, okLabel: 'Save', details: ready.map((r) => [r.title, lineWords(plan, r)]) })) return;
  if (settling) return;
  settling = true;
  updateCounts(plan);
  const failed = [];
  try {
    // Asked again: a sale may have arrived from another device while the question was open.
    plan = fairPlans().find((p) => p.id === plan.id) || plan;
    view = look(plan);
    const still = tally(plan).ready.filter((r) => ready.some((x) => x.id === r.id && x.gap === r.gap && x.why === r.why));
    const packed = still.filter((r) => r.why === 'packed');
    if (packed.length) {
      const next = structuredClone(plan);
      for (const r of packed) (next.books[r.id] ||= { price: null }).qty = r.packed - r.due + r.n;
      saveFairPlan(normalizePlan(next));
    }
    const stamp = Date.now();
    still.filter((r) => METHOD[r.why]).forEach((r, i) => {
      try {
        // A number each: rows that share one would read as a single checkout.
        recordRegisterLine(missedSale(plan, r), {
          method: `${METHOD[r.why]} · ${plan.name || 'Fair'} · counted afterwards`, currency: plan.currency, date: plan.end, fair: plan.name,
          saleNum: `POS-${String(stamp + i).slice(-6)}`,
        });
      } catch (e) { console.error('Fair count: could not record a sale', e); failed.push(`${r.title} could not be saved.`); }
    });
    const lost = still.filter((r) => r.why === 'lost');
    if (lost.length) {
      const { writeOffCopies } = await import('./inventory-valuation.js');
      for (const r of lost) {
        try {
          await writeOffCopies(r.id, {
            quantity: -r.gap, date: plan.end, reason: 'Lost or missing inventory', fair: plan.id,
            evidence: `Counted after ${plan.name || 'the fair'}: ${r.due} expected, ${r.n} came home`,
          });
        } catch (e) { console.error('Fair count: could not write off', e); failed.push(`${r.title}: ${e.message}`); }
      }
    }
    if (still.length < ready.length) failed.push('The records changed meanwhile. Check what is left.');
  } catch (e) {
    console.error('Fair count: could not finish', e);
    failed.push('Some books could not be saved. Check your connection and try again.');
  } finally {
    settling = false;
    repaintAfterSale();
    render();
  }
  if (failed.length) showToast(failed.join(' '), 'err', 8000);
  else showToast(`Saved. ${plural(ready.length, 'book')} put right.`, 'ok');
}

function render() {
  const el = root();
  if (!showing() || !el) return;
  const plan = current();
  const fresh = plan === blank;
  if (plan.id !== shownId) {
    shownId = plan.id;
    step = ['after', 'during'].includes(fairPhase(plan, today()).phase) ? 'after' : 'books';
  }
  view = look(plan);
  const focus = el.contains(document.activeElement) ? document.activeElement.id : '';
  const extraOpen = !!document.getElementById('fs-extra')?.open;
  const settingsOpen = !!el.querySelector('.fs-settings')?.open;
  const body = { books: booksHtml, checks: checksHtml, print: printHtml, after: afterHtml }[step];
  el.innerHTML = `${fresh || editing ? formHtml(plan, fresh) : fairHtml(plan)}
    <nav class="fs-steps" aria-label="Fair set-up steps">${STEPS.map(([id, label]) => `<button type="button" id="fs-to-${id}" data-action="fair.step" data-id="${id}"${id === step ? ' aria-current="step"' : ''}><b>${label}</b>${say(id, plan)}</button>`).join('')}</nav>
    ${body(plan)}`;
  if (extraOpen && document.getElementById('fs-extra')) document.getElementById('fs-extra').open = true;
  if (settingsOpen && el.querySelector('.fs-settings')) el.querySelector('.fs-settings').open = true;
  el.querySelector('.fs-add')?.addEventListener('submit', (e) => { e.preventDefault(); addCheck(CHECK_GROUPS[e.currentTarget.dataset.group]); });
  update();
  filter();
  if (focus) focusOn(focus);
}

function focusOn(id) {
  const el = document.getElementById(id);
  if (!el || el === document.activeElement) return;
  el.focus({ preventScroll: true });
  if (el.matches('input[type="text"], input[type="search"]')) el.setSelectionRange(el.value.length, el.value.length);
}

/** The numbers and warnings around a field, without touching the field. */
function update() {
  const el = root();
  if (!showing() || !view) return;
  const plan = current();
  el.querySelectorAll('[data-say]').forEach((n) => { n.textContent = words[n.dataset.say](plan); });
  updateCounts(plan);
  const warn = document.getElementById('fs-warn');
  if (warn) draw(warn, warningsHtml(plan));
  const bar = document.getElementById('fs-bar');
  if (bar) bar.style.width = `${plan.checks.length ? (plan.checks.filter((c) => c.done).length / plan.checks.length) * 100 : 0}%`;
  for (const b of view.books) {
    const qty = document.getElementById(`fs-q-${b.id}`);
    if (!qty) break;
    const over = b.onHand != null && (plan.books[b.id]?.qty || 0) > b.onHand;
    qty.closest('.fs-book').classList.toggle('is-over', over);
    if (over) qty.setAttribute('aria-invalid', 'true'); else qty.removeAttribute('aria-invalid');
  }
}

function filter() {
  const q = query.toLowerCase().trim();
  let found = 0;
  root()?.querySelectorAll('.fs-book').forEach((row) => { row.hidden = !!q && !row.dataset.find.includes(q); if (!row.hidden) found++; });
  const none = document.getElementById('fs-nomatch');
  if (none) none.hidden = !q || found > 0;
}

// ── DOING THINGS ────────────────────────────────────────────────────────
function setRow(el, change) {
  const { kind, id } = el.dataset;
  edit((p) => {
    if (kind === 'extra') { const x = p.extras.find((e) => e.id === id); if (x) change(x); }
    else change(p.books[id] ||= { qty: 0, price: null });
  }, true);
}

function stepBy(el, by) {
  let next = 0;
  setRow(el, (row) => { next = row.qty = Math.max(0, (row.qty || 0) + by); });
  const input = document.getElementById(`fs-q-${el.dataset.id}`);
  if (input) input.value = next || '';
}

async function fillIn() {
  const plan = current();
  const typed = view.books.some((b) => plan.books[b.id]?.qty);
  if (typed && !await confirmDialog('The copies you typed are replaced by suggested ones. Door prices stay as they are.', { title: 'Suggest the copies again?', okLabel: 'Fill in' })) return;
  edit((p) => { for (const b of view.books) (p.books[b.id] ||= { price: null }).qty = suggestCopies(b); });
  const from = view.last.from;
  showToast(from ? `Filled in from what sold at your last fair, ${dates(from, view.last.to)}` : 'Filled in with a first guess. Change any number you like.', 'ok');
}

async function copyFrom(id) {
  const from = fairPlans().find((p) => p.id === id);
  if (!from) return;
  if (packTotals(current()).copies && !await confirmDialog(`The books, prices and checklist here are replaced by those from ${from.name || 'the earlier fair'}.`, { title: 'Use the earlier set-up?', okLabel: 'Use it' })) return;
  const priced = Object.values(from.books).some((b) => b.price) && from.currency !== current().currency;
  edit((p) => Object.assign(p, copyPlan(p, from)));
  showToast(priced ? `Copied. Door prices were in ${from.currency}, so those are left for you to type.` : `Copied from ${from.name || 'the earlier fair'}`, 'ok');
}

async function changeCurrency(el) {
  const plan = current();
  const priced = plan.float || Object.values(plan.books).some((b) => b.price) || plan.extras.some((x) => x.price);
  if (priced && !await confirmDialog(`The door prices and cash float you typed are in ${plan.currency}. They are cleared so you can type them in ${el.value}.`, { title: `Charge in ${el.value} instead?`, okLabel: `Change to ${el.value}` })) {
    el.value = plan.currency;
    return;
  }
  edit((p) => {
    p.currency = el.value;
    p.float = 0;
    for (const row of [...Object.values(p.books), ...p.extras]) row.price = null;
  });
}

function setDates() {
  const start = document.getElementById('fs-start');
  const end = document.getElementById('fs-end');
  edit((p) => { p.start = start.value; p.end = end.value; }, true);
  const plan = current();
  start.value = plan.start; end.value = plan.end; end.min = plan.start;
}

function addExtra() {
  const get = (id) => document.getElementById(id).value.trim();
  if (!get('fs-x-title')) { showToast('Type the title first', 'warn'); document.getElementById('fs-x-title').focus(); return; }
  const extra = { id: newId('x'), title: get('fs-x-title'), author: get('fs-x-author'), qty: typedNumber(get('fs-x-qty')) || 1 };
  edit((p) => { p.extras.push(extra); });
  for (const id of ['fs-x-title', 'fs-x-author', 'fs-x-qty']) document.getElementById(id).value = '';
  focusOn('fs-x-title');
}

function addCheck(group) {
  const label = document.getElementById('fs-add').value.trim();
  if (!label) { addingTo = ''; render(); return; }
  edit((p) => { p.checks.push({ id: newId('c'), group, label, done: false }); });
  focusOn('fs-add');
}

function fromTrip(id) {
  const trip = (TAX_CENTER.trips || []).find((t) => String(t.id) === id);
  if (!trip) return;
  const plan = newPlan({ name: trip.name, start: trip.startDate, end: trip.endDate || trip.startDate, tripId: trip.id, currency: _getPosDefaultCurrency() });
  blank = null; editing = false;
  remember(plan.id);
  saveFairPlan(plan);
}

async function deleteFair() {
  const plan = current();
  if (!await confirmDialog('Its packing counts, door prices and checklist are deleted on every device. Sales you recorded at the fair stay in your records.', { title: `Delete the set-up for ${plan.name || 'this fair'}?`, okLabel: 'Delete it', danger: true })) return;
  blank = null; editing = false;
  removeFairPlan(plan.id);
}

function changeSetting(el) {
  const { key, code } = el.dataset;
  edit((p) => {
    const s = p.sheets;
    if (code) s.codeCurrencies = el.checked ? [...s.codeCurrencies, code] : s.codeCurrencies.filter((c) => c !== code);
    else s[key] = el.type === 'checkbox' ? el.checked : el.value;
  }, true);
  if (el.type === 'number') el.value = current().sheets[key];
}

async function printSheets() {
  const plan = current();
  const on = sheetsOn(plan);
  // First thing in the click, before anything is waited for.
  const win = openPrintWindow(on.map((id) => ({ title: SHEETS[id].title, wide: id === 'tally' })));
  if (!win) return;
  const { name, start, end, currency, sheets } = plan;
  const books = going(plan);
  const extras = goingExtras(plan);
  const lines = [...books.map((b) => ({ title: b.title, author: b.book.author || '', qty: plan.books[b.id]?.qty || 0, priceText: priceOf(plan, b) ? signPrice(priceOf(plan, b), currency) : signPrice(b.book.listPrice || 0, currencyToCode(b.book.currency)) })),
    ...extras.map((x) => ({ ...x, priceText: signPrice(x.price || 0, currency) }))];
  const make = {
    packing: () => packingListHtml({ name, start, end, books: lines, checks: plan.checks, float: plan.float ? signPrice(plan.float, currency) : '' }),
    prices: () => priceSignHtml({ name, books: lines }),
    tally: () => tallySheetHtml({ name, start, end, cols: sheets.tallyCols, currency, includePrices: sheets.tallyPrices, books: lines }),
  };
  const unpriced = lines.filter((l) => !l.priceText).length;
  for (const [i, id] of on.entries()) {
    if (id !== 'codes') win.show(i, make[id](), id === 'prices' && unpriced ? `${plural(unpriced, 'title')} ${unpriced === 1 ? 'has' : 'have'} no price. Write it in, or type it on the Books step and print again.` : '');
  }
  const at = on.indexOf('codes');
  if (at < 0) return;
  try {
    const { cards, without, listPriced, madeLinks } = await payCodeCards({
      books: books.map((b) => ({ id: b.id, book: b.book, price: plan.books[b.id]?.price || null })), currency, currencies: sheets.codeCurrencies, links: plan.links,
    });
    if (Object.keys(madeLinks).length) keepLinks(plan.id, madeLinks);
    if (!cards.length) { win.skip(at, 'No book here has a payment link, so there is no code to print.'); return; }
    const notes = [];
    if (without.length) notes.push(`No code for ${without.join(', ')}.`);
    if (listPriced.length) notes.push(`${listPriced.join(', ')}: this code charges the list price, not your door price. Connect your card account to fix that.`);
    win.show(at, payCodesHtml({ cards, cols: sheets.codeCols, fitOnePage: sheets.codesOnePage, dateLine: [name, fairDates(start, end)].filter(Boolean).join(' · ') }), notes.join(' '));
  } catch (e) {
    console.error('Pay codes failed', e);
    win.skip(at, 'The codes could not be made. Check your connection and print again.');
  }
}

/** A pay link made for a door price is kept, so printing again doesn't make another. The fair may have changed while it was made. */
function keepLinks(id, links) {
  const plan = fairPlans().find((p) => p.id === id);
  if (!plan) return;
  quiet = true;
  try { saveFairPlan(normalizePlan({ ...plan, links: { ...plan.links, ...links } })); } finally { quiet = false; }
}

function closeMenus() { root()?.querySelectorAll('.cl-menu:popover-open').forEach((m) => m.hidePopover()); }
const fromMenu = (fn) => (el) => { closeMenus(); return fn(el); };

/** Called once by main.js at start-up, so that loading this file runs nothing. */
function initFairSetup() {
  registerActions({
    'fair.step': (el) => { step = el.dataset.id; render(); },
    'fair.name': (el) => edit((p) => { p.name = el.value; }, true),
    'fair.dates': setDates,
    'fair.currency': changeCurrency,
    'fair.done': () => {
      if (!document.getElementById('fs-name').value.trim()) { showToast('Give the fair a name first', 'warn'); document.getElementById('fs-name').focus(); return; }
      editing = false; blank = null; render(); focusOn('fs-to-books');
    },
    'fair.cancel': () => { blank = null; editing = false; render(); },
    'fair.details': fromMenu(() => { editing = true; render(); focusOn('fs-name'); }),
    'fair.new': fromMenu(() => { openPlan(newPlan({ currency: current().currency })); focusOn('fs-name'); }),
    'fair.open': fromMenu((el) => { const p = fairPlans().find((x) => x.id === el.dataset.id); if (p) openPlan(p); }),
    'fair.trip': fromMenu((el) => fromTrip(el.dataset.id)),
    'fair.copy': fromMenu((el) => copyFrom(el.dataset.id)),
    'fair.delete': fromMenu(deleteFair),
    'fair.fill': fillIn,
    'fair.less': (el) => stepBy(el, -1),
    'fair.more': (el) => stepBy(el, 1),
    'fair.qty': (el) => setRow(el, (row) => { row.qty = typedNumber(el.value); }),
    'fair.price': (el) => setRow(el, (row) => { row.price = typedNumber(el.value); }),
    'fair.tidy': (el) => { const n = typedNumber(el.value); el.value = n > 0 ? n.toFixed(2) : ''; },
    'fair.search': (el) => { query = el.value; filter(); },
    'fair.extra': addExtra,
    'fair.extraGone': (el) => edit((p) => { p.extras = p.extras.filter((x) => x.id !== el.dataset.id); }),
    'fair.tick': (el) => edit((p) => { const c = p.checks.find((x) => x.id === el.dataset.id); if (c) c.done = el.checked; }, true),
    'fair.float': (el) => edit((p) => { p.float = typedNumber(el.value); }, true),
    'fair.addTo': (el) => { addingTo = CHECK_GROUPS[el.dataset.group]; render(); focusOn('fs-add'); },
    'fair.checkGone': (el) => edit((p) => { p.checks = p.checks.filter((c) => c.id !== el.dataset.id); }),
    'fair.editList': () => { removing = !removing; render(); },
    'fair.sheet': (el) => edit((p) => { const { off } = p.sheets; p.sheets.off = off.includes(el.dataset.id) ? off.filter((s) => s !== el.dataset.id) : [...off, el.dataset.id]; }),
    'fair.setting': changeSetting,
    'fair.count': (el) => setCount(el.dataset.id, el.value.trim() === '' ? null : typedNumber(el.value)),
    'fair.countLess': (el) => countBy(el, -1),
    'fair.countMore': (el) => countBy(el, 1),
    'fair.countRest': () => {
      const rest = tally(current()).rows.filter((r) => r.n == null && r.due != null && r.due >= 0 && r.packed);
      edit((p) => { for (const r of rest) p.counts[r.id] = { n: r.due }; });
    },
    'fair.why': (el) => edit((p) => { p.counts[el.dataset.id].why = el.value; }, true),
    'fair.settle': settle,
    'fair.print': printSheets,
  });

  onFairPlans(() => {
    if (quiet) { update(); return; }
    if (showing()) render();
    else if (activePOSSubTab === 'register' && document.getElementById('tab-pos')?.style.display !== 'none') renderPOS();
  });
}

// ── GETTING HERE ────────────────────────────────────────────────────────
function switchPOSSubTab(name) {
  const from = activePOSSubTab;
  activePOSSubTab = name || 'register';
  for (const tab of ['register', 'fairkit']) {
    const btn = document.getElementById(`btn-pos-subtab-${tab}`);
    const panel = document.getElementById(`pos-subpanel-${tab}`);
    if (!btn || !panel) continue;
    const on = tab === activePOSSubTab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.setAttribute('tabindex', on ? '0' : '-1');
    panel.style.display = on ? 'block' : 'none';
  }
  if (activePOSSubTab === 'fairkit') render();
  // What was set up a moment ago is what the till charges now.
  else if (from === 'fairkit') renderPOS();
  loadFairPlans();
}

/** Open the page; `packing` ({ bookId: copies }) comes from the assistant's list. */
function openFairKitModal(/** @type {{ packing?: any }} */ { packing } = {}) {
  switchTab('pos');
  if (packing) {
    // A list made now is for the fair ahead, not for one that is over.
    if (!blank && fairPhase(current(), today()).phase === 'after') { blank = newPlan({ currency: current().currency }); asked = true; }
    edit((p) => { for (const [id, qty] of Object.entries(packing)) (p.books[id] ||= { price: null }).qty = qty; }, true);
    step = 'books'; shownId = current().id;
  }
  switchPOSSubTab('fairkit');
}

export { activePOSSubTab, initFairSetup, openFairKitModal, switchPOSSubTab };
