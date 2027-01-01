// Consignment moves: copies going to a shop, a shop's sale, copies coming back,
// and voiding any of those.
//
// The Send, Record sale and Record return forms and Quick log ("dropped off 5
// Hound at Type Books") all come through here, so a spoken drop-off and a typed
// one land as the same ledger row with the same stock, shelf and Sheet effect.
// Each step names its book and shop rather than reading the screen: Quick log
// can log for any book, and a form passes the open one.
//
// Callers validate, repaint and toast; these change the book, save it and
// queue the Sheet row.

import { consignSaleUnitPrice, consignmentSyncPayload, histMirrorForLedger, syncHistMirrorFromLedger, typedAmount } from '../lib/consignment.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { makeEventId } from '../core/sheet-queue.js';
import { changeBook, sendRow } from './change-book.js';

/** One of the book's shops, or a thrown error. */
function shopOf(s, storeId) {
  const st = (s.stores || []).find(x => x.id === storeId);
  if (!st) throw new Error('Unknown shop');
  return st;
}

function consignmentChannel(s) {
  if (!s.chStats['Consignment']) s.chStats['Consignment'] = { txns: 0, units: 0, revenue: 0 };
  return s.chStats['Consignment'];
}

/** A shop that starts carrying the book. @param {string} bookId @param {{ name: string, rate?: number, [field: string]: any }} fields @returns {any} the shop */
function addShop(bookId, { name, rate = 40, ...fields }) {
  const text = (/** @type {string} */ k) => String(fields[k] ?? '').trim();
  const shop = {
    id: Date.now(), name, contact: text('contact'), email: text('email'), phone: text('phone'), address: text('address'), city: text('city'), region: text('region'),
    postal: text('postal'), country: text('country'), website: text('website'), terms: text('terms'), rate: Number.isFinite(rate) ? rate : 40, notes: text('notes'),
    sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0,
  };
  return changeBook(bookId, 'Shop added', (s) => { s.stores.push(shop); return shop; }).result;
}

/** Copies leave stock for a shop's shelf. */
function shipToStore(bookId, storeId, /** @type {{ qty?: number, rate?: any, date?: string, notes?: string, id?: any }} */ { qty, rate, date, notes = '', id = Date.now() }) {
  return changeBook(bookId, 'Copies sent to a shop', (s, book) => {
    const st = shopOf(s, storeId);
    const useRate = Number.isFinite(rate) ? rate : st.rate;
    s.stock -= qty; st.sent += qty; st.outstanding += qty;
    const sheetsId = makeEventId();
    const entry = { id, storeId: st.id, storeName: st.name, type: 'Shipment', date, qty, rate: useRate, amountDue: 0, paid: 'n/a', notes, status: 'sent', sheetsId };
    s.ledger.push(entry);
    sendRow({ type: 'consignment', book: book.title, date, store: st.name, event: 'Shipment', qty, rate: useRate, amountDue: 0, notes, status: 'sent', sheetsId, currency: getBookCurrencyCode(book) });
    return entry;
  }).result;
}

/**
 * Copies for several shops leave together: all of them are sent, or none.
 * @param {string} bookId
 * @param {{ storeId: any, qty: number, rate: number, date: string, notes?: string, id?: number }[]} parcels
 */
function shipToStores(bookId, parcels) {
  return changeBook(bookId, 'Copies sent to shops', () => parcels.map(({ storeId, ...parcel }, i) =>
    shipToStore(bookId, storeId, { id: Date.now() + i, ...parcel }))).result;
}

/**
 * A shop reports copies sold. Not the shared sale step: these copies left stock
 * when they went to the shop, so this moves revenue and the shop's counts but
 * never the stock on hand. `amountDue` is the publisher's share in the book's
 * currency; `sale` and `payment` carry a sale in the shop's own currency.
 * Returns the ledger row and its history mirror (one sheetsId, one Sheet row).
 */
function recordStoreSale(bookId, storeId, { qty, amountDue, paid = 'pending', date, notes = '', sale = null, payment = null }) {
  return changeBook(bookId, 'Shop sale recorded', (s, book) => {
    const st = shopOf(s, storeId);
    st.sold += qty; st.outstanding -= qty; st.amountOwed = roundCents((st.amountOwed || 0) + (paid === 'pending' ? amountDue : 0));
    s.sold += qty; s.revenue = roundCents(s.revenue + amountDue);
    const ch = consignmentChannel(s);
    ch.txns++; ch.units += qty; ch.revenue = roundCents(ch.revenue + amountDue);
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
    sendRow({ type: 'consignment', book: book.title, date, store: st.name, event: 'Sale', qty, rate: st.rate, amountDue, notes, status: paid, sheetsId, currency: getBookCurrencyCode(book) });
    return { entry, histRow };
  }).result;
}

/** Copies come back from a shop: into stock when good, written off when damaged. */
function recordStoreReturn(bookId, storeId, { qty, date, cond, notes = '' }) {
  return changeBook(bookId, 'Copies back from a shop', (s, book) => {
    const st = shopOf(s, storeId);
    const good = String(cond || '').startsWith('Good');
    st.returned += qty; st.outstanding -= qty; if (good) s.stock += qty;
    const sheetsId = makeEventId();
    const entry = { id: Date.now(), storeId: st.id, storeName: st.name, type: 'Return', date, qty, rate: st.rate, amountDue: 0, paid: 'n/a', notes: (notes ? notes + ' · ' : '') + cond, status: good ? 'restocked' : 'written off', sheetsId };
    s.ledger.push(entry);
    sendRow({ type: 'consignment', book: book.title, date, store: st.name, event: 'Return', qty, rate: st.rate, amountDue: 0, notes: cond, status: good ? 'restocked' : 'written off', sheetsId, currency: getBookCurrencyCode(book) });
    return { entry, good };
  }).result;
}

/** Keep the Sheet in step with a voided (or un-voided) consignment row. */
function syncLedgerVoid(e, isVoided, book) {
  if (!e || !e.sheetsId) return;
  if (isVoided) {
    sendRow({ action: 'delete', type: 'consignment', book: book.title, sheetsId: e.sheetsId });
  } else {
    sendRow(consignmentSyncPayload(book, e));
  }
}

/**
 * Void a consignment row, or un-void one (`undo: true`): the shop's counts,
 * stock and revenue move back, its history mirror follows, and the Sheet row
 * is queued for deletion (or restored). What `marks` says (why it was voided)
 * is put on the row. Callers repaint.
 */
function voidStoreEntry(bookId, e, { undo = false, marks = {} } = {}) {
  return changeBook(bookId, undo ? 'Shop entry brought back' : 'Shop entry voided', (s, book) => {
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
        st.sold = Math.max(0, st.sold - e.qty); st.outstanding += e.qty; s.sold = Math.max(0, s.sold - e.qty); s.revenue = roundCents(Math.max(0, s.revenue - e.amountDue));
        if (e.paid === 'pending') st.amountOwed = roundCents(Math.max(0, st.amountOwed - e.amountDue));
        if (s.chStats['Consignment']) { const ch = s.chStats['Consignment']; ch.txns = Math.max(0, ch.txns - 1); ch.units = Math.max(0, ch.units - e.qty); ch.revenue = roundCents(Math.max(0, ch.revenue - e.amountDue)); }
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
        st.sold += e.qty; st.outstanding = Math.max(0, st.outstanding - e.qty); s.sold += e.qty; s.revenue = roundCents(s.revenue + e.amountDue);
        if (e.paid === 'pending') st.amountOwed = roundCents(st.amountOwed + e.amountDue);
        const ch = consignmentChannel(s); ch.txns++; ch.units += e.qty; ch.revenue = roundCents(ch.revenue + e.amountDue);
      }
      if (e.type === 'Return' && st) { st.returned += e.qty; st.outstanding = Math.max(0, st.outstanding - e.qty); if (e.status === 'restocked') s.stock += e.qty; }
      if (e.type === 'Inventory Disposal') s.stock = Math.max(0, s.stock - e.qty);
      e.voided = false;
      delete e.voidedAt;
      syncLedgerVoid(e, false, book);
    }
    Object.assign(e, marks);
    syncHistMirrorFromLedger(s, e, mirror);
  });
}

/** Put a shop entry right. @param {string} bookId @param {any} e @param {Record<string, any>} fields see editStoreEntry */
function correctStoreEntry(bookId, e, fields) {
  return changeBook(bookId, 'Shop entry corrected', (s, book) => {
    if (!Array.isArray(s.ledger) || !s.ledger.includes(e)) throw new Error('Unknown ledger row');
    return editStoreEntry(s, book, e, fields);
  });
}

/**
 * Correct a consignment row already in the ledger. Copies are reconciled against stock on hand and the shop's counters,
 * so the ledger, the shop's card and inventory never drift apart. Shared by the edit window and the assistant. A missing
 * price keeps the exact one the row carries. correctStoreEntry is the whole step. Returns what the owner should know:
 * `{ invoiceNum }` when the sale sits on an invoice (which is never rewritten), `{ unlinked }` for an old row the Sheet
 * can't find.
 */
function editStoreEntry(s, book, e, /** @type {{ date?: string, notes?: string, qty?: number, rate?: any, price?: number }} */ { date, notes, qty, rate, price } = {}) {
  // The mirror is found FIRST: for a legacy pair whose sheetsIds were split, the only join left is the row's shape
  // (shop, date, copies, due), which is about to change.
  const mirror = histMirrorForLedger(s, e);
  const out = {};
  e.date = date || e.date;
  e.notes = notes ?? e.notes ?? '';
  const newQty = qty || e.qty;
  const newRate = Math.min(100, typedAmount(rate, e.rate));
  const st = s.stores.find(x => x.id === e.storeId);
  if (e.type === 'Shipment' && !e.voided) {
    // Re-shipping more (or fewer) copies moves stock on hand the way the original send did.
    const delta = newQty - e.qty;
    s.stock = Math.max(0, s.stock - delta);
    if (st) { st.sent = Math.max(0, st.sent + delta); st.outstanding = Math.max(0, st.outstanding + delta); }
  } else if (e.type === 'Return' && !e.voided) {
    // Good returns come back into stock; written-off ones don't.
    const delta = newQty - e.qty;
    if (st) { st.returned = Math.max(0, st.returned + delta); st.outstanding = Math.max(0, st.outstanding - delta); }
    if (e.status === 'restocked') s.stock = Math.max(0, s.stock + delta);
  }
  if (e.type === 'Sale' && !e.voided) {
    if (st) {
      const oldDue = e.amountDue;
      const salePrice = typedAmount(price, storeSalePrice(e, book));
      const newDue = roundCents(newQty * salePrice * (1 - newRate / 100));
      if (e.paid === 'pending') st.amountOwed = roundCents(Math.max(0, st.amountOwed - oldDue + newDue));
      s.revenue = roundCents(Math.max(0, s.revenue - oldDue + newDue));
      if (s.chStats['Consignment']) {
        s.chStats['Consignment'].revenue = roundCents(Math.max(0, s.chStats['Consignment'].revenue - oldDue + newDue));
        s.chStats['Consignment'].units += (newQty - e.qty);
      }
      st.sold += (newQty - e.qty);
      e.amountDue = newDue;
      // A sale recorded in the shop's own currency keeps that side in step, at the rate the row already carries.
      const fx = e.sale && Number(e.sale.due) > 0 && oldDue > 0 ? oldDue / e.sale.due : Number(e.sale?.rate) || 0;
      if (e.sale && fx > 0 && newDue !== oldDue) {
        e.sale.unitPrice = roundCents(salePrice / fx);
        e.sale.gross = roundCents(newQty * e.sale.unitPrice);
        e.sale.due = roundCents(e.sale.gross * (1 - newRate / 100));
      }
    }
    // Decision #2: editing a billed sale must NOT rewrite the invoice. The link stays and the invoice is flagged.
    if (e.invoiceId) {
      const inv = (s.invoices || []).find(i => i.id === e.invoiceId);
      if (inv) inv.ledgerDivergedAt = Date.now();
      out.invoiceNum = e.invoiceNum || '';
    }
  }
  e.qty = newQty;
  e.rate = newRate;
  e.edited = true;
  // The mirror, not the ledger row, is what the Tax Centre and its exports read.
  syncHistMirrorFromLedger(s, e, mirror);
  // No stable id means there is no row we can safely target: writing one would append a duplicate.
  if (!e.sheetsId) out.unlinked = true;
  else if (e.voided) syncLedgerVoid(e, true, book);
  else sendRow(consignmentSyncPayload(book, e));
  return out;
}

/** What one copy sold for at the shop, worked back from the publisher's share. */
function storeSalePrice(e, book) {
  return consignSaleUnitPrice(e, book.listPrice);
}

export { addShop, correctStoreEntry, editStoreEntry, storeSalePrice, shipToStore, shipToStores, recordStoreSale, recordStoreReturn, voidStoreEntry, syncLedgerVoid };
