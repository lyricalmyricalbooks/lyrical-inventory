// Today: one thing at a time, what sold, the fair that is next.
import { today } from '../../lib/calendar-day.js';
import { on } from '../../lib/actions.js';
import { BOOKS, states } from '../../core/store.js';
import { fairPhase } from '../../lib/fair-plan.js';
import { fairPlans } from '../../lib/fair-plan-store.js';
import { getBookCurrencyCode } from '../../lib/money.js';
import { fixAttrs } from '../../lib/todo-html.js';
import { salesForDay } from '../../lib/today-summary.js';
import { visibleAttentionResult } from '../../features/attention.js';
import { big, clear, cover, esc, ic, list, longDate, many, money, moneys, mark, pile, row, sec, tabTop, to, tool, weekday } from './kit.js';
import { salesWhere, saleRow } from './history.js';
import { titles } from './shelf.js';

/** Put off for now, on this phone, until the app is opened again. @type {string[]} */
let later = [];
/** Everything that needs the owner, what was put off last. */
export function waiting() {
  const all = visibleAttentionResult().signals || [];
  later = later.filter((id) => all.some((s) => s.id === id));
  return [...all.filter((s) => !later.includes(s.id || '')), ...later.map((id) => all.find((s) => s.id === id))].filter((s) => !!s);
}
/** @param {string} id */
export function putOff(id) { later = [...later.filter((x) => x !== id), id]; }

/** A to-do's own button does what it does on the to-do list: the one listener in features/todo-actions.js. @param {any} fix @param {string} cls */
export function fixButton(fix, cls) {
  if (!fix) return '';
  if (fix.kind === 'website' && fix.href) return `<a class="b ${cls}" href="${esc(fix.href)}" target="_blank" rel="noopener" data-open-website="todo">${esc(fix.label)}</a>`;
  return `<button type="button" class="b ${cls}" ${fixAttrs(fix)}>${esc(fix.label)}</button>`;
}
function deck() {
  const all = waiting(), s = all[0];
  if (!s) return clear('Nothing needs you', 'New things show up here one at a time.');
  const book = s.fix?.bookId ? BOOKS[s.fix.bookId] : null;
  return `<div class="deck">${all[2] ? '<div class="c u2"></div>' : ''}${all[1] ? '<div class="c u1"></div>' : ''}<div class="c front" data-later="${esc(s.id || '')}"><div class="h"><span>${book ? esc(book.title) : many(all.length, 'thing')}</span><span class="pips" role="img" aria-label="${many(all.length, 'thing')} waiting">${all.slice(0, 8).map((_, i) => `<i${i ? '' : ' class="y"'}></i>`).join('')}</span></div>
    <strong>${esc(s.label || '')}</strong><p>${esc(s.detail || '')}</p>${book ? cover(book, 'wide') : ''}
    <div class="a">${s.fix ? fixButton(s.fix, 'w over') : `<button type="button" class="b w over" ${tool('todo', s.id || '')}>Open it</button>`}${all.length > 1 ? `<button type="button" class="b on2" ${on.click('showPhoneLater', s.id || '')}>Later</button>` : ''}</div></div></div>`;
}

/** The fair that is on, or the next one. */
export function nextFair() {
  const day = today(), soon = fairPlans().filter((p) => ['before', 'during'].includes(fairPhase(p, day).phase));
  return soon.sort((a, b) => String(a.start).localeCompare(String(b.start)))[0] || null;
}
function fairCard() {
  const plan = nextFair();
  if (!plan) return '';
  const at = fairPhase(plan, today()), going = Object.entries(plan.books).filter(([, b]) => b.qty).map(([id]) => id).filter((id) => BOOKS[id]);
  const done = plan.checks.filter((c) => c.done).length;
  return `${sec(at.phase === 'before' ? 'Next fair' : 'The fair')}<button type="button" class="card fullw nextfair" ${to('fairs', plan.id)}><span class="grow"><span class="big">${at.phase === 'before' ? many(at.days, 'day') : at.of > 1 ? `Day ${at.dayNo} of ${at.of}` : 'Today'}</span><span class="b6 blk">${esc(plan.name || 'A fair')}</span><span class="sm blk">${going.length ? `${many(going.length, 'book')} going, ${done} of ${plan.checks.length} things ready` : 'No books picked yet'}</span></span>${pile(going)}</button>`;
}

/** @returns {import('./kit.js').Screen} */
export function todayScreen() {
  const day = today();
  const sold = salesForDay(titles().map((b) => ({ id: b.id, currency: getBookCurrencyCode(b), hist: states[b.id]?.hist })), day);
  const sales = salesWhere((h) => h.date === day), covers = [...new Set(sales.filter((s) => !s.voided).flatMap((s) => s.lines.map((l) => l.bookId)))];
  return {
    tab: 'today', hd: tabTop('Today'),
    bd: `${big(weekday(day), longDate(day))}${deck()}
      <div class="askb"><button type="button" ${on.click('openPhoneDesk')}>${ic('spark')}Ask the assistant</button><button type="button" class="rb" ${tool('quick-log')} aria-label="Say what happened">${ic('mic')}</button></div>
      <div class="duo"><button type="button" ${to('snap')}>${ic('camera')}<span>Snap<small>A receipt</small></span></button><button type="button" ${to('add')}>${ic('plus')}<span>Add<small>Sale, cost, return</small></span></button></div>
      ${sec('Sold today', `<button type="button" ${to('history')}>All sales</button>`)}
      ${sales.length ? `<div class="card soldt"><div class="between"><div><div class="big">${esc(moneys(sold.totals, money(0, 'CAD')))}</div><p class="sm">${many(sold.sales, 'sale')}, ${many(sold.units, 'copy', 'copies')}</p></div>${pile(covers)}</div>${sales.slice(0, 3).map((s) => saleRow(s)).join('')}</div>`
    : `<div class="card"><h2>No sales yet</h2><p class="sm">Everything sold today shows up here, from the table, the website and the shops.</p></div>`}
      ${fairCard()}
      ${sec('More for today')}${list([
    row({ t: 'Everything to do', d: waiting().length ? `${many(waiting().length, 'thing')} waiting` : 'Nothing waiting', pic: mark('tally'), act: to('page', 'todo') }),
    row({ t: 'Notifications', d: 'Payments, parcels and sales', pic: mark('bell'), act: tool('notifications') }),
    row({ t: 'Add a sale from before', d: 'One that already happened', pic: mark('pencil'), act: to('add') }),
  ])}`,
  };
}

/** What can be written down by hand. @returns {import('./kit.js').Screen} */
export function addScreen() {
  const first = titles()[0]?.id || '';
  return {
    hd: pageTopX('Add something'),
    bd: `${list([
      row({ t: 'Say it in a sentence', d: '“Sold two at the market, cash”', pic: mark('mic'), act: tool('quick-log') }),
      row({ t: 'A sale or a gift from before', d: 'Pick the book, then fill it in', pic: mark('tag'), act: to('pick', 'manual') }),
      row({ t: 'Copies a shop sold', d: 'Count the shelf, or type what they tell you', pic: mark('shop'), act: to('shops') }),
      row({ t: 'A cost, with its receipt', d: 'Take a picture of it', pic: mark('camera'), act: to('snap') }),
      row({ t: 'A cost of one book', d: 'Printing, postage, a fee', pic: mark('slip'), act: to('pick', 'expenses') }),
      row({ t: 'A website order', d: 'Look at the orders waiting', pic: mark('globe'), act: to('orders') }),
      first ? row({ t: 'A new book', d: 'Title, price and how many were printed', pic: mark('books'), act: tool('new-book') }) : '',
    ])}`,
  };
}
/** @param {string} title */
const pageTopX = (title) => `<header class="hd"><button type="button" class="rb" ${on.click('closePhoneScreen')} aria-label="Back">${ic('back')}</button><span class="mid">${title}</span><span class="rbw"></span></header>`;

const ASKS = { manual: 'Which book did you sell?', expenses: 'A cost of which book?', website: 'Orders of which book?', history: 'Whose history?', consignment: 'Which book’s shops?', opencall: 'Which book’s open call?' };
/** A page that is about one book asks for the book first. @param {string} page @returns {import('./kit.js').Screen} */
export function pickScreen(page) {
  return {
    hd: pageTopX(''),
    bd: `<h1 class="ask">${ASKS[page] || 'Which book?'}</h1>${list(titles().map((b) => row({ t: b.title, d: b.author || '', pic: cover(b, 'th'), act: to('page', `${page}/${b.id}`) })), 'No books yet.')}`,
  };
}
