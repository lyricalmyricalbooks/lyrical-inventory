// "Add up printing costs": pick recorded expenses in the Add or Edit book form, and use their total as the book's production cost.
import { BOOKS, states } from '../core/store.js';
import { editingBookId, updateBookModalFinancials } from './book-form.js';
import { on } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, openM } from '../lib/modal.js';
import { fmtD } from '../lib/money.js';
import {
  collectExpenses, convertExpenseToTargetCurrency, getCurSymbolForCode, getNormalizedCurCode, isProductionCategory,
} from '../lib/production-cost.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';

/** @type {Set<string>} */
let _tccSelectedExpenseIds = new Set();
let _tccActiveFilter = 'production';
/** @type {string | null} */
let _tccTargetBookId = null;
let _tccTargetCurrency = 'CAD';

const allExpenses = () => collectExpenses(TAX_CENTER, states, BOOKS);
const inTargetCurrency = (exp) => convertExpenseToTargetCurrency(exp.amount, exp.currency, _tccTargetCurrency, _fxRateCache);

/** How many expenses are ticked, and what they come to in the book's currency. */
function tickedTotal() {
  const ticked = allExpenses().filter(exp => _tccSelectedExpenseIds.has(exp.id));
  return { count: ticked.length, total: ticked.reduce((sum, exp) => sum + inTargetCurrency(exp), 0) };
}

function openProductionCostCalculator() {
  _tccTargetBookId = editingBookId || $('nb-id')?.value || null;
  const rawCur = $('nb-cur')?.value || (editingBookId && BOOKS[editingBookId]?.currency) || '€';
  _tccTargetCurrency = getNormalizedCurCode(rawCur);

  const bookTitle = (_tccTargetBookId && BOOKS[_tccTargetBookId]?.title) || $('nb-title')?.value || 'Book';
  if ($('tcc-modal-title')) {
    $('tcc-modal-title').textContent = `Add up printing costs · ${bookTitle}`;
  }

  _tccSelectedExpenseIds = new Set();
  _tccActiveFilter = 'production';

  const lowerTitle = bookTitle.toLowerCase();
  const lowerId = (_tccTargetBookId || '').toLowerCase();

  allExpenses().forEach(exp => {
    const isDirectBook = lowerId && exp.bookId && exp.bookId.toLowerCase() === lowerId;
    const isTitleMatch = lowerTitle.length > 2 && (exp.desc.toLowerCase().includes(lowerTitle) || (exp.vendor && exp.vendor.toLowerCase().includes(lowerTitle)));
    const isProdCat = isProductionCategory(exp.category);

    // Only production spend is pre-ticked: shipping, travel and marketing on
    // the same book would otherwise inflate the unit cost.
    if (isProdCat && (isDirectBook || isTitleMatch)) {
      _tccSelectedExpenseIds.add(exp.id);
    }
  });

  if ($('tcc-search')) $('tcc-search').value = '';
  setProdCostCalcFilter('production', false);
  renderProdCostCalcList();
  openM('tc-prod-cost-calc');
}

function closeProductionCostCalculator() {
  closeM('tc-prod-cost-calc');
}

function setProdCostCalcFilter(mode, shouldRender = true) {
  _tccActiveFilter = mode;
  ['production', 'this-book', 'all'].forEach(f => {
    const btn = $('tcc-filter-' + (f === 'this-book' ? 'book' : (f === 'production' ? 'prod' : 'all')));
    if (btn) btn.classList.toggle('active', f === mode);
  });
  if (shouldRender) renderProdCostCalcList();
}

function toggleProdCostCalcExpense(id) {
  if (_tccSelectedExpenseIds.has(id)) {
    _tccSelectedExpenseIds.delete(id);
  } else {
    _tccSelectedExpenseIds.add(id);
  }
  renderProdCostCalcList();
}

function toggleAllFilteredProdCost(select) {
  getFilteredProdCostExpenses().forEach(exp => {
    if (select) _tccSelectedExpenseIds.add(exp.id);
    else _tccSelectedExpenseIds.delete(exp.id);
  });
  renderProdCostCalcList();
}

function getFilteredProdCostExpenses() {
  const search = ($('tcc-search')?.value || '').trim().toLowerCase();
  const targetId = (_tccTargetBookId || '').toLowerCase();

  return allExpenses().filter(exp => {
    if (_tccActiveFilter === 'production') {
      const isProd = isProductionCategory(exp.category) ||
                     exp.desc.toLowerCase().includes('print') ||
                     exp.desc.toLowerCase().includes('proof') ||
                     exp.desc.toLowerCase().includes('press');
      if (!isProd && (!targetId || exp.bookId.toLowerCase() !== targetId)) return false;
    } else if (_tccActiveFilter === 'this-book') {
      if (!targetId || exp.bookId.toLowerCase() !== targetId) return false;
    }

    return !search || [exp.desc, exp.vendor, exp.category, exp.date, exp.bookId]
      .some(text => (text || '').toLowerCase().includes(search));
  });
}

function renderProdCostCalcList() {
  const listEl = $('tcc-expense-list');
  if (!listEl) return;

  const visible = getFilteredProdCostExpenses();
  const { count, total } = tickedTotal();
  const curSymbol = getCurSymbolForCode(_tccTargetCurrency);

  if ($('tcc-selected-count')) {
    $('tcc-selected-count').textContent = `${count} ${count === 1 ? 'expense' : 'expenses'} selected`;
  }
  if ($('tcc-selected-total')) {
    $('tcc-selected-total').textContent = `${curSymbol}${total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${_tccTargetCurrency}`;
  }
  if ($('tcc-apply-btn')) {
    $('tcc-apply-btn').textContent = `Use ${curSymbol}${total.toFixed(2)}`;
    $('tcc-apply-btn').disabled = (count === 0);
  }

  if (!visible.length) {
    draw(listEl, `
      <div class="tcc-empty-state">
        <strong>No expenses match</strong>
        <span>Try another word, or choose All expenses.</span>
      </div>
    `);
    return;
  }

  draw(listEl, visible.map(exp => {
    const isSelected = _tccSelectedExpenseIds.has(exp.id);
    const isDifferentCur = exp.currency !== _tccTargetCurrency;
    const origSymbol = getCurSymbolForCode(exp.currency);

    const origDisplay = isDifferentCur
      ? `<span class="tcc-amount-orig">paid ${escapeHtml(origSymbol)}${exp.amount.toFixed(2)} ${escapeHtml(exp.currency)}</span>`
      : '';

    const bookBadge = exp.bookId
      ? `<span>${escapeHtml(BOOKS[exp.bookId]?.title || exp.bookId)}</span>`
      : '';

    return `
      <div class="tcc-expense-row ${isSelected ? 'selected' : ''}" ${on.click('toggleProdCostCalcExpense', String(exp.id))}>
        <input type="checkbox" class="tcc-row-checkbox" ${isSelected ? 'checked' : ''} ${on.click(['$stop'], ['toggleProdCostCalcExpense', String(exp.id)])} aria-label="Select ${escapeHtml(exp.desc)}">
        <div class="tcc-row-meta">
          <div class="tcc-row-desc">${escapeHtml(exp.desc)}</div>
          <div class="tcc-row-badges">
            <span>${escapeHtml(exp.category || 'General')}</span>
            ${exp.vendor && exp.vendor !== exp.desc ? `<span>${escapeHtml(exp.vendor)}</span>` : ''}
            ${bookBadge}
            <span>${escapeHtml(exp.date ? fmtD(exp.date) : 'No date')}</span>
          </div>
        </div>
        <div class="tcc-row-amount">
          <div class="tcc-amount-main">${escapeHtml(curSymbol)}${inTargetCurrency(exp).toFixed(2)}</div>
          ${origDisplay}
        </div>
      </div>
    `;
  }).join(''));
}

function applyCalculatedProdCost() {
  const { count, total } = tickedTotal();
  const rounded = Math.round(total * 100) / 100;
  const prodInput = $('nb-prod');
  if (prodInput) {
    prodInput.value = rounded.toFixed(2);
    updateBookModalFinancials();
  }

  const curSymbol = getCurSymbolForCode(_tccTargetCurrency);
  showToast(`✓ Applied ${curSymbol}${rounded.toFixed(2)} (${count} ${count === 1 ? 'expense' : 'expenses'}) as Initial Production Cost`, 'ok');
  closeProductionCostCalculator();
}

export {
  applyCalculatedProdCost, closeProductionCostCalculator, openProductionCostCalculator, renderProdCostCalcList,
  setProdCostCalcFilter, toggleAllFilteredProdCost, toggleProdCostCalcExpense,
};
