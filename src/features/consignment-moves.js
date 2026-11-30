// Consignment moves: copies going to a shop, a shop's sale, copies coming back,
// and voiding any of those.
//
// The Send, Record sale and Record return forms and Quick log ("dropped off 5
// Hound at Type Books") all come through here, so a spoken drop-off and a typed
// one land as the same ledger row with the same stock, shelf and Sheet effect.
// Each step names its book and shop rather than reading the screen: Quick log
// can log for any book, and a form passes the open one.
//
// Lifted out of src/main.js (confirmSend, confirmBulkSend, confirmSale,
// confirmReturn and the consignment half of voidEntry), keeping their exact
// arithmetic. Callers validate, repaint and toast; these change state, save and
// queue the Sheet row. Nothing here runs at module-evaluation time.

import { recomputeAfters, saveState, sheetsUrl } from '../main.js';
import { BOOKS, states } from '../core/store.js';
import { consignmentSyncPayload, histMirrorForLedger, syncHistMirrorFromLedger } from '../lib/consignment.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { makeEventId, syncToSheets } from './sheets-bridge.js';

/**
 * True when `key` names a book's own entry in both stores. Callers also refuse
 * `__proto__` and friends inline, so the guard is plain where the writes happen.
 */
function isOwnBookKey(key) {
  return Object.hasOwn(states, key) && Object.hasOwn(BOOKS, key);
}

/** The book's state, its catalogue entry and one of its shops, or a thrown error. Own keys only. */
function bookAndShop(bookId, storeId) {
  const key = String(bookId);
  if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !isOwnBookKey(key)) throw new Error('Unknown book');
  const s = states[key], book = BOOKS[key];
  const st = (s.stores || []).find(x => x.id === storeId);
  if (!st) throw new Error('Unknown shop');
  return { s, book, st };
}

function consignmentChannel(s) {
  if (!s.chStats['Consignment']) s.chStats['Consignment'] = { txns: 0, units: 0, revenue: 0 };
  return s.chStats['Consignment'];
}

/**
 * Copies leave stock for a shop's shelf. `save: false` leaves saving to the
 * caller, for the bulk send that moves several shops at once.
 */
function shipToStore(bookId, storeId, { qty, rate, date, notes = '', id = Date.now(), save = true }) {
  const { s, book, st } = bookAndShop(bookId, storeId);
  const useRate = Number.isFinite(rate) ? rate : st.rate;
  s.stock -= qty; st.sent += qty; st.outstanding += qty;
  const sheetsId = makeEventId();
  const entry = { id, storeId: st.id, storeName: st.name, type: 'Shipment', date, qty, rate: useRate, amountDue: 0, paid: 'n/a', notes, status: 'sent', sheetsId };
  s.ledger.push(entry);
  if (save) saveState(bookId);
  syncToSheets({ type: 'consignment', book: book.title, date, store: st.name, event: 'Shipment', qty, rate: useRate, amountDue: 0, notes, status: 'sent', sheetsId, currency: getBookCurrencyCode(book) });
  return entry;
}

/**
 * A shop reports copies sold. Not the shared sale step: these copies left stock
 * when they went to the shop, so this moves revenue and the shop's counts but
 * never the stock on hand. `amountDue` is the publisher's share in the book's
 * currency; `sale` and `payment` carry a sale in the shop's own currency.
 * Returns the ledger row and its history mirror (one sheetsId, one Sheet row).
 */
function recordStoreSale(bookId, storeId, { qty, amountDue, paid = 'pending', date, notes = '', sale = null, payment = null }) {
  const { s, book, st } = bookAndShop(bookId, storeId);
  st.sold += qty; st.outstanding -= qty; st.amountOwed = roundCents((st.amountOwed || 0) + (paid === 'pending' ? amountDue : 0));
  s.sold += qty; s.revenue += amountDue;
  const ch = consignmentChannel(s);
  ch.txns++; ch.units += qty; ch.revenue += amountDue;
  const num = 'CON-' + st.name.replace(/\s+/g, '').slice(0, 5).toUpperCase() + '-' + Date.now().toString().slice(-4);
  // Share one sheetsId between the hist mirror and the ledger entry so they
  // map to the SAME row in Sheets — editing or voiding either updates the
  // single underlying row instead of producing duplicates.
  const sheetsId = makeEventId();
  const entry = { id: Date.now(), storeId: st.id, storeName: st.name, type: 'Sale', date, qty, rate: st.rate, amountDue, paid, notes, status: paid, sheetsId, cur: bookCurrencyCode(book) };
  if (sale) entry.sale = sale;
  if (payment) entry.payment = payment;
  const histRow = { num, chan: 'Consignment', qty, price: amountDue / qty, after: s.stock, notes: st.name, date, sheetsId, consignmentLink: true, cur: bookCurrencyCode(book) };
  s.hist.unshift(histRow);
  s.ledger.push(entry);
  recomputeAfters(s, book);
  saveState(bookId);
  syncToSheets({ type: 'consignment', book: book.title, date, store: st.name, event: 'Sale', qty, rate: st.rate, amountDue, notes, status: paid, sheetsId, currency: getBookCurrencyCode(book) });
  return { entry, histRow };
}

/** Copies come back from a shop: into stock when good, written off when damaged. */
function recordStoreReturn(bookId, storeId, { qty, date, cond, notes = '' }) {
  const { s, book, st } = bookAndShop(bookId, storeId);
  const good = String(cond || '').startsWith('Good');
  st.returned += qty; st.outstanding -= qty; if (good) s.stock += qty;
  const sheetsId = makeEventId();
  const entry = { id: Date.now(), storeId: st.id, storeName: st.name, type: 'Return', date, qty, rate: st.rate, amountDue: 0, paid: 'n/a', notes: (notes ? notes + ' · ' : '') + cond, status: good ? 'restocked' : 'written off', sheetsId };
  s.ledger.push(entry);
  saveState(bookId);
  syncToSheets({ type: 'consignment', book: book.title, date, store: st.name, event: 'Return', qty, rate: st.rate, amountDue: 0, notes: cond, status: good ? 'restocked' : 'written off', sheetsId, currency: getBookCurrencyCode(book) });
  return { entry, good };
}

/** Keep the Sheet in step with a voided (or un-voided) consignment row. */
function syncLedgerVoid(e, isVoided, book) {
  if (!e || !sheetsUrl || !e.sheetsId) return;
  if (isVoided) {
    syncToSheets({ action: 'delete', type: 'consignment', book: book.title, sheetsId: e.sheetsId });
  } else {
    syncToSheets(consignmentSyncPayload(book, e));
  }
}

/**
 * Void a consignment row, or un-void one (`undo: true`): the shop's counts,
 * stock and revenue move back, its history mirror follows, and the Sheet row
 * is queued for deletion (or restored). Callers save and repaint.
 */
function voidStoreEntry(bookId, e, { undo = false } = {}) {
  const key = String(bookId);
  if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !isOwnBookKey(key)) throw new Error('Unknown book');
  const s = states[key], book = BOOKS[key];
  // Only a row that really sits in this book's ledger can be voided.
  if (!Array.isArray(s.ledger) || !s.ledger.includes(e)) throw new Error('Unknown ledger row');
  const st = (s.stores || []).find(x => x.id === e.storeId);
  // Captured before the flip so the mirror can follow it either way — a
  // voided sale that stayed live in the mirror kept counting as income in
  // the Tax Center and as revenue in the Consignment channel total.
  const mirror = histMirrorForLedger(s, e);
  if (!undo) {
    if (e.type === 'Shipment' && st) { st.sent = Math.max(0, st.sent - e.qty); st.outstanding = Math.max(0, st.outstanding - e.qty); s.stock += e.qty; }
    if (e.type === 'Sale' && st) {
      st.sold = Math.max(0, st.sold - e.qty); st.outstanding += e.qty; s.sold = Math.max(0, s.sold - e.qty); s.revenue = Math.max(0, s.revenue - e.amountDue);
      if (e.paid === 'pending') st.amountOwed = roundCents(Math.max(0, st.amountOwed - e.amountDue));
      if (s.chStats['Consignment']) { const ch = s.chStats['Consignment']; ch.txns = Math.max(0, ch.txns - 1); ch.units = Math.max(0, ch.units - e.qty); ch.revenue = Math.max(0, ch.revenue - e.amountDue); }
    }
    if (e.type === 'Return' && st) { st.returned = Math.max(0, st.returned - e.qty); st.outstanding += e.qty; if (e.status === 'restocked') s.stock = Math.max(0, s.stock - e.qty); }
    // Written-off copies come back (a book with a print run re-derives this anyway).
    if (e.type === 'Inventory Disposal') s.stock += e.qty;
    e.voided = true;
    e.voidedAt = Date.now();
    syncLedgerVoid(e, true, book);
  } else {
    if (e.type === 'Shipment' && st) { st.sent += e.qty; st.outstanding += e.qty; s.stock = Math.max(0, s.stock - e.qty); }
    if (e.type === 'Sale' && st) {
      st.sold += e.qty; st.outstanding = Math.max(0, st.outstanding - e.qty); s.sold += e.qty; s.revenue += e.amountDue;
      if (e.paid === 'pending') st.amountOwed = roundCents(st.amountOwed + e.amountDue);
      const ch = consignmentChannel(s); ch.txns++; ch.units += e.qty; ch.revenue += e.amountDue;
    }
    if (e.type === 'Return' && st) { st.returned += e.qty; st.outstanding = Math.max(0, st.outstanding - e.qty); if (e.status === 'restocked') s.stock += e.qty; }
    if (e.type === 'Inventory Disposal') s.stock = Math.max(0, s.stock - e.qty);
    e.voided = false;
    delete e.voidedAt;
    syncLedgerVoid(e, false, book);
  }
  syncHistMirrorFromLedger(s, e, mirror);
  // The mirror's void state just moved, so re-derive the figures that are
  // rebuilt from history (revenue, channel totals, stock-after).
  recomputeAfters(s, book);
}

export { shipToStore, recordStoreSale, recordStoreReturn, voidStoreEntry, syncLedgerVoid };
