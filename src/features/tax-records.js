// The Tax Centre records other screens change without opening it: saving them, posting the subscription charges that are due,
// and what each trip cost. Kept apart from ./taxcentre.js so those screens don't pull the whole Tax Centre in.
import { renderTaxCenter } from './taxcentre-door.js';
import { TAX_CENTER, isAuthor, _fxRateCache, today, loadTaxCenter, $ } from '../main.js';
import { newRecurringId, recurringDueCharges, firstUnpostedCharge, normalizeRecurring } from '../lib/recurring.js';
import { roundCents } from '../lib/money.js';
import { findSubscriptionDoubles } from '../lib/subscription-receipts.js';
import { datedCadRate } from '../lib/sale-fx.js';
import { canonicalExpenseCategory } from '../lib/expense-categories.js';

async function saveTaxCenter({ rethrow = false } = {}) {
  if (isAuthor()) return;
  try {
    const ok = await window._fbSaveSettings('taxCenter', TAX_CENTER);
    return ok !== false;
  } catch (e) {
    console.error(e);
    if (rethrow) throw e;
    return false;
  }
}

/**
 * Give every subscription a stable id, in place, so the editor and the row
 * actions can address one by identity instead of by array index. Index-based
 * addressing was the source of the fuzzy desc+amount+date re-lookup in
 * removeRecurring: two tabs open, one add, and the index you clicked no longer
 * points at the row you saw. Returns true when something was assigned, so the
 * caller can persist the migration once.
 */
function _tcEnsureRecurringIds() {
  let changed = false;
  (TAX_CENTER.recurring || []).forEach(sub => {
    if (!sub.id) { sub.id = newRecurringId(); changed = true; }
  });
  return changed;
}

/** Look a subscription up by its stable id. */
function _tcFindRecurring(id) {
  return (TAX_CENTER.recurring || []).find(s => String(s.id) === String(id)) || null;
}

/**
 * The ledger line for one subscription charge. `recurringPeriod` names the
 * billing period it pays for, so a receipt can find it even when the line's
 * date isn't the schedule's (a charge counted early, on its receipt's date).
 */
function _tcRecurringLine(sub, charge) {
  const origCur = sub.currency || 'CAD';
  // The charge's own date's rate, else today's. With neither, the charge is
  // flagged and healExpenseRates fills it in online — not booked 1:1.
  let fxRate = datedCadRate(origCur, charge.date, _fxRateCache);
  // Today's rate is a fair stand-in only for a charge dated today. A back-
  // charge (a subscription that began months ago, or the app was closed for
  // a while) valued at today's rate would be permanent — the rate healer
  // only revisits expenses flagged as missing one — so a past charge
  // without its own date's rate is flagged and healed with the historical
  // rate once online, exactly like an expense logged offline.
  if (fxRate.estimated && !fxRate.missing && String(charge.date || '') < today()) {
    fxRate = { rate: 1, estimated: true, missing: true };
  }
  const chargeAmount = Number(charge.amount) || 0;
  const baseAmount = fxRate.missing ? null : roundCents(chargeAmount * fxRate.rate);

  return {
    id: Date.now() + Math.random(),
    desc: sub.desc + ' (Recurring)',
    cat: sub.cat,
    currency: origCur,
    amount: chargeAmount,
    fxRate: fxRate.missing ? null : fxRate.rate,
    baseAmount: baseAmount,
    ...(fxRate.missing ? { fxMissing: true } : {}),
    date: charge.date,
    ref: 'Auto-Injected',
    recurringId: sub.id || '',
    recurringPeriod: charge.monthKey || '',
    receipt: ''
  };
}

function processRecurringExpenses() {
  if (isAuthor() || !TAX_CENTER.recurring || TAX_CENTER.recurring.length === 0) return;
  const now = new Date();

  let modified = _tcEnsureRecurringIds();
  TAX_CENTER.recurring.forEach(sub => {
    // recurringDueCharges honours cadence, the end date and the paused flag,
    // and refuses to log a charge whose date hasn't arrived yet. Each charge
    // carries the price in force on its own date, so a backfill that straddles
    // a rent increase posts the old rate for the old months.
    recurringDueCharges(sub, now).forEach(charge => {
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
      TAX_CENTER.businessExpenses.unshift(_tcRecurringLine(sub, charge));
      sub.lastInjected = charge.monthKey;
      modified = true;
    });
  });

  if (modified) {
    saveTaxCenter();
    renderTaxCenter();
  }
}

/**
 * Post the subscription charges that are due on a fresh copy of the books.
 * Reloading first matters when another device has posted (or counted early) a
 * charge since this one last loaded: the auto-poster run on the stale copy
 * would post that period a second time, and the save merge keeps both lines.
 * Offline, the load keeps what is held and the posting still runs.
 */
async function refreshRecurringCharges() {
  await loadTaxCenter({ ratesInBackground: true });
  processRecurringExpenses();
}

/**
 * Count a subscription's next charge now, because its bill arrived before the
 * day it is due — the phone bill emailed a week early. The line is priced at
 * `amount` and dated on the charge's own due date, not the bill's: a January
 * renewal invoiced in December belongs to January, and to January's tax year.
 * The period is marked posted so the subscription doesn't add it again.
 *
 * Only the very next charge: counting a later one would mark the one before it
 * posted without ever posting it. Returns the new line, or null. The caller
 * saves.
 */
function postSubscriptionChargeEarly(subId, monthKey, { amount }) {
  const sub = _tcFindRecurring(subId);
  if (!sub || sub.paused) return null;
  const next = firstUnpostedCharge(sub);
  if (!next || next.monthKey !== monthKey) return null;
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const line = _tcRecurringLine(sub, { ...next, amount: Number(amount) || next.amount });
  TAX_CENTER.businessExpenses.unshift(line);
  sub.lastInjected = next.monthKey;
  return line;
}

/**
 * A subscription set up from bank charges (Receipts › Bank check, "Make it a
 * monthly bill"). An active subscription with the same name is used instead of
 * adding a second one, and learns the bank's shop. The charges it owes up to
 * today are posted, so the bank charges have their periods to go with. The
 * caller saves. Returns the record, with `existing` set when it was already
 * there, or null.
 */
function addSubscriptionFromBank(record) {
  if (isAuthor() || !record || !record.desc || !(Number(record.amount) > 0) || !record.startDate) return null;
  if (!TAX_CENTER.recurring) TAX_CENTER.recurring = [];
  _tcEnsureRecurringIds();
  const name = String(record.desc).trim().toLowerCase();
  const same = TAX_CENTER.recurring.find(s => s && !s.paused && String(s.desc || '').trim().toLowerCase() === name);
  if (same) {
    if (!same.bankMatch && record.bankMatch) same.bankMatch = record.bankMatch;
    processRecurringExpenses();
    return { ...same, existing: true };
  }
  const sub = { ...normalizeRecurring(record), id: newRecurringId(), lastInjected: '' };
  TAX_CENTER.recurring.push(sub);
  processRecurringExpenses();
  return sub;
}

// ── DECLARED TRIPS ────────────────────────────────────────────────────────
// A trip used to exist only as a side effect of typing a name onto an expense,
// so there was no way to create one up front. TAX_CENTER.trips holds the
// declared records (name + destination + dates + purpose + notes); expenses
// still carry the trip *name*, so the two stay joinable by name and every
// pre-existing trip keeps working with no migration.
function _tcTripRecords() {
  if (!Array.isArray(TAX_CENTER.trips)) TAX_CENTER.trips = [];
  return TAX_CENTER.trips;
}

function _tcFindTripRecord(name) {
  const key = (name || '').trim().toLowerCase();
  if (!key) return null;
  return _tcTripRecords().find(t => (t.name || '').trim().toLowerCase() === key) || null;
}

function _tcEmptyTripBucket(rec) {
  return {
    total: 0,
    count: 0,
    latestDate: (rec && (rec.endDate || rec.startDate)) || '',
    minDate: (rec && rec.startDate) || '',
    maxDate: (rec && rec.endDate) || '',
    items: [],
    categories: {},
    record: rec || null,
  };
}

/**
 * An expense's value in the book currency, valued exactly as the ledger does:
 * the stored baseAmount, else a rate known for the expense's own date, else 0
 * (the ledger flags those until healExpenseRates fills them in) — never today's
 * rate or a silent 1:1.
 */
function _tcExpenseBaseAmount(e) {
  if (e.baseAmount != null) return e.baseAmount;
  const eFx = datedCadRate(e.currency || 'CAD', e.date, _fxRateCache);
  return (e.fxMissing && eFx.estimated) || eFx.missing
    ? 0
    : roundCents((e.amount || 0) * eFx.rate);
}

function _tcGetTripsSummaryAll() {
  const tripSummary = {};
  _tcTripRecords().forEach(rec => {
    const name = (rec.name || '').trim();
    if (!name) return;
    tripSummary[name] = _tcEmptyTripBucket(rec);
  });
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const t = (e.trip || '').trim();
    if (!t) return;
    const eCur = e.currency || 'CAD';
    const eBase = _tcExpenseBaseAmount(e);
    const cat = canonicalExpenseCategory(e.cat, 'Other');
    if (!tripSummary[t]) {
      tripSummary[t] = { total: 0, count: 0, latestDate: '', items: [], categories: {} };
    }
    tripSummary[t].total += eBase;
    tripSummary[t].count++;
    if (!tripSummary[t].categories[cat]) tripSummary[t].categories[cat] = 0;
    tripSummary[t].categories[cat] += eBase;
    if (e.date && (!tripSummary[t].latestDate || e.date > tripSummary[t].latestDate)) {
      tripSummary[t].latestDate = e.date;
    }
    tripSummary[t].items.push({ ...e, baseAmount: eBase, origCurrency: eCur, origAmount: e.amount || 0 });
  });
  return tripSummary;
}

function tcCloseTripDropdown(inputId) {
  const menu = $(`${inputId}-menu`);
  if (menu) menu.classList.remove('is-open');
  const btn = menu?.previousElementSibling;
  if (btn?.classList.contains('tc-trip-dropdown-btn')) btn.setAttribute('aria-expanded', 'false');
}

/**
 * Expenses filed beside a subscription charge for the same payment, so the
 * cost is in the books twice — see findSubscriptionDoubles.
 */
function subscriptionDoubleEntries() {
  return findSubscriptionDoubles(TAX_CENTER.recurring || [], TAX_CENTER.businessExpenses || []);
}

/** Change a ledger line's amount and its value in the base currency with it. */
function _setExpenseAmount(row, value) {
  const baseCur = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  row.amount = value;
  if (row.fxRate) row.baseAmount = roundCents(value * row.fxRate);
  else if (String(row.currency || baseCur).toUpperCase() === baseCur) row.baseAmount = value;
  else { row.baseAmount = null; row.fxMissing = true; }
}

export {
  saveTaxCenter,
  _tcEnsureRecurringIds,
  _tcFindRecurring,
  processRecurringExpenses,
  refreshRecurringCharges,
  postSubscriptionChargeEarly,
  addSubscriptionFromBank,
  _tcTripRecords,
  _tcFindTripRecord,
  _tcEmptyTripBucket,
  _tcExpenseBaseAmount,
  _tcGetTripsSummaryAll,
  tcCloseTripDropdown,
  subscriptionDoubleEntries,
  _setExpenseAmount,
};
