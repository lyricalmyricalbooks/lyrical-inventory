// The payments an author was sent and the ones they asked for, as a list.
import { isAuthor } from '../core/session.js';
import { BOOKS, states } from '../core/store.js';
import { on } from '../lib/actions.js';
import { artistSettlementIssues } from '../lib/artist-settlement.js';
import { localDay } from '../lib/calendar-day.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { payoutNetted, payoutRequestCovered } from '../lib/earnings.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, fmtD, normalizeCurrencyCode, paymentSummary } from '../lib/money.js';
import { settlementPayoutSummary } from '../lib/settle-up-view.js';
import { calculateArtistEarnings } from './profit-settings.js';

// Bring every request's `settled` flag in line with what has actually been paid.
// Both directions matter: deleting or reducing a payout has to re-open a request
// it used to cover, or the attention signal would stay silent about money that
// is owed again. Returns true when anything changed.
//
// Nothing wrote this flag before, so the `!r.settled` filters in
// attention-signals.js and activity-feed.js kept every request alive forever —
// a request stayed a blocking alert long after it was paid in full.
export function settlePayoutRequests(bookId) {
  const s = states[bookId];
  const stats = calculateArtistEarnings(bookId);
  if (!s || !stats || !Array.isArray(s.payoutRequests)) return false;

  let changed = false;
  for (const r of s.payoutRequests) {
    const covered = payoutRequestCovered(r, stats);
    if (covered && !r.settled) {
      r.settled = true;
      r.settledAt = new Date().toISOString();
      changed = true;
    } else if (!covered && r.settled) {
      r.settled = false;
      delete r.settledAt;
      changed = true;
    }
  }
  return changed;
}

// The most recent payout request that hasn't been covered by payouts since.
// Reads the live figures as well as the stored flag so the panel is right the
// moment a payout is recorded, without waiting on a save to land.
export function pendingPayoutRequest(state, stats) {
  const reqs = (state && state.payoutRequests) || [];
  if (!reqs.length) return null;
  // ⚡ Bolt Optimization: Use O(N) imperative loop instead of O(N log N) slice().sort()[0] to find the latest request
  let latest = reqs[0];
  for (let i = 1; i < reqs.length; i++) {
    if ((reqs[i].requestedAt || '') > (latest.requestedAt || '')) {
      latest = reqs[i];
    }
  }
  if (!latest || latest.settled) return null;
  return payoutRequestCovered(latest, stats) ? null : latest;
}

// Artist-facing call to action: surfaces the share of profit that's actually
// available to them right now and lets them ask for it in one click, instead
// of having to email the publisher out of band. Publishers see the same figure
// framed as an outstanding obligation, plus any request the artist has sent.
export function getPayoutRequestHtml(bookId, stats, cur, owed) {
  if (!(owed > 0.01)) return '';
  const safeBookId = escapeHtml(String(bookId));
  const authorView = isAuthor();
  const pending = pendingPayoutRequest(states[bookId], stats);

  if (!authorView) {
    // Publisher side: only worth adding a row when the artist has asked.
    if (!pending) return '';
    return `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;
        background:var(--os-inset);
        border-radius:var(--os-r-field); padding:12px 14px; margin-bottom:1.25rem;">
        <div>
          <div style="font-weight:600; color:var(--os-second); font-size:14px;">The artist requested a payout of ${escapeHtml(fmt(pending.amount, cur))}</div>
          <div style="font-size:12.5px; color:var(--os-muted); margin-top:2px;">Requested ${escapeHtml(pending.requestedAt ? localDay(pending.requestedAt) : '—')} · ${escapeHtml(fmt(owed, cur))} currently owed</div>
        </div>
        <button class="btn gold" ${on.click('toggleArtistPayoutForm', String(bookId))}>Record payout</button>
      </div>`;
  }

  const pendingHtml = pending ? `
        <div style="font-size:12.5px; color:var(--os-muted); margin-top:6px;">
          ✓ You requested ${escapeHtml(fmt(pending.amount, cur))} on ${escapeHtml(pending.requestedAt ? localDay(pending.requestedAt) : '—')} — the publisher has been notified.
        </div>` : '';

  return `
    <div style="background:var(--os-inset);
      border-radius:var(--os-r-field); padding:14px 16px; margin-bottom:1.25rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap;">
        <div>
          <div class="hs-label" style="color:var(--os-muted);">Available to request</div>
          <div class="hs-val" style="color:var(--os-ink); font-size:24px; font-weight:700;">${escapeHtml(fmt(owed, cur))}</div>
          <div style="font-size:12.5px; color:var(--os-muted); margin-top:2px;">your share of profit, not yet paid out</div>
        </div>
        <button class="btn gold" id="request-payout-btn-${safeBookId}" style="padding:10px 18px; font-size:13px;"
          ${on.click('requestArtistPayout', String(bookId))}>${pending ? 'Send reminder' : 'Request payout'}</button>
      </div>
      ${pendingHtml}
    </div>`;
}

export function getPayoutHistoryHtml(stats, bookId, cur) {
  const safeBookId = escapeHtml(String(bookId));
  const payouts = stats.payouts || [];
  const issues = artistSettlementIssues(states[bookId] || {});

  // ⚡ Bolt Optimization: Replace chained .filter().map().join() with a single imperative loop to prevent intermediate array allocations
  let undone = '';
  const _artistPayouts = states[bookId]?.artistPayouts;
  if (_artistPayouts) {
    for (const p of _artistPayouts) {
      if (p.voided && p.settlement) {
        undone += `<div class="ps-payout-row"><span class="ps-payout-row-main"><strong>Undone author settlement</strong><span class="ps-payout-row-meta">${escapeHtml(fmtD(p.date))} · Original amount ${escapeHtml(fmt(p.settlement.balance.amount, p.settlement.cur))} · balances recalculated</span></span></div>`;
      }
    }
  }

  if (!payouts.length) {
    return `<div class="empty-state sys-empty ps-payout-empty">
      <div class="e-icon" aria-hidden="true">💸</div>
      <strong>No payouts recorded yet</strong>
      <span>${isAuthor() ? 'Every payment your publisher sends you lands here' : 'Every payment you send the artist belongs here'} — it is what the balance above is measured against.</span>
    </div>${undone}`;
  }

  const book = BOOKS[bookId];

  // ⚡ Bolt Optimization: Use string comparison instead of localeCompare for sorting ISO "YYYY-MM-DD" dates
  const rows = payouts.slice().sort((a, b) => { const dA = a.date || ''; const dB = b.date || ''; return dA > dB ? -1 : (dA < dB ? 1 : 0); }).map(p => {
    if (p.settlement) {
      const balance = p.settlement.balance;
      const pid = escapeHtml(String(p.id));
      // The payout this settlement made to the artist — the same figure the
      // list's total adds — with the cash that actually moved as the detail.
      const credit = parseFloat(p.amount) || 0;
      const summary = settlementPayoutSummary(balance, credit, n => fmt(n, cur), { author: isAuthor() });
      return `<div class="ps-payout-form">
        ${issues.has(p.id) ? '<p class="ps-payout-preview is-warn">Needs review: this settlement overlaps another payment, or a sale or expense it covered changed. Check the actual payments and undo the incorrect record.</p>' : ''}
        <div class="ps-payout-row">
          <span class="ps-payout-row-main"><strong>${escapeHtml(summary.title)}</strong><span class="ps-payout-row-meta">${escapeHtml(fmtD(p.date))}${p.method ? ' · ' + escapeHtml(p.method) : ''}</span></span>
          <span class="ps-payout-row-amt">${credit < 0 ? '−' : ''}${escapeHtml(fmt(Math.abs(credit), cur))}</span>
        </div>
        <p class="ps-payout-preview">${escapeHtml(summary.detail)} ${p.notes ? escapeHtml(p.notes) : ''}</p>
        <div class="ps-payout-actions">
          <button class="btn sys-target" ${on.click('copyArtistSettlement', String(bookId), String(p.id))}>Copy explanation</button>
          ${!isAuthor() ? `<button class="btn tx sys-target" ${on.click('undoRecordedArtistSettlement', String(bookId), String(p.id))}>Undo settlement</button>` : ''}
        </div>
        <details><summary>View settlement explanation</summary>
          <label for="artist-settlement-receipt-${safeBookId}-${pid}">Recorded explanation for the author</label>
          <textarea id="artist-settlement-receipt-${safeBookId}-${pid}" rows="12" readonly>${escapeHtml(p.settlement.statement)}</textarea>
        </details>
      </div>`;
    }
    // ⚡ Bolt Optimization: Use shared escapeHtml to prevent GC pressure from inline object creation during replace operations
    // A payout handed over in another currency carries the same `payment` meta a
    // foreign sale does, so the row can show the cash that actually moved
    // ("Paid USD 50.00 @ 1.3640 → CA$68.20") beside the book-currency figure the
    // balance is measured in. A same-currency payout would only restate the
    // amount already shown, so it gets no note at all.
    const netted = payoutNetted(p);
    const isFxPayout = p.payment
      && normalizeCurrencyCode(p.payment.currency, '') !== normalizeCurrencyCode(p.cur, bookCurrencyCode(book));
    const fxNote = isFxPayout ? paymentSummary(p.payment, book, p) : '';
    const meta = [
      p.method ? escapeHtml(p.method) : '',
      p.notes ? escapeHtml(p.notes) : '',
      fxNote ? escapeHtml(fxNote) : '',
      netted > 0.005 ? `netted ${escapeHtml(fmt(netted, cur))} owed to you` : '',
      p.editedAt ? 'edited' : '',
    ].filter(Boolean).join(' · ');
    return `
        <div class="ps-payout-row">
          <span class="ps-payout-row-main">
            <span class="ps-payout-row-amt">${escapeHtml(fmt(parseFloat(p.amount) || 0, cur))}</span>
            <span class="ps-payout-row-meta">${escapeHtml(fmtD(p.date) ?? '—')}${meta ? ' · ' + meta : ''}</span>
          </span>
          <span class="ps-payout-row-actions">
            <button class="btn tx sm sys-target ps-payout-edit"
              ${on.click('editArtistPayout', String(bookId), String(p.id))} title="Edit this payout" aria-label="Edit payout">✎</button>
            <button class="btn tx sm sys-target ps-payout-del"
              ${on.click('deleteArtistPayout', String(bookId), String(p.id))} title="Delete this payout" aria-label="Delete payout">✕</button>
          </span>
        </div>`;
  }).join('');

  // The running total is the same figure as the "Paid to artist" card above, so
  // the list can be reconciled against it without adding the rows up by hand.
  return `${rows}${undone}
        <div class="ps-payout-total">
          <span>${payouts.length} payout${payouts.length === 1 ? '' : 's'}</span>
          <span class="ps-payout-total-val">${escapeHtml(fmt(stats.totalPaidToArtist ?? 0, cur))}</span>
        </div>`;
}
