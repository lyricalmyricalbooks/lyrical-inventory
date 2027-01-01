// What a card payment looks like on the Stripe page: the one that needs a book, the ones behind it, the ones the app worked
// out, and the ones that are done. The field ids stay recon-<field>-<id>: recording reads them (payments-list.js).
import { BOOKS, BOOK_LIST, states } from '../core/store.js';
import { on } from '../lib/actions.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { findSaleForCharge } from '../lib/money-trail.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { booksInDescription, saleCodes } from '../lib/sale-codes.js';
import { stripeOrderNumber } from '../lib/stripe-sale-defaults.js';
import { bookCoverHtml, bookPickHtml, everyBookPicked } from './bento.js';
import { moneyLinkHtml } from './money-links.js';
import { longDate, many, money, shortDate, square } from './money-parts.js';
import { _reconDefaultQty, _reconSuggestion } from './payments-piles.js';

const DONE_SHOWN = 5;
const safe = (/** @type {any} */ p) => p.id.replace(/[^A-Za-z0-9_]/g, '');
const sum = (/** @type {any} */ p) => escapeHtml(money(p.amount, p.currency));
const who = (/** @type {any} */ p) => p.customer || (p.cardPresent ? 'Card reader' : 'Card payment');

function _reconBookOptions(selectedId, includeBlank, fits = []) {
  // includeBlank seeds a "— Choose book —" first option so an unmatched payment
  // can't be logged against the first book by a stray click. Selected when no
  // book is suggested, which also leaves the Record button disabled.
  const blank = includeBlank ? `<option value=""${selectedId ? '' : ' selected'}>— Choose book —</option>` : '';
  const option = b =>
    `<option value="${escapeHtml(b.id)}"${b.id === selectedId ? ' selected' : ''}>${escapeHtml(b.title)} · ${b.currency}${b.listPrice}</option>`;
  // Several books at the paid price: those go first, so the right one is
  // near the top instead of somewhere in the whole catalogue.
  const fitting = new Set(Array.isArray(fits) ? fits : []);
  if (fitting.size > 1) {
    const first = BOOK_LIST.filter(b => fitting.has(b.id));
    const rest = BOOK_LIST.filter(b => !fitting.has(b.id));
    return blank
      + `<optgroup label="Priced to match this payment">${first.map(option).join('')}</optgroup>`
      + (rest.length ? `<optgroup label="Other books">${rest.map(option).join('')}</optgroup>` : '');
  }
  return blank + BOOK_LIST.map(option).join('');
}

const _RECON_SUGGEST_WHY = {
  tag: 'paid through its own link',
  named: 'its title was typed on the card reader',
  written: 'the buyer wrote its title',
  remembered: 'you picked it for a payment like this before',
  price: 'it is the only book at this price',
};
function _reconSuggestPill(pick) {
  if (!pick || !BOOKS[pick.bookId]) return '';
  return `<div class="recon-suggest">${escapeHtml(BOOKS[pick.bookId].title)}: ${_RECON_SUGGEST_WHY[pick.why] || 'suggested'}.</div>`;
}


/** What else is known about it: the email, the words typed with it and its order number. @param {any} p */
function detailLine(p) {
  const order = stripeOrderNumber(p);
  return [p.email, p.description && p.description !== p.customer ? `“${p.description}”` : '', order && !/^STRIPE-/.test(order) ? `order ${order}` : ''].filter(Boolean).join(', ');
}

// How the app knew the book.
function _reconHowLabel(p, why, bookId) {
  if (why === 'named') {
    const code = String(saleCodes(BOOKS)[bookId] || '').toLowerCase();
    const words = String(p.description || '').toLowerCase().split(/[^a-z0-9]+/);
    return code && words.includes(code) ? 'short code typed in' : 'title typed in';
  }
  return { tag: 'paid through its link', remembered: 'picked before', price: 'matched by price', yours: 'your pick' }[why] || '';
}

const notSale = (/** @type {string} */ id) => `<button type="button" class="btn" data-action="recon.notSale" data-id="${id}" title="A donation, a test charge or anything else that isn’t a copy sold">Not a book sale</button>`;
export const flags = (/** @type {any} */ p) => (p.disputed ? '<span class="sp-pill is-red">Disputed</span>' : '') + (p.refunded ? '<span class="sp-pill is-gray">Part refunded</span>' : '');

/** What to do about one payment: pick its book, or open the invoice or order it belongs to. @param {any} p @param {any} c */
function answerHtml(p, c) {
  const id = safe(p);
  // An invoice that isn't marked paid is settled on the invoice itself.
  if (c.kind === 'invoice') {
    return `<h3 class="mp-ask">${c.bookId ? `This is for invoice ${escapeHtml(c.ref)}, which isn’t marked paid` : `Invoice ${escapeHtml(c.ref)} isn’t in this app`}</h3>
      <div class="mp-acts">${c.bookId ? `<button type="button" class="btn gold" ${on.click('reconcileOpenInvoice', id)}>Open invoice ${escapeHtml(c.ref)}</button>` : ''}${notSale(id)}</div>`;
  }
  // An order the email scan found, not in the books yet.
  if (c.kind === 'bigcartel' && c.scanned) {
    return `<h3 class="mp-ask">This is for order ${escapeHtml(c.ref)}</h3><div class="mp-acts"><button type="button" class="btn gold" ${on.click('reconcileApplyOrder', id)}>Apply order</button>${notSale(id)}</div>`;
  }
  const found = _reconSuggestion(p, c);
  // A title in the buyer's own words only points at the cover: someone still presses Record.
  const written = !found.pick && c.kind === 'direct' ? booksInDescription(p.description, BOOKS) : [];
  const pick = written.length === 1 ? { bookId: written[0].bookId, why: 'written' } : found.pick;
  const { fits } = found, pickId = pick && BOOKS[pick.bookId] ? pick.bookId : '';
  return `<h3 class="mp-ask">Which book was it?</h3>
    <div class="sp-book"><select id="recon-book-${id}" aria-label="Book"${everyBookPicked() ? ' class="bn-pick-all"' : ''} ${on.change('reconUpdateDefaults', id, false, true)}>${_reconBookOptions(pickId, !c.bookId, fits)}</select>
      ${bookPickHtml(`recon-book-${id}`, pickId, fits, 'large')}</div>
    ${_reconSuggestPill(pick)}
    <div class="sp-fields">
      <span class="bn-step"><button type="button" aria-label="One copy less" ${on.click('stepCount', `recon-qty-${id}`, -1)}>−</button><input type="number" inputmode="numeric" id="recon-qty-${id}" aria-label="Copies" value="${_reconDefaultQty(p, pickId)}" min="1" ${on.input('$mark', 'manual')}><button type="button" aria-label="One copy more" ${on.click('stepCount', `recon-qty-${id}`, 1)}>+</button></span>
      <span class="sp-paid"><input type="number" id="recon-amount-${id}" aria-label="Amount paid" value="${Number(p.amount).toFixed(2)}" min="0.01" step="0.01" inputmode="decimal" ${on.input('reconUpdateDefaults', id)}><input type="text" id="recon-currency-${id}" aria-label="Currency" value="${escapeHtml(p.currency)}" maxlength="3" pattern="[A-Za-z]{3}" autocapitalize="characters" autocomplete="off" ${on.change('reconUpdateDefaults', id, false, true)}></span>
      <details class="sp-order"><summary>Rate and order number${moreIconHtml('chevron-down')}</summary><span class="sp-more">
        <label>Exchange rate<input type="number" id="recon-rate-${id}" data-recon-default="${id}" min="0.000001" step="any" inputmode="decimal" placeholder="Same currency" ${on.input(['$mark', 'manual'], ['reconUpdateDefaults', id])} aria-describedby="recon-fx-${id}"></label>
        <label>Order number<input type="text" id="recon-num-${id}" maxlength="80" value="${escapeHtml(stripeOrderNumber(p))}" autocomplete="off"></label></span></details>
    </div>
    <p class="sp-fx" id="recon-hint-${id}"${pickId ? ' hidden' : ''}>Pick a book to record this sale.</p>
    <div id="recon-fx-${id}" class="sp-fx recon-fx" role="status" aria-live="polite"></div>
    <div class="mp-acts"><button type="button" class="btn gold recon-rec" id="recon-rec-${id}"${pickId ? '' : ' disabled'} aria-describedby="recon-hint-${id}" ${on.click('reconcileRecordSale', id)}>Record sale</button>${notSale(id)}</div>`;
}

const rowText = (/** @type {string} */ name, /** @type {string} */ line) => `<span class="mp-row-txt"><b>${escapeHtml(name)}</b><small>${escapeHtml(line)}</small></span>`;

/** The payment to answer now on the big tile, the others behind it in a list that opens in place. @param {{ p: any, c: any }[]} list */
export function needTilesHtml(list) {
  const [{ p, c }, ...rest] = list, more = detailLine(p);
  const first = `<section class="mp-tile is-apricot sp-need" data-recon-id="${safe(p)}" aria-labelledby="recon-sec-need">
    <div class="mp-head"><div><p class="mp-big">${sum(p)}</p><p class="mp-who"><b>${escapeHtml(who(p))}</b>, ${longDate(p.date)}</p>${more ? `<p class="mp-small">${escapeHtml(more)}</p>` : ''}</div>
      <span class="sp-flags">${flags(p)}<span class="mp-small" id="recon-sec-need">${list.length === 1 ? 'The only one that needs you' : `1 of ${list.length} that need you`}</span></span></div>
    ${answerHtml(p, c)}</section>`;
  const next = rest.length ? `<section class="mp-tile"><h3>Next</h3><div class="mp-list">${rest.map(({ p: q, c: d }) => `<details class="sp-row sp-need" data-recon-id="${safe(q)}">
      <summary class="mp-row">${square('payments', 'apricot')}${rowText(who(q), [shortDate(q.date), d.kind === 'invoice' ? `invoice ${d.ref}` : '', detailLine(q)].filter(Boolean).join(', '))}${flags(q)}<span class="mp-sum">${sum(q)}</span></summary>
      <div class="sp-row-open">${answerHtml(q, d)}</div></details>`).join('')}</div></section>` : '';
  return first + next;
}

const bookLine = (/** @type {string} */ bookId, /** @type {number} */ qty) => `${BOOKS[bookId]?.title || ''}${qty > 1 ? `, ${many(qty, 'copy', 'copies')}` : ''}`;
/** One payment the app placed. It opens into the full question, so a wrong book can still be changed first. */
function readyRow(/** @type {any} */ p, /** @type {any} */ c) {
  const id = safe(p), { pick } = _reconSuggestion(p, c), bookId = pick?.bookId || '';
  const line = [who(p), shortDate(p.date), _reconHowLabel(p, pick?.why, bookId)].filter(Boolean).join(', ');
  return `<details class="sp-row sp-auto-row" data-recon-id="${id}"><summary class="mp-row"><span class="mp-pic">${bookCoverHtml(bookId, 'small')}</span>${rowText(bookLine(bookId, _reconDefaultQty(p, bookId)), line)}<span class="mp-sum">${sum(p)}</span>
      <button type="button" class="sp-confirm" aria-label="Confirm" title="Confirm" data-action="recon.confirmOne" data-id="${id}">${moreIconHtml('check')}</button></summary>
    <div class="sp-row-open">${answerHtml(p, c)}</div></details>`;
}
/** A payment confirmed from the list stays in it, faded, until the next sync. */
const confirmedRow = (/** @type {any} */ p, /** @type {any} */ done) => `<div class="mp-row sp-auto-row is-done"><span class="mp-pic">${bookCoverHtml(done.bookId, 'small')}</span>${rowText(bookLine(done.bookId, done.qty), [who(p), shortDate(p.date)].join(', '))}<span class="mp-sum">${sum(p)}</span><span class="sp-confirmed">Confirmed</span></div>`;

/** @param {{ p: any, c: any }[]} ready @param {{ p: any, done: any }[]} confirmed */
export const readyTileHtml = (ready, confirmed) => `<section class="mp-tile" aria-labelledby="recon-sec-ready"><div class="mp-head"><h3 id="recon-sec-ready">Worked out by the app</h3>${ready.length > 1 ? `<button type="button" class="btn" data-action="recon.confirmReady">Confirm all ${ready.length}</button>` : ''}</div>
  <div class="mp-list">${ready.map(({ p, c }) => readyRow(p, c)).join('')}${confirmed.map(({ p, done }) => confirmedRow(p, done)).join('')}</div></section>`;

/** Everything recorded or set aside. @param {any[]} matched @param {{ dismissed: Record<string, any>, live: Set<string>, open: boolean }} now */
export function doneTileHtml(matched, { dismissed, live, open }) {
  const rows = matched.map(({ p, c, label, note }) => {
    const title = c.kind === 'recorded' ? BOOKS[c.bookId]?.title : '';
    const canUndo = dismissed[p.id] || (c.kind === 'recorded' && live.has(p.id));
    // A recorded payment opens the sale it became, wherever that book is.
    const sale = c.kind === 'recorded' && findSaleForCharge(states, p.id, c.bookId) ? moneyLinkHtml({ to: 'sale', charge: p.id, book: c.bookId || '' }, 'Open the sale') : '';
    const fee = c.kind === 'recorded' && p.feeCurrency && p.fee > 0 ? `Stripe kept ${fmt(p.fee, p.feeCurrency)}` : '';
    const line = [title ? [p.customer, p.email].filter(Boolean).join(', ') : '', shortDate(p.date), label, note, fee].filter(Boolean).join(', ');
    return `<li class="mp-row" data-recon-id="${safe(p)}">${title ? `<span class="mp-pic">${bookCoverHtml(c.bookId, 'small')}</span>` : square('payments')}
      <span class="mp-row-txt"><b>${escapeHtml(title || [p.customer, p.email].filter(Boolean).join(', ') || p.description || who(p))}</b><small>${escapeHtml(line)}</small>${sale ? `<small>${sale}</small>` : ''}</span><span class="mp-sum">${sum(p)}</span>${canUndo ? `<button type="button" class="mp-link" data-action="recon.undo" data-id="${safe(p)}">Undo</button>` : ''}</li>`;
  });
  return `<section class="mp-tile"><h3>Done</h3><ul class="mp-list">${rows.slice(0, DONE_SHOWN).join('')}</ul>
    ${rows.length > DONE_SHOWN ? `<details class="sp-rest"${open ? ' open' : ''}><summary class="mp-link">See all ${rows.length}</summary><ul class="mp-list">${rows.slice(DONE_SHOWN).join('')}</ul></details>` : ''}</section>`;
}
