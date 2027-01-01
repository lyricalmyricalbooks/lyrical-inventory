// The register: a sale written into the books, and its receipt.
import { changeBook } from '../actions/change-book.js';
import { writeOrderToLedger } from '../actions/sales-ledger.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import { posExtraBooks, saveCatalogWithDeletions } from '../core/catalogue.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { updateHeader } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { startupPreviewActive } from '../core/startup-state.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { appendRegisterLog, compExpense, isCompMethod } from '../lib/fair-mode.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, openM } from '../lib/modal.js';
import { buildPaymentMeta, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { posOversellSummary } from '../lib/pos-stock.js';
import { printReceipt } from '../lib/print-look.js';
import { showToast } from '../lib/toast.js';
import { buildPOSCartRows, posRenderOversellNote, posStockLines } from './pos-cart.js';
import { posFormat } from './pos-money.js';
import { renderPOS } from './pos-page.js';
import { fairHere, isPosOnlyBook, till } from './pos-state.js';

// ── POS cart-to-manual-entry adapter
// Maps a POS cart item into the exact payload shape that recordOrder expects,
// so that POS sales and manual entry sales are written to the ledger identically.
//
// fxRate must be the live rate from paymentCurrency → bookNativeCurrency
// (i.e. the same direction fetchLiveRate uses), matching how manual entry works.
export function _posItemToManualPayload(book, qty, paymentMethod, basePrice, txnCurCode, convertedUnitInTxnCur, nativePerTxnRate, priceNote, saleNum = '') {
  const nativeCurCode = getBookCurrencyCode(book);
  const isFx = txnCurCode !== nativeCurCode;

  // Amount actually paid in the transaction currency (what the customer handed over),
  // in whole cents to match the line shown at the register.
  const foreignTotal = roundCents(qty * convertedUnitInTxnCur);

  const payment = buildPaymentMeta({
    book,
    qty,
    unitPrice: basePrice,          // native-currency unit price (for revenue/ledger)
    fxEnabled: isFx,
    fxCur: txnCurCode,             // what currency was actually paid
    fxAmt: foreignTotal,           // total amount paid in that currency
    fxRate: nativePerTxnRate || 1  // rate: 1 txnCur = N nativeCur  (e.g. 1 CAD = 0.68 EUR)
  });

  // One number per checkout, passed in by the caller, so every book the
  // customer bought in one go shares it — the market-day check groups a
  // checkout's rows by this number to match them to one card payment.
  const num = saleNum || `POS-${Date.now().toString().slice(-6)}`;
  const chan = 'Book Fair';
  const notes = priceNote ? `${paymentMethod} · ${priceNote}` : paymentMethod;
  return { num, chan, qty, price: basePrice, notes, payment };
}

// The device's own copy is still on screen from startup (showStartupPreview).
// A sale recorded on it would be merged in once the latest copy arrives, and
// that merge can bring back an entry another device removed meanwhile. The
// wait is a second or two on any signal the sale could be sent on anyway.
export function figuresReady() {
  if (!startupPreviewActive()) return true;
  showToast('Getting the latest figures — one moment, then try again', 'warn', 3500);
  return false;
}

// Freezes the cart into posPendingSale. Shared by the desktop confirm dialog
// and Fair Mode, which records straight away.
export function posPreparePendingSale() {
  if (!figuresReady()) return false;
  const method = $('pos-payment-method').value;
  const rows = buildPOSCartRows();

  if (rows.length === 0) {
    showToast('Cart is empty', 'warn');
    return false;
  }

  // ⚡ Bolt Optimization: Loop fusion - Combine the `.some()` check and `.reduce()` accumulation into a single imperative loop.
  let hasMissingFx = false;
  let convertedSum = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].convertedLine === null) {
      hasMissingFx = true;
      break;
    }
    convertedSum += rows[i].convertedLine || 0;
  }
  convertedSum = roundCents(convertedSum);

  // A comp is a giveaway: the customer is charged nothing, and the sale is
  // recorded as a gratuity (copies out, no takings) in posConfirmSale.
  const comp = isCompMethod(method);
  const totalCharged = comp
    ? posFormat(0, till.currency)
    : hasMissingFx
      ? rows.map((row) => `${row.sourceCode} ${row.sourceLine.toFixed(2)}`).join(' + ')
      : posFormat(convertedSum, till.currency);

  const timestamp = new Date();
  const localeTs = timestamp.toLocaleString('en-CA');
  till.pending = {
    method,
    comp,
    rows,
    hasMissingFx,
    totalCharged,
    currency: till.currency,
    timestampIso: timestamp.toISOString(),
    timestampLabel: localeTs
  };
  return true;
}

export function posCheckout() {
  if (!posPreparePendingSale()) return;
  // Same label the phone's Charge sheet puts on a sale at a planned fair.
  const fair = fairHere();
  if (fair?.plan) till.pending.method = `${till.pending.method} · ${fair.name}`;
  const { rows, method, totalCharged, timestampLabel: localeTs } = till.pending;

  draw($('pos-confirm-items'), rows.map((row) => {
    const lineDisplay = row.convertedLine === null ? posFormat(row.sourceLine, row.sourceCode) : posFormat(row.convertedLine, till.currency);
    const adj = row.overridden
      ? ` <span style="font-size:12.5px;color:var(--os-ink);">(was ${posFormat(row.listUnit, row.sourceCode)} ea)</span>`
      : '';
    return `<tr><td>${escapeHtml(row.book.title)}${adj}</td><td class="r mono-num">${row.qty}</td><td class="r mono-num">${lineDisplay}</td></tr>`;
  }).join(''));
  // Last gate before the stock actually moves — repeat the shortfall here so a
  // seller who built the cart while talking to a customer still sees it.
  posRenderOversellNote('pos-confirm-oversell', posOversellSummary(posStockLines()));
  $('pos-confirm-payment').textContent = method;
  $('pos-confirm-timestamp').textContent = localeTs;
  $('pos-confirm-total').textContent = totalCharged;
  openM('pos-sale-confirm');
}

// True while a sale is being written. A second tap on Complete Sale — easy on
// a phone at a busy table — must not record the same sale twice.
let _posSaving = false;

export function repaintAfterSale() {
  renderPOS();
  screens.renderHist();
  screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  updateHeader();
}

/**
 * Write one line of a register sale to its book: `row` is a line of
 * buildPOSCartRows(). Also used after a fair for a sale nobody rang up, which
 * brings the fair's own `date`. Returns whether a comp got its marketing expense.
 */
export function recordRegisterLine(row, /** @type {{ method?: any, currency?: string, saleNum?: any, comp?: any, date?: string, fair?: string }} */ { method, currency, saleNum, comp = isCompMethod(method), date, fair = '' }) {
  const { book, qty } = row;
  // basePrice = native-currency unit price (what flows into revenue, ledger, and Sheets)
  const basePrice = comp ? 0 : row.sourceUnit;
  const nativeCurCode = getBookCurrencyCode(book);
  // txnCurCode = the currency the customer actually paid in
  const txnCurCode = (row.convertedUnit === null) ? row.sourceCode : currency;
  const isFx = txnCurCode !== nativeCurCode;
  // convertedUnitInTxnCur = unit price expressed in the txn currency
  const convertedUnitInTxnCur = comp ? 0 : (row.convertedUnit === null) ? row.sourceUnit : row.convertedUnit;

  // nativePerTxnRate: how many native units = 1 txn-currency unit.
  // Must match the direction fetchLiveRate(txnCur, nativeCur) returns,
  // which is exactly what _fxRateCache[`${txnCurCode}_${nativeCurCode}`] holds.
  let nativePerTxnRate = 1;
  if (isFx) {
    const cacheKey = `${txnCurCode}_${nativeCurCode}`;
    if (_fxRateCache[cacheKey]) {
      nativePerTxnRate = _fxRateCache[cacheKey];
    } else {
      // Derive from CAD-pivot posExchangeRates as fallback:
      // (txnCur → CAD) / (nativeCur → CAD)  = txnCur → nativeCur
      // Used for this sale only: it is an estimate (possibly the offline
      // seed rates), so it must not go into the app-wide cache that
      // fetchLiveRate and the Tax Centre trust as a live rate.
      const txnToCAD = till.rates[txnCurCode] || 1;
      const nativeToCAD = till.rates[nativeCurCode] || 1;
      nativePerTxnRate = txnToCAD / nativeToCAD;
    }
  }

  // Record a price adjustment (custom price / discount) in the ledger note.
  const priceNote = row.sourceUnit !== row.listUnit
    ? `Price ${posFormat(row.listUnit, row.sourceCode)}→${posFormat(row.sourceUnit, row.sourceCode)}`
    : null;

  const { num, chan, notes, payment } = _posItemToManualPayload(
    book, qty, method,
    basePrice, txnCurCode, convertedUnitInTxnCur, nativePerTxnRate, priceNote, saleNum
  );

  // The same step a sale typed in by hand goes through. The register redraws
  // once, after the last book.
  // A comp keeps the Book Fair channel so the register's Today list,
  // Void and Undo still find it, but is flagged a gratuity so it is
  // never counted as a sale or as income.
  const extra = comp ? { gratuity: true, gratSource: isAuthor() ? 'author' : 'publisher' } : undefined;
  return changeBook(book.id, comp ? 'Register comp recorded' : 'Register sale recorded', (s) => {
    writeOrderToLedger(book.id, { num, chan, qty, price: basePrice, notes, payment, enteredBy: isAuthor() ? 'Artist' : 'Publisher', date, extra });
    // A comp is a marketing expense, at what the copies cost to print.
    const expense = comp && compExpense(book, { qty, date: date || today(), num, fair });
    if (!expense) return false;
    s.expenses.unshift(expense);
    return true;
  }).result;
}

export async function posConfirmSale() {
  if (_posSaving || !till.pending) return;
  _posSaving = true;
  // Taken now and cleared at once, so nothing that happens while this sale is
  // being written can pick the same cart up again.
  const sale = till.pending;
  till.pending = null;
  const saleNum = `POS-${Date.now().toString().slice(-6)}`;
  // A comp (giveaway) is a gratuity, not a sale: stock goes down, nothing is
  // earned. Read from the method too, for a sale frozen before `comp` existed.
  const comp = !!sale.comp || isCompMethod(sale.method);
  const posOnlyRows = [];
  const recordedBooks = [];
  let recorded = 0;
  const failed = [];
  let compExpensed = 0;
  const compUncosted = [];

  try {
    // Catalogue books first, and before anything touches the network: the sale
    // is written to this device (and queued for the cloud) the moment it is
    // confirmed. It used to wait for a full catalogue reload, which on a
    // one-bar fair connection could hold a sale for as long as the signal took
    // to answer — or forever.
    for (const row of sale.rows) {
      const book = row.book;

      // POS-only books never touch the catalog ledger; their tally is kept on
      // the book itself and saved with the catalogue below.
      if (isPosOnlyBook(book.id) && posExtraBooks[book.id]) {
        posOnlyRows.push(row);
        continue;
      }

      try {
        const costed = recordRegisterLine(row, { method: sale.method, currency: sale.currency, saleNum, comp, fair: fairHere()?.name || '' });
        if (comp && costed) compExpensed++;
        else if (comp) compUncosted.push(book.title);
        recordedBooks.push(book.id);
        recorded++;
      } catch (error) {
        // One book failing must not take the rest of the customer's books
        // down with it, and must never be silent.
        console.error('POS: could not record a line', book?.title, error);
        failed.push(book?.title || 'a book');
      }
    }
  } finally {
    _posSaving = false;
  }

  // What Fair Mode's Undo may reverse, and nothing older.
  const lastSale = {
    saleNum,
    bookIds: recordedBooks,
    // A comp adds nothing to a POS-only book's sold count or takings, so
    // there is nothing for Undo to take back either.
    posOnly: comp ? [] : posOnlyRows.map((row) => ({ id: row.book.id, qty: row.qty, unit: row.sourceUnit })),
    at: Date.now(),
    tail: null,
    tallied: false,
  };
  till.lastSale = lastSale;

  closeM('pos-sale-confirm');
  till.cart = {};
  till.prices = {};
  repaintAfterSale();
  if (failed.length) {
    showToast(`⚠ Sale recorded, but ${failed.join(', ')} could not be saved — add ${failed.length === 1 ? 'it' : 'them'} by hand`, 'err', 8000);
  } else {
    showToast(!comp ? '✓ Sale complete'
      : compUncosted.length
        ? `✓ Comp recorded. No marketing expense for ${compUncosted.join(', ')}: add its print cost and print run to value it`
        : (compExpensed ? '✓ Comp recorded as a marketing expense' : '✓ Comp recorded'), 'ok', compUncosted.length ? 6000 : undefined);
  }

  // POS-only books: their running tally lives in the shared catalogue, so the
  // latest copy is fetched first to avoid overwriting another device's count —
  // but only for as long as the signal allows. Their sale is not in the ledger
  // either way, so nothing above ever waits on this.
  if (posOnlyRows.length && !comp) {
    let doneTail;
    lastSale.tail = new Promise((resolve) => { doneTail = resolve; });
    try {
      await Promise.race([syncCatalog(), new Promise(resolve => setTimeout(resolve, 6000))]);
    } catch (_) { /* offline — count on what this device has */ }
    for (const row of posOnlyRows) {
      const pb = posExtraBooks[row.book.id];
      if (!pb) continue;
      pb.sold = (pb.sold || 0) + row.qty;
      pb.revenue = roundCents((pb.revenue || 0) + row.qty * row.sourceUnit);
      pb.lastSold = today();
      // What the customer handed over, in the currency they paid, so Today's
      // totals match the card reader for guest titles too.
      const paidInSale = row.convertedLine !== null && row.convertedLine !== undefined;
      pb.registerLog = appendRegisterLog(pb.registerLog, {
        num: saleNum,
        date: today(),
        at: lastSale.at,
        qty: row.qty,
        unit: row.sourceUnit,
        amount: paidInSale ? row.convertedLine : row.sourceLine,
        cur: paidInSale ? sale.currency : row.sourceCode,
        method: sale.method || '',
      });
    }
    lastSale.tallied = true;
    // The tally is on this device now, which is all Undo needs; the cloud
    // save below may hang on a dropped connection and must not hold Undo.
    doneTail();
    try { await saveCatalogWithDeletions(); } catch (e) { console.warn('POS-only tally save failed', e); }
    renderPOS();
  }
  return recorded;
}

export function posPrintReceipt() {
  if (!till.pending) return;
  const win = window.open('', '_blank', 'width=420,height=600');
  if (!win) return;
  win.document.write(printReceipt({
    when: till.pending.timestampLabel, payment: till.pending.method, total: till.pending.totalCharged,
    lines: till.pending.rows.map((row) => ({
      title: row.book.title, qty: row.qty,
      amount: row.convertedLine === null ? posFormat(row.sourceLine, row.sourceCode) : posFormat(row.convertedLine, till.pending.currency),
    })),
  }));
  win.document.close();
  win.focus();
  win.print();
}
