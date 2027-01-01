// One artist: what one of you owes the other, how that adds up, and writing down a payment. The sums are the settle-up's own
// (lib/artist-settlement.js) and every save is the dashboard's (features/dashboard.js, author-settling.js). No money moves here.
import { BOOKS, states } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { artistSettlementIssues, artistSettlementStatement, planArtistSettlement } from '../../lib/artist-settlement.js';
import { calcArtistEarnings, describePayout } from '../../lib/earnings.js';
import { safeHttpUrl } from '../../lib/html.js';
import { heldSaleForTransfer, roundCents, transferAmount } from '../../lib/money.js';
import { needsSettleUp, settleUpModel } from '../../lib/settle-up-view.js';
import { today } from '../../lib/calendar-day.js';
import { S, big, box, btn, choose, coverOf, dots, esc, ic, item, list, longDate, mark, money, note, pageTop, row, sec, sheet, shortDate, sums, to, tool, typed } from './kit.js';
import { codeOf } from './shelf.js';

const HOW = ['E-transfer', 'PayPal', 'Bank transfer', 'Cheque', 'Cash', 'Stripe'];
/** The two sides of one book's account. @param {string} id */
export function accountOf(id) {
  const b = BOOKS[id], s = states[id], stats = b && s ? calcArtistEarnings(b, s) : null, plan = stats ? planArtistSettlement(b, s) : null;
  return b && s && stats && plan ? { b, s, stats, plan, bal: plan.balance, code: codeOf(id), both: needsSettleUp(plan.balance), name: b.author || b.title } : null;
}
const first = (/** @type {string} */ name) => name.split(/\s+/)[0] || name;

/** @param {string} id @returns {import('./kit.js').Screen} */
export function artistScreen(id) {
  const a = accountOf(id), b = BOOKS[id];
  if (!b) return { hd: pageTop(''), bd: note('This book isn’t here any more.') };
  if (!a) return { hd: pageTop(esc(b.author || b.title)), bd: `<div class="card"><h2>No share agreed yet</h2><p class="sm in1">Set what ${esc(b.author || 'the artist')} gets from each sale, and the app works out the rest.</p></div>`, ft: btn('Set their share', tool('share-of', id), 'k w') };
  const { s, bal, code, stats, plan, name } = a, sum = (/** @type {number} */ n) => esc(money(n, code)), model = settleUpModel(bal), who = esc(first(name));
  const held = (s.artistTransfers || []).filter((/** @type {any} */ t) => t), issues = artistSettlementIssues(s);
  const paid = [...(s.artistPayouts || [])].filter((/** @type {any} */ p) => p && !p.voided).sort((x, y) => String(y.date || '').localeCompare(String(x.date || ''))), asked = (s.payoutRequests || []).filter((/** @type {any} */ r) => r && !r.settled).at(-1);
  const even = bal.direction === 'settled', cancels = even && plan.hasWork && !plan.error, link = safeHttpUrl(String(s.artistPaymentLink || '').trim());
  const lines = bal.direction === 'to-publisher' ? [model.left, model.right] : [model.right, model.left];
  return {
    hd: pageTop(esc(b.title), dots(sheet('artist', id))),
    bd: `${big(even ? 'All square' : sum(bal.amount), even ? `with ${esc(name)}` : bal.direction === 'to-artist' ? `you send ${esc(name)}` : `${esc(name)} sends you`)}
      ${cancels ? note('What you owe each other comes to the same sum, so no money has to move. Write that down to clear both sides.') : ''}
      ${asked ? note(`${who} asked for ${sum(Number(asked.amount) || 0)}${asked.requestedAt ? ` on ${shortDate(asked.requestedAt)}` : ''}.`, 'hot') : ''}
      <div class="card">${sums([...lines[0].rows.map((/** @type {any} */ r) => /** @type {[string, string]} */ ([esc(r.label), sum(r.amount)])), ...lines[1].rows.map((/** @type {any} */ r) => /** @type {[string, string]} */ ([esc(r.label), `−${sum(r.amount)}`])),
    [even ? 'Nothing to send' : bal.direction === 'to-artist' ? 'You send' : 'They send', sum(even ? 0 : bal.amount), true]])}</div>
      ${plan.error ? note('Two earlier settlements overlap. Open the full page to check them before you record another.', 'hot') : ''}
      ${held.length ? sec(`Copies ${who} sold`) + list(held.map((/** @type {any} */ t) => { const v = transferAmount(t); return row({ t: `${v == null ? 'No amount saved' : money(v, code)}`, d: `${[t.num, t.date && shortDate(t.date)].filter(Boolean).join(', ')}. What happened with the money?`, pic: mark('person'), act: sheet('held', id, String(t.id)) }); })) : ''}
      ${sec('Payments')}${list(paid.slice(0, 30).map((/** @type {any} */ p) => row({ t: money(Number(p.amount) || 0, code), d: [p.settlement ? 'Settled up' : p.method, p.date && shortDate(p.date)].filter(Boolean).join(', '), warn: issues.has(p.id), pic: mark('send'), act: sheet('payout', id, String(p.id)) })), 'None written down yet.')}
      ${sec('In all')}<div class="card">${sums([['Earned so far', sum(stats.totalArtistEarned || 0)], ['Paid so far', sum(stats.totalPaidToArtist || 0)]])}</div>
      ${sec('Where they get paid')}${list([link ? `<a class="row wr" href="${esc(link)}" target="_blank" rel="noopener">${mark('link')}<span class="m"><span class="t">Open their payment link</span><span class="d">Pay there, then write it down here</span></span>${ic('link', 'g')}</a>` : '', row({ t: link ? 'Change the link' : 'Add their payment link', d: link ? '' : 'PayPal, Wise or wherever they get paid', pic: mark('pencil'), act: sheet('artist-link', id) })])}`,
    ft: btn(`${ic('send')}Statement`, sheet('statement', id), 'w') + (plan.error || (even && !cancels) ? '' : btn(cancels ? 'Clear both sides' : 'Write a payment', to('payout', id), 'k w')),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export const artistSheet = (id) => ({
  t: esc(BOOKS[id]?.author || BOOKS[id]?.title || ''),
  b: list([
    item('Their share of each sale', 'percent', tool('share-of', id)),
    item('Ask them for a payment link', 'link', tool('ask-link', id)),
    item('Every sale of the book', 'history', to('page', `history/${id}`)),
    item('The full page', 'layers', to('page', `dashboard/${id}`), 'Money they owe, costs they paid, corrections'),
  ]),
});

/** What is written down, before it is. @param {string} id */
export function payoutOf(id) {
  const a = accountOf(id);
  if (!a) return null;
  const whole = a.both || a.bal.direction !== 'to-artist', all = whole ? a.bal.amount : Math.max(0, roundCents(a.stats.owedToArtist || 0)), amount = whole ? all : roundCents(Number(typed(`pay:${id}`, all.toFixed(2))) || 0);
  // Money going both ways is settled as one sum; an artist who is only owed can be paid part of it.
  return { ...a, all, amount, whole, date: typed(`payday:${id}`, today()), method: a.bal.direction === 'settled' ? '' : S.pick[`payhow:${id}`] || HOW[0], notes: typed(`paynote:${id}`) };
}
/** Both sides come to the same sum: nothing to send, and still something to write down. @param {{ whole: boolean, amount: number, plan: any, bal: any }} p */
export const canOffset = (p) => p.whole && p.bal.direction === 'settled' && p.plan.hasWork && !p.plan.error;
/** @param {string} id @returns {import('./kit.js').Screen} */
export function payoutScreen(id) {
  const p = payoutOf(id);
  const offset = !!p && canOffset(p);
  if (!p || (p.bal.direction === 'settled' && !offset)) return { hd: pageTop('', '', 'x'), bd: note('Nothing is owed either way.', 'ok') };
  const sum = (/** @type {number} */ n) => esc(money(n, p.code)), theySend = p.bal.direction === 'to-publisher', says = p.whole ? null : describePayout(p.amount, p.all);
  return {
    hd: pageTop(offset ? 'Clear both sides' : 'Write a payment', coverOf(id, 'th sm0'), 'x'),
    bd: `<h1 class="ask">${offset ? 'You are even' : theySend ? `${esc(first(p.name))} sent you` : `You sent ${esc(first(p.name))}`}</h1>
      ${p.whole ? `<div class="card"><div class="big mid1">${sum(p.all)}</div><p class="sm">${offset ? 'What you owe each other is the same, so nothing is sent. This clears both.' : 'This settles both sides at once: what you owe them, and what they owe you.'}</p></div><div class="in1"></div>` : box(`How much, in ${p.code}`, `pay:${id}`, p.all.toFixed(2), { mode: 'decimal', under: `All of it is ${sum(p.all)}` })}
      ${offset ? '' : choose('How', `payhow:${id}`, HOW, HOW[0])}${box('The day', `payday:${id}`, today(), { type: 'date' })}${box('A note', `paynote:${id}`, '', { place: 'If you want one' })}
      ${says ? `<div class="card">${sums([['Still owed after this', sum(Math.max(0, roundCents(p.all - p.amount))), true]])}</div>${says.tone === 'over' || p.amount > p.all + 0.004 ? note(`That is ${sum(roundCents(p.amount - p.all))} more than you owe. It comes off what they earn next.`, 'hot') : ''}` : ''}
      ${!p.whole && p.bal.expensesOwed > 0.004 ? note(`${sum(p.bal.expensesOwed)} of costs they paid for you is apart from this. Mark that paid back on <button type="button" class="line" ${to('page', `expenses/${id}`)}>the book’s costs</button>.`) : ''}
      <p class="sm pad">This only writes it down. No money moves. ${p.whole ? '' : `For another currency, use <button type="button" class="line" ${to('page', `dashboard/${id}`)}>the full page</button>.`}</p>`,
    ft: btn('Write it down', on.click('phonePayArtist', id), 'k w', !(p.amount > 0 || offset)),
  };
}
export const clearPayout = (/** @type {string} */ id) => { for (const k of ['pay', 'payday', 'paynote']) delete S.typed[`${k}:${id}`]; delete S.pick[`payhow:${id}`]; };

/** @param {string} id @param {string} payoutId @returns {import('./kit.js').Sheet} */
export function payoutSheet(id, payoutId) {
  const p = (states[id]?.artistPayouts || []).find((/** @type {any} */ x) => String(x?.id) === payoutId), code = codeOf(id);
  if (!p) return { t: 'Payment', b: note('This payment isn’t here any more.') };
  return {
    t: esc(money(Number(p.amount) || 0, code)),
    b: `<div class="card">${sums([['The day', p.date ? longDate(p.date) : 'Not set'], p.method && ['How', esc(p.method)], p.notes && ['Note', esc(p.notes)], p.settlement && ['Money that moved', esc(money(Number(p.settlement.balance?.amount) || 0, code))]])}</div>
      ${list([
    p.settlement ? item('Copy how it adds up', 'copy', tool('copy-settlement', id, payoutId)) : item('Change it', 'pencil', tool('change-payout', id, payoutId)),
    item(p.settlement ? 'Undo this settlement' : 'Delete it', p.settlement ? 'undo' : 'bin', on.click('phoneDropPayout', id, payoutId), 'Only the record. No money moves.'),
  ])}`,
  };
}
/** @param {string} id @param {string} transferId @returns {import('./kit.js').Sheet} */
export function heldSheet(id, transferId) {
  const a = accountOf(id), t = (states[id]?.artistTransfers || []).find((/** @type {any} */ x) => String(x?.id) === transferId);
  if (!a || !t) return { t: 'A copy they sold', b: note('This one is settled.', 'ok') };
  const v = transferAmount(t), sale = heldSaleForTransfer(states[id].hist, t), did = (/** @type {string} */ how) => on.click('phoneHeld', id, transferId, how);
  return {
    t: v == null ? 'A copy they sold' : esc(money(v, a.code)),
    b: `<p class="under1">${esc([a.name, `sold ${Number(sale?.qty || t.qty) || 1}`, t.date && shortDate(t.date)].filter(Boolean).join(', '))}. What happened with the money?</p>${v == null ? note('This sale has no amount saved. Open it in the book’s history and put the price in first.', 'hot') : list([
      item('They sent me all of it', 'cash', did('all')), item('They kept their share and sent me mine', 'percent', did('share')), item('They keep it all', 'person', did('keep'), 'Your part of it is forgiven'), item('The sale isn’t right', 'x', tool('history', id, t.num || '')),
    ])}`,
  };
}
/** @param {string} id */
export const statementOf = (id) => { const a = accountOf(id); return a ? artistSettlementStatement(a.b, a.bal, today()) : ''; };
/** @param {string} id @returns {import('./kit.js').Sheet} */
export const statementSheet = (id) => ({
  t: 'Statement', b: `<div class="card said">${esc(statementOf(id))}</div>`,
  f: btn('Copy', tool('copy-statement', id), 'i w') + btn(`${ic('send')}Share`, tool('share-statement', id), 'k w'),
});
/** @param {string} id @returns {import('./kit.js').Sheet} */
export const artistLinkSheet = (id) => ({ t: 'Where they get paid', b: box('Their payment link', `paylink:${id}`, states[id]?.artistPaymentLink || '', { type: 'url', place: 'https://' }), f: btn('Save', on.click('phoneArtistLink', id), 'k full') });
