// Filing Stripe’s fees as costs, once each, by hand or by themselves.
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { isAuthor } from '../core/session.js';
import { getReconStripeKey } from '../core/stripe-memory.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { storageRead, storageSet } from '../data/device.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { today } from '../lib/calendar-day.js';
import { draw } from '../lib/draw.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { confirmDialog } from '../lib/modal.js';
import { describeFeeSweep, dueForFeeSweep, feeSweepFromYear, startOfYear, STRIPE_FEE_INTERVAL_MS } from '../lib/stripe-fee-schedule.js';
import { buildStripeFeeReport, ledgerRowsFromReport, mergeReportYears } from '../lib/stripe-fees-report.js';
import { showToast } from '../lib/toast.js';
import { browserWatchState, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { aggregateStripeTransactions, fetchStripeTransactions } from './stripe-fees-read.js';
import { fees, loadSavedStripeFeesReport, renderStripeFeesReport, saveStripeFeesReport } from './stripe-fees-view.js';
import { renderTaxCenter } from './taxcentre-door.js';

// Insert Stripe processing fees on sales into the master ledger, one entry per
// year+currency, categorized as "Sales Processing Fees" and converted to CAD at
// the year-end rate. Idempotent: re-running upserts by ref "stripe-fees:<yr>:<cur>"
// so the current year's running total is refreshed without duplicating.
//
// Split into three because the fortnightly background job needs the middle two
// without the first: planning is where the money is worked out, writing is
// where it lands, and the interactive wrapper is the confirmation dialog and
// the DOM around them. One planner and one writer, two callers.

/**
 * Work out the ledger rows a set of aggregated Stripe years should produce.
 *
 * Async because the currency conversion is fetched: a closed year is converted
 * at ITS year-end rate, a year still running at today's. That distinction is
 * the whole reason a year has to be re-filed once it ends.
 */
async function planStripeFeeRows(rows, { now = Date.now() } = {}) {
  const currentYear = new Date(now).getFullYear();

  // 0 when no rate can be found: the row is filed flagged `fxMissing` with no
  // CAD value, and healExpenseRates fills it in at the row's own date once
  // online — never booked 1:1, and a closed year never at today's rate.
  const rateFor = async (cur, year) => {
    if (cur === 'CAD') return 1;
    const fxDate = year < currentYear ? `${year}-12-31` : today();
    try { return (await resolveExpenseRate(cur, fxDate)) || 0; } catch (_) { return 0; }
  };
  const converted = (amount, fxRate) => (fxRate
    ? { fxRate, baseAmount: amount * fxRate, fxMissing: false }
    : { fxRate: null, baseAmount: null, fxMissing: true });

  const planned = [];
  const fxRates = await Promise.all(rows.map(r => rateFor(r.cur.toUpperCase(), r.year)));
  let i = 0;
  for (const r of rows) {
    const cur = r.cur.toUpperCase();
    const entryDate = r.year < currentYear ? `${r.year}-12-31` : today();
    const fxRate = fxRates[i++];

    const salesFee = _stripeMinorToMajor(r.salesFeeMinor, r.cur);
    if (salesFee > 0) {
      planned.push({
        year: r.year,
        ref: `stripe-fees:${r.year}:${cur}`,
        desc: `Stripe processing fees on sales ${r.year}${r.salesCount ? ` (${r.salesCount} payment${r.salesCount === 1 ? '' : 's'})` : ''}`,
        cat: 'Sales Processing Fees',
        currency: cur, amount: salesFee, origCurrency: cur, origAmount: salesFee,
        ...converted(salesFee, fxRate), date: entryDate,
      });
    }

    const billing = _stripeMinorToMajor(r.stripeBillingMinor, r.cur);
    if (billing > 0) {
      planned.push({
        year: r.year,
        ref: `stripe-billing:${r.year}:${cur}`,
        desc: `Stripe billing & service fees ${r.year}`,
        cat: 'Software & Subscriptions',
        currency: cur, amount: billing, origCurrency: cur, origAmount: billing,
        ...converted(billing, fxRate), date: entryDate,
      });
    }
  }
  return planned;
}

/**
 * File planned fee rows into the ledger, upserting by ref.
 *
 * Deliberately does NOT save or re-render: the caller decides, so a background
 * run that plans nothing never touches the tax document. saveTaxCenter()
 * serialises the whole ledger, and calling it on an idle poll is the defect
 * this app has already shipped once.
 */
function writeStripeFeeRows(planned) {
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};

  const byRef = new Map((TAX_CENTER.businessExpenses || [])
    .filter(e => e && typeof e.ref === 'string' && (e.ref.startsWith('stripe-fees:') || e.ref.startsWith('stripe-billing:')))
    .map(e => [e.ref, e]));

  let inserted = 0, updated = 0;
  for (let p of planned) {
    const existing = byRef.get(p.ref);
    // No rate this run, but the row already holds one for the same currency
    // and date (healed earlier): keep that rate rather than blanking the CAD
    // value until the next heal.
    if (p.fxMissing && existing && Number(existing.fxRate) > 0 && !existing.fxMissing
        && existing.currency === p.currency && existing.date === p.date) {
      p = { ...p, fxRate: existing.fxRate, baseAmount: p.amount * existing.fxRate, fxMissing: false };
    }
    if (existing) {
      Object.assign(existing, {
        desc: p.desc, cat: p.cat, currency: p.currency, amount: p.amount,
        origCurrency: p.origCurrency, origAmount: p.origAmount,
        fxRate: p.fxRate, baseAmount: p.baseAmount, date: p.date,
        fxMissing: p.fxMissing === true,
      });
      updated++;
    } else {
      const { year: _y, ...rest } = p;
      TAX_CENTER.businessExpenses.unshift({ id: Date.now() + inserted + 1, ...rest, receipt: '', trip: '' });
      inserted++;
    }
  }
  const totalCad = planned.reduce((s, p) => s + (p.baseAmount || 0), 0);
  if (inserted || updated) TAX_CENTER.settings.stripeFeesLastImportAt = new Date().toISOString();
  return { inserted, updated, totalCad };
}

export async function insertStripeFeesIntoLedger() {
  let rows = window._stripeFeesLedgerData || [];
  if (!rows.length) { showToast('Fetch the report from Stripe first.', 'warn'); return; }

  // Files the year the report is showing, or every year from "All years".
  const yearFilter = typeof fees.year === 'number' ? fees.year : null;
  if (yearFilter != null) rows = rows.filter(r => r.year === yearFilter);

  const planned = await planStripeFeeRows(rows);
  if (!planned.length) { showToast(`Stripe charged no fees to file for ${yearFilter ?? 'any year'}.`, 'warn'); return; }

  const byRef = new Map((TAX_CENTER.businessExpenses || [])
    .filter(e => e && typeof e.ref === 'string' && (e.ref.startsWith('stripe-fees:') || e.ref.startsWith('stripe-billing:')))
    .map(e => [e.ref, e]));
  const newCount = planned.filter(p => !byRef.has(p.ref)).length;
  const updateCount = planned.length - newCount;
  const totalCad = planned.reduce((s, p) => s + (p.baseAmount || 0), 0);
  // ⚡ Bolt Optimization: Use string comparison instead of localeCompare for sorting ref strings
  const lines = planned.sort((a, b) => a.ref > b.ref ? 1 : (a.ref < b.ref ? -1 : 0))
    .map(p => `  • ${p.year} ${p.cat === 'Software & Subscriptions' ? 'billing' : 'sales fees'}: ${p.amount.toFixed(2)} ${p.currency} → ${p.baseAmount == null ? 'CAD value pending (no exchange rate yet)' : `${p.baseAmount.toFixed(2)} CAD`}`).join('\n');

  const scope = yearFilter != null ? `${yearFilter}` : 'all years';
  const pending = planned.filter(p => p.fxMissing).length;
  const pendingNote = pending
    ? `${pending} line${pending === 1 ? '' : 's'} couldn't be converted to CAD yet (no exchange rate available). ${pending === 1 ? 'It is' : 'They are'} filed without a CAD value and filled in automatically next time the Tax Centre opens online.\n\n`
    : '';
  const accept = await confirmDialog(
    `File Stripe fees (${scope}) in your master ledger as business expenses?\n\n` +
    `${newCount} new${updateCount ? `, ${updateCount} updated in place` : ''}\n` +
    `Total: ${totalCad.toFixed(2)} CAD${pending ? ' (so far)' : ''}\n\n${lines}\n\n${pendingNote}` +
    `Nothing is written until you confirm.`,
    { title: 'File Stripe fees', okLabel: 'File fees' }
  );
  if (!accept) { showToast('Nothing filed', 'warn'); return; }

  const { inserted, updated } = writeStripeFeeRows(planned);
  await saveTaxCenter();
  renderTaxCenter();
  renderStripeFeesReport();
  showToast(`✓ Stripe fees: ${inserted} added${updated ? `, ${updated} updated` : ''}`, 'ok');
  const statusEl = document.getElementById('stripe-fees-status');
  if (statusEl) draw(statusEl, `<span class="sf-ok">✓ Ledger updated: ${inserted} added${updated ? `, ${updated} updated` : ''} (${totalCad.toFixed(2)} CAD).</span>`);
}

// ─── Stripe fees, filed on a fortnightly clock ────────────────────────────
//
// Everything above is the manual tool: paste a key, press Fetch, press Insert,
// confirm a dialog. It works, and it only ever happens when the publisher
// remembers — which for a figure that matters once a year, at tax time, means
// the year's card fees are usually months out of date and last year's were
// never closed off at all.
//
// Two obligations, both in lib/stripe-fee-schedule.js: every fortnight, and
// whenever a calendar year has ended since the last run. The second is not
// "run on the 31st of December" — a web page cannot run on a day nobody opens
// it. It is "never let a year end without a run covering it", which the filing
// code turns into the thing that actually matters: a closed year is re-dated to
// the 31st and re-converted at that day's exchange rate, instead of keeping
// whatever mid-December date and rate it happened to be filed with.

const STRIPE_FEE_LAST_KEY = 'lm-stripe-fee-sweep-last';

let _stripeFeeWatchStarted = false;
let _stripeFeeSweeping = false;

function readStripeFeeStamp() {
  return Number(storageRead(STRIPE_FEE_LAST_KEY)) || 0;
}

function writeStripeFeeStamp(at) {
  // Browser storage, deliberately, not the tax document: this is written on
  // every run including the ones that file nothing, and saveTaxCenter()
  // serialises the whole ledger. TAX_CENTER keeps stripeFeesLastImportAt, which
  // records the last time money actually moved.
  storageSet(STRIPE_FEE_LAST_KEY, String(at));
}

/** The card announcing fees that filed themselves. */
function showStripeFeeAlert(said) {
  if (!said) return;
  pushAppAlert({
    id: 'stripe-fee-sweep',
    icon: said.yearEnd ? '📅' : '💳',
    title: said.title,
    detail: said.detail,
    tone: '',
    actionLabel: 'Open Stripe',
    action: [['switchTab', 'reconcile'], ['switchStripeSubTab', 'fees']],
  });
}

/**
 * Ask Stripe what its fees came to, and file them.
 *
 * Returns what it filed, or null when it was not due or could not run.
 */
export async function sweepStripeFees({ force = false } = {}) {
  // Publisher only: the Stripe key is publisher-only in the security rules, and
  // an author must never trigger a write to the shared ledger.
  if (!window.IS_PUBLISHER || isAuthor()) return null;

  const key = getReconStripeKey();
  const configured = !!key && /^(rk|sk)_/.test(key);
  const { online, visible } = browserWatchState();
  const lastRunAt = readStripeFeeStamp();
  const now = Date.now();

  const owed = dueForFeeSweep({
    lastRunAt,
    now,
    intervalMs: effectiveInterval(
      STRIPE_FEE_INTERVAL_MS,
      integrationBackoffMs('stripe-fees', STRIPE_FEE_INTERVAL_MS),
    ),
  });
  // The schedule says whether a run is owed; the gates say whether it can
  // happen at all. A year-end run that is owed while the laptop is shut is
  // still owed when it opens — which is the whole point of the boundary rule.
  const gatesOk = configured && online && !_stripeFeeSweeping && (force || visible);
  if (!gatesOk || (!force && !owed.due)) return null;

  _stripeFeeSweeping = true;
  try {
    const fromYear = feeSweepFromYear({ lastRunAt, now });
    const txns = await fetchStripeTransactions(key, null, { since: startOfYear(fromYear) });
    const { ledgerData } = aggregateStripeTransactions(txns);
    // Keep the saved report current too, so the Tax Centre opens on figures
    // this run just fetched rather than whatever the last manual fetch said.
    const merged = mergeReportYears(fees.report || loadSavedStripeFeesReport(), buildStripeFeeReport(txns), fromYear);
    if (merged) {
      fees.report = merged;
      saveStripeFeesReport(merged);
      window._stripeFeesLedgerData = ledgerRowsFromReport(merged);
      renderStripeFeesReport();
    }

    // Only the years this run is entitled to rewrite. Anything older was closed
    // and filed already, and a background job is for keeping the books current,
    // not for quietly restating history.
    const rows = (ledgerData || []).filter(r => r.year >= fromYear);
    const planned = await planStripeFeeRows(rows, { now });

    writeStripeFeeStamp(Date.now());
    noteIntegrationSuccess('stripe-fees');
    if (!planned.length) return { inserted: 0, updated: 0, totalCad: 0 };

    const result = writeStripeFeeRows(planned);
    if (result.inserted || result.updated) {
      await saveTaxCenter().catch(e => console.warn('Stripe fee sweep save failed', e));
      renderTaxCenter();
      renderStripeFeesReport();
      showStripeFeeAlert(describeFeeSweep({ ...result, reason: force ? 'interval' : owed.reason }));
    }
    return result;
  } catch (error) {
    console.warn('Stripe fee sweep failed', error);
    noteIntegrationFailure('stripe-fees', error, { online, configured });
    return null;
  } finally {
    _stripeFeeSweeping = false;
  }
}

export function startStripeFeeWatch() {
  if (_stripeFeeWatchStarted || typeof window === 'undefined') return;
  _stripeFeeWatchStarted = true;
  // Polled hourly rather than fortnightly: the schedule itself decides what is
  // owed, and a fortnightly timer would sail straight past the 31st of December
  // on a laptop that was shut for the holidays.
  startWatch(() => { sweepStripeFees(); }, { intervalMs: 60 * 60 * 1000 });
}
