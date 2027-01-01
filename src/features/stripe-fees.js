// Stripe’s fees, year by year: fetching them, and the page they are on.
//
// Stripe fees: the yearly Stripe fees report (balance transactions pulled
// from Stripe and totalled by year and currency), filing those fees into the
// Tax Centre as business expenses, the fortnightly background sweep that does
// that filing on its own, the cross-check of Stripe charges against recorded
// sales, and the audit CSV.
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { storageRemove } from '../data/device.js';
import { localDay } from '../lib/calendar-day.js';
import { toCsv } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { buildStripeFeeReport } from '../lib/stripe-fees-report.js';
import { showToast } from '../lib/toast.js';
import { aggregateStripeTransactions, fetchStripeTransactions } from './stripe-fees-read.js';
import { _sfSavedKey, _sfSyncActions, fees, renderStripeFeesReport, saveStripeFeesReport, STRIPE_FEES_REPORT_KEY } from './stripe-fees-view.js';

export { _stripeFriendlyType, _stripeFmtMoney, fetchStripeTransactions, aggregateStripeTransactions } from './stripe-fees-read.js';
export { renderStripeFeesCards, renderStripeFeesReport, stripeFeesEditKey, stripeFeesShowCompare } from './stripe-fees-view.js';
export { insertStripeFeesIntoLedger, sweepStripeFees, startStripeFeeWatch } from './stripe-fees-ledger.js';
export { reconcileStripeAgainstSales } from './stripe-fees-check.js';

export async function fetchStripeFeesByYear() {
  const keyEl = document.getElementById('stripe-fees-key');
  const statusEl = document.getElementById('stripe-fees-status');
  const btn = document.getElementById('stripe-fees-btn');
  const wrap = document.getElementById('stripe-fees-results-wrap');
  const key = (keyEl.value || '').trim() || _sfSavedKey();
  if (!key) { statusEl.textContent = 'Paste a Stripe restricted key first.'; fees.keyEditing = true; renderStripeFeesReport(); keyEl.focus(); return; }
  if (!/^(rk|sk)_/.test(key)) { draw(statusEl, '<span class="sf-error">That doesn\'t look like a Stripe secret or restricted key. It should start with rk_ or sk_.</span>'); keyEl.focus(); return; }
  if (navigator.onLine === false) {
    statusEl.textContent = fees.report
      ? "You're offline. Showing the last report fetched from Stripe; refresh once you're back online."
      : "You're offline. Fetch the report once you're back online.";
    return;
  }

  try {
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    if (TAX_CENTER.settings.stripeKey !== key) {
      TAX_CENTER.settings.stripeKey = key;
      saveTaxCenter().catch(e => console.warn('Stripe key save failed:', e));
    }
  } catch (e) { console.warn('Stripe key persist failed:', e); }

  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Fetching…';
  statusEl.textContent = 'Asking Stripe for your balance transactions…';
  const hadReport = !!fees.report;
  if (!hadReport) {
    const em = document.getElementById('stripe-fees-empty'); if (em) em.hidden = true;
    draw(wrap, '<div class="sf-loading" aria-hidden="true"><div class="skeleton-line"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>');
    wrap.style.display = '';
  } else {
    wrap.classList.add('is-refreshing');
  }
  const reconcileWrap = document.getElementById('stripe-fees-reconcile-wrap');
  if (reconcileWrap) { reconcileWrap.innerHTML = ''; reconcileWrap.style.display = 'none'; }

  try {
    const allTxns = await fetchStripeTransactions(key, (count) => {
      statusEl.textContent = `Fetched ${count.toLocaleString()} transactions so far…`;
    });

    window._stripeFeesAudit = allTxns;
    const { ledgerData } = aggregateStripeTransactions(allTxns);
    window._stripeFeesLedgerData = ledgerData;

    fees.report = buildStripeFeeReport(allTxns);
    saveStripeFeesReport(fees.report);
    if (fees.year == null || (fees.year !== 'all' && !fees.report.years.includes(fees.year))) fees.year = fees.report.years[0] ?? 'all';
    btn.disabled = false;
    fees.keyEditing = false;
    renderStripeFeesReport();

    draw(statusEl, `<span class="sf-ok">✓ ${allTxns.length.toLocaleString()} transactions across ${fees.report.years.length} year${fees.report.years.length === 1 ? '' : 's'}. Your key is saved for next time.</span>
      <span class="sf-hint">Check it against Stripe: <a href="https://dashboard.stripe.com/reports/balance" target="_blank" rel="noopener">Balance report</a> (set the dates to one calendar year).</span>`);
  } catch (e) {
    const msg = String(e.message || e);
    let hint = '';
    if (/Failed to fetch|NetworkError|CORS/i.test(msg)) {
      hint = '<span class="sf-hint">Your browser couldn\'t reach Stripe. Check your connection; if it keeps happening, run <code>scripts/stripe-fees-by-year.js</code> on a computer instead.</span>';
    }
    draw(statusEl, `<span class="sf-error">Couldn't fetch from Stripe: ${escapeHtml(msg)}</span>${hint}${hadReport ? '<span class="sf-hint">Still showing the last report.</span>' : ''}`);
    if (!hadReport) { wrap.innerHTML = ''; wrap.style.display = 'none'; const em = document.getElementById('stripe-fees-empty'); if (em) em.hidden = false; }
  } finally {
    btn.disabled = false;
    wrap.classList.remove('is-refreshing');
    _sfSyncActions();
  }
}

export async function clearStoredStripeKey() {
  try {
    if (TAX_CENTER.settings) delete TAX_CENTER.settings.stripeKey;
    const keyEl = document.getElementById('stripe-fees-key');
    if (keyEl) keyEl.value = '';
    // The saved report goes with the key: forgetting Stripe on a shared
    // computer shouldn't leave its figures behind in the browser.
    storageRemove(STRIPE_FEES_REPORT_KEY);
    fees.report = null;
    window._stripeFeesAudit = [];
    window._stripeFeesLedgerData = [];
    renderStripeFeesReport();
    const statusEl = document.getElementById('stripe-fees-status');
    if (statusEl) statusEl.textContent = '';
    await saveTaxCenter();
    showToast('Stripe key and saved report cleared.');
  } catch (e) {
    console.error(e);
    showToast('⚠ Failed to clear key', 'err');
  }
}

export function downloadStripeFeesAuditCSV() {
  const all = window._stripeFeesAudit || [];
  if (!all.length) { showToast('Fetch the report from Stripe first.', 'warn'); return; }
  const rows = typeof fees.year === 'number' ? all.filter(r => r.year === fees.year) : all;
  const header = ['id', 'created_iso', 'year', 'currency', 'type', 'amount_major', 'fee_major', 'net_major', 'source', 'description'];
  const lines = [header];
  for (const r of rows) {
    lines.push([
      r.id,
      new Date(r.created * 1000).toISOString(),
      r.year, r.currency, r.type,
      _stripeMinorToMajor(r.amount, r.currency).toFixed(2),
      _stripeMinorToMajor(r.fee, r.currency).toFixed(2),
      _stripeMinorToMajor(r.net, r.currency).toFixed(2),
      r.source || '', r.description || ''
    ]);
  }
  const scope = typeof fees.year === 'number' ? `${fees.year}-` : '';
  downloadCsv(toCsv(lines), `stripe-balance-transactions-${scope}${localDay()}.csv`);
}
