// Every book's sales, consignment records and expenses as one spreadsheet (Settings, Backups, Download spreadsheet).
import { BOOKS, defaultState, states } from '../core/store.js';
import { toCsv } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { salePayment } from '../lib/money.js';
import { expensesWithSettlements } from '../lib/receipt-storage.js';
import { today } from '../lib/calendar-day.js';
import { showToast } from '../lib/toast.js';

function exportAllToCSV() {
  const rows = [[
    'Logged At',
    'Event ID',
    'Book',
    'Type',
    'Date',
    'Reference',
    'Channel/Store',
    'Qty',
    'Price/Rate',
    'Total/Amount Due',
    'Payment Currency',
    'Payment Amount',
    'FX Rate',
    'Converted Total',
    'Stock After',
    'Status',
    'Notes'
  ]];
  const loggedAt = new Date().toISOString();

  Object.keys(BOOKS).forEach(bid => {
    const s = states[bid] || defaultState(BOOKS[bid]);
    const bookTitle = BOOKS[bid].title;

    // History
    (s.hist || []).forEach(h => {
      // Consignment sales are mirrored into history; the ledger row below is the one record.
      if (h.consignmentLink) return;
      rows.push([
        loggedAt,
        h.id || '',
        bookTitle,
        'Order',
        h.date || '',
        h.num || '',
        h.chan || '',
        h.qty ?? '',
        h.price ?? '',
        (Number(h.qty) || 0) * (Number(h.price) || 0),
        h.payment?.currency || '',
        salePayment(h)?.amount ?? '',
        h.payment?.rate ?? '',
        h.payment?.convertedTotal ?? '',
        h.after ?? '',
        h.voided ? 'VOID' : 'OK',
        h.notes || ''
      ]);
    });

    // Ledger
    (s.ledger || []).forEach(l => {
      rows.push([
        loggedAt,
        l.id || '',
        bookTitle,
        'Consignment',
        l.date || '',
        l.event || l.type || '',
        l.storeName || '',
        l.qty ?? '',
        l.rate ?? '',
        l.amountDue ?? '',
        '',
        '',
        '',
        '',
        '',
        l.voided ? 'VOID' : (l.status || 'OK'),
        l.notes || ''
      ]);
    });

    // Expenses
    expensesWithSettlements(s).forEach(e => {
      rows.push([
        loggedAt,
        e.id || '',
        bookTitle,
        'Expense',
        e.date || '',
        e.cat || 'Expense',
        e.ref || '',
        '',
        '',
        e.amount ?? '',
        '',
        '',
        '',
        '',
        '',
        e.received ? 'RECEIVED' : 'PENDING',
        e.desc || ''
      ]);
    });
  });

  if (rows.length === 1) { showToast('No records to export', 'warn'); return; }

  downloadCsv(toCsv(rows), `lyrical-records-export-${today()}.csv`);
  showToast('✓ CSV Export downloaded');
}

export { exportAllToCSV };
