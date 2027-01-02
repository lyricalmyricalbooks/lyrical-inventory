// The small pictures of the Money page: a till receipt, a bank card, a book cover of any size, a switch, and how a sum is written.
import { BOOKS, BOOK_LIST, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { now, on } from '../lib/actions.js';
import { localDay } from '../lib/calendar-day.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { escapeHtml as esc } from '../lib/html.js';
import { fmt, fmtWhole } from '../lib/money.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { isTestBook } from '../lib/test-book.js';
import { bookCoverHtml, bookTone } from './bento.js';
import { M } from './money-state.js';

const noon = (/** @type {string} */ day) => new Date(`${String(day || '').slice(0, 10)}T12:00:00`);
const said = (/** @type {string} */ day, /** @type {any} */ how) => { const d = noon(day); return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', how).format(d); };
export const shortDate = (/** @type {string} */ day) => said(day, { month: 'short', day: 'numeric' }).replace('.', '');
export const longDate = (/** @type {string} */ day) => said(day, { month: 'long', day: 'numeric' });
export const monthName = (/** @type {string} */ month) => said(`${month}-15`, { month: 'long' });
export const monthTitle = (/** @type {string} */ month) => said(`${month}-15`, { month: 'long', year: 'numeric' });
export const many = (/** @type {number} */ n, /** @type {string} */ one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** A sum with its currency; whole dollars carry no cents. @param {number} n @param {string} code */
export const money = (n, code = 'CAD') => (Number.isInteger(Math.round(n * 100) / 100) ? fmtWhole(n, code) : fmt(n, code));
/** Several currencies, never added together. @param {Record<string, number>} by @param {string} [none] */
export function moneys(by, none = '') {
  const list = Object.entries(by).filter(([, n]) => n > 0.004).sort((a, b) => b[1] - a[1]);
  return list.length ? list.map(([code, n]) => money(n, code)).join(' + ') : none;
}

/** This month and the eleven before it, newest first. */
function lastMonths() {
  const [y, m] = localDay().split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => localDay(new Date(y, m - 1 - i, 15)).slice(0, 7));
}
/** The month a tile is about: the one picked, or the newest with something in it. @param {(month: string) => boolean} has */
export const monthShown = (has) => M.month || lastMonths().find(has) || lastMonths()[0];
/** Beside a month's sum, the month before it. @param {string} month @param {number} sum @param {(month: string) => number} sumIn */
export function monthBefore(month, sum, sumIn) {
  const [y, m] = month.split('-').map(Number), before = localDay(new Date(y, m - 2, 15)).slice(0, 7), was = sumIn(before);
  if (!(was > 0)) return '';
  // A month that is still going can't be set against a whole one.
  if (month === localDay().slice(0, 7)) return `${money(was)} in all of ${monthName(before)}`;
  const gap = Math.round((sum - was) * 100) / 100;
  return gap ? `${money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than ${monthName(before)}` : `The same as ${monthName(before)}`;
}
/** The month the sums are about. @param {string} shown */
export function monthPicker(shown) {
  const list = lastMonths();
  return `<select class="mp-month" aria-label="Month" ${on.change('moneyPress', 'month', now('value'))}>${list.map((v) => `<option value="${v}"${v === shown ? ' selected' : ''}>${monthTitle(v)}</option>`).join('')}</select>`;
}

/** A press the page answers (features/money-page.js). @param {string} what @param {...any} more */
export const act = (what, ...more) => on.click('moneyPress', what, ...more);
/** @param {string} text @param {string} does @param {string} [cls] */
export const btn = (text, does, cls = '', more = '') => `<button type="button" class="btn ${cls}" ${does} ${more}>${text}</button>`;
/** An icon in a coloured square. @param {string} icon @param {string} tone */
export const square = (icon, tone = '') => `<span class="bn-tile-ic${tone ? ` is-${tone}` : ''}" aria-hidden="true">${moreIconHtml(icon)}</span>`;
/** @param {{ pic?: string, name: string, line?: string, end?: string, more?: string, cls?: string, does?: string }} r */
export const row = ({ pic = '', name, line = '', end = '', more = '', cls = '', does = '' }) => {
  const inside = `${pic}<span class="mp-row-txt"><b>${esc(name)}</b>${line ? `<small>${esc(line)}</small>` : ''}</span>${end ? `<span class="mp-sum">${esc(end)}</span>` : ''}`;
  return `<li class="mp-row ${cls}">${does ? `<button type="button" class="mp-row-press" ${does}>${inside}</button>` : inside}${more}</li>`;
};

/** Every cost that counts: the press's own and each real book's. */
export const costsNow = () => allCanonicalExpenses({ taxCenter: TAX_CENTER, states }).filter((e) => !e._bookId || (BOOKS[e._bookId] && !isTestBookId(e._bookId)));

/** A till receipt with the shop and the total on it. */
export const paperHtml = (/** @type {string} */ name, /** @type {string} */ sum, cls = '') => `<span class="mp-paper ${cls}" aria-hidden="true"><b>${esc(name)}</b><i></i><i></i><i></i><i></i><strong>${esc(sum)}</strong></span>`;
/** The card or account a charge came from. */
export const cardHtml = (/** @type {string} */ name, /** @type {string} */ sum, icon = 'payments') => `<span class="mp-card" aria-hidden="true"><span><b>${esc(name)}</b>${moreIconHtml(icon)}</span><strong>${esc(sum)}</strong></span>`;
/** A sheet of paper for a list: dashed when there is none. */
export const sheetHtml = (/** @type {boolean} */ has) => `<span class="mp-sheet${has ? '' : ' is-none'}" aria-hidden="true"></span>`;
/** A switch. @param {boolean} isOn @param {string} label @param {string} does */
export const switchHtml = (isOn, label, does) => `<button type="button" class="mp-switch" role="switch" aria-checked="${isOn}" aria-label="${esc(label)}" ${does}></button>`;

export const titleOf = (/** @type {string} */ id) => BOOKS[id]?.title || '';
/** Books to choose from, the likely ones first. @param {string[]} first */
export const booksFirst = (first = []) => [...new Set([...first, ...BOOK_LIST.filter((b) => !isTestBook(b)).map((b) => b.id)])].filter((id) => BOOKS[id]);
/** Bars of the same width, tallest at the top of the tile. @param {{ part: number, cls?: string, tip: string }[]} bars @param {string} label */
export const tallBars = (bars, label) => `<span class="mp-bars" role="img" aria-label="${esc(label)}">${bars.map((b) => `<i class="${b.part > 0 ? '' : 'is-none'} ${b.cls || ''}" style="--h:${Math.max(0, Math.round(b.part))}%" title="${esc(b.tip)}"></i>`).join('')}</span>`;
export { bookCoverHtml, bookTone, esc };
