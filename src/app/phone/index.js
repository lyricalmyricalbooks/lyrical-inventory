// The phone app: Today, Books, Shops and Money along the bottom, and Sell one tap away. phone-door.js fetches it on a phone.
// It reads the same books as the desktop layout, which stays behind it, and writes through the same steps (docs/phone-app.md).
import '../../styles/pages/phone.css';
import { catalogLoadFailed } from '../../core/catalogue.js';
import { startupPreviewActive } from '../../core/startup-state.js';
import { onBookEvent } from '../../core/store.js';
import { exposeToPage } from '../../lib/actions.js';
import { onFairPlans } from '../../lib/fair-plan-store.js';
import { fairSetAwake } from '../../features/pos.js';
import { followPage as follow, pressed, showPage, stopFollowing } from './frame.js';
import { bookScreen, booksScreen, bookSheet, countScreen, countSheet } from './books.js';
import * as checklist from './checklist.js';
import { history, saleSheet } from './history.js';
import { S, btn, ic, pageTop, tabTop, tool } from './kit.js';
import { askScreen, askSheetMore, showAsk } from './ask.js';
import { artistLinkSheet, artistScreen, artistSheet, heldSheet, payoutScreen, payoutSheet, statementSheet } from './artist.js';
import { invoiceHoldSheet, invoicePaidSheet, invoiceScreen, invoiceSheet } from './invoice.js';
import { artistsScreen, invoicesScreen, moneyScreen, snapScreen } from './money.js';
import { fairsScreen, moreScreen, reorderScreen } from './more.js';
import { emailBookSheet, emailOrderSheet, ordersScreen } from './orders.js';
import { bankCatSheet, bankLineSheet, bankAllSheet, bankLinesScreen, bankScreen } from './bank.js';
import { labelSheet, labelsScreen, parcelSheet, postageScreen, shippingHome } from './parcels.js';
import { back, backTo, go, hashOf, startNav, stopNav, top } from './nav.js';
import * as press from './press.js';
import * as pressMoney from './press-money.js';
import * as pressJobs from './press-jobs.js';
import * as pressTax from './press-tax.js';
import * as pressMore from './press-more.js';
import { bookNetHome } from './booknet.js';
import { callMailScreen, callScreen, callSheet, callerScreen, callerSheet } from './call.js';
import { peopleMore, peopleScreen, personScreen } from './people.js';
import { todoScreen } from './todo.js';
import { receiptScreen, receiptsScreen } from './to-file.js';
import { basket, cashSheet, charge, closeDay, priceSheet, qrSheet, registerSheet, sell, sold } from './sell.js';
import { mount, mounted, paint, redraw, redrawSoon, sheetGone, showSheet, unmount } from './shell.js';
import { afterSheet, askSheet, newShopSheet, paidSheet, sendScreen, sendToSheet, shopScreen, shopsScreen, shopSheet, visitScreen, visitSheet, whichSheet } from './shops.js';
import { titles } from './shelf.js';
import { categoriesScreen, checkNoSheet, checksScreen, checksSheet, comingScreen, comingSheet, ledgerScreen, repeatingAllSheet, repeatingScreen, repeatingSheet, taxScreen, taxSheet, tripSheet, tripsScreen, yearEndScreen } from './tax.js';
import { addScreen, pickScreen, putOff, todayScreen, waiting } from './today.js';

/** @typedef {import('./kit.js').Screen} Screen @typedef {import('./kit.js').Sheet} Sheet */
const TAB_NAMES = { today: 'Today', books: 'Books', shops: 'Shops', money: 'Money' };
/** @type {Record<string, (arg: string) => Screen>} */
const SCREENS = {
  today: todayScreen, books: booksScreen, shops: shopsScreen, money: moneyScreen,
  sell, charge: () => charge(S.pick.failed ? 'They haven’t paid. Nothing was written down. Try another way.' : ''), sold, closeday: closeDay,
  book: bookScreen, count: (id) => countScreen(id, press.leftToCount()),
  shop: shopScreen, visit: visitScreen, send: sendScreen,
  history, add: addScreen, pick: pickScreen, more: moreScreen, reorder: reorderScreen, fairs: fairsScreen,
  invoices: invoicesScreen, artists: artistsScreen, snap: snapScreen, orders: ordersScreen,
  invoice: invoiceScreen, artist: artistScreen, payout: payoutScreen, receipts: receiptsScreen, receipt: receiptScreen,
  tax: taxScreen, checks: checksScreen, ledger: ledgerScreen, coming: comingScreen, repeating: repeatingScreen, trips: tripsScreen, categories: categoriesScreen, yearend: yearEndScreen,
  shipping: shippingHome, labels: labelsScreen, postage: postageScreen, bank: bankScreen, banklines: bankLinesScreen,
  todo: todoScreen, booknet: bookNetHome, people: peopleScreen, person: personScreen, call: callScreen, callmail: callMailScreen, caller: callerScreen,
  ask: askScreen, page: () => ({ hd: pageTop(''), raw: '' }),
};
/** @type {Record<string, (...args: any[]) => Sheet>} */
const SHEETS = {
  people: peopleMore, call: callSheet, caller: callerSheet,
  checklist: checklist.checklistSheet,
  sale: saleSheet, register: registerSheet, cash: cashSheet, qr: () => qrSheet(redrawSoon), price: priceSheet, count: countSheet, book: bookSheet, 'send-to': sendToSheet,
  shop: shopSheet, which: whichSheet, visit: visitSheet, 'new-shop': newShopSheet, 'got-paid': paidSheet, ask: askSheet, after: afterSheet, 'email-book': emailBookSheet, 'email-order': emailOrderSheet,
  invoice: invoiceSheet, 'inv-hold': invoiceHoldSheet, 'inv-paid': invoicePaidSheet, artist: artistSheet, payout: payoutSheet, held: heldSheet, statement: statementSheet, 'artist-link': artistLinkSheet,
  'ask-more': askSheetMore, tax: taxSheet, checks: checksSheet, 'check-no': checkNoSheet, coming: comingSheet, repeating: repeatingSheet, 'repeating-all': repeatingAllSheet, trip: tripSheet,
  parcel: parcelSheet, label: labelSheet, 'bank-cat': bankCatSheet, 'bank-line': bankLineSheet, 'bank-all': bankAllSheet,
};

/** The books aren't here yet: say so, rather than that there are none. @param {string} tab @returns {Screen} */
function opening(tab) {
  return {
    tab, hd: tabTop(TAB_NAMES[tab]),
    bd: catalogLoadFailed
      ? `<div class="top"><h1>${TAB_NAMES[tab]}</h1></div><div class="card"><h2>Your books couldn’t be opened</h2><p class="sm in1">Check the connection, then try again. Nothing is lost.</p><div class="acts">${btn('Try again', tool('refresh'), 'k w')}</div></div>`
      : `<div class="top"><h1>${TAB_NAMES[tab]}</h1></div><div class="wait" role="status"><span class="vh">Opening your books</span><i></i><i></i><i></i></div>`,
  };
}
/** How long an empty shelf is taken to mean "not here yet". */
const OPENING_MS = 15000;
let startedAt = 0, poll = 0;
const stillOpening = () => !titles().length && (catalogLoadFailed || Date.now() - startedAt < OPENING_MS);

/** @param {import('./nav.js').Place} place @returns {Screen} */
function screen(place) {
  const name = SCREENS[place.screen] ? place.screen : 'today';
  if (stillOpening() && !['more', 'page', 'ask'].includes(name)) return opening(TAB_NAMES[name] ? name : 'today');
  const s = SCREENS[name](place.arg);
  // What is on screen may be this phone's own copy while the latest comes in, or there may be no signal. Selling goes on either way.
  if (s.tab && s.bd) {
    const why = startupPreviewActive() ? 'Showing what this phone had. The latest is on its way.' : navigator.onLine === false ? 'No signal. Keep selling: it goes up by itself later.' : '';
    if (why) s.bd = s.bd.replace('</div>', `</div><div class="offline" role="status">${ic('cloudoff')}<span>${why}</span></div>`);
  }
  return s;
}
/** @param {import('./nav.js').Place} place */
function shown(place) {
  const asks = place.screen === 'ask', framed = asks || place.screen === 'page';
  document.documentElement.classList.toggle('ph-frame', framed); document.documentElement.classList.toggle('ph-ask', asks);
  hideOld(!framed);
  if (asks) showAsk(place.arg); else if (framed) showPage(place.arg); else stopFollowing();
  fairSetAwake(['sell', 'charge', 'sold'].includes(place.screen));
  if (place.screen === 'charge' && !basket().n) setTimeout(() => { if (top()?.place.screen === 'charge' && !basket().n) backTo('sell'); }, 0);
  if (place.screen !== 'charge') delete S.pick.failed;
}
/** Under the phone's screens the old page is out of reach, and not read out. @param {boolean} hide */
function hideOld(hide) {
  for (const el of document.getElementById('pw-app')?.children || []) if (!el.classList.contains('overlay')) el.toggleAttribute('inert', hide);
}

// ── Starting and stopping ──────────────────────────────

/** @type {(() => void)[]} */
let undo = [];
/** @param {EventTarget} on @param {string} type @param {(e: any) => void} fn @param {any} [how] */
const listen = (on, type, fn, how) => { on.addEventListener(type, fn, how); undo.push(() => on.removeEventListener(type, fn, how)); };
let named = false;

export function start() {
  if (mounted()) { redrawSoon(); return; }
  if (!named) { named = true; exposeToPage(pageNames()); }
  startedAt = Date.now();
  document.documentElement.classList.add('ph-on');
  const root = mount({ screen, sheet: (name, args) => SHEETS[name](...args), shown });
  startNav({ paint, sheet: (open) => { if (!open) sheetGone(); } });
  listen(document, 'click', pressed, true);
  listen(document, 'keydown', pressed, true);
  listen(document, 'modal-close', redrawSoon, true);
  for (const type of ['online', 'offline', 'website-link-changed', 'open-call-changed']) listen(window, type, redrawSoon);
  listen(document, 'visibilitychange', () => { if (!document.hidden) redrawSoon(); });
  undo.push(onBookEvent('book-changed', redrawSoon), onBookEvent('book-saved', redrawSoon), onFairPlans(redrawSoon));
  wireDeck(root);
  poll = window.setInterval(() => { if (stillOpening() || startupPreviewActive()) { wasOpening = true; redrawSoon(); } else if (wasOpening) { wasOpening = false; redrawSoon(); } }, 900);
}
let wasOpening = true;
export function stop() {
  if (!mounted()) return;
  clearInterval(poll);
  for (const off of undo) off();
  undo = [];
  stopFollowing(); stopNav(); unmount();
  hideOld(false); fairSetAwake(false);
  document.documentElement.classList.remove('ph-on', 'ph-frame', 'ph-ask', 'ph-ask-in');
}
/** @param {string} name */
export function followPage(name) { if (mounted()) follow(name); }

/** Put one thing off with a sideways swipe. @param {HTMLElement} root */
function wireDeck(root) {
  /** @type {HTMLElement | null} */
  let card = null;
  let x = 0, y = 0, by = 0;
  listen(root, 'pointerdown', (e) => { const c = e.target.closest?.('.deck .front'); if (c && waiting().length > 1) { card = c; x = e.clientX; y = e.clientY; by = 0; } });
  listen(root, 'pointermove', (e) => {
    if (!card) return;
    by = e.clientX - x;
    if (Math.abs(by) < 8 || Math.abs(e.clientY - y) > Math.abs(by)) return;
    card.style.transition = 'none'; card.style.transform = `translateX(${by}px) rotate(${by / 40}deg)`;
  });
  const end = () => {
    const c = card; card = null;
    if (!c) return;
    c.style.transition = '';
    if (Math.abs(by) < 90) { c.style.transform = ''; return; }
    c.style.transform = `translateX(${by > 0 ? 110 : -110}%)`;
    setTimeout(() => { putOff(c.dataset.later || ''); c.removeAttribute('style'); redraw(); }, 180);
  };
  listen(root, 'pointerup', end); listen(root, 'pointercancel', end);
}

/** The ones a file of buttons gives to the page: each is called phoneSomething. @param {Record<string, any>} file */
const byName = (file) => Object.fromEntries(Object.entries(file).filter(([name]) => name.startsWith('phone')));
const pageNames = () => ({
  openPhoneScreen: press.openPhoneScreen, openPhoneTab: press.openPhoneTab, openPhoneSheet: press.openPhoneSheet, closePhoneSheet: press.closePhoneSheet, closePhoneScreen: press.closePhoneScreen,
  openPhoneAgain: press.openPhoneAgain, openPhoneDesk: press.openPhoneDesk, openPhoneTool: press.openPhoneTool, openPhoneReceipts: press.openPhoneReceipts,
  showPhoneChoice: press.showPhoneChoice, showPhoneTyped: press.showPhoneTyped, showPhoneFound: press.showPhoneFound, showPhoneKey: press.showPhoneKey, showPhoneStep: press.showPhoneStep,
  showPhoneCart: press.showPhoneCart, showPhonePrice: press.showPhonePrice, showPhoneFailed: press.showPhoneFailed, showPhoneLater: press.showPhoneLater, showPhoneWebsiteSales: press.showPhoneWebsiteSales, showPhoneCountAll: press.showPhoneCountAll,
  phoneUndo: press.phoneUndo, phoneCharge: press.phoneCharge, phoneUndoSale: press.phoneUndoSale, phoneVoidSale: press.phoneVoidSale, phoneShopSold: press.phoneShopSold, phoneSendBooks: press.phoneSendBooks,
  phoneShopPaid: press.phoneShopPaid, phoneAddShop: press.phoneAddShop, phoneCountDone: press.phoneCountDone, phoneEmailOrder: press.phoneEmailOrder, phoneHideOrder: press.phoneHideOrder, phoneFairPack: press.phoneFairPack, phoneFairTick: press.phoneFairTick,
  ...byName(pressMoney), ...byName(pressTax), ...byName(pressJobs), ...byName(pressMore), ...byName(checklist),
});
/** For tests. */
export const inside = { go, back, hashOf, showSheet, SCREENS, SHEETS };
