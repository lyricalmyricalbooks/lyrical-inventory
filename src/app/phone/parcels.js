// Shipping: what is waiting to go out, the labels already bought, and postage that still needs its order. Buying a label is
// the shipping page's own form (features/shipping.js), opened with the order filled in.
import { BOOKS } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { today } from '../../lib/calendar-day.js';
import { shippingScreen } from '../../features/shipping-door.js';
import { postageOrderChoices } from '../../features/shipping-orders.js';
import { S, app, big, btn, choose, clear, coverOf, esc, ic, initials, item, list, loading, many, money, note, pageTop, row, sec, sheet, shortDate, sums, to, tool } from './kit.js';

const ship = () => { const m = shippingScreen.module(); if (!m) void shippingScreen.get().then(() => dispatchEvent(new Event('website-link-changed')), () => {}); return m; };
const notYet = (/** @type {string} */ name) => ({ hd: pageTop(name), bd: loading('Opening Shipping') });
const DAY_MS = 86400000;
/** @param {string} day */
const waited = (day) => { const n = Math.round((Date.parse(`${today()}T12:00:00`) - Date.parse(`${String(day).slice(0, 10)}T12:00:00`)) / DAY_MS); return !(n > 0) ? 'came in today' : n === 1 ? 'waiting since yesterday' : `waiting ${n} days`; };
const whereTo = (/** @type {any} */ h) => [h.shipCity, h.shipProvince, h.shipCountry].filter(Boolean).join(', ');
const LATE_DAYS = 5;

/** @returns {import('./kit.js').Screen} */
export function shippingHome() {
  const m = ship();
  if (!m) return notYet('Shipping');
  const all = m.ordersToShip(), mine = all.filter((/** @type {any} */ r) => !r.website), web = all.filter((/** @type {any} */ r) => r.website), hidden = [...m.hiddenQueueOrders()], loose = m.unlinkedPostageExpenses().length;
  const line = (/** @type {any} */ r) => { const late = Date.now() - Date.parse(r.entry.date || '') > LATE_DAYS * DAY_MS; return row({ t: r.entry.shipName || r.orderNumber, d: [whereTo(r.entry), waited(r.entry.date)].filter(Boolean).join(', '), warn: late, pic: `<span class="av">${initials(r.entry.shipName || '?')}</span>`, act: sheet('parcel', r.orderNumber) }); };
  return {
    hd: pageTop('Shipping'),
    bd: `${big(mine.length ? many(mine.length, 'parcel') : web.length ? 'Nothing from here' : 'All sent', mine.length ? 'Oldest first' : web.length ? `The website packs ${many(web.length, 'order')} itself` : 'Nothing is waiting')}
      ${mine.length ? list(mine.slice(0, 60).map(line)) : ''}
      ${mine.length > 1 ? `<div class="acts">${btn(`${ic('layers')}Ship several at once`, tool('ship-many'), 'w')}</div>` : ''}
      ${web.length ? sec('On the website') + list(web.slice(0, 20).map(line)) + '<p class="sm pad">These are packed in the website admin. Open one only to buy its postage here.</p>' : ''}
      ${sec('Also here')}<div class="apps">${app('Past labels', 'print', to('labels'))}${app('Match postage', 'slip', to('postage'), loose)}${app('What it costs you', 'chart', tool('ship-part'))}${app('Carriers', 'sliders', to('page', 'shipping'))}${app('Something else', 'plus', to('page', 'shipping'))}${app('Website orders', 'globe', to('orders'))}</div>
      ${hidden.length ? sec('Taken off the list') + list(hidden.slice(0, 20).map((n) => row({ t: n, d: 'Put it back', act: on.click('phoneParcelBack', n), lo: true }))) : ''}`,
    ft: mine.length ? btn('Ship the next one', tool('ship', mine[0].orderNumber), 'k w') : '',
  };
}
/** @param {string} number @returns {import('./kit.js').Sheet} */
export function parcelSheet(number) {
  const r = (ship()?.ordersToShip() || []).find((/** @type {any} */ x) => x.orderNumber === number);
  if (!r) return { t: esc(number), b: note('This one isn’t waiting any more.', 'ok') };
  const h = r.entry;
  return {
    t: esc(h.shipName || number),
    b: `<div class="card"><p class="b6">${esc(number)}</p><p class="in1">${[h.shipAddr1, h.shipAddr2, whereTo(h), h.shipPostal].filter(Boolean).map((x) => esc(x)).join('<br>') || 'No address yet'}</p></div>
      <div class="in1"></div>${list([
        row({ t: BOOKS[r.bookId]?.title || 'A book', d: `${many(Number(h.qty) || 1, 'copy', 'copies')}${r.multiTitle ? ', and another book' : ''}`, pic: coverOf(r.bookId, 'th'), act: to('book', r.bookId) }),
        item('It’s already sent', 'check', on.click('phoneParcelSent', r.bookId, number)),
        item('Take it off the list', 'x', on.click('phoneParcelOff', number), 'Sent another way, or not going'),
      ])}`,
    f: btn('Buy its postage', tool('ship', number), 'k full'),
  };
}

/** @returns {import('./kit.js').Screen} */
export function labelsScreen() {
  const m = ship();
  if (!m) return notYet('Past labels');
  const all = m.listArchivedShipments();
  return {
    hd: pageTop('Past labels'),
    bd: `${big(all.length ? many(all.length, 'label') : 'None yet', all.length ? 'kept on this phone, so you can print one again' : 'Every Canada Post label you buy on this phone is kept here')}
      ${list(all.slice(0, 80).map((/** @type {any} */ l) => row({ t: l.destinationName || l.trackingPin || l.pin, d: [l.orderNum, l.trackingPin || l.pin].filter(Boolean).join(', '), pic: `<span class="av">${ic('print')}</span>`, act: sheet('label', String(l.pin)) })), 'Labels from Shippo and Chit Chats are on the full page.')}`,
    ft: btn('The full page', to('page', 'shipping'), 'w'),
  };
}
/** @param {string} pin @returns {import('./kit.js').Sheet} */
export function labelSheet(pin) {
  const l = (ship()?.listArchivedShipments() || []).find((/** @type {any} */ x) => String(x.pin) === pin);
  if (!l) return { t: 'A label', b: note('This label isn’t on this phone any more.') };
  return {
    t: esc(l.destinationName || 'A label'),
    b: `<div class="card">${sums([l.orderNum && ['Order', esc(l.orderNum)], ['Tracking', esc(l.trackingPin || l.pin)], l.destinationCountry && ['Going to', esc(l.destinationCountry)], l.serviceName && ['With', esc(l.serviceName)]])}</div>
      ${list([item('Copy the tracking number', 'copy', tool('copy-text', String(l.trackingPin || l.pin))), item('Cancel it and ask for the money back', 'undo', on.click('phoneVoidLabel', pin), 'Asks first')])}`,
    f: btn(`${ic('print')}See it and print it`, tool('label-again', pin), 'k full'),
  };
}

const TIER = { confident: 'A strong match', likely: 'A likely match' };
/** One postage cost at a time: which order was it for? @returns {import('./kit.js').Screen} */
export function postageScreen() {
  const m = ship();
  if (!m) return notYet('Match postage');
  const all = m.unlinkedPostageExpenses(), x = all[0], code = (/** @type {any} */ e) => e.currency || 'CAD';
  if (!x) return { hd: pageTop('Match postage'), bd: `${big('All matched', 'Every postage cost has its order')}${clear('Nothing to match', 'A postage receipt with no order shows up here.')}` };
  const id = String(x.id ?? x.ref), best = m.postageOrdersFor(x), at = `postage:${id}`, chosen = S.pick[at] ?? (best[0]?.orderNumber || ''), known = new Set(best.map((/** @type {any} */ b) => b.orderNumber));
  const names = [...best.map((/** @type {any} */ b) => /** @type {[string, string]} */ ([b.orderNumber, `${b.orderNumber}, ${b.orderName || 'no name'}`])), ...postageOrderChoices().filter((o) => !known.has(o.number)).map((o) => /** @type {[string, string]} */ ([o.number, `${o.number}, ${o.name}`]))];
  return {
    hd: pageTop('Match postage'),
    bd: `${big(many(all.length, 'receipt'), 'Which order was this postage for?')}
      <div class="deck one"><div class="c front"><div class="h"><span>${esc(x.desc || 'Postage')}</span><span class="pips" aria-hidden="true">${all.slice(0, 8).map((/** @type {any} */ _, /** @type {number} */ i) => `<i${i ? '' : ' class="y"'}></i>`).join('')}</span></div>
        <strong>${esc(money(Number(x.amount) || 0, code(x)))}</strong><p>${best[0] && chosen === best[0].orderNumber ? `${TIER[best[0].tier] || 'A guess'}: ${esc(best[0].orderName || best[0].orderNumber)}` : x.date ? shortDate(x.date) : ''}</p></div></div>
      ${choose('The order', at, [['', names.length ? 'Choose an order' : 'No website orders yet'], ...names], chosen)}
      <div class="acts">${btn('Not for an order', on.click('phonePostageOff', id), 'w s')}</div>
      ${all.length > 1 ? sec('After that') + list(all.slice(1, 40).map((/** @type {any} */ e) => row({ t: e.desc || 'Postage', d: e.date ? shortDate(e.date) : '', end: esc(money(Number(e.amount) || 0, code(e))), lo: true }))) : ''}`,
    ft: btn('It goes with this order', on.click('phonePostageLink', id, chosen), 'k w', !chosen),
  };
}
