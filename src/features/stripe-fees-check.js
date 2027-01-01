// Checking the sales against Stripe, and the file of every fee.
import { _fxRateCache, resolveExpenseRate } from '../core/exchange-rates.js';
import { BOOK_LIST, defaultState, states } from '../core/store.js';
import { today } from '../lib/calendar-day.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { saleCadAmounts } from '../lib/sale-fx.js';
import { showToast } from '../lib/toast.js';

// Compare what Stripe says you collected (gross customer payments, converted to
// CAD) against the sales you recorded in the app, per year — a quick gap check.
export async function reconcileStripeAgainstSales() {
  const rows = window._stripeFeesLedgerData || [];
  const wrap = document.getElementById('stripe-fees-reconcile-wrap');
  if (!rows.length) { showToast('Fetch the report from Stripe first.', 'warn'); return; }
  if (wrap) { wrap.style.display = ''; draw(wrap, '<p class="sp-foot" role="status">Comparing Stripe with your recorded sales…</p>'); }
  const currentYear = new Date().getFullYear();

  // Stripe gross customer payments per year, converted to CAD. A currency
  // with no rate to be had is left out and named below, not counted 1:1.
  const stripeByYear = {};
  const unconverted = [];
  for (const r of rows) {
    const cur = r.cur.toUpperCase();
    const grossMajor = _stripeMinorToMajor(r.salesGrossMinor, r.cur);
    if (!(grossMajor > 0)) continue;
    let rate = 1;
    if (cur !== 'CAD') {
      const fxDate = r.year < currentYear ? `${r.year}-12-31` : today();
      try { rate = (await resolveExpenseRate(cur, fxDate)) || 0; } catch (_) { rate = 0; }
    }
    if (!rate) { unconverted.push(`${r.year} ${cur}`); continue; }
    stripeByYear[r.year] = (stripeByYear[r.year] || 0) + grossMajor * rate;
  }

  // Recorded sales per year from the app's per-book history, each converted
  // to CAD at its own date's rate exactly as the Tax Centre's gross sales are
  // (lib/sale-fx.js) — not added up in each book's own currency.
  const salesByYear = {};
  for (const book of BOOK_LIST) {
    if (String(book.id || '').toLowerCase().includes('test') || String(book.title || '').toLowerCase().includes('test')) continue;
    const s = states[book.id] || defaultState(book);
    const cur = getBookCurrencyCode(book);
    for (const h of (s.hist || [])) {
      if (h.voided || h.gratuity || h.artistPending || !h.date) continue;
      const y = Number(String(h.date).slice(0, 4));
      if (!y) continue;
      salesByYear[y] = roundCents((salesByYear[y] || 0) + saleCadAmounts(h, cur, _fxRateCache).merchandiseCad);
    }
  }

  const years = [...new Set([...Object.keys(stripeByYear), ...Object.keys(salesByYear)].map(Number))].sort((a, b) => b - a);
  if (!years.length) { if (wrap) draw(wrap, '<p class="sp-foot">Neither Stripe nor your sales history has anything to compare yet.</p>'); return; }

  // Not fmt(): bare figures under a CAD column heading, in the viewer's own number style.
  const fmtCad = (n) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const bodyRows = years.map(y => {
    const stripe = stripeByYear[y] || 0;
    const recorded = salesByYear[y] || 0;
    const diff = recorded - stripe;
    const aligned = Math.abs(diff) < 0.01 || (stripe > 0 && Math.abs(diff) / stripe < 0.02); // within 2%
    return `<tr>
      <td>${y}</td>
      <td class="r">${fmtCad(stripe)}</td>
      <td class="r">${fmtCad(recorded)}</td>
      <td class="r"><span class="sp-state ${aligned ? 'is-ok' : 'is-warn'}">${diff >= 0 ? '+' : ''}${fmtCad(diff)}</span></td>
      <td class="r">${aligned ? '<span class="sp-state is-ok">✓ Matches</span>' : '<span class="sp-state is-warn">! Worth a look</span>'}</td>
    </tr>`;
  }).join('');

  // The heading and the Compare / Hide button sit over this in the all-years view.
  if (wrap) draw(wrap, `
      <div class="sp-table">
        <table>
          <thead><tr><th>Year</th><th class="r">Stripe (CAD)</th><th class="r">Recorded (CAD)</th><th class="r">Difference</th><th class="r">Status</th></tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
      <p class="sp-foot">A gap isn’t always a mistake: cash and PayPal sales, refunds, and payments not yet logged all show up here. Treat it as a pointer, not an exact tie-out. (Stripe’s side is converted to CAD at the year-end rate; your sales at each sale’s own date, as in the Tax Centre.)</p>
      ${unconverted.length ? `<p class="sp-foot sp-state is-warn">Left out of Stripe collected because no exchange rate to CAD could be found yet: ${escapeHtml(unconverted.join(', '))}. Try again when you're online.</p>` : ''}`);
}
