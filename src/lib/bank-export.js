// Pure formula-safe CSV and printable Reconciliation Report formatters for Bank Check.

import { toCsv } from './csv.js';
import { escapeHtml } from './html.js';
import { fmt } from './money.js';
import { fmtD } from './dates.js';
import { prettyShop } from './bank-names.js';

const safeTextCell = (val) => {
  const s = String(val ?? '');
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

/**
 * Build a formula-safe CSV export of Bank Check register rows.
 * Text cells beginning with `=`, `+`, `-`, `@`, `\t`, `\r` are safely
 * prefixed with `'` before `toCsv` quoting to prevent spreadsheet formula injection.
 * @param {Array<{
 *   date?: string,
 *   account?: string,
 *   direction?: string,
 *   payee?: string,
 *   description?: string,
 *   amount?: number,
 *   status?: string,
 *   category?: string,
 *   bookTitle?: string,
 *   memo?: string,
 *   receiptStatus?: string,
 *   reconciled?: boolean,
 *   id?: string
 * }>} rows
 * @returns {string}
 */
export function buildRegisterCsv(rows = []) {
  const header = [
    'Date',
    'Account',
    'Direction',
    'Payee',
    'Bank Description',
    'Amount',
    'Status',
    'Category / Match',
    'Book',
    'Memo',
    'Receipt',
    'Reconciled',
    'Bank Line ID',
  ];

  const body = (rows || []).map(r => [
    String(r.date || '').slice(0, 10),
    safeTextCell(r.account),
    safeTextCell(r.direction),
    safeTextCell(r.payee),
    safeTextCell(r.description),
    Number(r.amount || 0).toFixed(2),
    safeTextCell(r.status),
    safeTextCell(r.category),
    safeTextCell(r.bookTitle),
    safeTextCell(r.memo),
    safeTextCell(r.receiptStatus),
    r.reconciled ? 'R' : '',
    safeTextCell(r.id),
  ]);

  return toCsv([header, ...body]);
}

/**
 * Build a formula-safe CSV export of a completed or active Reconciliation report.
 * @param {any} recon
 * @param {any} summary
 * @returns {string}
 */
export function buildReconciliationCsv(recon = {}, summary = {}) {
  const rows = [
    ['Statement Reconciliation Report', safeTextCell(recon.account)],
    ['Statement Date', String(recon.statementDate || '')],
    ['Status', recon.status === 'locked' ? 'Locked (Reconciled)' : 'Open'],
    ['Opening Balance', Number(summary.openingBalance || 0).toFixed(2)],
    ['Cleared Inflows', Number(summary.clearedInflows || 0).toFixed(2)],
    ['Cleared Outflows', Number(summary.clearedOutflows || 0).toFixed(2)],
    ['Cleared Balance', Number(summary.clearedBalance || 0).toFixed(2)],
    ['Statement Ending Balance', Number(summary.endingBalance || 0).toFixed(2)],
    ['Difference', Number(summary.difference || 0).toFixed(2)],
    [],
    ['Section', 'Date', 'Payee', 'Description', 'Amount', 'Status', 'Bank Line ID'],
  ];

  for (const l of summary.clearedLines || []) {
    rows.push([
      'Cleared',
      String(l.date || '').slice(0, 10),
      safeTextCell(l.shop || prettyShop(l.description) || l.description),
      safeTextCell(l.description),
      Number(l.amount || 0).toFixed(2),
      'R',
      safeTextCell(l.id),
    ]);
  }
  for (const l of summary.unclearedLines || []) {
    rows.push([
      'Uncleared',
      String(l.date || '').slice(0, 10),
      safeTextCell(l.shop || prettyShop(l.description) || l.description),
      safeTextCell(l.description),
      Number(l.amount || 0).toFixed(2),
      'Open',
      safeTextCell(l.id),
    ]);
  }

  return toCsv(rows);
}

/**
 * Build a clean standalone HTML reconciliation report for print / Print-to-PDF.
 * @param {any} recon
 * @param {any} summary
 * @param {{ currency?: string }} [opts]
 * @returns {string}
 */
export function buildReconciliationPrintHtml(recon = {}, summary = {}, { currency = 'CAD' } = {}) {
  const esc = escapeHtml;
  const lineRows = (items, badge) => (items || []).map(l => `
    <tr>
      <td>${esc(fmtD(l.date))}</td>
      <td>${esc(l.shop || prettyShop(l.description) || l.description || '')}</td>
      <td>${esc(l.description || '')}</td>
      <td style="text-align:right;font-variant-numeric:tabular-nums">${esc(fmt(Math.abs(Number(l.amount) || 0), currency))} ${Number(l.amount) < 0 ? 'IN' : 'OUT'}</td>
      <td>${esc(badge)}</td>
    </tr>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Reconciliation — ${esc(recon.account || '')} (${esc(recon.statementDate || '')})</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #161514; margin: 32px; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 20px; }
    .sub { color: #5f5b55; font-size: 13px; margin-bottom: 20px; }
    .summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 24px; border: 1px solid #d7d2ca; border-radius: 8px; padding: 14px; }
    .kpi b { display: block; font-size: 11px; text-transform: uppercase; color: #5f5b55; }
    .kpi span { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
    h2 { font-size: 14px; margin: 22px 0 8px; border-bottom: 1px solid #d7d2ca; padding-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #ece8e1; }
    th { color: #5f5b55; font-weight: 600; }
    @media print { body { margin: 12mm; } }
  </style>
</head>
<body>
  <h1>Bank Reconciliation Report</h1>
  <div class="sub">${esc(recon.account || 'Bank account')} · Statement Date: ${esc(fmtD(recon.statementDate))} · Status: ${esc(recon.status === 'locked' ? 'Locked (R)' : 'Draft / Open')}</div>
  <div class="summary">
    <div class="kpi"><b>Opening Balance</b><span>${esc(fmt(summary.openingBalance || 0, currency))}</span></div>
    <div class="kpi"><b>Statement Ending Balance</b><span>${esc(fmt(summary.endingBalance || 0, currency))}</span></div>
    <div class="kpi"><b>Cleared Balance</b><span>${esc(fmt(summary.clearedBalance || 0, currency))}</span></div>
    <div class="kpi"><b>Cleared Inflows</b><span>${esc(fmt(summary.clearedInflows || 0, currency))}</span></div>
    <div class="kpi"><b>Cleared Outflows</b><span>${esc(fmt(summary.clearedOutflows || 0, currency))}</span></div>
    <div class="kpi"><b>Difference</b><span>${esc(fmt(summary.difference || 0, currency))}</span></div>
  </div>
  <h2>Cleared Transactions (${(summary.clearedLines || []).length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Payee</th><th>Bank Text</th><th style="text-align:right">Amount</th><th>Status</th></tr></thead>
    <tbody>${lineRows(summary.clearedLines, 'Reconciled (R)') || '<tr><td colspan="5">None</td></tr>'}</tbody>
  </table>
  <h2>Uncleared Items (${(summary.unclearedLines || []).length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Payee</th><th>Bank Text</th><th style="text-align:right">Amount</th><th>Status</th></tr></thead>
    <tbody>${lineRows(summary.unclearedLines, 'Uncleared') || '<tr><td colspan="5">None</td></tr>'}</tbody>
  </table>
</body>
</html>`;
}
