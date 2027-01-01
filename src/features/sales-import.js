// Bringing in sales from a spreadsheet: read the file, settle its dates, show what is new, record it, and take it back if it was wrong.
import { isAuthor } from '../core/session.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { changeBook } from '../actions/change-book.js';
import { addSaleToState, unvoidSale, voidSale } from '../actions/sales-ledger.js';
import { syncBatchToSheets } from '../core/sheet-queue.js';
import { orderRowPayload } from './sheets-bridge.js';
import { calls, exposeToPage } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { csvToObjects } from '../lib/csv.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { ensureXlsx } from '../lib/external-scripts.js';
import { escapeHtml } from '../lib/html.js';
import { classifyImportRows, importBatches, importDateIssues, newImportId, parseImportDate } from '../lib/import-batch.js';
import { mapImportRow, planImportRefunds } from '../lib/import-columns.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { fmtD, getBookCurrencyCode, normalizeCurrencyCode } from '../lib/money.js';
import { storageRead, storageSet } from '../data/device.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

let _importRows = [];

// The rows as read from the file (date still as written), the file's name, and
// how a date like 03/04 is read — the preview re-reads the dates when the owner
// says their file is day-first.
let _importParsed = [];

// Order numbers of sales already in the book that a refund row in the file
// undoes (src/lib/import-columns.js planImportRefunds).
let _importRefundNums = [];
let _importFileName = '';

// How dates like 03/04 are written: remembered on this device, since a shop's
// spreadsheets tend to come from the same place each time.
const IMPORT_DATE_ORDER_KEY = 'lm-import-date-order';
/** @type {'mdy' | 'dmy'} */
let _importDateOrder = storageRead(IMPORT_DATE_ORDER_KEY) === 'dmy' ? 'dmy' : 'mdy';

// The confirm button has nothing to import until a file has been read. The
// hint says what to do instead. The Sheets restore path reuses this pop-up and
// calls this with true, because its own confirm is never empty.
export function setImportReady(ready) {
  const btn = $('import-confirm-btn');
  if (btn) btn.disabled = !ready;
  const hint = $('import-empty-hint');
  if (hint) hint.hidden = ready;
}

export async function handleImportFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = ''; // reset so same file can be re-selected
  // A .csv is plain text we can read ourselves; only Excel files need SheetJS,
  // which is fetched on first use — so a CSV import still works offline.
  const isCsv = /\.csv$/i.test(file.name || '');
  let xlsx = null;
  if (!isCsv) {
    try {
      xlsx = await ensureXlsx();
    } catch {
      showToast('Excel import could not load. Check your connection, or save the file as .csv and try again.', 'err');
      return;
    }
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const book = getBook();
      let rows, sheetName;
      if (isCsv) {
        rows = csvToObjects(e.target.result);
        sheetName = file.name;
      } else {
        const data = new Uint8Array(/** @type {ArrayBuffer} */ (e.target.result));
        const wb = xlsx.read(data, { type: 'array', cellDates: true });

        const SHORT = { 'Un Fantastico Altrove': 'Altrove', 'The Hound': 'Hound', 'Archaeology of Presence': 'Archaeology', 'Sistema_non_autorizzato': 'Sistema', 'As if Nobody is Watching': 'Nobody', 'Collective Photobook': 'Collective' };
        const shortName = SHORT[book.title] || book.title;
        // Try short name first, then full name, then first sheet
        sheetName = wb.SheetNames.find(n => n === shortName + ' — Orders')
          || wb.SheetNames.find(n => n === book.title + ' — Orders')
          || wb.SheetNames.find(n => n.toLowerCase().includes(shortName.toLowerCase()))
          || wb.SheetNames.find(n => n.toLowerCase().includes(book.title.toLowerCase().slice(0, 6)))
          || wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        rows = xlsx.utils.sheet_to_json(ws, { defval: '' });
      }

      if (!rows.length) { showToast('No data found in spreadsheet', 'warn'); return; }

      // Flexible column mapping — handles variations in header names
      // (src/lib/import-columns.js).
      const colMap = mapImportRow;

      const excelSerial = xlsx ? (n) => {
        const d = xlsx.SSF.parse_date_code(n);
        return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null;
      } : null;
      const mapped = rows.map(colMap);
      // A cancelled line is never a sale, and a refund row undoes the sale it
      // refunds instead of being left out (or, written at a minus price,
      // going in as a sale).
      const plan = planImportRefunds(mapped, getState().hist);
      _importParsed = plan.sales.map(r => ({ ...r, excelSerial }));
      _importRefundNums = plan.voidNums;
      const leftOut = [];
      if (plan.cancelled) leftOut.push(`${plan.cancelled} cancelled line${plan.cancelled === 1 ? '' : 's'}`);
      if (plan.unmatched) leftOut.push(`${plan.unmatched} refund${plan.unmatched === 1 ? '' : 's'} with no matching sale, or for only part of one`);
      if (plan.locked) leftOut.push(`${plan.locked} refund${plan.locked === 1 ? '' : 's'} of a sale already paid out to an author or matched to a website order`);
      if (leftOut.length) showToast(`Left out: ${leftOut.join('; ')}.${plan.unmatched || plan.locked ? ' Void those refunded sales in History by hand.' : ''}`, 'warn', 8000);
      _importFileName = String(file.name || sheetName || '');
      readImportDates();

      if (!_importRows.length && !_importRefundNums.length) { showToast('Could not parse any valid rows', 'warn'); return; }

      // Reset modal layout for spreadsheet import
      const modalTitle = $('import-modal-title');
      if (modalTitle) modalTitle.textContent = 'Import order history';
      const warnBox = $('import-warning-box');
      if (warnBox) {
        warnBox.classList.remove('is-danger');
        draw(warnBox, 'These orders are <strong>added</strong> to this book\'s history. Nothing already there is changed. Stock and sales are worked out again.');
      }
      const confirmBtn = $('import-confirm-btn');
      if (confirmBtn) {
        confirmBtn.dataset.action = calls('confirmImport');
        // The Sheets restore preview rewrites this button's label (dropping the
        // count inside it); put the import label back before filling it in.
        confirmBtn.innerHTML = 'Import <span id="import-count">0</span> orders';
      }

      _importSource = `${isCsv ? 'file' : 'sheet'} <em>"${escapeHtml(sheetName)}"</em>`;
      renderImportPreview();
      openM('import');
    } catch (err) {
      showToast('Could not read file: ' + err.message, 'err');
    }
  };
  if (isCsv) reader.readAsText(file);
  else reader.readAsArrayBuffer(file);
}

let _importSource = '';

// Turns the rows as read into rows to import: each date read (and flagged when
// it needed a guess), then blank order numbers given their stable id.
function readImportDates() {
  const todayStr = today();
  _importRows = _importParsed.map(({ rawDate, excelSerial, ...r }) => {
    const { date, issue } = parseImportDate(rawDate, { order: _importDateOrder, todayStr, excelSerial });
    // The blank-number id below must not depend on the day/month choice, or
    // the same file imported twice with different choices adds its rows twice.
    // Month-first is how these were always read, so older imports still match.
    const idDate = issue === 'ambiguous' ? parseImportDate(rawDate, { order: 'mdy', todayStr, excelSerial }).date : date;
    return { ...r, num: r.num, date, idDate, dateIssue: issue, dateWritten: rawDate instanceof Date ? '' : String(rawDate ?? '').trim() };
  });
  // Blank order numbers get a deterministic id (same row content => same id), so
  // re-importing the same file is caught by the duplicate check. Identical rows within
  // one file are told apart by an occurrence counter.
  const seenBlank = {};
  _importRows.forEach(r => {
    if (r.num) return;
    const key = `${r.idDate}|${r.chan}|${r.qty}|${r.price}|${r.notes}`;
    seenBlank[key] = (seenBlank[key] || 0) + 1;
    r.num = `IMP-${r.idDate}-${r.chan}-${r.qty}-${r.price}-${seenBlank[key]}`.replace(/\s+/g, '');
  });
}

export function setImportDateOrder(order) {
  _importDateOrder = order === 'dmy' ? 'dmy' : 'mdy';
  storageSet(IMPORT_DATE_ORDER_KEY, _importDateOrder);
  readImportDates();
  renderImportPreview();
}

const IMPORT_DATE_NOTE = {
  ambiguous: 'Could be day-first or month-first. Read as chosen above.',
  unreadable: 'This date couldn’t be read, so it will go in as today. Fix it in the file and import again.',
  missing: 'No date in the file, so it will go in as today.',
  shortYear: 'The year has only two digits, so check the date was read the right way round.',
};

function renderImportPreview() {
  const book = getBook();
  const issues = importDateIssues(_importRows);
  const notes = [];
  if (issues.ambiguous) {
    notes.push(`<label class="import-date-order">${issues.ambiguous} date${issues.ambiguous === 1 ? '' : 's'} like 03/04 could be read two ways. In this file the
      <select data-on-change="import.dateOrder" aria-label="How dates like 03/04 are written in this file">
        <option value="mdy"${_importDateOrder === 'mdy' ? ' selected' : ''}>month comes first (March 4)</option>
        <option value="dmy"${_importDateOrder === 'dmy' ? ' selected' : ''}>day comes first (3 April)</option>
      </select></label>`);
  }
  if (issues.shortYear) notes.push(`<strong>${issues.shortYear} date${issues.shortYear === 1 ? '' : 's'}</strong> ${issues.shortYear === 1 ? 'has' : 'have'} a two-digit year (like 26-10-01). Check ${issues.shortYear === 1 ? 'it was' : 'they were'} read the right way round below.`);
  const asToday = issues.unreadable + issues.missing;
  if (asToday) notes.push(`<strong>${asToday} date${asToday === 1 ? '' : 's'}</strong> couldn’t be read and will go in as today (marked <em>Check date</em> below). Fix ${asToday === 1 ? 'it' : 'them'} in the file and import again if that’s wrong.`);
  // Rows already in the book are skipped on import: say so before, not after.
  const kinds = classifyImportRows(_importRows, getState().hist);
  const skipped = kinds.inBook + kinds.repeat;
  const skipParts = [];
  if (kinds.inBook) skipParts.push(`${kinds.inBook} ${kinds.inBook === 1 ? 'is' : 'are'} already in this book`);
  if (kinds.repeat) skipParts.push(`${kinds.repeat} ${kinds.repeat === 1 ? 'comes' : 'come'} again further down the file`);
  const skipLine = skipped
    ? (kinds.fresh
      ? ` ${skipParts.join(' and ')}, so ${skipped === 1 ? 'it' : 'they'} will be left out and <strong>${kinds.fresh} new</strong> will be added.`
      : ` All of them are already in this book, so there is nothing new to add.`)
    : '';
  const refunds = _importRefundNums.length;
  const refundLine = refunds
    ? ` <strong>${refunds} refund${refunds === 1 ? '' : 's'}</strong> in the file will void ${refunds === 1 ? 'its sale' : 'their sales'} already in this book (order${refunds === 1 ? '' : 's'} ${escapeHtml(_importRefundNums.join(', '))}).`
    : '';
  draw($('import-summary'), `Found <strong>${_importRows.length} orders</strong> in ${_importSource}.${skipLine}${refundLine} Review below then confirm.`
    + (notes.length ? `<div class="stock-alert warn import-date-notes">${notes.map(n => `<p>${n}</p>`).join('')}</div>` : ''));
  $('import-count').textContent = kinds.fresh;
  setImportReady(kinds.fresh > 0 || refunds > 0);
  draw($('import-preview-body'), _importRows.map(r => `
        <tr${r.status !== 'new' ? ' class="import-row-skip"' : ''}>
          <td class="mono">${escapeHtml(r.num)}</td>
          <td style="font-size:13px;color:var(--os-muted);">${fmtD(r.date)}${r.dateIssue && r.dateWritten ? `<div class="import-date-written">written “${escapeHtml(r.dateWritten)}”</div>` : ''}</td>
          <td>${escapeHtml(r.chan)}</td>
          <td class="r">${r.qty}</td>
          <td class="r">${book.currency}${r.price.toFixed(2)}</td>
          <td class="r" style="font-weight:600;">${book.currency}${(r.qty * r.price).toFixed(2)}</td>
          <td style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(r.notes) || '—'}</td>
          <td>${r.status === 'inBook'
            ? '<span class="pill" style="font-size:12.5px;" title="An order with this number is already in this book, so this row is left out.">Already in book</span>'
            : r.status === 'repeat'
              ? '<span class="pill" style="font-size:12.5px;" title="The same order number comes again further down the file. Only one goes in.">Repeat</span>'
              : r.dateIssue
                ? `<span class="pill amber" style="font-size:12.5px;" title="${escapeHtml(IMPORT_DATE_NOTE[r.dateIssue])}">Check date</span>`
                : '<span class="pill blue" style="font-size:12.5px;">New</span>'}</td>
        </tr>`).join(''));
}

export function confirmImport() {
  if (!_importRows.length && !_importRefundNums.length) return;
  const s = getState(), book = getBook();
  // Every row of this import carries its id, so the whole import can be undone
  // in one step from History (undoImport).
  const importExtra = { importId: newImportId(), importedAt: new Date().toISOString(), importName: _importFileName };
  // A voided row doesn't count: after "Undo this import", the corrected file
  // has to be able to come back in.
  const existingNums = new Set(s.hist.filter(h => !h.voided).map(h => h.num));
  let imported = 0, skipped = 0, refunded = 0;
  const added = [];

  // The whole file goes in, or none of it.
  changeBook(activeBook, 'Sales imported', () => {
    // Refunds first: each voids its sale the way the Void button does, marked
    // with this import so undoing the import brings the sale back.
    _importRefundNums.forEach(num => {
      const rows = s.hist.filter(h => !h.voided && String(h.num) === num);
      if (rows.some(h => h.artistSettlementId || h.webOrderId)) return;
      rows.forEach(h => {
        voidSale(activeBook, h, {
          voidedReason: 'Refunded (spreadsheet import)',
          refundedByImport: importExtra.importId,
          refundedByImportAt: importExtra.importedAt,
          refundedByImportName: importExtra.importName,
        });
        refunded++;
      });
    });

    // Add in reverse so newest ends up at top after unshift
    [..._importRows].reverse().forEach(r => {
      if (existingNums.has(r.num)) { skipped++; return; } // skip duplicates
      existingNums.add(r.num); // also catches repeats inside the same file
      // The shared sale step gives each row an id of its own, so the sheet row
      // can be updated or removed later. These used to arrive with none and were
      // never sent: they only reached the sheet through Sync all data, which
      // appended them again on every press.
      added.push(addSaleToState(s, book, { num: r.num, chan: r.chan, qty: r.qty, price: r.price, notes: r.notes, date: r.date, stamp: false, extra: importExtra }));
      imported++;
    });
  });

  if (added.length) {
    const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
    syncBatchToSheets(added.map(h => orderRowPayload(book, nativeCur, h)), `${book.title} · imported orders`);
  }
  screens.renderHist();
  screens.updateDash();
  closeM('import');
  _importRows = [];
  _importRefundNums = [];
  setImportReady(false);
  const refundNote = refunded ? `, ${refunded} refunded sale${refunded === 1 ? '' : 's'} voided` : '';
  const msg = skipped > 0
    ? `✓ Imported ${imported} orders (${skipped} duplicates skipped${refundNote})`
    : `✓ Imported ${imported} orders${refundNote}`;
  showToast(imported ? `${msg}. You can undo the whole import from the top of History.` : msg, 'ok', 5000);
}

// Undo a whole spreadsheet import: every row it added is voided, the same way
// voiding one sale is (stock and revenue reversed, the Google Sheet row
// removed), so it can still be brought back row by row. Rows already paid out
// in an author settlement are left alone and counted.
export async function undoImport(importId) {
  const bookId = activeBook, s = getState();
  const rows = (s.hist || []).filter(h => h.importId === importId && !h.voided);
  // Sales this import voided as refunded. A file of only refunds adds no rows,
  // and it still has to be undoable.
  const refundedRows = (s.hist || []).filter(h => h.voided && h.refundedByImport === importId);
  if (!rows.length && !refundedRows.length) return;
  // As voiding one sale by hand: a sale paid out in an author settlement, or
  // matched to a website order, stays.
  const isLocked = h => h.artistSettlementId || h.webOrderId;
  const locked = rows.filter(isLocked);
  const undoable = rows.filter(h => !isLocked(h));
  if (rows.length && !undoable.length && !refundedRows.length) { showToast('Every row of this import is in an author settlement or matched to a website order, so it stays.', 'warn', 5000); return; }
  const fileName = (rows[0] && rows[0].importName) || (refundedRows[0] && refundedRows[0].refundedByImportName) || '';
  const name = fileName ? ` from “${fileName}”` : '';
  const parts = [];
  if (undoable.length) parts.push(`${undoable.length} order${undoable.length === 1 ? '' : 's'} will be voided, and their stock and revenue reversed. You can bring any of them back one by one from History.`);
  if (refundedRows.length) parts.push(`${refundedRows.length} sale${refundedRows.length === 1 ? '' : 's'} it marked as refunded will count again.`);
  const ok = await confirmDialog(parts.join(' '), { title: `Undo this import${name}?`, okLabel: 'Undo import', danger: true });
  if (!ok) return;
  changeBook(bookId, 'Import undone', () => {
    undoable.forEach(h => voidSale(bookId, h, { voidedReason: 'Import undone' }));
    // Sales this import voided as refunded count again.
    refundedRows.forEach(h => {
      unvoidSale(bookId, h);
      delete h.refundedByImport;
      delete h.refundedByImportAt;
      delete h.refundedByImportName;
    });
  });
  screens.renderHist();
  screens.updateDash();
  showToast(`Import undone: ${undoable.length} order${undoable.length === 1 ? '' : 's'} voided${refundedRows.length ? `, ${refundedRows.length} refunded sale${refundedRows.length === 1 ? '' : 's'} restored` : ''}${locked.length ? `. ${locked.length} in an author settlement or matched to a website order ${locked.length === 1 ? 'was' : 'were'} kept` : ''}.`, locked.length ? 'warn' : 'ok', 5000);
}

// Hidden for this visit only; comes back the next time the app opens.
let _importNoticeClosed = '';

export function closeImportNotice(importId) { _importNoticeClosed = importId; screens.renderHist(); }

const IMPORT_NOTICE_DAYS = 14;

export function renderImportNotice(s) {
  const host = $('hist-import-notice');
  if (!host) return;
  const batches = isAuthor() ? [] : importBatches(s.hist);
  const last = batches[0] || null;
  const fresh = last && last.at && (Date.now() - Date.parse(last.at)) < IMPORT_NOTICE_DAYS * 864e5;
  const showNotice = fresh && _importNoticeClosed !== last.id;
  // Older imports (and the newest one, once its notice is closed or stale)
  // stay undoable from a folded list, so a bad file found weeks later can
  // still be taken back in one step.
  const past = showNotice ? batches.slice(1) : batches;
  if (!showNotice && !past.length) { host.hidden = true; host.innerHTML = ''; return; }
  const what = b => {
    const bits = [];
    if (b.count || !b.refunds) bits.push(`${b.count} order${b.count === 1 ? '' : 's'}`);
    if (b.refunds) bits.push(`${b.refunds} refund${b.refunds === 1 ? '' : 's'}`);
    return `${bits.join(' and ')}${b.name ? ` from “${escapeHtml(b.name)}”` : ''}`;
  };
  const when = b => (b.at ? fmtD(b.at.slice(0, 10)) : 'an earlier date');
  host.hidden = false;
  draw(host, (showNotice ? `<div class="stock-alert ok hist-import-notice">
      <span>Imported ${what(last)} on ${when(last)}.</span>
      <button type="button" class="btn sm" data-action="import.undo" data-import="${escapeHtml(last.id)}">Undo this import</button>
      <button class="card-x" type="button" data-action="import.closeNotice" data-import="${escapeHtml(last.id)}" aria-label="Close this notice" title="Close until you next open the app">✕</button>
    </div>` : '')
    + (past.length ? `<details class="hist-past-imports">
      <summary>${showNotice ? 'Earlier imports' : 'Past imports'} (${past.length})</summary>
      <ul>${past.map(b => `<li>
        <span>${what(b)}, imported ${when(b)}</span>
        <button type="button" class="btn sm" data-action="import.undo" data-import="${escapeHtml(b.id)}">Undo</button>
      </li>`).join('')}</ul>
    </details>` : ''));
}

/** Let the page's buttons reach this. */
export function startSalesImport() {
  exposeToPage({ handleImportFile, confirmImport, setImportDateOrder, undoImport, closeImportNotice });
}
