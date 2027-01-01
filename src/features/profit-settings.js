// Settings, Books and profit: how a book's sales are shared with its author, stage by stage, with a try-it-out preview.
// The sums on real sales are in src/lib/earnings.js; calculateArtistEarnings hands them the book and its records.
import { BOOKS, BOOK_LIST, activeBook, defaultState, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import { calcArtistEarnings, tierEffectiveCap } from '../lib/earnings.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { saveCatalogWithDeletions } from '../core/catalogue.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import { screens } from '../core/screens.js';

let psActiveBookId = null;
let psSimGross = null;   // "what-if" gross revenue for the live earnings preview

/** Show one book's stages, from its button in the list. */
function pickProfitBook(id) {
  psActiveBookId = id;
  psSimGross = null;
  renderProfitSettings();
}

/** A book was removed: stop showing it here. */
function forgetProfitBook(id) {
  if (psActiveBookId === id) psActiveBookId = null;
}

function renderProfitSettings() {
  if (isAuthor()) return;
  const card = $('profit-sharing-settings-card');
  if (!card) return;
  card.style.display = '';

  // Re-render the selector every time, but preserve the current selection
  const selectorCont = $('ps-book-selector-container');
  if (selectorCont) {
    const currentVal = psActiveBookId || '';
    selectorCont.innerHTML = `
      <label for="ps-book-selector">Book</label>
      <select id="ps-book-selector">
        <option value="">Select a book…</option>
        ${BOOK_LIST.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === currentVal ? 'selected' : ''}>${escapeHtml(b.title)}</option>`).join('')}
      </select>
    `;
    const sel = $('ps-book-selector');
    if (sel) {
      sel.addEventListener('change', () => {
        psActiveBookId = sel.value || null;
        psSimGross = null;   // reset the preview when switching books
        renderProfitTierList();
      });
    }
  }

  renderProfitTierList();
}

// Walk an arbitrary gross-revenue figure through the configured tiers and return
// the artist/publisher split + per-tier breakdown. Mirrors calcArtistEarnings'
// tier walk (using the same shared tierEffectiveCap) but for a single what-if
// number rather than the real sales history.
function psSimulateSplit(tiers, productionCost, gross) {
  const capOf = (t) => tierEffectiveCap(t, productionCost);
  const sorted = [...tiers].sort((a, b) => {
    const ca = capOf(a), cb = capOf(b);
    return (ca == null ? Infinity : ca) - (cb == null ? Infinity : cb);
  });
  const rows = sorted.map(t => ({ tier: t, revenue: 0, artist: 0 }));
  let cumulative = 0, remaining = Math.max(0, gross), totalArtist = 0;
  let guard = 0;
  while (remaining > 0.001 && guard++ < 1000) {
    const found = sorted.findIndex(t => { const c = capOf(t); return c != null && cumulative < c; });
    const i = found === -1 ? sorted.length - 1 : found;
    const c = capOf(sorted[i]);
    const isLast = i === sorted.length - 1 || c == null;
    const capacity = isLast ? remaining : Math.min(remaining, c - cumulative);
    if (capacity <= 0) break;
    const pct = parseFloat(sorted[i].artistPct) || 0;
    const earned = capacity * (pct / 100);
    rows[i].revenue += capacity;
    rows[i].artist += earned;
    totalArtist += earned;
    cumulative += capacity;
    remaining -= capacity;
  }
  return { sorted, rows, totalArtist, publisher: Math.max(0, gross) - totalArtist, gross: Math.max(0, gross) };
}

function renderProfitTierList() {
  const list = $('profit-tier-list');
  const actions = $('ps-actions');
  const summary = $('ps-summary');
  if (!list) return;

  list.innerHTML = '';
  if (summary) summary.innerHTML = '';

  // No book selected — friendly prompt + how it works
  if (!psActiveBookId || !BOOKS[psActiveBookId]) {
    if (actions) actions.style.display = 'none';
    list.innerHTML = `
      <div class="ps-pick">${BOOK_LIST.map((b, i) => `<button type="button" class="ps-pick-book" data-action="profit.pick" data-book="${escapeHtml(b.id)}">${coverHtml(b, i)}<span><strong>${escapeHtml(b.title)}</strong><small>${b.profitTiers?.length ? `${b.profitTiers.length} stage${b.profitTiers.length === 1 ? '' : 's'}` : 'Not set up'}</small></span></button>`).join('')}</div>`;
    return;
  }

  const book = BOOKS[psActiveBookId];
  if (!book.profitTiers) book.profitTiers = [];
  const tiers = book.profitTiers;
  const cur = book.currency || '€';
  const productionCost = book.productionCost || 0;

  if (actions) actions.style.display = 'flex';

  // No tiers yet — offer a one-click recommended template
  if (tiers.length === 0) {
    const pcText = productionCost > 0 ? fmt(productionCost, cur) : 'your production cost';
    list.innerHTML = `
      <div class="ps-start">
        <h4>No stages yet</h4>
        <p>Start with two: 15% until <b>${pcText}</b> is earned back, then 35%.</p>
        <button class="btn gold" id="ps-quickstart-btn">Start with two stages</button>
      </div>`;
    const qs = $('ps-quickstart-btn');
    if (qs) qs.addEventListener('click', psApplyTemplate);
    return;
  }

  // ── Context strip: production cost + where the book stands today
  let liveStats = null;
  try { liveStats = calculateArtistEarnings(psActiveBookId); } catch (_) { liveStats = null; }
  const ctx = document.createElement('div');
  ctx.className = 'ps-stat-grid cols-auto';
  const ctxItem = (label, val, accent) => `
    <div class="ps-stat-card${accent === 'gold' ? ' tone-gold' : ''}">
      <div class="ps-stat-label">${label}</div>
      <div class="ps-stat-val">${val}</div>
    </div>`;
  let ctxHtml = ctxItem('Production cost', productionCost > 0 ? fmt(productionCost, cur) : 'Not set', productionCost > 0 ? '' : 'gold');
  if (liveStats) {
    ctxHtml += ctxItem('Revenue to date', fmt(liveStats.cumulativeRevenue, cur), 'gold');
    ctxHtml += ctxItem('Artist earned', fmt(liveStats.totalArtistEarned, cur), '');
  }
  ctx.innerHTML = ctxHtml;
  list.appendChild(ctx);

  // ── Tier cards. Keep references so live edits update derived UI without a
  // full re-render (which would steal focus from the input being typed in).
  const rowRefreshers = [];
  const capOf = (t) => tierEffectiveCap(t, productionCost);

  tiers.forEach((t, i) => {
    const isLast = i === tiers.length - 1;
    const row = document.createElement('div');
    row.className = 'tier-card';

    // Top line: stage badge + covered revenue range + remove button
    const top = document.createElement('div');
    top.className = 'tier-card-header';

    const badge = document.createElement('span');
    badge.className = 'tier-badge';
    badge.textContent = String(i + 1);

    const range = document.createElement('div');
    range.className = 'tier-range';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'tier-remove-btn';
    removeBtn.innerHTML = '✕';
    removeBtn.title = 'Remove this tier';
    removeBtn.setAttribute('aria-label', 'Remove tier');
    removeBtn.addEventListener('click', () => {
      book.profitTiers.splice(i, 1);
      renderProfitTierList();
    });
    top.appendChild(badge);
    top.appendChild(range);
    top.appendChild(removeBtn);
    row.appendChild(top);

    // Input grid: Label · Threshold · Artist %
    const grid = document.createElement('div');
    grid.className = 'settings-form-grid';

    const makeField = (labelText, type, val, placeholder, onChange) => {
      const wrap = document.createElement('div');
      wrap.className = 'form-group';
      wrap.style.margin = '0';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      const inp = document.createElement('input');
      inp.type = type;
      inp.value = val;
      if (placeholder) inp.placeholder = placeholder;
      inp.style.width = '100%';
      let last = inp.value;
      const handle = () => { if (inp.value === last) return; last = inp.value; onChange(inp.value); psUpdateDerived(); };
      inp.addEventListener('input', handle);
      inp.addEventListener('change', handle);
      wrap.appendChild(lbl);
      wrap.appendChild(inp);
      return wrap;
    };

    grid.appendChild(makeField('Stage label', 'text', t.label, 'e.g. Pre break-even', v => { t.label = v; }));

    // Threshold: editable except the final tier (always uncapped)
    const threshWrap = document.createElement('div');
    threshWrap.className = 'form-group';
    threshWrap.style.margin = '0';
    const threshLbl = document.createElement('label');
    threshLbl.textContent = `Up to (${cur} gross)`;
    threshWrap.appendChild(threshLbl);
    addTierBar({ list, tiers, cur, rowRefreshers, capOf, t, i, isLast, row, range, grid, makeField, threshWrap });
  });

  // ── Legend
  const hint = document.createElement('div');
  hint.className = 'tier-hint';
  hint.textContent = 'A stage called “break-even” ends when the book has paid for itself. The last stage has no limit.';
  list.appendChild(hint);

  // ── Validation + live preview live in #ps-summary so they redraw on every edit
  psUpdateDerived = function () {
    rowRefreshers.forEach(fn => fn());
    psRenderSummary(book, cur, productionCost);
  };
  psUpdateDerived();
}

/** Where a band ends, and how the money is split in it. */
function addTierBar({ list, tiers, cur, rowRefreshers, capOf, t, i, isLast, row, range, grid, makeField, threshWrap }) {
  if (isLast) {
    const pill = document.createElement('div');
    pill.className = 'tier-open-end';
    pill.textContent = 'No limit';
    threshWrap.appendChild(pill);
  } else {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.inputMode = 'decimal';
    inp.value = String(t.revenueUpTo || '');
    inp.placeholder = 'e.g. production cost';
    inp.style.width = '100%';
    let last = inp.value;
    const handle = () => { if (inp.value === last) return; last = inp.value; t.revenueUpTo = parseFloat(inp.value) || 0; psUpdateDerived(); };
    inp.addEventListener('input', handle);
    inp.addEventListener('change', handle);
    threshWrap.appendChild(inp);
  }
  grid.appendChild(threshWrap);

  grid.appendChild(makeField('Artist %', 'number', t.artistPct, '', v => { t.artistPct = parseFloat(v) || 0; }));
  row.appendChild(grid);

  // Split bar: artist vs publisher share for this tier
  const split = document.createElement('div');
  split.className = 'tier-split';
  const bar = document.createElement('div');
  bar.className = 'tier-split-bar';
  const artistFill = document.createElement('i');
  bar.appendChild(artistFill);
  const cap = document.createElement('div');
  cap.className = 'tier-split-key';
  split.appendChild(bar);
  split.appendChild(cap);
  row.appendChild(split);

  list.appendChild(row);

  // Per-row refresher: recompute range text + split bar from current values
  rowRefreshers.push(() => {
    const pct = Math.max(0, Math.min(100, parseFloat(t.artistPct) || 0));
    artistFill.style.width = pct + '%';
    cap.innerHTML = `<span>Author ${pct}%</span><span>You ${Math.round((100 - pct) * 10) / 10}%</span>`;
    const prevCap = i > 0 ? capOf(tiers[i - 1]) : 0;
    const from = i === 0 ? fmt(0, cur) : (prevCap != null ? fmt(prevCap, cur) : '—');
    const thisCap = capOf(t);
    const to = thisCap != null ? fmt(thisCap, cur) : '∞';
    range.textContent = `${from}  →  ${to}`;
  });
}

// Re-assigned inside renderProfitTierList so input handlers can refresh derived
// UI (range text, split bars, validation, preview) without rebuilding inputs.
let psUpdateDerived = () => { };

// Recommended starter: lower share until break-even, higher share after.
function psApplyTemplate() {
  if (!psActiveBookId || !BOOKS[psActiveBookId]) return;
  const book = BOOKS[psActiveBookId];
  const pc = book.productionCost || 0;
  book.profitTiers = [
    { label: 'Pre Break-even', revenueUpTo: pc || 1000, artistPct: 15 },
    { label: 'Post Break-even', revenueUpTo: null, artistPct: 35 },
  ];
  psSimGross = null;
  renderProfitTierList();
  showToast('Template applied — adjust the numbers, then Save');
}

// Validation warnings + a what-if earnings simulator, rendered into #ps-summary.
function psRenderSummary(book, cur, productionCost) {
  const summary = $('ps-summary');
  if (!summary) return;
  const tiers = book.profitTiers || [];
  const capOf = (t) => tierEffectiveCap(t, productionCost);

  // ── Validation
  const warnings = [];
  if (productionCost <= 0 && tiers.some(t => (t.label || '').toLowerCase().includes('break'))) {
    warnings.push('A “break-even” stage caps at the production cost, but this book’s production cost is 0. Set it in <b>Book catalog → Edit</b> so the cap works.');
  }
  if (tiers.some(t => { const p = parseFloat(t.artistPct); return isNaN(p) || p < 0 || p > 100; })) {
    warnings.push('Every artist % should be between 0 and 100.');
  }
  // Effective caps should rise across stages (sorted view)
  const sortedCaps = tiers.map(capOf).filter(c => c != null);
  for (let i = 1; i < sortedCaps.length; i++) {
    if (sortedCaps[i] <= sortedCaps[i - 1]) { warnings.push('Stage thresholds should increase — each “Up to” must be larger than the one before.'); break; }
  }
  // Percentages are meant to climb as costs are recovered
  const sortedByCap = [...tiers].sort((a, b) => { const ca = capOf(a), cb = capOf(b); return (ca == null ? Infinity : ca) - (cb == null ? Infinity : cb); });
  for (let i = 1; i < sortedByCap.length; i++) {
    if ((parseFloat(sortedByCap[i].artistPct) || 0) < (parseFloat(sortedByCap[i - 1].artistPct) || 0)) {
      warnings.push('Usually the artist’s % rises after break-even — a later stage currently pays a lower % than an earlier one. Intentional? Otherwise bump it up.');
      break;
    }
  }

  const validationHtml = warnings.length
    ? `<div class="alert-card">
         <span style="font-size:19px;line-height:1;margin-top:2px;">⚠️</span>
         <div>
           <b style="font-weight:700;">Check these settings:</b>
           <ul>${warnings.map(w => `<li>${w}</li>`).join('')}</ul>
         </div>
       </div>`
    : '';

  // ── What-if simulator
  let defaultGross = productionCost > 0 ? Math.round(productionCost * 2) : 1000;
  try { const st = calculateArtistEarnings(psActiveBookId); if (st && st.cumulativeRevenue > 0) defaultGross = Math.round(st.cumulativeRevenue); } catch (_) { }
  const gross = psSimGross == null ? defaultGross : psSimGross;
  const sim = psSimulateSplit(tiers, productionCost, gross);
  const artistPct = sim.gross > 0 ? (sim.totalArtist / sim.gross) * 100 : 0;

  const tierRowsHtml = sim.sorted.map((t, i) => {
    const r = sim.rows[i];
    if (r.revenue <= 0.001) return '';
    const c = capOf(t);
    const label = escapeHtml(t.label || `Stage ${i + 1}`);
    const cTxt = c != null ? `up to ${fmt(c, cur)}` : 'no ceiling';
    return `<div class="preview-table-row">
        <span>${label} <small>${cTxt} · ${parseFloat(t.artistPct) || 0}%</small></span>
        <span title="Sales in this stage">${fmt(r.revenue, cur)}</span>
        <span title="What the author earns from it">${fmt(r.artist, cur)}</span>
      </div>`;
  }).join('');

  summary.innerHTML = `
    ${validationHtml}
    <div class="preview-container">
      <div class="preview-title-row">
        <h4>Try it out</h4>
        <label class="ps-sim-field"><span>If the book earns ${escapeHtml(cur)}</span>
          <input id="ps-sim-input" type="number" inputmode="decimal" step="0.01" value="${gross}"></label>
      </div>
      <div class="preview-bar">
        <div class="preview-bar-fill" style="width:${Math.max(0, Math.min(100, artistPct))}%;"></div>
      </div>
      <div class="preview-summary-values">
        <span><small>Author, ${artistPct.toFixed(1)}%</small><strong>${fmt(sim.totalArtist, cur)}</strong></span>
        <span><small>You</small><strong>${fmt(sim.publisher, cur)}</strong></span>
      </div>
      <div class="preview-table">
        <div class="preview-table-header">
          <span>Stage</span><span>Sales</span><span>Author</span>
        </div>
        <div>${tierRowsHtml || '<p class="tier-hint">Type an amount to see the split.</p>'}</div>
      </div>
    </div>`;

  const simInput = $('ps-sim-input');
  if (simInput) {
    simInput.addEventListener('change', () => {
      const v = parseFloat(simInput.value);
      psSimGross = isNaN(v) ? 0 : v;
      psRenderSummary(book, cur, productionCost);
    });
  }
}

function addProfitTier() {
  if (!psActiveBookId || !BOOKS[psActiveBookId]) {
    showToast('Select a book first', 'warn');
    return;
  }
  const book = BOOKS[psActiveBookId];
  if (!book.profitTiers) book.profitTiers = [];
  const tiers = book.profitTiers;
  const productionCost = book.productionCost || 0;

  if (tiers.length === 0) {
    // First tier: pre break-even. Revenue threshold = production cost.
    tiers.push({ label: 'Pre Break-even', revenueUpTo: productionCost || 1000, artistPct: 15 });
  } else if (tiers.length === 1) {
    // Second tier: post break-even. No ceiling — this is the final tier.
    tiers.push({ label: 'Post Break-even', revenueUpTo: null, artistPct: 35 });
  } else {
    // Additional tiers: insert before the last (unlimited) tier
    const prev = tiers[tiers.length - 2];
    const newThreshold = prev.revenueUpTo ? prev.revenueUpTo * 2 : productionCost * 2;
    const lastTier = tiers.pop(); // pull off the unlimited final tier
    tiers.push({ label: `Tier ${tiers.length + 1}`, revenueUpTo: newThreshold, artistPct: Math.max(lastTier.artistPct + 5, 10) });
    tiers.push(lastTier);  // put unlimited tier back at the end
  }
  renderProfitTierList();
}

function removeProfitTier(idx) {
  if (!psActiveBookId || !BOOKS[psActiveBookId]) return;
  BOOKS[psActiveBookId].profitTiers.splice(idx, 1);
  renderProfitTierList();
}

function updateProfitTierField(idx, field, val) {
  if (!psActiveBookId || !BOOKS[psActiveBookId]) return;
  const tier = BOOKS[psActiveBookId].profitTiers[idx];
  if (!tier) return;
  if (field === 'upTo' || field === 'artistPct') tier[field] = parseFloat(val) || 0;
  else tier[field] = val;
}

async function saveProfitTiers() {
  if (!psActiveBookId) { showToast('No book selected', 'warn'); return; }
  const ind = $('ps-save-indicator');
  if (ind) ind.classList.add('show');

  const editedTiers = BOOKS[psActiveBookId] ? BOOKS[psActiveBookId].profitTiers : null;

  try {
    await syncCatalog();
    if (BOOKS[psActiveBookId] && editedTiers) {
      BOOKS[psActiveBookId].profitTiers = editedTiers;
    }
    await saveCatalogWithDeletions();
    showToast('✓ Profit tiers saved');
    if (activeBook === psActiveBookId) screens.updateDash();
  } catch (e) {
    showToast('⚠ Error saving tiers', 'err');
  } finally {
    if (ind) setTimeout(() => ind.classList.remove('show'), 1500);
  }
}

// Thin wrapper over the pure calcArtistEarnings (src/lib/earnings.js) that
// resolves the book/state from app globals. The money math itself is unit-tested
// in tests/earnings.test.js.
function calculateArtistEarnings(bookId) {
  const book = BOOKS[bookId];
  if (!book) return null;
  const s = states[bookId] || defaultState(book);
  return calcArtistEarnings(book, s);
}

export {
  addProfitTier,
  calculateArtistEarnings,
  forgetProfitBook,
  pickProfitBook,
  psApplyTemplate,
  psRenderSummary,
  psSimulateSplit,
  removeProfitTier,
  renderProfitSettings,
  renderProfitTierList,
  saveProfitTiers,
  updateProfitTierField,
};
