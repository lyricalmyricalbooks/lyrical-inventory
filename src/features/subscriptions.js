/** The subscriptions list: what repeats, its summary, its filters and its price log. */
import { on } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { readSubscriptionMonitorState } from '../lib/subscription-watch.js';
import { subscriptionHealthStatus } from '../lib/subscription-monitor.js';
import { hasReceiptProof, ordinalDay, receiptDayHint, subscriptionLines } from '../lib/subscription-receipts.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import {
  amountOnDate, currentAmount, frequencyLabel, frequencySuffix, localYmd, monthlyEquivalent, monthlyEquivalentOn,
  nextRateChange, nextRecurringDate, normalizeRecurring, rateSchedule, recurringStatus, relativeDayLabel,
  summarizeRecurring,
} from '../lib/recurring.js';
import { _tcFindRecurring } from './tax-records.js';
import {
  _tcRenderRecurringMonitorBar, _tcRenderRecurringLog, _tcWireRecurringSuggestionActions, _tcBuildSuggestions,
  _tcRenderRecurringSuggestions, _tcRenderSubscriptionDoublesNote,
} from './subscription-ideas.js';
import { tcLedgerSearchInput, tcLedgerTypeFilter, tcYearChange } from './tax-ledger.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';

// ── Recurring subscriptions ─────────────────────────────────────────────────
// The panel is a small ledger of its own: each row is a standing commitment,
// and the numbers people actually want off this screen are "what do these cost
// me a month" and "what lands next". Both were previously absent — the table
// listed a raw amount and the YYYY-MM of the last injection and stopped there.

/** Which lifecycle bucket the table is filtered to. */
let _tcRecurringFilter = 'all';

const REC_STATUS_META = {
  active: { cls: 'green', glyph: '●', label: 'Active' },
  scheduled: { cls: 'blue', glyph: '◷', label: 'Scheduled' },
  paused: { cls: 'gray', glyph: '❚❚', label: 'Paused' },
  ended: { cls: 'gray', glyph: '✓', label: 'Ended' },
  invalid: { cls: 'red', glyph: '⚠', label: 'Needs a date' },
};

function tcSetRecurringFilter(f) {
  _tcRecurringFilter = ['active', 'paused', 'ended'].includes(f) ? f : 'all';
  _tcRenderRecurringSubscriptions();
}

/** How many ledger expenses this subscription has posted so far. */
function _tcRecurringChargeCount(sub) {
  const legacyDesc = `${sub.desc} (Recurring)`;
  return (TAX_CENTER.businessExpenses || []).filter(e =>
    (sub.id && e.recurringId === sub.id) || (!e.recurringId && e.desc === legacyDesc)
  ).length;
}

/**
 * Jump the ledger below to just this subscription's posted charges. The whole
 * point of the "12 charges" link — the injected expenses are the evidence, and
 * they were previously three scrolls and a guessed search term away.
 */
function tcShowRecurringCharges(id) {
  const sub = _tcFindRecurring(id);
  if (!sub) return;
  const yearSel = $('tc-year-ledger') || $('tc-year');
  if (yearSel && Array.from(yearSel.options).some(o => o.value === 'all')) tcYearChange('all');
  const typeSel = $('tc-ledger-type');
  if (typeSel) typeSel.value = 'expenses';
  tcLedgerTypeFilter('expenses');
  const searchEl = $('tc-ledger-search');
  if (searchEl) searchEl.value = sub.desc;
  tcLedgerSearchInput(sub.desc);
  $('tc-ledger-search')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function _tcRecurringRowHtml(raw, now, baseCurrency, rowSuggestions = [], healthStatus = null) {
  const s = normalizeRecurring(raw);
  const status = recurringStatus(s, now);
  const meta = REC_STATUS_META[status] || REC_STATUS_META.active;
  const cur = s.currency || baseCurrency;
  const rate = cur === baseCurrency ? 1 : Number(_fxRateCache[`${cur}_${baseCurrency}`]) || 0;
  const perMonth = monthlyEquivalent(s, now);
  const inactive = status === 'paused' || status === 'ended';
  const liveAmount = currentAmount(s, now);

  // The amount column carries the price story: what it costs today, what it
  // becomes if a rise is already scheduled, and a way in to schedule one. An
  // increase used to mean overwriting the amount and hoping no backfill ran.
  const change = nextRateChange(s, now);
  const priceNote = status === 'ended'
    ? ''
    : change
      ? `<button type="button" class="rec-rate-chip${change.delta < 0 ? ' is-down' : ''}"
           ${on.click('openRecurringEditor', String(s.id), 'rates')}
           title="Scheduled price change — charges before ${escapeHtml(change.effectiveFrom)} keep ${escapeHtml(fmt(change.from, cur))}">
           ${change.delta < 0 ? '↓' : '↑'} ${escapeHtml(fmt(change.to, cur))} from ${escapeHtml(change.effectiveFrom)}
         </button>`
      : `<button type="button" class="rec-charge-link"
           ${on.click('openRecurringEditor', String(s.id), 'rates')}
           title="Record a new price from a date you choose — charges already posted keep the old one">Adjust price</button>`;
  const priorChanges = s.rateChanges.filter(r => r.effectiveFrom <= localYmd(now)).length;
  const priceHistory = priorChanges
    ? `<div class="rec-meta rec-dim" title="${escapeHtml(rateSchedule(s).map(r => `${r.effectiveFrom || '—'}: ${fmt(r.amount, cur)}`).join(' · '))}">${priorChanges} past change${priorChanges === 1 ? '' : 's'}</div>`
    : '';

  // Per-month column: converted where a rate is known, flagged with ≈ where it
  // isn't, rather than silently reporting a USD figure as if it were CAD. A
  // scheduled change carries the monthly figure with it — the number under this
  // heading is what the month costs, so it has to move when the price does.
  const perMonthAfter = change ? monthlyEquivalentOn(s, change.effectiveFrom) : 0;
  const perMonthNote = change
    ? `<div class="rec-rate-after${change.delta < 0 ? ' is-down' : ''}"
         title="From ${escapeHtml(change.effectiveFrom)} this subscription costs ${escapeHtml(rate ? fmt(perMonthAfter * rate, baseCurrency) : fmt(perMonthAfter, cur))} a month.">${change.delta < 0 ? '↓' : '↑'} ${escapeHtml(rate ? fmt(perMonthAfter * rate, baseCurrency) : `≈ ${fmt(perMonthAfter, cur)}`)}<br>from ${escapeHtml(change.effectiveFrom)}</div>`
    : '';
  const perMonthCell = inactive
    ? '<span class="rec-dim">—</span>'
    : (rate
      ? `${fmt(perMonth * rate, baseCurrency)}`
      : `<span class="rec-approx" title="No ${cur}→${baseCurrency} rate cached yet — shown unconverted.">≈ ${fmt(perMonth, cur)}</span>`) + perMonthNote;

  // The next charge is priced by its own date, which is the whole point of a
  // scheduled change: if the rise lands on or before that date, the money that
  // actually leaves the account is the new figure, not the one in the amount
  // column. Saying "2026-09-01" without the amount was the half of it that
  // mattered least.
  const next = nextRecurringDate(s, now);
  const nextAmount = next ? amountOnDate(s, next) : 0;
  const nextIsNewPrice = next && Math.abs(nextAmount - liveAmount) >= 0.005;
  const nextCell = next
    ? `<div class="rec-next-date">${escapeHtml(next)}</div>
       <div class="rec-next-rel">${escapeHtml(relativeDayLabel(next, now))}</div>
       <div class="rec-next-amt${nextIsNewPrice ? ' is-new' : ''}"${nextIsNewPrice
        ? ` title="First charge at the new price — everything up to ${escapeHtml(next)} bills at ${escapeHtml(fmt(liveAmount, cur))}"`
        : ''}>${nextIsNewPrice ? `${nextAmount > liveAmount ? '↑' : '↓'} ` : ''}${escapeHtml(fmt(nextAmount, cur))}</div>`
    : status === 'paused'
      ? '<span class="rec-dim">Held</span>'
      : status === 'ended'
        ? `<span class="rec-dim">Ended ${escapeHtml(s.endDate || '')}</span>`
        : '<span class="rec-dim">—</span>';

  const lines = subscriptionLines(s, TAX_CENTER.businessExpenses || []);
  const charges = lines.length;
  // How many of those charges have their receipt — the proof the tax return
  // leans on. Receipts the vendor emails are kept on the charge they pay for.
  const proven = lines.filter(hasReceiptProof).length;
  let proofWords = proven === charges ? `all ${charges} with receipts` : proven === 1 ? '1 with a receipt' : `${proven || 'none'} with receipts`;
  if (charges === 1) proofWords = proven ? 'has its receipt' : 'no receipt yet';
  const proofNote = charges
    ? `<span class="rec-dim" title="Receipts kept with this subscription’s charges">· ${proofWords}</span>`
    : '';
  const chargeLink = charges
    ? `<button type="button" class="rec-charge-link" ${on.click('tcShowRecurringCharges', String(s.id))} title="Show these ${charges} posted charges in the ledger below">${charges} charge${charges === 1 ? '' : 's'} logged</button> ${proofNote}`
    : '<span class="rec-dim">Nothing posted yet</span>';

  // When the vendor's receipts keep landing later in the month than the
  // subscription posts, offer to move the charge day to match.
  const dayHint = receiptDayHint(s, TAX_CENTER.businessExpenses || []);
  const dayHintHtml = dayHint
    ? `<div class="rec-meta">Its last two receipts are dated ${escapeHtml(ordinalDay(dayHint.day))}.
<button type="button" class="rec-charge-link" ${on.click('tcMoveRecurringDay', String(s.id), dayHint.day)}
           title="From ${escapeHtml(dayHint.nextDate)} on. Charges already posted keep their dates.">Charge on ${escapeHtml(ordinalDay(dayHint.day))}</button> · <button type="button" class="rec-charge-link" ${on.click('tcKeepRecurringDay', String(s.id), dayHint.day)}>Keep as is</button>
       </div>`
    : '';

  // Inline hint for the top actionable suggestion on this subscription (price
  // change, stop, resume, cadence, or bank-detected day shift).
  const topSug = (rowSuggestions || []).find(sug => !(dayHint && sug.kind === 'day-shift')) || null;
  const rowHintHtml = topSug
    ? `<div class="rec-meta rec-row-hint">
         <span class="pill ${escapeHtml(topSug.pillTone)}">${escapeHtml(topSug.pillGlyph)} ${escapeHtml(topSug.pillLabel)}</span>
         <span>${escapeHtml(topSug.detail)}</span>
         <button type="button" class="rec-charge-link" data-action="tc.rec.apply" data-sug-id="${escapeHtml(topSug.id)}">${escapeHtml(topSug.primaryLabel)}</button>
         <button type="button" class="rec-charge-link rec-dim" data-action="tc.rec.dismiss" data-sug-id="${escapeHtml(topSug.id)}">Dismiss</button>
       </div>`
    : '';

  const subline = [s.vendor, s.cat].filter(Boolean).map(escapeHtml).join(' · ');
  const liveHtml = healthStatus
    ? `<div class="rec-live-meta" title="${escapeHtml(healthStatus.detail || '')}">${escapeHtml(healthStatus.label)}${healthStatus.detail ? ` · ${escapeHtml(healthStatus.detail)}` : ''}</div>`
    : '';
  const modeHtml = s.monitorMode === 'alert' && healthStatus?.label !== 'Alert only'
    ? '<div class="rec-live-mode">Alert only</div>'
    : '';

  return `
    <tr class="rec-row${inactive ? ' is-inactive' : ''}">
      <td>
        <div class="rec-name">${escapeHtml(s.desc || 'Untitled')}</div>
        <div class="rec-meta">${subline}</div>
        <div class="rec-meta">${chargeLink}</div>
        ${dayHintHtml}${rowHintHtml}
        ${s.notes ? `<div class="rec-note">${escapeHtml(s.notes)}</div>` : ''}
      </td>
      <td><span class="pill gray">${escapeHtml(frequencyLabel(s.frequency))}</span>
        <div class="rec-meta">from ${escapeHtml(s.startDate || '—')}${s.endDate ? ` → ${escapeHtml(s.endDate)}` : ''}</div>
      </td>
      <td class="r rec-amount-cell">${fmt(liveAmount, cur)}<span class="rec-per">${escapeHtml(frequencySuffix(s.frequency))}</span>
        ${priceNote ? `<div class="rec-rate-line">${priceNote}</div>` : ''}
        ${priceHistory}
      </td>
      <td class="r rec-amount-cell">${perMonthCell}</td>
      <td>${nextCell}</td>
      <td><span class="pill ${meta.cls}">${meta.glyph} ${meta.label}</span>${liveHtml}${modeHtml}</td>
      <td class="r">
        <div class="rec-actions">
          <button class="btn sm" ${on.click('openRecurringEditor', String(s.id))} title="Edit this subscription">Edit</button>
          ${status === 'ended' ? '' : `<button class="btn sm" ${on.click('toggleRecurringPause', String(s.id))} title="${s.paused ? 'Resume billing from today' : 'Stop posting charges without deleting the record'}">${s.paused ? 'Resume' : 'Pause'}</button>`}
          <button class="btn sm danger-btn" ${on.click('removeRecurring', String(s.id))} title="Delete this subscription">Remove</button>
        </div>
      </td>
    </tr>`;
}

function _tcRenderRecurringSummary(subs, summary, baseCurrency) {
  const el = $('tc-recurring-summary');
  if (!el) return;
  if (!subs.length) { el.innerHTML = ''; return; }

  const approx = summary.unconverted.length
    ? `<div class="rec-stat-note" title="No cached rate for ${summary.unconverted.join(', ')} — those lines are counted at 1:1 until a rate is fetched.">≈ excludes ${escapeHtml(summary.unconverted.join(', '))} conversion</div>`
    : '';
  // The soonest charge names its amount, and flags it when that amount is a
  // price change taking effect — the tile is read as "what's about to be paid".
  const upNext = summary.nextUp;
  const upNextCur = upNext ? (upNext.sub.currency || baseCurrency) : baseCurrency;
  const upNextDelta = upNext ? upNext.amount - currentAmount(upNext.sub) : 0;
  const upNextIsNew = Math.abs(upNextDelta) >= 0.005;
  const nextUp = upNext
    ? `<div class="rec-stat-val">${escapeHtml(relativeDayLabel(upNext.date))}</div>
       <div class="rec-stat-lbl">Next charge · ${escapeHtml(fmt(upNext.amount, upNextCur))} · ${escapeHtml(upNext.sub.desc || '')}</div>
       ${upNextIsNew ? `<div class="rec-stat-note rec-stat-change" title="This is the first charge at the new price.">${upNextDelta < 0 ? '↓' : '↑'} new price starts with this charge</div>` : ''}`
    : `<div class="rec-stat-val">—</div><div class="rec-stat-lbl">Next charge</div>`;

  // A scheduled rise changes the number this card exists to report, so say so
  // here rather than letting it appear unannounced on the day it takes effect.
  const change = summary.upcomingChange;
  const changeNote = change
    ? `<div class="rec-stat-note rec-stat-change" title="${escapeHtml(change.sub.desc || '')} goes from ${escapeHtml(fmt(change.from, change.sub.currency || baseCurrency))} to ${escapeHtml(fmt(change.to, change.sub.currency || baseCurrency))} on ${escapeHtml(change.date)}">${change.delta < 0 ? '↓' : '↑'} ${escapeHtml(fmt(summary.monthlyBaseAfterChange, baseCurrency))} from ${escapeHtml(change.date)} · ${escapeHtml(change.sub.desc || 'a subscription')}</div>`
    : '';

  draw(el, `
    <div class="rec-stat is-lead">
      <div class="rec-stat-val">${fmt(summary.monthlyBase, baseCurrency)}</div>
      <div class="rec-stat-lbl">Committed per month</div>
      ${approx}
      ${changeNote}
    </div>
    <div class="rec-stat">
      <div class="rec-stat-val">${fmt(summary.annualBase, baseCurrency)}</div>
      <div class="rec-stat-lbl">Annualised run rate</div>
      ${change ? `<div class="rec-stat-note rec-stat-change" title="Twelve months at the committed total once ${escapeHtml(change.sub.desc || 'that change')} takes effect on ${escapeHtml(change.date)}.">${change.delta < 0 ? '↓' : '↑'} ${escapeHtml(fmt(summary.annualBaseAfterChange, baseCurrency))} from ${escapeHtml(change.date)}</div>` : ''}
    </div>
    <div class="rec-stat">${nextUp}</div>
    <div class="rec-stat">
      <div class="rec-stat-val">${summary.activeCount + summary.scheduledCount}</div>
      <div class="rec-stat-lbl">Live${summary.pausedCount ? ` · ${summary.pausedCount} paused` : ''}${summary.endedCount ? ` · ${summary.endedCount} ended` : ''}</div>
    </div>`);
}

function _tcRenderRecurringFilters(counts) {
  const el = $('tc-recurring-filters');
  if (!el) return;
  const total = counts.all;
  if (!total) { el.innerHTML = ''; return; }
  const tabs = [
    ['all', 'All', counts.all],
    ['active', 'Active', counts.active],
    ['paused', 'Paused', counts.paused],
    ['ended', 'Ended', counts.ended],
  ].filter(([id, , n]) => id === 'all' || n > 0);
  draw(el, tabs.map(([id, label, n]) => `
    <button type="button" class="rec-filter${_tcRecurringFilter === id ? ' is-on' : ''}"
      aria-pressed="${_tcRecurringFilter === id}" ${on.click('tcSetRecurringFilter', String(id))}>
      ${label}<span class="rec-filter-count">${n}</span>
    </button>`).join(''));
}

function _tcRenderRecurringSubscriptions() {
  const recBody = $('tc-recurring-body');
  if (!recBody) return;

  const now = new Date();
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const subs = TAX_CENTER.recurring || [];

  _tcWireRecurringSuggestionActions();
  const sugResult = _tcBuildSuggestions(subs, now);

  const summary = summarizeRecurring(subs, _fxRateCache, baseCurrency, now);
  _tcRenderRecurringMonitorBar(subs, readSubscriptionMonitorState(), sugResult);
  _tcRenderRecurringSummary(subs, summary, baseCurrency);
  _tcRenderSubscriptionDoublesNote(subs);
  _tcRenderRecurringLog(TAX_CENTER.subscriptionLog || []);
  _tcRenderRecurringSuggestions(sugResult);
  _tcRenderRecurringFilters({
    all: subs.length,
    active: summary.activeCount + summary.scheduledCount,
    paused: summary.pausedCount,
    ended: summary.endedCount,
  });

  // Soonest charge first so the panel reads as a calendar; paused and ended
  // rows sink to the bottom where they don't compete with live commitments.
  const rows = subs
    .map(s => ({ s, status: recurringStatus(s, now), next: nextRecurringDate(s, now) }))
    .filter(r => {
      if (_tcRecurringFilter === 'all') return true;
      if (_tcRecurringFilter === 'active') return r.status === 'active' || r.status === 'scheduled' || r.status === 'invalid';
      return r.status === _tcRecurringFilter;
    })
    .sort((a, b) => {
      const rank = (r) => (r.status === 'paused' ? 1 : r.status === 'ended' ? 2 : 0);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      // ⚡ Bolt: Replace localeCompare with operators for much faster date sorting
      const aNext = a.next || '9999'; const bNext = b.next || '9999'; return aNext < bNext ? -1 : (aNext > bNext ? 1 : 0);
    });

  const wrap = $('tc-recurring-tbl-wrap');
  const empty = $('tc-recurring-empty');
  if (!subs.length) {
    if (wrap) wrap.style.display = 'none';
    if (empty) {
      empty.style.display = '';
      draw(empty, `
        <div class="empty-state">
          <div class="e-icon">🔁</div>
          <span class="tc-empty-desk">No recurring costs tracked yet. Add hosting, software or rent once and it
          posts itself to the ledger every period.</span>
          <span class="tc-empty-phone">No subscriptions yet.</span>
          <div class="tc-empty-action">
            <button class="btn gold" ${on.click('openRecurringEditor')}>+ Add subscription</button>
          </div>
        </div>`);
    }
    recBody.innerHTML = '';
    return;
  }
  if (wrap) wrap.style.display = '';
  if (empty) { empty.style.display = 'none'; empty.innerHTML = ''; }

  draw(recBody, rows.map(r => {
    const health = subscriptionHealthStatus(
      r.s,
      sugResult.evidenceBySubId?.get(r.s.id) || null,
      { now, recentLogs: TAX_CENTER.subscriptionLog || [] },
    );
    return _tcRecurringRowHtml(r.s, now, baseCurrency, sugResult.bySubId.get(r.s.id) || [], health);
  }).join('')
    || `<tr><td colspan="7"><div class="empty-state" style="padding:1rem;">Nothing in this view. <button type="button" class="rec-charge-link" ${on.click('tcSetRecurringFilter', 'all')}>Show all</button></div></td></tr>`);
}

export {
  _tcRecurringChargeCount, _tcRenderRecurringSubscriptions, tcSetRecurringFilter, tcShowRecurringCharges,
};
