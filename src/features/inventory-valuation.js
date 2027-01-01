// Inventory valuation — the publisher's stock-asset report (cost basis and
// retail value of every unsold copy, on hand and out on consignment), its CSV
// and printable versions, and the inventory adjustment form that records a
// write-off or a section 10 write-down against the Tax Centre.
//
// Lifted out of src/main.js as one unit, verbatim. Everything it needs from the
// app is imported explicitly below. main.js and this module import from each
// other; that cycle is fine because nothing here runs at module-evaluation
// time — the only top-level statement besides function declarations is the
// adjustment form's mode, a plain string — and every export is called later,
// from a click handler or from main.js after start-up.
//
// eslint's no-undef (an error, checked in CI) is what keeps the import list
// honest: an identifier that isn't imported fails the build rather than
// throwing at click time.
import { BOOKS, BOOK_LIST, states, activeBook, defaultState } from '../core/store.js';
import { posCadRate } from './pos.js';
import { makeEventId } from '../core/sheet-queue.js';
import { coverHtml } from './bento.js';
import { draw } from '../lib/draw.js';
import { closeM, openM } from '../lib/modal.js';
import { fmtPaperD } from '../lib/dates.js';
import { escapeHtml } from '../lib/html.js';
import { csvCell } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { printPage, printTiles } from '../lib/print-look.js';
import { getBookCurrencyCode, getSym, roundCents } from '../lib/money.js';
import { deriveStockBreakdown, recordInventoryDisposal, stockAfterDisposal } from '../lib/inventory.js';
import { createInventoryDisposalExpense, createSection10Adjustment, inventoryAdjustmentCsvRows } from '../lib/inventory-adjustment.js';
import { unitCostOf } from '../lib/stock-count.js';
import { consignmentSyncPayload } from '../lib/consignment.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { isTestBook } from '../lib/test-book.js';
import { changeBook, sendRow } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { cloud } from '../data/cloud.js';

function calculateInventoryValuationData() {
  const items = [];
  const totals = {
    totalTitles: 0,
    totalPrintRun: 0,
    totalStockOnHand: 0,
    totalStockConsigned: 0,
    totalUnsoldUnits: 0,
    totalSoldUnits: 0,
    totalOnHandCostCAD: 0,
    totalConsignedCostCAD: 0,
    totalAssetValueCostCAD: 0,
    totalOnHandRetailCAD: 0,
    totalConsignedRetailCAD: 0,
    totalAssetValueRetailCAD: 0,
    totalPotentialGrossProfitCAD: 0,
    weightedAvgMarginPct: 0
  };

  let totalMarginSum = 0;
  let marginCount = 0;

  BOOK_LIST.forEach(book => {
    if (isTestBook(book)) return;

    const s = states[book.id] || defaultState(book);

    const stockOnHand = Math.max(0, parseInt(s.stock, 10) || 0);

    // Read real-time consignment balances from s.stores (outstanding copies)
    const storesList = Array.isArray(s.stores) ? s.stores : [];
    const valueOfBookResult = valueOfBook({ totalMarginSum, marginCount, book, s, stockOnHand, storesList });
    const { storeBreakdown, stockConsigned, totalUnsold, publisherStockOnHand, totalSold, printRun, compsDamaged, cur, fxRate, fxMissing, listPrice, unitCost, unitMargin, unitMarginPct, onHandCostNative, consignedCostNative, totalCostNative, onHandRetailNative, consignedRetailNative, totalRetailNative, onHandCostCAD, consignedCostCAD, totalCostCAD, onHandRetailCAD, consignedRetailCAD, totalRetailCAD, potentialGrossProfitCAD } = valueOfBookResult;
    ({ totalMarginSum, marginCount } = valueOfBookResult);

    addToTotals({ items, totals, book, stockOnHand, storeBreakdown, stockConsigned, totalUnsold, publisherStockOnHand, totalSold, printRun, compsDamaged, cur, fxRate, fxMissing, listPrice, unitCost, unitMargin, unitMarginPct, onHandCostNative, consignedCostNative, totalCostNative, onHandRetailNative, consignedRetailNative, totalRetailNative, onHandCostCAD, consignedCostCAD, totalCostCAD, onHandRetailCAD, consignedRetailCAD, totalRetailCAD, potentialGrossProfitCAD });
  });

  totals.weightedAvgMarginPct = marginCount > 0 ? (totalMarginSum / marginCount) : 0;

  return { items, totals };
}

/** One book's copies, and what they are worth. */
function valueOfBook({ totalMarginSum, marginCount, book, s, stockOnHand, storesList }) {
  const storeBreakdown = storesList
    .map(st => ({
      storeName: st.name || st.storeName || st.store || 'Partner Store',
      onHand: Math.max(0, parseInt(st.outstanding || (st.qty != null && st.sold != null ? Number(st.qty) - Number(st.sold) : 0), 10))
    }))
    .filter(x => x.onHand > 0);

  // ⚡ Bolt: Imperative loops instead of .reduce() avoid array allocations in rendering functions
let stockConsigned = 0;
  for (const st of storeBreakdown) {
    stockConsigned += st.onHand;
  }

  const totalUnsold = stockOnHand + stockConsigned;
  const publisherStockOnHand = deriveStockBreakdown(s, book).publisherOnHand;

  // ⚡ Bolt: Imperative loops instead of .reduce() avoid array allocations in rendering functions
let totalSold = 0;
  if (s.hist) {
    for (const h of s.hist) {
      // Consignment sales are mirrored here and counted via the stores below; voided and gratuity rows are not sales.
      if (h.consignmentLink || h.voided || h.gratuity) continue;
      totalSold += (parseInt(h.qty, 10) || 0);
    }
  }
  for (const l of storesList) {
    totalSold += (parseInt(l.sold, 10) || 0);
  }

  const printRun = parseInt(book.maxPrint || book.totalPrinted || 0, 10) || (totalUnsold + totalSold);
  const compsDamaged = Math.max(0, printRun - totalUnsold - totalSold);

  const cur = getBookCurrencyCode(book);
  const isCAD = cur === 'CAD';
  // A live rate when one has been fetched, else the register's saved (or
  // seed) rate. Counting euros as dollars one-for-one overstated nothing
  // visibly and booked write-offs at 1.0000. A currency with no rate at all
  // is left out of the CAD totals and can't be written off until it has one.
  const fxRate = isCAD ? 1 : (_fxRateCache[`${cur}_CAD`] || posCadRate(cur) || 0);
  const fxMissing = !isCAD && !fxRate;

  const listPrice = parseFloat(book.listPrice || 0);
  const unitCost = unitCostOf(book, printRun).cost;

  const unitMargin = Math.max(0, listPrice - unitCost);
  const unitMarginPct = listPrice > 0 ? (unitMargin / listPrice) * 100 : 0;

  if (listPrice > 0) {
    totalMarginSum += unitMarginPct * totalUnsold;
    marginCount += totalUnsold;
  }

  const onHandCostNative = stockOnHand * unitCost;
  const consignedCostNative = stockConsigned * unitCost;
  const totalCostNative = totalUnsold * unitCost;

  const onHandRetailNative = stockOnHand * listPrice;
  const consignedRetailNative = stockConsigned * listPrice;
  const totalRetailNative = totalUnsold * listPrice;

  const onHandCostCAD = onHandCostNative * fxRate;
  const consignedCostCAD = consignedCostNative * fxRate;
  const totalCostCAD = totalCostNative * fxRate;

  const onHandRetailCAD = onHandRetailNative * fxRate;
  const consignedRetailCAD = consignedRetailNative * fxRate;
  const totalRetailCAD = totalRetailNative * fxRate;

  const potentialGrossProfitCAD = totalRetailCAD - totalCostCAD;
  return { storeBreakdown, stockConsigned, totalUnsold, publisherStockOnHand, totalSold, printRun, compsDamaged, cur, fxRate, fxMissing, listPrice, unitCost, unitMargin, unitMarginPct, onHandCostNative, consignedCostNative, totalCostNative, onHandRetailNative, consignedRetailNative, totalRetailNative, onHandCostCAD, consignedCostCAD, totalCostCAD, onHandRetailCAD, consignedRetailCAD, totalRetailCAD, potentialGrossProfitCAD, totalMarginSum, marginCount };
}

/** Adds one book to the totals. */
function addToTotals({ items, totals, book, stockOnHand, storeBreakdown, stockConsigned, totalUnsold, publisherStockOnHand, totalSold, printRun, compsDamaged, cur, fxRate, fxMissing, listPrice, unitCost, unitMargin, unitMarginPct, onHandCostNative, consignedCostNative, totalCostNative, onHandRetailNative, consignedRetailNative, totalRetailNative, onHandCostCAD, consignedCostCAD, totalCostCAD, onHandRetailCAD, consignedRetailCAD, totalRetailCAD, potentialGrossProfitCAD }) {
  items.push({
    id: book.id,
    title: book.title || 'Untitled',
    isbn: book.isbn || '—',
    format: book.format || 'Paperback',
    printRun,
    stockOnHand,
    publisherStockOnHand,
    stockConsigned,
    totalUnsold,
    totalSold,
    compsDamaged,
    currency: cur,
    fxRate,
    fxMissing,
    listPrice,
    unitCost,
    unitMargin,
    unitMarginPct,
    onHandCostNative,
    consignedCostNative,
    totalCostNative,
    onHandRetailNative,
    consignedRetailNative,
    totalRetailNative,
    onHandCostCAD,
    consignedCostCAD,
    totalCostCAD,
    onHandRetailCAD,
    consignedRetailCAD,
    totalRetailCAD,
    potentialGrossProfitCAD,
    storeBreakdown
  });

  totals.totalTitles++;
  totals.totalPrintRun += printRun;
  totals.totalStockOnHand += stockOnHand;
  totals.totalStockConsigned += stockConsigned;
  totals.totalUnsoldUnits += totalUnsold;
  totals.totalSoldUnits += totalSold;
  totals.totalOnHandCostCAD += onHandCostCAD;
  totals.totalConsignedCostCAD += consignedCostCAD;
  totals.totalAssetValueCostCAD += totalCostCAD;
  totals.totalOnHandRetailCAD += onHandRetailCAD;
  totals.totalConsignedRetailCAD += consignedRetailCAD;
  totals.totalAssetValueRetailCAD += totalRetailCAD;
  totals.totalPotentialGrossProfitCAD += potentialGrossProfitCAD;
}

let _inventoryAdjustmentMode = 'valuation';

function _selectedInventoryValuationItem() {
  const id = $('wo-book-id')?.value;
  return calculateInventoryValuationData().items.find(item => item.id === id) || null;
}

function _section10RecordsForBook(bookId) {
  return (TAX_CENTER.businessExpenses || [])
    .filter(entry => entry?.inventoryAdjustment?.type === 'section10' &&
      entry.inventoryAdjustment.bookId === bookId && entry.date)
    .sort((a, b) => {
      const da = String(a.date);
      const db = String(b.date);
      return db < da ? -1 : (db > da ? 1 : 0);
    });
}

function _priorSection10WriteDown(bookId, date) {
  const year = String(date || '').slice(0, 4);
  const prior = _section10RecordsForBook(bookId)
    .find(entry => String(entry.date).slice(0, 4) < year);
  const detail = prior?.inventoryAdjustment;
  return roundCents(Number(detail?.closingWriteDownCAD ?? detail?.writeDownCAD ?? 0));
}

function setInventoryAdjustmentMode(mode) {
  _inventoryAdjustmentMode = mode === 'disposal' ? 'disposal' : 'valuation';
  const valuation = _inventoryAdjustmentMode === 'valuation';
  $('wo-mode-valuation-label')?.classList.toggle('is-active', valuation);
  $('wo-mode-disposal-label')?.classList.toggle('is-active', !valuation);
  if ($('wo-mode-valuation')) $('wo-mode-valuation').checked = valuation;
  if ($('wo-mode-disposal')) $('wo-mode-disposal').checked = !valuation;
  if ($('wo-nrv-wrap')) $('wo-nrv-wrap').style.display = valuation ? '' : 'none';
  if ($('wo-nrv')) $('wo-nrv').required = valuation;
  if ($('wo-total-label')) $('wo-total-label').textContent = valuation
    ? 'Current-year tax adjustment:'
    : 'Cost basis removed:';
  if ($('wo-submit')) $('wo-submit').textContent = valuation
    ? 'Record valuation adjustment'
    : 'Record physical disposal';
  const reason = $('wo-reason');
  if (reason) reason.value = valuation ? 'Obsolete edition or title' : 'Damaged or defective inventory';
  onWriteOffBookChange();
}

function openInventoryWriteOffModal() {
  if (!window.IS_PUBLISHER || isAuthor()) return;
  const items = calculateInventoryValuationData().items.filter(item => item.totalUnsold > 0);
  const select = $('wo-book-id');
  if (!select) return;
  draw(select, items.map(item =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(item.title)} · ${item.totalUnsold} unsold</option>`
  ).join(''));
  if (items.some(item => item.id === activeBook)) select.value = activeBook;
  $('writeoff-form')?.reset();
  if ($('wo-date')) $('wo-date').value = today();
  if ($('wo-evidence')) $('wo-evidence').value = '';
  if ($('wo-notes')) $('wo-notes').value = '';
  setInventoryAdjustmentMode('valuation');
  openM('inventory-writeoff-modal');
}

function onWriteOffBookChange() {
  const item = _selectedInventoryValuationItem();
  const qty = $('wo-qty');
  if (!item || !qty) return;
  const available = _inventoryAdjustmentMode === 'disposal' ? item.publisherStockOnHand : item.totalUnsold;
  qty.max = String(available);
  qty.value = String(Math.min(Math.max(1, Number(qty.value) || 1), available));
  if ($('wo-unit-cost')) {
    $('wo-unit-cost').textContent = item.fxMissing
      ? `${item.unitCost.toFixed(2)} ${item.currency} · no exchange rate to CAD yet`
      : `${item.unitCost.toFixed(2)} ${item.currency} · ${item.fxRate.toFixed(4)} CAD FX`;
  }
  recalcWriteOffValue();
}

function recalcWriteOffValue() {
  const item = _selectedInventoryValuationItem();
  if (!item) return;
  const quantity = Math.max(0, Number($('wo-qty')?.value) || 0);
  const nrv = _inventoryAdjustmentMode === 'valuation'
    ? Math.max(0, Number($('wo-nrv')?.value) || 0)
    : 0;
  const closingWriteDown = roundCents(Math.max(0, quantity * (item.unitCost - Math.min(nrv, item.unitCost)) * item.fxRate));
  const priorWriteDown = _inventoryAdjustmentMode === 'valuation'
    ? _priorSection10WriteDown(item.id, $('wo-date')?.value)
    : 0;
  const taxAdjustment = roundCents(closingWriteDown - priorWriteDown);
  if ($('wo-total-deduction')) $('wo-total-deduction').textContent = `${taxAdjustment < 0 ? '−' : ''}$${Math.abs(taxAdjustment).toFixed(2)} CAD`;
  if ($('wo-stock-effect')) {
    $('wo-stock-effect').textContent = _inventoryAdjustmentMode === 'valuation'
      ? `Physical stock stays at ${item.totalUnsold} unsold copies. This is a non-cash Tax Centre adjustment.`
      : `${quantity} publisher-held ${quantity === 1 ? 'copy' : 'copies'} will be permanently removed from inventory.`;
  }
}

/** Take written-off copies out of a book's stock, under the same id as their Tax Centre record. */
async function takeOffStock(bookId, record, /** @type {{ quantity?: any, reason?: string, notes?: string, fair?: any }} */ { quantity, reason, notes, fair }) {
  states[bookId] ||= defaultState(BOOKS[bookId]);
  await changeBook(bookId, 'Copies written off', (s, book) => {
    const disposal = recordInventoryDisposal(s, { id: record.id, date: record.date, qty: quantity, reason, notes, fair, sheetsId: makeEventId() });
    if (!disposal) return;
    s.stock = stockAfterDisposal(s, book, quantity);
    // Copies written off leave the book's stock, so the sheet shows them too.
    sendRow(() => consignmentSyncPayload(book, disposal));
  }).saved;
}

/**
 * Write off copies that are damaged, lost or destroyed, as the form does: a non-cash cost in the Tax Centre and the
 * copies out of stock. For the assistant and the count after a fair. Returns the id both records share.
 */
async function writeOffCopies(bookId, { quantity, date, reason, evidence, notes = '', fair = '' }) {
  const item = calculateInventoryValuationData().items.find(i => i.id === bookId);
  if (!item) throw new Error('That book has no stock to write off.');
  if (item.fxMissing) throw new Error(`No exchange rate from ${item.currency} to CAD is known right now. Try again online.`);
  if (quantity > item.publisherStockOnHand) throw new Error(`You hold ${item.publisherStockOnHand} of ${item.title}.`);
  const input = {
    id: `iva_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, bookId, title: item.title, quantity, unitCostNative: item.unitCost,
    currency: item.currency, fxRate: item.fxRate, date, reason, evidence, notes, fair,
  };
  const record = createInventoryDisposalExpense(input);
  (TAX_CENTER.businessExpenses ||= []).unshift(record);
  let saved = false;
  try { saved = await cloud.saveSettings('taxCenter', TAX_CENTER); } catch (error) { console.error(error); }
  if (!saved) {
    TAX_CENTER.businessExpenses = TAX_CENTER.businessExpenses.filter(e => e.id !== record.id);
    throw new Error('The write-off was not saved. Check your connection and try again.');
  }
  await takeOffStock(bookId, record, input);
  return record.id;
}

async function submitInventoryWriteOff() {
  if (!window.IS_PUBLISHER || isAuthor()) return;
  const item = _selectedInventoryValuationItem();
  if (!item) return showToast('Choose an inventory title', 'err');
  if (item.fxMissing) return showToast(`No exchange rate from ${item.currency} to CAD yet. Tap "Rates" on the register while online, then try again.`, 'err', 7000);
  const quantity = Number($('wo-qty')?.value);
  const available = _inventoryAdjustmentMode === 'disposal' ? item.publisherStockOnHand : item.totalUnsold;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > available) {
    return showToast(`Quantity must be between 1 and ${available}`, 'err');
  }

  const input = {
    id: `iva_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    bookId: item.id,
    title: item.title,
    quantity,
    unitCostNative: item.unitCost,
    nrvPerUnitNative: Number($('wo-nrv')?.value),
    currency: item.currency,
    fxRate: item.fxRate,
    date: $('wo-date')?.value,
    reason: $('wo-reason')?.value,
    evidence: $('wo-evidence')?.value,
    notes: $('wo-notes')?.value,
    priorWriteDownCAD: _priorSection10WriteDown(item.id, $('wo-date')?.value),
  };

  let record;
  try {
    record = _inventoryAdjustmentMode === 'valuation'
      ? createSection10Adjustment(input)
      : createInventoryDisposalExpense(input);
  } catch (error) {
    return showToast(error.message, 'err', 5000);
  }

  if (!Array.isArray(TAX_CENTER.businessExpenses)) TAX_CENTER.businessExpenses = [];
  const previousExpenses = [...TAX_CENTER.businessExpenses];
  if (_inventoryAdjustmentMode === 'valuation') {
    const taxYear = String(record.date).slice(0, 4);
    TAX_CENTER.businessExpenses = TAX_CENTER.businessExpenses.filter(entry =>
      !(entry?.inventoryAdjustment?.type === 'section10' &&
        entry.inventoryAdjustment.bookId === item.id &&
        String(entry.date).slice(0, 4) === taxYear)
    );
  }
  TAX_CENTER.businessExpenses.unshift(record);
  try {
    const saved = await cloud.saveSettings('taxCenter', TAX_CENTER);
    if (!saved) throw new Error('Tax Centre settings save was rejected');
  } catch (error) {
    TAX_CENTER.businessExpenses = previousExpenses;
    console.error(error);
    return showToast('Could not save the inventory adjustment', 'err', 5000);
  }

  if (_inventoryAdjustmentMode === 'disposal') await takeOffStock(item.id, record, input);

  closeM('inventory-writeoff-modal');
  openInventoryValuationModal();
  renderTaxCenter();
  showToast(_inventoryAdjustmentMode === 'valuation'
    ? '✓ Section 10 valuation recorded — stock unchanged'
    : `✓ ${quantity} ${quantity === 1 ? 'copy' : 'copies'} disposed and removed from stock`, 'ok', 5000);
}

// Titles in a currency with no rate to CAD are left out of the CAD totals.
// Their CAD cells say so instead of showing $0.00, and every total says which
// titles it leaves out, so a printed or exported balance sheet isn't quietly short.
function unconvertedTitles(items) {
  return items.filter(item => item.fxMissing && item.totalUnsold > 0).map(item => item.title);
}
function leftOutNote(items) {
  const titles = unconvertedTitles(items);
  return titles.length ? `Not in the CAD totals (no exchange rate yet): ${titles.join(', ')}` : '';
}
const cad = value => `$${value.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function downloadInventoryValuationCSV() {
  const { items, totals } = calculateInventoryValuationData();
  const esc = csvCell;

  let csv = 'Lyricalmyrical Book Inventory Valuation Report\n';
  csv += 'Generated on: ' + today() + '\n';
  csv += `Active Titles: ${totals.totalTitles} | Total Unsold Units: ${totals.totalUnsoldUnits} (${totals.totalStockOnHand} Warehouse / ${totals.totalStockConsigned} Consigned)\n`;
  csv += `Total Balance Sheet Inventory Asset Cost: CAD $${totals.totalAssetValueCostCAD.toFixed(2)} | Total Retail Value: CAD $${totals.totalAssetValueRetailCAD.toFixed(2)}\n\n`;

  csv += 'Book ID,Title,ISBN,Binding / Format,Print Run,Stock On-Hand (Warehouse),Stock Consigned (Stores),Total Unsold Inventory,Lifetime Sold Units,Currency,Unit Print Cost (Native),Unit Retail Price (Native),Unit Margin (Native),Unit Margin %,FX Rate (CAD),On-Hand Asset Value Cost (CAD),Consigned Asset Value Cost (CAD),TOTAL ASSET VALUE COST (CAD),TOTAL RETAIL VALUE (CAD),POTENTIAL GROSS PROFIT (CAD)\n';

  items.forEach(item => {
    csv += `${esc(item.id)},${esc(item.title)},${esc(item.isbn)},${esc(item.format)},${item.printRun},${item.stockOnHand},${item.stockConsigned},${item.totalUnsold},${item.totalSold},${esc(item.currency)},${item.unitCost.toFixed(2)},${item.listPrice.toFixed(2)},${item.unitMargin.toFixed(2)},${item.unitMarginPct.toFixed(1)}%,${item.fxMissing ? 'no rate yet,,,,,' : `${item.fxRate.toFixed(4)},${item.onHandCostCAD.toFixed(2)},${item.consignedCostCAD.toFixed(2)},${item.totalCostCAD.toFixed(2)},${item.totalRetailCAD.toFixed(2)},${item.potentialGrossProfitCAD.toFixed(2)}`}\n`;
  });

  csv += `TOTALS,"Total Active Titles: ${totals.totalTitles}",,,${totals.totalPrintRun},${totals.totalStockOnHand},${totals.totalStockConsigned},${totals.totalUnsoldUnits},${totals.totalSoldUnits},CAD,,,,,,${totals.totalOnHandCostCAD.toFixed(2)},${totals.totalConsignedCostCAD.toFixed(2)},${totals.totalAssetValueCostCAD.toFixed(2)},${totals.totalAssetValueRetailCAD.toFixed(2)},${totals.totalPotentialGrossProfitCAD.toFixed(2)}\n`;

  const csvNote = leftOutNote(items);
  if (csvNote) csv += `${csvCell(csvNote)}\n`;

  const adjustmentRows = inventoryAdjustmentCsvRows(TAX_CENTER.businessExpenses);
  if (adjustmentRows.length > 1) {
    csv += '\nSECTION 10 VALUATIONS AND PHYSICAL DISPOSALS\n';
    adjustmentRows.forEach(row => { csv += row.map(csvCell).join(',') + '\n'; });
  }

  downloadCsv(csv, `Lyrical_Inventory_Valuation_${today()}.csv`);
  showToast('✓ Comprehensive Inventory Valuation CSV exported');
}

function openInventoryValuationModal() {
  const data = calculateInventoryValuationData();
  const { items, totals } = data;

  const costEl = $('iv-stat-cost-cad');
  const retailEl = $('iv-stat-retail-cad');
  const unitsEl = $('iv-stat-unsold-units');
  const subUnitsEl = $('iv-stat-unsold-sub');
  const marginEl = $('iv-stat-margin-pct');
  const subMarginEl = $('iv-stat-margin-sub');
  const tbody = $('iv-modal-table-body');
  const tfoot = $('iv-modal-table-foot');
  const historyEl = $('iv-adjustment-history');

  if (costEl) costEl.textContent = `$${totals.totalAssetValueCostCAD.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CAD`;
  if (retailEl) retailEl.textContent = `$${totals.totalAssetValueRetailCAD.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CAD`;
  if (unitsEl) unitsEl.textContent = totals.totalUnsoldUnits.toLocaleString();
  if (subUnitsEl) subUnitsEl.textContent = `${totals.totalStockOnHand.toLocaleString()} at home, ${totals.totalStockConsigned.toLocaleString()} in shops`;
  if (marginEl) marginEl.textContent = `${totals.weightedAvgMarginPct.toFixed(1)}% of the sale price`;
  if (subMarginEl) subMarginEl.textContent = `$${totals.totalPotentialGrossProfitCAD.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CAD`;
  // A title in a currency with no rate to CAD is left out of those totals; say so.
  const unconverted = unconvertedTitles(items);
  if (subUnitsEl && unconverted.length) {
    subUnitsEl.textContent += ` · ${unconverted.join(', ')} not in the CAD totals (no exchange rate yet)`;
  }

  if (historyEl) {
    const records = (TAX_CENTER.businessExpenses || [])
      .filter(entry => entry.inventoryAdjustment)
      .sort((a, b) => {
        const da = String(a.date || '');
        const db = String(b.date || '');
        return db < da ? -1 : (db > da ? 1 : 0);
      });
    if (!records.length) {
      draw(historyEl, '<strong>Nothing written down yet</strong><span>Damaged copies, or books worth less at year end? Use “Write stock down”.</span>');
    } else {
      const latest = records[0];
      const detail = latest.inventoryAdjustment;
      const currentAdjustment = Number(detail.taxAdjustmentCAD ?? detail.writeDownCAD ?? 0);
      draw(historyEl, `<strong>Written down ${records.length} time${records.length === 1 ? '' : 's'}</strong><span>Latest: ${escapeHtml(detail.title || '')}, ${escapeHtml(latest.date || 'no date')}. Written down by ${cad(Number(detail.closingWriteDownCAD ?? detail.writeDownCAD ?? 0))} CAD in all, ${currentAdjustment < 0 ? '−' : ''}${cad(Math.abs(currentAdjustment))} CAD of it this year. Check it again each year end while you still have copies.</span>`);
    }
  }

  if (tbody) {
    draw(tbody, items.map(item => {
      const storesTooltip = item.storeBreakdown.length
        ? ` title="${item.storeBreakdown.map(s => `${s.storeName}: ${s.onHand}`).join(' | ')}"`
        : '';
      const storePill = item.stockConsigned > 0
        ? `<span class="iv-stores"${storesTooltip}>${item.stockConsigned}<small>in ${item.storeBreakdown.length} shop${item.storeBreakdown.length === 1 ? '' : 's'}</small></span>`
        : '<span class="iv-none">0</span>';

      const curSym = getSym(item.currency);

      return `
        <tr>
          <td><div class="iv-book">${coverHtml({ title: item.title, author: BOOKS[item.id]?.author }, BOOK_LIST.findIndex(b => b.id === item.id))}<div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.isbn)} · ${escapeHtml(item.format)}</small></div></div></td>
          <td class="r">${item.stockOnHand}</td>
          <td class="r">${storePill}</td>
          <td class="r is-main">${item.totalUnsold}</td>
          <td class="r">${curSym}${item.unitCost.toFixed(2)}</td>
          <td class="r">${curSym}${item.listPrice.toFixed(2)}</td>
          <td class="r is-main">${item.fxMissing ? 'no rate yet' : cad(item.totalCostCAD)}</td>
          <td class="r is-main">${item.fxMissing ? 'no rate yet' : cad(item.totalRetailCAD)}</td>
        </tr>
      `;
    }).join(''));
  }

  if (tfoot) {
    draw(tfoot, `
      <tr>
        <td>All ${totals.totalTitles} book${totals.totalTitles === 1 ? '' : 's'}</td>
        <td class="r">${totals.totalStockOnHand.toLocaleString()}</td>
        <td class="r">${totals.totalStockConsigned.toLocaleString()}</td>
        <td class="r">${totals.totalUnsoldUnits.toLocaleString()}</td>
        <td class="iv-gap" colspan="2"></td>
        <td class="r">${cad(totals.totalAssetValueCostCAD)}</td>
        <td class="r">${cad(totals.totalAssetValueRetailCAD)}</td>
      </tr>
    `);
  }

  openM('inventory-valuation-modal');
}

function printInventoryValuationReport() {
  const { items, totals } = calculateInventoryValuationData();
  const printWin = window.open('', '_blank');
  if (!printWin) {
    showToast('⚠ Popup blocked. Allow popups to print report.', 'err');
    return;
  }

  const printNote = leftOutNote(items);
  const cad = (n) => `CA$${Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const cadCell = (item, n) => (item.fxMissing ? 'no rate yet' : cad(n));
  const most = Math.max(1, ...items.map(item => Number(item.totalRetailCAD) || 0));
  const rows = items.map(item => {
    const curSym = getSym(item.currency);
    const part = Math.max(0, Math.round((Number(item.totalRetailCAD) || 0) / most * 100));
    return `<tr>
      <td><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml([item.isbn, item.format].filter(Boolean).join(' · '))}</small></td>
      <td class="n">${item.stockOnHand}</td><td class="n">${item.stockConsigned}</td><td class="n strong">${item.totalUnsold}</td>
      <td class="n">${curSym}${item.unitCost.toFixed(2)}</td><td class="n">${curSym}${item.listPrice.toFixed(2)}</td>
      <td class="n strong">${cadCell(item, item.totalCostCAD)}</td><td class="n strong">${cadCell(item, item.totalRetailCAD)}</td>
      <td><span class="bar"><i style="width:${part}%"></i></span></td></tr>`;
  }).join('');

  printWin.document.write(printPage({
    title: 'Stock value', wide: true, when: fmtPaperD(today()), about: `${totals.totalTitles} title${totals.totalTitles === 1 ? '' : 's'}, in Canadian dollars`,
    body: `${printTiles([
      { label: 'What it cost to make', value: cad(totals.totalAssetValueCostCAD), tint: 'mint', note: 'Every unsold copy' },
      { label: 'Worth at full price', value: cad(totals.totalAssetValueRetailCAD), tint: 'sky', note: 'If every copy sells' },
      { label: 'Copies unsold', value: totals.totalUnsoldUnits.toLocaleString('en-CA'), tint: 'apricot', note: `${totals.totalStockOnHand} here, ${totals.totalStockConsigned} in shops` },
      { label: 'Average margin', value: `${totals.weightedAvgMarginPct.toFixed(1)}%`, tint: 'lilac' },
    ])}
      <div class="scroll"><table>
        <thead><tr><th>Book</th><th class="n">Here</th><th class="n">In shops</th><th class="n">Unsold</th><th class="n">Cost each</th><th class="n">Price</th><th class="n">Cost, CAD</th><th class="n">At full price, CAD</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>Total</td><td class="n">${totals.totalStockOnHand}</td><td class="n">${totals.totalStockConsigned}</td><td class="n">${totals.totalUnsoldUnits}</td><td></td><td></td>
          <td class="n">${cad(totals.totalAssetValueCostCAD)}</td><td class="n">${cad(totals.totalAssetValueRetailCAD)}</td><td></td></tr></tfoot>
      </table></div>
      ${printNote ? `<p class="note">${escapeHtml(printNote)}</p>` : ''}`,
  }));
  printWin.document.close();
  printWin.focus();
  setTimeout(() => printWin.print(), 300);
}

export {
  calculateInventoryValuationData,
  setInventoryAdjustmentMode,
  openInventoryWriteOffModal,
  onWriteOffBookChange,
  recalcWriteOffValue,
  submitInventoryWriteOff,
  writeOffCopies,
  downloadInventoryValuationCSV,
  openInventoryValuationModal,
  printInventoryValuationReport,
};
