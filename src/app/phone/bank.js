// The bank, one line at a time: what was it for? The guesses, the answers and what they write in the books are the Bank
// check's own (features/bank-check.js bankHand). Statements, banks, rules and closing a month stay on its full page.
import { on } from '../../lib/actions.js';
import { receipts } from '../../features/receipts-door.js';
import { EXPENSE_CATEGORIES } from '../../features/book-expenses.js';
import { S, big, btn, chips, clear, dots, esc, finder, ic, item, list, loading, many, money, pageTop, row, sec, sheet, shortDate, sums, to, tool } from './kit.js';

/** @typedef {{ id: string, out: boolean, date: string, amount: number, currency: string, name: string, account: string, locked: boolean, place: string, as: string, cat: string, guess: string, guessCat: string, bill: { id: string, name: string } | null, maybe: { id: string, label: string } | null, with: string }} Line */
/** @type {any} */
let hand = null;
let asking = false, failed = false;
/** The bank check's working, once it has read what is kept. */
export function bankReady() {
  if (!hand && !asking && !failed) {
    asking = true;
    void receipts.get().then(() => receipts.call('openBankHand')).then((h) => { hand = h; failed = !h; }, () => { failed = true; }).then(() => { asking = false; dispatchEvent(new Event('website-link-changed')); });
  }
  return hand;
}
export const bankAgain = () => { failed = false; };
/** @returns {Line[]} */
const lines = () => [...hand.lines()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
export const bankLine = (/** @type {string} */ id) => (hand ? lines().find((l) => l.id === id) : null);
const sum = (/** @type {Line} */ l) => esc(money(l.amount, l.currency));
const WORD = { business: 'Business', personal: 'Personal', transfer: 'Between your accounts', cash: 'Cash for the business', author: 'Paid an artist', split: 'Part business', subscription: 'A repeating cost', receipt: 'Matched to a cost', payout: 'Matched to sales', refund: 'A refund', other_income: 'Other income', owner_contrib: 'Your own money in', transfer_in: 'Between your accounts' };
const says = (/** @type {Line} */ l) => l.cat || l.with || WORD[l.as] || 'Done';
/** What the app thinks it was, and the press that says yes. @param {Line} l @returns {[string, string, string] | null} */
function guess(l) {
  if (l.maybe) return [`It’s ${l.maybe.label}`, 'Looks like a cost you already have', on.click('phoneBank', 'maybe', l.id, l.maybe.id)];
  if (l.bill) return [`It’s ${l.bill.name}`, 'One of your repeating costs', on.click('phoneBank', 'bill', l.id, l.bill.id)];
  if (l.guess === 'business' && l.guessCat) return [l.guessCat, 'The app’s guess', on.click('phoneBank', 'cat', l.id, l.guessCat)];
  if (l.guess && WORD[l.guess]) return [WORD[l.guess], 'The app’s guess', on.click('phoneBank', l.guess, l.id, '')];
  return null;
}
const isOpen = (/** @type {Line} */ l) => !l.locked && (l.place === 'waiting' || l.place === 'maybe');

/** @returns {import('./kit.js').Screen} */
export function bankScreen() {
  const h = bankReady(), full = dots(sheet('bank-all'));
  if (!h) return failed ? { hd: pageTop('Bank', full), bd: `<div class="card"><h2>The bank lines couldn’t be opened</h2><p class="sm in1">Check your connection, then try again.</p><div class="acts">${btn('Try again', tool('bank-again'), 'k w')}</div></div>` } : { hd: pageTop('Bank'), bd: loading('Opening your bank lines') };
  const all = lines(), open = all.filter(isOpen), out = open.filter((l) => l.out), into = open.filter((l) => !l.out), x = out[0], g = x && guess(x), sure = h.ready(), done = all.length - open.length;
  if (!all.length) return { hd: pageTop('Bank', full), bd: big('No lines yet', 'Connect a bank or add a statement file on the full page'), ft: btn('Open the full page', tool('bank-page'), 'k w') };
  return {
    hd: pageTop('Bank', full),
    bd: `${big(open.length ? many(open.length, 'line') : 'All answered', `${done} of ${all.length} have an answer`)}<div class="prog"><i style="width:${(done / all.length * 100).toFixed(1)}%"></i></div>
      ${x ? `<div class="deck one"><div class="c front plain"><div class="h"><span>${shortDate(x.date)}${x.account ? `, ${esc(x.account)}` : ''}</span><span class="pips" aria-hidden="true">${out.slice(0, 8).map((_, i) => `<i${i ? '' : ' class="y"'}></i>`).join('')}</span></div>
        <strong>${sum(x)}</strong><p>${esc(x.name)}</p>${g ? `<p class="sm in1">${g[1]}</p>${btn(esc(g[0]), g[2], 'k full')}` : ''}
        <div class="a">${btn('Business', x.guessCat ? on.click('phoneBank', 'cat', x.id, x.guessCat) : sheet('bank-cat', x.id), 'i w s')}${btn('Personal', on.click('phoneBank', 'personal', x.id, ''), 'i w s')}<button type="button" class="b i s" ${sheet('bank-line', x.id)} aria-label="More answers">${ic('dots')}</button></div></div></div>` : into.length ? '' : clear('Every line has an answer', 'Close the month on the full page when your statement is in.')}
      ${sure > 1 ? `<div class="acts">${btn(`${ic('check')}Yes to ${sure} it’s sure of`, on.click('phoneBank', 'sure', '', ''), 'w')}</div>` : ''}
      ${into.length ? sec('Money in') + list(into.slice(0, 12).map((l) => row({ t: l.name, d: [shortDate(l.date), l.maybe ? `maybe ${l.maybe.label}` : 'what was it?'].join(', '), end: `+${sum(l)}`, act: tool('bank-page', l.id) }))) : ''}
      ${sec('Also here')}${list([item('Every line', 'doc', to('banklines'), 'Look one up, or take an answer back'), item('Close a month', 'cal', tool('bank-page'), 'Check it against your statement'), item('Banks, rules and files', 'bank', tool('bank-page'))])}`,
  };
}
const CAT_MOST = 24;
/** @param {string} id @returns {import('./kit.js').Sheet} */
export const bankCatSheet = (id) => ({ t: 'What was it for?', b: `<div class="opts">${EXPENSE_CATEGORIES.slice(0, CAT_MOST).map((c) => `<button type="button" ${on.click('phoneBank', 'cat', id, c)}>${esc(c)}</button>`).join('')}</div>` });
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function bankLineSheet(id) {
  const l = bankReady() && bankLine(id);
  if (!l) return { t: 'A bank line', b: '<p class="under1">This line isn’t here any more.</p>' };
  const head = `<div class="card">${sums([[esc(l.name), sum(l)], ['The day', shortDate(l.date)], l.account && ['Account', esc(l.account)], !isOpen(l) && ['Filed as', esc(says(l)), true]])}</div><div class="in1"></div>`;
  if (!l.out || l.locked) return { t: l.locked ? 'Locked' : 'Money in', b: `${head}${l.locked ? '<p class="under1">Its month is closed. Open the month again on the full page to change it.</p>' : ''}${list([item('Open it on the full page', 'bank', tool('bank-page', id))])}` };
  return {
    t: isOpen(l) ? 'What was it?' : 'A bank line',
    b: head + list(isOpen(l) ? [
      item('A business cost', 'tag', sheet('bank-cat', id), 'Pick what it was for'),
      item('Between my own accounts', 'back2', on.click('phoneBank', 'transfer', id, '')),
      item('Cash for the business', 'cash', on.click('phoneBank', 'cash', id, '')),
      l.maybe && item('Not that one', 'x', on.click('phoneBank', 'not', id, ''), l.maybe.label),
      item('Split it, or match it by hand', 'layers', tool('bank-page', id)),
    ] : [item('Take the answer back', 'undo', on.click('phoneBank', 'back', id, '')), item('See everything about it', 'doc', tool('bank-page', id))]),
  };
}
const MOST = 80;
/** The lines that fit what is picked and typed. */
export function bankLinesList() {
  const words = (S.typed.bank || '').trim().toLowerCase(), kind = S.pick.banklines || 'all';
  const some = lines().filter((l) => (kind === 'open' ? isOpen(l) : kind === 'in' ? !l.out : kind === 'aside' ? l.place === 'aside' : kind === 'done' ? l.place === 'done' : true) && (!words || `${l.name} ${l.amount.toFixed(2)} ${l.cat} ${l.date}`.toLowerCase().includes(words)));
  return `${list(some.slice(0, MOST).map((l) => row({ t: l.name, d: [shortDate(l.date), isOpen(l) ? 'no answer yet' : says(l)].join(', '), warn: isOpen(l), end: `${l.out ? '' : '+'}${sum(l)}`, act: sheet('bank-line', l.id) })), 'No line has that in it.')}
      ${some.length > MOST ? `<p class="sm pad">The latest ${MOST}. Type a shop to find an older one.</p>` : ''}`;
}
/** @returns {import('./kit.js').Screen} */
export function bankLinesScreen() {
  if (!bankReady()) return { hd: pageTop('Every line'), bd: loading('Opening your bank lines') };
  return {
    hd: pageTop('Every line'),
    bd: `${finder('Find a line', 'bank', 'Shop or amount')}
      ${chips('banklines', [['all', 'All'], ['open', 'To answer', lines().filter(isOpen).length], ['done', 'In your books'], ['aside', 'Set aside'], ['in', 'Money in']], 'all')}
      <div data-found>${bankLinesList()}</div>`,
  };
}
/** @returns {import('./kit.js').Sheet} */
export const bankAllSheet = () => ({ t: 'Bank', b: list([item('Get new lines, or add a statement', 'bank', tool('bank-page')), item('Your rules', 'flag', tool('bank-page')), item('Receipts waiting', 'slip', to('receipts')), item('Mistakes and double charges', 'alert', to('checks'))]) });
