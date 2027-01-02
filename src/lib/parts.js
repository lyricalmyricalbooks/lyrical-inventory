// The finished parts every screen is built from: page top, tiles, list, form, pop-up, question, menu, first page, notice.
//
// A new screen calls these; it never writes its own <table>, pop-up or empty page (tests/parts.test.js counts the old ones
// and lets the count only fall). The look is src/styles/one-parts.css, the same file in the website's admin, which draws
// the same markup from React (riso/parts.tsx). Every text is escaped here. A part that has one main button takes one, so a
// screen can't grow two. `node scripts/parts-page.mjs out.html` shows them all; docs/design/taste.md says what the owner likes.
// Where a book is named, pass its cover from features/bento.js (`coverHtml(book)`), which carries the website's photo.
import { on } from './actions.js';
import { escapeHtml as esc } from './html.js';
import { moreIconHtml as icon } from './more-icons.js';
import { ONE_ART } from './one-art.js';

/** @typedef {{ label: string, short?: string, press?: any[], data?: string, icon?: string, danger?: boolean, quiet?: boolean, off?: boolean, busy?: boolean }} Press  press: [function, ...values]; `data` is a ready attribute instead (data-action="nav.tab"); `short` is for a phone's list row; `quiet` is an underlined word for the least likely choice */
/** @typedef {'plain' | 'good' | 'waiting' | 'bad'} Tone */
/** @typedef {'mint' | 'sky' | 'lilac' | 'apricot'} Tint  mint is money, sky is stock, lilac is people, apricot waits for the owner */
/** @typedef {keyof typeof ONE_ART} Art */

const does = (/** @type {{ press?: any[], data?: string }} */ b) => (b.press ? on.click(...b.press) : b.data || '');
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>';
const tinted = (/** @type {string | undefined} */ tint) => (tint ? ` is-tint is-${tint}` : '');

/** @param {Press} b @param {string} [kind] 'is-main' for the one next step, 'is-small' */
export function buttonHtml(b, kind = '') {
  const look = ['pt-btn', kind, b.danger && 'is-danger', b.quiet && 'is-link', b.busy && 'is-busy'].filter(Boolean).join(' ');
  const words = b.short ? `<span class="pt-short" aria-hidden="true">${esc(b.short)}</span><span class="pt-long">${esc(b.label)}</span>` : esc(b.label);
  return `<button type="button" class="${look}"${b.short ? ` aria-label="${esc(b.label)}"` : ''}${b.off || b.busy ? ' disabled' : ''}${b.busy ? ' aria-busy="true"' : ''} ${does(b)}>${b.icon && !b.busy ? icon(b.icon) : ''}${words}</button>`;
}
const buttons = (/** @type {Press | undefined} */ main, /** @type {Array<Press | undefined>} */ ...others) => `${main ? buttonHtml(main, 'is-main') : ''}${others.map((o) => (o ? buttonHtml(o) : '')).join('')}`;

/** A short word about a row: paid, late, 3 left. @param {string} text @param {Tone} [tone] */
export const statusHtml = (text, tone = 'plain') => `<span class="pt-status is-${tone}">${esc(text)}</span>`;

/** A drawn cover, for a book that isn't in the catalogue. @param {{ title: string, author?: string, tint?: Tint }} b */
export const coverHtml = ({ title, author = '', tint = 'mint' }) => `<span class="pt-cover is-${tint}"><b>${esc(title)}</b><small>${esc(author)}</small></span>`;
/** One cover at the size of the part it stands in. @param {string} cover markup */
export const bookHtml = (cover) => `<span class="pt-book" aria-hidden="true">${cover}</span>`;
/** Up to three books, one over the other. @param {string[]} covers */
export const stackHtml = (covers) => `<span class="pt-stack" aria-hidden="true">${covers.slice(0, 3).map(bookHtml).join('')}</span>`;
/** A person or a shop by its first letters, where there is no book to show. @param {string} name */
export const initialHtml = (name) => `<span class="pt-initial" aria-hidden="true">${esc(name.replace(/^The /, '').split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => [...w][0].toUpperCase()).join('') || '?')}</span>`;
/** A small drawing of what the place is about. @param {Art} name */
export const artHtml = (name) => `<svg class="pt-art" viewBox="0 0 140 100" aria-hidden="true">${ONE_ART[name]}</svg>`;

/** The top of a page: its picture, its name, one line, the one black button, and More. A book's own page gives `cover` and its
 *  colour instead of an icon, and stands on that colour.
 *  @param {{ title: string, line?: string, icon?: string, tint?: Tint, cover?: string, main?: Press, more?: string }} h */
export function headHtml({ title, line = '', icon: pic, tint = 'sky', cover, main, more = '' }) {
  const picture = cover ? bookHtml(cover) : pic ? `<span class="pt-mark${tinted(tint)}" aria-hidden="true">${icon(pic)}</span>` : '';
  return `<header class="pt-head"><div class="pt-head-in${cover ? tinted(tint) : ''}">${picture}<div class="pt-head-say"><h1>${esc(title)}</h1>${line ? `<p>${esc(line)}</p>` : ''}</div>${main || more ? `<div class="pt-acts">${more}${buttons(main)}</div>` : ''}</div></header>`;
}

/** @typedef {{ name: string, amount: string, late: string }} Late  someone who is late: an invoice is drawn for each, two at most */
/** @typedef {{ title: string, aside?: string, big: string | number, unit?: string, note?: string, tint?: Tint, late?: Late[], covers?: string[], bars?: number[], ends?: [string, string], art?: Art, main?: Press, other?: Press }} Tile */

/** What matters, as tiles: the first is twice as wide. Apricot is for what waits for the owner, and a tile holds one of: late
 *  invoices, covers, months as bars (the last is now), or a small drawing.
 *  @param {{ name?: string, tiles: Tile[] }} b */
export const boardHtml = ({ name = 'At a glance', tiles }) => `<section class="pt-board" aria-label="${esc(name)}"><div class="pt-board-in" style="--pt-more:${Math.min(3, Math.max(1, tiles.length - 1))}">${tiles.slice(0, 4).map(tileHtml).join('')}</div></section>`;

/** @param {Tile} t */
export function tileHtml(t) {
  const late = (t.late || []).slice(0, 2), most = Math.max(1, ...(t.bars || []));
  const big = String(t.big);
  return `<div class="pt-tile${tinted(t.tint)}${late.length ? ' has-papers' : ''}"><div class="pt-tile-top"><h2>${esc(t.title)}</h2>${t.aside ? `<p class="pt-tile-aside">${esc(t.aside)}</p>` : ''}</div>
    <p class="pt-big${big.length > 8 ? ' is-long' : ''}">${esc(big)}${t.unit ? ` <small>${esc(t.unit)}</small>` : ''}</p>${t.note ? `<p class="pt-tile-note">${esc(t.note)}</p>` : ''}${
    late.length ? `<ul class="pt-who">${late.map((w) => `<li>${initialHtml(w.name)}<span><strong>${esc(w.name)}</strong><small>${esc(w.amount)}, ${esc(w.late)}</small></span></li>`).join('')}</ul><div class="pt-papers" aria-hidden="true">${late.map(paperHtml).join('')}</div>` : ''}${
    t.covers?.length ? stackHtml(t.covers) : ''}${
    t.bars ? `<div class="pt-chart" aria-hidden="true"><span class="pt-bars">${t.bars.map((n) => `<i style="--at:${Math.round((n / most) * 100)}"></i>`).join('')}</span>${t.ends ? `<small><span>${esc(t.ends[0])}</span><b>${esc(t.ends[1])}</b></small>` : ''}</div>` : ''}${
    t.art ? artHtml(t.art) : ''}${t.main || t.other ? `<div class="pt-tile-foot">${buttons(t.main, t.other)}</div>` : ''}</div>`;
}

/** An invoice, drawn. @param {Late} a */
const paperHtml = ({ name, amount, late }) => `<span class="pt-paper"><b>${esc(name)}</b><i></i><i style="--w:64%"></i><span>${esc(late)}</span><em>${esc(amount)}</em></span>`;

/** A name with a quieter line under it, and its books or a letter before it. @param {{ name: string, line?: string, picture?: string }} who */
export const namedHtml = ({ name, line = '', picture = '' }) => `<span class="pt-named">${picture}<span><strong>${esc(name)}</strong>${line ? `<small>${esc(line)}</small>` : ''}</span></span>`;
/** An amount and what it is waiting for. Nothing owed is said in grey. @param {string} big @param {string} [line] */
export const figureHtml = (big, line = '') => `<span class="pt-figure">${big ? `<strong>${esc(big)}</strong>` : '<span class="is-none">Nothing</span>'}${line ? `<small>${esc(line)}</small>` : ''}</span>`;
/** Two shares of one thing, drawn and in words: 25 on their shelf, 17 sold. @param {number} first @param {number} second @param {string} words */
export const partsHtml = (first, second, words) => `<span class="pt-parts"><i aria-hidden="true">${first > 0 ? `<i style="--n:${first}"></i>` : ''}${second > 0 ? `<i style="--n:${second}"></i>` : ''}</i><small>${esc(words)}</small></span>`;

/** What narrows a list: pills with their counts, and a search box. It is the top of the list's own card.
 *  @param {{ name?: string, pills?: Array<{ label: string, count?: number, on?: boolean, press: any[] }>, search?: { id: string, label: string, value?: string }, more?: string }} tools */
export function toolsHtml({ name = 'Show', pills = [], search, more = '' }) {
  const row = pills.map((p) => `<button type="button" class="pt-pill" aria-pressed="${!!p.on}" ${does(p)}>${esc(p.label)}${p.count == null ? '' : ` <b>${p.count}</b>`}</button>`).join('');
  return `<div class="pt-list-top">${row ? `<div class="pt-pills" role="group" aria-label="${esc(name)}">${row}</div>` : ''}${search ? `<label class="pt-search">${icon('search')}<input class="pt-input" type="search" id="${esc(search.id)}" value="${esc(search.value || '')}" placeholder="${esc(search.label)}" aria-label="${esc(search.label)}"></label>` : ''}${more}</div>`;
}

/** A list in one white card: who or what on the left, one small button at the end. `cell` gives plain words, `html` the markup of
 *  another part. `key` is the two names of a column drawn with partsHtml. `kind`: 'number' lines figures up on the right,
 *  'press' is the button, 'wide' is left out on a phone. `quiet` hides the heading. With no rows, `empty` takes its place.
 *  @template T @param {{ title: string, tools?: string, rows: T[], empty: string, columns: Array<{ head: string, key?: [string, string], kind?: 'number' | 'press' | 'wide', quiet?: boolean, cell?: (row: T) => any, html?: (row: T) => string }> }} t */
export function listHtml({ title, tools = '', rows, columns, empty }) {
  if (!rows.length && !tools) return empty;
  const cls = (/** @type {{ kind?: string }} */ c) => (c.kind ? ` class="is-${c.kind}"` : '');
  const heads = columns.map((c) => `<th scope="col"${cls(c)}>${c.quiet ? `<span class="sr-only">${esc(c.head)}</span>` : c.key ? `<span class="pt-key"><span>${esc(c.key[0])}</span><span>${esc(c.key[1])}</span></span>` : esc(c.head)}</th>`).join('');
  const line = (/** @type {T} */ row) => `<tr>${columns.map((c) => `<td${cls(c)}>${c.html ? c.html(row) : esc(String(c.cell?.(row) ?? ''))}</td>`).join('')}</tr>`;
  return `<section class="pt-list" aria-label="${esc(title)}">${tools}${rows.length ? `<table><thead><tr>${heads}</tr></thead><tbody>${rows.map(line).join('')}</tbody></table>` : empty}</section>`;
}

/** @typedef {{ id: string, label: string, hint?: string, wrong?: string | boolean, value?: string | number, max?: number, type?: string, example?: string, wide?: boolean, optional?: boolean, choices?: Array<[string, string]>, press?: string }} Field  `wrong` is what is wrong, or true when a headsHtml under it says so with a fix. `type: 'count'` has minus and plus, which stops at `max`, 'note' is a few lines; `press` names the function that they, or a choice of up to six, call */

/** One question: its name above, a hint below, and what is wrong in the hint's place. @param {Field} f */
export function fieldHtml(f) {
  const id = esc(f.id), wrong = !!f.wrong, note = typeof f.wrong === 'string' ? f.wrong : f.hint, few = !!f.choices && f.choices.length <= 6;
  const ties = `id="${id}"${note ? ` aria-describedby="${id}-note"` : ''}${wrong ? ' aria-invalid="true"' : ''}`;
  const is = (/** @type {string} */ v) => String(f.value) === v;
  const name = `${esc(f.label)}${f.optional ? ' <i>Optional</i>' : ''}`;
  let box = `<input class="pt-input" ${ties} type="${esc(f.type || 'text')}" value="${esc(String(f.value ?? ''))}" placeholder="${esc(f.example || '')}">`;
  if (f.type === 'count') box = `<div class="pt-count"><button type="button" aria-label="One less" ${f.press ? on.click(f.press, -1) : ''}>−</button><input class="pt-input" ${ties} type="number" inputmode="numeric" min="0" value="${esc(String(f.value ?? ''))}"><button type="button" aria-label="One more"${f.max != null && Number(f.value) >= f.max ? ' disabled' : ''} ${f.press ? on.click(f.press, 1) : ''}>+</button></div>`;
  if (f.type === 'note') box = `<textarea class="pt-input" ${ties} rows="3" placeholder="${esc(f.example || '')}">${esc(String(f.value ?? ''))}</textarea>`;
  if (f.choices) box = `<select class="pt-input" ${ties}>${f.choices.map(([v, words]) => `<option value="${esc(v)}"${is(v) ? ' selected' : ''}>${esc(words)}</option>`).join('')}</select>`;
  if (few) box = `<div class="pt-chips" role="group" aria-labelledby="${id}-name" ${ties}>${(f.choices || []).map(([v, words]) => `<button type="button" aria-pressed="${is(v)}" ${f.press ? on.click(f.press, v) : ''}>${esc(words)}</button>`).join('')}</div>`;
  return `<div class="pt-field${f.wide || few ? ' is-wide' : ''}${wrong ? ' is-wrong' : ''}">${few ? `<span class="pt-label" id="${id}-name">${name}</span>` : `<label class="pt-label" for="${id}">${name}</label>`}${box}${note ? `<span class="pt-hint" id="${id}-note">${esc(note)}</span>` : ''}</div>`;
}

/** Questions on one grey panel, two to a row; pills take a whole one. A string is markup of another part, such as headsHtml.
 *  @param {Array<Field | string>} fields @param {string} [title] */
export const formHtml = (fields, title = '') => `<div class="pt-form">${title ? `<h3>${esc(title)}</h3>` : ''}${fields.map((f) => (typeof f === 'string' ? f : fieldHtml(f))).join('')}</div>`;

/** A pop-up: the name of the button that opened it, one line, the questions, and one main button. `cover` with its `tint` opens it
 *  in the book's own colour; else `icon` says what it is about. `aside` is the one other thing to do here, such as removing it;
 *  `sum` is the total beside the buttons. While an answer is wrong, turn `main` off. A `question` is smaller, and its picture
 *  stands over it; what can't be undone is pink.
 *  @param {{ id: string, title: string, line?: string, cover?: string, icon?: string, tint?: Tint, body: string, main: Press, cancel?: string, aside?: Press, sum?: [string, string], question?: boolean }} p */
export function popupHtml({ id, title, line = '', cover, icon: pic, tint, body, main, cancel = 'Cancel', aside, sum, question = false }) {
  const close = { press: ['attemptCloseModal', id] };
  const picture = cover ? bookHtml(cover) : pic || question ? `<span class="pt-popup-mark" aria-hidden="true">${icon(pic || (main.danger ? 'trash' : 'help'))}</span>` : '';
  const cross = `<button type="button" class="pt-close" aria-label="Close" ${does(close)}>${CROSS}</button>`;
  const say = `<div><h2 id="${esc(id)}-title">${esc(title)}</h2>${line ? `<p>${esc(line)}</p>` : ''}</div>`;
  const end = `<div class="pt-popup-end">${aside ? buttonHtml(aside, 'is-aside') : ''}${sum ? `<span class="pt-sum"><b>${esc(sum[0])}</b><span>${esc(sum[1])}</span></span>` : ''}${buttonHtml({ label: cancel, ...close })}${buttonHtml(main, 'is-main')}</div>`;
  return `<div class="pt-popup${question ? ' is-question' : ''}" role="dialog" aria-modal="true" aria-labelledby="${esc(id)}-title"><div class="pt-popup-top${tinted(tint || (main.danger ? 'alert' : ''))}">${picture}${question ? cross + say : say + cross}</div><div class="pt-popup-body">${body}</div>${end}</div>`;
}

/** The rare jobs, behind one button. What can't be undone comes last. @param {{ id: string, label?: string, items: Press[] }} m */
export function menuHtml({ id, label = 'More', items }) {
  const line = (/** @type {Press} */ i) => `<button type="button"${i.danger ? ' class="is-danger"' : ''} popovertarget="${esc(id)}" popovertargetaction="hide"${i.off ? ' disabled' : ''} ${does(i)}>${icon(i.icon || 'pencil')}${esc(i.label)}</button>`;
  const inOrder = [...items.filter((i) => !i.danger), ...items.filter((i) => i.danger)];
  return `<button type="button" class="pt-btn" popovertarget="${esc(id)}">${esc(label)}${icon('chevron-down')}</button><div id="${esc(id)}" class="cl-menu pt-menu" popover>${inOrder.map(line).join('')}</div>`;
}

/** Nothing here yet: what will be here and the way to start, beside the shop's own books (`covers`, three at most) or a small
 *  drawing. `small` is for a card or a tab inside a page. @param {{ tint?: Tint, covers?: string[], art?: Art, small?: boolean, title: string, line: string, main?: Press, others?: Press[] }} e */
export function firstHtml({ tint = 'mint', covers, art = 'shelf', small = false, title, line, main, others = [] }) {
  const picture = covers?.length ? `<div class="pt-shelf" aria-hidden="true">${covers.slice(0, 3).map(bookHtml).join('')}</div>` : artHtml(art);
  return `<div class="pt-first${small ? ' is-small' : ''}"><div class="pt-first-in${tinted(tint)}"><div><h2>${esc(title)}</h2><p>${esc(line)}</p>${main || others.length ? `<div class="pt-first-do">${buttons(main, ...others)}</div>` : ''}</div>${picture}</div></div>`;
}

/** Nothing in this view: a search or a filter found none, or a short list is clear. Grey and quiet, with the way back.
 *  @param {{ title: string, line?: string, press?: Press }} e */
export const noneHtml = ({ title, line = '', press }) => `<div class="pt-none"><strong>${esc(title)}</strong>${line ? `<span>${esc(line)}</span>` : ''}${press ? buttonHtml(press, 'is-small') : ''}</div>`;

/** It could not be fetched: what is safe, and the way on. @param {{ title: string, line: string, main: Press, small?: boolean }} e */
export const failedHtml = ({ title, line, main, small = false }) => firstHtml({ tint: 'apricot', art: 'apart', title, line, main, small }).replace('<div', '<div role="alert"');

/** One thing to know, in apricot, with its own fix. @param {{ title: string, line?: string, press?: Press, tint?: Tint | 'alert' }} n */
export const headsHtml = ({ title, line = '', press, tint = 'apricot' }) => `<div class="pt-heads${tinted(tint)}" role="status"><p><strong>${esc(title)}</strong>${esc(line)}</p>${press ? buttonHtml(press, 'is-small') : ''}</div>`;
/** Done, with the way back. @param {{ text: string, bad?: boolean, press?: Press }} n */
export const toastHtml = ({ text, bad = false, press }) => `<div class="pt-toast${bad ? ' is-bad' : ''}" role="status"><span>${esc(text)}</span>${press ? `<button type="button" ${does(press)}>${esc(press.label)}</button>` : ''}</div>`;

/** A list on its way. @param {string} what such as "your bookshops" @param {number} [rows] */
export const waitHtml = (what, rows = 4) => `<div class="pt-wait" role="status"><span class="sr-only">Getting ${esc(what)}</span><div class="is-top" aria-hidden="true"><i></i><i></i><i></i><i></i></div><div class="is-head" aria-hidden="true"><i></i><i></i></div>${'<div aria-hidden="true"><b><i></i><i></i><i></i></b><span><i></i><i></i></span><span><i></i><i></i></span><span><i></i><i></i></span><i></i></div>'.repeat(rows)}</div>`;

/** A page in its order: top, what needs you, tiles, the list. @param {{ head?: string, notice?: string, board?: string, body: string }} p */
export const pageHtml = ({ head = '', notice = '', board = '', body }) => `<div class="pt-page">${head}${notice}${board}${body}</div>`;
