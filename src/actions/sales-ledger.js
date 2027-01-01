// The sale ledger: the one way a sale enters or leaves a book's history.
//
// writeOrderToLedger is the single write path for a sale (order form, Stripe
// payment, register, website link): stock, sold, revenue, channel totals,
// the invoice-discount note, the running Stock After and the Google Sheet
// row all move together. addSaleToState is its state half, which the website
// orders from the scan, recovered orders and spreadsheet imports share, since
// they send their Sheet rows their own way. recordOrder is its on-screen wrapper (the open book,
// then repaint); recordOrderPendingTransfer is the direct-to-artist variant
// that counts the copies sold but holds the revenue until the artist forwards
// it. voidSale / unvoidSale are the exact reverse and its undo, and correctSale
// puts a recorded sale right. The functions they are made of (voidHistEntry and
// so on) only move the records: call those inside a change that does more.
import { BOOKS, states, activeBook, getBook } from '../core/store.js';
import { notesWithInvoiceDiscount, typedAmount } from '../lib/consignment.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { authorStockToReturn, deductSaleFromStockBreakdown, noteAuthorTaken, stockToReturn, takeSaleStock } from '../lib/inventory.js';
import { channelStats, hasOwnChannel } from '../lib/channel-mix.js';
import {
  cadEquivalentForSale, correctedPayment, getBookCurrencyCode, heldTransferIndexForSale, normalizeCurrencyCode, roundCents, salePayment,
} from '../lib/money.js';
import { makeEventId } from '../core/sheet-queue.js';
import { changeBook, sendRow } from './change-book.js';
import { today } from '../lib/calendar-day.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { isAuthor } from '../core/session.js';
import { recomputeAfters } from '../core/recompute.js';
import { invalidateAppliedIds } from '../core/applied-orders.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { hasBackend } from '../lib/cloud-api.js';
import { shippingPurchaseRowPayload } from '../lib/shipping-row.js';
import { screens } from '../core/screens.js';

function recordOrder(num, chan, qty, price, notes, payment = null, /** @type {{ date?: string, enteredBy?: any, extra?: any }} */ { date, enteredBy: enteredByOverride, extra } = {}) {
  const enteredBy = enteredByOverride || (isAuthor() ? 'Artist' : 'Publisher');
  writeOrderToLedger(activeBook, { num, chan, qty, price, notes, payment, enteredBy, date, extra });
  redrawAfterSale();
}

// The sale is saved by now. A repaint that fails must not turn into an
// error on the form, which invites saving the same sale a second time.
// Rethrown on its own so the error log still gets it.
function redrawAfterSale() {
  try { screens.renderHist(); screens.updateDash(); } catch (err) { setTimeout(() => { throw err; }, 0); }
}

/**
 * The one way a sale enters a book's ledger. A sale typed into the order form
 * and a card payment picked up from Stripe both come through here, so they land
 * as the same kind of row: same stock and earnings effect, same invoice-discount
 * note, same running Stock After, same Google Sheet row. Callers repaint.
 *
 * `sheetsId` and `date` default to a fresh id and today; a Stripe payment
 * passes its own (the charge id keeps it from being recorded twice, and the
 * payment's date is when the sale happened). `extra` is merged onto the row.
 */
function writeOrderToLedger(bookId, opts = {}) {
  return changeBook(bookId, 'Sale recorded', (s, book) => {
    const row = addSaleToState(s, book, opts);
    // The row's own running balance: a backdated sale (a Stripe payment from
    // last week) sits earlier in the timeline than today's on-hand count.
    sendRow(() => newSaleSheetRow(book, row, { stockAfter: row.after ?? s.stock, notes: row.notes }));
    return row;
  }).result;
}

/** The Google Sheet row of a sale just recorded. */
function newSaleSheetRow(book, { num, chan, qty, price, date, payment, sheetsId }, { stockAfter, notes }) {
  const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  const totalNative = roundCents(qty * price);
  return {
    type: 'order', book: book.title, date, num, chan, qty, price, total: totalNative, stockAfter, notes,
    sheetsId,
    currency: nativeCur,
    paymentCurrency: normalizeCurrencyCode(payment?.currency || nativeCur, 'CAD'),
    paymentAmount: payment?.amount ?? totalNative,
    paymentRate: payment?.rate ?? '',
    convertedTotal: cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment })
  };
}

/**
 * The state half of a sale: stock, copies sold, revenue and the channel
 * totals, plus the history row (invoice-discount note, book currency, a
 * Sheets id) and the applied-order-number cache. It doesn't save, recompute
 * Stock After or send anything to the Sheet: writeOrderToLedger does all
 * three for one sale; a website order adds its postage row, and an import
 * sends its rows as one batch.
 *
 * `stamp: false` leaves out recordedAt, for a sale filled in after the fact
 * (an order from the scan, a recovered order, an import), so the activity
 * feed files it under the sale's own date rather than the moment it was typed.
 * Returns the new row.
 *
 * @param {import('../types/ledger').BookState} s
 * @param {import('../types/ledger').Book} book
 * @param {{ num?: string, chan?: string, qty?: any, price?: any, notes?: string, payment?: any, enteredBy?: string, date?: string, sheetsId?: string, extra?: Record<string, any>, stamp?: boolean }} [sale]
 * @returns {any}
 */
function addSaleToState(s, book, { num = '', chan, qty, price, notes = '', payment = null, enteredBy = 'Publisher', date, sheetsId, extra = {}, stamp = true } = {}) {
  // Copies actually taken (fewer than qty when the sale oversold), recorded
  // on the row so a void gives back exactly those.
  const authorTaken = enteredBy === 'Artist' ? deductSaleFromStockBreakdown(s, qty, true) : null;
  const taken = {};
  takeSaleStock(s, taken, qty);
  s.sold += qty; s.revenue = roundCents(s.revenue + qty * price);
  const cs = channelStats(s, chan);
  cs.txns++; cs.units += qty; cs.revenue = roundCents(cs.revenue + qty * price);
  const row = {
    ...(stamp ? { recordedAt: new Date().toISOString() } : {}),
    ...extra,
    num, chan, qty, price, after: s.stock, notes: notesWithInvoiceDiscount(s.invoices, num, notes),
    date: date || today(), payment, enteredBy, sheetsId: sheetsId || makeEventId(), cur: bookCurrencyCode(book),
    ...taken,
  };
  if (authorTaken !== null) noteAuthorTaken(row, authorTaken);
  s.hist.unshift(row);
  // Its order number now counts as applied (the Orders tab hides applied ones).
  invalidateAppliedIds();
  return row;
}

function recordOrderPendingTransfer(num, chan, qty, price, notes, payment = null, date = null, fromSubmission = null) {
  changeBook(activeBook, 'Sale recorded, money with the artist', (s, book) => {
    const when = date || today();
    const authorTaken = deductSaleFromStockBreakdown(s, qty, true);
    // Reduce stock and count as sold, but do NOT add to revenue yet
    const taken = {};
    takeSaleStock(s, taken, qty);
    s.sold += qty;
    const cs = channelStats(s, chan);
    cs.txns++; cs.units += qty;
    const updatedNotes = notesWithInvoiceDiscount(s.invoices, num, notes);

    // Add to history with pending flag. directToArtist marks this as cash the
    // artist collected directly (these only ever come from direct-to-artist sales).
    const sheetsId = makeEventId();
    const row = { ...(fromSubmission ? { fromSubmission } : {}), num, chan, qty, price, after: s.stock, notes: updatedNotes, date: when, artistPending: true, directToArtist: true, payment, sheetsId, cur: bookCurrencyCode(book), ...taken };
    noteAuthorTaken(row, authorTaken);
    s.hist.unshift(row);
    // Add to artistTransfers queue (share sheetsId so receipt updates the same sheet row)
    s.artistTransfers.push({ id: Date.now(), num, chan, qty, price, total: roundCents(qty * price), notes: updatedNotes, date: when, payment, sheetsId, cur: bookCurrencyCode(book) });
    sendRow(() => newSaleSheetRow(book, row, { stockAfter: s.stock, notes: updatedNotes + ' [PENDING ARTIST TRANSFER]' }));
  });
  redrawAfterSale();
}

// `book` is the sale's own book. These used to read the open book, so a Stripe
// refund or a website order taken back to New for another title sent its row
// under the wrong title — and an un-void wrote it into the wrong book's tab, in
// that book's currency.
function syncHistoryVoidDeletion(h, isVoided, book = getBook()) {
  if (!h) return;
  // Consignment-mirrored hist entries are handled via the ledger row.
  if (h.consignmentLink) return;
  if (isVoided) {
    // Hard delete by stable sheetsId so the backend removes the exact row.
    // Without an id we can't safely target one (an empty id risks matching
    // unrelated legacy rows), so skip — a later rebuild clears it.
    if (!h.sheetsId) return;
    sendRow({
      action: 'delete',
      type: 'order',
      book: book.title,
      sheetsId: h.sheetsId
    });
    if ((Number(h.shippingPaid || 0) || 0) > 0) {
      sendRow({
        action: 'delete',
        type: 'shipping',
        book: book.title,
        sheetsId: h.sheetsId + '-shipping'
      });
    }
    return;
  }
  // Unvoid: re-sync the full entry (upsert will replace the row)
  syncHistRowToSheets(h, book);
}

/**
 * The one way a gratuity (copies given away) enters a book's history: the Log
 * Gratuity form and Quick log ("gratuity for the Hound") both come through
 * here, so they land as the same row. Stock goes down; nothing counts as sold
 * or as income. With `expenseEach` above zero the copies are also booked as a
 * marketing expense at the gift date's exchange rate (none to hand, offline:
 * the CAD value is left empty and flagged for healExpenseRates, never 1:1).
 *
 * The book is named, not taken from the screen: the rate lookup can take a
 * moment, and switching books meanwhile once saved the gift to the wrong one.
 * Callers repaint. Returns `{ ok: false, reason: 'stock' }` when there are not
 * enough copies on hand, and then nothing is changed.
 *
 * @param {string} bookId
 * @param {{ qty?: number, ref?: string, notes?: string, date?: string, gratSource?: string, expenseEach?: number }} [gift]
 * @returns {Promise<{ ok: boolean, reason?: string, row?: any, expense?: any }>}
 */
async function recordGratuity(bookId, { qty = 1, ref = '', notes = '', date, gratSource = 'publisher', expenseEach = 0 } = {}) {
  // Own keys only: a book id is a picked or spoken value, and "__proto__"
  // must name no book rather than the object every state inherits from.
  if (!Object.hasOwn(states, bookId) || !Object.hasOwn(BOOKS, bookId) || !states[bookId] || !BOOKS[bookId]) throw new Error('Unknown book');
  qty = Math.max(1, parseInt(qty, 10) || 1);
  date = date || today();
  if (qty > states[bookId].stock) return { ok: false, reason: 'stock' };
  const currency = getBookCurrencyCode(BOOKS[bookId]);
  const expVal = Number(expenseEach) > 0 ? Number(expenseEach) : 0;
  // Looked up before anything changes, so a slow lookup can't leave half a gift.
  const cadRate = expVal ? await resolveExpenseRate(currency, date) : null;
  // Checked again: a sale may have taken the last copies during the lookup.
  if (qty > states[bookId].stock) return { ok: false, reason: 'stock' };
  return changeBook(bookId, 'Gratuity recorded', (s, book) => {
    const num = 'GRAT-' + Date.now().toString().slice(-6);
    s.stock = Math.max(0, s.stock - qty);
    if (!s.chStats['Gratuity']) s.chStats['Gratuity'] = { txns: 0, units: 0, revenue: 0 };
    s.chStats['Gratuity'].txns++; s.chStats['Gratuity'].units += qty;
    const sheetsId = makeEventId();
    const rowNotes = (ref ? (ref + (notes ? ' · ' + notes : '')) : notes) || '';
    const row = { num, chan: 'Gratuity', qty, price: 0, after: s.stock, notes: rowNotes, date, gratuity: true, gratSource, sheetsId };
    s.hist.unshift(row);

    let expense = null;
    if (expVal) {
      const totalExp = roundCents(qty * expVal);
      expense = {
        id: Date.now(),
        desc: `Gratuity: ${ref || notes || 'Gifted copy'}`,
        cat: 'Marketing & Advertising',
        amount: totalExp,
        currency,
        origAmount: totalExp,
        origCurrency: currency,
        baseAmount: cadRate ? roundCents(totalExp * cadRate) : null,
        ...(cadRate ? {} : { fxMissing: true }),
        date,
        ref: num,
        received: false,
        gratuity: true,
      };
      s.expenses.unshift(expense);
    }

    sendRow(() => ({ type: 'order', book: book.title, date, num, chan: 'Gratuity', qty, price: 0, total: 0, stockAfter: s.stock, notes: (ref ? ref + ' · ' : '') + notes + (notes || ref ? ' · ' : '') + gratSource + ' pile', sheetsId, currency }));
    return { ok: true, row, expense };
  }).result;
}

/** Only a row that really sits in this book's history can be changed. */
function saleOf(s, h) {
  if (!h || !Array.isArray(s.hist) || !s.hist.includes(h)) throw new Error('Unknown sale');
  return h;
}

/**
 * Void one sale: the Void button, a refund, an undo. What `marks` says (why it was voided) is put on the row.
 * @param {string} bookId
 * @param {any} h a row of that book's history
 * @param {Record<string, any>} [marks]
 */
function voidSale(bookId, h, marks = {}) {
  return changeBook(bookId, 'Sale voided', (s, book) => {
    voidHistEntry(s, book, saleOf(s, h), { recompute: false });
    Object.assign(h, marks);
  });
}

/** The sale counts again. @param {string} bookId @param {any} h */
function unvoidSale(bookId, h) {
  return changeBook(bookId, 'Sale brought back', (s, book) => unvoidHistEntry(s, book, saleOf(s, h), { recompute: false }));
}

/** Put a recorded sale right. @param {string} bookId @param {any} h @param {Record<string, any>} fields see editHistEntry */
function correctSale(bookId, h, fields) {
  return changeBook(bookId, 'Sale corrected', (s, book) => editHistEntry(s, book, saleOf(s, h), fields));
}

/**
 * Void one sale in a book's history: stock back, revenue and channel totals
 * out, the Sheets row queued for deletion. Shared by the Void button and the
 * Stripe refund alert, so a refunded sale is reversed exactly the way a
 * hand-voided one is.
 */
function voidHistEntry(s, book, h, { recompute = true } = {}) {
  if (!h || h.voided) return;
  // A held-cash (direct-to-artist) sale never added revenue; it only sits in
  // the pending-transfer queue. Pull that transfer so the artist is not left
  // owing a cut (and a later "received" can't add revenue) for a voided sale.
  let pendingRev = false;
  if (h.artistPending) {
    pendingRev = true;
    const ti = heldTransferIndexForSale(s.artistTransfers, h);
    if (ti !== -1) h.voidedTransfer = s.artistTransfers.splice(ti, 1)[0];
  }
  // Only the copies the sale actually took go back (an oversold sale took
  // fewer than its quantity); older rows give back the full quantity.
  s.stock += stockToReturn(h);
  if (!h.gratuity) {
    s.sold = Math.max(0, s.sold - h.qty);
    if (!pendingRev) s.revenue = Math.max(0, roundCents(s.revenue - h.qty * h.price));
  }
  const cs = hasOwnChannel(s, h.chan) ? s.chStats[h.chan] : null;
  if (cs) {
    cs.txns = Math.max(0, cs.txns - 1);
    cs.units = Math.max(0, cs.units - h.qty);
    if (!pendingRev) cs.revenue = Math.max(0, roundCents(cs.revenue - h.qty * h.price));
    if (cs.txns <= 0) delete s.chStats[h.chan];
  }
  // A gratuity's (or comp's) marketing expense comes off with it, kept on the
  // row so an un-void puts the same expense back.
  if (h.gratuity) {
    const ei = (s.expenses || []).findIndex(e => e && e.gratuity === true && e.ref === h.num);
    if (ei !== -1) h.voidedExpense = s.expenses.splice(ei, 1)[0];
  }
  // Author-fulfilled sales took copies from the author's held stock; give them back.
  if (h.directToArtist || h.enteredBy === 'Artist') s.authorStock = (Number.isFinite(s.authorStock) ? s.authorStock : 0) + authorStockToReturn(h);
  h.voided = true;
  h.voidedAt = Date.now();
  // Voiding many at once (undoing an import) recomputes once at the end.
  if (recompute) recomputeAfters(s, book);
  syncHistoryVoidDeletion(h, true, book);
}

/** The exact reverse of voidHistEntry: the sale counts again. */
function unvoidHistEntry(s, book, h, { recompute = true } = {}) {
  if (!h || !h.voided) return;
  // Re-take the copies against today's shelf, recording afresh how many
  // were actually there.
  takeSaleStock(s, h, h.qty);
  if (!h.gratuity) {
    s.sold += h.qty;
    if (!h.artistPending) s.revenue = roundCents(s.revenue + h.qty * h.price);
  }
  const cs = channelStats(s, h.chan);
  cs.txns++;
  cs.units += h.qty;
  if (!h.artistPending) cs.revenue = roundCents(cs.revenue + h.qty * h.price);
  // The expense was spliced out of this state's expenses list, so the list
  // exists; if it somehow doesn't, the expense stays parked on the row.
  if (h.voidedExpense && Array.isArray(s.expenses)) {
    s.expenses.unshift(h.voidedExpense);
    delete h.voidedExpense;
  }
  if (h.voidedTransfer) {
    s.artistTransfers = s.artistTransfers || [];
    s.artistTransfers.push(h.voidedTransfer);
    delete h.voidedTransfer;
  }
  if (h.directToArtist || h.enteredBy === 'Artist') noteAuthorTaken(h, deductSaleFromStockBreakdown(s, h.qty, true));
  h.voided = false;
  delete h.voidedAt;
  delete h.voidedReason;
  if (recompute) recomputeAfters(s, book);
  syncHistoryVoidDeletion(h, false, book);
}

/**
 * Correct a sale already in the history: its old effect comes off, the new one goes on. Shared by the edit window and
 * the assistant. A website sale's copies, channel and order number follow the website; only price, date and notes are
 * the owner's. correctSale is the whole step: this only moves the records.
 */
function editHistEntry(s, book, h, /** @type {{ num?: string, chan?: string, qty?: number, price?: number, date?: string, notes?: string }} */ { num, chan, qty, price, date, notes } = {}) {
  const old = JSON.parse(JSON.stringify(h));
  const fromWebsite = !!h.webOrderId;
  const newQty = fromWebsite ? old.qty : (qty || old.qty);
  const newPrice = typedAmount(price, old.price);
  const newChan = fromWebsite ? old.chan : (chan || old.chan);
  if (!h.voided) {
    // Only the copies it actually took off the shelf go back.
    s.stock += stockToReturn(old);
    s.sold -= old.qty;
    s.revenue = roundCents(s.revenue - old.qty * old.price);
    if (hasOwnChannel(s, old.chan)) {
      const oldCs = s.chStats[old.chan];
      oldCs.txns--;
      oldCs.units -= old.qty;
      oldCs.revenue = roundCents(oldCs.revenue - old.qty * old.price);
      if (oldCs.txns <= 0) delete s.chStats[old.chan];
    }
    takeSaleStock(s, h, newQty);
    s.sold += newQty;
    s.revenue = roundCents(s.revenue + newQty * newPrice);
    const newCs = channelStats(s, newChan);
    newCs.txns++;
    newCs.units += newQty;
    newCs.revenue = roundCents(newCs.revenue + newQty * newPrice);
  }
  h.num = fromWebsite ? old.num : (num || old.num);
  h.chan = newChan; h.qty = newQty; h.price = newPrice;
  if (h.payment) h.payment = correctedPayment(old, newQty, newPrice);
  h.date = date || old.date; h.notes = notes ?? old.notes ?? '';
  h.edited = true;
  // Consignment mirrors are skipped: the matching ledger row is the record that reaches the Sheet.
  if (!h.consignmentLink) {
    // A voided entry has no row in the sheet: remove any match, don't add it again.
    if (h.voided) syncHistoryVoidDeletion(h, true, book);
    else syncHistRowToSheets(h, book, { shipping: false });
  }
}

export {
  addSaleToState,
  correctSale,
  editHistEntry,
  recordGratuity,
  recordOrder,
  writeOrderToLedger,
  voidHistEntry,
  unvoidHistEntry,
  unvoidSale,
  voidSale,
  recordOrderPendingTransfer,
  syncHistoryVoidDeletion,
};

/** The Google Sheet row of a sale already in the history. */
function savedSaleSheetRow(h, book, nativeCur) {
  const totalNative = h.qty * h.price;
  return {
    type: 'order',
    book: book.title,
    date: h.date,
    num: h.num,
    chan: h.chan,
    qty: h.qty,
    price: h.price,
    total: totalNative,
    stockAfter: h.after,
    notes: h.notes || '',
    sheetsId: h.sheetsId || '',
    currency: nativeCur,
    paymentCurrency: normalizeCurrencyCode(h.payment?.currency || nativeCur, 'CAD'),
    paymentAmount: salePayment(h)?.amount ?? totalNative,
    paymentRate: h.payment?.rate ?? '',
    convertedTotal: cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment: salePayment(h) }),
    enteredBy: h.enteredBy || '',
    status: 'OK'
  };
}

/**
 * Upsert one sale's Google Sheet row (and, with `shipping`, the row for the
 * shipping its customer paid), keyed by the row's own sheetsId. Shared by the
 * edit dialog, un-voiding, and website orders the website changed later.
 * `order: false` sends only the shipping row. Consignment mirrors are skipped:
 * their ledger row is the record that reaches the sheet.
 */
export function syncHistRowToSheets(h, book, { order = true, shipping = true } = {}) {
  if (!h || !book || !hasBackend('sheets', sheetsUrl) || h.consignmentLink) return;
  const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  if (order) sendRow(() => savedSaleSheetRow(h, book, nativeCur));
  if (shipping && (Number(h.shippingPaid || 0) || 0) > 0) {
    sendRow(() => shippingPurchaseRowPayload(book, nativeCur, h));
  }
}
