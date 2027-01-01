// Reading the receipts with the AI, a few at a time.
import { TAX_CENTER } from '../core/tax-book.js';
import { today } from '../lib/calendar-day.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { $ } from '../lib/dom.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { _friendlyScanError } from '../lib/gemini-quota.js';
import { fmtD } from '../lib/money.js';
import { scannedGst } from '../lib/receipt-gst.js';
import { checkReceiptMath, isCurrencyCode, scanDateConcern, scanMoney, scanUncertainFields, vendorFilingHabit } from '../lib/receipt-scan-checks.js';
import { showToast } from '../lib/toast.js';
import { _runExtractionPool } from './email-receipt-read.js';
import { _extractReceiptFromFile, _parseReceiptAmount, inferReceiptCategory, normalizeReceiptDate } from './receipt-ai.js';
import { _batchExpenseProgress, _paintBatchExpenseRow, _repaintBatchExpenseStatuses, _updateBatchExpenseSummary } from './receipt-batch-rows.js';
import { _batchExpenseCategories, _batchExpenseCurrencies, _batchExpenseDefaultCurrency, _batchExpenseRow, batch } from './receipt-batch-state.js';
import { _receiptHabitIndex } from './receipt-scan.js';

// Receipts read in parallel. Three was the safe number back when a rate limit
// meant every worker independently retried into the same congestion window.
// _geminiNoteThrottle now pauses the whole pool together on the first 429, so
// the pile can move faster and still back off as one when it needs to.
const BATCH_SCAN_CONCURRENCY = 5;

/**
 * Copy one Gemini reading onto a row, keeping whatever it couldn't determine.
 * `habits` is the vendorHabitIndex() for the run, built once for the pile.
 */
function _applyBatchScanResult(row, parsed, habits = null) {
  const vendor = String(parsed.vendor || '').trim();
  const description = String(parsed.description || '').trim();
  const amount = _parseReceiptAmount(parsed.amount);
  const date = normalizeReceiptDate(parsed.date);
  const warn = [];

  if (vendor) row.vendor = vendor;
  if (description) row.description = description;
  if (amount > 0) row.amount = amount.toFixed(2); else warn.push('amount');
  if (date) row.date = date; else warn.push('date');

  // Any real currency is kept: the row's dropdown gains it as an option (see
  // _paintBatchExpenseRow) and both ledgers convert it when the pile is logged.
  // Only a code that is not a currency at all is refused.
  const want = String(parsed.currency || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (want && (_batchExpenseCurrencies().includes(want) || isCurrencyCode(want))) row.currency = want;
  else if (want) warn.push(`currency (${want})`);

  // How this shop has been filed before outranks the reader's guess, the same
  // as on the single-receipt form.
  const cats = _batchExpenseCategories();
  const rule = findExpenseRule(TAX_CENTER.expenseRules, { vendor, description }, { allowed: cats });
  const habit = !rule && vendor && habits ? vendorFilingHabit(vendor, habits, { allowed: cats }) : null;
  const cat = rule ? rule.category : habit ? habit.category
    : (cats.includes(parsed.category) ? parsed.category : inferReceiptCategory(vendor, description));
  // A category the owner picked by hand always wins over rules, habit or AI.
  if (cat && cats.includes(cat) && !row.categoryPicked) row.category = cat;

  if (parsed.reference) row.reference = String(parsed.reference).trim();

  const conf = Number(parsed.confidence);
  row.confidence = Number.isFinite(conf) ? conf : null;
  row.scanFlags = [];
  row.gst = scannedGst(parsed, row.currency);
  // Nothing usable came back at all — say so on the row rather than leaving it
  // looking scanned-and-empty, which reads as "the receipt had no total".
  if (!vendor && !description && amount <= 0 && !date) {
    row.status = 'failed';
    row.error = 'Nothing readable — try a sharper photo, or type it in';
    return;
  }
  row.status = 'scanned';

  // The reader's own doubts, and what the arithmetic and calendar say, as short
  // flags on the row. A flag tied to a field goes away when that field is edited.
  for (const field of scanUncertainFields(parsed)) {
    if ((field === 'amount' || field === 'date') && !warn.includes(field)) warn.push(field);
  }
  const cur = String(row.currency || '').toUpperCase();
  /** @type {ReturnType<typeof checkReceiptMath>} */
  const math = amount > 0 ? checkReceiptMath({ ...parsed, amount }) : { status: 'unchecked' };
  if (math.status === 'before-tax') {
    row.scanFlags.push({
      field: 'amount', text: `may be before tax — with tax it is ${scanMoney(math.expected, cur)}`,
      fix: { field: 'amount', value: math.expected.toFixed(2), label: `Use ${scanMoney(math.expected, cur)}` },
    });
  } else if (math.status === 'mismatch') {
    row.scanFlags.push({ field: 'amount', text: `receipt figures add up to ${scanMoney(math.expected, cur)}, not ${scanMoney(amount, cur)}` });
  }
  const dateConcern = date ? scanDateConcern(date, today()) : null;
  if (dateConcern?.kind === 'future') {
    row.scanFlags.push({
      field: 'date', text: 'date is in the future',
      ...(dateConcern.suggestion
        ? { fix: { field: 'date', value: dateConcern.suggestion, label: `Use ${fmtD(dateConcern.suggestion)}` } }
        : {}),
    });
  } else if (dateConcern?.kind === 'old') {
    row.scanFlags.push({ field: 'date', text: 'date is over two years ago' });
  }
  if (rule && row.category === rule.category) row.scanFlags.push({ field: 'category', tone: 'note', text: `sorted by your rule for "${rule.rule.match}"` });
  if (habit && row.category === habit.category) row.scanFlags.push({ field: 'category', tone: 'note', text: `filed like your other ${vendor} receipts` });
  row.error = warn.length ? `check ${warn.join(', ')}` : '';
}

// "check amount, date" with one field taken out, once the owner has dealt with it.
function _batchErrorWithout(error, field) {
  const text = String(error || '');
  if (!text.startsWith('check ')) return text;
  const left = text.slice(6).split(', ').filter(f => f !== field);
  return left.length ? `check ${left.join(', ')}` : '';
}

/** Take one of a row's suggested fixes (the "Use …" button beside a flag). */
export function applyBatchScanFix(uid, index) {
  const row = _batchExpenseRow(uid);
  const flag = row?.scanFlags?.[index];
  if (!flag?.fix) return;
  const field = flag.fix.field;
  row[field] = flag.fix.value;
  row.scanFlags = row.scanFlags.filter(f => f.field !== field);
  row.error = _batchErrorWithout(row.error, field);
  _paintBatchExpenseRow(row);
}

export async function scanAllBatchExpenses(force) {
  if (batch.scanAbort) { batch.scanAbort.abort(); return; }
  const targets = batch.rows.filter(r => r.file && (force || r.status !== 'scanned'));
  if (!targets.length) { showToast('⚠ No receipts left to read', 'warn'); return; }

  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  const btn = $('bx-scan-btn');
  const ac = new AbortController();
  batch.scanAbort = ac;
  batch.busy = true;
  // A whole pile takes as long as it takes, so the only bound worth having is
  // the owner's — the button stays live so it can cancel.
  if (btn) { btn.textContent = 'Reading… (tap to cancel)'; btn.disabled = false; }

  targets.forEach(r => { r.status = 'scanning'; r.error = ''; });
  _repaintBatchExpenseStatuses();

  let done = 0;
  _batchExpenseProgress(0, targets.length, 'Read');
  const readOpts = { signal: ac.signal, asOf: today(), home: _batchExpenseDefaultCurrency() };
  const habits = _receiptHabitIndex();

  try {
    const results = await _runExtractionPool(targets, BATCH_SCAN_CONCURRENCY, async (row) => {
      const parsed = await _extractReceiptFromFile(apiKey, row.file, readOpts);
      _applyBatchScanResult(row, parsed, habits);
      _paintBatchExpenseRow(row);
      _batchExpenseProgress(++done, targets.length, 'Read');
      return true;
    });

    const failed = results.filter(r => r && !r.ok);
    failed.forEach(r => {
      r.item.status = 'failed';
      r.item.scanFlags = [];
      // Shown on the row itself, where there is no room and no console to
      // fall back on, so it gets the plain-language version too.
      r.item.error = (r.error ? _friendlyScanError(r.error) : 'Could not read this one').slice(0, 90);
    });
    _repaintBatchExpenseStatuses();

    const ok = targets.length - failed.length;
    showToast(
      failed.length
        ? `Read ${ok} of ${targets.length} — ${failed.length} need${failed.length > 1 ? '' : 's'} typing in by hand`
        : `✓ Read all ${ok} receipt${ok > 1 ? 's' : ''} — check the totals before logging`,
      failed.length ? 'warn' : 'ok',
      failed.length ? 5200 : 3600
    );
  } catch (e) {
    if (e && e.name === 'AbortError') {
      // Rows still queued behind the cancel never got a reading; put them back
      // rather than leaving them stuck reading forever.
      batch.rows.forEach(r => { if (r.status === 'scanning') r.status = 'ready'; });
      _repaintBatchExpenseStatuses();
      showToast('Scan cancelled', 'warn');
    } else {
      console.error('Batch scan error:', e);
      showToast(`⚠ Could not read these receipts — ${_friendlyScanError(e)}`, 'err', 5200);
    }
  } finally {
    batch.scanAbort = null;
    batch.busy = false;
    _batchExpenseProgress(0, 0, '');
    if (btn) btn.disabled = false;
    _updateBatchExpenseSummary();
  }
}

export async function rescanBatchExpenseRow(uid) {
  const row = _batchExpenseRow(uid);
  if (!row || !row.file) return;
  if (batch.scanAbort) { showToast('⚠ A scan is already running', 'warn'); return; }
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  const ac = new AbortController();
  batch.scanAbort = ac;
  row.status = 'scanning'; row.error = '';
  _repaintBatchExpenseStatuses();
  try {
    const parsed = await _extractReceiptFromFile(apiKey, row.file, {
      signal: ac.signal, asOf: today(), home: _batchExpenseDefaultCurrency(),
    });
    _applyBatchScanResult(row, parsed, _receiptHabitIndex());
    _paintBatchExpenseRow(row);
  } catch (e) {
    row.status = 'failed';
    row.scanFlags = [];
    row.error = (e && e.name === 'AbortError') ? 'Cancelled' : String(e?.message || e).slice(0, 90);
    _repaintBatchExpenseStatuses();
  } finally {
    batch.scanAbort = null;
  }
}
