// What the buttons about parcels and bank lines do. Each is the shipping page's or the Bank check's own step.
import { states } from '../../core/store.js';
import { normalizeShippingOrderNumber } from '../../lib/shipping-reconciliation.js';
import { receipts } from '../../features/receipts-door.js';
import { shippingScreen } from '../../features/shipping-door.js';
import { setOrderShipped } from '../../features/shipping-orders.js';
import { bankAgain, bankLine, bankReady } from './bank.js';
import { quietly } from './frame.js';
import { S } from './kit.js';
import { closeSheet, go, hashOf } from './nav.js';
import { copy } from './press-money.js';
import { once } from './press-tax.js';
import { redraw, saved, say } from './shell.js';

const hush = () => document.getElementById('toast')?.classList.remove('show');
/** The shipping page, then a part of it. @param {(m: any) => void} then */
function shipPage(then) {
  go(hashOf('page', 'shipping'));
  once(() => { const m = shippingScreen.module(); if (!m || !document.getElementById('tab-shipping')?.classList.contains('active')) return false; then(m); return true; });
}

/** @type {Record<string, (...args: any[]) => void>} */
export const JOB_TOOLS = {
  ship: (number) => shipPage((m) => { void m.openOrderInShippingForm(number); }),
  'ship-many': () => quietly(() => { void shippingScreen.call('openBatchShipping'); }),
  'ship-part': () => shipPage(() => document.getElementById('ship-analysis-hub')?.scrollIntoView()),
  'label-again': (pin) => quietly(() => { void shippingScreen.call('reprintArchivedCanadaPostLabel', pin); }),
  'copy-text': (text) => { void copy(text); },
  'bank-again': () => { bankAgain(); redraw(); },
  'bank-page': (id) => { go(hashOf('page', 'receipts')); quietly(() => { void receipts.call('openBankCheckAt', id || ''); }); },
};

/** One parcel can hold several books, each with its own line: they all went, and all come back. @param {string} bookId @param {string} number */
export function phoneParcelSent(bookId, number) {
  const ids = number ? Object.keys(states) : [bookId];
  const rows = ids.flatMap((id) => (states[id]?.hist || []).filter((/** @type {any} */ h) => normalizeShippingOrderNumber(h.num) === number && !h.shipped && !h.voided).map((/** @type {any} */ h) => ({ id, h })));
  closeSheet(() => {
    for (const { id, h } of rows) void setOrderShipped(id, h, true);
    redraw();
    if (rows.length) saved('Marked as sent', () => { for (const { id, h } of rows) void setOrderShipped(id, h, false); });
  });
}
/** @param {string} number */
export function phoneParcelOff(number) {
  closeSheet(() => { shippingScreen.call('hideQueuedOrder', number); hush(); redraw(); saved('Off the list', () => { shippingScreen.call('unhideQueuedOrder', number); }); });
}
/** @param {string} number */
export function phoneParcelBack(number) { shippingScreen.call('unhideQueuedOrder', number); redraw(); say('Back on the list'); }
/** @param {string} pin */
export function phoneVoidLabel(pin) { closeSheet(() => { void Promise.resolve(shippingScreen.call('voidCanadaPostLabelAction', pin)).then(redraw); }); }

const postage = (/** @type {string} */ id) => (shippingScreen.module()?.unlinkedPostageExpenses() || []).find((/** @type {any} */ e) => String(e.id ?? e.ref) === id);
/** @param {string} id @param {string} number */
export async function phonePostageLink(id, number) {
  const m = shippingScreen.module(), x = postage(id);
  if (!m || !x || !number) return;
  const done = await m.savePostageLink(x, number, { recipientName: x.recipientName || '', tracking: x.trackingNumber || '' });
  delete S.pick[`postage:${id}`];
  redraw();
  if (done) { hush(); say(`Linked to ${number}`); }
}
/** @param {string} id */
export async function phonePostageOff(id) {
  const m = shippingScreen.module(), x = postage(id);
  if (m && x) await m.dismissPostageExpense(m.postageKey(x));
  redraw();
}

/** What a press here is on the bank check's own page. */
const PRESS = {
  maybe: (/** @type {string} */ id, /** @type {string} */ v) => ({ bankConfirm: id, expense: v }), bill: (/** @type {string} */ id, /** @type {string} */ v) => ({ bankBill: id, sub: v }), cat: (/** @type {string} */ id, /** @type {string} */ v) => ({ bankFileCat: id, cat: v }),
  not: (/** @type {string} */ id) => ({ bankReject: id }), back: (/** @type {string} */ id) => ({ bankBack: id }), sure: () => ({ bankReadyAll: '' }),
};
/** An answer to one bank line, or to all the ones it is sure of. @param {string} what @param {string} id @param {string} value */
export function phoneBank(what, id, value) {
  const hand = bankReady();
  if (!hand) return;
  closeSheet(async () => {
    const line = bankLine(id), was = hand.undoMark(), text = await hand.press(PRESS[what]?.(id, value) || { line: id, bankAnswer: what });
    redraw();
    // Undo takes back this press only. A match with a repeating cost has no undo of its own, so its answer is taken back instead.
    const own = hand.undoMark() && hand.undoMark() !== was, later = (/** @type {() => Promise<any>} */ run) => () => { void run().then(redraw); };
    const canUndo = what === 'maybe' ? later(() => hand.press({ bankUndo: id })) : what === 'bill' ? later(() => hand.press({ bankBack: id })) : what !== 'back' && what !== 'not' && own ? later(() => hand.undo()) : undefined;
    saved(what === 'sure' ? text || 'Filed' : what === 'back' ? 'Back to answer' : what === 'not' ? 'Not that one' : `${line?.name || 'Filed'}: ${value && what === 'cat' ? value : 'done'}`, canUndo);
  });
}
