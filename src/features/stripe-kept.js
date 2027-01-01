// What Stripe kept, beside the payments: one year's fees, month by month, and the three things to do with them. Every year,
// with its table and its comparison, is on the fees page (stripe-fees-view.js), which this opens.
import { TAX_CENTER } from '../core/tax-book.js';
import { on } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { busiestMonth, effectiveRate, ledgerFilingStatus } from '../lib/stripe-fees-report.js';
import { money, monthName, tallBars } from './money-parts.js';
import { downloadStripeFeesAuditCSV, insertStripeFeesIntoLedger, renderStripeFeesReport, stripeFeesShowCompare } from './stripe-fees.js';
import { fees, loadSavedStripeFeesReport } from './stripe-fees-view.js';

const go = (/** @type {string} */ text, /** @type {string} */ what) => `<button type="button" class="mp-go" ${on.click('openStripeFees', what)}><span>${text}</span></button>`;

/** Draw the tile with the year the fees page is on. */
export function renderStripeKept() {
  const host = document.getElementById('stripe-kept');
  if (!host) return;
  const report = fees.report || loadSavedStripeFeesReport();
  const year = report?.years.includes(fees.year) ? fees.year : report?.years[0];
  const byCur = report?.byYear?.[year] || {};
  const [cur] = Object.keys(byCur).sort((a, b) => byCur[b].sales.gross - byCur[a].sales.gross);
  if (!cur) {
    draw(host, `<h3>Stripe kept</h3><p>Ask Stripe what it took each year, ready to file as a cost.</p><div class="mp-acts"><button type="button" class="btn" ${on.click('openStripeFees', '')}>See the fees</button></div>`);
    return;
  }
  const entry = byCur[cur], best = busiestMonth(entry.months), others = Object.keys(byCur).length - 1;
  const sum = (/** @type {number} */ minor) => money(_stripeMinorToMajor(minor, cur), cur);
  const name = (/** @type {number} */ i) => monthName(`${year}-${String(i + 1).padStart(2, '0')}`);
  const bars = entry.months.map((/** @type {any} */ m, /** @type {number} */ i) => ({ part: best ? m.fee / best.fee * 100 : 0, cls: best?.month === i ? 'is-most' : '', tip: `${name(i)}: ${sum(m.fee)}` }));
  const filed = ledgerFilingStatus(entry, year, cur, TAX_CENTER.businessExpenses || []).state;
  const years = report.years.length > 1 ? `<select class="mp-month" aria-label="Year" data-on-change='["setStripeKeptYear","$value"]'>${report.years.map((/** @type {number} */ y) => `<option${y === year ? ' selected' : ''}>${y}</option>`).join('')}</select>` : `<span class="mp-small">${year}</span>`;
  draw(host, `<div class="mp-head"><h3>Stripe kept</h3>${years}</div><p class="mp-big">${escapeHtml(sum(entry.sales.fee))}</p>
    <p class="mp-small">${entry.sales.gross > 0 ? `${effectiveRate(entry.sales).toFixed(1)}% of your card sales` : 'No card sales this year'}${others ? `, with ${others} more ${others === 1 ? 'currency' : 'currencies'}` : ''}</p>
    ${best ? `${tallBars(bars, `Stripe’s fees by month in ${year}`)}<p class="mp-ends"><span>Jan</span><span>Busiest: ${name(best.month)}</span><span>Dec</span></p>` : ''}
    <div class="mp-gos">${go(filed === 'filed' ? 'Filed in your ledger' : filed === 'stale' ? 'Update it in your ledger' : 'File in ledger', filed === 'filed' ? '' : 'file')}${go('Compare with sales', 'compare')}${go('Download every fee', 'download')}${go('See every year', 'years')}</div>`);
}

/** Show another year on the tile. @param {string} year */
export function setStripeKeptYear(year) {
  fees.year = Number(year);
  renderStripeKept();
}

/** Open the fees page, and do what was pressed there. @param {'' | 'file' | 'compare' | 'download' | 'years'} what */
export function openStripeFees(what = '') {
  window.switchStripeSubTab('fees');
  if (what === 'years') fees.year = 'all';
  renderStripeFeesReport();
  if (what === 'file') void insertStripeFeesIntoLedger();
  else if (what === 'compare') stripeFeesShowCompare();
  else if (what === 'download') downloadStripeFeesAuditCSV();
  document.getElementById('tab-reconcile')?.scrollIntoView({ block: 'start' });
}
