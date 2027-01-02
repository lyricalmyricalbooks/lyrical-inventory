// Putting a book's records back from the Google Sheet, and clearing a book. A safety copy is saved first.
import { askScript } from '../data/sheet-script.js';
import { saveState } from '../core/book-saves.js';
import { lastSavedHashes } from '../core/cloud-copy.js';
import { renderAll } from '../core/navigation.js';
import { recomputeAfters } from '../core/recompute.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { BOOKS, activeBook, defaultState, getBook, states } from '../core/store.js';
import { createSystemBackup, loadSystemBackups } from './backups.js';
import { setImportReady } from './sales-import.js';
import { calls, exposeToPage } from '../lib/actions.js';
import { sheetDay, today } from '../lib/calendar-day.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { reconcileConsignmentMirrors } from '../lib/consignment.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { deriveOnHand, recalculateBookStatsFromHistory } from '../lib/inventory.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { fmtD, getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { restoredSale } from '../lib/restored-sale.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

/** A copy of everything, made before something that can not be put back by hand. True once it is safely online. */
export async function saveSafetyCopy() {
  await loadSystemBackups();
  return (await createSystemBackup('manual')) === true;
}

/** Empty one book's records, for the helper: its card asked already, and a copy is made first. */
export async function emptyBookRecords(bookId) {
  states[bookId] = defaultState(BOOKS[bookId]); lastSavedHashes[bookId] = '';
  renderAll();
  await saveState(bookId);
  return true;
}

export async function resetBookData() {
  const book = getBook();
  if (!(await confirmDialog(`Every order, invoice, bookshop record and cost of "${book.title}" is erased from the app. Your Google Sheet backup stays.`, { title: 'Erase its records?', okLabel: 'Erase the records', danger: true }))) return;
  if (!(await confirmDialog('You can\'t undo this in the app.', { title: 'Erase them for good?', okLabel: 'Erase for good', danger: true }))) return;
  emptyBookRecords(activeBook); showToast('✓ Records erased. Your Google Sheet backup is untouched.', 'warn', 4000);
}

let _sheetsRestoreData = null;

// Row types a restore from the sheet rebuilds; 'shipping' rows are the postage
// paid on an order and are folded back into it.
const SHEET_RESTORE_TYPES = new Set(['order', 'consignment', 'shipping']);

export function parseAndValidateDate(rawDate) {
  if (!rawDate) return today();
  // A Sheet date cell is midnight in the sheet's time zone, sent as UTC text;
  // sheetDay reads the day it names (cutting at "T" lost a day east of UTC).
  return sheetDay(rawDate instanceof Date ? rawDate : String(rawDate).trim()) || today();
}

/** What the Google Sheet holds for one book. */
async function readBookFromSheet(book) {
  let data;
  if (isCloudRoute('sheets')) {
    data = await callCloud('sheets', 'getbookdata', { book: book.title });
  } else {
    data = await askScript(sheetsUrl, 'getBookData', { book: book.title });
  }
  if (!data) throw new Error('Invalid JSON response from Google Sheets');
  return data;
}

// A restore rebuilds sales and consignment, with the postage customers paid on
// their orders. Expense and artist-payment rows also live on the book's tab
// now; they are not part of what this rebuilds (the book's expenses and payouts
// stay as they are), so they are left out of the count and preview.
const sheetRestoreRows = (data) => (data.rows || []).filter(r => SHEET_RESTORE_TYPES.has(String(r.Type || '').trim().toLowerCase()));

/** The rows a restore of one book would use, for the helper. Throws when the sheet can not be read. */
export async function sheetRowsOf(bookId) {
  const data = await readBookFromSheet(BOOKS[bookId]);
  if (data.error || !data.rows) throw new Error(data.error || 'The sheet script is too old');
  return sheetRestoreRows(data);
}

export async function restoreBookDataFromSheets() {
  if (!hasBackend('sheets', sheetsUrl)) {
    showToast('Connect Google Sheets first in the Sheets tab.', 'warn');
    return;
  }
  const book = getBook();

  const syncBtn = $('d-restore-sheets-btn');
  let originalBtnHtml = '';
  if (syncBtn) {
    originalBtnHtml = syncBtn.innerHTML;
    syncBtn.disabled = true;
    syncBtn.innerHTML = '<span class="spinner"></span>Syncing…';
  }

  showToast('Fetching data from Google Sheets...', 'ok', 10000);
  try {
    const data = await readBookFromSheet(book);
    if (data.service && !data.rows) {
      if (syncBtn) { syncBtn.disabled = false; syncBtn.innerHTML = originalBtnHtml; }
      await confirmDialog(
        'To restore data directly from Google Sheets in legacy script mode, update your deployed script first.\n\n' +
        '1. Open Settings › Google Sheet.\n' +
        '2. Expand Legacy Apps Script setup & code and copy the latest script.\n' +
        '3. Create a NEW deployment in Google Sheets.\n' +
        '4. Paste the new Web App URL there and try again.',
        { title: 'Legacy script update required', okLabel: 'Got it', notice: true }
      );
      return;
    }
    if (data.error) {
      throw new Error(data.error);
    }

    const rows = sheetRestoreRows(data);
    const postageRows = rows.filter(r => String(r.Type).trim().toLowerCase() === 'shipping');
    const recordRows = rows.filter(r => String(r.Type).trim().toLowerCase() !== 'shipping');
    if (!recordRows.length) {
      showToast('No records found in Google Sheet for this book', 'warn');
      if (syncBtn) { syncBtn.disabled = false; syncBtn.innerHTML = originalBtnHtml; }
      return;
    }

    // Save parsed data globally for the confirm call
    _sheetsRestoreData = { book, rows };

    // Detect duplicate event IDs inside the spreadsheet rows
    const seenIds = new Set();
    const duplicateIds = new Set();
    recordRows.forEach(r => {
      const id = r._eventId || r['Event/Num'];
      if (id && id !== '—') {
        if (seenIds.has(id)) {
          duplicateIds.add(id);
        } else {
          seenIds.add(id);
        }
      }
    });

    // Update Modal Elements for Sheets Restore Preview
    const modalTitle = $('import-modal-title');
    if (modalTitle) modalTitle.textContent = `Restore "${book.title}" from Google Sheets`;

    const summary = $('import-summary');
    if (summary) {
      const postageNote = postageRows.length ? `, plus the postage customers paid on ${postageRows.length} order${postageRows.length === 1 ? '' : 's'}` : '';
      let summaryText = `Found <strong>${recordRows.length} records</strong> (sales and consignment events${postageNote}) in sheet — review below then confirm.`;
      if (duplicateIds.size > 0) {
        summaryText += `<br><span style="color:var(--os-text-warn);font-weight:600;">⚠ Note: ${duplicateIds.size} duplicate event/order IDs detected in the spreadsheet (marked below). Only the last entry for each ID will be imported.</span>`;
      }
      draw(summary, summaryText);
    }

    const warnBox = $('import-warning-box');
    if (warnBox) {
      warnBox.classList.add('is-danger');
      draw(warnBox, '<strong>This replaces everything recorded for this book</strong>: its sales, history and shop records become what is in the Google Sheet.');
    }

    const confirmBtn = $('import-confirm-btn');
    if (confirmBtn) {
      confirmBtn.dataset.action = calls('confirmRestoreBookDataFromSheets');
      confirmBtn.innerHTML = `Restore ${recordRows.length} record${recordRows.length === 1 ? '' : 's'}`;
    }
    setImportReady(true);

    // Build preview table rows
    draw($('import-preview-body'), recordRows.map(r => {
      const type = r.Type || 'order';
      const eventNum = r['Event/Num'] || '—';
      const date = parseAndValidateDate(r.Date);
      const chan = r['Store/Chan'] || '—';
      const qty = parseInt(r.Qty) || 0;
      const price = parseFloat(r['Price/Rate']) || 0;
      const total = parseFloat(r['Total/Amount']) || 0;
      const notes = r.Notes || '—';
      const status = r.Status || 'OK';

      const isDuplicate = duplicateIds.has(r._eventId || r['Event/Num']);

      let badge = type === 'order'
        ? '<span class="pill green" style="font-size:12.5px;">Direct</span>'
        : `<span class="pill ${status === 'pending' ? 'amber' : 'blue'}" style="font-size:12.5px;">Consign: ${escapeHtml(r['Event/Num'])}</span>`;

      if (isDuplicate) {
        badge += ' <span class="pill red" style="font-size:12.5px;margin-left:4px;" title="Duplicate record found in the sheet. Only the last occurrence will be kept.">⚠️ Duplicate</span>';
      }

      return `
        <tr style="${isDuplicate ? 'background:rgba(255,107,107,0.05);' : ''}">
          <td class="mono">${escapeHtml(eventNum)}</td>
          <td style="font-size:13px;color:var(--os-muted);">${fmtD(date)}</td>
          <td>${escapeHtml(chan)}</td>
          <td class="r">${qty}</td>
          <td class="r">${book.currency}${price.toFixed(2)}</td>
          <td class="r" style="font-weight:600;">${book.currency}${total.toFixed(2)}</td>
          <td style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(notes)}</td>
          <td>${badge}</td>
        </tr>`;
    }).join(''));

    openM('import');
  } catch (err) {
    console.error('Sheets restore failed:', err);
    showToast('Restore failed: ' + err.message, 'err');
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.innerHTML = originalBtnHtml;
    }
  }
}

export async function confirmRestoreBookDataFromSheets() {
  if (!_sheetsRestoreData || !_sheetsRestoreData.rows) return;
  const { book, rows } = _sheetsRestoreData;

  showToast('Restoring database...', 'ok', 10000);
  try {
    const { sales, moves } = await rebuildBookFromSheet(book, activeBook, rows);
    closeM('import');

    showToast(`✓ Restored ${sales} sales and ${moves} consignment events from Google Sheets!`);
    _sheetsRestoreData = null;
  } catch (err) {
    console.error('Sheets restore confirmation failed:', err);
    showToast('Restore failed: ' + err.message, 'err');
  }
}

/** Replace a book's sales and shop records with what its tab on the Google Sheet says. */
export async function rebuildBookFromSheet(book, bookId, rows) {
  const s = states[bookId];
  {
    // Keep existing stores metadata (contact info, etc.) but reset counters
    const existingStores = [...(s.stores || [])];
    existingStores.forEach(st => {
      st.sent = 0;
      st.sold = 0;
      st.returned = 0;
      st.outstanding = 0;
      st.amountOwed = 0;
    });

    const newHist = [];
    const newLedger = [];
    const newStores = [...existingStores];
    const newDoneIds = [];

    // Helper to find or create a store by name
    function getOrCreateStore(storeName, rowRate) {
      let st = newStores.find(x => x.name.toLowerCase() === storeName.toLowerCase());
      if (!st) {
        st = {
          id: Date.now() + Math.floor(Math.random() * 1000000),
          name: storeName,
          contact: '', email: '', phone: '', address: '', city: '', region: '', postal: '', country: '', website: '', terms: '',
          rate: parseFloat(rowRate) || 40,
          notes: '',
          sent: 0,
          sold: 0,
          returned: 0,
          outstanding: 0,
          amountOwed: 0
        };
        newStores.push(st);
      }
      return st;
    }

    const postageRows = [];
    const newTransfers = [];
    const settledIds = new Set();
    const savedBySheetsId = new Map((s.hist || []).filter(h => h.sheetsId && !h.consignmentLink).map(h => [h.sheetsId, h]));

    // De-duplicate sheet rows: process in reverse and keep only the last write for each event ID
    const deduplicatedRows = [];
    const seenIds = new Set();
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      const id = row._eventId || row['Event/Num'];
      if (id && id !== '—') {
        if (seenIds.has(id)) {
          continue; // skip older occurrence
        }
        seenIds.add(id);
      }
      deduplicatedRows.unshift(row);
    }

    // Process sheet rows (they are in chronological order)
    deduplicatedRows.forEach((row, index) => {
      const sheetsId = row._eventId || '';
      const date = parseAndValidateDate(row.Date);
      const type = row.Type;
      const qty = parseInt(row.Qty) || 0;
      const notes = row.Notes || '';
      const status = row.Status || 'OK';
      const invoiceNum = row.Invoice || '';

      if (sheetsId) {
        newDoneIds.push(sheetsId);
      }

      restoreStoreRow({ book, s, newHist, newLedger, getOrCreateStore, postageRows, newTransfers, settledIds, savedBySheetsId, row, index, sheetsId, date, type, qty, notes, status, invoiceNum });
    });

    // Postage rows carry their order's id with "-shipping" on the end (or, for
    // an order that had no id, its order number).
    // Index the direct orders once rather than rescanning the whole restored
    // history for every postage row (two passes each), which grew with
    // orders × postage rows. First match wins, as Array#find did; the loop only
    // sets shippingPaid, so the keys never change under it.
    const ordersBySheetsId = new Map();
    const ordersByNum = new Map();
    for (const h of newHist) {
      if (h.consignmentLink) continue;
      if (!ordersBySheetsId.has(h.sheetsId)) ordersBySheetsId.set(h.sheetsId, h);
      if (!ordersByNum.has(h.num)) ordersByNum.set(h.num, h);
    }
    postageRows.forEach(row => {
      const paid = roundCents(parseFloat(row['Total/Amount']) || 0);
      if (!(paid > 0)) return;
      const orderId = String(row._eventId || '').replace(/-shipping$/, '');
      const order = (orderId && ordersBySheetsId.get(orderId))
        || (row['Event/Num'] && ordersByNum.get(row['Event/Num']));
      if (order) order.shippingPaid = paid;
    });

    // Link ledger entries to existing invoices if matching invoice number is found
    newLedger.forEach(e => {
      if (e.type === 'Sale' && e.invoiceNum) {
        const inv = (s.invoices || []).find(i => String(i.num).toLowerCase() === String(e.invoiceNum).toLowerCase());
        if (inv) {
          e.invoiceId = inv.id;
        }
      }
    });

    s.hist = newHist;
    s.artistTransfers = [...(s.artistTransfers || []).filter(t => !settledIds.has(t.sheetsId)), ...newTransfers];
    s.ledger = newLedger;
    s.stores = newStores;
    s.doneIds = newDoneIds;

    // Recalculate book units sold and revenue from the imported history
    recalculateBookStatsFromHistory(s);

    // Recalculate store amountOwed
    newStores.forEach(st => {
      st.amountOwed = 0;
    });
    newLedger.forEach(e => {
      if (e.voided || e.type !== 'Sale' || !e.storeId) return;
      const st = newStores.find(x => x.id === e.storeId);
      if (st && e.status === 'pending') {
        st.amountOwed = roundCents(st.amountOwed + (e.amountDue || 0));
      }
    });

    s.stock = deriveOnHand(s, book);
    recomputeAfters(s, book);
    reconcileConsignmentMirrors(s);

    await saveState(bookId);
    renderAll();
    screens.updateDash();
    return { sales: newHist.filter(h => !h.consignmentLink).length, moves: newLedger.length };
  }
}

/** Puts one row about a store back into the book. */
function restoreStoreRow({ book, s, newHist, newLedger, getOrCreateStore, postageRows, newTransfers, settledIds, savedBySheetsId, row, index, sheetsId, date, type, qty, notes, status, invoiceNum }) {
  if (type === 'shipping') {
    // The postage a customer paid belongs on its order, not as a sale of
    // its own. Matched up once every order has been rebuilt, below. It used
    // to be dropped, so a restored website order lost its shipping and the
    // next rebuild of the sheet deleted the postage row.
    postageRows.push(row);
  } else if (type === 'order') {
    const num = row['Event/Num'] || 'IMP-' + Date.now();
    const chan = row['Store/Chan'] || 'Website';
    const price = parseFloat(row['Price/Rate']) || 0;

    let payment = null;
    const nativeCur = getBookCurrencyCode(book);
    const rowCur = normalizeCurrencyCode(row.Currency || nativeCur, 'CAD');
    if (rowCur !== nativeCur) {
      const totalAmount = parseFloat(row['Total/Amount']) || (qty * price);
      const cadEquiv = parseFloat(row['CAD Equivalent']) || totalAmount;
      payment = {
        currency: rowCur,
        amount: totalAmount,
        rate: totalAmount > 0 ? (cadEquiv / totalAmount) : null,
        convertedTotal: cadEquiv
      };
    } else {
      payment = {
        currency: nativeCur,
        amount: qty * price,
        rate: null,
        convertedTotal: qty * price
      };
    }

    const sale = restoredSale({ num, chan, qty, price, after: 0, notes, date, payment, enteredBy: 'Publisher', sheetsId }, savedBySheetsId.get(sheetsId));
    newHist.unshift(sale);
    if (!sale.artistPending && sheetsId) settledIds.add(sheetsId);
    // Money the artist still holds needs its line in the waiting list, or it could never be marked received.
    if (sale.artistPending && !(s.artistTransfers || []).some(t => t.sheetsId === sheetsId)) {
      newTransfers.push({ id: Date.now() + index, num, chan, qty, price: sale.price, total: roundCents(qty * sale.price), notes: sale.notes, date, payment: sale.payment, sheetsId });
    }
  } else if (type === 'consignment' && row['Event/Num'] === 'Inventory Disposal') {
    // Copies written off never sat at a store: restoring one used to create
    // a store with no name to hang it on.
    newLedger.push({
      id: Date.now() + index,
      type: 'Inventory Disposal',
      date,
      qty,
      reason: '',
      notes,
      status: status || 'written off',
      sheetsId
    });
  } else if (type === 'consignment') {
    const event = row['Event/Num']; // 'Shipment', 'Sale', 'Return'
    const storeName = row['Store/Chan'];
    const rate = parseFloat(row['Price/Rate']) || 0;
    const amountDue = parseFloat(row['Total/Amount']) || 0;
    const st = getOrCreateStore(storeName, rate);

    const ledgerId = Date.now() + index;

    newLedger.push({
      id: ledgerId,
      storeId: st.id,
      storeName: st.name,
      type: event,
      date,
      qty,
      rate,
      amountDue,
      paid: (event === 'Sale') ? (status === 'pending' ? 'pending' : 'paid') : 'n/a',
      notes,
      status,
      sheetsId,
      invoiceNum
    });

    if (event === 'Sale') {
      newHist.unshift({
        num: 'CS-' + ledgerId,
        chan: 'Consignment',
        qty,
        price: qty > 0 ? (amountDue / qty) : 0,
        after: 0,
        notes: st.name,
        date,
        sheetsId,
        consignmentLink: true,
        invoiceNum
      });
    }
  }
}

/** Let the page's buttons reach this. */
export function startSheetRestore() {
  exposeToPage({ confirmRestoreBookDataFromSheets, restoreBookDataFromSheets, resetBookData });
}
