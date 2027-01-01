// Tax reminders: the dates that apply to this shop, on Today, in To-do and on
// Tax Centre › Year end › Overview. Loaded once the books have arrived, so the
// To-do list asks it for what is due. The rules are in src/lib/tax-dates.js.
import { authorSlips } from './author-slips.js';
import { stockWorthAt } from './stock-count.js';
import { draw } from '../lib/draw.js';
import { taxDates, taxReminders, taxYear } from '../lib/tax-dates.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

let kept = null;

/** Every date for `year`, done ones included. */
function datesFor(year) {
  const slips = authorSlips(year);
  return taxDates({
    year, today: today(), stockSaved: stockWorthAt(year).saved, gst: TAX_CENTER.gst || {}, type: TAX_CENTER.incomeTax?.type || '',
    slips: { t5: slips.t5.length, nr4: slips.nr4.length, ask: slips.ask.length }, done: TAX_CENTER.taxDone || {},
  });
}

/** What's due soon or late. Kept for a few seconds: one repaint asks several times. */
function remindersNow() {
  if (isAuthor() || TAX_CENTER._preview) return [];
  const day = today();
  if (!kept || Date.now() - kept.at > 3000 || kept.day !== day) kept = { at: Date.now(), day, list: taxReminders(datesFor(taxYear(day)), day) };
  return kept.list;
}

/** Set a date as done on `day`, or as still to do when there is no day. */
function noteTaxDone(id, day) {
  const next = { ...TAX_CENTER.taxDone };
  if (day) next[id] = day; else delete next[id];
  TAX_CENTER.taxDone = next;
  kept = null;
  screens.refreshAttentionSurfaces();
  renderTodayTax();
}

// Dates with a save on its way: how many, and the day last known to be saved.
const changing = new Map();

/** Tick a date off, or put it back. It changes straight away, and changes back if the save fails. */
async function markTaxDone(id, done = true) {
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return; }
  const open = changing.get(id) || { saves: 0, saved: TAX_CENTER.taxDone?.[id] };
  changing.set(id, open);
  open.saves += 1;
  const day = done ? today() : '';
  noteTaxDone(id, day);
  const ok = (await saveTaxCenter()) !== false;
  if (ok) open.saved = day;
  open.saves -= 1;
  if (!open.saves) changing.delete(id);
  if (!ok) {
    // A newer press on the same date is still saving: that one decides what shows.
    if (!open.saves) noteTaxDone(id, open.saved);
    showToast('That was not saved. Check your connection and try again.', 'err', 6000);
    return;
  }
  if (done) showToast('✓ Done. You can undo it in Tax Centre, Year end.', 'ok', 5000);
}

/** The next date, as one line on Today. */
function renderTodayTax() {
  const el = document.getElementById('today-tax');
  if (!el) return;
  const [first, ...rest] = remindersNow();
  el.hidden = !first;
  if (!first) { el.innerHTML = ''; return; }
  const more = rest.length ? `<small>And ${rest.length} more in To-do</small>` : '';
  draw(el, `<button type="button" class="today-tax is-${first.status}" data-fix="taxcenter" data-fix-tab="yearend"><svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-tax"/></svg><span><strong>${first.name}</strong><small>${first.due}</small></span>${more}</button>`);
}

export { datesFor, markTaxDone, remindersNow, renderTodayTax };
