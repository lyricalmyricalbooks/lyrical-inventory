// Sell: it fills the screen, with no menus. Tap books, charge, done. The register itself (the basket, the prices, recording a
// sale, taking it back) is features/pos.js, the same one the desktop uses; this is only how it looks and moves on a phone.
import { now, on } from '../../lib/actions.js';
import { isCompMethod, methodLabel, undoOpen } from '../../lib/fair-mode.js';
import { posOversellSummary } from '../../lib/pos-stock.js';
import { qrToSvg } from '../../lib/qrcode.js';
import { registerSyncView } from '../../features/sync-status.js';
import {
  buildPOSCartRows, convertCurrency, currencyToCode, fairCharge, fairHere, fairSummaryData, fairTodaySales, fairUndoLastSale, fairVoidSale, getPOSCurrencies,
  isPosOnlyBook, posBaseUnit, posBooksMap, posCart, posFormat, posOnHandFor, posResolveBook, posSaleLink, posSetCurrency, posSetLinePrice, posStockLines,
  posTransactionCurrency, posUpdateQty,
} from '../../features/pos.js';
import { S, big, btn, cover, coverOf, esc, ic, keys, list, many, mark, note, pageTop, row, sec, tool, to, sheet, opts } from './kit.js';

const online = () => navigator.onLine !== false;
/** The register drops cents it doesn't need to say: CA$70, not CA$70.00. @param {number} n @param {string} [code] */
const price = (n, code = posTransactionCurrency) => posFormat(n, code).replace(/\.00$/, '');
const inBasket = () => Object.values(posCart).reduce((n, q) => n + q, 0);
/** What is in the basket, and its total in the currency being charged. */
export function basket() {
  const rows = buildPOSCartRows(), missing = rows.some((r) => r.convertedLine === null);
  const sum = rows.reduce((n, r) => n + (r.convertedLine || 0), 0);
  return { rows, n: rows.reduce((n, r) => n + r.qty, 0), sum, text: missing ? 'No rate yet' : price(sum), missing };
}
/** @param {any} book */
const priceOn = (book) => { const base = posBaseUnit(book); return base.exact ?? convertCurrency(base.unit, currencyToCode(book.currency), posTransactionCurrency); };
const tablePile = (/** @type {any[]} */ rows, cls = '') => `<span class="pile ${cls}">${rows.slice(0, 4).map((r) => cover(r.book, 'cv')).join('')}</span>`;

/** The books to tap. Redrawn on its own while somebody types in the search. */
function grid() {
  const q = (S.typed.sell || '').trim().toLowerCase();
  const books = Object.values(posBooksMap()).filter((b) => !q || `${b.title} ${b.author || ''} ${b.isbn || ''}`.toLowerCase().includes(q));
  const left = (/** @type {any} */ b) => posOnHandFor(b.id);
  books.sort((a, b) => Number(left(b) !== 0) - Number(left(a) !== 0));
  return `<div class="grid">${books.map((b) => {
    const id = String(b.id), n = posCart[id] || 0, have = left(b), at = priceOn(b);
    const stock = have === null ? (isPosOnlyBook(id) ? 'Guest' : '') : have - n > 0 ? `${have - n} left` : have > 0 ? 'All in here' : 'None left';
    return `<div class="tile${n ? ' on' : ''}${have === 0 ? ' no' : ''}"><button type="button" class="hit" ${on.click('showPhoneCart', id, 1)} aria-label="Add ${esc(b.title)}, ${at === null ? 'no rate yet' : price(at)}">${cover(b, 'pho')}<span class="x"><span class="t">${esc(b.title)}</span><span class="d"><span class="num">${at === null ? 'No rate' : price(at)}</span><span>${stock}</span></span></span></button>${n ? `<span class="q2"><button type="button" ${on.click('showPhoneCart', id, -1)} aria-label="One fewer ${esc(b.title)}">${ic('minus')}</button><b>${n}</b></span>` : ''}</div>`;
  }).join('') || note('No book has that name. Try a shorter word.')}</div>`;
}

/** @returns {import('./kit.js').Screen} */
export function sell() {
  const { rows, n, text } = basket(), fair = fairHere();
  return {
    hd: pageTop(`<button type="button" class="b6 under2" ${sheet('register')}><span class="dot${online() ? ' ok' : ''}"></span>${esc(fair?.name || 'Sell')}${ic('down')}</button>`, `<button type="button" class="rb" ${tool('scan')} aria-label="Scan a barcode">${ic('scan')}</button>`, 'x'),
    bd: grid(),
    ft: n ? `<button type="button" class="bar" ${to('charge')} aria-label="Charge ${text} for ${many(n, 'book')}">${tablePile(rows, 'on')}<span>${many(n, 'book')}</span><b>${esc(text)}</b></button>`
      : `<label class="find">${ic('search')}<span class="vh">Find a book</span><input id="ph-sell-find" value="${esc(S.typed.sell || '')}" ${on.input('showPhoneFound', 'sell', now('value'))} placeholder="Find a book" autocomplete="off" enterkeyhint="search"></label>`,
  };
}
export const sellList = grid;

/** @param {string} failed @returns {import('./kit.js').Screen} */
export function charge(failed = '') {
  const { rows, text, missing } = basket(), over = posOversellSummary(posStockLines());
  const way = (/** @type {string} */ method, /** @type {string} */ name, /** @type {string} */ icon, cls = '') => `<button type="button" class="${cls}" ${method === 'Cash' ? sheet('cash') : method === 'Stripe QR' ? sheet('qr') : on.click('phoneCharge', method)}${missing ? ' disabled' : ''}>${icon ? ic(icon) : ''}${name}</button>`;
  return {
    cls: 'ink',
    hd: pageTop(online() ? '' : `<span class="b6">${ic('cloudoff', 'in')} No signal</span>`, '', 'x'),
    bd: `<div class="chg">${tablePile(rows, 'xl')}<div class="sum" aria-live="polite">${esc(text)}</div>${failed ? `<p class="failed" role="alert">${esc(failed)}</p>` : ''}</div>
      ${rows.map((r) => `<div class="row lo"><button type="button" class="m tall" ${sheet('price', String(r.book.id))}><span class="t">${esc(r.book.title)}</span><span class="d line">${r.convertedUnit === null ? 'No rate yet' : price(r.convertedUnit)} each</span></button><span class="ct"><button type="button" ${on.click('showPhoneCart', String(r.book.id), -1)} aria-label="One fewer">${ic('minus')}</button><b>${r.qty}</b><button type="button" ${on.click('showPhoneCart', String(r.book.id), 1)} aria-label="One more">${ic('plus')}</button></span></div>`).join('')}
      ${over ? note(esc(over.message), 'hot') : ''}${missing ? note(`There is no exchange rate to ${posTransactionCurrency} yet. Pick another currency on the sell screen, or go online for a moment.`, 'hot') : ''}`,
    ft: `<div class="ways">${way('Card', 'Card reader', 'card', 'k')}${way('Cash', 'Cash', 'cash')}${way('Stripe QR', 'QR code', 'qr')}${way('Bank Transfer', 'E-transfer', '', 's')}${way('Comp/Gift', 'Gift', '', 's')}</div>`,
  };
}

/** @returns {import('./kit.js').Sheet} */
export function cashSheet() {
  const { sum } = basket(), given = Number(S.typed.cash || 0), back = Math.round((given - sum) * 100) / 100;
  const ups = [...new Set([5, 10, 20, 50, 100].map((step) => Math.ceil(sum / step) * step))].filter((n) => n > sum).slice(0, 4);
  return {
    t: `Cash, ${esc(price(sum))}`,
    b: `<div class="enter"><p class="sm">${!given ? 'What did they hand you?' : back > 0 ? 'Give back' : back < 0 ? 'Still to pay' : 'Exact, nothing to give back'}</p><div class="v m">${esc(price(given ? Math.abs(back) : 0))}</div><p class="sm">${given ? `From ${esc(price(given))}` : '&nbsp;'}</p></div>
      <div class="opts mid">${ups.map((n) => `<button type="button" ${on.click('showPhoneTyped', 'cash', String(n))} aria-pressed="${given === n}">${esc(price(n))}</button>`).join('')}</div>${keys('cash', true)}`,
    f: btn(back > 0 ? `I gave back ${esc(price(back))}` : given ? 'Paid' : 'Exact amount', on.click('phoneCharge', 'Cash'), 'k full', given > 0 && back < 0),
  };
}

/** The code made for the basket as it is, kept while the sheet is open. @type {{ sign: string, url?: string, words?: string } | null} */
let code = null;
/** @param {() => void} redraw @returns {import('./kit.js').Sheet} */
export function qrSheet(redraw) {
  const { rows, text } = basket(), sign = JSON.stringify(rows.map((r) => [r.book.id, r.qty, r.convertedLine])) + posTransactionCurrency;
  const printed = `<p class="sm mid">If you printed the pay codes, they can scan the one on the table. Check that their phone says it’s paid.</p>`;
  if (!online()) return { t: `They pay ${esc(text)}`, b: note('No signal, so a new code can’t be made.', 'hot') + printed, f: btn('They paid with the printed code', on.click('phoneCharge', 'Stripe QR', true), 'k full') };
  if (code?.sign !== sign) {
    const mine = code = { sign };
    posSaleLink().then((made) => { if (code === mine) { code = { sign, ...(made.problem ? { words: made.problem } : { url: made.url }) }; redraw(); } },
      (e) => { if (code === mine) { code = { sign, words: `Stripe couldn’t make the code: ${e?.message || e}` }; redraw(); } });
  }
  if (code?.words) return { t: `They pay ${esc(text)}`, b: note(esc(code.words), 'hot') + printed, f: btn('Try again', on.click('openPhoneSheet', 'qr', 'again'), 'i w') + btn('They used the printed code', on.click('phoneCharge', 'Stripe QR', true)) };
  return {
    t: `They pay ${esc(text)}`,
    b: `<div class="qrb">${code?.url ? qrToSvg(code.url, { size: 220 }) : '<span class="wait1" role="status">Making the code…</span>'}</div><p class="b6 mid">Hold this up for their camera</p><p class="sm mid">Press It’s paid once their phone says so.</p>`,
    f: btn('It didn’t work', on.click('showPhoneFailed'), 'i w') + btn('It’s paid', on.click('phoneCharge', 'Stripe QR'), 'k w', !code?.url),
  };
}
export function newCode() { code = null; }

/** @param {string} id @returns {import('./kit.js').Sheet} */
export function priceSheet(id) {
  const book = posResolveBook(id);
  if (!book) return { t: 'Price', b: '' };
  const cur = currencyToCode(book.currency), base = posBaseUnit(book).unit, line = buildPOSCartRows().find((r) => String(r.book.id) === id);
  const typed = S.typed.price ?? '', shown = typed === '' ? line?.sourceUnit ?? base : Number(typed);
  return {
    t: 'Price for this sale',
    b: `<div class="enter"><div class="v m">${typed === '' ? esc(price(shown, cur)) : `${esc(posFormat(0, cur).replace(/[\d.,]+/, ''))}${esc(typed)}`}</div><p class="sm">${esc(book.title)}, usually ${esc(price(base, cur))}</p></div>
      <div class="opts mid">${[10, 20, 50].map((p) => `<button type="button" ${on.click('showPhoneTyped', 'price', String(Math.round(base * (100 - p)) / 100))}>${p}% off</button>`).join('')}</div>${keys('price', true)}`,
    f: btn('Use this price', on.click('showPhonePrice', id), 'k full', typed === ''),
  };
}
/** @param {string} id */
export function usePrice(id) { const ok = S.typed.price !== undefined && S.typed.price !== '' && posSetLinePrice(id, Number(S.typed.price)); delete S.typed.price; return ok; }

/** What was just sold: kept to take it back into the basket. @type {{ num: string, at: number, sum: string, how: string, free: boolean, back: string, lines: { id: string, title: string, qty: number, unit: number | null }[] } | null} */
let last = null;
/** Record the sale, as the desktop register does. @param {string} method @param {boolean} [printedQr] @returns {boolean} whether it was recorded */
export function recordSale(method, printedQr = false) {
  const { rows, sum, text } = basket(), given = method === 'Cash' ? Number(S.typed.cash || 0) : 0;
  if (!rows.length) return false;
  const before = new Set(fairTodaySales().sales.map((s) => s.num));
  void fairCharge(method, { printedQr });
  // The sale is on this device before the register first waits for anything, and the basket is emptied then.
  if (inBasket()) return false;
  const free = isCompMethod(method);
  last = {
    num: fairTodaySales().sales.find((s) => !before.has(s.num))?.num || '', at: Date.now(), sum: free ? 'Gift' : text, how: methodLabel(method), free, back: given > sum ? price(Math.round((given - sum) * 100) / 100) : '',
    lines: rows.map((r) => ({ id: String(r.book.id), title: r.book.title, qty: r.qty, unit: r.overridden ? r.sourceUnit : null })),
  };
  delete S.typed.cash; code = null;
  navigator.vibrate?.(20);
  return true;
}
/** @returns {import('./kit.js').Screen} */
export function sold() {
  if (!last) return sell();
  const waiting = registerSyncView();
  return {
    cls: 'mint',
    raw: `<div class="mid2" role="status"><div class="medal">${ic('check')}</div><div class="huge">${esc(last.sum)}</div><p class="say">${last.back ? `Give back ${esc(last.back)}` : last.free ? 'Given away' : `Paid by ${esc(last.how.replace(/^(Card|Cash|Other)/, (w) => w.toLowerCase()))}`}</p><p>${esc(last.lines.map((l) => `${l.qty > 1 ? `${l.qty} × ` : ''}${l.title}`).join(', '))}</p>${online() && waiting.tone === 'ok' ? '' : `<p class="pill kept">${ic('cloudoff', 'sm18')}Kept on this phone, goes up by itself</p>`}</div>`,
    ft: `<div class="grow"><div class="acts top0">${btn(`${ic('undo')}Take it back`, on.click('phoneUndoSale'), 'w on2')}</div>${btn('Next customer', on.click('openPhoneScreen', 'sell', '', true), 'over full')}</div>`,
  };
}
/** Takes the last sale back and puts its books in the basket again. A sale of only guest books has no number, so it can be taken back only for the register's own few seconds. @returns {Promise<boolean>} */
export async function takeBackLast() {
  const was = last;
  if (!was) return false;
  const gone = () => !fairTodaySales().sales.some((s) => s.num === was.num);
  if (undoOpen(was.at)) await fairUndoLastSale(); else if (was.num) await fairVoidSale(was.num); else return false;
  if (was.num && !gone()) return false;
  for (const l of was.lines) { posUpdateQty(l.id, l.qty); if (l.unit !== null) posSetLinePrice(l.id, l.unit); }
  last = null;
  return true;
}

/** @returns {import('./kit.js').Sheet} */
export function registerSheet() {
  const day = fairTodaySales(), fair = fairHere();
  return {
    t: 'At the table',
    b: `<div class="list"><div class="row lo"><span class="m"><span class="t">Charge in</span></span></div>${currencyPicker()}</div>
      ${list([
    row({ t: fair?.name || 'Name today’s fair', d: 'Every sale is labelled with it', pic: mark('pin'), act: tool('fair-name') }),
    row({ t: 'Close the day', d: `${many(day.sales.length, 'sale')} so far`, pic: mark('cash'), act: to('closeday') }),
    row({ t: 'Fair set-up', d: 'What to take, prices and pay codes', pic: mark('bag'), act: to('fairs') }),
    row({ t: 'A sale from before', pic: mark('pencil'), act: to('add') }),
    row({ t: 'Guest books and the full register', d: 'As on a computer', pic: mark('sliders'), act: to('page', 'pos') }),
  ])}`,
  };
}
const currencyPicker = () => { S.pick.currency = posTransactionCurrency; return opts('currency', getPOSCurrencies().slice(0, 5).map((c) => [c, c]), posTransactionCurrency); };
/** @param {string} c */
export const chargeIn = (c) => posSetCurrency(c);

/** The end of a day at the table. @returns {import('./kit.js').Screen} */
export function closeDay() {
  const sum = fairSummaryData(), up = registerSyncView(), total = (/** @type {Record<string, number>} */ t) => Object.entries(t).map(([c, n]) => price(n, currencyToCode(c))).join(' + ');
  const most = Math.max(1, ...sum.methods.map((m) => m.sales));
  if (!sum.sales) return { hd: pageTop('Close the day'), bd: `${big('No sales', 'Nothing has been sold at the table today.')}` };
  return {
    hd: pageTop('Close the day'),
    bd: `${big(esc(total(sum.totals)), `${many(sum.sales, 'sale')}, ${many(sum.units, 'book')}`)}
      ${note(up.tone === 'ok' ? 'Everything is uploaded. Safe to close the app.' : `${esc(up.text)}. Keep the app open until this says everything is uploaded.`, up.tone === 'ok' ? 'ok' : 'hot')}
      <div class="card ways2">${sum.methods.map((m) => `<div class="between b6"><span>${esc(m.label)}</span><span class="num">${esc(total(m.totals))}</span></div><div class="prog"><i style="width:${Math.round(m.sales / most * 100)}%"></i></div>`).join('')}<p class="sm">Check the card line against your card reader’s own total for today.</p></div>
      ${sec('What sold')}${list(sum.titles.map((t) => row({ t: t.title, d: t.left === null ? '' : `${t.left} left`, pic: coverOf(t.bookId, 'th'), end: String(t.units), small: total(t.totals) })))}`,
    ft: btn(`${ic('send')}Share it`, tool('share-day'), 'k w'),
  };
}
