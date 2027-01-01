/** Scanning one receipt into the expense form, and the review of what it read. */
import { states, getState } from '../core/store.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { _friendlyScanError } from '../lib/gemini-quota.js';
import { fmtD } from '../lib/money.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import {
  checkReceiptMath, scanDateConcern, scanMoney, scanReadChecks, scanUncertainFields, vendorFilingHabit,
  vendorHabitIndex,
} from '../lib/receipt-scan-checks.js';
import { scannedGst } from '../lib/receipt-gst.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import {
  _applyScanCategory, _applyScanCurrency, _extractReceiptFromFile, normalizeReceiptDate, _parseReceiptAmount, RECEIPT_SCAN_TIMEOUT_MS,
  _receiptScanHome,
} from './receipt-ai.js';
import { today } from '../lib/calendar-day.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { _findDuplicateExpense } from './receipt-duplicates.js';

// In-flight scan, so a second click cancels instead of hitting a dead button.
let _receiptScanAbort = null;

// ── CHECKING WHAT THE READER FOUND
// A scan used to end in a toast that was gone in three seconds, and that was
// the only place it ever said what to double-check. What the reader found is
// now checked in plain code (receipt-scan-checks.js) and the result stays on
// the form, under the scan button, until the owner closes it or picks another
// receipt: whether the figures on the receipt add up, whether it is already
// logged, whether the date makes sense, and how this shop is usually filed.


// Every past expense by who it was paid to, across the business ledger and
// every book. Built per scan (once per batch), never cached: it must reflect
// whatever was filed a minute ago.
export function _receiptHabitIndex() {
  return vendorHabitIndex(allCanonicalExpenses({ taxCenter: TAX_CENTER, states }));
}

// The expense a just-scanned receipt duplicates, or null. Same date + amount +
// currency test the batch and the email import use, against the ledger the
// form is about to write to.
function _scanLedgerDuplicate(dest, { date, amount, currency }) {
  if (!date || !(amount > 0)) return null;
  const cur = String(currency || '').toUpperCase();
  const hit = dest === 'project'
    ? (getState()?.expenses || []).find(e =>
      e.date === date &&
      Math.abs(((e.origAmount ?? e.amount) || 0) - amount) < 0.005 &&
      String(e.origCurrency || e.currency || '').toUpperCase() === cur)
    : _findDuplicateExpense({ date, amount, currency: cur });
  return hit ? { desc: hit.desc || '', date: hit.date || date } : null;
}

// Which form field each of the reader's field names lands in.
const RECEIPT_SCAN_FIELD_IDS = {
  vendor: 'descId', date: 'dateId', amount: 'amountId',
  currency: 'curId', category: 'catId', reference: 'refId',
};

// The same fields as the owner knows them, by the form's own labels.
const RECEIPT_SCAN_FIELD_WORDS = {
  vendor: 'description', date: 'date', amount: 'total',
  currency: 'currency', category: 'category', reference: 'receipt number',
};

// A field the reader was unsure of keeps an outline until the owner touches
// it. Marked after the scan's own input/change events have fired, so only a
// real edit — or a tap on one of the summary's fixes — clears it.
function _markReceiptScanField(el) {
  el.classList.add('scan-check');
  if (!el.title) {
    el.title = 'The AI wasn\'t sure about this one — check it against the receipt';
    el.dataset.scanCheckTitle = '1';
  }
  const done = () => _unmarkReceiptScanField(el);
  el.addEventListener('input', done, { once: true });
  el.addEventListener('change', done, { once: true });
}

function _unmarkReceiptScanField(el) {
  el.classList.remove('scan-check');
  if (el.dataset.scanCheckTitle) {
    el.removeAttribute('title');
    delete el.dataset.scanCheckTitle;
  }
}

/**
 * Put the scan summary away and unmark its fields — a new receipt was picked,
 * the old one removed, or the expense logged. Exported for the file pickers.
 */
export function clearReceiptScanReview(resultId) {
  const box = resultId && $(resultId);
  if (!box) return;
  box.hidden = true;
  box.textContent = '';
  // Tax read off the last receipt doesn't belong to the next one; tax typed by hand stays.
  const gst = $(resultId.replace('scan-read', 'gst'));
  if (gst?.dataset.scanned) { gst.value = ''; delete gst.dataset.scanned; }
  (box.closest('.card') || document).querySelectorAll('.scan-check').forEach(_unmarkReceiptScanField);
}

// The summary's state pill, recounted whenever a fix is taken.
function _paintReceiptScanPill(box) {
  const pill = box.querySelector('[data-scan-pill]');
  if (!pill) return;
  const warn = box.querySelectorAll('.scan-read-checks li.is-warn').length;
  const addsUp = box.dataset.addsUp === '1';
  pill.className = `pill ${warn ? 'amber' : (addsUp ? 'green' : 'gray')}`;
  pill.textContent = warn
    ? `● Check ${warn} thing${warn > 1 ? 's' : ''}`
    : (addsUp ? '✓ Adds up' : '✓ Read');
}

function _scanReadCheckItem(check) {
  const li = document.createElement('li');
  li.className = check.tone === 'warn' ? 'is-warn' : 'is-ok';
  const glyph = document.createElement('span');
  glyph.className = 'scan-read-glyph';
  glyph.setAttribute('aria-hidden', 'true');
  // The pill's own glyphs, so one strip never says "needs a look" two ways.
  glyph.textContent = check.tone === 'warn' ? '●' : '✓';
  const text = document.createElement('span');
  text.className = 'scan-read-text';
  text.textContent = check.text;
  li.append(glyph, text);
  return li;
}

// Take one of the summary's suggested figures: write it into the form exactly
// as typing it would, and turn the check into a record of what changed.
function _applyReceiptScanFix(cfg, box, fix, li) {
  const id = fix.field === 'amount' ? cfg.amountId : cfg.dateId;
  const input = id && $(id);
  if (!input) return;
  input.value = fix.value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (fix.field === 'amount') box.dataset.addsUp = '1';
  const done = _scanReadCheckItem({ tone: 'ok', text: `Changed to ${fix.label.replace(/^Use /, '')}.` });
  // The tapped button is gone with its line; keep keyboard focus on the line
  // that replaced it instead of dropping it to the top of the page.
  done.tabIndex = -1;
  li.replaceWith(done);
  done.focus();
  _paintReceiptScanPill(box);
}

/**
 * Draw the scan summary into `cfg.resultId`. Built with DOM calls, never an
 * HTML string: the shop name and reference come straight off a stranger's
 * receipt.
 */
function _renderReceiptScanReview(cfg, review) {
  const box = cfg.resultId && $(cfg.resultId);
  if (!box) return;
  const { checks = [], addsUp = false, currency = '', tax = 0, reference = '', fromMemory = false } = review;
  box.textContent = '';
  box.dataset.addsUp = addsUp ? '1' : '';
  // Shown before it is filled, so the pill's live region below exists on a
  // visible page when its words arrive and a screen reader announces them.
  box.hidden = false;

  const head = document.createElement('div');
  head.className = 'scan-read-head';
  const label = document.createElement('span');
  label.className = 'order-preview-label';
  label.textContent = 'Read from your receipt';
  // Only the state is announced, as on the order preview — not every
  // sentence and button again each time a fix is taken.
  const pill = document.createElement('span');
  pill.setAttribute('data-scan-pill', '');
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'card-x';
  close.setAttribute('aria-label', 'Close the receipt summary');
  close.title = 'Closes this summary. Nothing on the form changes, and scanning again brings it back.';
  close.textContent = '✕';
  // Focus goes back to the scan button rather than falling to the page.
  close.addEventListener('click', () => { box.hidden = true; $(cfg.btnId)?.focus(); });
  head.append(label, pill, close);
  box.append(head);

  // Figures the form has no box for: the tax paid, and the receipt number on
  // a form with no reference field.
  const figures = [];
  if (tax > 0) figures.push(['Tax on receipt', scanMoney(tax, currency)]);
  if (reference) figures.push(['Receipt no.', reference]);
  if (figures.length) {
    const row = document.createElement('div');
    row.className = 'order-preview-figures';
    for (const [name, value] of figures) {
      const cell = document.createElement('div');
      cell.className = 'order-preview-cell';
      const k = document.createElement('span');
      k.className = 'order-preview-label';
      k.textContent = name;
      const v = document.createElement('span');
      v.className = 'order-preview-value';
      v.textContent = value;
      cell.append(k, v);
      row.append(cell);
    }
    box.append(row);
  }

  if (checks.length) {
    const list = document.createElement('ul');
    list.className = 'scan-read-checks';
    for (const check of checks) {
      const li = _scanReadCheckItem(check);
      if (check.fix) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn sm';
        btn.textContent = check.fix.label;
        btn.addEventListener('click', () => _applyReceiptScanFix(cfg, box, check.fix, li));
        li.append(btn);
      }
      list.append(li);
    }
    box.append(list);
  }

  const note = document.createElement('p');
  note.className = 'hint-text scan-read-note';
  note.textContent = fromMemory
    ? 'Read instantly — this receipt was scanned before. Nothing is saved until you log the expense.'
    : 'Nothing is saved until you log the expense.';
  box.append(note);

  _paintReceiptScanPill(box);
}

// Single implementation behind both "✨ AI Scan" buttons. `cfg` names the form
// field ids; everything else is shared so the two forms can't drift apart the
// way their two hand-written prompts did. `cfg.dest` ('business' | 'project')
// says which ledger the form writes to, and `cfg.resultId` where the summary goes.
export async function _runReceiptScan(cfg) {
  const fileInput = $(cfg.fileId);
  const btn = $(cfg.btnId);

  if (_receiptScanAbort) { _receiptScanAbort.abort(); return; }
  if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
    showToast('⚠ Please attach a file first', 'warn');
    return;
  }

  const apiKey = TAX_CENTER.settings?.geminiKey
    || (cfg.keyId && $(cfg.keyId)?.value.trim())
    || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  // The Expenses tab reads every receipt picked for the expense together;
  // the other forms hold one file.
  const file = cfg.allFiles && fileInput.files.length > 1
    ? Array.from(fileInput.files)
    : fileInput.files[0];
  const oldText = btn ? btn.textContent : '';
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, RECEIPT_SCAN_TIMEOUT_MS);
  _receiptScanAbort = ac;
  // Deliberately NOT disabled — a disabled button can't receive the cancel
  // click, which is how the old one became unrecoverable when a request hung.
  if (btn) btn.textContent = 'Scanning… (tap to cancel)';
  clearReceiptScanReview(cfg.resultId);

  const shimmerFields = [cfg.descId, cfg.amountId, cfg.dateId, cfg.catId, cfg.curId]
    .map(id => id && $(id)).filter(Boolean);
  shimmerFields.forEach(el => el.classList.add('tc-field-shimmer'));

  try {
    const asOf = today();
    const parsed = await _extractReceiptFromFile(apiKey, file, {
      signal: ac.signal, asOf, home: _receiptScanHome(cfg.dest),
    });
    const applied = [];
    const warnings = [];

    const vendor = String(parsed.vendor || '').trim();
    const description = String(parsed.description || '').trim();
    const descEl = $(cfg.descId);
    if (descEl && (vendor || description)) {
      const both = vendor && description && !description.toLowerCase().includes(vendor.toLowerCase());
      descEl.value = both ? `${vendor} — ${description}` : (vendor || description);
      applied.push('description');
    }

    // Coerce before assigning: a number input rejects "1,234.56" outright and
    // becomes an EMPTY string, so a comma-formatted total used to wipe the
    // field and read as "the AI found nothing".
    const amount = _parseReceiptAmount(parsed.amount);
    const amtEl = $(cfg.amountId);
    if (amtEl && amount > 0) { amtEl.value = amount.toFixed(2); applied.push('amount'); }
    else warnings.push('amount');

    // Same trap for `type="date"`: "Mar 4, 2025" or "03/04/2025" silently
    // blanked the field.
    const date = normalizeReceiptDate(parsed.date);
    const dateEl = $(cfg.dateId);
    if (dateEl && date) { dateEl.value = date; applied.push('date'); }
    else warnings.push('date');

    const curEl = $(cfg.curId);
    const cur = _applyScanCurrency(curEl, parsed.currency);
    // The scan's GST/HST goes on the expense, even while the form doesn't show the box.
    const gstEl = cfg.gstId && $(cfg.gstId);
    if (gstEl) { gstEl.value = scannedGst(parsed, cur?.ok ? cur.code : curEl?.value) ?? ''; gstEl.dataset.scanned = '1'; }
    if (cur?.ok) applied.push('currency');
    else if (cur) warnings.push(`${cur.code} not available here`);

    // How this business has filed this shop before outranks the reader's guess:
    // the reader knows what a shop sells, the ledger knows where the owner
    // keeps it. Only categories this form offers can be a habit here.
    const catEl = $(cfg.catId);
    const offered = Array.from(catEl?.options || []).map(o => (o.value || o.textContent || '').trim());
    // The owner's own sorting rules outrank even the habit: a rule is
    // something they said, a habit only something they did.
    const rule = findExpenseRule(TAX_CENTER.expenseRules, { vendor, description }, { allowed: offered });
    const habit = !rule && vendor ? vendorFilingHabit(vendor, _receiptHabitIndex(), { allowed: offered }) : null;
    const aiCategory = EXPENSE_CATEGORIES.includes(parsed.category) ? parsed.category : '';

    // Only when there is something to categorise. inferReceiptCategory falls
    // back to "Other", so running it on an empty extraction would set a field
    // and make a scan that read nothing at all report partial success.
    const haveSubject = vendor || description || EXPENSE_CATEGORIES.includes(parsed.category);
    let chosenCategory = '';
    // A category the owner picked by hand always wins over the scan.
    const handPicked = catEl?.dataset?.handPicked === '1';
    if (haveSubject && !handPicked && _applyScanCategory(catEl, rule?.category || habit?.category || parsed.category, vendor, description)) {
      applied.push('category');
      chosenCategory = catEl.value;
    }

    const refEl = cfg.refId && $(cfg.refId);
    if (refEl && parsed.reference) { refEl.value = String(parsed.reference).trim(); applied.push('ref'); }

    // Mark the scan's choice as the picker's own value (so the change event
    // below is not mistaken for a hand-pick) and keep description typing from
    // re-sorting it until the form is reset.
    if (chosenCategory && catEl) {
      catEl.dataset.autoValue = chosenCategory;
      catEl.dataset.scanPicked = '1';
    }

    tellTheForm(cfg, catEl, chosenCategory);

    if (!applied.length) {
      showToast('⚠ Could not read that receipt — try a sharper, straighter photo', 'err');
      return;
    }
    const conf = Number(parsed.confidence);
    const lowConf = Number.isFinite(conf) && conf > 0 && conf < 0.5;

    // Everything that deserves a second look, said once, on the form.
    const currency = cur?.ok ? cur.code : String(curEl?.value || '').toUpperCase();
    /** @type {ReturnType<typeof checkReceiptMath>} */
    const math = amount > 0 ? checkReceiptMath({ ...parsed, amount }) : { status: 'unchecked' };
    const dateConcern = date ? scanDateConcern(date, asOf) : null;
    const missing = warnings.filter(w => w === 'amount' || w === 'date');
    // The boxes to outline: the AI's own doubts, plus whatever the checks
    // below question. Each one is explained by a sentence in the summary.
    const aiUnsure = scanUncertainFields(parsed);
    const explained = new Set(missing);
    if (math.status === 'before-tax' || math.status === 'mismatch') explained.add('amount');
    if (dateConcern) explained.add('date');
    if (cur && !cur.ok) explained.add('currency');
    const unexplained = [...aiUnsure].filter(f => !explained.has(f) && cfg[RECEIPT_SCAN_FIELD_IDS[f]] && $(cfg[RECEIPT_SCAN_FIELD_IDS[f]]));
    showScanResult({ cfg, parsed, applied, warnings, vendor, amount, date, cur, rule, habit, aiCategory, chosenCategory, refEl, lowConf, currency, math, dateConcern, missing, aiUnsure, explained, unexplained });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      showToast(timedOut ? '⚠ Scan timed out — check your connection and retry' : 'Scan cancelled', 'warn');
    } else {
      console.error('AI Scan Error:', e);
      showToast(`⚠ Could not read that receipt — ${_friendlyScanError(e)}`, 'err', 5200);
    }
  } finally {
    clearTimeout(timer);
    _receiptScanAbort = null;
    shimmerFields.forEach(el => el.classList.remove('tc-field-shimmer'));
    if (btn) { btn.textContent = oldText; btn.disabled = false; }
  }
}

/** Lets the form know its boxes were filled. */
function tellTheForm(cfg, catEl, chosenCategory) {
  // Writing `.value` fires nothing, so both forms' FX preview kept showing
  // the previous receipt's conversion until the user touched a field.
  for (const id of [cfg.curId, cfg.amountId, cfg.descId, cfg.dateId, cfg.catId, cfg.refId]) {
    const el = id && $(id);
    if (!el) continue;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.classList.add('tc-field-extracted');
    setTimeout(() => el.classList.remove('tc-field-extracted'), 2200);
  }
  // The Tax Centre's description box re-categorises by keyword as it is
  // typed into, and the input event above counts as typing — so "Google
  // Ads" read and filed as Marketing was quietly refiled as Software by the
  // word "google". What the scan chose stands.
  if (chosenCategory && catEl.value !== chosenCategory) catEl.value = chosenCategory;
}

/** Says what was read and what to check. */
function showScanResult({ cfg, parsed, applied, warnings, vendor, amount, date, cur, rule, habit, aiCategory, chosenCategory, refEl, lowConf, currency, math, dateConcern, missing, aiUnsure, explained, unexplained }) {
  const checks = scanReadChecks({
    math,
    dateConcern,
    date,
    duplicate: _scanLedgerDuplicate(cfg.dest, { date, amount, currency }),
    rule: rule && chosenCategory === rule.category ? rule.rule : null,
    habit: habit && chosenCategory === habit.category ? habit : null,
    habitOverrode: !!habit && chosenCategory === habit.category && habit.category !== aiCategory,
    vendor,
    currency,
    home: _receiptScanHome(cfg.dest),
    currencyAdded: cur?.added ? cur.code : '',
    currencyRefused: cur && !cur.ok ? cur.code : '',
    missing: missing.map(w => RECEIPT_SCAN_FIELD_WORDS[w]),
    unsure: unexplained.map(f => RECEIPT_SCAN_FIELD_WORDS[f]),
    lowConfidence: lowConf,
    formatDate: fmtD,
  });
  const unsure = new Set([...aiUnsure, ...explained]);
  if (lowConf) { unsure.add('amount'); unsure.add('date'); }
  for (const field of unsure) {
    const el = cfg[RECEIPT_SCAN_FIELD_IDS[field]] && $(cfg[RECEIPT_SCAN_FIELD_IDS[field]]);
    if (el) _markReceiptScanField(el);
  }
  _renderReceiptScanReview(cfg, {
    checks,
    addsUp: math.status === 'adds-up',
    currency,
    tax: _parseReceiptAmount(parsed.tax),
    // Shown in the summary only where the form has nowhere to put it.
    reference: refEl ? '' : String(parsed.reference || '').trim(),
    fromMemory: !!parsed.fromMemory,
  });

  // The old blanket "✓ Receipt data extracted" fired even when three of four
  // fields were empty, which is exactly when the user needed to look.
  // It agrees with the summary: never "✓" while the summary asks for a look.
  const needsLook = warnings.length || lowConf || checks.some(c => c.tone === 'warn');
  showToast(
    `${needsLook ? '⚠' : '✓'} Read ${applied.join(', ')}${warnings.length ? ` · check ${warnings.join(', ')}` : ''}${lowConf ? ' · low confidence' : ''}${parsed.fromMemory ? ' · remembered from an earlier scan' : ''}${needsLook && cfg.resultId && $(cfg.resultId) ? ' · see the summary under the scan button' : ''}`,
    needsLook ? 'warn' : 'ok',
    needsLook ? 4200 : 2800
  );
}
