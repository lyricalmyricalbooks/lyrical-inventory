// The parts every phone screen is made of, as text for the page. Everything from a book, a shop or a person goes through
// escapeHtml here or where it is used. What a button does is named with on.click (lib/actions.js); the names are in index.js.
import { BOOKS, BOOK_LIST } from '../../core/store.js';
import { now, on } from '../../lib/actions.js';
import { escapeHtml as esc } from '../../lib/html.js';
import { fmt, fmtWhole } from '../../lib/money.js';
import { PICTURES } from './icons.js';

export { esc };
/**
 * A screen or a sheet, ready to show. `hd` the top, `bd` what scrolls, `ft` the foot, `tab` which of the four places it is.
 * @typedef {{ hd?: string, bd?: string, raw?: string, ft?: string, tab?: string, cls?: string, title?: string, on?: () => void }} Screen
 * @typedef {{ t: string, b: string, f?: string }} Sheet
 */

/** What is picked, typed and counted on the phone's screens until it is saved. Nothing in here outlives the app being closed. */
export const S = {
  /** @type {Record<string, string>} */ pick: {},
  /** @type {Record<string, string>} */ typed: {},
  /** @type {Record<string, Record<string, number>>} */ tray: {},
};

/** @param {string} name @param {string} [cls] */
export const ic = (name, cls = '') => `<svg class="ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PICTURES[name] || PICTURES.dots}</svg>`;
/** @param {number} n @param {string} one @param {string} [more] */
export const many = (n, one, more = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : more}`;
/** CA$70, or CA$70.50 when there are cents. @param {number} n @param {string} code */
export const money = (n, code) => (Number.isInteger(Math.round(n * 100) / 100) ? fmtWhole(n, code) : fmt(n, code));
/** Several currencies, never added together. @param {{ code: string, amount: number }[] | Record<string, number>} by @param {string} [none] */
export function moneys(by, none = '') {
  const list = (Array.isArray(by) ? by : Object.entries(by).map(([code, amount]) => ({ code, amount }))).filter((b) => b.amount > 0.004);
  return list.length ? list.map((b) => money(b.amount, b.code)).join(' + ') : none;
}

/** @param {string} place @param {string} [arg] */
export const to = (place, arg = '') => on.click('openPhoneScreen', place, arg);
/** @param {string} name @param {any[]} args */
export const sheet = (name, ...args) => on.click('openPhoneSheet', name, ...args);
/** @param {string} key @param {string} value */
export const pick = (key, value) => on.click('showPhoneChoice', key, value);
/** A button that opens something the app already has, such as a form, in the book it is about. @param {string} what @param {any[]} args */
export const tool = (what, ...args) => on.click('openPhoneTool', what, ...args);

const TONES = ['sky', 'lilac', 'mint', 'apricot'];
/** @param {{ id?: string } | undefined} book */
export const toneOf = (book) => TONES[Math.max(0, BOOK_LIST.findIndex((b) => b.id === book?.id)) % TONES.length];
/** A printed cover in one of the four soft colours: its title where there is room for it, else two letters. The inventory app keeps no photos of the books. @param {{ id?: string, title?: string } | undefined} book @param {string} [cls] */
export function cover(book, cls = '') {
  const title = book?.title || '', two = title.split(/[\s_]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
  return `<span class="cvr is-${toneOf(book)}${cls ? ` ${cls}` : ''}" aria-hidden="true"><b>${esc(title)}</b><i>${esc(two)}</i></span>`;
}
/** @param {string} id @param {string} [cls] */
export const coverOf = (id, cls) => cover(BOOKS[id], cls);
/** @param {string[]} ids @param {string} [cls] */
export const pile = (ids, cls = '') => `<span class="pile${cls ? ` ${cls}` : ''}">${ids.slice(0, 4).map((id) => coverOf(id, 'cv')).join('')}</span>`;
/** @param {string} name */
export const initials = (name) => esc(name.split(/\s+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase());

/** The top of one of the four places: its name once scrolled, the assistant, search and everything else. @param {string} name */
export const tabTop = (name) => `<header class="hd tab"><span class="mid">${name}</span><button type="button" class="rb ai" ${on.click('openPhoneDesk')} aria-label="Ask the assistant">${ic('spark')}</button><button type="button" class="rb" ${tool('search')} aria-label="Find anything">${ic('search')}</button><button type="button" class="rb" ${to('more')} aria-label="Everything else">${ic('grid')}</button></header>`;
/** @param {string} [title] already escaped @param {string} [right] @param {'back' | 'x'} [icon] */
export const pageTop = (title = '', right = '', icon = 'back') => `<header class="hd"><button type="button" class="rb" ${on.click('closePhoneScreen')} aria-label="${icon === 'x' ? 'Close' : 'Back'}">${ic(icon)}</button><span class="mid">${title}</span>${right || '<span class="rbw"></span>'}</header>`;
/** @param {string} title @param {string} [under] */
export const big = (title, under = '') => `<div class="top"><h1>${title}</h1>${under ? `<p>${under}</p>` : ''}</div>`;
/** @param {string} title @param {string} [right] */
export const sec = (title, right = '') => `<div class="sec"><h2>${title}</h2>${right}</div>`;
/** @param {string} key @param {[string, string, (number | null)?][]} list @param {string} was */
export const seg = (key, list, was) => `<div class="seg" role="group">${list.map(([id, text, n]) => `<button type="button" ${pick(key, id)} aria-pressed="${(S.pick[key] || was) === id}">${text}${n == null ? '' : `<i>${n}</i>`}</button>`).join('')}</div>`;
/** @param {string} key @param {[string, string][]} list @param {string} was */
export const opts = (key, list, was) => `<div class="opts" role="group">${list.map(([id, text]) => `<button type="button" ${pick(key, id)} aria-pressed="${(S.pick[key] ?? was) === id}">${text}</button>`).join('')}</div>`;

/** The same, in a line that scrolls sideways. @param {string} key @param {[string, string, number?][]} list @param {string} was */
export const chips = (key, list, was) => `<div class="chips" role="group">${list.map(([id, text, n]) => `<button type="button" ${pick(key, id)} aria-pressed="${(S.pick[key] ?? was) === id}">${text}${n ? `<i>${n}</i>` : ''}</button>`).join('')}</div>`;

/**
 * One row of a list. Text in it is escaped here; `end` and `pic` are ready-made parts.
 * @param {{ t: string, d?: string, warn?: boolean, end?: string, small?: string, pic?: string, act?: string, lo?: boolean }} r
 */
export function row({ t, d = '', warn = false, end = '', small = '', pic = '', act = '', lo = false }) {
  const inside = `${pic}<span class="m"><span class="t">${esc(t)}</span>${d ? `<span class="d${warn ? ' warn b6' : ''}">${esc(d)}</span>` : ''}</span>${end || small ? `<span class="e">${end}${small ? `<small>${esc(small)}</small>` : ''}</span>` : ''}${act ? ic('next', 'g') : ''}`;
  const cls = `row wr${lo ? ' lo' : ''}`;
  return act ? `<button type="button" class="${cls}" ${act}>${inside}</button>` : `<div class="${cls}">${inside}</div>`;
}
/** @param {string} name */
export const mark = (name) => `<span class="av">${ic(name)}</span>`;
/** @param {(string | false | null | undefined)[]} rows @param {string} [none] */
export const list = (rows, none = 'Nothing here.') => { const some = rows.filter(Boolean).join(''); return `<div class="list">${some || `<p class="quiet">${none}</p>`}</div>`; };
/** A square with a name under it, three across. @param {string} name @param {string} icon @param {string} act @param {number} [n] */
export const app = (name, icon, act, n = 0) => `<button type="button" ${act}><i>${ic(icon)}${n ? `<span class="n">${n > 99 ? '99+' : n}</span>` : ''}</i>${esc(name)}</button>`;
/** @param {string} text @param {string} act @param {string} [cls] */
export const btn = (text, act, cls = 'k w', off = false) => `<button type="button" class="b ${cls}" ${act}${off ? ' disabled' : ''}>${text}</button>`;

/** One fewer, the number, one more. @param {number} n @param {string} tray @param {string} id @param {number} [max] @param {string} [what] */
export const counter = (n, tray, id, max = 9999, what = '') => `<span class="ct"><button type="button" ${on.click('showPhoneStep', tray, id, -1, max)} aria-label="One fewer${what ? ` of ${esc(what)}` : ''}"${n <= 0 ? ' disabled' : ''}>${ic('minus')}</button><b>${n}</b><button type="button" ${on.click('showPhoneStep', tray, id, 1, max)} aria-label="One more${what ? ` of ${esc(what)}` : ''}"${n >= max ? ' disabled' : ''}>${ic('plus')}</button></span>`;
/** The number keys. What is typed is kept under `key` in S.typed. @param {string} key @param {boolean} [dot] @param {number} [max] how many digits @param {string} [was] what the first key adds to */
export const keys = (key, dot = false, max = 6, was = '') => `<div class="keys">${['1', '2', '3', '4', '5', '6', '7', '8', '9', dot ? '.' : '', '0', 'x'].map((k) => (k === '' ? '<span class="nokey"></span>' : `<button type="button" ${on.click('showPhoneKey', key, k, max, was)}${k === 'x' ? ' aria-label="Erase"' : ''}>${k === 'x' ? ic('erase') : k}</button>`)).join('')}</div>`;
/** @param {string} was @param {string} k @param {number} max */
export function typeKey(was, k, max) {
  if (k === 'x') return was.slice(0, -1);
  if (k === '.') return was.includes('.') ? was : `${was || '0'}.`;
  if (was.replace('.', '').length >= max || /\.\d\d$/.test(was)) return was;
  return (was === '0' ? '' : was) + k;
}
/** @param {string} label @param {string} key @param {string} [more] other attributes */
export const field = (label, key, more = '') => `<label class="fld"><span>${label}</span><input id="ph-${key}" autocomplete="off" ${on.input('showPhoneTyped', key, now('value'))} value="${esc(S.typed[key] || '')}" ${more}></label>`;
/** @param {string} title @param {string} under */
export const clear = (title, under = '') => `<div class="clear"><span class="tick">${ic('check')}</span><div><h2>${title}</h2>${under ? `<p class="sm">${under}</p>` : ''}</div></div>`;
/** @param {string} text @param {string} [tone] */
export const note = (text, tone = '') => `<div class="note2${tone ? ` ${tone}` : ''}">${ic(tone === 'ok' ? 'check' : tone ? 'alert' : 'help')}<span>${text}</span></div>`;

const DAY = new Intl.DateTimeFormat('en-CA', { weekday: 'long' }), DATE = new Intl.DateTimeFormat('en-CA', { month: 'long', day: 'numeric' }), SHORT = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-CA', { hour: 'numeric', minute: '2-digit' });
/** Noon, so the day never slips with the clock. @param {string} day YYYY-MM-DD */
const noon = (day) => new Date(`${String(day).slice(0, 10)}T12:00:00`);
/** @param {string} day */
export const weekday = (day) => DAY.format(noon(day));
/** @param {string} day */
export const longDate = (day) => DATE.format(noon(day));
/** @param {string} day */
export const shortDate = (day) => { const d = noon(day); return Number.isNaN(d.getTime()) ? '' : SHORT.format(d); };
/** @param {number} at */
export const clock = (at) => TIME.format(new Date(at)).replace('a.m.', 'AM').replace('p.m.', 'PM');
/** @param {string} month YYYY-MM */
export const monthName = (month) => new Intl.DateTimeFormat('en-CA', { month: 'long' }).format(noon(`${month}-15`));
