// Subscription intelligence: suggests price updates, pauses/stops,
// zombie-charge resumes, schedule adjustments, and untracked recurring bills
// from Bank Check statements, bank-linked ledger rows, and email receipts.
//
// Pure: no DOM, no TAX_CENTER, no Firestore, no network.

import { fmt, roundCents } from './money.js';
import {
  amountOnDate,
  chargesBetween,
  currentAmount,
  firstUnpostedCharge,
  frequencyLabel,
  frequencyMonths,
  lastPostedChargeDate,
  laterChargeDayChange,
  localYmd,
  nextRateChange,
  nextRecurringDate,
  normalizeRecurring,
  parseYmd,
  recurringStatus,
} from './recurring.js';
import {
  bankIdentity,
  cadenceWord,
  closeAmount,
  repeatSeries,
} from './bank-recurring.js';
import {
  hasReceiptProof,
  matchReceiptToSubscription,
  ordinalDay,
  receiptIdentity,
  receiptWindowDays,
  subscriptionLines,
} from './subscription-receipts.js';
import { shopWords } from './bank-match.js';
import { answerOf, bankSaysTransfer, transferPairs } from './bank-sort.js';
import { bankCopies } from './bank-ledger.js';

const CADENCE_DAYS = {
  monthly: 30,
  quarterly: 91,
  semiannual: 182,
  annual: 365,
};

const CADENCE_WINDOWS = [
  { id: 'monthly', min: 25, max: 36 },
  { id: 'quarterly', min: 83, max: 98 },
  { id: 'semiannual', min: 173, max: 192 },
  { id: 'annual', min: 350, max: 380 },
];

const PRIORITY_RANK = {
  resume: 1,
  stop: 2,
  'price-change': 3,
  'price-drift': 4,
  cadence: 5,
  'day-shift': 6,
  'new-subscription': 7,
};

const IDENTITY_SCORE = { bank: 3, name: 2, similar: 1 };

const upper = (v, fallback = 'CAD') => String(v || fallback).toUpperCase();

function dayNumber(iso) {
  const p = parseYmd(String(iso || '').slice(0, 10));
  return p ? Date.UTC(p.y, p.m - 1, p.d) / 86400000 : null;
}

function daysBetween(a, b) {
  const x = dayNumber(a);
  const y = dayNumber(b);
  return x != null && y != null ? y - x : null;
}

function shiftDays(iso, days) {
  const n = dayNumber(iso);
  return n != null ? new Date((n + days) * 86400000).toISOString().slice(0, 10) : '';
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function indexBankCoverage(bankData) {
  const lines = Array.isArray(bankData?.lines) ? bankData.lines : [];
  let globalLatest = '';
  const byAccount = new Map();
  for (const line of lines) {
    if (!line || !parseYmd(line.date)) continue;
    if (!globalLatest || line.date > globalLatest) globalLatest = line.date;
    const key = String(line.accountId || line.source || '');
    if (key) {
      const prev = byAccount.get(key) || '';
      if (!prev || line.date > prev) byAccount.set(key, line.date);
    }
  }
  return { lines, globalLatest, byAccount };
}

function cyclicDayDistance(dateA, dateB) {
  const dA = parseYmd(dateA)?.d;
  const dB = parseYmd(dateB)?.d;
  if (!dA || !dB) return 15;
  const raw = Math.abs(dA - dB);
  return Math.min(raw, Math.max(0, 30 - raw));
}

/**
 * Exclusively assign each unlinked bank line to the single best matching
 * subscription (avoiding cross-contamination when multiple bills share the same
 * vendor, such as Internet vs. Phone Bill from Freedom Mobile).
 */
export function assignUnlinkedBankLines(subscriptions = [], bankData = null, expenses = [], now = new Date()) {
  const subs = (subscriptions || []).map(normalizeRecurring).filter(s => s && s.id);
  const bySubId = new Map(subs.map(s => [s.id, []]));
  const lines = Array.isArray(bankData?.lines) ? bankData.lines : [];
  if (!subs.length || !lines.length) return bySubId;

  const linkedLineIds = new Set(
    (expenses || []).map(e => (e && e.bankLine ? String(e.bankLine) : '')).filter(Boolean)
  );
  const answers = bankData?.answers || {};
  const links = bankData?.links || {};
  const copies = bankCopies(lines, { answers, links });
  const activeExpenseIds = new Set(
    (expenses || []).filter(e => e && !e.deleted && !e.voided).map(e => String(e.id))
  );

  for (const line of lines) {
    if (!line || !(line.amount > 0) || !parseYmd(line.date)) continue;
    const lineId = String(line.id || '');
    if (lineId && (linkedLineIds.has(lineId) || copies.has(line.id))) continue;
    const ans = answerOf(answers, line.id);
    const link = links[line.id];
    if (['personal', 'transfer', 'cash', 'author', 'none', 'business', 'split', 'multi_split', 'review'].includes(ans)) continue;
    if (link === 'none' || link === 'nomatch' || (link && activeExpenseIds.has(String(link)))) continue;

    const lineCur = upper(line.currency || 'CAD');
    const scored = [];
    for (const sub of subs) {
      const identity = bankIdentity(line, sub);
      if (!identity) continue;
      const scheduled = amountOnDate(sub, line.date) || currentAmount(sub, now);
      if (identity === 'similar' && !closeAmount(line.amount, scheduled)) continue;
      const sameCurrency = upper(sub.currency) === lineCur;
      const amtDiffRatio = scheduled > 0 ? Math.abs(line.amount - scheduled) / scheduled : 1;
      const schedDate = firstUnpostedCharge(sub)?.date || sub.startDate;
      const dayDiff = cyclicDayDistance(line.date, schedDate);
      scored.push({
        sub,
        identity,
        idRank: IDENTITY_SCORE[identity] || 0,
        sameCurrency: sameCurrency ? 1 : 0,
        amtDiffRatio,
        dayDiff,
      });
    }
    if (!scored.length) continue;

    scored.sort((a, b) =>
      (b.sameCurrency - a.sameCurrency)
      || (b.idRank - a.idRank)
      || (a.amtDiffRatio - b.amtDiffRatio)
      || (a.dayDiff - b.dayDiff)
    );

    if (scored.length >= 2) {
      const [first, second] = scored;
      const firstVendor = shopWords(first.sub.vendor || first.sub.desc);
      const secondVendor = shopWords(second.sub.vendor || second.sub.desc);
      const sameVendor = !!firstVendor && firstVendor === secondVendor;
      const tied = sameVendor
        && first.sameCurrency === second.sameCurrency
        && first.idRank === second.idRank
        && Math.abs(first.amtDiffRatio - second.amtDiffRatio) <= 0.02
        && Math.abs(first.dayDiff - second.dayDiff) <= 2;
      if (tied) continue;
    }

    bySubId.get(scored[0].sub.id).push(line);
  }

  return bySubId;
}

/**
 * Gather deduplicated, chronological payment observations for one subscription
 * from linked ledger rows, raw Bank Check lines, attached email receipts, and
 * optionally waiting email receipt drafts.
 */
export function collectSubscriptionEvidence(sub, {
  expenses = [],
  bankData = null,
  receiptDrafts = [],
  now = new Date(),
  coverage = null,
  assignedBankLines = null,
} = {}) {
  const s = normalizeRecurring(sub);
  const postedLines = subscriptionLines(s, expenses);
  const cov = coverage || indexBankCoverage(bankData);
  const seenLineIds = new Set();
  const byPeriod = new Map();

  for (const e of postedLines) {
    if (!e) continue;
    const period = e.recurringPeriod || String(e.date || '').slice(0, 7);
    if (!period) continue;
    if (e.bankLine && parseYmd(e.bankDate) && Number(e.bankAmount) > 0) {
      seenLineIds.add(String(e.bankLine));
      byPeriod.set(period, {
        date: e.bankDate,
        amount: Number(e.bankAmount),
        currency: upper(e.currency || s.currency),
        source: 'bank',
        period,
        lineId: String(e.bankLine),
        expenseId: e.id ? String(e.id) : '',
        identity: 'bank',
        accountKey: '',
      });
    } else if (parseYmd(e.receiptDate) && !byPeriod.has(period)) {
      const receiptAmt = Number(e.receiptAmount);
      byPeriod.set(period, {
        date: e.receiptDate,
        amount: Number.isFinite(receiptAmt) && receiptAmt > 0 ? receiptAmt : 0,
        currency: upper(e.receiptCurrency || e.currency || s.currency),
        source: 'receipt',
        period,
        expenseId: e.id ? String(e.id) : '',
        identity: 'receipt',
        accountKey: '',
      });
    }
  }

  const answers = bankData?.answers || {};
  const links = bankData?.links || {};
  const scheduledNow = currentAmount(s, now);
  const lineAccountMap = new Map();
  for (const line of cov.lines) {
    if (line && line.id != null) {
      lineAccountMap.set(String(line.id), String(line.accountId || line.source || ''));
    }
  }
  for (const obs of byPeriod.values()) {
    if (obs.lineId && lineAccountMap.has(obs.lineId)) {
      obs.accountKey = lineAccountMap.get(obs.lineId);
    }
  }

  const covCopies = bankCopies(cov.lines, { answers, links });
  const bankPool = Array.isArray(assignedBankLines) ? assignedBankLines : cov.lines;
  for (const line of bankPool) {
    if (!line || !(line.amount > 0) || !parseYmd(line.date)) continue;
    const lineId = String(line.id || '');
    if (lineId && (seenLineIds.has(lineId) || covCopies.has(line.id))) continue;
    const ans = answerOf(answers, line.id);
    const link = links[line.id];
    if (['personal', 'transfer', 'cash', 'author', 'none'].includes(ans) || link === 'none' || link === 'nomatch') continue;

    const identity = bankIdentity(line, s);
    if (!identity) continue;
    if (identity === 'similar' && !closeAmount(line.amount, scheduledNow)) continue;

    const period = line.date.slice(0, 7);
    const obs = {
      date: line.date,
      amount: Number(line.amount),
      currency: upper(line.currency || 'CAD'),
      source: 'bank',
      period,
      lineId,
      identity,
      accountKey: String(line.accountId || line.source || ''),
    };
    const existing = byPeriod.get(period);
    if (!existing || existing.source === 'receipt') {
      byPeriod.set(period, obs);
    }
  }

  for (const draft of Array.isArray(receiptDrafts) ? receiptDrafts : []) {
    if (!draft || draft.notSubscription || draft.amountUnknown || !(Number(draft.amount) > 0) || !parseYmd(draft.date)) continue;
    const identity = receiptIdentity(draft, s);
    if (!identity) continue;
    const period = String(draft.date).slice(0, 7);
    if (!period || byPeriod.has(period)) continue;
    byPeriod.set(period, {
      date: draft.date,
      amount: Number(draft.amount),
      currency: upper(draft.currency || s.currency),
      source: 'receipt',
      period,
      draftRef: String(draft.ref || ''),
      identity,
      accountKey: '',
    });
  }

  const observations = [...byPeriod.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const bankObservations = observations.filter(o => o.source === 'bank');
  const receiptObservations = observations.filter(o => o.source === 'receipt');

  let latestBankDate = cov.globalLatest;
  const accountLatest = bankObservations
    .map(o => (o.accountKey ? cov.byAccount.get(o.accountKey) : ''))
    .filter(Boolean)
    .sort();
  if (accountLatest.length) latestBankDate = accountLatest[accountLatest.length - 1];

  return {
    sub: s,
    observations,
    bankObservations,
    receiptObservations,
    postedLines,
    hasBankTrail: !!s.bankMatch || bankObservations.length > 0,
    latestBankDate,
  };
}

/**
 * 1. Step price change: last 2 consecutive same-currency charges (or 1 for
 * quarterly/semiannual/annual) agree at a price different from scheduled.
 */
export function detectPriceChange(ev, now = new Date()) {
  const s = ev.sub;
  const status = recurringStatus(s, now);
  if (status !== 'active' && status !== 'scheduled') return null;

  const cur = upper(s.currency);
  const sameCur = ev.observations.filter(o => o.currency === cur && o.amount > 0);
  const step = frequencyMonths(s.frequency);
  const minCount = step === 1 ? 2 : 1;
  if (sameCur.length < minCount) return null;

  const recent = sameCur.slice(-minCount);
  if (minCount >= 2) {
    const [a, b] = recent;
    const tol = Math.max(0.5, Math.max(a.amount, b.amount) * 0.01) + 1e-9;
    if (Math.abs(a.amount - b.amount) > tol) return null;
    const gap = daysBetween(a.date, b.date);
    if (gap == null || gap <= 0 || gap > step * 45) return null;
  }

  const newest = recent[recent.length - 1];
  const suggestedAmount = roundCents(newest.amount);
  const scheduled = currentAmount(s, now);
  if (!(suggestedAmount > 0)) return null;
  if (Math.abs(suggestedAmount - scheduled) < Math.max(0.5, scheduled * 0.02)) return null;

  const pendingChange = nextRateChange(s, now);
  if (pendingChange && Math.abs(pendingChange.to - suggestedAmount) < 0.01) return null;

  const nextDate = nextRecurringDate(s, now) || firstUnpostedCharge(s)?.date || newest.date;
  const delta = roundCents(suggestedAmount - scheduled);
  const pctDiff = scheduled > 0 ? Math.abs(suggestedAmount - scheduled) / scheduled : 0;
  const monthlyImpact = Math.abs(delta) / step;
  const sourceWord = newest.source === 'bank' ? 'Bank charged' : 'Receipts show';
  const dateText = recent.length >= 2
    ? `${recent[0].date} and ${newest.date}`
    : newest.date;

  return {
    id: `price-change:${s.id}:${suggestedAmount.toFixed(2)}`,
    kind: 'price-change',
    subId: s.id,
    title: s.desc || 'Subscription',
    pillTone: 'amber',
    pillGlyph: delta > 0 ? '↑' : '↓',
    pillLabel: delta > 0 ? 'New price' : 'Lower price',
    detail: `${sourceWord} ${fmt(suggestedAmount, cur)} on ${dateText} (vs. ${fmt(scheduled, cur)} scheduled).`,
    primaryLabel: `Update to ${fmt(suggestedAmount, cur)} →`,
    secondaryLabel: 'Edit…',
    fingerprint: `price:${suggestedAmount.toFixed(2)}`,
    monthlyImpact,
    payload: {
      newAmount: suggestedAmount,
      oldAmount: scheduled,
      delta,
      pctDiff,
      largeJump: pctDiff > 0.35,
      currency: cur,
      effectiveFrom: nextDate,
      firstObservedDate: recent[0].date,
      note: newest.source === 'bank' ? 'New price, from bank charges' : 'New price, from receipts',
    },
  };
}

/**
 * 2. Sustained drift (variable/FX bills): last 3+ consecutive charges are all
 * on the same side of scheduled by >= 5%.
 */
export function detectPriceDrift(ev, now = new Date()) {
  const s = ev.sub;
  if (recurringStatus(s, now) !== 'active') return null;

  const cur = upper(s.currency);
  const sameCur = ev.observations.filter(o => o.currency === cur && o.amount > 0);
  if (sameCur.length < 3) return null;

  const recent = sameCur.slice(-3);
  const scheduled = currentAmount(s, now);
  const minDiff = Math.max(0.5, scheduled * 0.05);
  const allAbove = recent.every(o => o.amount - scheduled >= minDiff);
  const allBelow = recent.every(o => scheduled - o.amount >= minDiff);
  if (!allAbove && !allBelow) return null;

  const med = roundCents(median(recent.map(o => o.amount)));
  if (!(med > 0)) return null;
  const pendingChange = nextRateChange(s, now);
  if (pendingChange && Math.abs(pendingChange.to - med) <= Math.max(0.5, med * 0.02)) return null;

  const nextDate = nextRecurringDate(s, now) || firstUnpostedCharge(s)?.date || recent[2].date;
  const step = frequencyMonths(s.frequency);
  const delta = roundCents(med - scheduled);
  const pctDiff = scheduled > 0 ? Math.abs(med - scheduled) / scheduled : 0;

  return {
    id: `price-drift:${s.id}:${med.toFixed(2)}`,
    kind: 'price-drift',
    subId: s.id,
    title: s.desc || 'Subscription',
    pillTone: 'amber',
    pillGlyph: delta > 0 ? '↑' : '↓',
    pillLabel: 'Price drift',
    detail: `Last 3 charges (${recent.map(o => fmt(o.amount, cur)).join(', ')}) are all ${delta > 0 ? 'above' : 'below'} ${fmt(scheduled, cur)}.`,
    primaryLabel: `Update to ${fmt(med, cur)} →`,
    secondaryLabel: 'Edit…',
    fingerprint: `drift:${med.toFixed(2)}`,
    monthlyImpact: Math.abs(delta) / step,
    payload: {
      newAmount: med,
      oldAmount: scheduled,
      delta,
      pctDiff,
      largeJump: pctDiff > 0.35,
      currency: cur,
      effectiveFrom: nextDate,
      note: 'Adjusted to recent 3-charge average',
    },
  };
}

/**
 * 3. Stop / silence detection: active subscription has stopped charging in fresh
 * bank statements (or stopped receiving email receipts after a steady streak).
 */
export function detectStop(ev, now = new Date()) {
  const s = ev.sub;
  if (recurringStatus(s, now) !== 'active') return null;

  const step = frequencyMonths(s.frequency);
  const win = receiptWindowDays(s);
  const cur = upper(s.currency);
  const scheduled = currentAmount(s, now);

  if (ev.hasBankTrail && ev.latestBankDate) {
    const cutoff = shiftDays(ev.latestBankDate, -win);
    if (cutoff && cutoff >= s.startDate) {
      const covered = chargesBetween(s, s.startDate, cutoff);
      const hasEnoughHistory = ev.bankObservations.length >= 1 || (!!s.bankMatch && covered.length >= 2);
      if (hasEnoughHistory && covered.length) {
        let missed = 0;
        let lastMissed = null;
        for (let i = covered.length - 1; i >= 0; i--) {
          const ch = covered[i];
          const matched = ev.bankObservations.some(o => Math.abs(daysBetween(ch.date, o.date)) <= win);
          if (matched) break;
          if (!lastMissed) lastMissed = ch;
          missed++;
        }
        const needed = step === 1 ? 2 : 1;
        const overdueDays = lastMissed ? daysBetween(lastMissed.date, ev.latestBankDate) : 0;
        if (missed >= needed && lastMissed && (step === 1 || overdueDays >= Math.max(win, 14))) {
          const lastConfirmedDate = ev.bankObservations.length
            ? ev.bankObservations[ev.bankObservations.length - 1].date
            : '';
          return {
            id: `stop:${s.id}:${lastMissed.monthKey}`,
            kind: 'stop',
            subId: s.id,
            title: s.desc || 'Subscription',
            pillTone: 'amber',
            pillGlyph: '⏸',
            pillLabel: 'No recent charge',
            detail: lastConfirmedDate
              ? `No bank charge since ${lastConfirmedDate} (${missed} missed ${missed === 1 ? 'cycle' : 'cycles'} through ${ev.latestBankDate}).`
              : `${missed} scheduled ${missed === 1 ? 'cycle' : 'cycles'} missed in bank statements through ${ev.latestBankDate}.`,
            primaryLabel: 'Pause subscription',
            secondaryLabel: lastConfirmedDate ? 'Set end date' : '',
            fingerprint: `stop:bank:${lastMissed.monthKey}`,
            monthlyImpact: scheduled / step,
            payload: {
              confidence: 'high',
              reason: 'bank',
              missedCount: missed,
              lastConfirmedDate,
              latestBankDate: ev.latestBankDate,
              currency: cur,
            },
          };
        }
      }
    }
  }

  if (!ev.hasBankTrail && ev.postedLines.length >= 6) {
    const sorted = [...ev.postedLines].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const latest3 = sorted.slice(0, 3);
    const older = sorted.slice(3);
    if (latest3.every(e => !hasReceiptProof(e)) && older.filter(hasReceiptProof).length >= 3) {
      const period = latest3[0].recurringPeriod || String(latest3[0].date || '').slice(0, 7);
      const lastReceipt = older.find(hasReceiptProof);
      return {
        id: `stop:${s.id}:rcpt:${period}`,
        kind: 'stop',
        subId: s.id,
        title: s.desc || 'Subscription',
        pillTone: 'gray',
        pillGlyph: '⏸',
        pillLabel: 'Receipts stopped',
        detail: `No email receipts for the last 3 posted charges (last proof was ${lastReceipt?.receiptDate || lastReceipt?.date || 'earlier'}).`,
        primaryLabel: 'Pause subscription',
        secondaryLabel: lastReceipt?.date ? 'Set end date' : '',
        fingerprint: `stop:receipt:${period}`,
        monthlyImpact: scheduled / step,
        payload: {
          confidence: 'medium',
          reason: 'receipts',
          missedCount: 3,
          lastConfirmedDate: lastReceipt?.receiptDate || lastReceipt?.date || '',
        },
      };
    }
  }

  return null;
}

/**
 * 4. Zombie charge detection: paused or ended subscription still shows a
 * matching bank charge or receipt after it stopped.
 */
export function detectResume(ev, now = new Date()) {
  const s = ev.sub;
  const status = recurringStatus(s, now);
  if (status !== 'paused' && status !== 'ended') return null;

  const todayStr = localYmd(now);
  const lastPosted = lastPostedChargeDate(s);
  const cutoff = s.endDate || lastPosted || s.startDate;
  const hits = ev.observations.filter(o => {
    if (o.source === 'bank' && o.identity === 'similar') return false;
    const age = daysBetween(o.date, todayStr);
    if (age == null || age < -3 || age > 90) return false;
    if (cutoff && o.date > cutoff) return true;
    return status === 'paused' && !lastPosted && age <= 60;
  });
  if (!hits.length) return null;

  const newest = hits[hits.length - 1];
  const cur = upper(s.currency);
  const scheduled = currentAmount(s, now);
  const priceDiffers = newest.amount > 0 && newest.currency === cur && Math.abs(newest.amount - scheduled) >= 0.5;
  const step = frequencyMonths(s.frequency);
  const amtText = newest.amount > 0 ? ` ${fmt(newest.amount, newest.currency)}` : '';

  return {
    id: `resume:${s.id}:${newest.date}`,
    kind: 'resume',
    subId: s.id,
    title: s.desc || 'Subscription',
    pillTone: 'red',
    pillGlyph: '!',
    pillLabel: status === 'ended' ? 'Charged after end' : 'Charged while paused',
    detail: `${newest.source === 'bank' ? 'Bank charged' : 'Receipt dated'}${amtText} on ${newest.date} while ${status}.`,
    primaryLabel: 'Resume subscription →',
    secondaryLabel: '',
    fingerprint: `resume:${newest.date}`,
    monthlyImpact: (newest.amount || scheduled) / step,
    payload: {
      observedDate: newest.date,
      observedAmount: newest.amount,
      observedCurrency: newest.currency,
      priceDiffers,
      wasEnded: status === 'ended',
    },
  };
}

/**
 * 5. Cadence mismatch: monthly subscription billed annually/quarterly by amount
 * multiple, or 3+ bank charges whose median gap matches a different cadence.
 */
export function detectCadence(ev, now = new Date()) {
  const s = ev.sub;
  if (recurringStatus(s, now) !== 'active') return null;

  const cur = upper(s.currency);
  const scheduled = currentAmount(s, now);
  const todayStr = localYmd(now);
  const bankSameCur = ev.bankObservations.filter(o => o.currency === cur);

  if (s.frequency === 'monthly' && scheduled > 0 && bankSameCur.length) {
    const newest = bankSameCur[bankSameCur.length - 1];
    const age = daysBetween(newest.date, todayStr);
    const ratio = newest.amount / scheduled;
    let target = '';
    if (age != null && age <= 90) {
      if (ratio >= 9 && ratio <= 13) target = 'annual';
      else if (ratio >= 2.7 && ratio <= 3.3) target = 'quarterly';
    }
    if (target) {
      return {
        id: `cadence:${s.id}:${target}`,
        kind: 'cadence',
        subId: s.id,
        title: s.desc || 'Subscription',
        pillTone: 'blue',
        pillGlyph: '↻',
        pillLabel: 'Cadence check',
        detail: `Bank charged ${fmt(newest.amount, cur)} on ${newest.date} (~${Math.round(ratio)}× your ${fmt(scheduled, cur)} monthly rate). Looks ${frequencyLabel(target).toLowerCase()}.`,
        primaryLabel: 'Review in editor…',
        secondaryLabel: '',
        fingerprint: `cadence:${target}`,
        monthlyImpact: scheduled,
        payload: {
          suggestedFrequency: target,
          observedAmount: newest.amount,
          observedDate: newest.date,
        },
      };
    }
  }

  if (bankSameCur.length >= 3) {
    const tail = bankSameCur.slice(-4);
    const gaps = tail.slice(1).map((o, i) => daysBetween(tail[i].date, o.date)).filter(g => g != null && g > 0);
    if (gaps.length >= 2) {
      const medGap = median(gaps);
      const match = CADENCE_WINDOWS.find(c => medGap >= c.min && medGap <= c.max);
      if (match && match.id !== s.frequency) {
        const fits = gaps.filter(g => g >= match.min && g <= match.max).length;
        if (fits >= Math.ceil(gaps.length * 0.6)) {
          return {
            id: `cadence:${s.id}:${match.id}`,
            kind: 'cadence',
            subId: s.id,
            title: s.desc || 'Subscription',
            pillTone: 'blue',
            pillGlyph: '↻',
            pillLabel: 'Cadence check',
            detail: `Recent bank charges are ~${Math.round(medGap)} days apart (${frequencyLabel(match.id).toLowerCase()}), not ${frequencyLabel(s.frequency).toLowerCase()}.`,
            primaryLabel: 'Review in editor…',
            secondaryLabel: '',
            fingerprint: `cadence:${match.id}`,
            monthlyImpact: scheduled / frequencyMonths(s.frequency),
            payload: {
              suggestedFrequency: match.id,
              medianGapDays: Math.round(medGap),
            },
          };
        }
      }
    }
  }

  return null;
}

/**
 * 6. Billing day shift: generalizes receiptDayHint() to use bank dates as well
 * as email receipt dates.
 */
export function detectDayShift(ev, now = new Date()) {
  const s = ev.sub;
  if (recurringStatus(s, now) !== 'active') return null;
  if (ev.observations.length < 2) return null;

  const [prev, curr] = ev.observations.slice(-2);
  if (prev.period === curr.period) return null;
  const gap = daysBetween(prev.date, curr.date);
  if (gap == null || gap <= 0 || gap > frequencyMonths(s.frequency) * 45) return null;

  const d1 = parseYmd(prev.date)?.d;
  const d2 = parseYmd(curr.date)?.d;
  if (!d1 || !d2 || Math.abs(d1 - d2) > 1) return null;
  if (Number(s.dayHintDismissed) === d2) return null;

  const nextCharge = firstUnpostedCharge(s) || (() => {
    const d = nextRecurringDate(s, now);
    return d ? { date: d, amount: amountOnDate(s, d) } : null;
  })();
  const schedDay = parseYmd(nextCharge?.date)?.d;
  if (!schedDay) return null;
  const minDiff = d1 === d2 ? 2 : 3;
  if (Math.abs(d2 - schedDay) < minDiff) return null;

  const later = laterChargeDayChange(s, d2);
  const sourceWord = curr.source === 'bank' ? 'charges' : 'receipts';

  return {
    id: `day-shift:${s.id}:${d2}`,
    kind: 'day-shift',
    subId: s.id,
    title: s.desc || 'Subscription',
    pillTone: 'blue',
    pillGlyph: '◷',
    pillLabel: 'Billing day',
    detail: `Last two ${sourceWord} landed around ${ordinalDay(d2)} (scheduled on ${ordinalDay(schedDay)}).`,
    primaryLabel: later ? `Charge on ${ordinalDay(d2)} →` : 'Adjust schedule…',
    secondaryLabel: '',
    fingerprint: `day:${d2}`,
    monthlyImpact: 0.5,
    payload: {
      day: d2,
      scheduledDay: schedDay,
      canAutoApply: !!later,
      rateChanges: later?.rateChanges || null,
      nextDate: later?.nextDate || '',
    },
  };
}

/**
 * 7. Untracked repeating bank bills: spots shops in Bank Check that bill on a
 * steady cycle and aren't tracked as subscriptions yet.
 */
export function detectUntrackedSeries({ subscriptions = [], bankData = null, dismissedSeries = {}, now = new Date(), coverage = null } = {}) {
  const cov = coverage || indexBankCoverage(bankData);
  if (!cov.lines.length) return [];

  const subs = (subscriptions || []).map(normalizeRecurring).filter(s => s && (s.id || s.desc));
  const answers = bankData?.answers || {};
  const links = bankData?.links || {};
  const pairs = transferPairs(cov.lines);
  const latest = cov.globalLatest || localYmd(now);

  const eligible = cov.lines.filter(line => {
    if (!line || !(line.amount > 0) || !parseYmd(line.date)) return false;
    const ans = answerOf(answers, line.id);
    if (['personal', 'transfer', 'cash', 'author', 'none', 'subscription'].includes(ans)) return false;
    if (links[line.id] === 'none') return false;
    if (pairs.has(line.id) || bankSaysTransfer(line)) return false;
    return !subs.some(sub => {
      const id = bankIdentity(line, sub);
      if (id === 'bank' || id === 'name') return true;
      return id === 'similar' && closeAmount(line.amount, currentAmount(sub, now));
    });
  });

  const seriesMap = repeatSeries(eligible);
  const seenKeys = new Set();
  const out = [];

  for (const series of seriesMap.values()) {
    const uniq = `${series.key}|${series.currency}`;
    if (seenKeys.has(uniq)) continue;
    seenKeys.add(uniq);

    const fp = `new:${uniq}`;
    if (dismissedSeries && dismissedSeries[fp]) continue;

    const cadenceDays = CADENCE_DAYS[series.cadence] || 30;
    const sinceLast = daysBetween(series.last, latest);
    if (sinceLast != null && sinceLast > Math.round(cadenceDays * 1.6)) continue;

    const prettyName = String(series.name || series.key || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
      .replace(/\b\p{L}/gu, c => c.toUpperCase());

    out.push({
      id: `new-subscription:${uniq}`,
      kind: 'new-subscription',
      subId: '',
      title: prettyName || 'Repeating charge',
      pillTone: 'blue',
      pillGlyph: '+',
      pillLabel: 'Found in bank',
      detail: `${cadenceWord(series.cadence)} at ${fmt(series.amount, series.currency)} (${series.count} charges, latest ${series.last}).`,
      primaryLabel: '+ Track as subscription',
      secondaryLabel: '',
      fingerprint: fp,
      monthlyImpact: Number(series.amount) / (cadenceDays / 30),
      payload: { series },
    });
  }

  return out;
}

/**
 * Run all subscription intelligence detectors over the current ledger + Bank
 * Check data and return prioritized, non-dismissed suggestions plus per-sub evidence.
 */
export function buildSubscriptionSuggestions({
  subscriptions = [],
  expenses = [],
  bankData = null,
  receiptDrafts = [],
  dismissedSeries = {},
  now = new Date(),
} = {}) {
  const subs = (subscriptions || []).map(normalizeRecurring).filter(s => s && s.id);
  const cov = indexBankCoverage(bankData);
  const assignedBankLines = assignUnlinkedBankLines(subs, bankData, expenses, now);
  const draftsBySubId = new Map(subs.map(s => [s.id, []]));
  for (const draft of Array.isArray(receiptDrafts) ? receiptDrafts : []) {
    if (!draft || draft.notSubscription || draft.amountUnknown || !(Number(draft.amount) > 0) || !parseYmd(draft.date)) continue;
    const res = matchReceiptToSubscription(draft, subs, expenses, { chosenId: draft.subscriptionId || '' });
    if (res && !res.ambiguous && res.match?.subId && draftsBySubId.has(res.match.subId)) {
      draftsBySubId.get(res.match.subId).push(draft);
    }
  }

  const suggestions = [];
  const bySubId = new Map();
  const evidenceBySubId = new Map();

  for (const s of subs) {
    const ev = collectSubscriptionEvidence(s, {
      expenses,
      bankData,
      receiptDrafts: draftsBySubId.get(s.id) || [],
      now,
      coverage: cov,
      assignedBankLines: assignedBankLines.get(s.id) || [],
    });
    evidenceBySubId.set(s.id, ev);
    if (s.monitorMode === 'manual') continue;

    const dismissals = s.suggestionDismissals || {};

    const resume = detectResume(ev, now);
    const stop = detectStop(ev, now);
    const cadence = detectCadence(ev, now);
    const priceChange = !stop && !cadence ? detectPriceChange(ev, now) : null;
    const priceDrift = !stop && !cadence && !priceChange ? detectPriceDrift(ev, now) : null;
    const dayShift = !stop ? detectDayShift(ev, now) : null;

    const mine = [resume, stop, priceChange, priceDrift, cadence, dayShift]
      .filter(Boolean)
      .filter(sug => !dismissals[sug.fingerprint]);

    if (mine.length) {
      mine.sort((a, b) => (PRIORITY_RANK[a.kind] - PRIORITY_RANK[b.kind]) || (b.monthlyImpact - a.monthlyImpact));
      bySubId.set(s.id, mine);
      suggestions.push(...mine);
    }
  }

  const untracked = detectUntrackedSeries({
    subscriptions: subs,
    bankData,
    dismissedSeries,
    now,
    coverage: cov,
  });
  suggestions.push(...untracked);

  suggestions.sort((a, b) =>
    (PRIORITY_RANK[a.kind] - PRIORITY_RANK[b.kind])
    || ((b.monthlyImpact || 0) - (a.monthlyImpact || 0))
    || a.title.localeCompare(b.title)
  );

  return {
    suggestions,
    bySubId,
    evidenceBySubId,
    bankCoverageDate: cov.globalLatest,
  };
}
