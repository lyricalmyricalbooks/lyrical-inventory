/** The ledger tab: every sale and cost in one list, its filters and pages, and the spreadsheet of it. */
import { matchBankLines } from '../lib/bank-match.js';
import { answerOf } from '../lib/bank-sort.js';
import { now, on } from '../lib/actions.js';
import { BOOK_LIST, BOOKS, defaultState, states } from '../core/store.js';
import { TC_CATEGORIES } from './tax-entries.js';
import { _localReceiptCell } from './receipts.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { csvRow, toCsv } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { fmt, getSym, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { payoutNetted, payoutDebtCollected } from '../lib/earnings.js';
import { isTestBook, isTestBookEntry } from '../lib/test-book.js';
import { reconcileConsignmentMirrors } from '../lib/consignment.js';
import { saleCadAmounts, datedCadRate } from '../lib/sale-fx.js';
import { canonicalExpenseCategory } from '../lib/expense-categories.js';
import { followableUrl } from '../lib/receipt-links.js';
import { businessExpenseTrail, bookExpenseTrail, saleTrail } from '../lib/money-trail.js';
import { whenDrawn, spotlight, findByData, trailHtml, bankSnapshot } from './money-links.js';
import {
  isReceiptExemptExpense, receiptRefsOf, isWebReceiptLink, hasOnlyShippingLabels, settlementRepaidLookup,
} from '../lib/receipt-storage.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { isTestBookId } from '../core/test-books.js';
import { calculateFinancials } from '../core/financials.js';
import { screens } from '../core/screens.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { readJson, writeJson } from '../data/device.js';
import { noneHtml } from '../lib/parts.js';

function downloadTaxReport() {
  const year = $('fin-year-selector').value;
  const fin = calculateFinancials(parseInt(year));
  const yearStr = String(year);

  let csv = 'Date,Type,Book/Source,Category,Description,Receipt URL,Revenue,COGS,Expense,Artist Payout,Net\n';

  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    // The sale rows below are read off the History mirrors, so re-derive them
    // from the consignment ledger first — otherwise a sale whose commission or
    // price was corrected exports at its original amount.
    reconcileConsignmentMirrors(s);

    if (s.hist && s.hist.length > 0) {
      const bookCur = getBookCurrencyCode(book);
      for (const h of s.hist) {
        if (h.voided || h.gratuity) continue;

        // ⚡ Bolt Optimization: Use string prefix matching for "YYYY-MM-DD" formatted dates to avoid expensive Date parsing inside loops
        if (h.date && h.date.startsWith(yearStr)) {
          const { merchandiseCad, shippingCad } = saleCadAmounts(h, bookCur, _fxRateCache);
          const cadTotal = roundCents(merchandiseCad + shippingCad);
          const gross = cadTotal.toFixed(2);
          csv += csvRow([h.date, 'Order', book.title, 'Sale',
            `${h.chan} Order #${h.num}`, '', gross, 0, 0, 0, gross]) + '\n';
        }
      }
    }

    (s.expenses || []).forEach(e => {
      if (!e || e.voided || e.deleted || e.amountUnknown || e.amount == null) return;
      // ⚡ Bolt Optimization: Use string prefix matching for "YYYY-MM-DD" formatted dates to avoid expensive Date parsing inside loops
      if (e.date && e.date.startsWith(yearStr)) {
        const cur = String(e.origCurrency || e.currency || getBookCurrencyCode(book) || 'CAD').toUpperCase();
        const cadAmt = e.baseAmount != null
          ? Number(e.baseAmount)
          : (cur === 'CAD' ? Number(e.amount) : roundCents(Number(e.amount) * (datedCadRate(cur, e.date, _fxRateCache).rate || 0)));
        if (!Number.isFinite(cadAmt)) return;
        const amtStr = cadAmt.toFixed(2);
        const negStr = (-cadAmt).toFixed(2);
        csv += csvRow([e.date, 'Expense', book.title, e.cat, e.desc, e.receipt || '',
          0, 0, amtStr, 0, negStr]) + '\n';
      }
    });
  });

  (TAX_CENTER.businessExpenses || []).forEach(e => {
    if (!e || e.voided || e.deleted || e.amountUnknown || e.amount == null) return;
    if (e.date && e.date.startsWith(yearStr)) {
      const cur = String(e.origCurrency || e.currency || 'CAD').toUpperCase();
      const cadAmt = e.baseAmount != null
        ? Number(e.baseAmount)
        : (cur === 'CAD' ? Number(e.amount) : roundCents(Number(e.amount) * (datedCadRate(cur, e.date, _fxRateCache).rate || 0)));
      if (!Number.isFinite(cadAmt)) return;
      const amtStr = cadAmt.toFixed(2);
      const negStr = (-cadAmt).toFixed(2);
      csv += csvRow([e.date, 'Business Expense', 'Lyricalmyrical', e.cat, e.desc, e.receipt || '',
        0, 0, amtStr, 0, negStr]) + '\n';
    }
  });

  // Summary lines for COGS and Shares
  csv += `\nSUMMARY FOR ${year},,,,,,,,,\n`;
  fin.bookStats.forEach(bs => {
    csv += csvRow([`${year}-12-31`, 'COGS Summary', bs.title, 'COGS', 'Inventory Recovery', '',
      0, bs.cogs.toFixed(2), 0, 0, -bs.cogs.toFixed(2)]) + '\n';
    csv += csvRow([`${year}-12-31`, 'Artist Share', bs.title, 'Royalty', 'Tiered Payout', '',
      0, 0, 0, bs.shares.toFixed(2), -bs.shares.toFixed(2)]) + '\n';
  });

  const waiting = fin.fxWaitingCount || 0;
  if (waiting) {
    const note = `${waiting} expense${waiting === 1 ? ' is' : 's are'} still waiting for an exchange rate \u2014 counted as 0 in the CAD totals, so they are not final.`;
    csv += csvRow([`${year}-12-31`, 'WARNING', '', '', note, '', 0, 0, 0, 0, 0]) + '\n';
    showToast(`\u26a0 ${note}`, 'warn', 7000);
  }

  downloadCsv(csv, `Lyrical_Tax_Report_${year}.csv`);
}

const TC_LEDGER_PAGE_SIZE = 25;
let _tcLedgerPage = 0;
let _tcLedgerSearch = '';
let _tcLedgerType = 'all'; // 'all' | 'sales' | 'expenses'
let _tcLedgerSearchTimer = null;

const TC_LEDGER_PREFS_KEY = 'lm-tc-ledger-prefs';
let _tcPrefsRestored = false;

function _tcSaveLedgerPrefs() {
  const yearEl = $('tc-year');
  writeJson(TC_LEDGER_PREFS_KEY, {
    search: _tcLedgerSearch,
    type: _tcLedgerType,
    year: yearEl ? yearEl.value : 'all',
  });
}

// Offer the coming year even before its first entry. Record years outside the
// standard range remain accessible, including records synchronized offline.
function _tcRefreshYearOptions(currentYear = new Date().getFullYear()) {
  const selects = [$('tc-year'), $('tc-year-ledger')].filter(Boolean);
  if (!selects.length) return;
  const selected = selects[0].value || 'all';
  const years = new Set();
  for (let year = currentYear + 1; year >= 2023; year--) years.add(year);
  const addYear = value => {
    if (/^[1-9]\d{3}$/.test(value)) years.add(Number(value));
  };
  addYear(selected);
  for (const row of _tcBuildLedger('all').allLedger) {
    addYear(String(row.date || '').slice(0, 4));
  }
  const options = '<option value="all">All Time</option>' +
    [...years].sort((a, b) => b - a).map(year => `<option value="${year}">${year}</option>`).join('');
  for (const select of selects) {
    if (select.innerHTML !== options) draw(select, options);
    select.value = selected;
  }
}

function _tcRestoreLedgerPrefs() {
  if (_tcPrefsRestored) return;
  _tcPrefsRestored = true;
  let p = {};
  p = readJson(TC_LEDGER_PREFS_KEY, {});
  if (typeof p.search === 'string') {
    _tcLedgerSearch = p.search;
    const el = $('tc-ledger-search'); if (el) el.value = p.search;
  }
  if (p.type === 'sales' || p.type === 'expenses' || p.type === 'all') {
    _tcLedgerType = p.type;
    const el = $('tc-ledger-type'); if (el) el.value = p.type;
  }
  if (typeof p.year === 'string') {
    // Apply to BOTH year selects (Cash Flow Summary + Master Ledger) so they
    // agree on the restored period. Only restore a year the dropdown offers.
    [$('tc-year'), $('tc-year-ledger')].forEach(el => {
      if (el && Array.from(el.options).some(o => o.value === p.year)) el.value = p.year;
    });
  }
}

/** Keep the page on screen inside a list of this many rows, and say where it starts. */
function _tcClampLedgerPage(rows) {
  const totalPages = Math.max(1, Math.ceil(rows / TC_LEDGER_PAGE_SIZE));
  _tcLedgerPage = Math.max(0, Math.min(_tcLedgerPage, totalPages - 1));
  return { totalPages, pageStart: _tcLedgerPage * TC_LEDGER_PAGE_SIZE };
}

function setTcLedgerPage(n) {
  _tcLedgerPage = n;
  renderTaxCenter();
}

function tcLedgerSearchInput(v) {
  _tcLedgerSearch = v || '';
  clearTimeout(_tcLedgerSearchTimer);
  _tcLedgerSearchTimer = setTimeout(() => { _tcLedgerPage = 0; _tcSaveLedgerPrefs(); renderTaxCenter(); }, 200);
}

function tcLedgerTypeFilter(v) {
  _tcLedgerType = (v === 'sales' || v === 'expenses') ? v : 'all';
  _tcLedgerPage = 0;
  _tcSaveLedgerPrefs();
  renderTaxCenter();
}

function tcYearChange(value) {
  const v = typeof value === 'string' ? value : 'all';
  [$('tc-year'), $('tc-year-ledger')].forEach(el => {
    if (el && Array.from(el.options).some(o => o.value === v)) el.value = v;
  });
  _tcLedgerPage = 0;
  _tcSaveLedgerPrefs();
  renderTaxCenter();
}

function tcLedgerYearChange() {
  const el = $('tc-year') || $('tc-year-ledger');
  tcYearChange(el ? el.value : 'all');
}

let _tcLedgerSpecialFilter = ''; // '' | 'missing' | 'cloud' | 'local' | 'linked' | 'label'

function tcClearLedgerFilters() {
  _tcLedgerSearch = '';
  _tcLedgerType = 'all';
  _tcLedgerSpecialFilter = '';
  _tcLedgerPage = 0;
  const sEl = $('tc-ledger-search'); if (sEl) sEl.value = '';
  const tEl = $('tc-ledger-type'); if (tEl) tEl.value = 'all';
  _tcSaveLedgerPrefs();
  renderTaxCenter();
}

function tcFilterLedgerByReceiptStorage(storageType, keep = false) {
  _tcLedgerSpecialFilter = (_tcLedgerSpecialFilter === storageType && !keep) ? '' : storageType;
  _tcLedgerPage = 0;
  if (typeof window.switchTab === 'function' && !$('tab-taxcenter')?.classList.contains('active')) {
    window.switchTab('taxcenter');
  }
  screens.switchTaxCenterSubTab('ledger');
  renderTaxCenter();
  const target = $('tc-ledger-search') || $('tc-sec-ledger');
  if (target && _tcLedgerSpecialFilter) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('tc-flash-target');
    setTimeout(() => target.classList.remove('tc-flash-target'), 1500);
  }
}

function _tcApplyLedgerFilter(rows) {
  // ⚡ Bolt Optimization: Replace chained .filter().some() passes with a single imperative loop
  // This avoids allocating multiple intermediate arrays and O(N) internal GC allocations on every ledger re-render
  const out = [];
  const q = _tcLedgerSearch.trim().toLowerCase();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];

    // Type filter
    if (_tcLedgerType === 'sales' && !r.isIncome) continue;
    if (_tcLedgerType === 'expenses' && r.isIncome) continue;

    // Special filter (all special filters apply to expenses only)
    if (_tcLedgerSpecialFilter) {
      if (r.isIncome) continue;

      let matchedSpecial = false;
      if (_tcLedgerSpecialFilter === 'missing') {
        matchedSpecial = !isReceiptExemptExpense(r) && !r.receipt && (!r.receiptFiles || !r.receiptFiles.length) && !(typeof r.ref === 'string' && (r.ref.includes('local://') || /^https?:\/\//i.test(r.ref)));
      } else if (_tcLedgerSpecialFilter === 'cloud') {
        if (r.receiptCloudAt) matchedSpecial = true;
        else if (typeof r.receipt === 'string' && r.receipt.startsWith('cloud://')) matchedSpecial = true;
        else if (Array.isArray(r.receiptFiles)) {
          for (let k = 0; k < r.receiptFiles.length; k++) {
            if (r.receiptFiles[k] && r.receiptFiles[k].startsWith('cloud://')) { matchedSpecial = true; break; }
          }
        }
      } else if (_tcLedgerSpecialFilter === 'local') {
        if (typeof r.receipt === 'string' && r.receipt.startsWith('local://')) matchedSpecial = true;
        else if (typeof r.ref === 'string' && r.ref.includes('local://')) matchedSpecial = true;
        else if (Array.isArray(r.receiptFiles)) {
          for (let k = 0; k < r.receiptFiles.length; k++) {
            if (r.receiptFiles[k] && r.receiptFiles[k].startsWith('local://')) { matchedSpecial = true; break; }
          }
        }
      } else if (_tcLedgerSpecialFilter === 'linked') {
        matchedSpecial = receiptRefsOf(r).some(isWebReceiptLink);
      } else if (_tcLedgerSpecialFilter === 'label') {
        matchedSpecial = hasOnlyShippingLabels(r);
      }

      if (!matchedSpecial) continue;
    }

    // Search text filter
    if (q) {
      const hay = `${r.date || ''} ${r.type || ''} ${r.desc || ''} ${r.cat || ''} ${r.ref || ''} ${r.origCurrency || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    out.push(r);
  }

  return out;
}

function _tcRenderLedgerPagination(filteredLedger, pageStart, totalPages) {
  const pgWrap = $('tc-ledger-pagination');
  if (pgWrap) {
    if (totalPages <= 1) {
      pgWrap.innerHTML = '';
    } else {
      const from = filteredLedger.length ? pageStart + 1 : 0;
      const to = Math.min(pageStart + TC_LEDGER_PAGE_SIZE, filteredLedger.length);
      // Show at most 7 page buttons around current page
      const maxBtns = 7;
      let startBtn = Math.max(0, _tcLedgerPage - Math.floor(maxBtns / 2));
      let endBtn = Math.min(totalPages - 1, startBtn + maxBtns - 1);
      if (endBtn - startBtn < maxBtns - 1) startBtn = Math.max(0, endBtn - maxBtns + 1);
      let btns = '';
      if (startBtn > 0) btns += `<button type="button" class="btn sm" ${on.click('setTcLedgerPage', 0)}>1</button><span style="color:var(--os-muted);padding:0 4px;">…</span>`;
      for (let p = startBtn; p <= endBtn; p++) {
        btns += `<button type="button" class="btn sm${p === _tcLedgerPage ? ' gold' : ''}"${p === _tcLedgerPage ? ' aria-current="page"' : ''} ${on.click('setTcLedgerPage', p)}>${p + 1}</button>`;
      }
      if (endBtn < totalPages - 1) btns += `<span style="color:var(--os-muted);padding:0 4px;">…</span><button type="button" class="btn sm" ${on.click('setTcLedgerPage', totalPages - 1)}>${totalPages}</button>`;
      draw(pgWrap, `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;flex-wrap:wrap;gap:8px;">
          <span style="font-size:13px;color:var(--os-muted);">Showing ${from}–${to} of ${filteredLedger.length} entries</span>
          <div style="display:flex;gap:4px;align-items:center;">
            <button type="button" class="btn sm" ${on.click('setTcLedgerPage', _tcLedgerPage - 1)} ${_tcLedgerPage === 0 ? 'disabled' : ''}>‹ Prev</button>
            ${btns}
            <button type="button" class="btn sm" ${on.click('setTcLedgerPage', _tcLedgerPage + 1)} ${_tcLedgerPage === totalPages - 1 ? 'disabled' : ''}>Next ›</button>
          </div>
        </div>`);
    }
  }
}

function _tcRenderLedgerFilterChip() {
  const filterChip = $('tc-ledger-filter-chip');
  if (filterChip) {
    const parts = [];
    if (_tcLedgerType === 'sales') parts.push('Sales only');
    else if (_tcLedgerType === 'expenses') parts.push('Expenses only');
    if (_tcLedgerSpecialFilter === 'missing') parts.push('⚠️ Missing receipts only');
    else if (_tcLedgerSpecialFilter === 'cloud') parts.push('☁️ Cloud storage receipts');
    else if (_tcLedgerSpecialFilter === 'local') parts.push('📁 Local folder receipts');
    else if (_tcLedgerSpecialFilter === 'linked') parts.push('🔗 Web-link receipts');
    else if (_tcLedgerSpecialFilter === 'label') parts.push('🏷️ Shipping labels only');
    const q = _tcLedgerSearch.trim();
    if (q) parts.push(`“${escapeHtml(q)}”`);
    draw(filterChip, parts.length
      ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-line);border-radius:var(--os-r-field);padding:3px 6px 3px 12px;">Filtered: ${parts.join(' · ')}<button ${on.click('tcClearLedgerFilters')} title="Clear filters" aria-label="Clear filters" style="border:none;background:transparent;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:0 4px;">✕</button></span>`
      : '');
  }
}

function _tcRenderLedgerFoot(filteredLedger, baseCurrency) {
  const footEl = $('tc-ledger-foot');
  if (footEl) {
    if (!filteredLedger.length) {
      footEl.innerHTML = '';
    } else {
      let fIncome = 0, fExpense = 0;
      for (const r of filteredLedger) {
        if (r.isIncome) fIncome += r.baseAmount || 0;
        else fExpense += r.baseAmount || 0;
      }
      const fNet = fIncome - fExpense;
      const netColor = fNet >= 0 ? 'var(--os-text-good)' : 'var(--os-text-bad)';
      draw(footEl, `
        <tr>
          <td colspan="8" style="padding:10px 12px;background:var(--os-inset);border-top:1px solid var(--os-line);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;font-size:14px;">
              <span style="color:var(--os-muted);">${filteredLedger.length} ${filteredLedger.length === 1 ? 'entry' : 'entries'}${(_tcLedgerSearch.trim() || _tcLedgerType !== 'all') ? ' (filtered)' : ''}</span>
              <div style="display:flex;gap:18px;flex-wrap:wrap;" class="num">
                <span>Income <strong style="color:var(--os-text-good);">+${fmt(fIncome, baseCurrency)}</strong></span>
                <span>Expenses <strong style="color:var(--os-text-bad);">-${fmt(fExpense, baseCurrency)}</strong></span>
                <span>Net <strong style="color:${netColor};">${fmt(fNet, baseCurrency)}</strong></span>
              </div>
            </div>
          </td>
        </tr>`);
    }
  }
}

// ── Money trail on ledger rows, and opening one row from another page ──────
// Each ledger row says where it came from (a bank charge, an emailed receipt,
// the year's Stripe fees, a book's Expenses tab, a card payment) with a link
// that opens it. See lib/money-trail.js.

function _tcLedgerKey(sourceType, sourceId, itemId) {
  return `${sourceType || ''}:${sourceId || ''}:${itemId ?? ''}`;
}

/** What the trail lines read, gathered once per repaint rather than per row. */
// Expenses not joined to a bank charge yet, each with the charge that looks
// like the same purchase (same amount within a few days, as the Bank check
// matches them). Charges already answered as personal, a transfer, a payment to an author or "not
// needed" are left out, and so is any pair the publisher turned down there.
function bankSuggestionsFor(bank, expenses) {
  if (!bank || !Array.isArray(bank.lines) || !bank.lines.length) return () => null;
  const answers = bank.answers || {};
  const aside = new Set(['personal', 'transfer', 'cash', 'author', 'none']);
  const byExpense = new Map();
  try {
    matchBankLines(bank.lines, expenses.filter(e => e && !e.bankLine), { links: bank.links || {} }).matched
      .filter(m => m.why !== 'You matched these' && !aside.has(answerOf(answers, m.line.id)))
      .forEach(m => byExpense.set(String(m.expense.id), m.line));
  } catch (_) { /* no suggestions */ }
  return id => byExpense.get(String(id)) || null;
}

function _tcTrailContext() {
  const expenses = new Map((TAX_CENTER.businessExpenses || []).filter(Boolean).map(e => [String(e.id), e]));
  const subs = new Map((TAX_CENTER.recurring || []).filter(Boolean).map(sub => [String(sub.id), sub.desc || '']));
  const bank = bankSnapshot();
  return {
    expenses,
    bank,
    bankSuggestion: bankSuggestionsFor(bank, [...expenses.values()]),
    subscriptionName: id => subs.get(id) || '',
    safeUrl: url => (/^https:\/\/mail\.google\.com\//.test(url) ? followableUrl(url) : ''),
    feeExpenseId: (year, cur) => {
      for (const e of expenses.values()) if (e.ref === `stripe-fees:${year}:${cur}`) return String(e.id);
      return '';
    },
  };
}

function _tcLedgerTrail(item, ctx) {
  try {
    if (item.sourceType === 'businessExpense') return businessExpenseTrail(ctx.expenses.get(String(item.itemId)), ctx);
    if (item.sourceType === 'bookExpense') {
      const e = (states[item.sourceId]?.expenses || []).find(x => x && String(x.id) === String(item.itemId));
      return bookExpenseTrail(e, { bookId: item.sourceId, inExpenses: true });
    }
    if (item.sourceType === 'sale') {
      const h = (states[item.sourceId]?.hist || []).find(x => x && String(x.id || x.num) === String(item.itemId));
      return saleTrail(h, { bookId: item.sourceId, publisher: true, feeExpenseId: ctx.feeExpenseId, inHistory: !h?.consignmentLink });
    }
  } catch (err) {
    console.warn('[taxcentre] trail', err);
  }
  return [];
}

/**
 * Open the Master Ledger on one entry: the right year, filters cleared, the
 * page it sits on, scrolled to and picked out. False when it is not there.
 * @param {{src: string, book?: string, id: string}} ref
 */
async function tcOpenLedgerEntry(ref) {
  if (isAuthor()) return false;
  const matches = r => r.sourceType === ref.src && String(r.itemId) === String(ref.id) && (r.sourceId || '') === (ref.book || '');
  const row = _tcBuildLedger('all').allLedger.find(matches);
  if (!row) return false;
  if (typeof window.switchTab === 'function' && !$('tab-taxcenter')?.classList.contains('active')) window.switchTab('taxcenter');
  screens.switchTaxCenterSubTab('ledger');
  // A search or type filter left over from earlier would hide the row.
  _tcLedgerSearch = '';
  _tcLedgerType = 'all';
  _tcLedgerSpecialFilter = '';
  const sEl = $('tc-ledger-search'); if (sEl) sEl.value = '';
  const tEl = $('tc-ledger-type'); if (tEl) tEl.value = 'all';
  const year = String(row.date || '').slice(0, 4);
  const offered = el => el && Array.from(el.options).some(o => o.value === year);
  const target = offered($('tc-year')) ? year : 'all';
  [$('tc-year'), $('tc-year-ledger')].forEach(el => { if (el && Array.from(el.options).some(o => o.value === target)) el.value = target; });
  _tcLedgerPage = 0;
  renderTaxCenter();
  const at = (window._tcLedgerExport?.rows || []).findIndex(matches);
  if (at >= TC_LEDGER_PAGE_SIZE) { _tcLedgerPage = Math.floor(at / TC_LEDGER_PAGE_SIZE); renderTaxCenter(); }
  _tcSaveLedgerPrefs();
  const key = _tcLedgerKey(ref.src, ref.book, ref.id);
  const el = await whenDrawn(() => findByData($('tc-ledger-body'), 'tr[data-ledger-key]', 'ledgerKey', key));
  if (!el) return false;
  spotlight(el);
  return true;
}

function _tcRenderLedgerTable(pageLedger, baseCurrency) {
  const ledTbody = $('tc-ledger-body');
  if (ledTbody) {
    const trailCtx = _tcTrailContext();
    draw(ledTbody, pageLedger.map(item => {
      // Build receipt/ref cell — receipt links AND the reference number
      // together; a ref must never hide the saved receipt files.
      let displayRef = item.ref != null ? String(item.ref) : '';
      let legacyReceipt = '';
      // Legacy cleanup: if ref contains a local link, extract it
      if (displayRef && displayRef.includes('local://')) {
        const match = displayRef.match(/href="([^"]+)"/);
        if (match) legacyReceipt = match[1];
        displayRef = '';
      }
      const links = _localReceiptCell(item) || (legacyReceipt ? _localReceiptCell({ receipt: legacyReceipt }) : '');
      const refCell = [
        links,
        displayRef ? `<span style="font-size:12.5px;color:var(--os-muted);">${displayRef}</span>` : '',
        item.invoiceNum ? `<span style="font-size:12.5px;color:var(--os-ink);">🧾 ${escapeHtml(item.invoiceNum)}</span>` : ''
      ].filter(Boolean).join('<br>');

      // Show original amount in its native currency; show CAD equivalent separately
      const origSym = getSym(item.origCurrency || 'CAD');
      const origDisplay = `${origSym}${Number(item.origAmount || 0).toFixed(2)}`;
      const cadDisplay = `${item.isIncome ? '+' : '-'}${fmt(item.baseAmount, baseCurrency)}`;

      const catCell = item.sourceType === 'businessExpense'
        ? `<select class="tc-ledger-cat-select" ${on.change('changeExpenseCategory', String(item.itemId), now('value'))} title="Change category">
              ${TC_CATEGORIES.map(c => `<option value="${escapeHtml(c)}"${c === item.cat ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('')}
              ${TC_CATEGORIES.includes(item.cat) ? '' : `<option value="${escapeHtml(item.cat)}" selected>${escapeHtml(item.cat)}</option>`}
            </select>`
        : escapeHtml(item.cat);

      let descCell = escapeHtml(item.desc);
      if (item.sourceType === 'businessExpense') {
        const tripPill = item.trip
          ? `<span class="tc-ledger-trip-chip is-set" ${on.click(['$stop'], ['openEditTrip', String(item.itemId)])} title="Edit trip">✈ ${escapeHtml(item.trip)}</span>`
          : `<span class="tc-ledger-trip-chip is-unset" ${on.click(['$stop'], ['openEditTrip', String(item.itemId)])} title="Assign to a trip">+ trip</span>`;
        descCell = `<div>${escapeHtml(item.desc)}</div>${tripPill}`;
      }

      return `
        <tr class="tc-ledger-row" data-ledger-key="${escapeHtml(_tcLedgerKey(item.sourceType, item.sourceId, item.itemId))}" ${on.dragover('tcExpenseRowDragOver', now('event'), now('this'))} ${on.dragleave('tcExpenseRowDragLeave', now('event'), now('this'))} ${on.drop('tcExpenseRowDrop', now('event'), now('this'), String(item.sourceType || ''), String(item.sourceId || ''), String(item.itemId || ''))}>
            <td style="font-size:13px;">${item.date || '—'}</td>
            <td><span class="tag ${item.isIncome ? 'green' : 'amber'}">${escapeHtml(item.type)}</span></td>
            <td style="font-size:13px;">${descCell}${trailHtml(_tcLedgerTrail(item, trailCtx))}</td>
            <td style="font-size:13px;">${catCell}</td>
            <td style="font-size:13px;">${refCell}</td>
            <td class="r" style="font-size:13px;color:var(--os-muted);">${origDisplay}</td>
            <td class="r tc-ledger-amt ${item.isIncome ? 'in' : 'out'}">${cadDisplay}</td>
            <td class="r">
              ${(item.sourceType === 'businessExpense' || item.sourceType === 'bookExpense')
          ? `<button class="edit-btn" aria-label="Edit entry" ${on.click('openEditExpense', String(item.sourceType), String(item.sourceId || ''), String(item.itemId))} title="Edit entry">✎</button>`
          : (item.sourceType === 'sale'
            ? `<button class="edit-btn" aria-label="Edit entry" ${on.click('openEditSale', String(item.sourceId || ''), String(item.itemId))} title="Edit entry">✎</button>`
            : (item.sourceType === 'artistPayout' || item.sourceType === 'artistDebtRecovery'
              ? `<button class="edit-btn" aria-label="Edit entry" ${on.click('openEditArtistPayout', String(item.sourceId || ''), String(item.itemId))} title="Edit entry">✎</button>`
              : ''
            )
          )
        }
              ${item.itemId ? `<button class="edit-btn" aria-label="Delete entry" ${on.click('removeLedgerEntry', String(item.sourceType), String(item.sourceId || ''), String(item.itemId))} title="Delete entry" style="opacity:1;color:var(--os-text-bad);">✕</button>` : ''}
            </td>
        </tr>`;
    }).join('') || `<tr><td colspan="8">${noneHtml({ title: (_tcLedgerSearch.trim() || _tcLedgerType !== 'all') ? 'No entries match your filter' : 'Nothing in this period' })}</td></tr>`);
  }
}

function _tcBuildLedger(selectedYear) {
  let totalGrossSales = 0;
  let totalOperatingExpenses = 0;
  let allLedger = [];

  Object.keys(BOOKS).forEach(bid => {
    if (isTestBookEntry(bid, BOOKS[bid])) return;
    const s = states[bid] || defaultState(BOOKS[bid]);
    const b = BOOKS[bid];
    const cur = getBookCurrencyCode(b);
    // Re-derive consignment Sale mirrors from their canonical ledger rows, so a
    // sale corrected in the Consignment tab reports its NEW amount here (and in
    // the CSV export built from these rows) rather than the amount it was first
    // recorded at, and so an invoice rename reaches the Receipt/Ref column.
    reconcileConsignmentMirrors(s);

    // Each sale is converted at its own date's rate (see lib/sale-fx.js), not
    // today's, so a past year's totals don't move with the exchange rate.

    // Add sales to ledger
    // ⚡ Bolt Optimization: Use imperative loop to avoid array allocation from .filter()
    totalGrossSales = addSales({ selectedYear, totalGrossSales, allLedger, bid, s, b, cur });

    // Add book specific expenses
    (s.expenses || []).forEach(e => {
      const eYear = e.date ? e.date.substring(0, 4) : '';
      if (selectedYear !== 'all' && eYear !== selectedYear) return;

      // Use stored origCurrency/origAmount for display, and stored baseAmount to avoid double-conversion.
      // Fallback for legacy entries that don't have baseAmount stored.
      const displayOrigCur = e.origCurrency || e.currency || 'CAD';
      const displayOrigAmt = e.origAmount != null ? e.origAmount : (e.amount || 0);
      const bookCur = e.currency || 'CAD';

      let eBase;
      let eRateMissing = false;
      if (e.baseAmount != null) {
        // Pre-calculated at submission time — no double conversion
        eBase = e.baseAmount;
      } else {
        // No stored CAD value: convert at the expense's own date's rate. With
        // no rate at all it counts 0 and is flagged (as business expenses do)
        // until healExpenseRates fills it in — never USD 500 as CAD 500.
        const eRate = datedCadRate(bookCur, e.date, _fxRateCache);
        eRateMissing = eRate.missing || !!(e.fxMissing && eRate.estimated);
        eBase = eRateMissing ? 0 : roundCents((e.amount || 0) * eRate.rate);
      }

      totalOperatingExpenses += eBase;

      allLedger.push({
        date: e.date,
        type: 'Expense',
        desc: e.desc + ` (${b.title})`,
        cat: canonicalExpenseCategory(e.cat, 'Project Expense'),
        ref: e.shippingOrderNumber ? `${e.ref || ''} · ${e.shippingOrderNumber}` : e.ref || '',
        receipt: e.receipt || '',
        origCurrency: displayOrigCur,
        origAmount: displayOrigAmt,
        baseAmount: eBase,
        hasRateError: eRateMissing,
        isIncome: false,
        sourceType: 'bookExpense',
        sourceId: bid,
        itemId: e.id
      });
    });

    // Add artist payments.
    //
    // Sourced from `artistPayouts` — the payments the publisher actually
    // recorded. This previously read `artistTransfers` filtered on a `paid`
    // flag that nothing ever sets (settlement deletes the transfer instead of
    // marking it), so no artist payout ever reached the ledger, the CSV or the
    // "Artist Payouts" KPI, and the row edit/delete paths were unreachable.
    // ⚡ Bolt Optimization: Use imperative loop to avoid array allocation from .filter()
    addAuthorPayments({ selectedYear, allLedger, bid, s, b, cur });
  });

  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const eYear = e.date ? e.date.substring(0, 4) : '';
    if (selectedYear !== 'all' && eYear !== selectedYear) return;

    const eCur = e.currency || 'CAD';
    // Use stored baseAmount when available to avoid re-conversion. Without one,
    // a rate already known for the expense's date gives the value; otherwise it
    // counts as 0 and is flagged until healExpenseRates fills it in.
    const eFx = datedCadRate(eCur, e.date, _fxRateCache);
    const eBase = e.baseAmount != null
      ? e.baseAmount
      : (e.fxMissing && eFx.estimated) || eFx.missing
        ? 0
        : roundCents((e.amount || 0) * eFx.rate);

    if (e.affectsCashFlow !== false) totalOperatingExpenses += eBase;

    allLedger.push({
      date: e.date,
      type: 'Business Exp.',
      desc: e.desc,
      cat: canonicalExpenseCategory(e.cat),
      ref: e.ref || '',
      receipt: e.receipt || '',
      receiptFiles: e.receiptFiles || [],
      origCurrency: eCur,
      origAmount: e.amount || 0,
      baseAmount: eBase,
      hasRateError: e.baseAmount == null && ((!!e.fxMissing && eFx.estimated) || eFx.missing),
      isIncome: false,
      // Inventory write-downs and the like carry this flag on the saved expense.
      receiptExempt: !!(e.receiptExempt || e.isRent),
      sourceType: 'businessExpense',
      itemId: e.id,
      trip: e.trip || '',
      affectsCashFlow: e.affectsCashFlow !== false
    });
  });

  addBusinessIncome(selectedYear, allLedger);
  return { totalGrossSales, totalOperatingExpenses, allLedger };
}

/** A book's sales, and the postage customers paid. */
function addSales({ selectedYear, totalGrossSales, allLedger, bid, s, b, cur }) {
  if (s.hist && s.hist.length > 0) {
    for (const h of s.hist) {
      if (h.artistPending && !h.voided) continue;

      const hYear = h.date ? h.date.substring(0, 4) : '';
      if (selectedYear !== 'all' && hYear !== selectedYear) continue;

      const fx = saleCadAmounts(h, cur, _fxRateCache);
      const amt = fx.merchandise;
      const baseAmt = fx.merchandiseCad;
      totalGrossSales = roundCents(totalGrossSales + baseAmt);

      allLedger.push({
        date: h.date,
        type: 'Sale',
        desc: `${b.title} (Qty: ${h.qty || 1})`,
        cat: 'Income',
        ref: h.num,
        invoiceNum: h.consignmentLink ? (h.invoiceNum || '') : '',
        origCurrency: cur,
        origAmount: amt,
        baseAmount: baseAmt,
        qty: h.qty || 1,
        voided: !!h.voided,
        hasRateError: fx.missing,
        rateEstimated: fx.estimated && !fx.missing && !h.voided,
        isIncome: true,
        sourceType: 'sale',
        sourceId: bid,
        itemId: h.id || h.num
      });

      // Customer shipping is recorded in CAD whatever the book's currency.
      const shippingIncome = h.voided ? 0 : (Number(h.shippingPaid) || 0);
      if (shippingIncome > 0) {
        const shippingBase = fx.shippingCad;
        totalGrossSales = roundCents(totalGrossSales + shippingBase);
        allLedger.push({
          date: h.date,
          type: 'Shipping income',
          desc: `Customer shipping paid (${b.title})`,
          cat: 'Income',
          ref: h.num,
          origCurrency: 'CAD',
          origAmount: shippingIncome,
          baseAmount: shippingBase,
          qty: 0,
          voided: false,
          hasRateError: false,
          isIncome: true,
          sourceType: 'shippingIncome',
          sourceId: bid,
          itemId: `${h.id || h.num}-shipping-income`,
        });
      }
    }
  }
  return totalGrossSales;
}

/** What the author was paid. */
function addAuthorPayments({ selectedYear, allLedger, bid, s, b, cur }) {
  if (s.artistPayouts && s.artistPayouts.length > 0) {
    for (const p of s.artistPayouts) {
      if (p.voided) continue;

      const tDate = p.date || '';
      const tYear = tDate ? tDate.substring(0, 4) : '';
      if (selectedYear !== 'all' && tYear !== selectedYear) continue;

      // `amount` is always in the book's own currency; a payout paid in
      // another currency keeps that cash in `payment` for the audit trail.
      // "Artist keeps all": the publisher's forgiven cut went to the artist
      // too. It isn't royalties paid (amount), but it is money the sale's
      // income never brought in, so it is an outflow here like the share.
      const forgiven = Number(p.forgivenCut) || 0;
      const pAmount = roundCents((Number(p.amount) || 0) + forgiven);
      const pFx = datedCadRate(cur, tDate, _fxRateCache);
      const pBase = roundCents(pAmount * pFx.rate);
      allLedger.push({
        date: tDate,
        type: 'Expense',
        // The ledger counts cash only; say when part of the royalty was
        // settled by netting a debt, so a small or zero row isn't a mystery.
        desc: p.settlement
          ? `Author settlement (${b.title}) — earnings settled, including money retained from sales`
          : forgiven > 0.005
          ? `Artist Payout (${b.title}) — includes your ${fmt(forgiven, cur)} cut, forgiven`
          : payoutNetted(p) > 0.005
          ? `Artist Payout (${b.title}) — plus ${fmt(payoutNetted(p), cur)} netted against money owed`
          : `Artist Payout (${b.title})`,
        cat: 'Artist Royalties',
        ref: p.method || p.sourceNum || '',
        origCurrency: cur,
        origAmount: pAmount,
        baseAmount: pBase,
        hasRateError: pFx.missing,
        rateEstimated: pFx.estimated && !pFx.missing,
        isIncome: false,
        // An artist payout is backed by the payment record, not a till slip.
        receiptExempt: true,
        sourceType: 'artistPayout',
        sourceId: bid,
        itemId: p.id
      });
      const debtCollected = payoutDebtCollected(p);
      if (debtCollected > 0) allLedger.push({
        date: tDate, type: 'Transfer', desc: `Author debt settled (${b.title}) — included in the combined payment; not another sale`,
        cat: 'Debt repayment', ref: p.method || '', origCurrency: cur,
        origAmount: debtCollected, baseAmount: roundCents(debtCollected * pFx.rate),
        hasRateError: pFx.missing, isIncome: true, sourceType: 'artistDebtRecovery', sourceId: bid, itemId: p.id,
      });
    }
  }
}

/** Income that belongs to no single book. */
function addBusinessIncome(selectedYear, allLedger) {
  if (Array.isArray(TAX_CENTER.businessIncome) && TAX_CENTER.businessIncome.length) {
    TAX_CENTER.businessIncome.forEach(inc => {
      if (!inc || inc.voided) return;
      const iDate = String(inc.date || '');
      const iYear = iDate ? iDate.substring(0, 4) : '';
      if (selectedYear !== 'all' && iYear !== selectedYear) return;
      const cur = String(inc.currency || TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
      const amt = roundCents(Number(inc.amount) || 0);
      const fx = cur === 'CAD' ? { rate: 1, missing: false, estimated: false } : datedCadRate(cur, iDate, _fxRateCache);
      const baseAmount = roundCents(amt * (fx?.rate || 1));
      allLedger.push({
        date: iDate,
        type: 'Other Income',
        desc: String(inc.desc || 'Other Business Income'),
        cat: String(inc.cat || 'Other Business Income'),
        ref: inc.account || (inc.bankLine ? 'Bank deposit' : ''),
        origCurrency: cur,
        origAmount: amt,
        baseAmount,
        hasRateError: Boolean(fx?.missing),
        rateEstimated: Boolean(fx?.estimated && !fx?.missing),
        isIncome: true,
        receiptExempt: true,
        sourceType: 'businessIncome',
        sourceId: '',
        itemId: inc.id,
        bankLine: inc.bankLine || '',
      });
    });
    allLedger.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }
}

function downloadTaxLedgerCSV() {
  // Build straight from the filtered ledger data (stashed by renderTaxCenter),
  // NOT the paginated DOM — so the export covers the entire filtered year, all
  // columns. renderTaxCenter() always runs when the Tax Center is visible, but
  // call it once here as a safety net if the stash is missing.
  if (!window._tcLedgerExport) renderTaxCenter();
  const exportData = window._tcLedgerExport || { rows: [], baseCurrency: 'CAD' };
  const { rows: data, baseCurrency } = exportData;

  if (!data.length) { showToast('Nothing to export for this filter'); return; }

  // An expense an author settlement already paid back is still a real cost,
  // but the accountant needs to see it was repaid, not count it twice.
  const repaidOn = settlementRepaidLookup(states);
  const rows = [['Date', 'Type', 'Description', 'Category', 'Receipt/Ref', 'Orig Currency', 'Amount (Orig)', `Amount (${baseCurrency})`, 'Paid back in author settlement']];
  for (const r of data) {
    // Sign the base-currency column so totals sum correctly in a spreadsheet.
    const signedBase = (r.isIncome ? 1 : -1) * Number(r.baseAmount || 0);
    rows.push([
      r.date || '',
      r.type || '',
      r.desc || '',
      r.cat || '',
      [r.ref || '', r.invoiceNum ? `Invoice ${r.invoiceNum}` : ''].filter(Boolean).join(' · '),
      r.origCurrency || '',
      Number(r.origAmount || 0).toFixed(2),
      signedBase.toFixed(2),
      repaidOn(r),
    ]);
  }

  // BOM + CRLF preserved: this file is opened directly in Excel, where the BOM
  // is what keeps a `·` or an accented description from arriving as mojibake.
  downloadCsv(toCsv(rows, { bom: true, eol: '\r\n' }), `Tax_Ledger_${today()}.csv`);
}

export {
  TC_LEDGER_PAGE_SIZE, _tcApplyLedgerFilter, _tcBuildLedger, _tcClampLedgerPage, _tcLedgerSpecialFilter,
  _tcRefreshYearOptions, _tcRenderLedgerFilterChip, _tcRenderLedgerFoot, _tcRenderLedgerPagination,
  _tcRenderLedgerTable, _tcRestoreLedgerPrefs, _tcSaveLedgerPrefs, downloadTaxLedgerCSV, downloadTaxReport,
  setTcLedgerPage, tcClearLedgerFilters, tcFilterLedgerByReceiptStorage, tcLedgerSearchInput, tcLedgerTypeFilter,
  tcLedgerYearChange, tcOpenLedgerEntry, tcYearChange,
};
