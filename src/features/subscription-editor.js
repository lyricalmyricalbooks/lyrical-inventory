/** Adding or changing a subscription, with its price changes over time. */
import { now, on } from '../lib/actions.js';
import { TC_CATEGORIES } from './tax-entries.js';
import { openCalendar } from '../lib/date-picker.js';
import { draw } from '../lib/draw.js';
import { openM, closeM, confirmDialog } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, setSelectCurrency } from '../lib/money.js';
import { sumMoney } from '../lib/cents.js';
import {
  RECURRING_FREQUENCIES, amountOnDate, currentAmount, frequencyLabel, frequencyMonths, frequencySuffix,
  lastPostedChargeDate, monthlyEquivalent, newRecurringId, nextRateChange, nextRecurringDate, normalizeRecurring,
  recurringDueCharges, recurringStatus, relativeDayLabel, resumedLastInjected, upcomingCharges,
} from '../lib/recurring.js';
import { _tcEnsureRecurringIds, _tcFindRecurring, processRecurringExpenses } from './tax-records.js';
import { _tcRenderRecurringSignals, _tcWireRecurringSuggestionActions } from './subscription-ideas.js';
import { _tcRecurringChargeCount } from './subscriptions.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { loadTaxCenter, saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { noneHtml } from '../lib/parts.js';

// ── Recurring subscription editor ───────────────────────────────────────────
// One modal serves both "add" and "edit"; _tcEditingRecurring holds the id of
// the record being edited, or '' while adding.

let _tcEditingRecurring = '';

// ── Price changes inside the editor ─────────────────────────────────────────
// The rows are the source of truth while the sheet is open: add/remove re-reads
// what's on screen and re-renders it, so a half-typed row survives its
// neighbour being deleted. Nothing is normalized until save.

/** One dated price-adjustment row. */
function _tcRateRowHtml(row = {}) {
  const cur = $('rec-edit-cur')?.value || 'CAD';
  const amount = row.amount === 0 || row.amount ? String(row.amount) : '';
  return `
    <div class="rec-rate-row">
      <div class="rec-rate-field">
        <label>Starts on</label>
        <input type="date" class="rec-rate-date" value="${escapeHtml(row.effectiveFrom || '')}" ${on.change('updateRecurringPreview')}>
      </div>
      <div class="rec-rate-field">
        <label>New amount</label>
        <div class="rec-rate-amount-wrap">
          <span class="rec-rate-cur">${escapeHtml(cur)}</span>
          <input type="number" inputmode="decimal" step="0.01" min="0" class="rec-rate-amount"
            value="${escapeHtml(amount)}" placeholder="0.00" ${on.input('updateRecurringPreview')}>
        </div>
      </div>
      <div class="rec-rate-field rec-rate-field-note">
        <label>Note <span class="tc-opt">optional</span></label>
        <input type="text" class="rec-rate-note" value="${escapeHtml(row.note || '')}"
          placeholder="e.g. 2026 rent increase" ${on.input('updateRecurringPreview')}>
      </div>
      <label class="rec-rate-moves-lbl" title="Tick this when the payment date moves too — from this date the charge lands on this day of the month instead of the old one.">
        <input type="checkbox" class="rec-rate-moves"${row.movesCharge ? ' checked' : ''} ${on.change('updateRecurringPreview')}>
        <span>Charge moves to this day too</span>
      </label>
      <button type="button" class="btn sm danger-btn rec-rate-del" aria-label="Delete this price change"
        title="Delete this price change" ${on.click('removeRecurringRateChange', now('this'))}>✕</button>
    </div>`;
}

/** Repaint the whole list from a plain array of rows. */
function _tcRenderRateRows(list) {
  const wrap = $('rec-edit-rates');
  if (!wrap) return;
  const rows = Array.isArray(list) ? list : [];
  draw(wrap, rows.length
    ? rows.map(r => _tcRateRowHtml(r)).join('')
    : noneHtml({ title: 'No price changes', line: 'The amount above applies to every charge.' }));
}

/** Read the rows exactly as typed, blanks included, for validation and redraws. */
function _tcReadRateRows() {
  return Array.from(document.querySelectorAll('#rec-edit-rates .rec-rate-row')).map(row => ({
    effectiveFrom: row.querySelector('.rec-rate-date')?.value || '',
    amount: row.querySelector('.rec-rate-amount')?.value || '',
    note: (row.querySelector('.rec-rate-note')?.value || '').trim(),
    movesCharge: !!row.querySelector('.rec-rate-moves')?.checked,
  }));
}

/**
 * Add a blank change, dated at the next charge by default — a rent rise almost
 * always starts on a billing date, and typing the date is the fiddly part.
 */
function addRecurringRateChange(prefillDate = '', prefillAmount = '', prefillNote = '') {
  const rows = _tcReadRateRows();
  rows.push({ effectiveFrom: prefillDate || '', amount: prefillAmount || '', note: prefillNote || '', movesCharge: false });
  _tcRenderRateRows(rows);
  const dates = document.querySelectorAll('#rec-edit-rates .rec-rate-date');
  const last = dates[dates.length - 1];
  // showPicker throws outside a user gesture in some browsers; the focus above
  // is the part that has to work, so never let the convenience break the add.
  if (last) { last.focus(); if (!prefillDate) { try { if (!openCalendar(/** @type {HTMLInputElement} */ (last))) last.showPicker?.(); } catch { /* no picker */ } } }
  updateRecurringPreview();
}

function removeRecurringRateChange(btn) {
  const row = btn?.closest?.('.rec-rate-row');
  if (!row) return;
  const rows = _tcReadRateRows();
  const at = Array.from(document.querySelectorAll('#rec-edit-rates .rec-rate-row')).indexOf(row);
  if (at !== -1) rows.splice(at, 1);
  _tcRenderRateRows(rows);
  updateRecurringPreview();
}

/** Keep the currency chip on each row honest when the currency select moves. */
function _tcSyncRateCurrency() {
  const cur = $('rec-edit-cur')?.value || 'CAD';
  document.querySelectorAll('#rec-edit-rates .rec-rate-cur').forEach(el => { el.textContent = cur; });
}

/**
 * Open the add/edit sheet. Called with no argument to add, or with a
 * subscription id to edit that record. Pass `focus` as 'rates' to land on the
 * price-change section with a fresh row ready — that's the path the "Adjust
 * price" link in the table takes.
 */
function openRecurringEditor(id = '', focus = '', prefill = null) {
  const record = id ? _tcFindRecurring(id) : null;
  if (id && !record) {
    showToast('⚠ Subscription not found', 'err');
    return;
  }
  const sub = record ? normalizeRecurring(record) : null;
  _tcEditingRecurring = id ? String(id) : '';

  const catSel = $('rec-edit-cat');
  if (catSel) {
    draw(catSel, TC_CATEGORIES.map(c => `<option value="${c.replace(/"/g, '&quot;')}">${c}</option>`).join(''));
    // A record saved under a category that has since been retired keeps it
    // rather than being silently reassigned to Other on the next save.
    if (sub?.cat && !TC_CATEGORIES.includes(sub.cat)) {
      catSel.innerHTML += `<option value="${sub.cat.replace(/"/g, '&quot;')}">${sub.cat}</option>`;
    }
    catSel.value = sub?.cat || 'Software & Subscriptions';
  }
  const freqSel = $('rec-edit-freq');
  if (freqSel) {
    draw(freqSel, RECURRING_FREQUENCIES
      .map(f => `<option value="${f.id}">${f.label}</option>`).join(''));
    freqSel.value = sub?.frequency || 'monthly';
  }

  _tcWireRecurringSuggestionActions();
  $('rec-edit-desc').value = sub?.desc || '';
  $('rec-edit-vendor').value = sub?.vendor || '';
  setSelectCurrency($('rec-edit-cur'), sub?.currency || 'CAD');
  $('rec-edit-amount').value = sub ? sub.amount : '';
  $('rec-edit-start').value = sub?.startDate || today();
  $('rec-edit-end').value = sub?.endDate || '';
  $('rec-edit-notes').value = sub?.notes || '';
  const monEl = $('rec-edit-monitor');
  if (monEl) monEl.value = sub ? normalizeRecurring(sub).monitorMode : 'auto';
  _tcRenderRecurringSignals(sub || null);
  const pausedEl = $('rec-edit-paused');
  if (pausedEl) pausedEl.checked = !!sub?.paused;

  _tcRenderRateRows(sub?.rateChanges || []);
  const amountLbl = $('rec-edit-amount-label');
  if (amountLbl) amountLbl.textContent = sub?.rateChanges?.length ? 'Starting amount' : 'Amount per period';

  const title = $('rec-edit-title');
  if (title) title.textContent = id ? 'Edit subscription' : 'Add a recurring subscription';
  const saveBtn = $('rec-edit-save');
  if (saveBtn) saveBtn.textContent = id ? 'Save changes' : 'Add subscription';
  const histEl = $('rec-edit-history');
  if (histEl) {
    draw(histEl, sub
      ? `Posted ${_tcRecurringChargeCount(sub)} charge(s) so far · last period logged: ${escapeHtml(sub.lastInjected || 'none')}`
      : 'Charges are posted to the ledger automatically, from the start date onward.');
  }

  openM('rec-edit');

  // "Adjust price" opens straight onto a new row, dated at the next charge —
  // the answer to "my rent goes up next month" in two fields.
  if (focus === 'rates' && sub) {
    const suggested = prefill?.date || nextRecurringDate(sub) || '';
    addRecurringRateChange(suggested, prefill?.amount ?? '', prefill?.note ?? '');
    requestAnimationFrame(() => {
      $('rec-edit-rates-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  updateRecurringPreview();
}

/**
 * Live read-out under the form: cadence, monthly equivalent, annual run rate
 * and the next charge date, recomputed from the fields as they're typed.
 * The old inline form gave no feedback at all until after the record saved.
 */
function updateRecurringPreview() {
  const el = $('rec-edit-preview');
  if (!el) return;
  _tcSyncRateCurrency();
  const draft = _tcReadRecurringForm();
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const amountLbl = $('rec-edit-amount-label');
  if (amountLbl) amountLbl.textContent = draft.rateChanges.length ? 'Starting amount' : 'Amount per period';
  if (!draft.amount || !draft.startDate) {
    draw(el, '<span class="rec-dim">Enter an amount and a start date to see the running cost.</span>');
    return;
  }
  const rate = draft.currency === baseCurrency ? 1 : Number(_fxRateCache[`${draft.currency}_${baseCurrency}`]) || 0;
  const perMonth = monthlyEquivalent(draft);
  const money = rate
    ? `${fmt(perMonth * rate, baseCurrency)}/mo · ${fmt(perMonth * rate * 12, baseCurrency)}/yr`
    : `≈ ${fmt(perMonth, draft.currency)}/mo · ${fmt(perMonth * 12, draft.currency)}/yr (no ${draft.currency}→${baseCurrency} rate cached)`;

  const next = nextRecurringDate({ ...draft, lastInjected: '' });
  const status = recurringStatus(draft);
  const when = draft.paused
    ? 'Paused — nothing will post until you resume.'
    : status === 'ended'
      ? `Ended ${escapeHtml(draft.endDate)} — no further charges.`
      : next
        ? `Next charge ${escapeHtml(fmt(amountOnDate(draft, next), draft.currency))} on ${escapeHtml(next)} (${escapeHtml(relativeDayLabel(next))}).`
        : 'No upcoming charge.';

  // Backfill warning: a start date in the past means the ledger gets every
  // missed period at once on save. Better said here than discovered after.
  const dueNow = recurringDueCharges({ ...draft, lastInjected: _tcEditingRecurring ? (_tcFindRecurring(_tcEditingRecurring)?.lastInjected || '') : '' });
  const missed = dueNow.length;
  const missedTotal = sumMoney(dueNow, c => c.amount);
  const backfill = missed
    ? `<div class="rec-preview-warn">⚠ ${missed} past charge${missed === 1 ? '' : 's'} (${escapeHtml(fmt(missedTotal, draft.currency))}) will be posted to the ledger immediately.</div>`
    : '';

  // The scheduled-change line: the whole point of the section below the form is
  // that you can see the new price and the date before you commit to it.
  const change = nextRateChange(draft);
  const perMonthAfter = change ? change.to / frequencyMonths(draft.frequency) : 0;
  const changeLine = change
    ? `<div class="rec-preview-change">${change.delta < 0 ? '↓' : '↑'} ${escapeHtml(fmt(change.from, draft.currency))} → <strong>${escapeHtml(fmt(change.to, draft.currency))}</strong>${escapeHtml(frequencySuffix(draft.frequency))} from ${escapeHtml(change.effectiveFrom)} (${escapeHtml(relativeDayLabel(change.effectiveFrom))})${draft.frequency === 'monthly' ? '' : ` · ${escapeHtml(fmt(perMonthAfter, draft.currency))}/mo`}<br><span class="rec-dim">Charges dated before then keep ${escapeHtml(fmt(change.from, draft.currency))}.</span></div>`
    : '';

  // Moving the charge day rearranges the calendar, and the rule that stops one
  // period being billed twice can push the first charge on the new day a whole
  // cadence out. That is the kind of thing you want to see as dates, before
  // saving — so the next three charges are spelled out whenever a move is set.
  const moves = draft.rateChanges.some(r => r.movesCharge);
  const soon = moves && !draft.paused
    ? upcomingCharges({ ...draft, lastInjected: _tcEditingRecurring ? (_tcFindRecurring(_tcEditingRecurring)?.lastInjected || '') : '' }, 3)
    : [];
  const scheduleLine = soon.length
    ? `<div class="rec-preview-sched"><span class="rec-dim">Charges from here:</span> ${soon.map(c => `${escapeHtml(c.date)} · ${escapeHtml(fmt(c.amount, draft.currency))}`).join(' &nbsp;·&nbsp; ')}</div>`
    : moves
      ? `<div class="rec-preview-sched"><span class="rec-dim">No further charges on this schedule.</span></div>`
      : '';

  draw(el, `<div class="rec-preview-money">${money}</div>
    <div class="rec-preview-when">${escapeHtml(frequencyLabel(draft.frequency))} · ${when}</div>${changeLine}${scheduleLine}${backfill}`);
}

/** Read the editor fields into a subscription-shaped draft. */
function _tcReadRecurringForm() {
  return normalizeRecurring({
    desc: ($('rec-edit-desc')?.value || '').trim(),
    vendor: ($('rec-edit-vendor')?.value || '').trim(),
    cat: $('rec-edit-cat')?.value || 'Other',
    currency: $('rec-edit-cur')?.value || 'CAD',
    amount: parseFloat($('rec-edit-amount')?.value) || 0,
    startDate: $('rec-edit-start')?.value || '',
    endDate: $('rec-edit-end')?.value || '',
    frequency: $('rec-edit-freq')?.value || 'monthly',
    monitorMode: $('rec-edit-monitor')?.value || 'auto',
    paused: !!$('rec-edit-paused')?.checked,
    notes: ($('rec-edit-notes')?.value || '').trim(),
    // normalizeRecurring sorts these, drops the blanks and de-duplicates dates,
    // so the preview never has to reason about a half-typed row.
    rateChanges: _tcReadRateRows(),
  });
}

async function saveRecurringEditor() {
  const draft = _tcReadRecurringForm();
  if (!draft.desc) { showToast('⚠ Give the subscription a description', 'warn'); $('rec-edit-desc')?.focus(); return; }
  if (!(draft.amount > 0)) { showToast('⚠ Enter an amount above zero', 'warn'); $('rec-edit-amount')?.focus(); return; }
  if (!draft.startDate) { showToast('⚠ Pick a start date', 'warn'); $('rec-edit-start')?.focus(); return; }
  if (draft.endDate && draft.endDate < draft.startDate) {
    showToast('⚠ The end date is before the start date', 'warn'); $('rec-edit-end')?.focus(); return;
  }

  // Price changes are validated against the rows as typed, not the normalized
  // copy — a row missing its date has to be pointed at, not silently discarded.
  const rateRows = Array.from(document.querySelectorAll('#rec-edit-rates .rec-rate-row'));
  for (const row of rateRows) {
    const dateEl = row.querySelector('.rec-rate-date');
    const amtEl = row.querySelector('.rec-rate-amount');
    const date = dateEl?.value || '';
    const amt = parseFloat(amtEl?.value);
    if (!date && !(amt > 0)) continue; // an untouched blank row just goes away
    if (!date) { showToast('⚠ Give every price change the date it starts', 'warn'); dateEl?.focus(); return; }
    if (!(amt > 0)) { showToast('⚠ Enter the new amount for every price change', 'warn'); amtEl?.focus(); return; }
    if (date <= draft.startDate) {
      showToast('⚠ A price change has to start after the first charge — edit the amount above instead', 'warn', 5000);
      dateEl?.focus(); return;
    }
    if (draft.endDate && date > draft.endDate) {
      showToast('⚠ That price change starts after this subscription ends', 'warn');
      dateEl?.focus(); return;
    }
  }

  // A change backdated behind a charge the ledger already has cannot rewrite
  // that charge — posted expenses are real records. Say so plainly instead of
  // leaving the owner to find the old figure still sitting in the ledger.
  const existingRecord = _tcEditingRecurring ? _tcFindRecurring(_tcEditingRecurring) : null;
  const lastPosted = existingRecord ? lastPostedChargeDate(existingRecord) : '';
  const retro = lastPosted ? draft.rateChanges.filter(r => r.effectiveFrom <= lastPosted) : [];
  if (retro.length && !(await confirmDialog(
    `${retro.length === 1 ? 'A price change starts' : `${retro.length} price changes start`} on or before ${lastPosted}, which has already been posted to the ledger.\n\n` +
    `Charges that are already posted keep the amount they were posted at — this only prices the charges that haven't been posted yet. Edit those ledger entries directly if the old ones need correcting.`,
    { title: 'Charges already posted', okLabel: 'Save anyway' }))) {
    return;
  }

  const btn = $('rec-edit-save');
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  try {
    await loadTaxCenter();
    if (!TAX_CENTER.recurring) TAX_CENTER.recurring = [];
    _tcEnsureRecurringIds();

    if (_tcEditingRecurring) {
      const existing = _tcFindRecurring(_tcEditingRecurring);
      if (!existing) {
        showToast('⚠ That subscription was removed elsewhere', 'err');
        closeM('rec-edit');
        return;
      }
      // lastInjected is deliberately preserved: editing the price of a
      // subscription must not re-post periods the ledger already has.
      const resuming = existing.paused && !draft.paused;
      Object.assign(existing, draft, { id: existing.id, lastInjected: existing.lastInjected || '' });
      // Unticking "paused" here is a resume, same as the Resume button.
      if (resuming) existing.lastInjected = resumedLastInjected(existing);
    } else {
      const clash = TAX_CENTER.recurring.find(s =>
        (s.desc || '').toLowerCase() === draft.desc.toLowerCase() && !s.paused);
      if (clash && !(await confirmDialog(
        `"${draft.desc}" is already tracked as a recurring cost (${fmt(currentAmount(clash), clash.currency || 'CAD')} ${frequencyLabel(clash.frequency)}).\n\nAdd a second one anyway? Both will post charges to the ledger.`,
        { title: 'Possible duplicate', okLabel: 'Add anyway' }))) {
        return;
      }
      TAX_CENTER.recurring.push({ ...draft, id: newRecurringId(), lastInjected: '' });
    }

    await saveTaxCenter();
    // Post anything the new/changed schedule already owes, then repaint — so
    // adding a subscription that started in March lands its back-charges now.
    processRecurringExpenses();
    await saveTaxCenter();
    closeM('rec-edit');
    renderTaxCenter();
    showToast(_tcEditingRecurring ? '✓ Subscription updated' : '✓ Subscription added');
    _tcEditingRecurring = '';
  } catch (e) {
    console.error(e);
    showToast('⚠ Could not save the subscription', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

/**
 * Pause or resume without deleting. Resuming rolls `lastInjected` past every
 * charge that fell due while paused (through yesterday), so the ledger doesn't
 * get back-charges for a period the subscription was explicitly not billing.
 */
async function toggleRecurringPause(id) {
  await loadTaxCenter();
  _tcEnsureRecurringIds();
  const sub = _tcFindRecurring(id);
  if (!sub) { showToast('⚠ Subscription not found', 'err'); return; }

  if (sub.paused) {
    sub.lastInjected = resumedLastInjected(sub);
    sub.paused = false;
  } else {
    sub.paused = true;
  }

  await saveTaxCenter();
  if (!sub.paused) processRecurringExpenses();
  await saveTaxCenter();
  renderTaxCenter();
  showToast(sub.paused ? '⏸ Subscription paused' : '▶ Subscription resumed');
}

async function removeRecurring(id) {
  await loadTaxCenter();
  _tcEnsureRecurringIds();

  // Older callers passed the array index; ids are strings like 'rec_…', so a
  // numeric argument can still be resolved positionally for one release.
  let sub = _tcFindRecurring(id);
  if (!sub && typeof id === 'number') sub = (TAX_CENTER.recurring || [])[id] || null;
  if (!sub) { showToast('⚠ Subscription not found', 'err'); return; }

  const posted = _tcRecurringChargeCount(sub);
  const ok = await confirmDialog(
    `Remove "${sub.desc}" from recurring costs?\n\n` +
    (posted
      ? `The ${posted} charge${posted === 1 ? '' : 's'} it already posted stay in the ledger — only the schedule stops.`
      : 'Nothing has been posted from it yet.') +
    `\n\nTo stop it temporarily and keep the record, use Pause instead.`,
    { title: 'Remove subscription', okLabel: 'Remove', danger: true }
  );
  if (!ok) return;

  const at = TAX_CENTER.recurring.indexOf(sub);
  if (at !== -1) TAX_CENTER.recurring.splice(at, 1);
  await saveTaxCenter();
  renderTaxCenter();
  showToast('✓ Subscription removed');
}

export {
  addRecurringRateChange, openRecurringEditor, removeRecurring, removeRecurringRateChange, saveRecurringEditor,
  toggleRecurringPause, updateRecurringPreview,
};
