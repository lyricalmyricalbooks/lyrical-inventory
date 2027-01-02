// The author’s share of a book on its overview: what is owed, and the card that says so.
import { isAuthor } from '../core/session.js';
import { BOOKS, states } from '../core/store.js';
import { on } from '../lib/actions.js';
import { planArtistSettlement } from '../lib/artist-settlement.js';
import { localDay } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { tierEffectiveCap, unpaidSalesSummary } from '../lib/earnings.js';
import { escapeHtml, safeHttpUrl } from '../lib/html.js';
import { fmt, fmtD } from '../lib/money.js';
import { needsSettleUp } from '../lib/settle-up-view.js';
import { settlementPayState } from './author-money.js';
import { getPayoutFormHtml } from './dashboard-payout-form.js';
import { getPayoutHistoryHtml, getPayoutRequestHtml, pendingPayoutRequest } from './dashboard-payout-list.js';
import { artistSettlementPreviews, getSettleUpHtml } from './dashboard-settle.js';
import { calculateArtistEarnings } from './profit-settings.js';
import { noneHtml } from '../lib/parts.js';

export function getProfitTiersHtml(book, stats, cur) {
  const hasCap = (t) => Number.isFinite(t.revenueUpTo) && t.revenueUpTo > 0;
  const effectiveCap = (t) => tierEffectiveCap(t, book.productionCost);
  const tiers = [...book.profitTiers].sort((a, b) => (hasCap(a) ? a.revenueUpTo : Infinity) - (hasCap(b) ? b.revenueUpTo : Infinity));

  // Find which tier is currently active based on cumulative revenue
  const currentTier = tiers.find(t => effectiveCap(t) !== null && stats.cumulativeRevenue < effectiveCap(t)) || tiers[tiers.length - 1];
  const nextTier = tiers.find(t => effectiveCap(t) !== null && stats.cumulativeRevenue < effectiveCap(t));

  const tierHeader = `
    <div class="ps-tier-row is-head" style="display:grid; grid-template-columns: 1fr auto 70px 70px; gap:12px; align-items:center;
      font-size:9px;  color:var(--os-muted);
      padding:0 8px 6px; border-bottom:1px solid rgba(0,0,0,.06); margin-bottom:6px;">
      <span>Tier</span>
      <span style="text-align:right;">Revenue in tier</span>
      <span style="text-align:right;">Earned</span>
      <span style="text-align:right;">Share</span>
    </div>`;

  const tierHtml = tiers.map((t, i) => {
    const tCap = effectiveCap(t);
    const isActive = t === currentTier;
    const isCompleted = tCap !== null && stats.cumulativeRevenue >= tCap;
    const threshold = tCap !== null ? `Up to ${fmt(tCap, cur)}` : 'No cap';
    const tierStat = (stats.perTier || []).find(p => p.tier === t);
    const earned = tierStat ? tierStat.artistEarned : 0;
    const tierRev = tierStat ? tierStat.revenue : 0;
    const prevCap = i > 0 && effectiveCap(tiers[i - 1]) !== null ? effectiveCap(tiers[i - 1]) : 0;
    const tierCap = tCap !== null ? tCap - prevCap : null;
    const tierCapText = tierCap !== null
      ? `${fmt(tierRev, cur)} / ${fmt(tierCap, cur)}`
      : fmt(tierRev, cur);
    const icon = isCompleted ? '✓' : isActive ? '●' : '○';
    const iconColor = isCompleted ? 'var(--os-text-good)' : isActive ? 'var(--os-ink-hover)' : 'rgba(0,0,0,.25)';

    return `
      <div class="ps-tier-row" style="display:grid; grid-template-columns: 1fr auto 70px 70px; gap:12px; align-items:center;
        font-size:12px; padding:8px; margin-bottom:4px;
        opacity:${isCompleted ? '.6' : '1'}; font-weight:${isActive ? '600' : '400'};
        border-radius:var(--os-r-field);
        background:${isActive ? 'var(--os-inset)' : 'transparent'};">
        <span style="display:flex; align-items:center; gap:8px;">
          <span style="color:${iconColor}; font-size:12.5px; width:12px; display:inline-block; text-align:center;">${icon}</span>
          <span>${escapeHtml(t.label)}<br><span style="font-size:12.5px;opacity:.55;font-weight:400;">${escapeHtml(threshold)}</span></span>
        </span>
        <span style="text-align:right; font-family:var(--os-font); font-size:12.5px; opacity:.75;" title="Revenue captured in this tier">${escapeHtml(tierCapText)}</span>
        <span style="text-align:right; font-family:var(--os-font); color:${earned > 0 ? 'var(--os-text-good)' : 'var(--os-muted)'};" title="Artist payout earned in this tier">${escapeHtml(fmt(earned, cur))}</span>
        <span style="text-align:right; color:${isActive ? 'var(--os-ink-hover)' : 'var(--os-muted)'};">${escapeHtml(String(t.artistPct))}%</span>
      </div>
    `;
  }).join('');

  return { tierHeader, tierHtml, tiers, nextTier, effectiveCap };
}

export function getRevenueProgressHtml(stats, tiers, nextTier, effectiveCap, cur) {
  let progressHtml = '';
  if (nextTier && effectiveCap(nextTier) !== null) {
    const isBreakEvenTier = nextTier.label.toLowerCase().includes('break');
    const target = effectiveCap(nextTier);
    const revenueLeft = Math.max(0, target - stats.cumulativeRevenue);
    const pct = Math.min(100, (stats.cumulativeRevenue / target) * 100);
    const nextTierIdx = tiers.indexOf(nextTier);
    const enterTier = tiers[nextTierIdx + 1];
    const label = isBreakEvenTier ? 'to break-even' : enterTier ? `until ${escapeHtml(enterTier.label)}` : `completing ${escapeHtml(nextTier.label)}`;
    progressHtml = `
      <div style="margin-top:1rem; padding:12px; background:var(--os-inset); border-radius:var(--os-r-field);">
        <div style="display:flex; justify-content:space-between; margin-bottom:8px;">
          <span style="font-size:13px; color:var(--os-muted);">Revenue progress</span>
          <span style="font-size:13px; font-weight:600; color:var(--os-ink);">${escapeHtml(fmt(revenueLeft, cur))} ${label}</span>
        </div>
        <div class="bar-track" style="height:5px; margin-bottom:0;">
          <div class="bar-fill" style="width:${pct}%; height:5px; border-radius:var(--os-r-pill);"></div>
        </div>
        <div style="font-size:13px;color:var(--os-muted);margin-top:6px;">${escapeHtml(fmt(stats.cumulativeRevenue, cur))} of ${escapeHtml(fmt(target, cur))} to reach ${enterTier ? escapeHtml(enterTier.label) : 'next tier'}</div>
      </div>
    `;
  } else {
    // Already in the final (unlimited) tier
    progressHtml = `
      <div style="margin-top:1rem; padding:10px 14px; background:rgba(74,222,128,.08); border-radius:var(--os-r-field); border:1px solid rgba(74,222,128,.2); font-size:13px; color:var(--os-text-good);">
        ✓ Production costs recovered — now in post break-even tier
      </div>
    `;
  }
  return progressHtml;
}

// One line under the royalty owed saying where it comes from: the rate, the
// slice of sales it was earned on, and how many copies since when.
function owedFromSalesHtml(bookId, owed, cur) {
  const u = unpaidSalesSummary(BOOKS[bookId], states[bookId], owed);
  if (!u || u.copies <= 0) return '';
  const rate = u.rates.length === 1 ? `${u.rates[0]}%` : `${u.rates[0]}–${u.rates[u.rates.length - 1]}%`;
  // Counted from the last payout when there is one; before the first payout
  // there is no "last payout" to point at, so give the first sale's date.
  const paidBefore = (states[bookId]?.artistPayouts || []).some(p => !p.voided);
  const when = paidBefore ? ' since last payout' : u.since ? ` since ${fmtD(u.since)}` : '';
  const copies = `${u.copies} cop${u.copies === 1 ? 'y' : 'ies'} sold${when}`;
  return `<div class="ps-stat-detail">${rate} of ${fmt(u.revenue, cur)} · ${copies}</div>`;
}

export function getOwedCardDetails(stats, cur) {
  const owed = stats.owedToArtist;
  const artistOwesPublisher = owed < -0.01;

  // The "Owed to artist" card flips to an overpaid state when payouts exceed the
  // artist's net earnings (the publisher's cut held by the artist is tracked
  // separately on the "Held by artist" card, not netted in here).

  let owedLabel, owedVal, owedSub, owedTone;
  if (artistOwesPublisher) {
    owedLabel = '⚠ Overpaid to artist';
    owedVal = fmt(Math.abs(owed), cur);
    owedSub = 'credit against future earnings';
    owedTone = 'critical';
  } else if (owed > 0.01) {
    owedLabel = '⚠ Owed to artist';
    owedVal = fmt(owed, cur);
    owedSub = 'action needed';
    owedTone = 'gold';
    // Debts netted into one payment: spell out the sum so the artist sees why the
    // transfer is smaller than the royalty, instead of having to ask.
    const debt = stats.owedByArtist || 0;
    if (debt > 0.01) {
      const net = Math.max(0, owed - debt);
      owedSub = isAuthor()
        ? `less ${fmt(Math.min(debt, owed), cur)} you owe the publisher → you receive ${fmt(net, cur)}`
        : `less ${fmt(Math.min(debt, owed), cur)} the artist owes you → send ${fmt(net, cur)}`;
    }
  } else {
    owedLabel = 'Owed to artist';
    owedVal = fmt(0, cur);
    // ⚡ Bolt Optimization: Replace .filter().reduce() with an imperative loop to prevent intermediate array allocations and multiple passes
    let last = null;
    const payouts = stats.payouts || [];
    for (let i = 0; i < payouts.length; i++) {
      const p = payouts[i];
      if (p.settlement && (!last || (p.date || '') > (last.date || ''))) {
        last = p;
      }
    }
    owedSub = last ? `all square · settled ${fmtD(last.date)} ✓` : 'all settled ✓';
    owedTone = 'green';
  }
  return { owedLabel, owedVal, owedSub, owedTone, owed };
}

export function getArtistHeldHtml(stats, cur) {
  const hasHeld = stats.heldByArtistGross > 0.01;
  // A reporting card, not a call-out: the Settle up panel and the lead card
  // carry the action, so this one only says how much cash the author holds.
  const heldCardHtml = hasHeld ? `
      <div class="ps-stat-card">
        <div class="ps-stat-label">Held by artist</div>
        <div class="ps-stat-val is-muted">${fmt(stats.heldByArtistGross, cur)}</div>
        <div class="ps-stat-sub">${fmt(stats.publisherCutHeldByArtist, cur)} of it is ${isAuthor() ? "the publisher's" : 'yours'}</div>
      </div>` : '';
  return { heldCardHtml, hasHeld };
}

// The buttons and notes the money card carries, so the banners that used to
// carry them can step aside: the author's Pay button (or why there isn't one
// yet), the payment link the publisher pays back through, and the author's
// payout request.
function moneyCardActions(bookId, plan, stats, cur) {
  const s = states[bookId];
  const b = plan.balance;
  const author = isAuthor();
  const money = n => fmt(n, cur);
  if (author && plan.error) return { notice: 'Your publisher is checking an earlier payment. Nothing to send until they have.' };
  if (author && plan.hasWork && b.direction === 'to-publisher' && b.amount > 0) {
    const { link, paid } = settlementPayState(s, { plan, balance: b, payable: true });
    if (paid) return { notice: "✓ Paid — thank you! It clears once your publisher's app records it." };
    return link
      ? { actions: `<a class="btn gold sys-target" href="${escapeHtml(link.url)}" target="_blank" rel="noopener">Pay ${money(b.amount)}</a>` }
      : { notice: "Your payment link is on its way. Your publisher's app is preparing it." };
  }
  if (b.direction !== 'to-artist') return {};
  const buttons = [];
  const payLink = safeHttpUrl((s?.artistPaymentLink || '').trim());
  if (payLink && !author) {
    buttons.push(`<a class="btn outline sys-target" href="${escapeHtml(payLink)}" target="_blank" rel="noopener" title="Pay them the ${money(b.amount)} here, then record it">↗ Their payment link</a>`);
  } else if (!payLink) {
    buttons.push(author
      ? '<button type="button" class="btn gold sys-target" data-action="moneyCard.setUpPayLink" title="Add the link your publisher pays you through">Set up your payment link</button>'
      : '<button type="button" class="btn outline sys-target" data-action="moneyCard.askPayLink" title="Send the author simple steps to add the link you\'ll pay them through">✉ Ask author to add payment link</button>');
  }
  let notice = '';
  if (author && stats.owedToArtist > 0.01) {
    const pending = pendingPayoutRequest(s, stats);
    buttons.push(`<button type="button" class="btn outline sys-target" id="request-payout-btn-${escapeHtml(String(bookId))}" data-action="moneyCard.requestPayout" data-book="${escapeHtml(String(bookId))}">${pending ? 'Send reminder' : 'Request payout'}</button>`);
    if (pending) notice = `✓ You asked for ${money(pending.amount)} on ${escapeHtml(pending.requestedAt ? localDay(pending.requestedAt) : '—')}. Your publisher has been told.`;
  }
  return { actions: buttons.join(''), notice };
}

// What sits folded at the foot of the money card: the lifetime figures in one
// line, how the artist is paid, and the payments already made.
function moneyCardMore(bookId, stats, cur, parts) {
  const id = escapeHtml(String(bookId));
  const n = stats.payouts?.length || 0;
  const held = stats.heldByArtistGross > 0.01 ? ` · held by ${isAuthor() ? 'you' : 'the artist'} ${fmt(stats.heldByArtistGross, cur)}` : '';
  return `<p class="ps-money-totals">Earned so far ${fmt(stats.totalArtistEarned, cur)} · ${parts.hasSettlements ? 'settled' : 'paid'} ${fmt(stats.totalPaidToArtist, cur)}${held}</p>
      <details class="ps-money-more">
        <summary>${isAuthor() ? 'How you are paid' : 'How the artist is paid'} <span aria-hidden="true">▾</span></summary>
        <div class="ps-money-more-body">${parts.tiers}</div>
      </details>
      <details class="ps-money-more" id="ps-payments-${id}">
        <summary>${parts.hasSettlements ? 'Payments &amp; settlements' : isAuthor() ? 'Payments to you' : 'Payments to the artist'} (${n}) <span aria-hidden="true">▾</span></summary>
        <div class="ps-money-more-body">${parts.payments}</div>
      </details>`;
}

// The money card leads the dashboard; without one, the breakdown keeps its
// place further down, after the metrics.
function placeProfitSharingBlock(block, lead) {
  const anchor = lead ? $('author-payment-banner') : $('artist-transfers-sect');
  if (anchor && block.nextElementSibling !== anchor) anchor.before(block);
}

export function renderProfitSharingBreakdown(bookId) {
  artistSettlementPreviews.delete(bookId);
  const block = $('d-profit-sharing-block');
  const content = $('ps-dash-content');
  if (!block || !content) return;

  const book = BOOKS[bookId];
  if (!book || !book.profitTiers || book.profitTiers.length === 0) {
    block.style.display = 'none';
    return;
  }

  block.style.display = '';
  const stats = calculateArtistEarnings(bookId);
  if (!stats) {
    draw(content, noneHtml({ title: 'No earnings yet', line: 'They show here after the first sale.' }));
    return;
  }

  const cur = book.currency;

  const { tierHeader, tierHtml, tiers, nextTier, effectiveCap } = getProfitTiersHtml(book, stats, cur);
  const progressHtml = getRevenueProgressHtml(stats, tiers, nextTier, effectiveCap, cur);
  const payoutHistoryHtml = getPayoutHistoryHtml(stats, bookId, cur);
  const hasSettlements = (states[bookId]?.artistPayouts || []).some(p => p.settlement);
  const tiersHtml = `
    <div style="margin-bottom:1rem;">
       <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.75rem;">
         <span class="sect sect-inline">Payout Tiers</span>
         <span style="font-size:12.5px; color:var(--os-muted);">Publisher keeps: <strong style="color:var(--os-ink); font-size:14px;">${escapeHtml(fmt(stats.netPublisher, cur))}</strong></span>
       </div>
       ${tierHeader}
       ${tierHtml}
    </div>
    ${progressHtml}`;
  const owedNow = stats.owedToArtist;
  const payoutFormHtml = getPayoutFormHtml(bookId, cur, owedNow);
  const paymentsHtml = (head) => `
    <div class="ps-payout-section">
      <div class="ps-payout-head">
        ${head ? `<span class="sect sect-inline">${hasSettlements ? 'Payments & settlements' : 'Artist Payouts'}</span>` : ''}
        ${payoutFormHtml ? `<button class="btn gold" ${on.click('toggleArtistPayoutForm', String(bookId))}>+ Record payout</button>` : ''}
      </div>
      ${payoutFormHtml}
      <div class="ps-payout-list sys-container">
        ${payoutHistoryHtml}
      </div>
    </div>`;

  // Money running both ways: one card says it all — the amount that changes
  // hands, the lines behind it, and folded underneath, how the artist is paid
  // and what has been paid. It leads the dashboard, and the banners that used
  // to repeat its figures stand aside.
  const plan = planArtistSettlement(book, states[bookId]);
  if (plan && needsSettleUp(plan.balance)) {
    const more = moneyCardMore(bookId, stats, cur, { hasSettlements, tiers: tiersHtml, payments: paymentsHtml(false) });
    const settleHtml = getSettleUpHtml(bookId, plan, { ...moneyCardActions(bookId, plan, stats, cur), more });
    block.classList.add('is-money-card');
    placeProfitSharingBlock(block, true);
    // Publisher side: the artist's payout request, if they sent one.
    const requestHtml = isAuthor() ? '' : getPayoutRequestHtml(bookId, stats, cur, owedNow);
    draw(content, `${settleHtml}${requestHtml}`);
    return;
  }
  block.classList.remove('is-money-card');
  placeProfitSharingBlock(block, false);

  const { owedLabel, owedVal, owedSub, owedTone, owed } = getOwedCardDetails(stats, cur);
  const { heldCardHtml, hasHeld } = getArtistHeldHtml(stats, cur);
  const statCols = `cols-${3 + (hasHeld ? 1 : 0)}`;
  const payoutRequestHtml = getPayoutRequestHtml(bookId, stats, cur, owed);

  draw(content, `
    <div class="ps-stat-grid ${statCols}">
      <div class="ps-stat-card">
        <div class="ps-stat-label">Artist earnings</div>
        <div class="ps-stat-val is-positive">${escapeHtml(fmt(stats.totalArtistEarned, cur))}</div>
        <div class="ps-stat-sub">lifetime total</div>
      </div>
      <div class="ps-stat-card">
        <div class="ps-stat-label">${hasSettlements ? 'Earnings settled' : 'Paid to artist'}</div>
        <div class="ps-stat-val is-muted">${escapeHtml(fmt(stats.totalPaidToArtist, cur))}</div>
        <div class="ps-stat-sub">${stats.payouts?.length || 0} payout${(stats.payouts?.length || 0) !== 1 ? 's' : ''} recorded</div>
      </div>
      ${heldCardHtml}
      <div class="ps-stat-card is-lead tone-${owedTone}">
        <div class="ps-stat-label">${escapeHtml(owedLabel)}</div>
        <div class="ps-stat-val">${escapeHtml(owedVal)}</div>
        ${owed > 0.01 ? owedFromSalesHtml(bookId, owed, cur) : ''}
        <div class="ps-stat-sub">${escapeHtml(owedSub)}</div>
      </div>
    </div>
    ${payoutRequestHtml}
    ${tiersHtml}
    ${paymentsHtml(true)}
  `);
}
