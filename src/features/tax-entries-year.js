// The file with a whole year for the accountant.
import { _fxRateCache } from '../core/exchange-rates.js';
import { filterArtistEarningsByYear, isExpenseAwaitingRate } from '../core/financials.js';
import { BOOK_LIST, defaultState, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { today } from '../lib/calendar-day.js';
import { csvCell } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { payoutNetted } from '../lib/earnings.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';
import { datedCadRate, saleCadAmounts } from '../lib/sale-fx.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { calculateArtistEarnings } from './profit-settings.js';

// ── TAX SEASON EXPORT ──
export function downloadFullTaxSeasonExport() {
  const yearSelect = document.getElementById('tc-year');
  const year = yearSelect ? yearSelect.value : 'all';
  const isAllTime = (year === 'all');

  const csv = ['Lyricalmyrical Tax Season Export\n'];
  csv.push('Generated on: ' + today() + '\n');
  csv.push('Tax Year: ' + (isAllTime ? 'All Time' : year) + '\n\n');

  const esc = csvCell;
  // Track books exported with no saved CAD rate (fell back to 1.0 — a silently
  // wrong tax figure). Keyed by book id so a book is listed at most once.
  const rateWarnings = new Map();
  // Foreign expenses still waiting for a CAD value count 0 here (never 1:1);
  // each is counted once in the notice so the totals aren't mistaken for final.
  const waitingExpenses = new Set();
  const getAmt = (e) => {
    if (isExpenseAwaitingRate(e)) { waitingExpenses.add(e); return 0; }
    return parseFloat(e.baseAmount || e.amountCAD || e.amount || 0);
  };
  const flagRateIfMissing = (book, cur, rateMissing, hasAmount) => {
    if (hasAmount && cur && cur !== 'CAD' && rateMissing) rateWarnings.set(book.id, { title: book.title, cur });
  };

  // Section 1: Revenue by Book
  csv.push('--- REVENUE BY BOOK ---\n');
  csv.push('Book Title,Gross Revenue (CAD; incl. customer shipping),Net Revenue (after COGS & Royalty),Total Units Sold\n');

  addRevenueByBook({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing });

  // Section 2: All Expenses & Payouts
  csv.push('\n--- ALL EXPENSES & PAYOUTS ---\n');
  // The last column marks a book expense an author settlement already paid
  // back, so an accountant doesn't count the cost and the repayment twice.
  csv.push('Date,Book/Entity,Category,Description,Amount (CAD),Receipt Link,Paid back in author settlement\n');

  // 2a. Book-level expenses & payouts
  addBookExpenses({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing });

  // 2b. Include Tax Center business expenses (General Publisher Expenses)
  const ledger = TAX_CENTER.businessExpenses || [];
  ledger.filter(l => {
    if (l.voided) return false;
    if (isAllTime) return true;
    return l.date && l.date.startsWith(year);
  }).forEach(l => {
    csv.push(`${l.date},"Publisher (General)",${esc(l.cat)},${esc(l.desc)},${getAmt(l).toFixed(2)},${esc(l.receipt)},""\n`);
  });

  // Actual settlement transfers are separate from royalty credits and sales.
  addSettlementCash({ year, isAllTime, csv, esc });

  // Section 3: FX rate warnings — surface any book exported at 1.0 because no
  // CAD rate was saved, so a wrong tax figure can't slip through unnoticed.
  if (rateWarnings.size) {
    csv.push('\n--- ⚠ FX RATE WARNINGS ---\n');
    csv.push(`${esc('No saved CAD exchange rate for these books — their amounts above were exported UNCONVERTED (rate 1.0) and are NOT correct. Refresh FX rates (POS cart → Rates), then re-export.')}\n`);
    csv.push('Book Title,Currency,Rate Used\n');
    rateWarnings.forEach(w => { csv.push(`${esc(w.title)},${esc(w.cur)},1.00\n`); });
  }

  if (waitingExpenses.size) {
    const n = waitingExpenses.size;
    csv.push('\n--- ⚠ EXPENSES WAITING FOR AN EXCHANGE RATE ---\n');
    csv.push(`${esc(`${n} expense${n === 1 ? ' is' : 's are'} still waiting for an exchange rate — counted as 0.00 CAD above, so the expense totals are NOT final. Open the Tax Centre while online to fill them in, then re-export.`)}\n`);
  }

  downloadCsv('﻿' + csv.join(''), `Lyrical_Tax_Season_${isAllTime ? 'AllTime' : year}_Export.csv`);

  if (waitingExpenses.size) {
    const n = waitingExpenses.size;
    showToast(`⚠ ${n} expense${n === 1 ? ' is' : 's are'} still waiting for an exchange rate — totals not final.`, 'warn', 7000);
  }
  if (rateWarnings.size) {
    const names = Array.from(rateWarnings.values()).map(w => `${w.title} (${w.cur})`).join(', ');
    showToast(`⚠ Exported, but ${rateWarnings.size} book${rateWarnings.size === 1 ? '' : 's'} had no CAD rate — shown unconverted: ${names}. Refresh FX rates and re-export.`, 'warn', 7000);
  }
}

/** What each book brought in. */
function addRevenueByBook({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing }) {
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    // Sales are recorded in the book's native currency. Each is converted to
    // CAD at its own date's rate, and customer shipping (already CAD, never
    // converted) is added, exactly as the Tax Centre's gross sales are
    // (lib/sale-fx.js), so the two figures agree for the same year.
    const cur = getBookCurrencyCode(book);
    // Royalty is a running total with no single date, so it stays at today's rate.
    const rawRate = cur === 'CAD' ? 1 : _fxRateCache[`${cur}_CAD`];
    const hRate = rawRate || 1;

    // ⚡ Bolt Optimization: Loop Fusion - Compute sold and revenue in a single pass without intermediate array allocation
    let sold = 0;
    let revenueCAD = 0;
    let saleRateMissing = false;
    for (let i = 0; i < s.hist.length; i++) {
      const h = s.hist[i];
      if (h.voided) continue;
      if (h.artistPending) continue; // not in the Tax Centre's gross sales either
      if (!isAllTime && (!h.date || !h.date.startsWith(year))) continue;
      const fx = saleCadAmounts(h, cur, _fxRateCache);
      revenueCAD = roundCents(revenueCAD + fx.merchandiseCad + fx.shippingCad);
      if (fx.missing && fx.merchandise > 0) saleRateMissing = true;
      if (!h.gratuity) sold += (Number(h.qty) || 0);
    }

    // ⚡ Bolt Optimization: Loop Fusion - Compute expTotal in a single pass without intermediate array allocation
    let expTotal = 0;
    const expenses = s.expenses || [];
    for (let i = 0; i < expenses.length; i++) {
      const e = expenses[i];
      if (e.voided) continue;
      if (!isAllTime && (!e.date || !e.date.startsWith(year))) continue;
      expTotal += getAmt(e);
    }

    // Royalty
    let shares = 0;
    if (isAllTime) {
      /** @type {any} */
      const earn = calculateArtistEarnings(book.id);
      shares = (earn && typeof earn === 'object') ? (earn.totalArtistEarned || 0) : (earn || 0);
    } else {
      shares = filterArtistEarningsByYear(book.id, parseInt(year));
    }

    // expTotal is already CAD (uses each expense's stored baseAmount); convert
    // the native-currency royalty before subtracting so net is all-CAD.
    const sharesCAD = shares * hRate;
    const net = revenueCAD - expTotal - sharesCAD;
    flagRateIfMissing(book, cur, saleRateMissing, true);
    flagRateIfMissing(book, cur, !rawRate, shares > 0);
    csv.push(`${esc(book.title)},${revenueCAD.toFixed(2)},${net.toFixed(2)},${sold}\n`);
  });
}

/** Each book's costs, and what its author was paid. */
function addBookExpenses({ year, isAllTime, csv, esc, getAmt, flagRateIfMissing }) {
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    const cur = getBookCurrencyCode(book);
    const repaid = expensesRepaidBySettlement(s.artistPayouts);

    // Book Expenses
    (s.expenses || []).filter(e => {
      if (e.voided) return false;
      if (isAllTime) return true;
      return e.date && e.date.startsWith(year);
    }).forEach(e => {
      const repaidOn = repaid.get(String(e.id))?.date || '';
      csv.push(`${e.date},${esc(book.title)},${esc(e.cat)},${esc(e.desc)},${getAmt(e).toFixed(2)},${esc(e.receipt)},${esc(repaidOn)}\n`);
    });

    // Artist Payouts — the payments actually recorded against the book.
    //
    // This used to export `artistTransfers`, which is cash the artist has
    // COLLECTED and is still holding, not money the publisher paid out. Those
    // rows are also deleted when a transfer is settled, so the export both
    // named the wrong figure and lost it as soon as it was reconciled.
    (s.artistPayouts || []).filter(p => {
      if (p.voided) return false;
      if (isAllTime) return true;
      return p.date && p.date.startsWith(year);
    }).forEach(p => {
      // `amount` is in the book's native currency — convert to CAD to match the
      // column header, at the payout's own date's rate as the Tax Centre does.
      // A forgiven cut ("artist keeps all") left the business with the share.
      const forgiven = Number(p.forgivenCut) || 0;
      const payoutRaw = roundCents((parseFloat(p.amount || 0) || 0) + forgiven);
      const pFx = datedCadRate(cur, p.date, _fxRateCache);
      const hRate = pFx.rate;
      flagRateIfMissing(book, cur, pFx.missing, payoutRaw > 0);
      const payoutCAD = roundCents(payoutRaw * hRate);
      if (p.settlement) {
        csv.push(`${p.date},${esc(book.title)},"Earnings settled",${esc('Royalty credit including earnings retained from held sales; see settlement cash section for the actual payment')},${payoutCAD.toFixed(2)},"",""\n`);
        return;
      }
      // Only the cash is a cash outflow; a netted slice is noted so the row
      // explains itself (a fully netted payment shows 0.00 with the reason).
      const netted = payoutNetted(p);
      const desc = [p.method || 'Payment to artist',
        forgiven > 0.005 ? `includes ${(forgiven * hRate).toFixed(2)} publisher cut forgiven` : '',
        netted > 0.005 ? `plus ${(netted * hRate).toFixed(2)} netted against money the artist owed` : ''].filter(Boolean).join(' — ');
      csv.push(`${p.date},${esc(book.title)},"Artist Payout",${esc(desc)},${payoutCAD.toFixed(2)},"",""\n`);
    });
  });
}

/** Money that changed hands with authors, apart from sales and costs. */
function addSettlementCash({ year, isAllTime, csv, esc }) {
  csv.push('\n--- AUTHOR SETTLEMENT CASH (NOT ADDITIONAL SALES OR EXPENSES) ---\n');
  csv.push('Date,Book,Currency,Money Held,Author Cut Kept,Remaining Earnings,Expenses Repaid,Other Debt Repaid,Overpayment Recovered,Cash Received,Cash Sent,Method\n');
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    (states[book.id]?.artistPayouts || []).forEach(p => {
      if (!p.settlement || p.voided || (!isAllTime && !p.date?.startsWith(year))) return;
      const b = p.settlement.balance;
      csv.push([p.date, esc(book.title), esc(p.settlement.cur), b.heldGross, b.heldShare, b.royaltiesOwed,
        b.expensesOwed || 0, b.otherDebt, b.overpaid, b.direction === 'to-publisher' ? b.amount : 0,
        b.direction === 'to-artist' ? b.amount : 0, esc(p.method || '')].join(',') + '\n');
    });
  });
}
