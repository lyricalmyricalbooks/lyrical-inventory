/** The check before tax season: what is still missing, and the full export. */
import { on } from '../lib/actions.js';
import { BOOK_LIST } from '../core/store.js';
import { draw } from '../lib/draw.js';
import { openM, closeM } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, getBookCurrencyCode } from '../lib/money.js';
import { isReceiptExemptExpense } from '../lib/receipt-storage.js';
import { _tcPendingList } from './pending-expenses.js';
import { tcFilterLedgerByReceiptStorage, _tcBuildLedger } from './tax-ledger.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isTestBook } from '../lib/test-book.js';
import { isTestBookId } from '../core/test-books.js';

// ── Tax Season Pre-Flight Audit Modal ───────────────────────────────────────
function openTaxSeasonPreflightModal() {
  const yearSelect = $('tc-year') || $('tc-year-ledger');
  const year = yearSelect ? yearSelect.value : 'all';
  const isAllTime = (year === 'all');
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';

  const { totalGrossSales, totalOperatingExpenses, allLedger } = _tcBuildLedger(year);

  // Check 1: Missing receipts (excluding rent / lease payments and gratuity copies which are exempt)
  const expenseEntries = allLedger.filter(r => !r.isIncome);
  const missingReceipts = expenseEntries.filter(r => !isReceiptExemptExpense(r) && !r.receipt && (!r.receiptFiles || !r.receiptFiles.length) && !(typeof r.ref === 'string' && (r.ref.includes('local://') || /^https?:\/\//i.test(r.ref)))).length;

  // Check 2: Foreign currency rate fallback warnings
  const rateWarnings = [];
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const cur = getBookCurrencyCode(book);
    if (cur && cur !== 'CAD' && !_fxRateCache[`${cur}_CAD`]) {
      rateWarnings.push({ title: book.title, cur });
    }
  });
  const hasRateErrors = allLedger.some(r => r.hasRateError) || rateWarnings.length > 0;

  // Check 3: Pending notes
  const pendingList = _tcPendingList();
  const pendingInYear = isAllTime ? pendingList.length : pendingList.filter(p => !p.expectedDate || p.expectedDate.startsWith(year)).length;

  // Compute readiness score (0 - 100)
  let score = 100;
  if (missingReceipts > 0) score -= Math.min(25, missingReceipts * 3);
  if (hasRateErrors) score -= 20;
  if (pendingInYear > 0) score -= Math.min(15, pendingInYear * 5);
  score = Math.max(20, Math.min(100, score));

  const scoreColor = score >= 90 ? 'var(--os-text-good)' : score >= 70 ? 'var(--os-ink)' : 'var(--os-text-bad)';
  const scoreBadge = score === 100 ? '✓ 100% Audit Ready' : `${score}% Audit Ready`;

  const container = $('tc-preflight-content');
  if (container) {
    draw(container, `
      <div style="background:var(--os-inset);border:1px solid var(--os-hair);border-radius:var(--os-r-field);padding:14px 16px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <div>
            <span style="font-size:12.5px;color:var(--os-muted);font-weight:700;">Tax Reporting Period</span>
            <div style="font-size:16px;font-weight:700;color:var(--os-ink);">${isAllTime ? 'All Time (Full Historical Export)' : `Calendar Year ${escapeHtml(year)}`}</div>
          </div>
          <div style="font-family:var(--os-font);font-size:14px;font-weight:700;color:${scoreColor};background:var(--os-inset);border:1px solid ${scoreColor};padding:4px 12px;border-radius:var(--os-r-pill);">
            ${scoreBadge}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;font-size:13px;padding-top:10px;border-top:1px solid var(--os-hair);">
          <div><span style="color:var(--os-muted);">Gross Sales:</span><br><strong style="color:var(--os-text-good);font-family:var(--os-font);">+${fmt(totalGrossSales, baseCurrency)}</strong></div>
          <div><span style="color:var(--os-muted);">Operating Exp:</span><br><strong style="color:var(--os-text-bad);font-family:var(--os-font);">-${fmt(totalOperatingExpenses, baseCurrency)}</strong></div>
          <div><span style="color:var(--os-muted);">Net Cash Flow:</span><br><strong style="color:var(--os-ink);font-family:var(--os-font);">${fmt(totalGrossSales - totalOperatingExpenses, baseCurrency)}</strong></div>
        </div>
      </div>

      <div class="tc-preflight-checklist" style="display:flex;flex-direction:column;gap:10px;">
        <div class="tc-preflight-item" style="display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--os-r-field);background:${hasRateErrors ? 'rgba(180,40,40,.08)' : 'var(--os-inset)'};border:1px solid ${hasRateErrors ? 'var(--os-text-bad)' : 'var(--os-hair)'};">
          <span style="font-size:16px;line-height:1.2;">${hasRateErrors ? '⚠️' : '✓'}</span>
          <div style="flex:1;font-size:13px;">
            <strong>${hasRateErrors ? 'Foreign Currency Exchange Rates Incomplete' : 'Foreign currency rates verified'}</strong>
            <div style="color:var(--os-second);margin-top:2px;">${hasRateErrors ? `${rateWarnings.length || 'Some'} book(s) or entries use fallback 1.0 FX rate. Refresh rates to ensure tax totals match CRA/IRS filings.` : 'All foreign transactions properly converted to CAD base currency.'}</div>
          </div>
        </div>

        <div class="tc-preflight-item" style="display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--os-r-field);background:${missingReceipts > 0 ? 'rgba(180,120,20,.08)' : 'var(--os-inset)'};border:1px solid ${missingReceipts > 0 ? 'var(--os-text-warn)' : 'var(--os-hair)'};">
          <span style="font-size:16px;line-height:1.2;">${missingReceipts > 0 ? '⚠️' : '✓'}</span>
          <div style="flex:1;font-size:13px;">
            <strong>${missingReceipts > 0 ? `${missingReceipts} expense(s) without attached receipts` : 'All eligible expenses have proof-of-payment attached'}</strong>
            <div style="color:var(--os-second);margin-top:2px;">${missingReceipts > 0 ? 'Digital receipts or supplier invoices are recommended for audit compliance (rent/lease payments exempt).' : 'Complete paper trail ready for tax archiving (rent/lease payments verified via bank records).'}</div>
          </div>
          ${missingReceipts > 0 ? `<button class="btn sm tag" ${on.click('tcJumpToFixPreflightIssues')} type="button" style="white-space:nowrap;">Inspect</button>` : ''}
        </div>

        <div class="tc-preflight-item" style="display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--os-r-field);background:${pendingInYear > 0 ? 'var(--os-inset)' : 'var(--os-inset)'};border:1px solid ${pendingInYear > 0 ? 'var(--os-line)' : 'var(--os-hair)'};">
          <span style="font-size:16px;line-height:1.2;">${pendingInYear > 0 ? 'ℹ️' : '✓'}</span>
          <div style="flex:1;font-size:13px;">
            <strong>${pendingInYear > 0 ? `${pendingInYear} pending expense note(s) in review` : 'No unconfirmed pending notes'}</strong>
            <div style="color:var(--os-second);margin-top:2px;">${pendingInYear > 0 ? 'Pending notes are kept out of ledger totals until confirmed.' : 'All known expenses are logged into the ledger.'}</div>
          </div>
        </div>
      </div>
    `);
  }

  const fixBtn = $('tc-preflight-fix-btn');
  if (fixBtn) fixBtn.style.display = missingReceipts > 0 ? '' : 'none';

  openM('tc-preflight');
}

function tcJumpToFixPreflightIssues() {
  closeM('tc-preflight');
  tcFilterLedgerByReceiptStorage('missing');
}

function executeFullTaxSeasonExport() {
  closeM('tc-preflight');
  if (typeof window.downloadFullTaxSeasonExportDirect === 'function') {
    window.downloadFullTaxSeasonExportDirect();
  } else if (typeof window.downloadFullTaxSeasonExport === 'function') {
    window.downloadFullTaxSeasonExport();
  }
}

export { executeFullTaxSeasonExport, openTaxSeasonPreflightModal, tcJumpToFixPreflightIssues };
