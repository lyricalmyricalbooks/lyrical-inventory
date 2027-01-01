/** Costs with no record, costs that look misfiled, and the categories panel. */
import { now, on, registerActions, registeredActions } from '../lib/actions.js';
import { BOOKS, states } from '../core/store.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { DEFAULT_SNOOZE_DAYS, findDeductionGaps, gapNoteState, snoozeUntil } from '../lib/deduction-gaps.js';
import { findCategoryMismatches } from '../lib/category-fit.js';
import { renderLedgerChecks } from './ledger-checks.js';
import { deductibleAmount, deductibleRate } from '../lib/deductibility.js';
import { _tcGetTripsSummaryAll } from './tax-records.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';

// Rank-based dot colors for the category breakdown — the same colour-vision-
// safe Okabe-Ito set as the sales-channel chart (lib/channel-colors.js)
// and the trip category bars below, so every "which bucket is this" mark in
// the app speaks one validated language. These were pre-Riso Tailwind hues
// (rose/indigo/teal) led by the pale flare --gold3, which sat at 1.6:1 on a
// white card. Only the top few ranks get a distinct hue; the long tail shares
// a single muted dot, and every row is named in text beside its dot.
const TC_CATEGORY_RANK_DOTS = ['#0072B2', '#D55E00', '#CC79A7', '#009E73'];

/** A ledger's costs by category: what left the account, and the part of it that counts for tax. @param {any[]} allLedger */
function categoriesOf(allLedger) {
  // ⚡ Bolt: Loop Fusion. Combined filter, foreach and reduce into a single pass to eliminate intermediate arrays
  /** @type {Record<string, any>} */
  const catSummary = {};
  let grandTotal = 0;
  let totalTxns = 0;
  for (let i = 0; i < allLedger.length; i++) {
    const ex = allLedger[i];
    if (!ex.isIncome) {
      const c = ex.cat || 'Uncategorized';
      if (!catSummary[c]) catSummary[c] = { total: 0, spent: 0, rate: deductibleRate(c), count: 0, items: [] };
      // `total` is what the CRA lets us deduct (Meals & Entertainment is
      // capped at 50%); `spent` is what actually left the bank account.
      const deductible = deductibleAmount(c, ex.baseAmount);
      catSummary[c].total += deductible;
      catSummary[c].spent += ex.baseAmount;
      catSummary[c].count++;
      catSummary[c].items.push(ex);
      grandTotal += deductible;
      totalTxns++;
    }
  }
  return { catSummary, grandTotal, totalTxns };
}

function _tcRenderCategoryPanel(allLedger, baseCurrency) {
  const catBody = $('tc-category-body');
  const catFoot = $('tc-category-foot');
  if (catBody) {
    const { catSummary, grandTotal, totalTxns } = categoriesOf(allLedger);
    const catList = Object.keys(catSummary).map(c => ({ name: c, ...catSummary[c] })).sort((a, b) => b.total - a.total);

    // Stash by index so the detail modal can read transactions without escaping issues.
    window._tcCategoryDetail = {
      baseCurrency,
      byName: catSummary
    };

    draw(catBody, catList.map((c, i) => {
      const pct = grandTotal > 0 ? (c.total / grandTotal) * 100 : 0;
      // Clamp so a real-but-tiny share (e.g. 0.04%) still renders a sliver instead of vanishing.
      const barWidth = pct > 0 ? Math.max(pct, 1.5) : 0;
      // A category worth $11 out of $31k rounds to "0.0%", which reads as an
      // error rather than a rounding artifact — say "<0.1%" instead.
      const pctLabel = pct >= 10 ? `${pct.toFixed(0)}%` : (pct > 0 && pct < 0.1 ? '&lt;0.1%' : `${pct.toFixed(1)}%`);
      const dotColor = TC_CATEGORY_RANK_DOTS[i] || 'var(--os-muted)';
      const txnLabel = `${c.count} transaction${c.count === 1 ? '' : 's'}`;
      // The row carries the click for a fat mouse/touch target, but the
      // keyboard path and the accessible name live on a real <button> in the
      // first cell — putting role="button" on the <tr> would strip the row out
      // of the table semantics screen readers rely on to read the other cells.
      return `
          <tr ${on.click('showCategoryDetail', now('data.cat'))} data-cat="${escapeHtml(c.name)}" style="cursor:pointer;" title="${escapeHtml(c.name)} — ${txnLabel}, ${pctLabel} of total deductible spend">
            <td><span class="tc-cat-name"><span class="con-group-dot" style="background:${dotColor};"></span><button type="button" class="tc-cat-link" ${on.click(['$stop'], ['showCategoryDetail', String(c.name)])}>${escapeHtml(c.name)}</button></span></td>
            <td class="r">${c.count}</td>
            <td class="r">
              <span class="tc-cat-pct" role="img" aria-label="${pctLabel} of total">
                <span class="con-row-progress"><span class="con-row-progress-bar" style="width:${barWidth}%;"></span></span>
                <span class="tc-cat-pct-label" aria-hidden="true">${pctLabel}</span>
              </span>
            </td>
            <td class="r" style="font-weight:bold;color:var(--os-text-bad);">- ${fmt(c.total, baseCurrency)}<span class="tc-cat-chevron" aria-hidden="true">›</span>${c.rate < 1 ? `<span class="tc-cat-limit">${Math.round(c.rate * 100)}% of ${fmt(c.spent, baseCurrency)} spent (CRA limit)</span>` : ''}</td>
          </tr>
      `;
    }).join('') || `<tr><td colspan="4"><div class="empty-state" style="padding:1rem;">No deductible expenses recorded</div></td></tr>`);

    if (catFoot) {
      draw(catFoot, catList.length ? `
        <tr class="tc-cat-foot-row">
          <td>${catList.length} categor${catList.length === 1 ? 'y' : 'ies'}</td>
          <td class="r">${totalTxns}</td>
          <td class="r tc-cat-foot-pct">100%</td>
          <td class="r" style="color:var(--os-text-bad);">- ${fmt(grandTotal, baseCurrency)}</td>
        </tr>
      ` : '');
    }
  }
}

// ── COSTS WITH NO RECORD ─────────────────────────────────────────────────────
//
// The panel behind the "Missing Costs" sub-tab. The finding logic is all in
// src/lib/deduction-gaps.js and is pure; this only assembles what it needs,
// draws the result, and remembers what the publisher said about each item.
//
// Deliberately worded throughout as a gap in the RECORDS, never as tax advice.
// Whether a cost can be claimed depends on where they file and is an
// accountant's question; whether they took four hundred dollars at a fair and
// logged no costs for it is a fact about this database.

function _dedNotes() {
  if (!TAX_CENTER.deductionNotes || typeof TAX_CENTER.deductionNotes !== 'object') {
    TAX_CENTER.deductionNotes = {};
  }
  return TAX_CENTER.deductionNotes;
}

function _dedContext() {
  let tripsSummary = {};
  try { tripsSummary = _tcGetTripsSummaryAll() || {}; } catch (_) { tripsSummary = {}; }
  return { books: BOOKS, states, taxCenter: TAX_CENTER, tripsSummary };
}

/** One gap, as a card the publisher can act on or put off. */
function _dedGapHtml(gap, cur) {
  const amount = gap.estimate == null
    ? '<span class="ded-amount is-unknown" title="Not enough history to estimate">&mdash;</span>'
    : `<span class="ded-amount intel-fig">${escapeHtml(cur)} ${gap.estimate.toFixed(2)}</span>`;
  return `<div class="ded-gap card">
      <div class="ded-gap-top">
        <div class="ded-gap-head">
          <strong class="ded-gap-title">${escapeHtml(gap.title)}</strong>
          <span class="pill gray">${escapeHtml(gap.category)}</span>
        </div>
        ${amount}
      </div>
      <p class="ded-gap-detail">${escapeHtml(gap.detail)}</p>
      ${gap.estimateBasis ? `<p class="ded-gap-basis">Estimated from ${escapeHtml(gap.estimateBasis)}.</p>` : ''}
      <p class="ded-gap-prompt">${escapeHtml(gap.prompt)}</p>
      <div class="ded-gap-actions">
        <button type="button" class="btn gold sm sys-target" ${on.click('switchTaxCenterSubTab', 'ledger')}>Add the cost</button>
        <button type="button" class="btn ghost sm sys-target" ${on.click('snoozeDeductionGap', String(gap.id))}>Remind me later</button>
        <button type="button" class="btn ghost sm sys-target" ${on.click('dismissDeductionGap', String(gap.id))}>Not a cost I have</button>
      </div>
    </div>`;
}

/** Every cost that looks missing or filed in the wrong place and was not put off or waved away. */
function openCostGaps() {
  const notes = _dedNotes(); const ctx = _dedContext(); const day = today();
  return [...findDeductionGaps(ctx).gaps, ...findCategoryMismatches(ctx).filter(f => gapNoteState(notes[f.id], day) === 'open')];
}

function renderDeductionGaps() {
  const host = $('tc-deductions-body');
  if (!host || isAuthor()) return;
  renderLedgerChecks();
  renderCategoryMismatches();

  const out = findDeductionGaps(_dedContext());
  const cur = TAX_CENTER.settings?.baseCurrency || 'CAD';

  const total = $('tc-deductions-total');
  if (total) {
    total.textContent = out.totalEstimate > 0 ? `${cur} ${out.totalEstimate.toFixed(2)}` : '—';
  }
  const status = $('tc-deductions-status');
  if (status) {
    status.textContent = out.gaps.length
      ? `${out.gaps.length} ${out.gaps.length === 1 ? 'gap' : 'gaps'} found in your records.`
      : 'Nothing missing that this can see.';
  }

  const hiddenNote = out.hidden
    ? `<p class="ded-hidden">${out.hidden} ${out.hidden === 1 ? 'item is' : 'items are'} put off or dismissed.
         <button type="button" class="btn ghost sm sys-target" ${on.click('restoreDeductionGaps')}>Show them again</button></p>`
    : '';

  if (!out.gaps.length) {
    draw(host, `<div class="empty-state sys-empty">
        <div class="e-icon" aria-hidden="true">🔎</div>
        <strong>Nothing obviously missing</strong>
        <span>Every fair with takings has costs against it, and the regular ones are all present.
          This checks again whenever you open it, so it will catch the next gap as it appears.</span>
      </div>${hiddenNote}`);
    return;
  }

  draw(host, out.gaps.map(g => _dedGapHtml(g, cur)).join('') + hiddenNote);
}

// ── POSSIBLE MISCATEGORIZATIONS ──────────────────────────────────────────────
//
// A different question from the gaps above: not "is a cost missing" but "is a
// cost filed under the right name". The finding logic lives in
// src/lib/category-fit.js and is pure and deliberately not a classifier — it
// only points out where an expense's own wording contradicts how this
// business has filed that same wording everywhere else. Shares the same
// put-off/dismiss notes as the gaps above, so an id namespace ("cat-mismatch:")
// keeps the two from ever colliding in TAX_CENTER.deductionNotes.

/** One possible miscategorization, as a card the publisher can fix or dismiss. */
function _catMismatchHtml(f, cur) {
  return `<div class="ded-gap card">
      <div class="ded-gap-top">
        <div class="ded-gap-head">
          <strong class="ded-gap-title">${escapeHtml(f.title)}</strong>
          <span class="pill gray">${escapeHtml(f.currentCategory)} → ${escapeHtml(f.suggestedCategory)}</span>
        </div>
        <span class="ded-amount intel-fig">${escapeHtml(cur)} ${f.amount.toFixed(2)}</span>
      </div>
      <p class="ded-gap-detail">${escapeHtml(f.detail)}</p>
      <p class="ded-gap-prompt">${escapeHtml(f.prompt)}</p>
      <div class="ded-gap-actions">
        ${f.scope === 'business'
          ? `<button type="button" class="btn gold sm sys-target" ${on.click(['changeExpenseCategory', String(f.expenseId), String(f.suggestedCategory)], ['renderDeductionGaps'])}>Move to ${escapeHtml(f.suggestedCategory)}</button>`
          : `<button type="button" class="btn gold sm sys-target" ${on.click('openEditExpense', 'bookExpense', String(f.bookId || ''), String(f.expenseId))}>Review — move to ${escapeHtml(f.suggestedCategory)}</button>`}
        <button type="button" class="btn ghost sm sys-target" ${on.click('snoozeDeductionGap', String(f.id))}>Remind me later</button>
        <button type="button" class="btn ghost sm sys-target" ${on.click('dismissDeductionGap', String(f.id))}>Not a mistake</button>
      </div>
    </div>`;
}

function renderCategoryMismatches() {
  const host = $('tc-catcheck-body');
  if (!host || isAuthor()) return;

  const notes = _dedNotes();
  const todayStr = today();
  let hidden = 0;
  const findings = findCategoryMismatches(_dedContext()).filter(f => {
    if (gapNoteState(notes[f.id], todayStr) === 'open') return true;
    hidden += 1;
    return false;
  });
  const cur = TAX_CENTER.settings?.baseCurrency || 'CAD';

  const total = $('tc-catcheck-total');
  if (total) total.textContent = findings.length ? String(findings.length) : '—';
  const status = $('tc-catcheck-status');
  if (status) {
    status.textContent = findings.length
      ? `${findings.length} possible ${findings.length === 1 ? 'miscategorization' : 'miscategorizations'} found.`
      : 'Nothing looks miscategorized.';
  }

  const hiddenNote = hidden
    ? `<p class="ded-hidden">${hidden} ${hidden === 1 ? 'item is' : 'items are'} put off or dismissed.
         <button type="button" class="btn ghost sm sys-target" ${on.click('restoreDeductionGaps')}>Show them again</button></p>`
    : '';

  if (!findings.length) {
    draw(host, `<div class="empty-state sys-empty">
        <div class="e-icon" aria-hidden="true">🏷️</div>
        <strong>Nothing looks out of place</strong>
        <span>Every expense's wording matches how you've filed similar wording before.
          This needs a real history to check against, so it says more once you have a few months of entries.</span>
      </div>${hiddenNote}`);
    return;
  }

  // A long list drew every card at once (hundreds on a busy year), which froze
  // the Checks tab on a phone. Eight at a time, like the checks above it.
  if (!registeredActions().includes('tc.cat.more')) registerActions({ 'tc.cat.more': () => { _catShown += CAT_PAGE; renderCategoryMismatches(); } });
  const shown = findings.slice(0, _catShown);
  const more = findings.length - shown.length;
  draw(host, shown.map(f => _catMismatchHtml(f, cur)).join('')
    + (more > 0 ? `<button type="button" class="btn ghost sys-target lc-more" data-action="tc.cat.more">${more > CAT_PAGE ? `Show ${CAT_PAGE} more (${more} left)` : `Show ${more} more`}</button>` : '')
    + hiddenNote);
}

const CAT_PAGE = 8;
let _catShown = CAT_PAGE;

async function _dedSaveNote(id, note, message) {
  _dedNotes()[String(id)] = note;
  try {
    await saveTaxCenter({ rethrow: true });
    showToast(message, 'ok', 2800);
  } catch (e) {
    console.error('Could not save that', e);
    showToast('Could not save that — it is queued and will retry', 'warn', 4200);
  }
  renderDeductionGaps();
}

/**
 * Put an item off rather than making it a thing to deal with now.
 *
 * The whole point of a year-round check is that it does not demand everything
 * at once. Without this the same finding reappears on every visit and the panel
 * becomes something to scroll past.
 */
function snoozeDeductionGap(id) {
  return _dedSaveNote(
    id,
    { status: 'snoozed', until: snoozeUntil(DEFAULT_SNOOZE_DAYS), at: new Date().toISOString() },
    `Put off for ${DEFAULT_SNOOZE_DAYS} days`
  );
}

function dismissDeductionGap(id) {
  return _dedSaveNote(id, { status: 'dismissed', at: new Date().toISOString() }, 'Left out from now on');
}

function restoreDeductionGaps() {
  TAX_CENTER.deductionNotes = {};
  return _dedSaveNote('__none__', undefined, 'Showing everything again');
}

export {
  categoriesOf,
  _tcRenderCategoryPanel, dismissDeductionGap, openCostGaps, renderDeductionGaps, restoreDeductionGaps,
  snoozeDeductionGap,
};
