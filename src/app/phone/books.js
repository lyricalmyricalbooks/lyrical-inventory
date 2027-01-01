// Books: how many of each are here, and one book's whole story. And counting them.
import { BOOKS, states } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { calculateBreakEven } from '../../lib/breakeven.js';
import { recognizedRevenueOf } from '../../features/dashboard.js';
import { checklistCard, checklistRow } from './checklist.js';
import { S, btn, big, cover, coverOf, esc, ic, initials, keys, list, many, mark, money, note, opts, pageTop, photo, row, sec, seg, sheet, tabTop, to, toneOf, tool } from './kit.js';
import { codeOf, counts, shops, titles, whereCopiesWent } from './shelf.js';

/** @returns {import('./kit.js').Screen} */
export function booksScreen() {
  const all = titles().map((b) => ({ b, c: counts(b.id) })), k = S.pick.books || 'all';
  const low = all.filter((x) => x.c.low), out = all.filter((x) => !x.c.here), shown = k === 'low' ? low : k === 'out' ? out : all;
  const here = all.reduce((n, x) => n + x.c.here, 0), away = all.reduce((n, x) => n + x.c.inShops, 0);
  return {
    tab: 'books', hd: tabTop('Books'),
    bd: `${big(`${here.toLocaleString('en-CA')} here`, away ? `${away.toLocaleString('en-CA')} more in ${many(shops().filter((s) => s.copies).length, 'shop')}` : 'None in shops')}
      ${seg('books', [['all', 'All', all.length], ['low', 'Low', low.length], ['out', 'None left', out.length]], 'all')}
      ${shown.map(({ b, c }) => `<button type="button" class="shelf" ${to('book', b.id)}>${cover(b, 'sq')}<span class="m"><span class="t">${esc(b.title)}</span><span class="d">${c.inShops ? `${c.inShops} in shops` : 'None in shops'}</span></span><b class="${c.here ? (c.low ? 'warn' : '') : 'zero'}">${c.here}</b></button>`).join('') || `<p class="card">${all.length ? 'Nothing here. That’s good news.' : 'No books yet. Add the first one below.'}</p>`}
      <div class="acts">${btn(`${ic('tally')}Count`, sheet('count'), 'w')}${btn(`${ic('plus')}Add a book`, tool('new-book'), 'w')}</div>
      ${list([
    row({ t: 'What to reprint', d: 'What runs out, and when', pic: mark('box'), act: to('reorder') }),
    row({ t: 'Every sale', d: 'By day, across all the books', pic: mark('chart'), act: to('history') }),
    row({ t: 'BookNet file', d: 'What bookshops and libraries see', pic: mark('barn'), act: to('page', 'booknet') }),
    row({ t: 'All books, side by side', d: 'The full table', pic: mark('layers'), act: to('page', 'all-overview') }),
  ])}`,
  };
}

/** @param {string} id @returns {import('./kit.js').Screen} */
export function bookScreen(id) {
  const b = BOOKS[id], s = states[id];
  if (!b || !s) return { hd: pageTop(''), bd: note('This book isn’t here any more.') };
  const pic = photo(b), c = counts(id), code = codeOf(id), where = whereCopiesWent(id), total = Math.max(1, c.here + c.inShops + c.sold);
  const wide = (/** @type {number} */ n) => `style="width:${(n / total * 100).toFixed(1)}%"`;
  const shelves = shops().filter((x) => x.parts.some((p) => p.bookId === id && (Number(p.st.outstanding) || 0) > 0));
  // What has come in for this book, and what its author is still holding, as on the book's own page.
  const made = recognizedRevenueOf(s), cost = Number(b.productionCost) || 0;
  const be = cost > 0 ? calculateBreakEven({ cost, recognizedRev: made, listPrice: b.listPrice, sold: s.sold, stock: s.stock, currency: code }) : null;
  const went = [where.gratuities ? `${many(where.gratuities, 'copy', 'copies')} given away` : '', where.writtenOff ? `${where.writtenOff} written off` : '', Number(s.authorStock) ? `${s.authorStock} with the author` : ''].filter(Boolean).join(', ');
  return {
    cls: 'bk',
    hd: pageTop('', `<button type="button" class="rb" ${sheet('book', id)} aria-label="More">${ic('dots')}</button>`),
    bd: `<div class="hero cvr is-${toneOf(b)}">${pic || `<h1>${esc(b.title)}</h1>`}</div><div class="lift">${pic ? `<h1>${esc(b.title)}</h1>` : ''}<p class="sub by">${esc([b.author, b.listPrice ? money(b.listPrice, code) : ''].filter(Boolean).join(', '))}</p>
      <div class="three"><div><b${c.low ? ' class="warn"' : ''}>${c.here}</b><span class="sm">Here</span></div><div><b>${c.inShops}</b><span class="sm">In shops</span></div><div><b>${c.sold}</b><span class="sm">Sold</span></div></div>
      <div class="split" aria-hidden="true"><i class="a" ${wide(c.here)}></i><i class="c" ${wide(c.inShops)}></i><i class="z" ${wide(c.sold)}></i></div>${went ? `<p class="sm in1">${esc(went)}</p>` : ''}
      ${checklistCard(id)}<div class="acts">${btn('Count', to('count', id), 'w s')}${btn('Send to a shop', sheet('send-to', id), 'w s', !c.here)}</div>
      ${shelves.length ? `${sec('Where they are')}${list(shelves.map((x) => row({ t: x.name, d: x.city, pic: `<span class="av">${initials(x.name)}</span>`, end: String(x.parts.filter((p) => p.bookId === id).reduce((n, p) => n + (Number(p.st.outstanding) || 0), 0)), act: to('shop', x.key) })))}` : ''}
      ${sec('Money')}<div class="card"><div class="big mid1">${esc(money(made, code))}</div><p class="sm">has come in for it so far</p>${be ? `<div class="prog"><i style="width:${Math.min(100, Math.round(made / cost * 100))}%"></i></div><p class="sm">${be.broken ? `It has paid for its ${esc(money(cost, code))} printing` : `${esc(money(be.remaining, code))} until it pays for its printing`}</p>` : ''}</div>
      ${sec('Everything about it')}${list([
    row({ t: 'Artist’s share and payouts', act: to('artist', id), lo: true }),
    row({ t: 'Every sale', act: to('page', `history/${id}`), lo: true }),
    row({ t: 'Costs', act: to('page', `expenses/${id}`), lo: true }),
    row({ t: 'Shops and invoices', act: to('page', `consignment/${id}`), lo: true }),
    row({ t: 'Website orders', act: to('page', `website/${id}`), lo: true }),
    row({ t: 'Printed', end: c.run ? String(c.run) : 'Not set', act: tool('edit-book', id, 'print'), lo: true }),
  ])}</div>`,
    ft: btn(`${ic('tag')}Sell one`, on.click('openPhoneTool', 'sell-one', id), 'k w'),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function bookSheet(id) {
  const r = (/** @type {string} */ t, /** @type {string} */ icon, /** @type {string} */ act) => row({ t, pic: ic(icon), act, lo: true });
  return {
    t: esc(BOOKS[id]?.title || ''),
    b: list([
      r('Give a copy away', 'gift', to('page', `manual/${id}`)),
      r('Add a cost', 'slip', to('page', `expenses/${id}`)),
      r('Show its pay code', 'qr', to('page', 'qrcodes')),
      r('Hand copies to the author', 'person', tool('to-author', id)),
      r('Take damaged copies off', 'bin', to('count', id)),
      r('Change details', 'pencil', tool('edit-book', id, '')),
      checklistRow(id),
    ]),
  };
}

// ── Counting ───────────────────────────────────────────

/** @returns {import('./kit.js').Sheet} */
export function countSheet() {
  return { t: 'Count what?', b: list(titles().map((b) => row({ t: b.title, d: `The app says ${counts(b.id).here}`, pic: cover(b, 'th'), act: to('count', b.id) }))), f: btn('Count them all, one by one', on.click('showPhoneCountAll'), 'k full') };
}
const WHY = /** @type {[string, string][]} */ ([['Damaged', 'Damaged'], ['Lost', 'Lost'], ['Miscount', 'Printed fewer']]);
export const REASONS = { Damaged: 'Damaged or defective inventory', Lost: 'Lost or missing inventory' };
/** @param {string} id @param {number} left how many more to count in this round @returns {import('./kit.js').Screen} */
export function countScreen(id, left) {
  const b = BOOKS[id];
  if (!b || !states[id]) return { hd: pageTop('', '', 'x'), bd: note('This book isn’t here any more.') };
  const was = counts(id).here, key = `count:${id}`, v = S.typed[key] === undefined || S.typed[key] === '' ? was : Number(S.typed[key]), d = v - was, why = S.pick.why || 'Damaged';
  const fix = d > 0 || (d < 0 && why === 'Miscount');
  return {
    hd: pageTop(esc(b.title), coverOf(id, 'th sm0'), 'x'),
    bd: `<div class="mids"><p class="sm mid">How many are on the shelf?</p><div class="enter"><div class="step"><button type="button" class="rb" ${on.click('showPhoneTyped', key, String(Math.max(0, v - 1)))} aria-label="One fewer">${ic('minus')}</button><span class="v" aria-live="polite">${v}</span><button type="button" class="rb" ${on.click('showPhoneTyped', key, String(v + 1))} aria-label="One more">${ic('plus')}</button></div><p class="${d ? 'warn b6' : 'sm'}">${d ? `${Math.abs(d)} ${d < 0 ? 'fewer' : 'more'} than the app says` : 'Same as the app says'}</p></div>
      ${d < 0 ? `<div class="mid">${opts('why', WHY, 'Damaged')}</div>` : ''}
      ${d ? `<p class="sm mid pad">${fix ? 'The app works out what is here from how many were printed. Change that number and the count follows.' : `Takes ${many(-d, 'copy', 'copies')} off for good, and adds the write-off to your Tax Centre.`}</p>` : ''}${keys(key, false, 5)}</div>`,
    ft: fix ? btn('Change how many were printed', tool('edit-book', id, 'print')) : btn(d ? `Take ${many(-d, 'copy', 'copies')} off` : left ? 'It’s right, next book' : 'It’s right', on.click('phoneCountDone', id)),
  };
}
