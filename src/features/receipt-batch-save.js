// Saving the receipts: the business ledger or the book they belong to.
import { changeBook } from '../actions/change-book.js';
import { _fxRateCache, fetchLiveRate, resolveExpenseRate } from '../core/exchange-rates.js';
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { activeBook, getBook } from '../core/store.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { cloud } from '../data/cloud.js';
import { addLog } from '../lib/busy-button.js';
import { today } from '../lib/calendar-day.js';
import { reportClientError } from '../lib/client-errors.js';
import { $ } from '../lib/dom.js';
import { confirmDialog } from '../lib/modal.js';
import { fmt, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { typedGst } from '../lib/receipt-gst.js';
import { showToast } from '../lib/toast.js';
import { _batchExpenseProgress, _repaintBatchExpenseStatuses, closeBatchExpenseModal, renderBatchExpenseRows } from './receipt-batch-rows.js';
import { _batchExpenseDescription, _batchExpenseDuplicate, batch } from './receipt-batch-state.js';
import { _buildDuplicateExpenseIndex } from './receipt-duplicates.js';
import { saveReceiptBestEffort, uploadReceiptToCloud } from './receipt-files.js';
import { notifyPublisherSubmission } from './sheets-bridge.js';
import { renderTaxCenter } from './taxcentre-door.js';

/** Warm every rate the batch will need in one go, instead of one await per row. */
async function _warmBatchExpenseRates(currencies, target) {
  const to = String(target || 'CAD').toUpperCase();
  const needed = Array.from(new Set(currencies.map(c => String(c || to).toUpperCase())))
    .filter(c => c !== to && !_fxRateCache[`${c}_${to}`]);
  if (!needed.length) return;
  await Promise.all(needed.map(c => fetchLiveRate(c, to).catch(() => null)));
}

export async function submitBatchExpenses() {
  if (batch.busy) { showToast('⚠ Still working — hang on', 'warn'); return; }
  const rows = batch.rows.filter(r => r.include !== false);
  if (!rows.length) { showToast('⚠ Nothing selected to log', 'warn'); return; }

  // An expense with no amount or no name is one the owner can't find again.
  // Refuse the batch and point at the rows rather than quietly dropping them.
  const invalid = rows.filter(r => !(Number(r.amount) > 0) || !_batchExpenseDescription(r));
  if (invalid.length) {
    invalid.forEach(r => { r.error = 'Needs a description and an amount'; });
    _repaintBatchExpenseStatuses();
    showToast(`⚠ ${invalid.length} row${invalid.length > 1 ? 's need' : ' needs'} a description and an amount`, 'warn', 4600);
    return;
  }

  const dupIndex = batch.dest === 'business' ? _buildDuplicateExpenseIndex() : null;
  const dupes = rows.filter(r => _batchExpenseDuplicate(r, dupIndex) === 'ledger');
  if (dupes.length) {
    const proceed = await confirmDialog(
      `${dupes.length} of these already look like expenses in your ledger (same date, same amount). Log them again anyway?`,
      { title: 'Possible duplicates', okLabel: 'Log them all', cancelLabel: 'Let me deselect them' }
    );
    if (!proceed) return;
  }

  batch.busy = true;
  const submit = $('bx-submit-btn');
  if (submit) { submit.disabled = true; submit.textContent = 'Logging…'; }
  let posted;
  try {
    posted = batch.dest === 'business'
      ? await _postBatchToBusinessLedger(rows)
      : await _postBatchToProjectLedger(rows);
  } catch (e) {
    // Anything the per-row handling didn't catch — a failed ledger write, a
    // dead connection. The rows stay staged so the batch can be retried
    // rather than retyped from the receipts all over again.
    console.error('Batch expense logging failed:', e);
    reportClientError('batch-expense-log-failed', e && e.message, { stack: e && e.stack });
    batch.busy = false;
    _batchExpenseProgress(0, 0, '');
    renderBatchExpenseRows();
    showToast('⚠ Could not log this batch — nothing was lost, try again', 'err', 6000);
    return;
  }
  batch.busy = false;

  const bits = [];
  if (posted.logged) bits.push(`✓ Logged ${posted.logged} expense${posted.logged > 1 ? 's' : ''}${posted.pending ? ' for approval' : ''}`);
  if (posted.failed) bits.push(`${posted.failed} could not be saved`);
  showToast(bits.join(' · ') || 'Nothing logged', posted.failed ? 'err' : 'ok', posted.failed ? 6000 : 3200);

  // Receipts are the part an accountant asks for, so never let a "✓ Logged"
  // imply they all landed. The expenses are in either way — say which ones
  // still need a file, and where to attach it.
  if (posted.receiptsLost) {
    showToast(
      `⚠ ${posted.receiptsLost} receipt${posted.receiptsLost > 1 ? 's' : ''} could not be saved — the expense${posted.receiptsLost > 1 ? 's are' : ' is'} logged, attach the file from the ledger row`,
      'err', 7000
    );
  }

  if (posted.failed) {
    // Keep only what didn't make it, so a retry can't double-post the rest.
    batch.rows = batch.rows.filter(r => posted.failedUids.has(r.uid));
    _batchExpenseProgress(0, 0, '');
    renderBatchExpenseRows();
    if (submit) submit.disabled = false;
    return;
  }
  _batchExpenseProgress(0, 0, '');
  closeBatchExpenseModal();
}

/** The GST/HST read off a row's receipt, unless its total was since changed to less than that. */
const gstOf = (row) => { const gst = row.gst == null ? null : typedGst(row.gst, row.amount); return gst == null ? {} : { gst }; };

/** Post the batch into the Tax Centre's operating ledger. Publisher only. */
async function _postBatchToBusinessLedger(rows) {
  const base = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  await _warmBatchExpenseRates(rows.map(r => r.currency), base);

  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const trip = ($('bx-trip')?.value || '').trim();
  let logged = 0, receiptsLost = 0, done = 0;
  const entries = [];
  // One base per batch plus the row's own offset. A bare Date.now() per row
  // collides whenever two saves land in the same millisecond, and every ledger
  // action — edit, delete, attach a receipt — addresses a row by this id.
  const idBase = Date.now() + Math.floor(Math.random() * 100000);

  for (const row of rows) {
    _batchExpenseProgress(done, rows.length, 'Logged');
    const currency = String(row.currency || base).toUpperCase();
    const amount = Number(row.amount) || 0;
    const desc = _batchExpenseDescription(row);
    const cat = row.category || 'Other';

    let receipt = '';
    if (row.file) {
      const saved = await saveReceiptBestEffort(row.file, 'General', { date: row.date, desc, cat, amount, currency });
      receipt = saved.ref;
      if (saved.storage === 'none') receiptsLost++;
      else if (saved.storage === 'cloud') row._cloud = true;
    }

    // The rate warmed for this batch (_warmBatchExpenseRates). None to be had
    // means no converted value yet, flagged and filled in by the Tax Centre
    // once online — not a silent 1:1.
    // The rate published for the receipt's own date, as on the manual form.
    const fxRate = currency === base ? 1 : (await resolveExpenseRate(currency, row.date || today(), base).catch(() => 0));
    /** @type {import('../types/ledger').ExpenseRow} */
    const entry = {
      id: idBase + logged,
      desc, cat, currency, amount, fxRate: fxRate || null,
      baseAmount: fxRate ? roundCents(amount * fxRate) : null,
      ...(fxRate ? {} : { fxMissing: true }),
      date: row.date || today(),
      ref: row.reference || '',
      receipt,
      trip,
      ...gstOf(row),
    };
    // What the Tax Centre reads when it counts receipts still waiting to come
    // down from the cloud into the folder.
    if (row._cloud) entry.receiptCloudAt = new Date().toISOString();
    entries.push(entry);
    logged++;
    done++;
    _batchExpenseProgress(done, rows.length, 'Logged');
  }

  // Newest-first, matching how a single submit lands them.
  entries.reverse().forEach(e => TAX_CENTER.businessExpenses.unshift(e));
  await saveTaxCenter();
  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return { logged, failed: 0, failedUids: new Set(), receiptsLost, pending: false };
}

/** Post the batch into the active book's own expense ledger. */
async function _postBatchToProjectLedger(rows) {
  // Kept from the start: the rates and receipts below take a while, and another book may be open by the end.
  const bookId = activeBook;
  const book = getBook();
  const native = getBookCurrencyCode(book);
  await _warmBatchExpenseRates(rows.map(r => r.currency), native);
  await _warmBatchExpenseRates([native, ...rows.map(r => r.currency)], 'CAD');

  const author = isAuthor();

  let logged = 0, receiptsLost = 0, done = 0;
  const failedUids = new Set();
  const entries = [];
  const idBase = Date.now() + Math.floor(Math.random() * 100000);

  for (const row of rows) {
    _batchExpenseProgress(done, rows.length, 'Logged');
    const origCurrency = String(row.currency || native).toUpperCase();
    const origAmount = Number(row.amount) || 0;
    const cat = row.category || 'Other';

    // Same conversion the single-expense form does: convert into the book's
    // own currency when a rate is available, and keep the currency actually
    // paid in the description so the ledger still shows what left the account.
    let amount = origAmount;
    let currency = native;
    let fxNote = '';
    let fxRate = null;
    if (origCurrency !== native) {
      // The rate for the receipt's own date, as the business side of this sheet
      // and the single-expense form use. Today's rate would value a back-dated
      // receipt at the wrong amount.
      const rate = await resolveExpenseRate(origCurrency, row.date || today(), native).catch(() => 0);
      if (rate) { amount = origAmount * rate; fxRate = rate; fxNote = ` (Paid ${origCurrency} ${origAmount.toFixed(2)})`; }
      else { currency = origCurrency; }
    }
    const desc = _batchExpenseDescription(row) + fxNote;

    let receipt = '';
    if (row.file) {
      if (author) {
        try {
          receipt = await uploadReceiptToCloud(row.file, bookId);
        } catch (e) {
          console.error('Batch receipt upload failed', e);
        }
      } else {
        const saved = await saveReceiptBestEffort(row.file, book.title, {
          date: row.date, desc, cat, amount: origAmount, currency: origCurrency, book: book.title
        });
        receipt = saved.ref;
        if (saved.storage === 'cloud') row._cloud = true;
      }
      if (!receipt) receiptsLost++;
    }

    // The CAD rate for the receipt's own date, never today's cached one.
    const cadRate = currency === 'CAD' ? 1
      : ((await resolveExpenseRate(currency, row.date || today(), 'CAD').catch(() => 0)) || null);
    /** @type {import('../types/ledger').ExpenseRow} */
    const entry = {
      id: idBase + logged,
      desc, cat, amount, currency, origAmount, origCurrency,
      date: row.date || today(),
      ref: row.reference || '',
      receipt,
      fxRate,
      ...gstOf(row),
      // No CAD rate known: leave the CAD value empty so the Tax Centre converts
      // it at the expense's date's rate, rather than booking it 1:1.
      baseAmount: cadRate ? roundCents(amount * cadRate) : null,
      ...(cadRate ? {} : { fxMissing: true })
    };
    if (row._cloud || (author && receipt)) entry.receiptCloudAt = new Date().toISOString();

    if (author) {
      try {
        await cloud.submitActivity(bookId, 'expenses', entry);
        addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)} (Submitted)`, 'ok');
        logged++;
      } catch (e) {
        console.error('Batch submission error:', e);
        reportClientError('batch-expense-submit-failed', e && e.message, { stack: e && e.stack });
        failedUids.add(row.uid);
      }
    } else {
      entries.push(entry);
      addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)}`, 'ok');
      logged++;
    }
    done++;
    _batchExpenseProgress(done, rows.length, 'Logged');
  }

  if (entries.length) {
    await changeBook(bookId, 'Expenses added', (now) => { (now.expenses ||= []).unshift(...entries); }).saved;
  }
  if (author && logged) {
    // One alert for the pile. Sending the publisher an email per receipt is
    // how a batch of fourteen turns into fourteen ignored notifications.
    const cats = Array.from(new Set(rows.map(r => r.category || 'Other')));
    let minDate = '', maxDate = '';
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i].date;
      if (!d) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
    await notifyPublisherSubmission('Expense approval', {
      batch: `${logged} expenses`,
      categories: cats,
      dates: `${minDate} → ${maxDate}`
    }, `${logged} expenses submitted for approval`);
  }
  screens.renderExpenses();
  screens.updateDash();
  return { logged, failed: failedUids.size, failedUids, receiptsLost, pending: author };
}
