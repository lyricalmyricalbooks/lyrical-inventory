// The row at the top of every money page: To sort, Money in and Money out on one side, Stripe, Bank check and Receipts on the
// other. It also keeps the menu: one Money entry, or the old three when the owner asks for them back (Settings › Money menu).
import { switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { storageRead, storageSet } from '../data/device.js';
import { on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { taxCentre } from './taxcentre-door.js';

const OLD_MENU = 'lm-menu-money';
/** Pages that are parts of Money. On them its menu entry stays lit. */
export const MONEY_TABS = new Set(['reconcile', 'receipts', 'expenses']);
/** @typedef {'sort' | 'in' | 'out' | 'auto' | 'stripe' | 'bank' | 'receipts'} MoneyPart */
/** @type {MoneyPart} */
let part = 'sort';
let waiting = 0;
/** How many things wait, once the Money page has read them all. */
export const moneyWaiting = () => waiting;
/** Which part of the Money page itself is open. */
export const moneyPart = () => part;
/** One Money entry in the menu, rather than Stripe, Expenses and Receipts. */
export const oneMoneyMenu = () => storageRead(OLD_MENU) !== '0';
/** Whether a page is reached through Money now. @param {string} tab */
export const isInMoney = (tab) => oneMoneyMenu() && !isAuthor() && MONEY_TABS.has(tab);

const LEFT = /** @type {[MoneyPart, string][]} */ ([['sort', 'To sort'], ['in', 'Money in'], ['out', 'Money out']]);
const RIGHT = /** @type {[MoneyPart, string, string][]} */ ([['stripe', 'Stripe', 'payments'], ['bank', 'Bank check', 'bank'], ['receipts', 'Receipts', 'receipt-doc']]);

/** The part a page shows: the Receipts page holds the bank check too. @param {string} tab @returns {MoneyPart} */
function shownPart(tab) {
  if (tab === 'reconcile') return 'stripe';
  if (tab === 'expenses') return 'out';
  if (tab === 'receipts') return $('btn-recptab-bank')?.classList.contains('active') ? 'bank' : 'receipts';
  return part;
}

/** Draw the row on the page that is open. */
export function renderMoneyStrip() {
  const show = oneMoneyMenu() && !isAuthor();
  document.querySelectorAll('[data-money-strip]').forEach((el) => {
    const host = /** @type {HTMLElement} */ (el), tab = host.dataset.moneyStrip || '';
    host.hidden = tab !== 'money' && !show;
    if (host.hidden || !host.closest('.tab-panel.active')) return;
    const at = shownPart(tab), lit = at === 'auto' ? 'sort' : at;
    const one = (/** @type {MoneyPart} */ id, /** @type {string} */ name, icon = '') => `<button type="button" ${on.click('openMoney', id)}${id === lit ? ' aria-current="page"' : ''}>${icon ? moreIconHtml(icon) : ''}<span>${name}</span>${id === 'sort' && waiting ? `<em aria-label="${waiting} waiting">${waiting > 99 ? '99+' : waiting}</em>` : ''}</button>`;
    draw(host, `<div class="mp-seg">${LEFT.map(([id, name]) => one(id, name)).join('')}</div><div class="mp-seg is-from">${RIGHT.map(([id, name, icon]) => one(id, name, icon)).join('')}</div>`);
  });
  const pages = $('tab-receipts');
  if (pages) pages.classList.toggle('is-bank', shownPart('receipts') === 'bank' && show);
  document.body.classList.toggle('one-money', show);
}

/** How many things wait in To sort, beside its name. @param {number} n */
export function setMoneyWaiting(n) {
  if (n === waiting) return;
  waiting = n;
  renderMoneyStrip();
}

/** Open one part of Money, from anywhere. @param {MoneyPart} id */
export function openMoney(id = 'sort') {
  if (id === 'stripe') { switchTab('reconcile'); return; }
  if (id === 'bank' || id === 'receipts') {
    switchTab('receipts');
    void taxCentre.call('switchReceiptsSubTab', id === 'bank' ? 'bank' : 'vault');
    return;
  }
  part = id;
  switchTab('money');
}

/** The menu shows one Money entry, or the three it stands for. */
export function drawMoneyMenu() {
  const one = oneMoneyMenu();
  document.querySelectorAll('[data-menu-money]').forEach((el) => { /** @type {HTMLElement} */ (el).hidden = (/** @type {HTMLElement} */ (el).dataset.menuMoney === 'one') !== one; });
  renderMoneyStrip();
}
/** @param {boolean} one */
export function setMoneyMenu(one) {
  storageSet(OLD_MENU, one ? '1' : '0');
  drawMoneyMenu();
}
