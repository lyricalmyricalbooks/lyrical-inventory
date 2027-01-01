// ── BOOK CURRENCY RESTATEMENT ────────────────────────────────────────────────
// Changing a book's currency is not a cosmetic edit. Every monetary number on
// the book is stored as a bare Number whose currency is inferred from
// `book.currency` at render time, so flipping that field retroactively
// re-denominates the entire history: a €32 sale becomes a CA$32 sale, revenue
// and artist tiers shift by the FX gap, and nothing warns you. This dialog
// stands in the way of that, and doubles as the repair tool for a book where it
// already happened.
import { BOOKS, activeBook, getBook, getState, states } from '../core/store.js';
import { pushAllToSheets } from './sheets-bridge.js';
import {
  appendCurrencyLog, applyCurrencyChange, bookCurrencyCode, collectNativeAmounts, describePlan, detectCurrencyMismatch,
  planCurrencyChange, stampNativeCurrency,
} from '../lib/currency-migration.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { fmt, fmtD, getSym, normalizeCurrencyCode } from '../lib/money.js';
import { fetchHistoricalRate, fetchLiveRate } from '../core/exchange-rates.js';
import { saveCatalogWithDeletions } from '../core/catalogue.js';
import { renderAll, renderCurrent } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { recomputeAfters } from '../core/recompute.js';
import { saveState } from '../core/book-saves.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

let _ccCtx = null;

// Rates keyed by the entry date they apply to. Populated on demand from the FX
// APIs; '' is the key for undated records (rollups, list price, store balances).
export async function _ccFetchRates(from, to, dates) {
  const out = {};
  const live = await fetchLiveRate(from, to);
  if (live && live.rate) out[''] = live.rate;
  // Sequential and deduped: a book with 200 sales usually spans a few dozen
  // distinct days, and firing them all at once gets us rate-limited.
  for (const d of dates) {
    const r = await fetchHistoricalRate(from, to, d);
    // A missed date is left unset so _ccRateFor falls back to the rate in the
    // box, which the owner may have retyped.
    if (r && r.rate) out[d] = r.rate;
  }
  return out;
}

function _ccRateFor(date) {
  if (!_ccCtx) return 0;
  if (_ccCtx.rateMode === 'flat') return _ccCtx.flatRate || 0;
  const byDate = _ccCtx.rates || {};
  // Undated records and any date the FX API couldn't serve fall back to the
  // rate in the box (prefilled with the live rate, but the owner may retype
  // it), so a weekend sale or an offline lookup never silently drops an amount
  // out of the conversion.
  return (date && byDate[date]) || _ccCtx.flatRate || byDate[''] || 0;
}

// Build the plan for the current dialog state. Book-level fields the user
// retyped in the same save are excluded: if they changed the currency AND typed
// a new list price, that price is already in the new currency and converting it
// would double the move.
function _ccBuildPlan() {
  if (!_ccCtx) return null;
  const manual = _ccCtx.manualBookFields || [];
  return planCurrencyChange({
    state: _ccCtx.state,
    book: _ccCtx.book,
    from: _ccCtx.from,
    to: _ccCtx.to,
    rateFor: _ccRateFor,
    skip: (f) => f.scope === 'book' && manual.includes(f.label),
  });
}

export function onCurrencyModeChange() {
  const relabel = $('cc-mode-relabel')?.checked;
  const rateBlock = $('cc-rate-block');
  if (rateBlock) rateBlock.style.display = relabel ? 'none' : '';
  refreshCurrencyPreview();
}

export async function onCurrencyRateModeChange() {
  if (!_ccCtx) return;
  _ccCtx.rateMode = $('cc-rate-mode')?.value || 'historical';
  const note = $('cc-rate-note');
  if (_ccCtx.rateMode === 'historical' && !_ccCtx.ratesLoaded) {
    if (note) note.textContent = 'Looking up the rate for each entry date…';
    _ccCtx.rates = await _ccFetchRates(_ccCtx.from, _ccCtx.to, _ccCtx.dates);
    _ccCtx.ratesLoaded = true;
  }
  _ccUpdateRateNote();
  refreshCurrencyPreview();
}

function _ccUpdateRateNote() {
  const note = $('cc-rate-note');
  if (!note || !_ccCtx) return;
  if (_ccCtx.rateMode === 'flat') {
    note.textContent = `Every amount moves at the same rate. Good when you simply re-priced the book in ${_ccCtx.to}.`;
    return;
  }
  const resolved = _ccCtx.dates.filter(d => (_ccCtx.rates || {})[d]).length;
  note.textContent = resolved
    ? `Each entry converts at the ${_ccCtx.from}→${_ccCtx.to} rate on its own date (${resolved} of ${_ccCtx.dates.length} dates found). The rate above covers undated figures and any date the lookup missed.`
    : `No rates could be fetched — you may be offline. Type a rate above and every amount will use it.`;
}

export function refreshCurrencyPreview() {
  const host = $('cc-preview');
  if (!host || !_ccCtx) return;
  const applyBtn = $('cc-apply');

  if ($('cc-mode-relabel')?.checked) {
    const count = collectNativeAmounts(_ccCtx.state, _ccCtx.book).length;
    host.innerHTML = `<div class="cc-preview-empty">No number will change. ${count} amount${count === 1 ? '' : 's'} will simply be marked as already being in <strong>${escapeHtml(_ccCtx.to)}</strong>.</div>`;
    if (applyBtn) { applyBtn.disabled = false; applyBtn.textContent = 'Relabel'; }
    return;
  }

  _ccCtx.flatRate = parseFloat($('cc-rate')?.value) || 0;
  const plan = _ccBuildPlan();
  _ccCtx.plan = plan;

  if (!plan || plan.changes.length === 0) {
    host.innerHTML = `<div class="cc-preview-empty">${escapeHtml(describePlan(plan) || 'Enter a rate to see what will change.')}</div>`;
    if (applyBtn) { applyBtn.disabled = true; applyBtn.textContent = 'Convert'; }
    return;
  }

  const MAX = 40;
  const shown = plan.changes.slice(0, MAX);
  const more = plan.changes.length - shown.length;
  const fromSym = getSym(plan.from), toSym = getSym(plan.to);

  host.innerHTML = `
    <div class="cc-preview-head">
      <span>${escapeHtml(describePlan(plan))}</span>
      <strong>${escapeHtml(fmt(plan.totalBefore, fromSym))} → ${escapeHtml(fmt(plan.totalAfter, toSym))}</strong>
    </div>
    <div class="cc-preview-scroll">
      <table class="cc-preview-tbl">
        <thead><tr><th>What</th><th class="r">Rate</th><th class="r">Before</th><th class="r">After</th></tr></thead>
        <tbody>
          ${shown.map(c => `<tr>
            <td>${escapeHtml(c.field.label)}${c.field.date ? ` <span class="muted-note">${escapeHtml(fmtD(c.field.date))}</span>` : ''}</td>
            <td class="r muted-note">${c.rate.toFixed(4)}</td>
            <td class="r cc-before">${escapeHtml(fmt(c.before, fromSym))}</td>
            <td class="r cc-after">${escapeHtml(fmt(c.after, toSym))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    ${more > 0 ? `<p class="field-note">…and ${more} more amount${more === 1 ? '' : 's'}.</p>` : ''}`;
  if (applyBtn) { applyBtn.disabled = false; applyBtn.textContent = 'Convert'; }
}

// Open the dialog and resolve with the chosen action, or null when cancelled.
// Resolving does NOT mutate anything — the caller applies the result, so a
// cancel at any point leaves the book exactly as it was.
export function openCurrencyChangeDialog({ book, state, from, to, manualBookFields = [], title, intro }) {
  const fromCode = normalizeCurrencyCode(from, 'CAD');
  const toCode = normalizeCurrencyCode(to, 'CAD');

  const dates = [...new Set(
    collectNativeAmounts(state, book).map(f => f.date).filter(Boolean)
  )].sort();

  _ccCtx = {
    book, state, from: fromCode, to: toCode, manualBookFields,
    dates, rates: {}, ratesLoaded: false, rateMode: 'historical', flatRate: 0, plan: null,
  };

  if ($('cc-title')) $('cc-title').textContent = title || 'Change book currency';
  if ($('cc-intro')) $('cc-intro').textContent = intro || '';
  if ($('cc-rate-pair')) $('cc-rate-pair').textContent = `${fromCode} → ${toCode}`;
  if ($('cc-rate')) $('cc-rate').value = '';
  if ($('cc-rate-mode')) $('cc-rate-mode').value = 'historical';
  if ($('cc-mode-convert')) $('cc-mode-convert').checked = true;
  if ($('cc-mode-relabel')) $('cc-mode-relabel').checked = false;
  if ($('cc-mode-convert-sub')) {
    $('cc-mode-convert-sub').textContent =
      `Restate every ${fromCode} figure into ${toCode} at an exchange rate — prices, totals, ledger, store balances and payouts all move together.`;
  }
  if ($('cc-mode-relabel-sub')) {
    $('cc-mode-relabel-sub').textContent =
      `Leave every figure exactly as it is and just mark it as ${toCode}. Use this only when the amounts were always ${toCode} and the symbol was wrong.`;
  }
  onCurrencyModeChange();

  return new Promise(resolve => {
    const ok = $('cc-apply'), cancel = $('cc-cancel'), overlay = $('m-currency-change');
    if (!ok || !cancel || !overlay) { resolve(null); return; }

    const cleanup = (result) => {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      overlay.removeEventListener('modal-close', onCancel);
      closeM('currency-change');
      resolve(result);
    };
    const onOk = () => {
      if ($('cc-mode-relabel')?.checked) { cleanup({ mode: 'relabel', to: toCode, from: fromCode }); return; }
      refreshCurrencyPreview();
      const plan = _ccCtx && _ccCtx.plan;
      if (!plan || plan.changes.length === 0) {
        showToast('⚠ Enter an exchange rate first', 'warn');
        $('cc-rate')?.focus();
        return;
      }
      cleanup({ mode: 'convert', to: toCode, from: fromCode, plan });
    };
    const onCancel = () => cleanup(null);

    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    overlay.addEventListener('modal-close', onCancel);

    openM('currency-change');
    // Prefill the live rate in the background so the common case is one click.
    fetchLiveRate(fromCode, toCode).then(r => {
      if (!_ccCtx || _ccCtx.from !== fromCode) return;   // dialog moved on
      if (r && r.rate) {
        _ccCtx.rates[''] = r.rate;
        const el = $('cc-rate');
        if (el && !el.value) { el.value = r.rate.toFixed(4); }
        _ccCtx.flatRate = r.rate;
      }
      onCurrencyRateModeChange();
    });
  });
}

// Persist a dialog result onto a book + its state, including the audit log.
export function applyCurrencyResult(result, book, state) {
  if (!result) return null;
  if (result.mode === 'relabel') {
    const stamped = stampNativeCurrency(state, book, result.to);
    appendCurrencyLog(book, { from: result.from, to: result.to, mode: 'relabel', records: stamped });
    return { converted: 0, stamped };
  }
  const applied = applyCurrencyChange(result.plan);
  appendCurrencyLog(book, {
    from: result.from, to: result.to, mode: 'convert',
    records: applied.stamped, amounts: applied.converted,
  });
  return applied;
}

/** Rewrite one book's amounts in another currency, or mark them as already being in it, and save. */
export async function restateBook(bookId, result) {
  const book = BOOKS[bookId], s = states[bookId];
  const applied = applyCurrencyResult(result, book, s);
  recomputeAfters(s, book);
  await saveState(bookId);
  await saveCatalogWithDeletions();
  renderAll(); screens.updateDash(); renderCurrent();
  return applied;
}

// Repair entry point for a book whose history is stranded in a previous
// currency — the state this app lands in when the currency was changed before
// this dialog existed. Reachable from the History tab's reconciliation strip.
export async function restateBookCurrency() {
  // A restatement rewrites one book's ledger, so it needs a book actually
  // selected — the "All books" view has no single currency to restate into.
  if (!activeBook || activeBook === 'all') {
    showToast('⚠ Pick a single book first — a restatement applies to one book', 'warn');
    return;
  }
  const book = getBook(), s = getState();
  if (!book) return;
  const toCode = bookCurrencyCode(book);
  const { mismatched, code } = detectCurrencyMismatch(s, book);
  const fromCode = code || (toCode === 'CAD' ? 'EUR' : 'CAD');

  const result = await openCurrencyChangeDialog({
    book, state: s, from: fromCode, to: toCode,
    title: `Restate history · ${book.title}`,
    intro: mismatched
      ? `${mismatched} amount${mismatched === 1 ? ' is' : 's are'} still recorded in ${fromCode} while this book is now priced in ${toCode}. Restate them so every total, tier and payout is in one currency again.`
      : `This book is priced in ${toCode}. If its history was actually recorded in ${fromCode} — because the currency was switched after those entries were made — restate it here so totals stop mixing two currencies.`,
  });
  if (!result) return;

  const applied = await restateBook(activeBook, result);
  showToast(result.mode === 'relabel'
    ? `✓ ${applied.stamped} record${applied.stamped === 1 ? '' : 's'} relabelled as ${result.to}`
    : `✓ ${applied.converted} amount${applied.converted === 1 ? '' : 's'} restated into ${result.to}`);

  await offerSheetsResyncAfterRestate(result.to);
}

// The Google Sheet still holds the pre-restatement numbers, so leaving it be
// means the app and the spreadsheet now disagree on every historical figure.
// Offer the in-place resync that reconciles them.
export async function offerSheetsResyncAfterRestate(toCode) {
  if (!sheetsUrl) return;
  const ok = await confirmDialog(
    `Your Google Sheet still has the old amounts. Push the restated ${toCode} figures to it now? `
    + `Rows are matched by their stable ids, so this updates them in place rather than adding duplicates.`,
    { title: 'Update the Google Sheet', okLabel: 'Push to Sheets', cancelLabel: 'Later' }
  );
  if (ok) pushAllToSheets({ skipConfirm: true });
}
