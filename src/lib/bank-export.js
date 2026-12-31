// Pure formula-safe CSV and printable Reconciliation Report formatters for Bank Check.

import { toCsv } from './csv.js';
import { escapeHtml } from './html.js';
import { fmt } from './money.js';
import { fmtPaperD } from './dates.js';
import { printPage, printTiles } from './print-look.js';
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
  const cash = (n) => fmt(n || 0, currency);
  const lineRows = (items) => (items || []).map(l => {
    const who = l.shop || prettyShop(l.description) || l.description || '';
    return `<tr><td class="none">${esc(fmtPaperD(l.date))}</td><td><strong>${esc(who)}</strong>${l.description && l.description !== who ? `<small>${esc(l.description)}</small>` : ''}</td>
      <td class="n">${Number(l.amount) < 0 ? '<span class="in">Money in</span>' : ''}</td><td class="n strong">${Number(l.amount) < 0 ? '+' : ''}${esc(cash(Math.abs(Number(l.amount) || 0)))}</td></tr>`;
  }).join('');
  const list = (heading, items) => `<h2>${heading} <small>${(items || []).length}</small></h2>
    ${(items || []).length ? `<table><thead><tr><th>Date</th><th>Who</th><th></th><th class="n">Amount</th></tr></thead><tbody>${lineRows(items)}</tbody></table>` : '<p class="none">None</p>'}`;
  const off = Math.abs(Number(summary.difference) || 0) >= 0.005;

  return printPage({
    title: `Bank check, ${recon.account || 'Bank account'}, ${recon.statementDate || ''}`,
    heading: 'Bank check report', when: recon.account || 'Bank account',
    about: `Statement of ${fmtPaperD(recon.statementDate)}. ${recon.status === 'locked' ? 'Finished and locked' : 'Still open'}`,
    body: `${printTiles([
      { label: 'Opening balance', value: cash(summary.openingBalance) },
      { label: 'Money in', value: cash(summary.clearedInflows), tint: 'sky' },
      { label: 'Money out', value: cash(summary.clearedOutflows), tint: 'lilac' },
      { label: 'Balance worked out', value: cash(summary.clearedBalance), note: 'Opening, plus money in, less money out' },
      { label: 'Balance on the statement', value: cash(summary.endingBalance) },
      { label: 'Difference', value: cash(summary.difference), tint: off ? 'apricot' : 'mint', note: off ? 'Not matching yet' : 'It adds up' },
    ])}
    ${list('Matched to the statement', summary.clearedLines)}
    ${list('Not on the statement yet', summary.unclearedLines)}`,
  });
}
