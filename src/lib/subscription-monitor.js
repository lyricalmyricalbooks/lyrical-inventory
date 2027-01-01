// Pure live monitoring engine for Tax Centre → Recurring Subscriptions.
//
// Evaluates connected bank charges and email receipts against subscriptions,
// links safe matches, applies verified low-risk schedule/rate updates when a
// subscription is set to `monitorMode: 'auto'`, leaves risky/large changes as
// ask-first suggestions, and records every automatic edit in a reversible log.
//
// Pure: no DOM, no TAX_CENTER, no Firestore, no network.

import { fmt, roundCents } from './money.js';
import { datedCadRate } from './sale-fx.js';
import {
  firstUnpostedCharge,
  frequencyMonths,
  localYmd,
  normalizeRecurring,
  parseYmd,
  recurringStatus,
  resumedLastInjected,
} from './recurring.js';
import {
  matchReceiptToSubscription,
  ordinalDay,
  priceChangeFrom,
} from './subscription-receipts.js';
import { bankSubscriptionMatch } from './bank-recurring.js';
import { shopWords } from './bank-match.js';
import {
  assignUnlinkedBankLines,
  buildSubscriptionSuggestions,
} from './subscription-suggestions.js';

export const LARGE_PRICE_JUMP_RATIO = 0.35;
export const SMALL_BILL_TOLERANCE = 3;
export const SUBSCRIPTION_LOG_LIMIT = 50;

const DAY_MS = 86400000;
const AUTO_LINK_LOOKBACK_DAYS = 120;
const RECENT_ADJUSTMENT_WINDOW_MS = 14 * DAY_MS;

const upper = (v, fallback = 'CAD') => String(v || fallback).toUpperCase();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function dayNumber(iso) {
  const p = parseYmd(String(iso || '').slice(0, 10));
  return p ? Date.UTC(p.y, p.m - 1, p.d) / DAY_MS : null;
}

function shiftDays(iso, days) {
  const n = dayNumber(iso);
  return n != null ? new Date((n + days) * DAY_MS).toISOString().slice(0, 10) : '';
}

function daysBetween(a, b) {
  const x = dayNumber(a);
  const y = dayNumber(b);
  return x != null && y != null ? y - x : null;
}

function nextLogId(prefix = 'sublog') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Guard against applying a wildly different charge (like full rent vs a 30%
 * share, or a one-off hardware purchase at the same vendor).
 */
export function isSafeAutoPriceDelta(scheduled, observed) {
  const sched = Number(scheduled);
  const obs = Number(observed);
  if (!Number.isFinite(sched) || !Number.isFinite(obs) || sched <= 0 || obs <= 0) return false;
  const diff = Math.abs(obs - sched);
  return diff <= SMALL_BILL_TOLERANCE || (diff / sched) <= LARGE_PRICE_JUMP_RATIO;
}

/**
 * Waiting receipt drafts that match an `auto` subscription unambiguously from a
 * previously-learned sender at the exact scheduled amount.
 */
export function findAutoAttachableSubscriptionReceipts({
  receiptDrafts = [],
  subscriptions = [],
  expenses = [],
} = {}) {
  const out = [];
  for (const draft of Array.isArray(receiptDrafts) ? receiptDrafts : []) {
    if (!draft || draft.notSubscription || draft.amountUnknown || draft._attachError || !(Number(draft.amount) > 0)) {
      continue;
    }
    const res = matchReceiptToSubscription(draft, subscriptions, expenses, { chosenId: draft.subscriptionId || '' });
    if (!res || res.ambiguous || !res.match) continue;
    const m = res.match;
    const sub = normalizeRecurring(m.sub);
    if (sub.monitorMode !== 'auto') continue;
    if (m.identity !== 'sender') continue;
    if (!m.amountMatches || m.covered || m.paused) continue;
    out.push({ draft, match: m });
  }
  return out;
}

/**
 * Plan bank-charge links for `auto` subscriptions using exclusive line
 * assignment so shared-vendor subscriptions never claim the same transaction.
 */
export function planBankSubscriptionLinks({
  subscriptions = [],
  expenses = [],
  bankData = null,
  now = new Date(),
} = {}) {
  const subs = (subscriptions || []).map(normalizeRecurring).filter(s => s && s.id);
  if (!subs.length || !Array.isArray(bankData?.lines) || !bankData.lines.length) return [];

  const assigned = assignUnlinkedBankLines(subs, bankData, expenses, now);
  const todayStr = localYmd(now);
  const cutoff = shiftDays(todayStr, -AUTO_LINK_LOOKBACK_DAYS);
  const maxDate = shiftDays(todayStr, 3);
  const taken = new Set();
  const plans = [];

  for (const sub of subs) {
    if (sub.monitorMode !== 'auto') continue;
    const lines = [...(assigned.get(sub.id) || [])]
      .filter(l => l && l.date >= cutoff && l.date <= maxDate)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const line of lines) {
      const match = bankSubscriptionMatch(line, [sub], expenses, { taken });
      if (!match || !match.sameCurrency) continue;
      if (match.identity !== 'bank' && match.identity !== 'name') continue;
      if (!isSafeAutoPriceDelta(match.amount, line.amount)) continue;
      const periodKey = `${sub.id}:${match.period}`;
      if (taken.has(periodKey)) continue;
      taken.add(periodKey);
      plans.push({
        subId: sub.id,
        bankLine: line,
        period: match.period,
        chargeDate: match.charge.date,
        posted: !!match.posted,
        expenseId: match.line?.id ?? null,
        scheduledAmount: roundCents(match.amount),
        bankAmount: roundCents(line.amount),
        shopKey: shopWords(line.description),
        identity: match.identity,
      });
    }
  }

  return plans;
}

/**
 * Truthful per-row live monitoring pill + short detail line for the
 * Recurring Subscriptions table.
 */
export function subscriptionHealthStatus(sub, ev = null, { now = new Date(), recentLogs = [] } = {}) {
  const s = normalizeRecurring(sub);
  if (s.monitorMode === 'manual') {
    return { state: 'manual', tone: 'gray', label: 'Manual', detail: 'Auto-monitoring off' };
  }

  const status = recurringStatus(s, now);
  if (status === 'paused' || status === 'ended') {
    return {
      state: status,
      tone: 'gray',
      label: status === 'paused' ? 'Paused · watching' : 'Ended · watching',
      detail: 'Watches for unexpected charges',
    };
  }

  const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now();
  const latestLog = (Array.isArray(recentLogs) ? recentLogs : [])
    .filter(l => l && !l.undone && String(l.subId) === String(s.id) && (nowMs - Number(l.at || 0)) <= RECENT_ADJUSTMENT_WINDOW_MS)
    .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))[0] || null;
  if (latestLog && !latestLog.acknowledged) {
    return {
      state: 'adjusted',
      tone: 'blue',
      label: 'Auto-adjusted',
      detail: latestLog.shortLabel || latestLog.title || 'Adjusted automatically',
    };
  }

  const observations = Array.isArray(ev?.observations) ? ev.observations : [];
  const latestObs = observations.length ? observations[observations.length - 1] : null;
  const maxFreshDays = Math.max(45, frequencyMonths(s.frequency) * 45);
  const todayStr = localYmd(now);

  if (latestObs && parseYmd(latestObs.date)) {
    const age = daysBetween(latestObs.date, todayStr);
    if (age != null && age <= maxFreshDays) {
      return {
        state: 'verified',
        tone: 'green',
        label: latestObs.source === 'bank' ? 'Live · bank' : 'Live · receipt',
        detail: `Verified ${latestObs.date}`,
      };
    }
    return {
      state: 'watching',
      tone: 'blue',
      label: s.monitorMode === 'alert' ? 'Alert only' : 'Live · watching',
      detail: `Last seen ${latestObs.date}`,
    };
  }

  const postedCount = Array.isArray(ev?.postedLines) ? ev.postedLines.length : 0;
  if (postedCount > 0 && s.monitorMode === 'auto') {
    return {
      state: 'no-signal',
      tone: 'amber',
      label: 'No signal yet',
      detail: 'No matching bank or email proof yet',
    };
  }

  return {
    state: 'watching',
    tone: 'blue',
    label: s.monitorMode === 'alert' ? 'Alert only' : 'Live · watching',
    detail: 'Waiting for first charge',
  };
}

function buildExpenseRowFromPlan(sub, plan, baseCurrency, fxRates) {
  const cur = upper(sub.currency || 'CAD');
  const baseCur = upper(baseCurrency || 'CAD');
  let fxRate = 1;
  let fxMissing = false;
  if (cur !== baseCur) {
    if (baseCur === 'CAD') {
      const fx = datedCadRate(cur, plan.chargeDate, fxRates);
      fxRate = fx.rate;
      fxMissing = !!fx.missing;
    } else {
      fxRate = 1;
      fxMissing = true;
    }
  }
  const amount = roundCents(plan.bankAmount);
  const baseAmount = fxMissing ? null : roundCents(amount * fxRate);
  return {
    id: Date.now() + Math.random(),
    desc: `${sub.desc} (Recurring)`,
    cat: sub.cat,
    currency: cur,
    amount,
    fxRate: fxMissing ? null : fxRate,
    baseAmount,
    ...(fxMissing ? { fxMissing: true } : {}),
    date: plan.chargeDate,
    ref: 'Auto-Injected',
    recurringId: sub.id,
    recurringPeriod: plan.period,
    receipt: '',
  };
}

function updateExpenseAmount(row, newAmount, baseCurrency, fxRates) {
  const cur = upper(row.currency || 'CAD');
  const baseCur = upper(baseCurrency || 'CAD');
  row.amount = roundCents(newAmount);
  if (Number(row.fxRate) > 0) {
    row.baseAmount = roundCents(row.amount * Number(row.fxRate));
    delete row.fxMissing;
  } else if (cur === baseCur) {
    row.baseAmount = row.amount;
    delete row.fxMissing;
  } else if (baseCur === 'CAD') {
    const fx = datedCadRate(cur, row.date, fxRates);
    if (!fx.missing && fx.rate > 0) {
      row.fxRate = fx.rate;
      row.baseAmount = roundCents(row.amount * fx.rate);
      delete row.fxMissing;
    } else {
      row.baseAmount = null;
      row.fxMissing = true;
    }
  } else {
    row.baseAmount = null;
    row.fxMissing = true;
  }
}

/**
 * Collapse duplicate active (non-undone) log entries sharing a fingerprint so
 * an older repeat never keeps reappearing in "Recent app adjustments".
 * Undone entries stay untouched as an audit trail.
 */
export function dedupeSubscriptionLog(entries = []) {
  const byFingerprint = new Map();
  for (const raw of Array.isArray(entries) ? entries : []) {
    if (!raw || raw.undone || !raw.fingerprint) continue;
    const fp = String(raw.fingerprint);
    const prev = byFingerprint.get(fp);
    if (!prev) {
      byFingerprint.set(fp, { ...raw });
      continue;
    }
    const keepNewer = Number(raw.at || 0) >= Number(prev.at || 0) ? { ...raw } : prev;
    keepNewer.acknowledged = Boolean(prev.acknowledged || raw.acknowledged);
    byFingerprint.set(fp, keepNewer);
  }
  const emitted = new Set();
  const out = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    if (!raw) continue;
    if (raw.undone || !raw.fingerprint) {
      out.push(raw);
      continue;
    }
    const fp = String(raw.fingerprint);
    if (emitted.has(fp)) continue;
    emitted.add(fp);
    out.push(byFingerprint.get(fp));
  }
  return out;
}

/**
 * Run one complete live monitoring pass across subscriptions, bank data, and
 * waiting receipt drafts. Never mutates inputs in place — returns updated copies
 * plus `changed` / `bankChanged` flags so failed saves can discard cleanly.
 */
export function runLiveSubscriptionPass({
  subscriptions = [],
  expenses = [],
  bankData = null,
  receiptDrafts = [],
  subscriptionLog = [],
  dismissedSeries = {},
  baseCurrency = 'CAD',
  fxRates = {},
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now();
  const nextSubs = clone(Array.isArray(subscriptions) ? subscriptions : []);
  const nextExpenses = clone(Array.isArray(expenses) ? expenses : []);
  const rawLog = clone(Array.isArray(subscriptionLog) ? subscriptionLog : []);
  const nextLog = dedupeSubscriptionLog(rawLog);
  const nextBank = bankData && typeof bankData === 'object'
    ? clone(bankData)
    : { lines: [], answers: {}, links: {}, linkTimes: {} };
  if (!nextBank.answers) nextBank.answers = {};
  if (!nextBank.links) nextBank.links = {};
  if (!nextBank.linkTimes) nextBank.linkTimes = {};

  const subById = new Map(nextSubs.filter(s => s && s.id).map(s => [String(s.id), s]));
  const hasActiveFingerprint = fp => !!fp && nextLog.some(e => e && !e.undone && String(e.fingerprint || '') === String(fp));
  const newLogs = [];
  const bankUpdates = { answers: {}, links: {}, linkTimes: {} };
  let changed = nextLog.length !== rawLog.length;
  let bankChanged = false;
  let linkedBankCount = 0;

  // Step A: Auto-link safe bank charges to their recurring period entries.
  const plans = planBankSubscriptionLinks({
    subscriptions: nextSubs,
    expenses: nextExpenses,
    bankData: nextBank,
    now,
  });

  ({ changed, bankChanged, linkedBankCount } = linkBankPayments({ baseCurrency, fxRates, nowMs, nextExpenses, nextBank, subById, hasActiveFingerprint, newLogs, bankUpdates, changed, bankChanged, linkedBankCount, plans }));

  // Step B: Run detectors with exclusive bank assignment & waiting receipt drafts.
  let sugResult = buildSubscriptionSuggestions({
    subscriptions: nextSubs,
    expenses: nextExpenses,
    bankData: nextBank,
    receiptDrafts,
    dismissedSeries,
    now,
  });

  // Step C: Apply eligible auto-adjustments for `monitorMode === 'auto'`.
  let scheduleChanged = false;
  for (const sub of nextSubs) {
    if (!sub || !sub.id) continue;
    if (normalizeRecurring(sub).monitorMode !== 'auto') continue;
    const mine = sugResult.bySubId.get(sub.id) || [];
    const ev = sugResult.evidenceBySubId.get(sub.id) || null;
    const latestObs = ev?.observations?.length ? ev.observations[ev.observations.length - 1] : null;
    if (latestObs && latestObs.date && (latestObs.date > (sub.lastVerifiedDate || '') || (latestObs.date === sub.lastVerifiedDate && latestObs.source !== sub.lastVerifiedSource))) {
      sub.lastVerifiedDate = latestObs.date;
      sub.lastVerifiedSource = latestObs.source;
      sub.lastVerifiedAt = nowMs;
      changed = true;
    }

    ({ changed, scheduleChanged } = applySuggestions({ now, nowMs, newLogs, changed, scheduleChanged, sub, mine }));
  }

  // Step D: Prepend new logs, deduplicated and capped to SUBSCRIPTION_LOG_LIMIT.
  const combinedLogs = dedupeSubscriptionLog(
    newLogs.length ? [...newLogs, ...nextLog] : nextLog,
  ).slice(0, SUBSCRIPTION_LOG_LIMIT);

  // Step E: Recompute suggestions and row health after adjustments.
  if (scheduleChanged) {
    sugResult = buildSubscriptionSuggestions({
      subscriptions: nextSubs,
      expenses: nextExpenses,
      bankData: nextBank,
      receiptDrafts,
      dismissedSeries,
      now,
    });
  }

  const healthBySubId = new Map();
  for (const sub of nextSubs) {
    if (!sub || !sub.id) continue;
    const ev = sugResult.evidenceBySubId.get(sub.id) || null;
    healthBySubId.set(sub.id, subscriptionHealthStatus(sub, ev, { now, recentLogs: combinedLogs }));
  }

  return {
    changed,
    bankChanged,
    subscriptions: nextSubs,
    expenses: nextExpenses,
    bankUpdates,
    subscriptionLog: combinedLogs,
    newLogs,
    pendingSuggestions: sugResult.suggestions,
    bySubId: sugResult.bySubId,
    evidenceBySubId: sugResult.evidenceBySubId,
    healthBySubId,
    bankCoverageDate: sugResult.bankCoverageDate,
    linkedBankCount,
  };
}

/** Each bank payment goes onto the subscription it paid for. */
function linkBankPayments({ baseCurrency, fxRates, nowMs, nextExpenses, nextBank, subById, hasActiveFingerprint, newLogs, bankUpdates, changed, bankChanged, linkedBankCount, plans }) {
  for (const plan of plans) {
    const sub = subById.get(String(plan.subId));
    if (!sub || normalizeRecurring(sub).monitorMode !== 'auto') continue;
    const lineId = String(plan.bankLine?.id || '');
    if (!lineId) continue;
    const chargeFp = `charge:${plan.period}:${lineId}`;
    if (sub.suggestionDismissals?.[chargeFp]) continue;

    let row = plan.posted
      ? nextExpenses.find(e => e && String(e.id) === String(plan.expenseId))
      : null;
    if (row && row.bankLine) continue;

    let createdExpenseId = '';
    const prevLastInjected = sub.lastInjected || '';
    const prevAmount = row ? Number(row.amount) || 0 : plan.scheduledAmount;
    const prevBaseAmount = row ? row.baseAmount ?? null : null;
    const prevFxMissing = row ? !!row.fxMissing : false;
    const amountMoved = Math.abs(prevAmount - plan.bankAmount) >= 0.005;

    if (!row) {
      const nextUnposted = firstUnpostedCharge(sub);
      if (!nextUnposted || nextUnposted.monthKey !== plan.period) continue;
      row = buildExpenseRowFromPlan(sub, plan, baseCurrency, fxRates);
      // Reserve unique id against existing ledger rows.
      while (nextExpenses.some(e => e && String(e.id) === String(row.id))) row.id += 1;
      nextExpenses.unshift(row);
      sub.lastInjected = plan.period;
      createdExpenseId = String(row.id);
    } else if (amountMoved) {
      if (row.bankAmountBefore == null) row.bankAmountBefore = Number(row.amount);
      updateExpenseAmount(row, plan.bankAmount, baseCurrency, fxRates);
    }

    row.bankLine = lineId;
    row.bankDate = plan.bankLine.date;
    row.bankAmount = plan.bankAmount;
    if (!sub.bankMatch && plan.shopKey && Math.abs(prevAmount - plan.bankAmount) <= Math.max(3, prevAmount * 0.15)) {
      sub.bankMatch = plan.shopKey;
    }

    nextBank.answers[lineId] = { as: 'subscription', subId: String(sub.id), by: 'monitor', at: nowMs };
    nextBank.links[lineId] = String(row.id);
    nextBank.linkTimes[lineId] = nowMs;
    bankUpdates.answers[lineId] = nextBank.answers[lineId];
    bankUpdates.links[lineId] = nextBank.links[lineId];
    bankUpdates.linkTimes[lineId] = nowMs;

    changed = true;
    bankChanged = true;
    linkedBankCount++;

    if (amountMoved && !hasActiveFingerprint(chargeFp)) {
      const cur = upper(sub.currency || 'CAD');
      const entry = {
        id: nextLogId(),
        at: nowMs,
        subId: String(sub.id),
        subName: sub.desc || 'Subscription',
        kind: 'charge-amount',
        shortLabel: `${fmt(plan.bankAmount, cur)} for ${plan.period}`,
        title: `${sub.desc || 'Subscription'} ${plan.period} adjusted to ${fmt(plan.bankAmount, cur)}`,
        detail: `Matched bank charge from ${plan.bankLine.date} (was ${fmt(prevAmount, cur)}).`,
        fingerprint: `charge:${plan.period}:${lineId}`,
        before: {
          expenseId: String(row.id),
          createdExpenseId,
          prevLastInjected,
          prevAmount,
          prevBaseAmount,
          prevFxMissing,
          bankLineId: lineId,
          linkedByMonitor: true,
        },
        undone: false,
        acknowledged: false,
      };
      newLogs.push(entry);
    }
  }
  return { changed, bankChanged, linkedBankCount };
}

/** Makes the changes that are certain, and keeps the rest as suggestions. */
function applySuggestions({ now, nowMs, newLogs, changed, scheduleChanged, sub, mine }) {
  for (const sug of mine) {
    if (sug.kind === 'resume') {
      const wasPaused = !!sub.paused;
      const prevEndDate = sub.endDate || '';
      const prevLastInjected = sub.lastInjected || '';
      sub.paused = false;
      sub.endDate = '';
      if (wasPaused) sub.lastInjected = resumedLastInjected(sub, now);
      sub.lastAutoAdjustedAt = nowMs;
      changed = true;
      scheduleChanged = true;
      newLogs.push({
        id: nextLogId(),
        at: nowMs,
        subId: String(sub.id),
        subName: sub.desc || 'Subscription',
        kind: 'resume',
        shortLabel: 'Resumed after charge',
        title: `${sub.desc || 'Subscription'} resumed automatically`,
        detail: sug.detail,
        fingerprint: sug.fingerprint,
        before: { paused: wasPaused, endDate: prevEndDate, lastInjected: prevLastInjected },
        undone: false,
        acknowledged: false,
      });
      continue;
    }

    if (sug.kind === 'price-change' || sug.kind === 'price-drift') {
      const { oldAmount, newAmount, effectiveFrom, note } = sug.payload || {};
      if (!isSafeAutoPriceDelta(oldAmount, newAmount)) continue;
      const patch = priceChangeFrom(sub, effectiveFrom, newAmount);
      if (!patch) continue;
      const prevAmount = sub.amount;
      const prevRateChanges = clone(sub.rateChanges || []);
      if (patch.rateChanges && note) {
        patch.rateChanges = patch.rateChanges.map(r => (
          r.effectiveFrom === effectiveFrom ? { ...r, note: `Auto-adjusted (${note.toLowerCase()})` } : r
        ));
      }
      Object.assign(sub, patch);
      sub.lastAutoAdjustedAt = nowMs;
      changed = true;
      scheduleChanged = true;
      const cur = upper(sub.currency || 'CAD');
      newLogs.push({
        id: nextLogId(),
        at: nowMs,
        subId: String(sub.id),
        subName: sub.desc || 'Subscription',
        kind: sug.kind,
        shortLabel: `Now ${fmt(newAmount, cur)}`,
        title: `${sub.desc || 'Subscription'} price adjusted to ${fmt(newAmount, cur)}`,
        detail: `${sug.detail} Effective ${effectiveFrom}.`,
        fingerprint: sug.fingerprint,
        before: { amount: prevAmount, rateChanges: prevRateChanges },
        undone: false,
        acknowledged: false,
      });
      continue;
    }

    if (sug.kind === 'day-shift' && sug.payload?.canAutoApply && Array.isArray(sug.payload.rateChanges)) {
      const prevRateChanges = clone(sub.rateChanges || []);
      const prevDayHintDismissed = sub.dayHintDismissed;
      sub.rateChanges = clone(sug.payload.rateChanges);
      sub.lastAutoAdjustedAt = nowMs;
      changed = true;
      scheduleChanged = true;
      newLogs.push({
        id: nextLogId(),
        at: nowMs,
        subId: String(sub.id),
        subName: sub.desc || 'Subscription',
        kind: 'day-shift',
        shortLabel: `Moved to ${ordinalDay(sug.payload.day)}`,
        title: `${sub.desc || 'Subscription'} billing day moved to ${ordinalDay(sug.payload.day)}`,
        detail: `${sug.detail} Applies from ${sug.payload.nextDate}.`,
        fingerprint: sug.fingerprint,
        before: { rateChanges: prevRateChanges, dayHintDismissed: prevDayHintDismissed, day: sug.payload.day },
        undone: false,
        acknowledged: false,
      });
    }
  }
  return { changed, scheduleChanged };
}

/**
 * Reverse an automatic adjustment recorded in `TAX_CENTER.subscriptionLog`
 * and record a dismissal fingerprint so the monitor doesn't re-apply it.
 *
 * @param {{entryId?: string, subscriptions?: any[], expenses?: any[], subscriptionLog?: any[], baseCurrency?: string,
 *   fxRates?: Record<string, number>, now?: Date}} [ask]
 */
export function undoSubscriptionLogEntry({
  entryId,
  subscriptions = [],
  expenses = [],
  subscriptionLog = [],
  baseCurrency = 'CAD',
  fxRates = {},
  now = new Date(),
} = {}) {
  const nextSubs = clone(Array.isArray(subscriptions) ? subscriptions : []);
  const nextExpenses = clone(Array.isArray(expenses) ? expenses : []);
  const nextLog = clone(Array.isArray(subscriptionLog) ? subscriptionLog : []);
  const idx = nextLog.findIndex(e => e && String(e.id) === String(entryId));
  if (idx < 0 || nextLog[idx].undone) return { ok: false };

  const entry = nextLog[idx];
  const sub = nextSubs.find(s => s && String(s.id) === String(entry.subId));
  const before = entry.before || {};
  const bankReleaseIds = [];
  const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now();

  if (entry.kind === 'price-change' || entry.kind === 'price-drift') {
    if (sub) {
      sub.amount = before.amount;
      sub.rateChanges = Array.isArray(before.rateChanges) ? before.rateChanges : [];
    }
  } else if (entry.kind === 'day-shift') {
    if (sub) {
      sub.rateChanges = Array.isArray(before.rateChanges) ? before.rateChanges : [];
      if (before.day) sub.dayHintDismissed = Number(before.day);
    }
  } else if (entry.kind === 'resume') {
    if (sub) {
      sub.paused = !!before.paused;
      sub.endDate = before.endDate || '';
      sub.lastInjected = before.lastInjected || '';
    }
  } else if (entry.kind === 'charge-amount') {
    if (before.createdExpenseId) {
      const remAt = nextExpenses.findIndex(e => e && String(e.id) === String(before.createdExpenseId));
      if (remAt >= 0) nextExpenses.splice(remAt, 1);
      if (sub) sub.lastInjected = before.prevLastInjected || '';
    } else if (before.expenseId) {
      const exp = nextExpenses.find(e => e && String(e.id) === String(before.expenseId));
      if (exp) {
        updateExpenseAmount(exp, before.prevAmount, baseCurrency, fxRates);
        if (before.prevBaseAmount !== undefined) exp.baseAmount = before.prevBaseAmount;
        if (!before.prevFxMissing) delete exp.fxMissing;
        delete exp.bankAmountBefore;
        if (before.linkedByMonitor) {
          delete exp.bankLine;
          delete exp.bankDate;
          delete exp.bankAmount;
        }
      }
    }
    if (before.bankLineId) bankReleaseIds.push(String(before.bankLineId));
  }

  if (sub && entry.fingerprint) {
    if (!sub.suggestionDismissals || typeof sub.suggestionDismissals !== 'object' || Array.isArray(sub.suggestionDismissals)) {
      sub.suggestionDismissals = {};
    }
    sub.suggestionDismissals[entry.fingerprint] = nowMs;
  }

  entry.undone = true;
  entry.undoneAt = nowMs;
  entry.acknowledged = true;

  return {
    ok: true,
    entry,
    subscriptions: nextSubs,
    expenses: nextExpenses,
    subscriptionLog: nextLog,
    bankReleaseIds,
  };
}
