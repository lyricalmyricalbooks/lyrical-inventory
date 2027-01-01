// The sales of a book for its overview: by channel, and what counts as earned.
import { on } from '../lib/actions.js';
import { chanLabel, channelColor } from '../lib/channel-colors.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, transferAmount } from '../lib/money.js';

// ── DASHBOARD (per book)
// Gross of direct-to-artist sales the artist has collected but not yet forwarded.
export function heldGrossOf(s) {
  return (s.artistTransfers || []).reduce((sum, t) => sum + (transferAmount(t) || 0), 0);
}

// The book's per-channel rollup with the gross still held by the artist folded back
// into each channel's revenue (direct-to-artist sales bump txns/units but not revenue
// until forwarded). Its channel revenues sum to recognizedRevenueOf(s), so the
// "Sales by channel" total agrees with the Revenue KPI.
export function chStatsWithHeld(s) {
  const out = {};
  for (const [chan, cs] of Object.entries(s.chStats || {})) out[chan] = { ...cs };
  (s.artistTransfers || []).forEach(t => {
    const amt = transferAmount(t) || 0;
    if (!amt) return;
    const row = out[t.chan] = out[t.chan] || { txns: 0, units: 0, revenue: 0 };
    row.revenue = (row.revenue || 0) + amt;
  });
  return out;
}
// Revenue recognized for a book: cash collected plus the gross still held by the
// artist. A sale is complete the moment it happens, so its full value is recognized
// immediately and the held cash is treated as a receivable — NOT as deferred revenue.
// This keeps headline revenue consistent with the units-sold, tier, earnings, and
// Financial Center figures (all of which already count completed sales), while the
// collected-vs-held split shows the publisher's actual cash position.
// Cleared at the start of every renderAll() so the cache is per-render-cycle
// and can never return a value stale from a previous state mutation.
export let _revMemo = new Map();

export function recognizedRevenueOf(s) {
  if (_revMemo.has(s)) return _revMemo.get(s);
  const v = (s.revenue || 0) + heldGrossOf(s);
  _revMemo.set(s, v);
  return v;
}

// ── DASHBOARD (per book)

/* ─── DASHBOARD — SALES BY CHANNEL ────────────────────────────────────────
   The table answers "where is the money coming from?". Until now it listed
   channels in whichever order they were first used, with no total under the
   columns and no sense of proportion, so the answer had to be worked out by
   hand on every visit. These three helpers add the missing half: order, a
   share bar scaled to the leading channel, and a footer that sums the columns
   it sits under. The `chStats` rollup itself is untouched. */

/** One channel row: name, its numbers, and a bar scaled against the leader. */
export function channelMixRowHtml(row, cur) {
  const label = chanLabel(row.chan ?? '');
  const col = channelColor(row.chan ?? '');
  const share = Number.isFinite(row.share) ? row.share : 0;
  const barPct = Number.isFinite(row.barPct) ? row.barPct : 0;
  // A channel that moved copies without earning (gratuities, comps) reads as a
  // dash rather than "0%", which would look like an underperforming sale.
  const shareText = (row.revenue ?? 0) > 0 ? `${share.toFixed(0)}%` : '—';
  return `<tr>
    <td style="font-weight:600;"><span class="ch-mix-chan"><span class="ch-mix-dot" style="background:${col};"></span>${escapeHtml(label)}</span></td>
    <td class="r">${row.txns ?? 0}</td>
    <td class="r">${row.units ?? 0}</td>
    <td class="r">${fmt(row.revenue ?? 0, cur)}</td>
    <td class="ch-mix-share-cell">
      <div class="ch-mix-share" title="${escapeHtml(label)} is ${shareText} of this book's revenue">
        <div class="ch-mix-track" role="img" aria-label="${escapeHtml(label)}: ${shareText} of revenue"><div class="ch-mix-fill" style="width:${barPct.toFixed(1)}%;background:${col};"></div></div>
        <span class="ch-mix-pct mono-num">${shareText}</span>
      </div>
    </td>
  </tr>`;
}

/** The footer that totals the columns it sits under, and names the leader. */
export function channelMixFootHtml(totals, cur) {
  if (!totals || !totals.channels) return '';
  const leaderNote = totals.leader
    ? `${escapeHtml(chanLabel(totals.leader))} leads with ${totals.leaderShare.toFixed(0)}% of revenue`
    : 'no channel has earned yet';
  const chanCount = totals.earningChannels === totals.channels
    ? `${totals.channels} channel${totals.channels === 1 ? '' : 's'}`
    : `${totals.earningChannels} of ${totals.channels} channels earning`;
  return `<tr class="ledger-total-row">
    <td class="ledger-total-label">All channels<span class="ledger-total-sub">${chanCount} · ${leaderNote}</span></td>
    <td class="r mono-num">${totals.txns ?? 0}</td>
    <td class="r mono-num">${totals.units ?? 0}</td>
    <td class="r mono-num ledger-total-val is-neutral">${fmt(totals.revenue ?? 0, cur)}</td>
    <td class="ch-mix-share-cell"></td>
  </tr>`;
}

/** No sales on record yet — an onboarding moment, not a dead table. */
export function channelMixEmptyHtml() {
  return `<div class="empty-state sys-empty">
    <div class="e-icon" aria-hidden="true">📊</div>
    <strong>No sales on this book yet</strong>
    <span>Once orders start landing, this is where you will see which channel is actually carrying the book — the shop, the fairs, or the stores that stock it.</span>
    <div class="sys-empty-actions">
      <button class="btn gold lg" ${on.click('switchTab', 'manual')}>+ Record a sale</button>
      <button class="btn lg" ${on.click('switchTab', 'consignment')}>Send stock to a store</button>
    </div>
  </div>`;
}
