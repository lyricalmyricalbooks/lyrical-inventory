// What every bookshop holds and owes, over every book: the table on All books.
import { switchBook, switchTab } from '../core/navigation.js';
import { defaultState, states } from '../core/store.js';
import { exposeToPage, on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { storageRead } from '../lib/safe-storage.js';

// Combined consignment table + summary stats on the "All Books" overview —
// data grouped per book so the view can render either a flat active-first
// list or collapsible per-book groups (renderConsignmentTable).
export function renderCombinedConsignmentSummary(allBooksVisible) {
  const conBookMap = new Map();
  const conTotals = { accounts: 0, active: 0, settled: 0, sent: 0, sold: 0, outstanding: 0 };
  allBooksVisible.forEach(book => {
    const s = states[book.id] || defaultState(book);
    if (!s.stores.length) return;
    const rows = s.stores.map(st => {
      const isActive = st.outstanding > 0;
      const sent = st.sent || 0, sold = st.sold || 0;
      conTotals.accounts += 1;
      conTotals.active += isActive ? 1 : 0;
      conTotals.settled += isActive ? 0 : 1;
      conTotals.sent += sent;
      conTotals.sold += sold;
      conTotals.outstanding += st.outstanding || 0;
      return { store: st.name, sent, sold, returned: st.returned || 0, outstanding: st.outstanding || 0, isActive, pct: sent ? Math.round((sold / sent) * 100) : 0 };
    });
    // ⚡ Bolt: Imperative loops instead of .reduce() avoid array allocations in rendering functions
  const totals = { sent: 0, sold: 0, returned: 0, outstanding: 0, active: 0 };
    for (const r of rows) {
      totals.sent += r.sent;
      totals.sold += r.sold;
      totals.returned += r.returned;
      totals.outstanding += r.outstanding;
      if (r.isActive) totals.active += 1;
    }
    conBookMap.set(book.id, { id: book.id, title: book.title, accent: book.accent || 'var(--os-ink-hover)', rows, totals });
  });
  window._allConBooks = Array.from(conBookMap.values());
  if (window._allConGrouped === undefined) {
    try { window._allConGrouped = storageRead('allConGrouped') === '1'; } catch (_) { window._allConGrouped = false; }
  }
  const sellThrough = conTotals.sent ? Math.round((conTotals.sold / conTotals.sent) * 100) : 0;
  const statsHost = $('all-con-stats');
  if (statsHost) {
    statsHost.innerHTML = `
      <div class="consignment-stat-card">
        <div class="con-stat-content">
          <span class="con-stat-label">On shelves</span>
          <strong class="con-stat-val tnum">${conTotals.outstanding}</strong>
          <em class="con-stat-sub">copies in bookshops</em>
        </div>
      </div>
      <div class="consignment-stat-card">
        <div class="con-stat-content">
          <span class="con-stat-label">Bookshops holding books</span>
          <strong class="con-stat-val tnum">${conTotals.active}</strong>
          <em class="con-stat-sub">${conTotals.settled} settled, ${conTotals.accounts} in all</em>
        </div>
      </div>
      <div class="consignment-stat-card">
        <div class="con-stat-content">
          <span class="con-stat-label">Sold of what you sent</span>
          <strong class="con-stat-val tnum">${sellThrough}%</strong>
          <div class="con-stat-bar-track" aria-hidden="true" title="${conTotals.sold} of ${conTotals.sent} sold">
            <div class="con-stat-bar-fill" style="width:${Math.min(100, Math.max(0, sellThrough))}%;"></div>
          </div>
          <em class="con-stat-sub">${conTotals.sold} of ${conTotals.sent} sold</em>
        </div>
      </div>
    `;
  }
  const statusChip = $('all-con-status-chip');
  if (statusChip) {
    statusChip.className = `pill ${conTotals.active ? 'amber' : (conTotals.accounts ? 'green' : 'gray')}`;
    statusChip.textContent = conTotals.accounts
      ? (conTotals.active ? `● ${conTotals.accounts} account${conTotals.accounts === 1 ? '' : 's'}` : `✓ ${conTotals.accounts} settled`)
      : 'No accounts';
  }

  const countAll = $('con-filter-count-all');
  if (countAll) countAll.textContent = conTotals.accounts;
  const countActive = $('con-filter-count-active');
  if (countActive) countActive.textContent = conTotals.active;
  const countSettled = $('con-filter-count-settled');
  if (countSettled) countSettled.textContent = conTotals.settled;

  const groupToggle = $('all-con-group-toggle');
  if (groupToggle) {
    groupToggle.classList.toggle('is-on', !!window._allConGrouped);
    groupToggle.setAttribute('aria-pressed', window._allConGrouped ? 'true' : 'false');
  }
  const expandToggle = $('all-con-expand-toggle');
  if (expandToggle) {
    expandToggle.style.display = window._allConGrouped ? 'inline-flex' : 'none';
  }
  renderConsignmentTable();
}

// Filter & Search state for Combined Consignment Summary
export function setConStatusFilter(status) {
  window._allConStatusFilter = status;
  ['all', 'active', 'settled'].forEach(key => {
    const btn = $('con-filter-' + key);
    if (btn) {
      const isAct = (status === key);
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
  });
  renderConsignmentTable();
}

export function onConSearchInput(query) {
  window._allConSearchQuery = (query || '').trim().toLowerCase();
  const clearBtn = $('all-con-search-clear');
  if (clearBtn) clearBtn.style.display = window._allConSearchQuery ? 'inline-flex' : 'none';
  renderConsignmentTable();
}

export function clearConSearch() {
  window._allConSearchQuery = '';
  const input = $('all-con-search-input');
  if (input) { input.value = ''; input.focus(); }
  const clearBtn = $('all-con-search-clear');
  if (clearBtn) clearBtn.style.display = 'none';
  renderConsignmentTable();
}

export function clearConSearchAndFilter() {
  clearConSearch();
  setConStatusFilter('all');
}

export function toggleAllConGroups() {
  const conBooks = window._allConBooks || [];
  if (!conBooks.length) return;
  const collapsed = window._allConCollapsed || (window._allConCollapsed = new Set());
  if (collapsed.size >= conBooks.length) {
    collapsed.clear();
  } else {
    conBooks.forEach(b => collapsed.add(b.id));
  }
  renderConsignmentTable();
}

// Renders #all-con-body from window._allConBooks, honoring the flat/grouped
// toggle (window._allConGrouped), active filters, and per-book collapse state
// (window._allConCollapsed) without recomputing the underlying totals.
export function openBookConsignment(bookId) {
  switchBook(bookId);
  setTimeout(() => switchTab('consignment'), 50);
}

function conAccountRowHtml(bookId, bookTitle, r, nested, bookAccent) {
  const jump = `${on.click('openBookConsignment', bookId)} data-keys`;
  const titleCell = nested
    ? `<td class="con-nested-spacer" aria-hidden="true"></td>`
    : `<td><span class="con-row-book-title" role="button" tabindex="0" title="View ${escapeHtml(bookTitle)} consignment" ${jump}><span class="con-group-dot" style="background:${bookAccent || 'var(--os-ink-hover)'};" aria-hidden="true"></span><strong class="con-book-title-text">${escapeHtml(bookTitle)}</strong></span></td>`;

  const storeCell = nested
    ? `<td class="con-nested-store-cell"><div class="con-tree-guide" aria-hidden="true"></div><span class="store-name-cell store-jump-link" role="button" tabindex="0" title="Manage ${escapeHtml(r.store)} in ${escapeHtml(bookTitle)}" ${jump}>${escapeHtml(r.store)}</span></td>`
    : `<td><span class="store-name-cell store-jump-link" role="button" tabindex="0" title="Manage ${escapeHtml(r.store)} in ${escapeHtml(bookTitle)}" ${jump}>${escapeHtml(r.store)}</span></td>`;

  const outstandingDisplay = r.outstanding > 0
    ? `<span class="con-outstanding-badge tnum">${r.outstanding}</span>`
    : `<span class="con-zero-muted tnum">0</span>`;

  return `<tr class="${r.isActive ? 'is-active' : 'is-settled'}${nested ? ' con-nested-row' : ''}">`
    + titleCell
    + storeCell
    + `<td class="r col-sent tnum">${r.sent}</td>`
    + `<td class="r tnum">${r.sold}</td>`
    + `<td class="r tnum">${r.returned ?? 0}</td>`
    + `<td class="r outstanding-cell tnum">${outstandingDisplay}</td>`
    + `<td class="col-sellthrough"><div class="con-sellthrough-wrap"><div class="con-row-progress con-row-progress-link" role="button" tabindex="0" title="${r.pct}% sold-through (${r.sold} of ${r.sent}) — view ${escapeHtml(bookTitle)} consignment" ${jump}><div class="con-row-progress-bar" style="width:${r.pct}%;"></div></div><span class="con-row-pct tnum">${r.pct}%</span></div></td>`
    + `<td>${r.isActive ? '<span class="pill amber">● Active</span>' : '<span class="pill gray">✓ Settled</span>'}</td>`
    + `</tr>`;
}

export function renderConsignmentTable() {
  const body = $('all-con-body');
  if (!body) return;
  const conBooks = window._allConBooks || [];
  if (!conBooks.length) {
    body.innerHTML = '<tr class="sys-empty-row"><td colspan="8"><div class="empty-state con-empty-state"><div class="e-icon">🏪</div><strong>No stores yet</strong><p class="con-empty-msg">Open a book, then Consignment, to add the first shop that carries it.</p></div></td></tr>';
    return;
  }

  const query = window._allConSearchQuery || '';
  const filter = window._allConStatusFilter || 'all';

  const rowMatches = (r, bTitle) => {
    if (filter === 'active' && !r.isActive) return false;
    if (filter === 'settled' && r.isActive) return false;
    if (query) {
      const matchStore = r.store.toLowerCase().includes(query);
      const matchBook = bTitle.toLowerCase().includes(query);
      if (!matchStore && !matchBook) return false;
    }
    return true;
  };

  const expandToggle = $('all-con-expand-toggle');
  if (expandToggle) {
    expandToggle.style.display = window._allConGrouped ? 'inline-flex' : 'none';
  }

  const noMatch = `<tr class="sys-empty-row"><td colspan="8"><div class="empty-state con-empty-state"><div class="e-icon">🔍</div><p class="con-empty-msg">No consignment accounts matching filters.</p><button type="button" class="btn sm ink" ${on.click('clearConSearchAndFilter')}>Reset filters</button></div></td></tr>`;
  if (!window._allConGrouped) {
    const flat = [];
    conBooks.forEach(b => {
      b.rows.forEach(r => {
        if (rowMatches(r, b.title)) {
          flat.push({ r, bookId: b.id, bookTitle: b.title, bookAccent: b.accent });
        }
      });
    });
    if (!flat.length) {
      body.innerHTML = noMatch;
      return;
    }
    flat.sort((a, b) => (b.r.isActive - a.r.isActive));
    body.innerHTML = flat.map(({ r, bookId, bookTitle, bookAccent }) => conAccountRowHtml(bookId, bookTitle, r, false, bookAccent)).join('');
    return;
  }

  const collapsed = window._allConCollapsed || (window._allConCollapsed = new Set());
  const matchingBooks = [];
  conBooks.forEach(b => {
    const filteredRows = b.rows.filter(r => rowMatches(r, b.title));
    if (filteredRows.length > 0) {
      const totals = { sent: 0, sold: 0, returned: 0, outstanding: 0, active: 0 };
      for (const r of filteredRows) {
        totals.sent += r.sent;
        totals.sold += r.sold;
        totals.returned += r.returned;
        totals.outstanding += r.outstanding;
        if (r.isActive) totals.active += 1;
      }
      matchingBooks.push({ ...b, rows: filteredRows, totals });
    }
  });

  if (!matchingBooks.length) {
    body.innerHTML = noMatch;
    return;
  }

  if (expandToggle) {
    const allCollapsed = matchingBooks.every(b => collapsed.has(b.id));
    const iconSpan = $('all-con-expand-icon');
    const textSpan = $('all-con-expand-text');
    if (iconSpan) iconSpan.textContent = allCollapsed ? '⊞' : '⊟';
    if (textSpan) textSpan.textContent = allCollapsed ? 'Expand all' : 'Collapse all';
    expandToggle.setAttribute('title', allCollapsed ? 'Expand all book groups' : 'Collapse all book groups');
  }

  const sortedBooks = [...matchingBooks].sort((a, b) => Number(b.totals.active > 0) - Number(a.totals.active > 0));
  body.innerHTML = sortedBooks.map(b => {
    const isCollapsed = collapsed.has(b.id);
    const pct = b.totals.sent ? Math.round((b.totals.sold / b.totals.sent) * 100) : 0;
    const statusLabel = b.totals.active ? `${b.totals.active} active` : 'All settled';
    const outstandingDisplay = b.totals.outstanding > 0
      ? `<span class="con-outstanding-badge tnum">${b.totals.outstanding}</span>`
      : `<span class="con-zero-muted tnum">0</span>`;

    const headerRow = `<tr class="con-group-row ${b.totals.active ? 'is-active' : 'is-settled'}" ${on.click('toggleConGroup', String(b.id))} data-keys role="button" tabindex="0" aria-expanded="${!isCollapsed}">`
      + `<td colspan="2" class="con-group-lead-cell">`
      + `<div class="con-group-lead-wrap">`
      + `<span class="con-group-chevron${isCollapsed ? '' : ' open'}" aria-hidden="true">▸</span>`
      + `<span class="con-group-dot" style="background:${b.accent};" aria-hidden="true"></span>`
      + `<strong class="con-group-title">${escapeHtml(b.title)}</strong>`
      + `<button type="button" class="con-group-jump-btn" title="Open ${escapeHtml(b.title)} consignment ledger" ${on.click(['$stop'], ['openBookConsignment', String(b.id)])} aria-label="Open ${escapeHtml(b.title)} consignment">Manage</button>`
      + `</div>`
      + `</td>`
      + `<td class="r col-sent tnum">${b.totals.sent}</td>`
      + `<td class="r tnum">${b.totals.sold}</td>`
      + `<td class="r tnum">${b.totals.returned}</td>`
      + `<td class="r outstanding-cell tnum">${outstandingDisplay}</td>`
      + `<td class="col-sellthrough"><div class="con-sellthrough-wrap"><div class="con-row-progress" title="${pct}% sold-through (${b.totals.sold} of ${b.totals.sent})"><div class="con-row-progress-bar" style="width:${pct}%;"></div></div><span class="con-row-pct tnum">${pct}%</span></div></td>`
      + `<td><span class="pill ${b.totals.active ? 'amber' : 'gray'}">${b.totals.active ? '● ' : '✓ '}${statusLabel}</span></td>`
      + `</tr>`;

    if (isCollapsed) return headerRow;
    const sortedRows = [...b.rows].sort((a, c) => (c.isActive - a.isActive));
    return headerRow + sortedRows.map(r => conAccountRowHtml(b.id, b.title, r, true, b.accent)).join('');
  }).join('');
}

// NOTE: these re-renders are deliberately NOT wrapped in withViewTransition()
// (src/lib/motion.js). View Transitions were shipped across switchTab/switchBook
// in PR #128 and reverted in PR #129 seven minutes later; the helper is kept
// available for opt-in but stays unwired until that call is revisited.
export function toggleConGroup(bookId) {
  const collapsed = window._allConCollapsed || (window._allConCollapsed = new Set());
  if (collapsed.has(bookId)) collapsed.delete(bookId); else collapsed.add(bookId);
  renderConsignmentTable();
}

export function toggleConGrouping() {
  window._allConGrouped = !window._allConGrouped;
  try { localStorage.setItem('allConGrouped', window._allConGrouped ? '1' : '0'); } catch (_) { /* ignore */ }
  const btn = $('all-con-group-toggle');
  if (btn) {
    btn.classList.toggle('is-on', window._allConGrouped);
    btn.setAttribute('aria-pressed', window._allConGrouped ? 'true' : 'false');
  }
  const expandBtn = $('all-con-expand-toggle');
  if (expandBtn) {
    expandBtn.style.display = window._allConGrouped ? 'inline-flex' : 'none';
  }
  renderConsignmentTable();
}

/** Let the page's buttons reach this. */
export function startConsignmentTable() {
  exposeToPage({
    toggleConGroup, toggleConGrouping, toggleAllConGroups, setConStatusFilter, onConSearchInput, clearConSearch, clearConSearchAndFilter,
    renderConsignmentTable,
  });
}
