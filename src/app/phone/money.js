// Money: the first thing to sort, what you are owed, what was kept this month, invoices, and what each artist is owed. Every figure comes from the same
// sums as the desktop pages (shelf.js says which).
import { BOOKS } from '../../core/store.js';
import { today } from '../../lib/calendar-day.js';
import { on, now } from '../../lib/actions.js';
import { roundCents } from '../../lib/money.js';
import { moneyScreen as moneyPage } from '../../core/lazy-screens.js';
import { M } from '../../features/money-state.js';
import { codeOn, invoices } from '../../features/money-sums.js';
import { reviewQueueSnapshot } from '../../features/review-inbox.js';
import { S, app, big, btn, chips, coverOf, esc, ic, list, many, money, moneys, mark, monthName, note, pageTop, row, sec, shortDate, tabTop, to } from './kit.js';
import { artists, monthMoney } from './shelf.js';
import { redrawSoon, say } from './shell.js';

/** The Money page's working, once it has arrived. It draws the question; its answers are written by the page itself. */
function front() {
  const page = moneyPage.module();
  if (!page) { void moneyPage.get().then(redrawSoon, () => {}); return null; }
  return page.moneyFront((/** @type {any} */ said) => {
    if (said) say(said.text, said.undo ? { undo: () => { M.said = said; void page.moneyPress('undo'); } } : {});
    redrawSoon();
  });
}

/** @returns {import('./kit.js').Screen} */
export function moneyScreen() {
  const month = today().slice(0, 7), m = monthMoney(month), kept = m.left >= 0, f = front();
  const inn = Math.max(0, m.in), part = inn ? Math.max(0, Math.min(100, (inn - m.out) / inn * 100)) : 0;
  const owed = artists().filter((a) => a.pay > 0.004);
  /** @type {Record<string, number>} */
  const artistSum = {};
  for (const a of owed) artistSum[a.code] = roundCents((artistSum[a.code] || 0) + a.pay);
  const sumCard = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ sum, /** @type {string} */ line) => `<button type="button" class="card" ${on.click('openMoney', id)}><span>${name}</span><b>${esc(sum)}</b><small>${line}</small></button>`;
  return {
    tab: 'money', hd: tabTop('Money'),
    bd: `${big(!f ? 'Money' : f.waiting ? `${f.waiting} to sort` : 'All sorted', f?.month ? `${f.month.done} of ${esc(f.month.name)}’s ${f.month.total} are done` : '')}
      <div class="mp-body"${f?.busy ? ' aria-busy="true"' : ''}>${f ? `${f.lead}${f.sure}` : '<section class="mp-tile is-lead is-wait" aria-busy="true"><p class="mp-mid">Looking through your money</p></section>'}</div>
      ${f?.next.length ? `${sec('Next', `<button type="button" ${on.click('openMoney', 'sort')}>See all</button>`)}${list(f.next.map((/** @type {any} */ x) => row({ t: x.name, d: x.ask, end: esc(x.sum), act: on.click('moneyPress', 'front', x.id) })))}` : ''}
      ${f ? `<div class="two-sums">${sumCard('in', 'Money in', f.owed || 'Nothing', 'still owed to you')}${sumCard('out', 'Money out', String(f.noReceipt), f.noReceipt === 1 ? 'receipt missing' : 'receipts missing')}</div>` : ''}
      <div class="acts">${btn(`${ic('camera')}Snap a receipt`, to('snap'), 'w')}</div>
      ${sec(kept ? `Kept in ${monthName(month)}` : `More went out in ${monthName(month)}`, `<b>${esc(money(Math.abs(m.left), 'CAD'))}</b>`)}
      <div class="card inout"><div><span>In</span><b>${esc(money(m.in, 'CAD'))}</b></div><div class="split" aria-hidden="true"><i class="a" style="width:${part.toFixed(1)}%"></i><i class="c" style="width:${(100 - part).toFixed(1)}%"></i></div><div><span>Out</span><b>${esc(money(m.out, 'CAD'))}</b></div>${m.artists > 0 ? `<p class="sm in1">${esc(money(m.artists, 'CAD'))} of it went to artists</p>` : ''}</div>
      ${sec('Also here')}${list([
    row({ t: 'Invoices', d: invoiceWords(), pic: mark('doc'), act: to('invoices') }),
    row({ t: 'Artists', d: owed.length ? `You owe ${moneys(artistSum)}` : 'Nobody is waiting to be paid', pic: mark('person'), act: to('artists') }),
  ])}
      <div class="apps under1">${app('Stripe', 'card', to('page', 'reconcile'))}${app('Bank', 'bank', to('bank'))}${app('Receipts', 'slip', to('receipts'), reviewQueueSnapshot().summary.total)}${app('Tax Centre', 'tax', to('tax'))}${app('Costs of a book', 'scale', to('pick', 'expenses'))}${app('Every sale', 'chart', to('history'))}${app('Pay codes', 'qr', to('page', 'qrcodes'))}</div>`,
  };
}

// ── Invoices ───────────────────────────────────────────

/** What is still owed, by currency. @param {ReturnType<typeof invoices>} rows */
function owedOn(rows) {
  /** @type {Record<string, number>} */
  const sum = {};
  for (const r of rows) { const c = codeOn(r.inv); sum[c] = roundCents((sum[c] || 0) + r.left); }
  return sum;
}
const waitingOn = (/** @type {ReturnType<typeof invoices>} */ all) => all.filter((r) => r.state === 'late' || r.state === 'open');
function invoiceWords() {
  const all = invoices(), open = waitingOn(all), late = open.filter((r) => r.state === 'late').length;
  return open.length ? `${moneys(owedOn(open), many(open.length, 'invoice'))} waiting${late ? `, ${late} late` : ''}` : all.length ? 'All paid' : 'None yet';
}
const WORD = { draft: 'Not sent', late: 'Late', open: 'Waiting', paid: 'Paid', off: 'Cancelled' };
/** @returns {import('./kit.js').Screen} */
export function invoicesScreen() {
  const all = invoices(), open = waitingOn(all), kind = S.pick.invoices || (open.length ? 'open' : 'all');
  const shown = all.filter((r) => (kind === 'all' ? true : kind === 'open' ? r.state === 'late' || r.state === 'open' : r.state === kind));
  // The latest first is right for a list to look things up in; what is late comes first when it is a list to chase.
  if (kind === 'open') shown.sort((a, b) => String(a.inv.dueDate || '9').localeCompare(String(b.inv.dueDate || '9')));
  return {
    hd: pageTop('Invoices'),
    bd: `${big(esc(moneys(owedOn(open), all.length ? 'All paid' : 'No invoices')), open.length ? `waiting on ${many(open.length, 'invoice')}` : 'Nobody owes you on an invoice')}
      ${all.length ? chips('invoices', [['open', 'Waiting', open.length], ['draft', 'Not sent', all.filter((r) => r.state === 'draft').length], ['paid', 'Paid'], ['all', 'All']], open.length ? 'open' : 'all') : ''}
      ${list(shown.slice(0, 120).map(({ bookId, inv, left, state }) => row({
    t: inv.storeName || inv.num || 'An invoice', d: [inv.num, state === 'late' || state === 'open' ? (inv.dueDate ? `${state === 'late' ? 'late since' : 'due'} ${shortDate(inv.dueDate)}` : 'no due date') : WORD[state].toLowerCase()].filter(Boolean).join(', '), warn: state === 'late',
    pic: coverOf(bookId, 'th'), end: esc(money(state === 'paid' || state === 'off' ? Number(inv.total) || 0 : left, codeOn(inv))), act: to('invoice', String(inv.id)),
  })), 'None of these.')}
      <div class="acts">${btn(`${ic('plus')}Write one`, to('shops'), 'w')}</div><p class="sm pad">An invoice starts from a shop: open the shop, then Ask for it.</p>`,
  };
}

// ── Artists ────────────────────────────────────────────

/** @returns {import('./kit.js').Screen} */
export function artistsScreen() {
  const all = artists(), owed = all.filter((a) => a.pay > 0.004).sort((a, b) => b.pay - a.pay), rest = all.filter((a) => !owed.includes(a));
  /** @type {Record<string, number>} */
  const sum = {};
  for (const a of owed) sum[a.code] = roundCents((sum[a.code] || 0) + a.pay);
  const line = (/** @type {(typeof all)[number]} */ a) => {
    const sum = a.pay || a.back;
    return row({ t: a.name, d: BOOKS[a.id].title, pic: coverOf(a.id, 'th'), end: sum > 0.004 ? esc(money(sum, a.code)) : '', small: a.pay ? 'to pay them' : a.back ? 'they owe you' : a.set ? 'Even' : 'No share set', act: to('artist', a.id) });
  };
  return {
    hd: pageTop('Artists'),
    bd: `${big(owed.length ? esc(moneys(sum)) : 'Nothing to pay', owed.length ? `owed to ${many(owed.length, 'artist')}` : 'Every artist is up to date')}
      ${owed.length ? list(owed.map(line)) : ''}${rest.length ? `${owed.length ? sec('The others') : ''}${list(rest.map(line))}` : ''}
      ${all.length ? note('Tap an artist to see how it adds up, send them their statement, or write down that you paid them. The app never moves money by itself.') : ''}`,
  };
}

// ── A receipt, by camera ───────────────────────────────

/** @returns {import('./kit.js').Screen} */
export function snapScreen() {
  const file = (/** @type {string} */ text, /** @type {string} */ cls, /** @type {string} */ more) => `<label class="b ${cls}">${text}<input class="vh" type="file" ${more} ${on.change('openPhoneReceipts', now('this'))}></label>`;
  return {
    cls: 'black',
    hd: pageTop('Snap a receipt', '', 'x'),
    raw: `<div class="cam"><div class="paper" aria-hidden="true"><h3>Hill Street Print</h3><div><span>Card stock</span><span>26.00</span></div><div><span>Trim and fold</span><span>14.50</span></div><div><span>Tax</span><span>5.27</span></div><div class="tt"><span>Total</span><span>45.77</span></div></div></div><p class="say mid pad">Lay it flat, with the total and the date in view.</p>`,
    ft: `<div class="grow">${file(`${ic('camera')}Take the picture`, 'k full', 'accept="image/*" capture="environment"')}<div class="acts">${file('Choose photos or a PDF', 'i w s', 'accept="image/*,.pdf" multiple')}</div></div>`,
  };
}
