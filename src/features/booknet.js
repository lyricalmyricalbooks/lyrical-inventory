// BookNet — the page that keeps the book trade's listings in step with the app.
//
// BookNet Canada tells bookshops and libraries what is for sale. It reads one
// ONIX file; this page builds that file from the live books and saves it to
// the device, ready to upload. The rules are pure and live in src/lib/onix.js.
//
// What the app doesn't already know about a book (people, sizes, subjects,
// descriptions) is kept in ONE settings record, `booknetFeed`:
//   { v, records: [{ id, bookId, … }], messageNumber, last: { n, at, file, count, prints } }
// Books themselves are never written here, except when the owner presses
// "Add it to the app" on an ISBN. The first records come from onix/catalog.csv
// and are only stored once something is saved or downloaded.
//
// Nothing here runs at import time (see tests/features-boundary.test.js).
import '../styles/pages/booknet.css';
import catalogCsv from '../../onix/catalog.csv?raw';
import publisher from '../../onix/publisher.json';
import { BOOKS, states } from '../core/store.js';
import { registerActions } from '../lib/actions.js';
import { countryOptions } from '../lib/countries.js';
import { csvToObjects } from '../lib/csv.js';
import { downloadText } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { deriveStockBreakdown } from '../lib/inventory.js';
import { attemptCloseModal, clearFieldErrors, closeM, fieldError, openM } from '../lib/modal.js';
import { moreIconHtml } from '../lib/more-icons.js';
import {
  FORM_CHOICES, LANGUAGE_CHOICES, RETURN_CHOICES, ROLE_CHOICES, STATUS_CHOICES, TIDY,
  bareIsbn13, bookPrice, buildOnix, changesSince, checkTitle, onixFileName, parsePeople,
  readTitles, recordReference, resolveTitle, showDate, showIsbn, startRecords,
} from '../lib/onix.js';
import { isTestBook } from '../lib/test-book.js';
import { coverHtml } from './bento.js';
import { applyBookDetailFromWebsite } from './book-catalogue.js';
import { switchTab } from '../core/navigation.js';
import { showToast } from '../lib/toast.js';
import { startupPreviewActive } from '../core/startup-state.js';
import { cloud } from '../data/cloud.js';

const KEY = 'booknetFeed';
const READ_MS = 12000;
const $ = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let feed = null;
let editing = null;
let wired = false;

// ── The saved details ──────────────────────────────────────────────────────

const liveBooks = () => Object.keys(BOOKS).map((id) => ({ ...BOOKS[id], id })).filter((b) => !isTestBook(b));

const startFeed = () => ({
  v: 1, records: startRecords(csvToObjects(catalogCsv), liveBooks()), messageNumber: Number(publisher.last_message_number) || 0, last: null,
});

/** The details as the cloud holds them now. Throws when they can't be read, so nothing is ever saved over a copy that wasn't seen. */
async function readFeed() {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), READ_MS); });
  try {
    const saved = await Promise.race([cloud.loadSettings(KEY, { strict: true }), late]);
    return saved && Array.isArray(saved.records) ? structuredClone(saved) : startFeed();
  } finally {
    clearTimeout(timer);
  }
}

/** Change the saved details: the latest copy is read first, so another device's edits stay. True when it landed. */
async function changeFeed(change) {
  if (startupPreviewActive()) {
    showToast('Your books are still loading. Try again in a moment.', 'warn', 4000);
    return false;
  }
  let latest;
  try {
    latest = await readFeed();
  } catch (e) {
    console.warn('[booknet] could not read the saved details', e);
    showToast('Can’t reach your saved BookNet details. Check your connection and try again.', 'err', 6000);
    return false;
  }
  const next = change(latest);
  if (!next) { feed = latest; return true; }
  if (await cloud.saveSettings(KEY, next) === false) return false;
  feed = next;
  return true;
}

/** Copies on hand, or null when the app can't tell. The same figure the website follows. */
function countFor(book) {
  const state = states[book.id];
  if (!state || state._loadFailed || !Number(book.maxPrint)) return null;
  return deriveStockBreakdown(state, book).totalOnHand;
}

const read = (from = feed) => readTitles({ records: from.records, books: liveBooks(), countFor, publisherName: publisher.publisher_name })
  .map((entry, at) => ({ ...entry, at }));

/** `records` with `patch` written on one title; a title BookNet hasn't heard of yet is added. */
function withRecord(records, entry, patch) {
  const at = records.findIndex((r) => r.id === entry.id);
  const bookId = entry.book ? { bookId: entry.book.id } : {};
  if (at < 0) return [...records, { ...entry.record, ...bookId, ...patch }];
  return records.map((r, i) => (i === at ? { ...r, ...bookId, ...patch } : r));
}

// ── The page ───────────────────────────────────────────────────────────────

const stateHtml = (text, button = '') => `<div class="empty-state bk-state"><p>${escapeHtml(text)}</p>${button}</div>`;

async function renderBookNet() {
  wire();
  const host = $('booknet-body');
  if (!host) return;
  if (feed) drawPage();
  else draw(host, stateHtml('Loading your BookNet details…'));
  try {
    feed = await readFeed();
    drawPage();
  } catch (e) {
    console.warn('[booknet] load failed', e);
    if (feed) return;
    draw(host, stateHtml('Your BookNet details couldn’t be loaded. Check your connection.', '<button type="button" class="btn" data-action="booknet.reload">Try again</button>'));
  }
}

/** Repaint after the books changed underneath, without reading anything. */
function refreshBookNet() {
  if (feed && $('tab-booknet')?.classList.contains('active')) drawPage();
}

function drawPage() {
  const host = $('booknet-body');
  if (!host) return;
  const entries = read();
  const inFile = entries.filter((e) => e.included);
  const out = entries.filter((e) => !e.included);
  const checks = inFile.flatMap((e) => e.diffs.filter((d) => !d.kept).map((d) => ({ e, d })));
  const { prints } = buildOnix({ titles: inFile, publisher, number: 0, sentAt: new Date(0) });
  const changes = changesSince(feed.last?.prints, prints);
  const touched = new Set(changes ? [...changes.added, ...changes.changed] : []);
  const stepsOpen = Boolean(host.querySelector('.bk-steps')?.open);
  draw(host, `
    ${tilesHtml({ inFile, out, checks, changes })}
    ${out.length ? sectionHtml('Left out', 'These books aren’t in the file yet.', out.map(outHtml).join('')) : ''}
    ${checks.length ? sectionHtml('Check these', 'BookNet and the app don’t agree. The file keeps what BookNet has until you choose.', checks.map(checkHtml).join('')) : ''}
    ${sectionHtml('In the file', 'Press a book to change what BookNet says about it.', inFile.map((e) => rowHtml(e, touched)).join('') || '<p class="bk-none">No book is ready yet.</p>')}
    ${stepsHtml(stepsOpen)}`);
}

function tilesHtml({ inFile, out, checks, changes }) {
  const last = feed.last;
  const changed = changes ? changes.added.length + changes.changed.length + changes.gone.length : 0;
  const since = !changes ? 'Built from your books as they are now'
    : changed ? `${plural(changed, 'book has', 'books have')} changed since your last file` : 'Nothing has changed since your last file';
  const waiting = out.filter((e) => !e.record.leaveOut).length;
  const todo = waiting + checks.length;
  const sub = [waiting && `${waiting} left out`, checks.length && `${checks.length} to check`].filter(Boolean).join(', ');
  return `<div class="bn-stats bk-tiles">
    <div class="bn-stat bk-lead">
      <span class="bn-label">Ready for BookNet</span>
      <strong class="bn-big">${plural(inFile.length, 'book', 'books')}</strong>
      <span class="bn-sub">${since}</span>
      <button type="button" class="btn gold bk-download" data-action="booknet.download"${inFile.length ? '' : ' disabled'}>${moreIconHtml('download')}<span>Download BookNet file</span></button>
    </div>
    <div class="bn-stat${todo ? ' needs' : ''}">
      <span class="bn-label">${todo ? 'Needs a look' : 'All clear'}</span>
      <strong class="bn-mid">${todo || 'Nothing to fix'}</strong>
      <span class="bn-sub">${todo ? sub : 'Every book has what BookNet needs'}</span>
    </div>
    <div class="bn-stat">
      <span class="bn-label">Last file</span>
      <strong class="bn-mid">${last ? escapeHtml(new Date(last.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })) : 'None yet'}</strong>
      <span class="bn-sub">${last ? `No. ${last.n}, ${plural(last.count, 'book', 'books')}` : `The first one from the app is no. ${nextNumber()}`}</span>
    </div>
  </div>`;
}

const sectionHtml = (title, lead, body) => `<section class="bk-section"><h3>${title}</h3><p class="bk-lead-text">${lead}</p><div class="bk-list">${body}</div></section>`;
const nameOf = (e) => e.title.title || 'Untitled book';
const coverOf = (e) => coverHtml({ title: nameOf(e), author: peopleLine(e) }, e.at);
const peopleLine = (e) => {
  const names = e.title.people.map((p) => `${p.first} ${p.last}`.trim());
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ') || e.book?.author || '';
};

const PILL_TONE = { 21: 'green', 31: 'amber', 10: 'blue' };

function rowHtml(e, touched) {
  const a = e.title.availability;
  const facts = [peopleLine(e), showIsbn(e.title.isbn13), `CA$ ${e.title.price_cad}`].filter(Boolean).map(escapeHtml).join('<span aria-hidden="true"> · </span>');
  const count = e.record.status === 'stock' && e.count !== null ? `, ${e.count} on hand` : '';
  const quiet = [!e.book && 'Not one of the app’s books', ...e.tips.map((t) => t.text)].filter(Boolean).join('. ');
  return `<button type="button" class="bk-row" data-action="booknet.edit" data-id="${escapeHtml(e.id)}">
    ${coverOf(e)}
    <span class="bk-main"><strong>${escapeHtml(nameOf(e))}</strong><span class="bk-facts">${facts}</span>${quiet ? `<span class="bk-quiet">${escapeHtml(quiet)}</span>` : ''}</span>
    <span class="bk-side">${touched.has(recordReference(e.record, publisher)) ? '<span class="pill">Changed</span>' : ''}<span class="pill ${PILL_TONE[a.code] || 'gray'}">${a.label}${count}</span></span>
    <span class="bk-go" aria-hidden="true">›</span>
  </button>`;
}

function outHtml(e) {
  const chosen = e.record.leaveOut;
  const why = chosen ? 'You chose to leave it out.' : e.blocks.map((b) => b.text).join(' ');
  return `<div class="bk-item">
    ${coverOf(e)}
    <span class="bk-main"><strong>${escapeHtml(nameOf(e))}</strong><span class="bk-facts">${escapeHtml(why)}</span></span>
    <span class="bk-acts"><button type="button" class="btn" data-action="booknet.edit" data-id="${escapeHtml(e.id)}">${chosen ? 'Change' : 'Fill in'}</button></span>
  </div>`;
}

/** One disagreement: what each side says, the button that settles it, and "Keep" for when both are right. */
function checkWords(e, d) {
  switch (d.field) {
    case 'title': return { say: `BookNet calls it “${d.booknet}”. The app calls it “${d.app}”.`, fix: 'Use the app’s title' };
    case 'price_cad': return { say: `BookNet has CA$ ${d.booknet}. The app has CA$ ${d.app}.`, fix: 'Use the app’s price' };
    case 'isbn13': return d.app
      ? { say: `BookNet has ISBN ${showIsbn(d.booknet)}. The app has ${showIsbn(d.app)}.`, fix: 'Use the app’s ISBN' }
      : { say: `The app has no ISBN for it. BookNet has ${showIsbn(d.booknet)}.`, fix: 'Add it to the app', act: 'booknet.isbnToApp' };
    case 'people': return { say: `BookNet lists ${d.booknet}. The app’s author is “${d.app}”.`, fix: 'Edit the names', act: 'booknet.edit', at: 'people' };
    default: return { say: `BookNet is told it’s out of print, but the app counts ${plural(Number(d.app), 'copy', 'copies')} on hand.`, fix: 'Change how it’s sold', act: 'booknet.edit', at: 'sale' };
  }
}

function checkHtml({ e, d }) {
  const w = checkWords(e, d);
  const data = `data-id="${escapeHtml(e.id)}" data-field="${d.field}"`;
  return `<div class="bk-item">
    ${coverOf(e)}
    <span class="bk-main"><strong>${escapeHtml(nameOf(e))}</strong><span class="bk-facts">${escapeHtml(w.say)}</span></span>
    <span class="bk-acts"><button type="button" class="btn" data-action="${w.act || 'booknet.useApp'}" ${data}${w.at ? ` data-at="${w.at}"` : ''}>${w.fix}</button><button type="button" class="btn" data-action="booknet.keep" ${data} aria-label="Keep as is for ${escapeHtml(nameOf(e))}">Keep as is</button></span>
  </div>`;
}

const stepsHtml = (open) => `<details class="bk-steps"${open ? ' open' : ''}>
    <summary>How to send the file to BookNet</summary>
    <ol>
      <li>Download the file. Every file gets a new name and number, so leave the name as it is.</li>
      <li>On a computer, open FileZilla and connect to BookNet.</li>
      <li>Drag the file into the <strong>onix</strong> folder.</li>
      <li>For a new book, drag its cover into the <strong>image</strong> folder too. Name it with the ISBN, like 9781069101150.jpg.</li>
    </ol>
  </details>`;

// ── Download ───────────────────────────────────────────────────────────────

const nextNumber = (from = feed) => Math.max(Number(from.messageNumber) || 0, Number(publisher.last_message_number) || 0) + 1;

/** Make the file and save it here. `{ name, noted }`: no name when none was made, not noted when its number wasn’t kept. */
export async function download() {
  const at = new Date();
  let name = '';
  const saved = await changeFeed((latest) => {
    const titles = read(latest).filter((e) => e.included);
    if (!titles.length) return null;
    const number = nextNumber(latest);
    const file = onixFileName(at, latest.last?.file);
    const { xml, prints } = buildOnix({ titles, publisher, number, sentAt: at });
    downloadText(xml, file, 'application/xml');
    name = file;
    return { ...latest, messageNumber: number, last: { n: number, at: at.toISOString(), file, count: titles.length, prints } };
  });
  drawPage();
  if (!name) return { name, noted: false };
  if (saved) showToast(`Saved ${name}. Next, drag it into BookNet’s onix folder in FileZilla.`, 'ok', 7000);
  else showToast(`Saved ${name}, but its number couldn’t be noted. Reopen this page before you make another.`, 'warn', 8000);
  return { name, noted: saved };
}

// ── Settling a disagreement ────────────────────────────────────────────────

const entryFor = (id, from = feed) => read(from).find((e) => e.id === id);

const SETTLED = {
  app: { patch: (_, diff) => ({ [diff.field]: '' }), said: 'BookNet now follows the app for that' },
  keep: { patch: (entry, diff) => ({ kept: { ...entry.record.kept, [diff.field]: diff.sig } }), said: 'Kept. It won’t ask again unless one of them changes' },
  toApp: { patch: () => ({ isbn13: '' }), said: 'ISBN added to the book in the app' },
};

/** Settle one disagreement: `use` is "app" (BookNet follows it) or "keep" (both stay). True when it was saved. */
export async function settleDifference(id, field, use) {
  const { patch, said } = SETTLED[use];
  const ok = await changeFeed((latest) => {
    const entry = entryFor(id, latest);
    const diff = entry?.diffs.find((d) => d.field === field);
    return diff ? { ...latest, records: withRecord(latest.records, entry, patch(entry, diff)) } : null;
  });
  drawPage();
  if (ok) showToast(said, 'ok', 3500);
  return ok;
}

/** Give the app’s own book the ISBN BookNet has for it. True when it was saved. */
export async function addIsbnToApp(id) {
  const entry = entryFor(id);
  if (!entry?.book) return false;
  const isbn = entry.record.isbn13;
  const res = await applyBookDetailFromWebsite(entry.book.id, { isbn: showIsbn(isbn) }, (now) => !bareIsbn13(now.isbn));
  if (!res.ok) {
    showToast(res.reason === 'changed' ? 'That book has an ISBN now. Have another look.' : 'The app’s book list couldn’t be read. Check your connection and try again.', 'warn', 5000);
    drawPage();
    return false;
  }
  // Once the app has it, BookNet follows the app, so there is nothing left to keep on the record.
  await settleDifference(id, 'isbn13', 'toApp');
  return true;
}

// ── One book's details ─────────────────────────────────────────────────────

const YES_NO_BLANK = [['', 'My usual: no returns'], ...RETURN_CHOICES];
/** @type {Array<[string, string, Record<string, any>[]]>} */
const SECTIONS = [
  ['sale', 'How it’s sold', [
    { f: 'status', label: 'Availability', choices: STATUS_CHOICES, wide: true, hint: 'With “Follow my stock count”, BookNet hears in stock or out of stock from the copies you have.' },
    { f: 'product_form', label: 'Format', choices: [['', 'Choose one'], ...FORM_CHOICES] },
    { f: 'publication_date', label: 'Publication date', place: '2026-05', hint: 'Year and month, or a full date.' },
    { f: 'price_cad', label: 'Price in CA$', app: (b) => bookPrice(b), mode: 'decimal' },
    { f: 'isbn13', label: 'ISBN', app: (b) => showIsbn(b?.isbn), mode: 'numeric' },
    { f: 'leaveOut', label: 'Leave this book out of the BookNet file', check: true, wide: true },
  ]],
  ['name', 'Title and people', [
    { f: 'title', label: 'Title', app: (b) => b?.title, wide: true },
    { f: 'subtitle', label: 'Subtitle' },
    { f: 'title_prefix', label: 'Opening article', place: 'The, Un, Il', hint: 'So shops file it under the next word.' },
    { f: 'people', people: true, wide: true },
    { f: 'contributor_statement', label: 'Credit line', wide: true, hint: 'Optional. How the names should read together.' },
  ]],
  ['size', 'Size and printing', [
    { f: 'height_mm', label: 'Height in mm', mode: 'decimal' }, { f: 'width_mm', label: 'Width in mm', mode: 'decimal' },
    { f: 'thickness_mm', label: 'Thickness in mm', mode: 'decimal' }, { f: 'weight_gr', label: 'Weight in grams', mode: 'decimal' },
    { f: 'pages', label: 'Pages', mode: 'numeric' }, { f: 'country_of_manufacture', label: 'Printed in', country: true },
    { f: 'edition_number', label: 'Edition number', mode: 'numeric' }, { f: 'edition_statement', label: 'Edition note', place: 'First edition of 300 copies' },
    { f: 'languages', label: 'Languages', languages: true, wide: true },
  ]],
  ['words', 'Descriptions', [
    { f: 'short_description', label: 'Short description', area: 3, wide: true, hint: 'Up to 350 characters.' },
    { f: 'long_description', label: 'Full description', area: 8, wide: true },
    { f: 'keywords', label: 'Search words', area: 2, wide: true, hint: 'Separate them with semicolons.' },
  ]],
  ['subjects', 'Subject codes', [
    { f: 'bisac_main', label: 'Main BISAC', place: 'PHO011030' }, { f: 'bisac_other', label: 'Other BISAC' },
    { f: 'thema_main', label: 'Main Thema', place: 'AJCD' }, { f: 'thema_other', label: 'Other Thema' },
  ]],
  ['links', 'Pictures and links', [
    { f: 'cover_image_url', label: 'Cover picture link', wide: true, mode: 'url' }, { f: 'book_url', label: 'Page on your website', wide: true, mode: 'url' },
    { f: 'sample_image_urls', label: 'Inside picture links', area: 3, wide: true, hint: 'Separate them with semicolons.' },
  ]],
  ['trade', 'Trade terms', [
    { f: 'wholesale_discount_pct', label: 'Shop discount, %', place: String(publisher.default_wholesale_discount_pct || ''), mode: 'decimal', hint: 'Leave empty for your usual.' },
    { f: 'returnable', label: 'Returns', choices: YES_NO_BLANK },
    { f: 'price_usd', label: 'Price in US$', mode: 'decimal' }, { f: 'price_eur', label: 'Price in €', mode: 'decimal' },
    { f: 'pack_quantity', label: 'Pack quantity', place: '1', mode: 'numeric' },
    { f: 'sales_rights_countries', label: 'Sold in', place: 'WORLD', hint: 'WORLD, or country codes like CA US.' },
  ]],
];

/** @type {(choice: any[], chosen: any) => string} */
const option = ([value, label], chosen) => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}>${escapeHtml(label)}</option>`;
const fieldId = (f) => `bk-f-${f}`;

function fieldHtml(def, record, book) {
  const id = fieldId(def.f);
  const value = String(record[def.f] ?? '');
  if (def.people) return `<fieldset class="form-group bk-wide bk-people" id="${id}"><legend>People</legend><div id="bk-people-rows">${parsePeople(record.people).map(personHtml).join('')}</div><button type="button" class="btn" data-action="booknet.addPerson">Add a person</button></fieldset>`;
  if (def.check) return `<label class="bk-check bk-wide" for="${id}"><input type="checkbox" id="${id}"${record[def.f] ? ' checked' : ''}><span>${def.label}</span></label>`;
  if (def.languages) {
    const on = new Set(value.toLowerCase().split(/[\s;,]+/));
    return `<fieldset class="form-group bk-wide" id="${id}"><legend>${def.label}</legend><div class="bk-langs">${LANGUAGE_CHOICES.map(([code, name]) => `<label class="bk-check"><input type="checkbox" value="${code}"${on.has(code) ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></fieldset>`;
  }
  const fromApp = def.app ? String(def.app(book) || '') : '';
  const hint = def.app && fromApp ? 'Leave empty to follow the app.' : def.hint || '';
  const attrs = `id="${id}"${hint ? ` aria-describedby="${id}-hint"` : ''}`;
  const place = fromApp ? `${fromApp} (from the app)` : def.place || '';
  const choices = def.country ? [['', 'Choose a country'], ...countryOptions().map((c) => [c.code, c.name])] : def.choices;
  const shown = def.f === 'publication_date' ? showDate(value) : def.f === 'isbn13' ? showIsbn(value) : value;
  const input = choices ? `<select ${attrs}>${choices.map((c) => option(c, value)).join('')}</select>`
    : def.area ? `<textarea ${attrs} rows="${def.area}">${escapeHtml(value)}</textarea>`
      : `<input type="text" ${attrs} value="${escapeHtml(shown)}" placeholder="${escapeHtml(place)}"${def.mode ? ` inputmode="${def.mode}"` : ''} autocomplete="off">`;
  return `<div class="form-group${def.wide ? ' bk-wide' : ''}"><label for="${id}">${def.label}</label>${input}${hint ? `<p class="bk-hint" id="${id}-hint">${hint}</p>` : ''}</div>`;
}

const personHtml = (p) => `<div class="bk-person" data-country="${escapeHtml(p.country || '')}">
    <select aria-label="Role" data-p="role">${ROLE_CHOICES.map((c) => option(c, p.role)).join('')}</select>
    <input type="text" aria-label="First names" placeholder="First names" data-p="first" value="${escapeHtml(p.first || '')}" autocomplete="off">
    <input type="text" aria-label="Last name" placeholder="Last name" data-p="last" value="${escapeHtml(p.last || '')}" autocomplete="off">
    <input type="text" aria-label="Website" placeholder="Website (optional)" inputmode="url" data-p="website" value="${escapeHtml(p.website || '')}" autocomplete="off">
    <button type="button" class="btn bk-remove" data-action="booknet.removePerson" aria-label="Remove ${escapeHtml(`${p.first || ''} ${p.last || ''}`.trim() || 'this person')}">Remove</button>
  </div>`;

/** Open one title's details. `at` names the section to unfold. */
function openEditor(id, at = '') {
  const entry = entryFor(id);
  if (!entry) return;
  editing = entry;
  const wants = at || SECTIONS.find(([, , defs]) => defs.some((d) => entry.blocks.some((b) => b.field === d.f)))?.[0] || 'sale';
  $('bk-edit-title').textContent = nameOf(entry);
  $('bk-edit-lead').textContent = entry.record.leaveOut ? 'Left out of the file, because you chose to.'
    : entry.blocks.length ? entry.blocks.map((b) => b.text).join(' ') : entry.tips.length ? `${entry.tips.map((t) => t.text).join('. ')}. The file still works without that.` : 'Nothing is missing.';
  draw($('bk-edit-fields'), SECTIONS.map(([key, label, defs]) => {
    const short = entry.blocks.some((b) => defs.some((d) => d.f === b.field));
    return `<details class="bk-fold" data-part="${key}"${key === wants ? ' open' : ''}><summary>${label}${short && !entry.record.leaveOut ? '<span class="pill amber">Needed</span>' : ''}</summary><div class="bk-grid">${defs.map((d) => fieldHtml(d, entry.record, entry.book)).join('')}</div></details>`;
  }).join(''));
  openM('booknet-edit');
}

function readPeople() {
  return [...document.querySelectorAll('#bk-people-rows .bk-person')].map((row) => {
    const get = (p) => row.querySelector(`[data-p="${p}"]`).value.trim();
    return { role: get('role'), first: get('first'), last: get('last'), website: get('website'), country: row.dataset.country || '' };
  }).filter((p) => p.first || p.last || p.website);
}

/** The form's values, tidied the way they are stored. A value that can't be read stays as typed, so the check can point at it. */
function readForm() {
  const out = {};
  for (const def of SECTIONS.flatMap(([, , defs]) => defs)) {
    const el = $(fieldId(def.f));
    if (def.people) out.people = readPeople();
    else if (def.check) out[def.f] = el.checked;
    else if (def.languages) out[def.f] = [...el.querySelectorAll('input:checked')].map((i) => i.value).join(';');
    else out[def.f] = (el.value.trim() && TIDY[def.f]?.(el.value)) || el.value.trim();
  }
  // Languages the page has no box for stay on the record.
  const known = LANGUAGE_CHOICES.map(([code]) => code);
  const others = String(editing.record.languages || '').toLowerCase().split(/[\s;,]+/).filter((c) => c && !known.includes(c));
  out.languages = [...out.languages.split(';').filter(Boolean), ...others].join(';');
  return out;
}

/** Only what was changed, so a value another device edited meanwhile isn't put back. */
function changedFields(form, record) {
  const was = (f) => (f === 'people' ? parsePeople(record.people) : f === 'leaveOut' ? Boolean(record.leaveOut) : String(record[f] ?? '').replace(/\r\n?/g, '\n').trim());
  const same = (f) => (f === 'languages' ? [...String(record[f] ?? '').split(';')].sort().join() === form[f].split(';').sort().join() : JSON.stringify(form[f]) === JSON.stringify(was(f)));
  return Object.fromEntries(Object.entries(form).filter(([f]) => !same(f)));
}

/** Save changed details on one title, over what is stored now. True when it was saved. */
export async function saveDetails(id, patch) {
  const target = entryFor(id);
  if (!target || !await changeFeed((latest) => ({ ...latest, records: withRecord(latest.records, target, patch) }))) return false;
  showToast('Saved. It goes into your next BookNet file.', 'ok', 3500);
  drawPage();
  return true;
}

async function saveEditor() {
  if (!editing) return;
  const form = readForm();
  const modal = $('m-booknet-edit');
  clearFieldErrors(modal);
  const usedIsbns = new Map(read().filter((e) => e.included && e.id !== editing.id).map((e) => [e.title.isbn13, e.title.title]));
  const { blocks } = checkTitle(resolveTitle({ ...editing.record, ...form }, editing.book, editing.count), { book: editing.book, usedIsbns });
  // A missing answer can wait (the page says what's missing); a wrong one can't be saved.
  const wrong = blocks.filter((b) => (b.field === 'people' ? form.people.length : String(form[b.field] ?? '')));
  if (wrong.length) {
    for (const b of wrong) {
      $(fieldId(b.field))?.closest('details')?.setAttribute('open', '');
      fieldError(fieldId(b.field), b.text);
    }
    const first = $(fieldId(wrong[0].field));
    (first?.matches('fieldset') ? first.querySelector('input, select') : first)?.focus();
    return;
  }
  const patch = changedFields(form, editing.record);
  if (Object.keys(patch).length) {
    if (!await saveDetails(editing.id, patch)) return;
  }
  closeM('booknet-edit');
  editing = null;
  drawPage();
}

/** Read the saved details afresh, for the assistant. */
export async function openBookNetDetails() { feed = await readFeed(); }
/** Every title as it stands, the next file's number and how many changed since the last file (null before the first). */
export function bookNetNow() {
  if (!feed) return null;
  const entries = read();
  const { prints } = buildOnix({ titles: entries.filter((e) => e.included), publisher, number: 0, sentAt: new Date(0) });
  const since = changesSince(feed.last?.prints, prints);
  const touched = since ? [...since.added, ...since.changed] : [];
  return { entries, last: feed.last || null, touched: entries.filter((e) => touched.includes(recordReference(e.record, publisher))).map((e) => e.id), number: nextNumber(), changed: since && since.added.length + since.changed.length + since.gone.length };
}

/** One of the app's books as BookNet's file has it: undefined before the details are read, null when it isn't there. @param {string} bookId */
export const bookNetEntry = (bookId) => (feed ? read().find((e) => e.book?.id === bookId) || null : undefined);

/** One title's details, from the phone's own list. @param {string} id @param {string} [at] */
export function openBookNetEntry(id, at) { wire(); openEditor(id, at); }

/** From the Edit book form: BookNet's page with that book's details open. */
async function openBookNetFor(bookId) {
  switchTab('booknet');
  if (!feed) await renderBookNet();
  const entry = feed && read().find((e) => e.book?.id === bookId);
  if (entry) openEditor(entry.id);
}

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'booknet.reload': () => renderBookNet(),
    'booknet.download': () => download(),
    'booknet.edit': (el) => openEditor(el.dataset.id, el.dataset.at),
    'booknet.useApp': (el) => settleDifference(el.dataset.id, el.dataset.field, 'app'),
    'booknet.keep': (el) => settleDifference(el.dataset.id, el.dataset.field, 'keep'),
    'booknet.isbnToApp': (el) => addIsbnToApp(el.dataset.id),
    'booknet.addPerson': () => {
      $('bk-people-rows').insertAdjacentHTML('beforeend', personHtml({ role: 'A08' }));
      $('bk-people-rows').lastElementChild.querySelector('[data-p="first"]').focus();
    },
    'booknet.removePerson': (el) => { el.closest('.bk-person').remove(); },
    'booknet.save': () => saveEditor(),
    'booknet.cancel': () => attemptCloseModal('booknet-edit'),
  });
}

export { checkWords, nameOf, openBookNetFor, refreshBookNet, renderBookNet };
