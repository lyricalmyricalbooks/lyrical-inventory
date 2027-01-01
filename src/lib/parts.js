// The finished parts every screen is built from: page, tiles, filters, table, form, pop-up, menu, empty page, notice.
//
// A new screen calls these; it never writes its own <table>, pop-up or empty page (tests/parts.test.js counts the old ones
// and lets the count only fall). The look is src/styles/one-parts.css, the same file in the website's admin, which draws
// the same markup from React. Every text is escaped here. A part that has one main button takes one, so a screen can't
// grow two. `node scripts/parts-page.mjs out.html` shows them all; docs/design/taste.md says what the owner likes.
import { on } from './actions.js';
import { escapeHtml as esc } from './html.js';
import { moreIconHtml as icon } from './more-icons.js';

/** @typedef {{ label: string, press: any[], icon?: string, danger?: boolean, off?: boolean, busy?: boolean }} Press  press: [function, ...values] */
/** @typedef {'plain' | 'good' | 'waiting' | 'bad'} Tone */
/** @typedef {'mint' | 'sky' | 'lilac' | 'apricot'} Tint */

const does = (/** @type {any[]} */ press) => on.click(...press);
const chip = (/** @type {string} */ name, /** @type {Tint} */ tint) => `<span class="pt-ic is-${tint}" aria-hidden="true">${icon(name)}</span>`;
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>';

/** @param {Press} b @param {string} [kind] 'is-main' for the one next step */
export function buttonHtml(b, kind = '') {
  const look = ['pt-btn', kind, b.danger && 'is-danger', b.busy && 'is-busy'].filter(Boolean).join(' ');
  return `<button type="button" class="${look}"${b.off || b.busy ? ' disabled' : ''}${b.busy ? ' aria-busy="true"' : ''} ${does(b.press)}>${b.icon && !b.busy ? icon(b.icon) : ''}${esc(b.label)}</button>`;
}

/** A short word about a row: paid, late, 3 left. @param {string} text @param {Tone} [tone] */
export const statusHtml = (text, tone = 'plain') => `<span class="pt-status is-${tone}">${esc(text)}</span>`;

/** The top of a page: its name, one line, the one black button, and More. @param {{ title: string, line?: string, main?: Press, more?: string }} h */
export const headHtml = ({ title, line = '', main, more = '' }) => `<header class="pt-head"><div><h1>${esc(title)}</h1>${line ? `<p>${esc(line)}</p>` : ''}</div>${main || more ? `<div class="pt-acts">${more}${main ? buttonHtml(main, 'is-main') : ''}</div>` : ''}</header>`;

/** A book by its cover: its picture when there is one, else its colour and title. @param {{ title: string, author?: string, tint?: Tint, picture?: string, size?: 'small' | 'large' }} b */
export const coverHtml = ({ title, author = '', tint = 'mint', picture, size }) => (picture
  ? `<img class="pt-cover${size ? ` is-${size}` : ''}" src="${esc(picture)}" alt="" loading="lazy">`
  : `<span class="pt-cover is-${tint}${size ? ` is-${size}` : ''}" aria-hidden="true"><b>${esc(title)}</b><small>${esc(author)}</small></span>`);

/** Up to three of the books a row, a menu or a question is about, one over the other. @param {string[]} covers @param {boolean} [big] */
export const stackHtml = (covers, big = false) => `<span class="pt-stack${big ? ' is-big' : ''}" aria-hidden="true">${covers.slice(0, 3).join('')}</span>`;

/** A person or a shop by its first letter, where there is no book to show. Grey, so the colours stay free to mean something. @param {string} name */
export const initialHtml = (name) => `<span class="pt-initial" aria-hidden="true">${esc([...name.replace(/^The /, '').trim()][0] || '?')}</span>`;

/** Figures worth seeing big, four at most. `waiting` colours the one that waits for the owner; `bars` makes one the dark tile
 *  with its months drawn in it, the best one lit, and its first and last month named (`ends`). A tile about a book takes the book's own colour (`book`) and shows its `cover` instead of an icon.
 *  @param {Array<{ label: string, value: string | number, sub?: string, icon?: string, tint?: Tint, cover?: string, book?: Tint, waiting?: boolean, bars?: number[], ends?: [string, string] }>} tiles */
export const tilesHtml = (tiles) => `<div class="pt-tiles">${tiles.slice(0, 4).map((t) => {
  const most = Math.max(1, ...(t.bars || []));
  const side = t.bars ? `<span class="pt-months" aria-hidden="true"><span class="pt-bars">${t.bars.map((n) => `<i${n === most ? ' class="is-best"' : ''} style="--at:${Math.round((n / most) * 100)}"></i>`).join('')}</span>${t.ends ? `<small><span>${esc(t.ends[0])}</span><span>${esc(t.ends[1])}</span></small>` : ''}</span>` : t.cover || chip(t.icon || 'analytics', t.tint || 'sky');
  const look = ['pt-tile', t.waiting && 'is-waiting', t.bars && 'is-strong', t.book && `is-book is-${t.book}`].filter(Boolean).join(' ');
  return `<div class="${look}"><span class="pt-tile-label">${esc(t.label)}</span>${side}<strong class="pt-tile-value${String(t.value).length > 9 ? ' is-long' : ''}">${esc(String(t.value))}</strong><span class="pt-tile-sub">${esc(t.sub || '')}</span></div>`;
}).join('')}</div>`;

/** A paper the job is about: who it is from, its amount, and a stamp. @param {{ name: string, amount: string, stamp?: string }} a */
export const paperHtml = ({ name, amount, stamp }) => `<span class="pt-paper"><b>${esc(name)}</b><i></i><i style="--w:64%"></i><i style="--w:78%"></i>${stamp ? `<span>${esc(stamp)}</span>` : ''}<em>${esc(amount)}</em></span>`;

/** The one thing that waits for the owner: the amount or the count, what it is, the things it is about drawn beside it (`papers`,
 *  two at most), and what to press. While it is up, its button is the page's black one. @param {{ big: string, title: string, line?: string, papers?: string[], main: Press, others?: Press[] }} j */
export const jobHtml = ({ big, title, line = '', papers = [], main, others = [] }) => `<section class="pt-job"><div class="pt-job-say"><strong>${esc(big)}</strong><h2>${esc(title)}</h2>${line ? `<p>${esc(line)}</p>` : ''}</div>${papers.length ? `<div class="pt-papers" aria-hidden="true">${papers.slice(0, 2).join('')}</div>` : ''}<div class="pt-job-acts">${buttonHtml(main, 'is-main')}${others.map((o) => buttonHtml(o)).join('')}</div></section>`;

/** The top of a book's own page, in the book's colour. @param {{ cover: string, tint: Tint, title: string, line?: string, main?: Press, more?: string }} b */
export const bandHtml = ({ cover, tint, title, line = '', main, more = '' }) => `<header class="pt-band is-${tint}">${cover}<div><h1>${esc(title)}</h1>${line ? `<p>${esc(line)}</p>` : ''}</div>${main || more ? `<div class="pt-acts">${more}${main ? buttonHtml(main, 'is-main') : ''}</div>` : ''}</header>`;

/** How far along: 17 of 42 sold. @param {number} done @param {number} all @param {string} word */
export const meterHtml = (done, all, word) => `<span class="pt-meter"><span><b>${done}</b> of ${all} ${esc(word)}</span><i aria-hidden="true" style="--at:${all ? Math.min(100, Math.round((done / all) * 100)) : 0}"></i></span>`;

/** One row that narrows a list: pills with their counts, and a search box.
 *  @param {{ name?: string, pills?: Array<{ label: string, count?: number, on?: boolean, press: any[] }>, search?: { id: string, label: string } }} tools */
export function toolsHtml({ name = 'Show', pills = [], search }) {
  const row = pills.map((p) => `<button type="button" class="pt-pill" aria-pressed="${!!p.on}" ${does(p.press)}>${esc(p.label)}${p.count == null ? '' : ` <b>${p.count}</b>`}</button>`).join('');
  return `<div class="pt-tools"><div class="pt-pills" role="group" aria-label="${esc(name)}">${row}</div>${search ? `<label class="pt-search">${icon('search')}<input class="pt-input" type="search" id="${esc(search.id)}" placeholder="${esc(search.label)}" aria-label="${esc(search.label)}"></label>` : ''}</div>`;
}

/** A name with a quieter line under it, and a picture before it. `picture` is markup from features/bento.js.
 *  @param {{ name: string, line?: string, picture?: string }} who */
export const namedHtml = ({ name, line = '', picture = '' }) => `<span class="pt-named">${picture}<span><strong>${esc(name)}</strong>${line ? `<small>${esc(line)}</small>` : ''}</span></span>`;

/** A list: names left, figures right and lined up, one quiet button at the end. With little room each row is a card.
 *  `cell` gives plain words, `html` the markup of another part. A `kind` says what a column is; `quiet` hides its heading.
 *  @template T @param {{ title: string, rows: T[], empty: string, columns: Array<{ head: string, kind?: 'number' | 'total' | 'meter' | 'press', quiet?: boolean, cell?: (row: T) => any, html?: (row: T) => string }> }} t */
export function listHtml({ title, rows, columns, empty }) {
  if (!rows.length) return empty;
  const look = { number: 'is-number', total: 'is-number is-total', meter: 'is-meter', press: 'is-press' };
  const cls = (/** @type {{ kind?: 'number' | 'total' | 'meter' | 'press' }} */ c) => (c.kind ? ` class="${look[c.kind]}"` : '');
  const heads = columns.map((c) => `<th scope="col"${cls(c)}>${c.quiet ? `<span class="sr-only">${esc(c.head)}</span>` : esc(c.head)}</th>`).join('');
  const line = (/** @type {T} */ row) => `<tr>${columns.map((c) => `<td${cls(c)}${c.quiet ? '' : ` data-label="${esc(c.head)}"`}>${c.html ? c.html(row) : esc(String(c.cell?.(row) ?? ''))}</td>`).join('')}</tr>`;
  return `<div class="pt-list"><table><caption class="sr-only">${esc(title)}</caption><thead><tr>${heads}</tr></thead><tbody>${rows.map(line).join('')}</tbody></table></div>`;
}

/** @typedef {{ id: string, label: string, hint?: string, wrong?: string, fix?: Press, value?: string | number, type?: string, example?: string, wide?: boolean, optional?: boolean, choices?: Array<[string, string, string?]>, press?: string }} Field  `fix` puts right what is `wrong` with one press. `type: 'count'` has minus and plus; `press` names the function that they, or a choice of up to four, call; a choice is [value, words, icon] */

/** One question: its name above, a hint below, and what is wrong in the hint's place. @param {Field} f */
export function fieldHtml(f) {
  const id = esc(f.id), note = f.wrong || f.hint, few = !!f.choices && f.choices.length <= 4;
  const ties = `id="${id}"${note ? ` aria-describedby="${id}-note"` : ''}${f.wrong ? ' aria-invalid="true"' : ''}`;
  const is = (/** @type {string} */ v) => String(f.value) === v;
  const name = `${esc(f.label)}${f.optional ? ' <i>Optional</i>' : ''}`;
  let box = `<input class="pt-input" ${ties} type="${esc(f.type || 'text')}" value="${esc(String(f.value ?? ''))}" placeholder="${esc(f.example || '')}">`;
  if (f.type === 'count') box = `<div class="pt-count"><button type="button" aria-label="One less" ${f.press ? on.click(f.press, -1) : ''}>−</button><input class="pt-input" ${ties} type="number" inputmode="numeric" min="0" value="${esc(String(f.value ?? ''))}"><button type="button" aria-label="One more" ${f.press ? on.click(f.press, 1) : ''}>+</button></div>`;
  if (f.type === 'note') box = `<textarea class="pt-input" ${ties} rows="3" placeholder="${esc(f.example || '')}">${esc(String(f.value ?? ''))}</textarea>`;
  if (f.choices) box = `<select class="pt-input" ${ties}>${f.choices.map(([v, words]) => `<option value="${esc(v)}"${is(v) ? ' selected' : ''}>${esc(words)}</option>`).join('')}</select>`;
  if (few) box = `<div class="pt-choice${f.choices?.[0][2] ? ' has-icons' : ''}" role="group" aria-labelledby="${id}-name" ${ties}>${(f.choices || []).map(([v, words, pic]) => `<button type="button" aria-pressed="${is(v)}" ${f.press ? on.click(f.press, v) : ''}>${pic ? icon(pic) : ''}${esc(words)}</button>`).join('')}</div>`;
  return `<div class="pt-field${f.wide ? ' is-wide' : ''}${f.wrong ? ' is-wrong' : ''}">${few ? `<span class="pt-label" id="${id}-name">${name}</span>` : `<label class="pt-label" for="${id}">${name}</label>`}${box}${note ? `<span class="pt-hint" id="${id}-note">${esc(note)}${f.wrong && f.fix ? `<button type="button" class="pt-fix" ${does(f.fix.press)}>${esc(f.fix.label)}</button>` : ''}</span>` : ''}</div>`;
}

/** Questions two to a row, a wide one across both. @param {Field[]} fields */
export const formHtml = (fields) => `<div class="pt-form"><div class="pt-fields">${fields.map(fieldHtml).join('')}</div></div>`;

/** @typedef {{ cover: string, tint: Tint, title: string, line?: string, change?: Press }} AboutBook */

/** What is inside a pop-up: the name of the button that opened it, one line, the questions, and one main button.
 *  A pop-up about a book (`book`) opens in that book's colour. `aside` is the one other thing to do here, such as removing it;
 *  `sum` is the total beside the button. While an answer is wrong, turn `main` off. A `question` has two buttons and no cross, and may show the books it is about (`stack`).
 *  @param {{ id: string, title: string, line?: string, book?: AboutBook, stack?: string, body: string, main: Press, cancel?: string, aside?: Press, sum?: [string, string], question?: boolean }} p */
export function popupHtml({ id, title, line = '', book, stack = '', body, main, cancel = 'Cancel', aside, sum, question = false }) {
  const close = ['attemptCloseModal', id];
  const look = ['pt-popup', question && 'is-question', book && `is-book is-${book.tint}`].filter(Boolean).join(' ');
  const top = `<div class="pt-popup-top"><div><h2 id="${esc(id)}-title">${esc(title)}</h2>${line ? `<p>${esc(line)}</p>` : ''}</div>${question ? '' : `<button type="button" class="pt-close" aria-label="Close" ${does(close)}>${CROSS}</button>`}</div>`;
  const about = book ? `<div class="pt-popup-book">${book.cover}<div><strong>${esc(book.title)}</strong>${book.line ? `<p>${esc(book.line)}</p>` : ''}</div>${book.change ? buttonHtml(book.change) : ''}</div>` : '';
  const end = `<div class="pt-popup-end">${sum ? `<span class="pt-sum"><span>${esc(sum[0])}</span><b>${esc(sum[1])}</b></span>` : ''}${aside ? buttonHtml(aside, 'is-aside') : ''}${buttonHtml({ label: cancel, press: close })}${buttonHtml(main, 'is-main')}</div>`;
  return `<div class="${look}" role="dialog" aria-modal="true" aria-labelledby="${esc(id)}-title">${stack}${top}${about}<div class="pt-popup-body">${body}</div>${end}</div>`;
}

/** The rare jobs, behind one button. What can't be undone comes last. `about` names the row it belongs to. @param {{ id: string, label?: string, about?: string, items: Press[] }} m */
export function menuHtml({ id, label = 'More', about = '', items }) {
  const line = (/** @type {Press} */ i) => `<button type="button"${i.danger ? ' class="is-danger"' : ''} popovertarget="${esc(id)}" popovertargetaction="hide"${i.off ? ' disabled' : ''} ${does(i.press)}><span class="pt-ic" aria-hidden="true">${icon(i.icon || 'pencil')}</span>${esc(i.label)}</button>`;
  const inOrder = [...items.filter((i) => !i.danger), ...items.filter((i) => i.danger)];
  return `<button type="button" class="pt-btn" popovertarget="${esc(id)}">${esc(label)}${icon('chevron-down')}</button><div id="${esc(id)}" class="cl-menu pt-menu" popover>${about}${inOrder.map(line).join('')}</div>`;
}

/** Nothing here yet, or it could not be fetched: what will be here, and the one way on.
 *  With `shelf`, up to three of the shop's own books stand beside the words on a page in `tint`.
 *  @param {{ icon?: string, tint?: Tint, shelf?: string[], title: string, line: string, main?: Press, other?: Press }} e */
export function emptyHtml({ icon: pic, tint = 'mint', shelf, title, line, main, other }) {
  const acts = main || other ? `<div class="pt-empty-acts">${main ? buttonHtml(main, 'is-main') : ''}${other ? buttonHtml(other) : ''}</div>` : '';
  const words = `<h2>${esc(title)}</h2><p>${esc(line)}</p>${acts}`;
  if (shelf?.length) return `<div class="pt-empty has-shelf is-${tint}"><div>${words}</div><div class="pt-shelf" aria-hidden="true">${shelf.slice(0, 3).join('')}</div></div>`;
  return `<div class="pt-empty${tint === 'apricot' ? ' is-apricot' : ''}">${chip(pic || 'books', tint)}${words}</div>`;
}

/** One line about something that happened or waits, with its own fix; about one book, with its small cover. @param {{ text: string, line?: string, cover?: string, tone?: Tone, press?: Press }} n */
export const noticeHtml = ({ text, line = '', cover = '', tone = 'waiting', press }) => `<div class="pt-notice is-${tone}" role="${tone === 'bad' ? 'alert' : 'status'}">${cover}<p><strong>${esc(text)}</strong>${esc(line)}</p>${press ? buttonHtml(press) : ''}</div>`;

/** A list on its way. @param {string} what such as "your bookshops" @param {number} [rows] */
export const waitHtml = (what, rows = 4) => `<div class="pt-wait" role="status"><span class="sr-only">Getting ${esc(what)}</span>${'<div aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>'.repeat(rows)}</div>`;

/** A page in its order: top, what needs you, figures, one row of tools, the list. A `job` takes the biggest place, with the
 *  figures in a column beside it. @param {{ head?: string, notice?: string, job?: string, tiles?: string, tools?: string, body: string }} p */
export const pageHtml = ({ head = '', notice = '', job = '', tiles = '', tools = '', body }) => `<div class="pt-page">${head}${notice}${job ? `<div class="pt-lead">${job}${tiles}</div>` : tiles}${tools}${body}</div>`;
