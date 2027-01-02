// To sort: one question at a time about everything that waits for an answer, what the app is sure of, and how far the month is.
// The list is worked out in lib/money-sort.js. Every answer is written by the page that owns it: Bank check, the review list, Stripe.
import { startupPreviewActive } from '../core/startup-state.js';
import { BOOKS, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { now, on } from '../lib/actions.js';
import { fromCents, toCents } from '../lib/cents.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { prettyShop } from '../lib/bank-names.js';
import { questionFor, sameShop, toSort } from '../lib/money-sort.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { autoDoneLine, offerHtml } from './money-auto.js';
import { pressKey } from './money-keys.js';
import { shareWords, sharesHtml, sharesOf, splitLink } from './money-split.js';
import { keepBothCopies, keepOneCopy, readTwice, twicePictures, twiceWhy } from './money-twice.js';
import { M, bankReady, clearPicks, say } from './money-state.js';
import { act, bookCoverHtml, booksFirst, btn, cardHtml, esc, longDate, many, money, monthName, paperHtml, row, shortDate, square, titleOf } from './money-parts.js';
import { _reconRecordPicks } from './payments-list.js';
import { flags } from './payments-cards.js';
import { _reconDefaultQty, _reconIsPickable, _reconSuggestion, paymentPiles } from './payments-piles.js';
import { openMoney } from './money-nav.js';
import { receipts } from './receipts-door.js';
import { openReviewInbox, pressReview, reviewQueueSnapshot } from './review-inbox.js';

const NEXT = 5, MOST = 80;
/** What was read for the draw in front of the owner, so a press answers what was on the screen. @type {any[]} */
let list = [];
/** @type {{ month: string, items: any[] }[]} */
let sure = [];
const isOpen = (/** @type {any} */ l) => !l.locked && (l.place === 'waiting' || l.place === 'maybe');

/** Everything that waits, in one list, and what one press covers. */
function readSorting() {
  const hand = bankReady(), lines = hand ? hand.lines() : [];
  const months = [...new Set(lines.filter(isOpen).map((/** @type {any} */ l) => String(l.date).slice(0, 7)))].sort().reverse();
  sure = months.map((month) => ({ month, items: hand.month(month)?.sure || [] })).filter((m) => m.items.length);
  const { items, rows } = reviewQueueSnapshot();
  const payments = paymentPiles(window._reconPayments || []).needs.map(({ p, c }) => ({ id: p.id, date: p.date, customer: p.customer, description: p.description, amount: p.amount, currency: p.currency, p, c }));
  const ids = new Set(sure.flatMap((m) => m.items.map((y) => y.id)));
  list = toSort({ lines, reviews: items.map((/** @type {any} */ i) => ({ ...i, draft: rows.get(i.key)?.draft })), payments, twice: readTwice(), lost: startupPreviewActive() ? [] : hand?.lostCosts?.() || [], sure: ids, skip: M.skip });
  // "Not that one" leads to the plain question: put it back, or was it deleted?
  for (const x of list) if (x.kind === 'lost' && x.id === M.pick.notLike) x.gone.like = null;
  // The bank writes its shops in capitals with the town behind them.
  for (const x of list) if (x.line) x.shop = prettyShop(x.name) || x.name;
  const at = list.findIndex((x) => x.id === M.front);
  if (at > 0) list.unshift(...list.splice(at, 1));
  M.waiting = list.length + ids.size;
  return list;
}

/** The last cost from the same shop: its book is the guess for this one. @param {string} name */
function bookFromBefore(name) {
  let best = null;
  for (const e of allCanonicalExpenses({ taxCenter: TAX_CENTER, states })) {
    if ((!best || String(e.date) > String(best.date)) && sameShop(name, e.vendor || e.desc || '')) best = e;
  }
  return best?._bookId && BOOKS[best._bookId] ? best._bookId : '';
}

/** The book a thing would go on: the one picked, or the app's guess. @param {any} x */
function bookFor(x) {
  if (M.pick.book !== undefined) return M.pick.book;
  if (x.kind === 'payment') return _reconIsPickable(x.pay.c) ? _reconSuggestion(x.pay.p, x.pay.c).pick?.bookId || '' : '';
  const business = x.kind === 'charge' && !x.line.maybe && !x.line.bill && (x.line.guess === 'business' || x.review);
  return business ? bookFromBefore(x.name) : '';
}

const caption = (/** @type {string} */ of, /** @type {string} */ text) => `<span class="mp-cap"><b>${of}</b> ${esc(text)}</span>`;
const pic = (/** @type {string} */ html, /** @type {string} */ cap) => `<div>${html}${cap}</div>`;
/** A cost that should be there and isn't, drawn where it would be. */
const gonePaper = (/** @type {string} */ name, /** @type {string} */ sum) => paperHtml(name, sum, 'is-none');
const noPaper = '<span class="mp-paper is-none" aria-hidden="true"></span>';

/** What the thing looks like: the charge, its receipt and its book, side by side. */
function pictures(/** @type {any} */ x, /** @type {string} */ bookId, /** @type {string} */ how) {
  const sum = money(x.amount, x.currency), parts = [];
  if (x.kind === 'twice') return twicePictures(x.find);
  if (x.kind === 'lost') {
    const { like, kept, category, missing, of } = x.gone;
    parts.push(pic(cardHtml(x.line.account || 'Your bank', sum, 'bank'), caption('Bank', shortDate(x.date))));
    if (like) parts.push(pic(paperHtml(like.vendor || like.desc || 'A cost', sum), caption('Your books', shortDate(like.date))));
    else if (kept) {
      const left = fromCents(toCents(x.amount) - toCents(kept.amount));
      parts.push(pic(paperHtml(kept.name, money(kept.amount, x.currency)), caption('Filed', many(of - missing, 'part', 'parts'))), pic(gonePaper('Missing', left > 0 ? money(left, x.currency) : ''), caption('Gone', many(missing, 'part', 'parts'))));
    } else parts.push(pic(gonePaper(category || nameOf(x), sum), caption('Your books', 'gone')));
  }
  else if (x.kind === 'charge' || x.kind === 'deposit') {
    parts.push(pic(cardHtml(x.line.account || 'Your bank', `${x.kind === 'deposit' ? '+' : ''}${sum}`, 'bank'), caption('Bank', shortDate(x.date))));
    if (x.review) parts.push(pic(paperHtml(x.review.draft?.vendor || x.name, sum), caption('Email', 'receipt found')));
    else if (x.line.maybe) parts.push(pic(paperHtml(x.line.maybe.label.split(' · ')[0], sum), caption('Your books', 'the same amount')));
    else if (x.kind === 'charge' && (how === 'cat' || !how)) parts.push(pic(noPaper, caption('Email', 'no receipt yet')));
  } else if (x.kind === 'double') parts.push(pic(paperHtml(x.name, sum), caption('Subscription', 'counted')), pic(paperHtml(x.name, sum), caption('Receipt', 'counted too')));
  else if (x.filed) parts.push(pic(cardHtml(x.filed.account || 'Your bank', sum, 'bank'), caption('Bank', `filed, ${shortDate(x.filed.date)}`)), pic(paperHtml(x.name, sum), caption('Email', 'receipt found')));
  else parts.push(pic(paperHtml(x.name, x.amount ? sum : 'No total'), caption(x.kind === 'label' ? 'Label' : 'Email', x.kind === 'label' ? shortDate(x.date) : 'no bank charge yet')));
  if (bookId) parts.push(pic(bookCoverHtml(bookId, 'large'), caption('Book', M.pick.book ? 'your pick' : 'a guess')));
  return `<div class="mp-pics is-${parts.length}${M.open === x.id ? ' is-small' : ''}">${parts.join('')}</div>`;
}

/** Covers to press, four to a row. @param {string[]} ids @param {string | string[]} picked several when it is shared @param {boolean} [press] with The press itself first */
function covers(ids, picked, press = false) {
  const one = (/** @type {string} */ id, /** @type {string} */ html, /** @type {string} */ name) => `<button type="button" aria-pressed="${Array.isArray(picked) ? picked.includes(id) : id === picked}" aria-label="${esc(name)}" ${act(Array.isArray(picked) ? 'share1' : 'book', id)}>${html}</button>`;
  return `<div class="mp-covers">${press ? one('', '<span class="mp-press">The press</span>', 'The press, no book') : ''}${ids.map((id) => one(id, bookCoverHtml(id, press ? 'mid' : 'large'), titleOf(id))).join('')}</div>`;
}

function paymentBody(/** @type {any} */ x, /** @type {string} */ bookId) {
  const { p, c } = x.pay;
  if (!_reconIsPickable(c)) return `<h3 class="mp-ask">This one is for an invoice. Which?</h3><div class="mp-acts">${btn('Open it in Stripe', act('stripe', p.id), 'gold')}${btn('Skip', act('skip', x.id), 'mp-plain')}</div>`;
  const { pick, fits } = _reconSuggestion(p, c);
  const qty = M.pick.qty || (bookId ? _reconDefaultQty(p, bookId) : 1);
  return `<h3 class="mp-ask">Which book was it?</h3>${covers(booksFirst([pick?.bookId, ...fits].filter(Boolean)), bookId)}
    <div class="mp-acts">${btn('Record sale', act('yes', x.id), 'gold', bookId ? '' : 'disabled')}<span class="mp-step"><button type="button" aria-label="One copy less" ${act('qty', qty - 1)}${qty < 2 ? ' disabled' : ''}>−</button><b>${many(qty, 'copy', 'copies')}</b><button type="button" aria-label="One copy more" ${act('qty', qty + 1)}>+</button></span>
    ${btn('More about it', act('stripe', p.id))}${btn('Skip', act('skip', x.id), 'mp-plain')}</div>`;
}

const FROM = [['owner_contrib', 'My own money put in'], ['transfer_in', 'From another of my accounts'], ['skip', 'Not business']];
/** The change: what it was for, and which book. */
function changeBody(/** @type {any} */ x, /** @type {string} */ file, /** @type {string} */ bookId) {
  const cat = M.pick.cat ?? file;
  const only = x.kind === 'receipt';
  return `<div class="mp-change"><label class="mp-cat"><span>Kind of cost</span><select ${on.change('moneyPress', 'cat', now('value'))}><option value="">Pick one</option>${EXPENSE_CATEGORIES.map((c) => `<option${c === cat ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    ${only ? '' : `<div class="mp-head"><p class="mp-small">${M.pick.split ? 'Which books share it?' : 'Which book was it for?'}</p>${splitLink(bookId)}</div>${covers(booksFirst([bookId, ...(M.pick.split || [])].filter(Boolean)), M.pick.split || bookId, true)}${sharesHtml(x)}`}</div>`;
}

function askBody(/** @type {any} */ x) {
  const bookId = bookFor(x), q = questionFor(x, titleOf(bookId));
  if (x.kind === 'payment') return paymentBody(x, bookId);
  const files = ['pair', 'cat', 'file', ''].includes(q.how) && (x.kind === 'charge' || x.kind === 'receipt');
  const open = M.open === x.id || (!q.how && x.kind === 'charge'), cat = M.pick.cat ?? q.file;
  const skip = btn('Skip', act('skip', x.id), 'mp-plain', pressKey('S')), menu = `mp-more-${esc(x.id.replace(/\W/g, '-'))}`, yesKey = pressKey('Y');
  const more = (/** @type {string[]} */ items) => `<button type="button" class="btn" popovertarget="${menu}">More</button><div id="${menu}" class="cl-menu" popover>${items.join('')}</div>`;
  const item = (/** @type {string} */ text, /** @type {string} */ does) => `<button type="button" class="cl-menu-item" popovertarget="${menu}" popovertargetaction="hide" ${does}>${text}</button>`;
  const ask = `<h3 class="mp-ask">${esc(open && x.kind === 'charge' ? 'What was this for?' : q.ask)}</h3>`;
  /** @type {string[]} */
  let acts = [];
  if (x.kind === 'deposit') {
    acts = [q.how ? btn(q.yes, act('yes', x.id), 'gold', yesKey) : btn('Match it to a sale', act('bank', x.line.id), 'gold'),
      more([...(q.how ? [item('Match it to something else', act('bank', x.line.id))] : []), ...FROM.map(([as, text]) => item(text, act('from', x.id, as)))])];
  } else if (x.kind === 'double' || x.kind === 'twice') acts = [btn(q.yes, act('yes', x.id), 'gold', yesKey), btn('Keep both', act('apart', x.id))];
  else if (x.kind === 'lost') acts = [q.how ? btn(q.yes, act('yes', x.id), 'gold', yesKey) : btn('See the charge', act('bank', x.line.id), 'gold', yesKey), q.how === 'lostIs' ? btn('Not that one', act('notLike', x.id), '', pressKey('N')) : btn('I deleted it', act('leaveOut', x.id), '', pressKey('D'))];
  else if (x.kind === 'label') acts = [btn('Pick the order', act('review', x.review.key), 'gold')];
  else if (open) {
    acts = [btn('File it', act('file', x.id), 'gold', cat && (sharesOf(x)?.ok ?? true) ? yesKey : 'disabled'), ...(q.how ? [btn('Back', act('change', ''), '', pressKey('C'))] : [])];
    if (x.kind === 'charge') acts.push(...(q.how ? [] : [btn('It’s personal', act('as', x.id, 'personal'), '', pressKey('P'))]), more([...(q.how ? [item('It’s personal', act('as', x.id, 'personal'))] : []), item('Between my own accounts', act('as', x.id, 'transfer')), item('Cash for the business', act('as', x.id, 'cash')), item('Part of it is personal, or match it by hand', act('bank', x.line.id))]));
  } else {
    acts = [q.how ? btn(q.yes, act('yes', x.id), 'gold', yesKey) : btn('Look at it', act('review', x.review?.key || ''), 'gold')];
    if (q.how === 'maybe') acts.push(btn('Not that one', act('not', x.id)));
    else if (files || WHAT_ELSE.has(q.how)) acts.push(btn('Change', act('change', x.id), '', pressKey('C')));
    if (x.kind === 'charge' && q.how !== 'personal') acts.push(btn('It’s personal', act('as', x.id, 'personal'), '', pressKey('P')));
    if (x.kind === 'receipt' && q.how) acts.push(btn('See it', act('review', x.review.key)));
  }
  return `${pictures(x, x.kind === 'deposit' || x.kind === 'receipt' || x.kind === 'lost' || M.pick.split ? '' : bookId, open ? '' : q.how)}${ask}${x.kind === 'twice' || x.kind === 'lost' ? `<p class="mp-why">${esc(x.kind === 'twice' ? twiceWhy(x.find) : lostWhy(x.gone))}</p>` : ''}${open ? changeBody(x, q.file, bookId) : ''}<div class="mp-acts">${acts.join('')}${skip}</div>`;
}
/** What goes back, or what may be standing in for it already. @param {any} g */
function lostWhy(g) {
  if (g.like) return 'The cost you filed is gone. This one is the same amount.';
  if (g.missing < g.of) return 'If you didn’t delete it, press Move back there and file it again.';
  const on = g.books.filter(Boolean).map(titleOf).filter(Boolean);
  return `It goes back ${g.of > 1 ? 'in the same parts' : `as ${g.category || 'Other'}`}${on.length ? `, for ${on.join(' and ')}` : ''}.`;
}
const WHAT_ELSE = new Set(['bill', 'personal', 'transfer', 'cash']);

const KIND = { charge: ['bank', 'sky'], deposit: ['bank', 'sky'], payment: ['payments', 'mint'], receipt: ['mail', 'lilac'], label: ['truck', 'lilac'], double: ['copy', 'apricot'], twice: ['copy', 'apricot'], lost: ['bank', 'apricot'] };
/** Its one question in a few words, for the list. */
function shortAsk(/** @type {any} */ x) {
  if (x.kind === 'charge') return x.line.maybe ? 'A cost you already have?' : x.line.bill ? `Your ${x.line.bill.name} bill?` : x.review ? 'Its receipt came by email' : x.line.guess === 'business' && x.line.guessCat ? `${x.line.guessCat}?` : 'What was it for?';
  if (x.kind === 'deposit') return x.line.maybe ? `${x.line.maybe.label}?` : 'Where did it come from?';
  return { payment: x.pay?.p.disputed ? 'Disputed. Which book?' : x.pay?.p.refunded ? 'Part refunded. Which book?' : 'Which book?', receipt: 'Receipt, no bank charge yet', label: 'Which order?', double: 'In your books twice?', twice: 'In your books twice?', lost: 'Its cost is gone' }[/** @type {'payment'} */ (x.kind)];
}
const nameOf = (/** @type {any} */ x) => x.shop || x.name || 'No name on it';
const listRow = (/** @type {any} */ x) => row({ pic: square(...(/** @type {[string, string]} */ (KIND[/** @type {'charge'} */ (x.kind)]))), name: nameOf(x), line: shortAsk(x), end: x.amount ? `${x.kind === 'deposit' || x.kind === 'payment' ? '+' : ''}${money(x.amount, x.currency)}` : '', does: act('front', x.id) });

function monthTile() {
  const m = M.hand?.month();
  if (!m?.total) return '';
  const left = m.total - m.answered;
  const bars = m.total <= 62 ? Array.from({ length: m.total }, (_, i) => `<i class="${i < m.answered ? 'is-done' : i === m.answered ? 'is-next' : ''}"></i>`).join('') : '';
  return `<section class="mp-tile is-ink"><div class="mp-head"><h3>${esc(monthName(m.month))}</h3><button type="button" class="mp-link" ${on.click('openMoney', 'auto')}>${esc(autoDoneLine())}</button></div>
    <p class="mp-mid">${m.answered} of ${m.total} done</p><p class="mp-small">${left ? `Answer the last ${left === 1 ? 'one' : left}${m.ended ? ' and the month closes' : ''}.` : m.ended ? 'Everything in it has an answer.' : 'Everything so far has an answer.'}</p>
    ${bars ? `<div class="mp-ticks" aria-hidden="true">${bars}</div>` : `<div class="mp-track" aria-hidden="true"><i style="--w:${(m.answered / m.total * 100).toFixed(1)}%"></i></div>`}</section>`;
}

function sureTile() {
  const all = sure.flatMap((m) => m.items.map((y) => ({ ...y, month: m.month })));
  if (!all.length) return '';
  const some = M.allSure ? all : all.slice(0, NEXT);
  return `<section class="mp-tile is-mint"><div class="mp-head"><div><h3>${all.length === 1 ? 'The app is sure of this one' : `The app is sure of these ${all.length}`}</h3><p class="mp-small">Press ${all.length === 1 ? 'it' : 'one'} if it looks wrong.</p></div>${btn(all.length === 1 ? 'Yes' : `Yes to all ${all.length}`, act('yesAll'), 'mp-white', M.busy ? 'disabled' : '')}</div>
    <ul class="mp-sures">${some.map((y) => `<li><button type="button" ${act('wrong', y.month, y.id)}><strong>${y.into ? '+' : ''}${esc(money(y.amount, y.currency))}</strong><b>${esc(y.name)}</b><small>${esc([y.what, y.why].filter(Boolean).join(', '))}</small></button></li>`).join('')}</ul>
    ${all.length > some.length ? `<button type="button" class="mp-link" ${act('allSure')}>See all ${all.length}</button>` : ''}</section>`;
}

/** What the bank page needs before there is anything to sort. */
function firstTile() {
  if (M.failed) return `<section class="mp-tile is-lead"><h3 class="mp-ask">The bank lines couldn’t be opened</h3><p>Receipts and card payments still show here. Check your connection, then try again.</p><div class="mp-acts">${btn('Try again', act('again'), 'gold')}</div></section>`;
  if (!M.hand) return '<section class="mp-tile is-lead is-wait" aria-busy="true"><p class="mp-mid">Looking through your bank lines</p><p>This takes a moment the first time.</p></section>';
  if (!M.hand.months().length) return `<section class="mp-tile is-lead"><h3 class="mp-ask">Bring your bank in, and it starts sorting</h3><p>Connect your bank or add a statement file. Everything that needs an answer then shows here, one question at a time.</p><div class="mp-acts">${btn('Open Bank check', on.click('openMoney', 'bank'), 'gold')}</div></section>`;
  return `<section class="mp-tile is-mint is-lead"><p class="mp-big">All sorted</p><p>Every charge, receipt and card payment has an answer. New ones show here as they come in.</p></section>`;
}

/** The thing in front, with its one question. @param {any[]} all */
function leadTile(all) {
  const x = all[0];
  return x ? `<section class="mp-tile is-apricot is-lead"><div class="mp-head"><div><p class="mp-big">${x.amount ? `${x.kind === 'deposit' || x.kind === 'payment' ? '+' : ''}${esc(money(x.amount, x.currency))}` : 'No total yet'}</p><p class="mp-who"><b${x.shop ? ` title="${esc(x.name)}"` : ''}>${esc(nameOf(x))}</b>${x.date ? `, ${longDate(x.date)}` : ''}</p></div><span class="sp-flags">${x.kind === 'payment' ? flags(x.pay.p) : ''}<span class="mp-small">1 of ${all.length}</span></span></div>${askBody(x)}</section>` : firstTile();
}
/** The first question for the phone's Money tab, and the next few. */
export function frontOfSorting() {
  const all = readSorting(), m = M.hand?.month();
  return { lead: leadTile(all), next: all.slice(1, 4).map((x) => ({ id: x.id, name: nameOf(x), ask: shortAsk(x), sum: x.amount ? money(x.amount, x.currency) : '' })), sure: sureTile(), month: m?.total ? { name: monthName(m.month), total: m.total, done: m.answered } : null };
}

export function sortHtml() {
  const all = readSorting();
  const rest = all.slice(1), some = M.all ? rest.slice(0, MOST) : rest.slice(0, NEXT);
  const lead = leadTile(all);
  const next = rest.length ? `<section class="mp-tile mp-next"><div class="mp-head"><h3>Next</h3></div><ul class="mp-list">${some.map(listRow).join('')}</ul>${rest.length > some.length ? `<button type="button" class="mp-link" ${act('all')}>See all ${rest.length}</button>` : ''}</section>` : '';
  const side = `${monthTile()}${next}`;
  return `<div class="mp-grid is-lead${side ? '' : ' is-alone'}${M.all ? ' is-long' : ''}">${lead}${side ? `<div class="mp-col">${side}</div>` : ''}</div>${offerHtml(all)}${sureTile()}`;
}

// ── The answers ──────────────────────────────────────────────────────────────

const find = (/** @type {string} */ id) => list.find((x) => x.id === id);
/** A press in the bank check, with its Undo. @param {() => Promise<any>} press */
async function inBank(press) {
  const h = M.hand, before = h.undoMark();
  const text = await press(), mark = h.undoMark();
  if (mark && mark !== before) return say(text || 'Done.', () => h.undo(mark));
  say(text || 'That didn’t hold. Open it in Bank check.');
}

/** File a charge as a business cost, on a book or the press, and put its emailed receipt on it. */
async function fileCharge(/** @type {any} */ x, /** @type {string} */ cat, /** @type {string} */ bookId, parts = /** @type {{ bookId: string, amount: number }[] | null} */ (null)) {
  const h = M.hand, id = x.line.id;
  const text = parts ? await h.fileSplit(id, cat, parts) : bookId ? await h.fileOnBook(id, cat, bookId) : await h.press({ bankFileCat: id, cat });
  const held = bookId || parts ? !text : !isOpen(h.lines().find((/** @type {any} */ l) => l.id === id) || { place: '' });
  if (!held) return say(text || 'That didn’t hold. Open it in Bank check.');
  const undoFile = h.undoMark();
  const where = parts ? `${cat}, shared between ${shareWords(parts)}` : bookId ? `${cat}, for ${titleOf(bookId)}` : cat, found = x.review && !parts ? await h.addReceipt(String(x.date).slice(0, 7), id) : false;
  const foundMark = found ? h.undoMark() : null;
  // The finder keeps its own receipts; one that came by the email sweep is put on the cost from the list it waits in.
  const takeOff = x.review && !found ? await receipts.call('putReceiptOnCost', x.review.draft, parts ? parts.map((p) => ({ bookId: p.bookId, bankLine: id })) : { bookId, bankLine: id }).catch(() => null) : null;
  say(`Filed as ${where}${found || takeOff ? ', with its receipt' : x.review ? '. Its receipt still waits here' : ''}.`, async () => {
    if (found) await h.undo(foundMark);
    const why = takeOff ? await takeOff() : '';
    if (why) return why;
    return h.undo(undoFile);
  });
}

/** A receipt for a charge that was filed before goes on that cost. */
async function keepOnFiled(/** @type {any} */ x) {
  const id = x.filed.id, parts = M.hand.sharedWith?.(id) || [];
  const takeOff = await receipts.call('putReceiptOnCost', x.review.draft, parts.length ? parts.map((/** @type {string} */ bookId) => ({ bookId, bankLine: id })) : { bankLine: id }).catch(() => null);
  say(takeOff ? 'The receipt is on that cost.' : 'The receipt couldn’t be kept. Check your connection or your receipts folder, and try again.', takeOff);
}

async function record(/** @type {any} */ x) {
  const { p, c } = x.pay, bookId = bookFor(x), qty = M.pick.qty || _reconDefaultQty(p, bookId);
  if (!bookId) return;
  const { done, noRate } = await _reconRecordPicks([{ p, bookId, qty, why: _reconSuggestion(p, c).pick?.bookId === bookId ? _reconSuggestion(p, c).pick?.why : 'picked' }]);
  say(done.length ? `${many(qty, 'copy', 'copies')} of ${titleOf(bookId)} recorded. Undo it in Stripe, under Done.` : noRate ? 'Waiting for the day’s exchange rate. Try again shortly.' : 'That payment is already recorded.');
}

async function putBack(/** @type {any} */ x) {
  const { why, undo } = await M.hand.putCostBack(x.line.id);
  say(why || `The cost for ${nameOf(x)} is back in your books.`, undo || null);
}

async function yes(/** @type {string} */ id) {
  const x = find(id);
  if (!x) return;
  const bookId = bookFor(x), q = questionFor(x, titleOf(bookId)), h = M.hand;
  if (q.how === 'maybe') return inBank(() => h.press({ bankConfirm: x.line.id, expense: x.line.maybe.id }));
  if (q.how === 'bill') return inBank(() => h.press({ bankBill: x.line.id, sub: x.line.bill.id }));
  if (q.how === 'deposit') return inBank(() => h.acceptDeposit(x.line.id));
  if (q.how === 'pair' || q.how === 'cat') return fileCharge(x, q.file, bookId);
  if (q.how === 'record' || x.kind === 'payment') return record(x);
  if (q.how === 'onto') return keepOnFiled(x);
  if (q.how === 'twice') return keepOneCopy(x.find);
  if (q.how === 'lost') return putBack(x);
  if (q.how === 'lostIs') {
    const { why, undo } = await h.lostIsThisCost(x.line.id, String(x.gone.like.id));
    return say(why || 'The charge is matched to that cost.', undo || null);
  }
  if (q.how === 'file' || q.how === 'merge') return pressReview(q.how, x.review.key);
  if (WHAT_ELSE.has(q.how)) return inBank(() => h.press({ line: x.line.id, bankAnswer: q.how }));
}

/** @type {Record<string, (...args: any[]) => any>} what changes the books; the page waits for each */
export const SORT_SAVES = {
  yes,
  async file(id) {
    const x = find(id), cat = x && (M.pick.cat ?? questionFor(x, '').file);
    if (!cat) return;
    const shares = sharesOf(x);
    if (shares && !shares.ok) return;
    if (x.kind === 'charge') return fileCharge(x, cat, bookFor(x), shares?.parts);
    await receipts.call('editReviewedReceipt', x.review.draft, 'category', cat);
    await pressReview('file', x.review.key);
  },
  as: (id, as) => { const x = find(id); return x && inBank(() => M.hand.press({ line: x.line.id, bankAnswer: as })); },
  from: (id, as) => { const x = find(id); return x && inBank(() => M.hand.press({ line: x.line.id, bankDepAnswer: as })); },
  not: (id) => { const x = find(id); return x && inBank(() => M.hand.press({ bankReject: x.line.id })); },
  apart: (id) => { const x = find(id); return x && (x.find ? keepBothCopies(x.find) : pressReview('keepApart', x.review.key)); },
  async leaveOut(id) { const x = find(id); if (x) say('Left out. It won’t ask about this one again.', await M.hand.leaveCostOut(x.line.id)); },
  async yesAll() {
    const n = sure.reduce((k, m) => k + m.items.length, 0), h = M.hand, marks = [];
    for (const { month } of sure) { const before = h.undoMark(); await h.yesToAll(month); if (h.undoMark() !== before) marks.push(h.undoMark()); }
    say(`${many(n, 'line')} sorted.`, marks.length ? async () => { for (const mark of marks.reverse()) await h.undo(mark); } : null);
  },
  async wrong(month, id) {
    const name = sure.flatMap((m) => m.items).find((y) => y.id === id)?.name || 'That one';
    await M.hand.notThis(month, id);
    M.front = `line:${id}`;
    say(`${name} is a question now.`);
  },
};
/** @type {Record<string, (...args: any[]) => any>} what only changes the page */
export const SORT_LOOKS = {
  skip(id) { M.skip = [...M.skip.filter((s) => s !== id), id]; M.front = ''; clearPicks(); },
  front(id) { M.front = id; M.skip = M.skip.filter((s) => s !== id); clearPicks(); document.querySelector('#money-body')?.scrollIntoView({ block: 'nearest' }); },
  all() { M.all = true; },
  allSure() { M.allSure = true; },
  change(id) { const at = id; clearPicks(); M.open = at; },
  notLike(id) { M.pick.notLike = id; },
  cat(value) { M.pick.cat = value; },
  book(id) { M.pick.book = id; delete M.pick.qty; },
  qty(n) { M.pick.qty = Math.max(1, Number(n) || 1); },
  again() { M.failed = false; },
  bank(id) { const l = list.find((x) => x.line?.id === id)?.line; void receipts.call('openBankCheckAt', id, String(l?.date || '').slice(0, 7)); },
  review(key) { openReviewInbox(key ? { key } : {}); },
  stripe() { openMoney('stripe'); },
};
