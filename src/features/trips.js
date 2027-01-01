/** Trips: the list, choosing one for a cost, and creating or changing one. */
import { storageGet, storageSet } from '../data/device.js';
import { now, on } from '../lib/actions.js';
import { _tcOpenTripName } from './tax-entries.js';
import { draw } from '../lib/draw.js';
import { openM, closeM, confirmDialog } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { sumMoney } from '../lib/cents.js';
import { canonicalExpenseCategory } from '../lib/expense-categories.js';
import { deductibleAmount } from '../lib/deductibility.js';
import {
  _tcEmptyTripBucket, _tcExpenseBaseAmount, _tcFindTripRecord, _tcGetTripsSummaryAll, _tcTripRecords, tcCloseTripDropdown,
} from './tax-records.js';
import { _tcForgetConfirming } from './pending-expenses.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { renderTaxCenter } from './taxcentre-door.js';

// Read at load: a throw here (site data blocked) would stop the app starting.
let _tcTripsViewMode = storageGet('tc_trips_view_mode', 'cards');

function tcSetTripsView(mode) {
  _tcTripsViewMode = mode === 'table' ? 'table' : 'cards';
  storageSet('tc_trips_view_mode', _tcTripsViewMode);
  const cardsBtn = $('tc-trips-btn-cards');
  const tableBtn = $('tc-trips-btn-table');
  const cardsView = $('tc-trip-cards-view');
  const tableView = $('tc-trip-table-view');

  if (cardsBtn && tableBtn && cardsView && tableView) {
    if (_tcTripsViewMode === 'cards') {
      cardsBtn.classList.add('active');
      tableBtn.classList.remove('active');
      cardsView.style.display = 'block';
      tableView.style.display = 'none';
    } else {
      tableBtn.classList.add('active');
      cardsBtn.classList.remove('active');
      tableView.style.display = 'block';
      cardsView.style.display = 'none';
    }
  }
}

// Okabe-Ito, in a fixed order, with the channel chart's neutral for "Other"
// (see TC_CATEGORY_RANK_DOTS above). Each segment carries its category in its
// title, and the trip card lists the categories in text.
const TC_TRIP_CAT_COLORS = {
  'Travel & Transit': '#0072B2',
  'Lodging & Hotel': '#D55E00',
  'Meals & Entertainment': '#CC79A7',
  'Booths & Fairs': '#009E73',
  'Supplies & Printing': '#E69F00',
  'Other': '#6B655B'
};

// Meta line for a trip card / detail header: destination and planned dates.
function _tcTripRecordMeta(rec) {
  if (!rec) return '';
  const bits = [];
  if (rec.destination) bits.push(`📍 ${escapeHtml(rec.destination)}`);
  if (rec.startDate || rec.endDate) {
    const span = rec.startDate && rec.endDate && rec.startDate !== rec.endDate
      ? `${rec.startDate} → ${rec.endDate}`
      : (rec.startDate || rec.endDate);
    bits.push(`🗓 ${escapeHtml(span)}`);
  }
  if (rec.purpose) bits.push(`🎯 ${escapeHtml(rec.purpose)}`);
  return bits.join(' &nbsp;·&nbsp; ');
}

function tcRenderQuickTripChips() {
  const chipsContainer = $('tc-trip-quick-chips');
  if (!chipsContainer) return;

  const tripSummary = _tcGetTripsSummaryAll();
  const sortedTrips = Object.keys(tripSummary)
    .map(name => ({ name, ...tripSummary[name] }))
    .sort((a, b) => {
      // ⚡ Bolt Optimization: Replace slow localeCompare with string inequality for ISO dates
      const dA = a.latestDate || '';
      const dB = b.latestDate || '';
      return dA > dB ? -1 : (dA < dB ? 1 : 0);
    })
    .slice(0, 5);

  if (sortedTrips.length === 0) {
    chipsContainer.innerHTML = '';
    return;
  }

  const currentVal = ($('tc-exp-trip')?.value || '').trim();
  const chipsHtml = sortedTrips.map(t => {
    const isActive = currentVal.toLowerCase() === t.name.toLowerCase();
    return `<button type="button" class="tc-trip-chip ${isActive ? 'is-active' : ''}" ${on.click('tcSelectTripOption', 'tc-exp-trip', String(t.name))}>
      ✈ ${escapeHtml(t.name)} <span class="count-pill">${t.count}</span>
    </button>`;
  }).join('');

  draw(chipsContainer, chipsHtml);
}

function tcUpdateTripSelectedPreview() {
  const input = $('tc-exp-trip');
  const preview = $('tc-trip-selected-preview');
  if (!input || !preview) return;

  const val = (input.value || '').trim();
  if (!val) {
    preview.style.display = 'none';
    preview.innerHTML = '';
    return;
  }

  const summary = _tcGetTripsSummaryAll();
  const tripInfo = summary[val];
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';

  if (tripInfo) {
    preview.style.display = 'flex';
    draw(preview, `
      <span>✈ <b>Active Trip:</b> ${escapeHtml(val)} &bull; ${tripInfo.count} expense${tripInfo.count === 1 ? '' : 's'} logged (<span style="color:var(--os-dot-bad);font-weight:700;">-${fmt(tripInfo.total, baseCurrency)}</span>)</span>
      <button class="clear-btn" type="button" ${on.click('tcClearSelectedTrip', 'tc-exp-trip')} title="Clear trip assignment">✕ Clear</button>
    `);
  } else {
    preview.style.display = 'flex';
    draw(preview, `
      <span>✨ <b>New Trip:</b> ${escapeHtml(val)} (will be created on save)</span>
      <button class="clear-btn" type="button" ${on.click('tcClearSelectedTrip', 'tc-exp-trip')} title="Clear trip assignment">✕ Clear</button>
    `);
  }
}

function tcClearSelectedTrip(inputId) {
  const input = $(inputId);
  if (input) {
    input.value = '';
    if (inputId === 'tc-exp-trip') {
      tcUpdateTripSelectedPreview();
      tcRenderQuickTripChips();
    }
  }
}

function tcOpenTripDropdown(inputId) {
  tcFilterTripDropdown(inputId);
  const menu = $(`${inputId}-menu`);
  if (menu) menu.classList.add('is-open');
  const btn = menu?.previousElementSibling;
  if (btn?.classList.contains('tc-trip-dropdown-btn')) btn.setAttribute('aria-expanded', 'true');
}

function tcToggleTripDropdown(inputId) {
  const menu = $(`${inputId}-menu`);
  if (menu) {
    if (menu.classList.contains('is-open')) {
      tcCloseTripDropdown(inputId);
    } else {
      tcOpenTripDropdown(inputId);
    }
  }
}

function tcFilterTripDropdown(inputId) {
  const input = $(inputId);
  const menu = $(`${inputId}-menu`);
  if (!input || !menu) return;

  const filterText = (input.value || '').trim().toLowerCase();
  const summary = _tcGetTripsSummaryAll();
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';

  const allNames = Object.keys(summary).sort();
  const matched = allNames.filter(name => name.toLowerCase().includes(filterText));

  let html = matched.map(name => {
    const t = summary[name];
    return `<div class="tc-trip-option" ${on.click('tcSelectTripOption', String(inputId), String(name))}>
      <div class="tc-trip-option-main">
        <span>✈</span>
        <span class="tc-trip-option-name">${escapeHtml(name)}</span>
      </div>
      <div class="tc-trip-option-meta">
        <span class="tc-trip-option-count">${t.count} item${t.count === 1 ? '' : 's'}</span>
        <span class="tc-trip-option-amount">-${fmt(t.total, baseCurrency)}</span>
      </div>
    </div>`;
  }).join('');

  if (filterText && !allNames.some(name => name.toLowerCase() === filterText)) {
    html += `<div class="tc-trip-create-option" ${on.click('tcSelectTripOption', String(inputId), String(input.value.trim()))}>
      ➕ Add new trip: "${escapeHtml(input.value.trim())}"
    </div>`;
  }

  if (!html) {
    html = `<div style="padding:10px 12px;font-size:13px;color:var(--os-muted);text-align:center;">No existing trips. Type a name to create one!</div>`;
  }

  draw(menu, html);
  menu.classList.add('is-open');
}

function tcSelectTripOption(inputId, tripName) {
  const input = $(inputId);
  if (input) {
    input.value = tripName;
    tcCloseTripDropdown(inputId);
    if (inputId === 'tc-exp-trip') {
      tcUpdateTripSelectedPreview();
      tcRenderQuickTripChips();
    }
  }
}

// ── CREATE / EDIT A TRIP ──────────────────────────────────────────────────
// _tcTripEditingName is null for a brand-new trip and holds the original name
// while editing, so a rename can carry the assigned expenses across with it.
let _tcTripEditingName = null;

function _tcSetTripFormError(msg) {
  const box = $('tc-new-trip-err');
  if (!box) return;
  box.textContent = msg || '';
  box.style.display = msg ? 'block' : 'none';
}

function _tcFillTripForm(rec) {
  const set = (id, val) => { const el = $(id); if (el) el.value = val ?? ''; };
  set('tc-new-trip-name', rec?.name);
  set('tc-new-trip-dest', rec?.destination);
  set('tc-new-trip-start', rec?.startDate);
  set('tc-new-trip-end', rec?.endDate);
  set('tc-new-trip-purpose', rec?.purpose);
  set('tc-new-trip-notes', rec?.notes);
  const budget = rec?.name ? (TAX_CENTER.tripBudgets?.[rec.name] || '') : '';
  set('tc-new-trip-budget', budget);
  _tcSetTripFormError('');
}

function openNewTrip(prefillName) {
  _tcTripEditingName = null;
  _tcFillTripForm(prefillName ? { name: prefillName } : null);
  const heading = $('tc-new-trip-heading');
  if (heading) heading.textContent = 'Create a business trip';
  const saveBtn = $('tc-new-trip-save');
  if (saveBtn) saveBtn.textContent = 'Create trip';
  const delBtn = $('tc-new-trip-delete');
  if (delBtn) delBtn.style.display = 'none';
  openM('tc-new-trip');
  setTimeout(() => $('tc-new-trip-name')?.focus(), 50);
}

// Opens the same form against the trip currently shown in the detail modal.
function openEditTripDetails(tripName) {
  const name = (tripName || _tcOpenTripName || '').trim();
  if (!name) return;
  _tcTripEditingName = name;
  _tcFillTripForm(_tcFindTripRecord(name) || { name });
  const heading = $('tc-new-trip-heading');
  if (heading) heading.textContent = 'Edit trip details';
  const saveBtn = $('tc-new-trip-save');
  if (saveBtn) saveBtn.textContent = 'Save changes';
  const delBtn = $('tc-new-trip-delete');
  if (delBtn) delBtn.style.display = '';
  closeM('tc-trip-detail');
  openM('tc-new-trip');
  setTimeout(() => $('tc-new-trip-name')?.focus(), 50);
}

// Live validation on the name field: blank and duplicate names are the only
// two ways this form can be wrong, so say so before the user hits Save.
function tcNewTripValidate() {
  const name = ($('tc-new-trip-name')?.value || '').trim();
  const saveBtn = $('tc-new-trip-save');
  let err = '';
  if (!name) {
    err = '';
  } else {
    const clash = _tcFindTripRecord(name);
    if (clash && (clash.name || '').trim().toLowerCase() !== (_tcTripEditingName || '').trim().toLowerCase()) {
      err = `A trip called "${clash.name}" already exists.`;
    }
  }
  _tcSetTripFormError(err);
  if (saveBtn) saveBtn.disabled = !!err;
  return !err && !!name;
}

async function saveNewTrip() {
  const name = ($('tc-new-trip-name')?.value || '').trim();
  if (!name) {
    _tcSetTripFormError('Give the trip a name — that is what expenses get grouped under.');
    $('tc-new-trip-name')?.focus();
    return;
  }
  if (!tcNewTripValidate()) return;

  const startDate = ($('tc-new-trip-start')?.value || '').trim();
  const endDate = ($('tc-new-trip-end')?.value || '').trim();
  if (startDate && endDate && endDate < startDate) {
    _tcSetTripFormError('The end date falls before the start date.');
    return;
  }

  const rec = {
    id: _tcTripEditingName ? (_tcFindTripRecord(_tcTripEditingName)?.id || Date.now()) : Date.now(),
    name,
    destination: ($('tc-new-trip-dest')?.value || '').trim(),
    startDate,
    endDate,
    purpose: ($('tc-new-trip-purpose')?.value || '').trim(),
    notes: ($('tc-new-trip-notes')?.value || '').trim(),
    created: _tcFindTripRecord(_tcTripEditingName || name)?.created || today(),
  };

  const records = _tcTripRecords();
  const existingIdx = records.findIndex(t => (t.name || '').trim().toLowerCase() === (_tcTripEditingName || name).trim().toLowerCase());
  if (existingIdx >= 0) records[existingIdx] = rec;
  else records.push(rec);

  // A rename has to follow the expenses, or the trip's spend silently detaches.
  let moved = 0;
  if (_tcTripEditingName && _tcTripEditingName !== name) {
    (TAX_CENTER.businessExpenses || []).forEach(e => {
      if ((e.trip || '').trim() === _tcTripEditingName) { e.trip = name; moved++; }
    });
    if (TAX_CENTER.tripBudgets?.[_tcTripEditingName] != null) {
      TAX_CENTER.tripBudgets[name] = TAX_CENTER.tripBudgets[_tcTripEditingName];
      delete TAX_CENTER.tripBudgets[_tcTripEditingName];
    }
  }

  const budgetRaw = ($('tc-new-trip-budget')?.value || '').trim();
  const budget = parseFloat(budgetRaw);
  if (!TAX_CENTER.tripBudgets) TAX_CENTER.tripBudgets = {};
  if (budgetRaw && !isNaN(budget) && budget > 0) TAX_CENTER.tripBudgets[name] = budget;
  else delete TAX_CENTER.tripBudgets[name];

  const wasEditing = _tcTripEditingName;
  _tcTripEditingName = null;
  closeM('tc-new-trip');
  await saveTaxCenter();
  renderTaxCenter();

  if (wasEditing) {
    showToast(moved ? `✓ Trip updated (${moved} expense${moved === 1 ? '' : 's'} moved)` : '✓ Trip updated');
  } else {
    showToast(`✓ Trip "${name}" created — assign expenses to it when you log them`);
    // Pre-select the fresh trip in the expense logger so the next thing the
    // user types lands on it.
    tcSelectTripOption('tc-exp-trip', name);
  }
}

async function deleteTripRecord() {
  const name = _tcTripEditingName;
  if (!name) return;
  const assigned = (TAX_CENTER.businessExpenses || []).filter(e => (e.trip || '').trim() === name).length;
  const msg = assigned
    ? `Delete the trip "${name}"? The ${assigned} expense${assigned === 1 ? '' : 's'} assigned to it stay in your ledger but lose the trip grouping.`
    : `Delete the trip "${name}"?`;
  if (!(await confirmDialog(msg, { okLabel: 'Delete trip', danger: true }))) return;

  TAX_CENTER.trips = _tcTripRecords().filter(t => (t.name || '').trim().toLowerCase() !== name.trim().toLowerCase());
  (TAX_CENTER.businessExpenses || []).forEach(e => { if ((e.trip || '').trim() === name) e.trip = ''; });
  if (TAX_CENTER.tripBudgets) delete TAX_CENTER.tripBudgets[name];

  _tcTripEditingName = null;
  closeM('tc-new-trip');
  await saveTaxCenter();
  renderTaxCenter();
  showToast(`✓ Trip "${name}" deleted`);
}

// Jump from a trip straight into the expense logger with the trip pre-filled.
// Without this, a freshly created trip tells you to go assign an expense and
// then leaves you to scroll up and retype its name — the one place the whole
// flow could still lose the connection it just made.
function logExpenseForTrip(tripName) {
  const name = (tripName || _tcOpenTripName || '').trim();
  if (!name) return;
  // A different entry point into the same form — not a pending confirmation —
  // so any confirm-flow link from an earlier, abandoned edit no longer applies.
  _tcForgetConfirming();
  closeM('tc-trip-detail');
  tcSelectTripOption('tc-exp-trip', name);

  const card = $('tc-expense-form-card');
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // A brief ring so it is obvious *which* card the page just jumped to.
    card.classList.add('tc-flash-target');
    setTimeout(() => card.classList.remove('tc-flash-target'), 1600);
  }
  setTimeout(() => $('tc-exp-desc')?.focus(), 400);
  showToast(`Logging to “${name}” — fill in the expense below`);
}

/** Every trip of a year by name, the ones with no cost yet too: what it cost, by category, and its own record. @param {string} selectedYear */
function tripsOf(selectedYear) {
  /** @type {Record<string, any>} */
  const tripSummary = {};
  // Declared trips show up even with zero expenses — that is the whole point of
  // being able to create one before you have spent anything on it. A trip with
  // dates outside the selected year is filtered out like its expenses would be.
  _tcTripRecords().forEach(rec => {
    const name = (rec.name || '').trim();
    if (!name) return;
    if (selectedYear !== 'all') {
      const years = [rec.startDate, rec.endDate, rec.created].filter(Boolean).map(d => String(d).substring(0, 4));
      if (years.length && !years.includes(selectedYear)) return;
    }
    tripSummary[name] = _tcEmptyTripBucket(rec);
  });
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const eYear = e.date ? e.date.substring(0, 4) : '';
    if (selectedYear !== 'all' && eYear !== selectedYear) return;
    const t = (e.trip || '').trim();
    if (!t) return;
    const eCur = e.currency || 'CAD';
    const eBase = _tcExpenseBaseAmount(e);
    const cat = canonicalExpenseCategory(e.cat, 'Other');
    if (!tripSummary[t]) tripSummary[t] = { total: 0, count: 0, items: [], categories: {}, minDate: '', maxDate: '' };
    tripSummary[t].total += eBase;
    tripSummary[t].count++;
    if (!tripSummary[t].categories[cat]) tripSummary[t].categories[cat] = 0;
    tripSummary[t].categories[cat] += eBase;
    // The CRA limit (50% of meals) applies to the same spend; the report shows
    // it as the deductible figure while budgets keep tracking what was spent.
    tripSummary[t].deductible = (tripSummary[t].deductible || 0) + deductibleAmount(cat, eBase);

    if (e.date) {
      if (!tripSummary[t].minDate || e.date < tripSummary[t].minDate) tripSummary[t].minDate = e.date;
      if (!tripSummary[t].maxDate || e.date > tripSummary[t].maxDate) tripSummary[t].maxDate = e.date;
    }

    tripSummary[t].items.push({ ...e, baseAmount: eBase, origCurrency: eCur, origAmount: e.amount || 0 });
  });
  return tripSummary;
}

function _tcRenderTripsPanel(selectedYear, baseCurrency) {
  const tripBody = $('tc-trip-body');
  const cardsGrid = $('tc-trip-cards-grid');
  const statsBar = $('tc-trip-stats-bar');

  const tripSummary = tripsOf(selectedYear);

  window._tcTripDetail = { baseCurrency, byName: tripSummary };

  const tripList = Object.keys(tripSummary)
    .map(t => ({ name: t, ...tripSummary[t] }))
    .sort((a, b) => b.total - a.total);

  // Render Stats Bar
  drawTripStats(baseCurrency, statsBar, tripList);

  // Render Visual Cards Grid
  drawTripCards(baseCurrency, cardsGrid, tripList);

  // Render Table View
    if (tripBody) {
    draw(tripBody, tripList.map(t => `
        <tr ${on.click('showTripDetail', now('data.trip'))} data-trip="${escapeHtml(t.name)}" style="cursor:pointer;" title="Click to view ${t.count} expense${t.count === 1 ? '' : 's'}">
          <td style="color:var(--os-ink);text-decoration:underline;">✈ ${escapeHtml(t.name)}</td>
          <td class="r tnum">${t.count}</td>
          <td class="r tnum" style="font-weight:bold;color:var(--os-text-bad);">${t.count === 0 ? '<span style="color:var(--os-muted);font-weight:600;">Planned</span>' : `- ${fmt(t.total, baseCurrency)}`}</td>
        </tr>
    `).join('') || `<tr><td colspan="3"><div class="empty-state" style="padding:16px;"><span aria-hidden="true" style="font-size:20px;display:block;margin-bottom:4px;">✈</span><strong>No trips logged yet</strong><div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">Press <b>✈ New trip</b> above to create one.</div></div></td></tr>`);
  }

  // Sync current view mode toggle button states
  tcSetTripsView(_tcTripsViewMode);

  // Render quick chips for expense logger input
  tcRenderQuickTripChips();
  tcUpdateTripSelectedPreview();
}

/** The totals at the top. */
function drawTripStats(baseCurrency, statsBar, tripList) {
  if (statsBar) {
    const totalTrips = tripList.length;
    const totalSpent = sumMoney(tripList, t => t.total);
    const topTrip = tripList[0];
    const avgSpent = totalTrips > 0 ? totalSpent / totalTrips : 0;

    draw(statsBar, `
      <div class="tc-trip-stat-card">
        <div class="tc-trip-stat-val">${totalTrips}</div>
        <div class="tc-trip-stat-lbl">Active Business Trips</div>
      </div>
      <div class="tc-trip-stat-card">
        <div class="tc-trip-stat-val" style="color:var(--os-dot-bad);">${fmt(totalSpent, baseCurrency)}</div>
        <div class="tc-trip-stat-lbl">Total Trip Portfolio Spend</div>
      </div>
      <div class="tc-trip-stat-card">
        <div class="tc-trip-stat-val">${topTrip ? escapeHtml(topTrip.name) : '—'}</div>
        <div class="tc-trip-stat-lbl">Highest Spend Event ${topTrip ? `(${fmt(topTrip.total, baseCurrency)})` : ''}</div>
      </div>
      <div class="tc-trip-stat-card">
        <div class="tc-trip-stat-val">${fmt(avgSpent, baseCurrency)}</div>
        <div class="tc-trip-stat-lbl">Average Spend per Trip</div>
      </div>
    `);
  }
}

/** A card for each trip. */
function drawTripCards(baseCurrency, cardsGrid, tripList) {
  if (cardsGrid) {
    if (tripList.length === 0) {
      draw(cardsGrid, `
        <div class="empty-state tc-trip-empty-state" style="grid-column:1/-1;">
          <div class="e-icon" aria-hidden="true">✈</div>
          <strong style="font-size:14px;font-weight:700;color:var(--os-ink);margin-bottom:4px;display:block;">No Business Trips Logged Yet</strong>
          <p style="font-size:12.5px;color:var(--os-second);max-width:380px;margin:0 auto 12px;line-height:1.45;">Create a trip (e.g. "Toronto Book Fair") and every travel, lodging and booth expense you assign to it totals here, ready for your tax return.</p>
          <button class="btn gold sm" type="button" ${on.click('openNewTrip')} style="min-height:44px;display:inline-flex;align-items:center;gap:6px;">
            <span aria-hidden="true">✈</span>
            <span>Create your first trip</span>
          </button>
        </div>
      `);
    } else {
      draw(cardsGrid, tripList.map(t => {
        const catEntries = Object.entries(t.categories);
        const catSegs = catEntries.map(([cat, amt]) => {
          const pct = t.total > 0 ? ((amt / t.total) * 100).toFixed(1) : '0.0';
          const color = TC_TRIP_CAT_COLORS[cat] || 'var(--os-ink)';
          return `<div class="tc-trip-cat-seg" style="width:${pct}%;background:${color};" title="${escapeHtml(cat)}: ${fmt(amt, baseCurrency)} (${pct}%)"></div>`;
        }).join('');

        const dateSpan = t.minDate && t.maxDate
          ? (t.minDate === t.maxDate ? t.minDate : `${t.minDate} &rarr; ${t.maxDate}`)
          : (t.count === 0 ? 'Dates not set' : 'Multiple Dates');
        const recMeta = _tcTripRecordMeta(t.record ?? _tcFindTripRecord(t.name));

        const targetBudget = TAX_CENTER.tripBudgets?.[t.name] || 0;
        let budgetHtml = '';
        if (targetBudget > 0) {
          const pct = Math.min(100, Math.round((t.total / targetBudget) * 100));
          const isOver = t.total > targetBudget;
          const barColor = isOver ? 'var(--os-text-bad)' : pct > 85 ? 'var(--os-ink-hover)' : 'var(--os-dot-good)';
          const badgeText = isOver
            ? `⚠️ OVER BUDGET (+${fmt(t.total - targetBudget, baseCurrency)})`
            : `🎯 ${pct}% of ${fmt(targetBudget, baseCurrency)} budget`;
          budgetHtml = `
            <div style="margin-bottom:12px;font-size:12.5px;">
              <div style="display:flex;justify-content:space-between;margin-bottom:3px;font-weight:600;color:${isOver ? 'var(--os-text-bad)' : 'var(--os-second)'};">
                <span>${badgeText}</span>
              </div>
              <div style="height:5px;background:var(--os-inset);border-radius:var(--os-r-field);overflow:hidden;">
                <div style="height:100%;width:${pct}%;background:${barColor};border-radius:var(--os-r-field);transition:width 0.3s ease;"></div>
              </div>
            </div>
          `;
        }

        return `
          <div class="tc-trip-card" ${on.click('showTripDetail', String(t.name))}>
            <div>
              <div class="tc-trip-card-head">
                <h4 class="tc-trip-card-title">✈ ${escapeHtml(t.name)}</h4>
                <div class="tc-trip-card-total">${t.count === 0 ? '<span class="tc-trip-badge-new">Planned</span>' : `-${fmt(t.total, baseCurrency)}`}</div>
              </div>
              <div class="tc-trip-card-meta">
                <span>📅 ${dateSpan}</span>
                <span>•</span>
                <span>📄 ${t.count} expense${t.count === 1 ? '' : 's'}</span>
              </div>
              ${recMeta ? `<div class="tc-trip-card-meta tc-trip-card-submeta">${recMeta}</div>` : ''}
              ${t.count === 0
                ? `<div class="tc-trip-card-empty">No expenses assigned yet — pick this trip when you log one.</div>`
                : `<div class="tc-trip-cat-bar" aria-label="Category breakdown bar">${catSegs}</div>`}
              ${budgetHtml}
            </div>
            <div class="tc-trip-card-foot">
              <span style="color:var(--os-muted);font-size:12.5px;">Click to view expenses & breakdown</span>
              <span style="color:var(--os-ink);font-weight:700;">View Details &rarr;</span>
            </div>
          </div>
        `;
      }).join(''));
    }
  }
}

export {
  tripsOf,
  _tcRenderTripsPanel, deleteTripRecord, logExpenseForTrip, openEditTripDetails, openNewTrip, saveNewTrip,
  tcClearSelectedTrip, tcFilterTripDropdown, tcNewTripValidate, tcOpenTripDropdown, tcRenderQuickTripChips,
  tcSelectTripOption, tcSetTripsView, tcToggleTripDropdown, tcUpdateTripSelectedPreview,
};
