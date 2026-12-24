// Tax reminders: the dates that apply to this shop, on Today, in To-do and on
// Tax Centre › Year end › Overview. Loaded once the books have arrived, so the
// To-do list asks it for what is due. The rules are in src/lib/tax-dates.js.
import '../styles/tax-dates.css';
import { TAX_CENTER, isAuthor, refreshAttentionSurfaces, showToast, today } from '../main.js';
import { authorSlips } from './author-slips.js';
import { stockWorthAt } from './stock-count.js';
import { saveTaxCenter } from './taxcentre.js';
import { taxDates, taxReminders, taxYear } from '../lib/tax-dates.js';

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

/** Tick a date off, or put it back. */
function markTaxDone(id, done = true) {
  if (TAX_CENTER._preview) { showToast('Your Tax Centre is still loading. Try again in a moment.', 'warn'); return; }
  const before = TAX_CENTER.taxDone;
  const next = { ...before };
  if (done) next[id] = today(); else delete next[id];
  TAX_CENTER.taxDone = next;
  if (saveTaxCenter() === false) { TAX_CENTER.taxDone = before; showToast('That didn’t save. Try again.', 'err'); return; }
  kept = null;
  refreshAttentionSurfaces();
  renderTodayTax();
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
  el.innerHTML = `<button type="button" class="today-tax is-${first.status}" data-fix="taxcenter" data-fix-tab="yearend"><svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-tax"/></svg><span><strong>${first.name}</strong><small>${first.due}</small></span>${more}</button>`;
}

export { datesFor, markTaxDone, remindersNow, renderTodayTax };
