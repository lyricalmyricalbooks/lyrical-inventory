// Gifted copies: logging one, and filling in the cost of gifts logged before costs were kept.
import { changeBook } from '../actions/change-book.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { activeBook, getBook, getState, states } from '../core/store.js';
import { recordGratuity } from '../actions/sales-ledger.js';
import { exposeToPage } from '../lib/actions.js';
import { addLog, withButtonLoading } from '../lib/busy-button.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { guardScreen } from '../lib/guarded-screen.js';
import { fmt, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { renderTaxCenter } from './taxcentre-door.js';

function toggleGratuityExpense() {
  const cb = $('g-expense-cb');
  const fields = $('g-expense-fields');
  if (cb.checked) {
    fields.style.display = 'grid';
    const book = getBook();
    const unitCost = (book.productionCost || 0) / (book.maxPrint || 1);
    $('g-exp-val').value = unitCost.toFixed(2);
    window.updateGratuityExpenseHint();
  } else {
    fields.style.display = 'none';
  }
}

function updateGratuityExpenseHint() {
  const qty = parseInt($('g-qty').value) || 1;
  const val = parseFloat($('g-exp-val').value) || 0;
  const book = getBook();
  $('g-exp-total').textContent = fmt(qty * val, book.currency);
}

function updateGratuitySourceHint() {
  const book = getBook(); if (!book) return;
  const s = getState(); if (!s) return;
  const hist = s.hist || [];
  // ⚡ Bolt Optimization: Calculate gratuity balances in a single pass to eliminate intermediate arrays and multiple loop overhead
  let usedPub = 0, usedAuth = 0;
  for (const h of hist) {
    if (h.gratuity && !h.voided) {
      if (h.gratSource === 'publisher') usedPub += Number(h.qty) || 0;
      else if (h.gratSource === 'author') usedAuth += Number(h.qty) || 0;
    }
  }
  const pubAlloc = book.pubGratuity || 0, authAlloc = book.authorGratuity || 0;
  const pubLeft = pubAlloc - usedPub, authLeft = authAlloc - usedAuth;
  const sel = $('g-source');
  if (sel) {
    const opts = sel.options;
    if (opts[0]) opts[0].textContent = `Publisher's pile (${pubLeft} of ${pubAlloc} left)`;
    if (opts[1]) opts[1].textContent = `Author's pile (${authLeft} of ${authAlloc} left)`;
  }
  const hint = $('g-source-remaining');
  if (hint) {
    const warnPub = pubLeft < 0, warnAuth = authLeft < 0;
    const warnStyle = ' style="color:var(--os-text-bad)"';
    draw(hint, `<span class="pile-chip"><span class="dot pub"></span>Publisher <strong${warnPub ? warnStyle : ''}>${pubLeft} of ${pubAlloc}</strong></span><span class="pile-chip"><span class="dot auth"></span>Author <strong${warnAuth ? warnStyle : ''}>${authLeft} of ${authAlloc}</strong></span>`);
  }
}

export async function submitGratuity(ev) {
  return withButtonLoading(ev, 'Saving…', async () => {
    const book = getBook(), qty = parseInt($('g-qty').value) || 1, ref = $('g-ref').value.trim(), notes = $('g-notes').value.trim(), date = $('g-date').value || today();
    const gratSource = ($('g-source') && $('g-source').value) || 'publisher';
    const expenseIt = $('g-expense-cb') && $('g-expense-cb').checked;
    const expenseEach = expenseIt ? (parseFloat($('g-exp-val').value) || 0) : 0;
    // The save itself (stock, history row, optional expense, Sheet row) is
    // recordGratuity in actions/sales-ledger.js, shared with Quick log.
    const bookId = activeBook;
    const done = await recordGratuity(bookId, { qty, ref, notes, date, gratSource, expenseEach });
    if (!done.ok) { showToast('⚠ Not enough stock on hand', 'warn'); return; }
    const s = states[bookId];
    // Saved already: a screen failing to draw must never stop the gift being
    // saved (and a retry would then take the stock off twice).
    guardScreen('after-gratuity', () => {
      screens.renderHist();
      if (done.expense) screens.renderExpenses();
      screens.updateDash();
    });
    addLog('log-gratuity', `${done.row.num}: ${qty} gifted → ${s.stock} remaining`, 'ok');
    if (s.stock <= book.threshold) addLog('log-gratuity', '⚠ Below threshold!', 'warn');
    $('g-ref').value = ''; $('g-qty').value = '1'; $('g-notes').value = ''; $('g-date').value = today();
    if ($('g-expense-cb')) {
      $('g-expense-cb').checked = false;
      window.toggleGratuityExpense();
    }
    if (typeof window.updateGratuitySourceHint === 'function') window.updateGratuitySourceHint();
    showToast('✓ Gratuity logged' + (done.expense ? ' and expensed' : ''));
  });
}

async function backfillGratuityExpenses() {
  const bookId = activeBook;
  const book = getBook();
  const s = getState();
  if (!s.hist) return;

  const unitCost = (book.productionCost || 0) / (book.maxPrint || 1);
  if (unitCost <= 0) {
    showToast('⚠ Book has no production cost to expense', 'warn');
    return;
  }

  // Every rate is looked up first, then all of them are written in one change.
  const missing = [];
  const unpriced = [];
  // find all gratuities in history
  const gratuities = s.hist.filter(h => h.gratuity && !h.voided);

  const currency = getBookCurrencyCode(book);
  for (const h of gratuities) {
    const existing = [...(s.expenses || []), ...missing].find(e => e.ref === h.num || (e.date === h.date && e.desc.includes(h.notes || 'Gifted')));
    if (existing && existing.currency) continue;
    const amount = Number(h.qty) * unitCost;
    // Each gift's own date's rate; none to hand leaves the CAD value empty and
    // flagged for healExpenseRates rather than booking it 1:1.
    const cadRate = await resolveExpenseRate(currency, h.date || today());
    const baseAmount = cadRate ? roundCents(amount * cadRate) : null;
    const fxFlag = cadRate ? {} : { fxMissing: true };

    if (existing) {
      unpriced.push({ existing, fields: { currency, origAmount: amount, origCurrency: currency, baseAmount, ...fxFlag } });
    } else {
      missing.push({
        id: Date.now() + Math.floor(Math.random() * 1000) + missing.length,
        desc: `Gratuity: ${h.notes || 'Gifted copy'}`,
        cat: 'Marketing & Advertising',
        amount: amount,
        currency: currency,
        origAmount: amount,
        origCurrency: currency,
        baseAmount: baseAmount,
        ...fxFlag,
        date: h.date,
        ref: h.num,
        received: false,
        gratuity: true
      });
    }
  }

  const added = missing.length, patched = unpriced.length;
  if (added > 0 || patched > 0) {
    changeBook(bookId, 'Gifted copies added to expenses', (now) => {
      unpriced.forEach(({ existing, fields }) => Object.assign(existing, fields));
      // sort expenses to keep newest first
      now.expenses = [...(now.expenses || []), ...missing].sort((a, b) => b.id - a.id);
    });
    screens.renderExpenses();
    screens.updateDash();
    renderTaxCenter();
    showToast(`Added ${added} gratuity expense${added === 1 ? '' : 's'} and corrected ${patched}`);
  } else {
    showToast('All past gratuities are already accounted for properly');
  }
}

/** Let the page's buttons reach this. */
export function startGratuity() {
  exposeToPage({ toggleGratuityExpense, updateGratuityExpenseHint, updateGratuitySourceHint, backfillGratuityExpenses, submitGratuity });
}
