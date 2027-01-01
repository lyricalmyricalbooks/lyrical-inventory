// The first page of Receipts: the costs with no receipt, the newest ones you have, and where they are all kept.
// receipt-vault.js draws the full set of pictures and the viewer.
import { now, on } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { costInCad, costsWithoutReceipt } from '../lib/money-figures.js';
import { $ } from '../lib/dom.js';
import { costsNow, esc, many, money, paperHtml, sheetHtml, shortDate, square, titleOf } from './money-parts.js';

const FEW = 4;
let everyOne = false;

export function showEveryMissingReceipt() {
  everyOne = !everyOne;
  renderMissingReceipts();
}

const sumOf = (/** @type {any} */ e) => money(Number(e.amount) || 0, String(e.currency || 'CAD').toUpperCase());

function missingRow(/** @type {any} */ e) {
  const name = e.vendor || e.desc || 'A cost', where = e._bookId ? 'bookExpense' : 'businessExpense';
  return `<li class="mp-row">${sheetHtml(false)}<span class="mp-row-txt"><b>${esc(name)}</b><small>${esc([shortDate(e.date), e._cat, titleOf(e._bookId)].filter(Boolean).join(', '))}</small></span>
    <span class="mp-sum">${esc(sumOf(e))}</span><button type="button" class="btn sm mp-white" ${on.click('attachReceiptToExpenseRow', where, e._bookId || '', String(e.id))} aria-label="Add a receipt to ${esc(name)}">Add</button></li>`;
}

/** @param {{ fromGmail?: number, postage?: number }} [more] receipts the app can fetch by itself */
export function renderMissingReceipts(more = {}) {
  const el = $('rv-missing');
  if (!el) return;
  const list = costsWithoutReceipt(costsNow());
  el.className = `mp-tile ${list.length ? 'is-apricot' : 'is-mint'} rv-missing`;
  if (!list.length) {
    draw(el, '<p class="mp-mid">Every cost has its receipt</p><p>Nothing to look for before tax time.</p>');
    return;
  }
  const cad = list.reduce((n, e) => n + (costInCad(e, _fxRateCache) || 0), 0);
  draw(el, `<div class="mp-head"><div><p class="mp-big">${list.length}</p><p class="mp-who"><b>${list.length === 1 ? 'cost has' : 'costs have'} no receipt</b>, ${esc(money(cad))} in all</p></div><div class="mp-two" aria-hidden="true"><i></i><i></i></div></div>
    <ul class="mp-list">${(everyOne ? list : list.slice(0, FEW)).map(missingRow).join('')}</ul>
    <div class="mp-acts"><button type="button" class="btn gold" ${on.click('findReceiptsInEmail')}>Find them in email</button>${list.length > FEW ? `<button type="button" class="btn mp-white" ${on.click('showEveryMissingReceipt')}>${everyOne ? 'Show fewer' : `See all ${list.length}`}</button>` : ''}
    ${more.fromGmail ? `<button type="button" class="btn mp-white" data-tc-action="backfill-gmail-receipts">Fetch ${many(more.fromGmail, 'receipt')} from Gmail</button>` : ''}
    ${more.postage ? `<button type="button" class="btn mp-white" ${on.click('findShippoReceipts', now('this'))}>Fetch postage receipts from Shippo</button>` : ''}</div>`);
}

/** One receipt, drawn as a slip with its shop and its total. @param {any} item @param {number} at */
export const slipHtml = (item, at) => `<button type="button" class="rv-slip" ${on.click('openReceiptLightbox', at)} aria-label="${esc(`Open the receipt: ${item.desc}, ${money(item.amount, item.currency)}`)}">${paperHtml(item.desc, money(item.amount, item.currency))}<small>${esc(shortDate(item.date))}</small></button>`;

/** The newest receipts, and the way to all of them. @param {any[]} items */
export function renderNewestReceipts(items) {
  const el = $('rv-newest');
  if (!el) return;
  draw(el, items.length ? items.slice(0, 8).map(slipHtml).join('') : `<div class="mp-empty">${square('receipt-doc', 'lilac')}<p>No receipts yet. They land here as you add them to costs.</p></div>`);
  const all = $('btn-vault-view-gallery');
  if (all) all.style.display = items.length ? '' : 'none';
}

/** @param {{ localFiles: number, cloudFiles: number, linkedFiles: number, linkOnlyExpenses: number }} s */
export function placesHtml(s) {
  const place = (/** @type {string} */ which, /** @type {string} */ icon, /** @type {string} */ name, /** @type {string} */ line, /** @type {number} */ n) => `<li class="mp-row"><button type="button" class="mp-row-press" ${on.click('tcFilterLedgerByReceiptStorage', which)}>${square(icon)}<span class="mp-row-txt"><b>${name}</b><small>${line}</small></span><span class="mp-sum">${n.toLocaleString()}</span></button></li>`;
  return `<h3>Where they are</h3><ul class="mp-list">${place('local', 'folder', 'In your folder', 'On this computer', s.localFiles)}${place('cloud', 'cloud', 'Backed up online', 'Opens on any device', s.cloudFiles)}${s.linkedFiles ? place('linked', 'link', 'Web links', 'Kept on another website', s.linkedFiles) : ''}${s.linkOnlyExpenses ? place('label', 'shipping', 'Shipping label only', 'No receipt from Shippo yet', s.linkOnlyExpenses) : ''}</ul>`;
}
