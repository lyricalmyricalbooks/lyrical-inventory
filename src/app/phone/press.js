// What every button on the phone's screens does. index.js puts these on the page by name. The ones that only show something
// are first; the ones that write a record are at the end, and each of those goes through the same step the desktop uses.
import { switchBook } from '../../core/navigation.js';
import { screens } from '../../core/screens.js';
import { inventoryValuationTools, quickLogFeature } from '../../core/lazy-screens.js';
import { isTestBookId } from '../../core/test-books.js';
import { BOOKS, BOOK_LIST, states } from '../../core/store.js';
import { openCameraScanner } from '../../lib/barcode-scan.js';
import { today } from '../../lib/calendar-day.js';
import { invoicesForBook } from '../../lib/invoices.js';
import { showToast } from '../../lib/toast.js';
import { openAppSearch } from '../../features/app-search.js';
import { openAddBookModal, openEditBookModal } from '../../features/book-form.js';
import { markPaid, openRet, openSale } from '../../features/bookshop-sales.js';
import { openEditStore } from '../../features/bookshops.js';
import { showHistoryOrder } from '../../features/history-page.js';
import { openNotificationsPanel } from '../../features/notifications-panel.js';
import { fairSetName, fairShareSummary, fairTileNoneLeft, posAddByCode, posOnHandFor, posUpdateQty, till } from '../../features/pos.js';
import { receipts } from '../../features/receipts-door.js';
import { openReviewInbox } from '../../features/review-inbox.js';
import { openStockTransferModal } from '../../features/stock-transfer.js';
import { askTarget } from '../../features/store-next-step.js';
import { toggleTheme } from '../../features/theme-controls.js';
import { openEditBookField, openTodoItem } from '../../features/todo-actions.js';
import { forceSync } from '../load-books.js';
import { chooseOldLayout } from '../phone-door.js';
import { logout } from '../sign-in.js';
import { applyOne, cancelOrder, emailOrders, fetchOrders, restoreOrder, unapplyOne } from '../../features/website-orders.js';
import { runStorageCheck } from '../../features/website-link.js';
import { pressDesk } from './ask.js';
import { REASONS } from './books.js';
import { CHECKLIST_TOOLS } from './checklist.js';
import { inBook, quietly } from './frame.js';
import { takeBack } from './history.js';
import { S, many, typeKey } from './kit.js';
import { packMore, tickOff } from './more.js';
import { back, backTo, closeSheet, go, hashOf, sheetIsOpen, top } from './nav.js';
import { chargeIn, newCode, recordSale, sellList, takeBackLast, usePrice } from './sell.js';
import { alone, redraw, redrawList, redrawSoon, saved, say, scrollToTop, showSheet, takeUndo, whenAt } from './shell.js';
import { saveBox, savePaid, saveShop, saveSold } from './shops.js';
import { counts, titles } from './shelf.js';
import { MONEY_TOOLS } from './press-money.js';
import { JOB_TOOLS } from './press-jobs.js';
import { TAX_TOOLS } from './press-tax.js';
import { MORE_TOOLS } from './press-more.js';
import { bankLinesList } from './bank.js';
import { callList } from './call.js';
import { ledgerList } from './tax.js';
import { peopleList } from './people.js';
import { putOff } from './today.js';

const here = () => top()?.place.screen || '';
/** What one round of counting still has to get to. @type {string[]} */
let round = [];
export const leftToCount = () => round.length;

// ── Going somewhere ────────────────────────────────────

/** @param {string} place @param {string} [arg] @param {boolean} [swap] */
export function openPhoneScreen(place, arg = '', swap = false) {
  if (place === 'sell' && swap) { backTo('sell'); return; }
  if (place === 'count') round = round.filter((id) => id !== arg);
  go(hashOf(place, arg), swap);
}
/** @param {string} id */
export function openPhoneTab(id) { if (here() === id) scrollToTop(); else go(hashOf(id), true); }
/** @param {string} name @param {any[]} args */
export function openPhoneSheet(name, ...args) {
  if (name === 'qr' && args[0] === 'again') { newCode(); args = []; }
  showSheet(name, args);
}
export const closePhoneSheet = () => closeSheet();
export const closePhoneScreen = () => back();
export const openPhoneAgain = () => redraw();
export const openPhoneDesk = () => go(hashOf('ask'));

/** "book:record" as the two it is made of. The record's own id, as it is stored. @param {string} pair @param {'stores' | 'ledger'} list */
function inTwo(pair, list) {
  const at = pair.indexOf(':'), bookId = pair.slice(0, at), id = pair.slice(at + 1);
  return { bookId, id: (states[bookId]?.[list] || []).find((/** @type {any} */ x) => String(x.id) === id)?.id };
}
/** @param {string} pair @param {(id: any) => void} run @param {'stores' | 'ledger'} [list] */
const onRecord = (pair, run, list = 'stores') => { const { bookId, id } = inTwo(pair, list); if (id === undefined) { say('That record isn’t here any more.', { bad: true }); return; } inBook(bookId, () => run(id)); };

/** @type {Record<string, (...args: any[]) => void>} */
const TOOLS = {
  ...MONEY_TOOLS, ...TAX_TOOLS, ...JOB_TOOLS, ...MORE_TOOLS, ...CHECKLIST_TOOLS,
  search: () => openAppSearch(),
  desk: (what, key) => { pressDesk(what, key); },
  'desk-more': () => window.shopAgent?.open(),
  'quick-log': () => { void quickLogFeature.call('openQuickLog'); },
  notifications: () => openNotificationsPanel(),
  review: (key = '') => openReviewInbox({ key }),
  todo: (id) => openTodoItem(id),
  scan: () => { void openCameraScanner({ onCode: (code) => { posAddByCode(code); redraw(); }, onError: (why) => say(String(why || 'The camera couldn’t open.'), { bad: true }) }); },
  'fair-name': () => { void Promise.resolve(fairSetName()).then(redraw); },
  'fair-kit': () => go(hashOf('page', 'fairkit')),
  'share-day': () => { void fairShareSummary(); },
  history: (bookId, query) => quietly(() => { showHistoryOrder(bookId, query); go(hashOf('page', `history/${bookId}`)); }),
  'new-book': () => openAddBookModal(),
  'edit-book': (id, field) => inBook(id, () => { if (field) openEditBookField(id, field); else openEditBookModal(id); }),
  'to-author': (id) => inBook(id, () => openStockTransferModal()),
  // The page holds a sale form and a gift form, and a phone shows one at a time.
  'give-copy': (id) => { go(hashOf('page', `manual/${id}`)); window.setManualMode?.('gift'); },
  'sell-one': (id) => { posUpdateQty(id, 1); go(hashOf('charge')); },
  'box-for': (key, bookId) => { S.tray[`send:${key}`] = { [bookId]: 1 }; go(hashOf('send', key)); },
  refill: (key) => { S.tray[`send:${key}`] = { ...S.tray[`refill:${key}`] }; go(hashOf('send', key)); },
  'return-shop': (pair) => onRecord(pair, openRet),
  'sale-shop': (pair) => onRecord(pair, openSale),
  'edit-shop': (pair) => onRecord(pair, openEditStore),
  'paid-other': (pair) => onRecord(pair, markPaid, 'ledger'),
  'invoice-shop': (pair) => onRecord(pair, (id) => screens.openCreateInvoice(id)),
  'ledger-shop': (pair) => go(hashOf('page', `consignment/${pair.slice(0, pair.indexOf(':'))}`)),
  'ask-shop': (pair) => {
    const { bookId } = inTwo(pair, 'stores');
    onRecord(pair, (id) => {
      const next = askTarget(states[bookId], invoicesForBook(states, BOOK_LIST, bookId, isTestBookId).map((r) => r.inv), id);
      if (next.to === 'invoice') go(hashOf('invoice', String(next.id))); else screens.openCreateInvoice(id);
    });
  },
  // An email that names no book counts for the one on screen, so the book is picked first, as on the desktop page.
  'look-in-email': (bookId) => inBook(bookId, () => { void fetchOrders().finally(redraw); redraw(); }),
  'storage-check': () => { void runStorageCheck().finally(redraw); redraw(); },
  theme: () => { toggleTheme(); redraw(); },
  refresh: () => { void Promise.resolve(forceSync()).then(redrawSoon); say('Checking for changes'); },
  'old-layout': () => { quietly(() => switchBook('all')); void chooseOldLayout(true); showToast('This is the old layout. “Use the phone app” is under More.', 'ok', 6000); },
  logout: () => logout(),
};
/** @param {string} what @param {any[]} args */
export function openPhoneTool(what, ...args) {
  const run = TOOLS[what];
  if (!run) { console.error(`No phone tool is called "${what}"`); return; }
  // A form opens over the screen the sheet was on, and Back from it lands there.
  closeSheet(() => run(...args));
}

/** The photos go into the app's own list of receipts to file, where they are read and checked before anything is saved. @param {HTMLInputElement} input */
export async function openPhoneReceipts(input) {
  const { files } = input;
  if (!files?.length) return;
  const held = new DataTransfer();
  for (const f of files) held.items.add(f);
  input.value = '';
  await receipts.get().then(() => receipts.call('openBatchExpenseModal', 'business'), () => say('Receipts couldn’t load. Check your connection and try again.', { bad: true }));
  const box = /** @type {HTMLInputElement | null} */ (document.getElementById('bx-files'));
  if (!box || !receipts.module()) return;
  box.files = held.files;
  void receipts.call('batchExpenseFilesChosen');
  back();
}

// ── Picking, typing, counting. Nothing is saved yet ────

/** @param {string} key @param {string} value */
export function showPhoneChoice(key, value) {
  S.pick[key] = value;
  if (key === 'currency') chargeIn(value);
  if (key === 'visit') { const arg = top()?.place.arg; if (arg) delete S.tray[`visit:${arg}`]; }
  redraw();
}
/** @param {string} key @param {string} value */
export function showPhoneTyped(key, value) {
  S.typed[key] = value;
  // Somebody is in that very field: drawing it again would take their cursor.
  if (document.activeElement?.id !== `ph-${key}`) redraw();
}
/** What is typed in a search box changes the list under it, and leaves the box alone. @type {Record<string, () => string>} */
const LISTS = { sell: sellList, people: peopleList, call: callList, bank: bankLinesList, ledger: ledgerList };
/** @param {string} key @param {string} value */
export function showPhoneFound(key, value) { S.typed[key] = value; redrawList((LISTS[key] || sellList)()); }
/** @param {string} key @param {string} k @param {number} max @param {string} was */
export function showPhoneKey(key, k, max, was) { S.typed[key] = typeKey(S.typed[key] ?? was, k, max); redraw(); }
/** @param {string} tray @param {string} id @param {number} by @param {number} max */
export function showPhoneStep(tray, id, by, max) { const t = S.tray[tray] ||= {}; t[id] = Math.max(0, Math.min(max, (t[id] || 0) + by)); redraw(); }
/** @param {string} id @param {number} by */
export function showPhoneCart(id, by) {
  const have = posOnHandFor(id), n = till.cart[id] || 0;
  if (by > 0 && have === 0 && !n) { void fairTileNoneLeft(id).then(redraw); return; }
  posUpdateQty(id, by);
  if (by > 0) { delete S.typed.sell; navigator.vibrate?.(8); if (have !== null && n + 1 === have + 1) say('That’s one more than the app says you have.', { bad: true }); }
  if (here() === 'charge' && !Object.values(till.cart).some((q) => q > 0)) { back(); return; }
  redraw();
}
/** @param {string} id */
export function showPhonePrice(id) { usePrice(id); closeSheet(redraw); }
/** The code didn't go through: nothing was sold, and the other ways to pay are still there. */
export function showPhoneFailed() { newCode(); closeSheet(() => { S.pick.failed = '1'; redraw(); }); }
export function showPhoneWebsiteSales() { S.pick.hist = 'Website'; go(hashOf('history')); }
/** @param {string} id */
export function showPhoneLater(id) { putOff(id); redraw(); }
export function showPhoneCountAll() {
  round = titles().map((b) => b.id);
  const first = round.shift();
  if (first) go(hashOf('count', first));
}

// ── Saving ─────────────────────────────────────────────

export const phoneUndo = () => takeUndo();

/** @param {string} method @param {boolean} [printedQr] */
export function phoneCharge(method, printedQr = false) {
  delete S.pick.failed;
  if (!recordSale(method, printedQr)) { closeSheet(redraw); return; }
  document.getElementById('toast')?.classList.remove('show');
  go(hashOf('sold'), true);
}
export const phoneUndoSale = () => alone('undo-sale', async () => {
  if (await takeBackLast()) { go(hashOf('charge'), true); say('Taken back. The books are in the basket again.'); } else redraw();
});
/** @param {string} num */
export function phoneVoidSale(num) { closeSheet(() => { void Promise.resolve(takeBack(num)).then(redraw); }); }

/** @param {string} key */
export function phoneShopSold(key) {
  const done = saveSold(key);
  if (!done?.n) return;
  whenAt('shop', () => { showSheet('after', [key]); saved(`${many(done.n, 'copy', 'copies')} sold`, () => { done.undo(); if (sheetIsOpen()) closeSheet(); }); });
  backTo('shop', key);
}
/** @param {string} key */
export function phoneSendBooks(key) {
  const done = saveBox(key);
  if (!done?.n) return;
  whenAt('shop', () => saved(`${many(done.n, 'copy', 'copies')} sent`, done.undo));
  backTo('shop', key);
}
/** @param {string} key */
export const phoneShopPaid = (key) => alone(`paid:${key}`, () => new Promise((shut) => {
  const done = savePaid(key);
  closeSheet(() => { redraw(); if (done?.n) saved('Paid. Written down.', done.undo); shut(undefined); });
}));
export function phoneAddShop() {
  const key = saveShop();
  if (key.startsWith('!')) { say(key.slice(1), { bad: true }); return; }
  go(hashOf('send', key));
  say('Added');
}
/** An order found in the email goes into its book, as Apply does on the desktop page. @param {string} id */
export function phoneEmailOrder(id) {
  applyOne(id);
  if (emailOrders().found.some((o) => String(o.id) === id)) return; // the app has said why it couldn't
  document.getElementById('toast')?.classList.remove('show');
  closeSheet(() => { redraw(); saved('In the books', () => unapplyOne(id)); });
}
/** @param {string} num */
export function phoneHideOrder(num) {
  cancelOrder(num);
  closeSheet(() => { redraw(); saved('Hidden', () => restoreOrder(num)); });
}
/** Same as the app says: nothing to write. Fewer: they come off, as a write-off. @param {string} id */
export const phoneCountDone = (id) => alone(`count:${id}`, () => countDone(id));
/** @param {string} id */
async function countDone(id) {
  const key = `count:${id}`, was = counts(id).here, v = S.typed[key] === undefined || S.typed[key] === '' ? was : Number(S.typed[key]), gone = was - v, title = BOOKS[id]?.title || '';
  if (gone > 0) {
    const why = S.pick.why || 'Damaged';
    try {
      const tools = await inventoryValuationTools.get();
      await tools.writeOffCopies(id, { quantity: gone, date: today(), reason: REASONS[why], evidence: 'Counted on the shelf', notes: `The app said ${was}, ${v} were counted.` });
    } catch (e) { say(/** @type {Error} */ (e)?.message || 'That didn’t save. Nothing was changed.', { bad: true }); return; }
  }
  delete S.typed[key]; delete S.pick.why;
  const next = round.shift();
  if (next) go(hashOf('count', next), true); else back();
  say(gone > 0 ? `${many(gone, 'copy', 'copies')} of ${title} taken off` : `${title} checked`);
}
/** @param {string} id @param {string} bookId @param {number} by */
export function phoneFairPack(id, bookId, by) { packMore(id, bookId, by); redraw(); }
/** @param {string} id @param {string} checkId */
export function phoneFairTick(id, checkId) { tickOff(id, checkId); redraw(); }
