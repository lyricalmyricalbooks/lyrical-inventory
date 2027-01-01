// What a book cost to make, and how far its sales have paid that back.
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { activeBook, BOOKS } from '../core/store.js';
import { expensesInSettleUp } from '../lib/artist-settlement.js';
import { calculateBreakEven } from '../lib/breakeven.js';
import { $, setFigure as animateCountValue } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml, safeHttpUrl } from '../lib/html.js';
import { authorExpensesOwed, moneyTotalText } from '../lib/money-totals.js';
import { fmt, fmtD, fmtWhole } from '../lib/money.js';
import { expensesWithSettlements } from '../lib/receipt-storage.js';

// Publisher-only KPI tile + detail table for expenses the artist hasn't been
// reimbursed for yet (gratuities excluded — those never carry a receivable).
export function renderExpensesSummaryBlock(s, cur) {
  screens.renderPendingExpenses();
  const expenses = expensesWithSettlements(s);
  // The same count and total as the Settle up and the To-do list.
  const owedNow = authorExpensesOwed(s, cur);
  const unreceivedExp = owedNow.rows;
  const expTotalText = moneyTotalText(owedNow.byCurrency, fmtWhole(0, cur), { whole: true });
  const expKpi = $('d-expenses-kpi');
  const expSect = $('d-expenses-sect');
  if (unreceivedExp.length) {
    // KPI tile
    if (expKpi) { expKpi.style.display = ''; }
    animateCountValue('d-expenses-owed', expTotalText);
    $('d-expenses-owed-sub').textContent = `${unreceivedExp.length} expense${unreceivedExp.length !== 1 ? 's' : ''} outstanding`;
    // Detail table — dark banner style. On a profit-sharing book whose money
    // card lists every one of these, the card says it all.
    const settle = expensesInSettleUp(BOOKS[activeBook], s);
    const inSettle = unreceivedExp.filter(e => settle.ids.has(String(e.id))).length;
    const onMoneyCard = inSettle === unreceivedExp.length && !!BOOKS[activeBook]?.profitTiers?.length;
    if (expSect) expSect.style.display = onMoneyCard ? 'none' : '';
    if (expSect && !onMoneyCard) {
      animateCountValue('d-exp-total', expTotalText);
      $('d-exp-count').textContent = `${expenses.length} expense${expenses.length !== 1 ? 's' : ''} logged`;
      draw($('d-exp-body'), unreceivedExp.map(e => `
        <tr>
          <td>${fmtD(e.date)}</td>
          <td class="mb-desc">${escapeHtml(e.desc)}</td>
          <td><span class="metric-banner-cat">${escapeHtml(e.cat)}</span></td>
          <td>${escapeHtml(e.ref) || '—'}</td>
          <td class="mb-amt">${fmt(e.amount, e.currency || cur)}</td>
        </tr>`).join(''));
      // Payment button
      const safeLink = safeHttpUrl((s.artistPaymentLink || '').trim());
      const payBtn = $('d-exp-pay-btn');
      const payHint = $('d-exp-pay-hint');
      // While the author also owes money, these come off the Settle up below.
      // A separate payment as well would pay them back twice. The link stays
      // for any still paid on their own, and for the difference when the
      // Settle up has you paying the author.
      const rest = unreceivedExp.length - inSettle;
      const showLink = !!safeLink && (rest > 0 || settle.publisherPays);
      if (payBtn) {
        payBtn.style.display = showLink ? '' : 'none';
        if (showLink) payBtn.href = safeLink;
      }
      if (payHint) {
        payHint.textContent = !inSettle
          ? (safeLink ? 'Opens payment link in a new tab' : 'Artist has not set a payment link yet')
          : rest ? `${inSettle} ${inSettle === 1 ? 'is' : 'are'} in the Settle up below · pay the other ${rest} on ${rest === 1 ? 'its' : 'their'} own`
          : settle.publisherPays ? 'In the Settle up below · pay the author its one net amount, not these on their own'
          : 'Comes off what the author owes you in the Settle up below · no separate payment';
      }
    }
  } else {
    if (expKpi) expKpi.style.display = 'none';
    if (expSect) expSect.style.display = 'none';
  }
}

// Publisher-only break-even KPI, progress bar, and status alert. Hidden
// entirely for authors, and for publishers until a production cost is set.
export function renderBreakEvenBlock(s, book, cur, cost, recognizedRev) {
  if (isAuthor() || !(cost > 0)) {
    $('d-breakeven-kpi').style.display = 'none';
    $('d-breakeven-block').style.display = 'none';
    return;
  }

  $('d-breakeven-kpi').style.display = '';
  $('d-breakeven-block').style.display = '';
  const be = calculateBreakEven({
    cost,
    recognizedRev,
    listPrice: book.listPrice,
    sold: s.sold,
    stock: s.stock,
    currency: cur
  });

  $('d-breakeven-val').textContent = be.broken ? '✓ Done' : fmtWhole(be.remaining, cur) + ' to go';
  $('d-breakeven-val').className = 'kpi-value' + (be.broken ? ' gold' : '');
  $('d-breakeven-sub').textContent = `of ${fmtWhole(cost, cur)} production cost`;
  if ($('d-breakeven-kpi')) {
    $('d-breakeven-kpi').title = be.broken
      ? 'Production costs fully recovered!'
      : `${fmt(be.remaining, cur)} remaining (${be.hasListPrice ? `~${be.unitsNeededAtList} units at ${fmt(be.listPrice, cur)} list` : 'list price not set'})`;
  }

  $('d-be-title').textContent = be.broken ? 'Project has broken even' : 'Not yet broken even';
  $('d-be-sub').textContent = `Production cost: ${fmt(cost, cur)} · Revenue to date: ${fmt(recognizedRev, cur)}`;

  const bePill = $('d-be-pill');
  if (bePill) {
    if (be.broken) {
      bePill.className = 'pill green';
      bePill.textContent = '✓ 100% recovered';
      bePill.style.background = '';
      bePill.style.color = '';
    } else {
      bePill.className = be.isClose ? 'pill amber' : 'pill gold';
      bePill.textContent = `${be.pctBe.toFixed(1)}% recovered`;
      bePill.style.background = '';
      bePill.style.color = '';
    }
  }

  $('d-be-bar').style.width = be.pctBe + '%';
  $('d-be-bar').style.background = be.broken ? 'var(--os-dot-good)' : be.pctBe >= 70 ? 'var(--os-dot-needs)' : (book.accent || 'var(--os-ink-hover)');
  $('d-be-bar-label').textContent = `${fmt(recognizedRev, cur)} recovered (${be.pctBe.toFixed(1)}%)`;
  $('d-be-bar-right').textContent = be.broken ? 'Break-even reached ✓' : `of ${fmt(cost, cur)}`;
  const trackEl = $('d-be-bar-track');
  if (trackEl) {
    trackEl.title = be.broken ? 'Production costs fully recovered!' : `${fmt(recognizedRev, cur)} of ${fmt(cost, cur)} recovered (${be.pctBe.toFixed(1)}%)`;
  }
  const al = $('d-be-alert');
  if (be.broken) {
    al.className = 'stock-alert be-alert be-done';
    al.style.borderLeftColor = '';
    al.style.background = '';
    al.style.color = '';
    const profit = Math.max(0, recognizedRev - cost);
    draw(al, `
      <div class="be-alert-label"><span aria-hidden="true">✓</span>Broken even</div>
      <div class="be-stats">
        <div class="be-stat">
          <span class="be-stat-num">${fmt(cost, cur)}</span>
          <span class="be-stat-label">Production cost earned back</span>
        </div>
        <div class="be-stat-divider" aria-hidden="true"></div>
        <div class="be-stat be-stat-right">
          <span class="be-stat-num">${fmt(profit, cur)}</span>
          <span class="be-stat-label">Profit since</span>
        </div>
      </div>
      <div class="be-caption">Everything this title earns from here on is profit.</div>
    `);
  } else {
    al.className = `stock-alert be-alert ${be.isClose ? 'be-close' : 'be-far'}`;
    al.style.borderLeftColor = '';
    al.style.background = '';
    al.style.color = '';
    const units = be.unitsNeededAtList;
    const unitsStat = be.hasListPrice
      ? `<span class="be-stat-num">~${units} unit${units !== 1 ? 's' : ''}</span>
         <span class="be-stat-label">At ${fmt(be.listPrice, cur)} list price</span>`
      : `<span class="be-stat-num">—</span>
         <span class="be-stat-label">Set a list price to estimate units</span>`;
    const captionParts = [];
    if (be.hasListPrice && be.paceNote) {
      captionParts.push(`Based on full list price — your realized average (${fmt(be.avgRev, cur)}/unit after splits &amp; discounts) puts it closer to ~${be.unitsNeededAtAvg} units.`);
    }
    if (be.stockNote) captionParts.push(escapeHtml(be.stockNote));

    draw(al, `
      <div class="be-alert-label"><span aria-hidden="true">⚠️</span>${be.isClose ? 'Almost broken even' : 'Not yet broken even'}</div>
      <div class="be-stats">
        <div class="be-stat" title="${fmt(be.remaining, cur)} remaining of ${fmt(cost, cur)} production cost">
          <span class="be-stat-num">${fmt(be.remaining, cur)}</span>
          <span class="be-stat-label">Left to recover</span>
        </div>
        <div class="be-stat-divider" aria-hidden="true"></div>
        <div class="be-stat be-stat-right" title="${escapeHtml(be.unitsBadgeTitle)}">${unitsStat}</div>
      </div>
      ${captionParts.length ? `<div class="be-caption">${captionParts.join(' ')}</div>` : ''}
    `);
  }
}
