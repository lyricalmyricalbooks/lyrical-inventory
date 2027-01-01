// Customers: which buyers are being looked at: the five filters, and the strip that says who they leave.
import { BOOK_LIST } from '../core/store.js';
import { on } from '../lib/actions.js';
import { foldText } from '../lib/app-search.js';
import { describeCustomerFilters } from '../lib/customer-segment.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { _isCustomerSuppressed } from './customers-unsubscribed.js';

// The five filters as one object, so the chip row, the empty state and the
// "any filter on?" check all read the same shape instead of each repeating the
// same five-way OR. `bookId` is the book to segment by; '' = all books.
export const custFilters = { search: '', bookId: '', channel: '', spend: '', orders: '' };

export function _custApplyFilter(list) {
  let out = list;
  if (custFilters.bookId) out = out.filter(r => r.bookIds.has(custFilters.bookId));
  if (custFilters.channel) {
    out = out.filter(r => {
      if (custFilters.channel === 'Stripe') return r.sources.has('Stripe');
      return r.channels.has(custFilters.channel);
    });
  }
  if (custFilters.spend) {
    const min = Number(custFilters.spend);
    out = out.filter(r => {
      let sum = 0;
      Object.keys(r.spend || {}).forEach(c => {
        const amt = r.spend[c] || 0;
        if (c === 'USD') sum += amt * 1.35;
        else if (c === 'EUR') sum += amt * 1.48;
        else if (c === 'GBP') sum += amt * 1.75;
        else sum += amt;
      });
      return sum >= min;
    });
  }
  if (custFilters.orders === 'repeat') {
    out = out.filter(r => r.orders >= 2);
  } else if (custFilters.orders === 'single') {
    out = out.filter(r => r.orders === 1);
  }
  // Accents folded both sides, like the app-wide search: "helene" finds Hélène.
  const q = foldText(custFilters.search);
  if (q) out = out.filter(r => foldText(r.name).includes(q) || foldText(r.email).includes(q));
  return out;
}

// The mailing-safe slice: what's on screen, minus anyone who has opted out.
export function _custMailable(all) {
  return _custApplyFilter(all).filter(r => !_isCustomerSuppressed(r.email));
}

export function _custSyncBookFilterOptions() {
  const sel = $('cust-book-filter');
  if (!sel) return;
  const want = '<option value="">All books</option>' +
    BOOK_LIST.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)}</option>`).join('');
  if (sel.dataset.sig !== want) { sel.innerHTML = want; sel.dataset.sig = want; }
  sel.value = custFilters.bookId;
}

/** A copy of the filters as they stand. */
export function _custFilterState() { return { ...custFilters }; }

// Active filters, already phrased for a human. BOOK_LIST is the catalogue the
// book <select> was populated from, so the chip shows the title the owner
// picked rather than the id stored behind it.
export function _custActiveFilters() {
  return describeCustomerFilters(_custFilterState(), {
    bookTitle: (id) => (BOOK_LIST.find(b => b.id === id) || {}).title || '',
  });
}

/**
 * The strip between the filter panel and the segment actions. It exists to
 * answer one question before the owner presses Copy / Export / Email: who is
 * actually in this segment right now? Hidden entirely when nothing is
 * filtered — an always-on bar saying "no filters" is noise that trains people
 * to stop reading it.
 */
export function _renderCustFilterBar(shown, total, activeFilters) {
  const bar = $('cust-active-filters');
  if (!bar) return;
  const active = Array.isArray(activeFilters) ? activeFilters : _custActiveFilters();
  if (!active.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const chips = active.map(f => {
    const safe = escapeHtml(f.label);
    return `<span class="pile-chip is-filter">${safe}<button type="button" class="pile-chip-x" `
      + `aria-label="Remove filter ${safe}" title="Remove this filter" `
      + `${on.click('clearCustomerFilter', String(f.id))}>✕</button></span>`;
  }).join('');
  const n = Number(shown) || 0;
  const all = Number(total) || 0;
  bar.hidden = false;
  bar.innerHTML = `
    <span class="seg-filter-lead">
      <span class="seg-filter-icon" aria-hidden="true">⌕</span>
      Copy, export and email will reach
      <strong class="mono-num">${n}</strong> of <strong class="mono-num">${all}</strong>
      buyer${all === 1 ? '' : 's'}
    </span>
    <span class="seg-filter-chips">${chips}</span>
    <button type="button" class="btn sm" ${on.click('clearCustomerFilters')}>✕ Clear all filters</button>`;
}

// Phone only: the filter fold's toggle says how many filters are narrowing the
// list, so a closed fold still tells the owner the list is filtered.
export function _renderCustFilterToggle(activeCount) {
  const btn = $('cust-filter-toggle');
  if (!btn) return;
  const n = Number(activeCount) || 0;
  btn.textContent = n ? `Filter · ${n} active` : 'Filter';
}

// Opens or closes a fold (the filter panel or the export buttons). The fold's
// contents stay in the DOM when closed, so the filters keep working.
export function toggleCustFold(btn) {
  const fold = btn && btn.closest('.cust-fold');
  if (!fold) return;
  const open = !fold.classList.contains('is-open');
  fold.classList.toggle('is-open', open);
  btn.setAttribute('aria-expanded', String(open));
}
