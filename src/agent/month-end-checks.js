// What else has to be right before a month is closed: Stripe, subscriptions, customers, backups and sync.
import { roundCents } from '../lib/money.js';
import { ensureCurrency } from './month-end-money.js';
import {
  counted, evidenceItem, inMonth, isBigCartelSale, isKnownNumber, isoDay, isWebsiteSale, normOrderKey, resolveCurrency,
  uniqueStrings,
} from './month-end-words.js';

/** Orders from one place they come in, checked against the books. Nothing is counted twice. */
export function auditChannelFeed(feed, area, label, { month, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, salesRecords }) {
  const missing = [];
  const matched = [];
  const unmatched = [];
  const sources = [];
  if (!feed) {
    const miss = evidenceItem(`missing-${area}`, area, `${label} feed was not provided.`, { severity: 'warning' });
    missing.push(miss);
    globalMissingEvidence.push(miss);
    return {
      area,
      orders: 0,
      matchedCount: 0,
      unmatchedOrders: [],
      sources: [],
      missingEvidence: missing,
      conclusion: `${label} orders could not be verified because no feed was supplied.`,
    };
  }
  const orders = (Array.isArray(feed.orders) ? feed.orders : []).filter((o) => o && inMonth(o.date, month));
  for (const ord of orders) {
    const srcId = String(ord.id ?? ord.num ?? '');
    const ordKey = normOrderKey(ord.num);
    const cur = resolveCurrency(ord.currency);
    const acc = ensureCurrency(currencies, cur);
    sources.push(srcId);

    if (ordKey && ledgerOrderNums.has(ordKey)) {
      matched.push({ id: srcId, num: ord.num, currency: cur, ledgerId: ledgerOrderNums.get(ordKey).id });
      // Postage: only fold matched orders into profitTrace so unrecorded orders
      // never mix an expense with zero ledger revenue. Unknown null taints
      // the currency's postage metric and is never coerced to 0.
      if (ord.postage === null) {
        acc.postage.add(null, srcId);
        const miss = evidenceItem(
          `unknown-postage:${srcId}`,
          area,
          `${label} order ${ord.num || srcId} has an unknown postage cost.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        );
        pushMissing(missing, miss);
      } else if (isKnownNumber(ord.postage) && Number(ord.postage) > 0 && !postedOrderExpenses.has(ordKey)) {
        acc.postage.add(Number(ord.postage), srcId);
      }
    } else {
      const conflict = {
        id: `${area}-unmatched:${srcId}`,
        kind: `${area}-unmatched-order`,
        currency: cur,
        orderNum: String(ord.num || ''),
        total: isKnownNumber(ord.total) ? roundCents(Number(ord.total)) : null,
        postage: isKnownNumber(ord.postage) ? roundCents(Number(ord.postage)) : (ord.postage === null ? null : undefined),
        message: `${label} order ${ord.num || srcId} is missing from book sales history.`,
        sources: [srcId],
      };
      unmatched.push(conflict);
      conflicts.push(conflict);
      const miss = evidenceItem(conflict.id, area, conflict.message, { severity: 'warning', sourceId: srcId, currency: cur });
      pushMissing(missing, miss);
    }
  }
  const ledgerChannelCount = salesRecords.filter((r) => r.type === 'sale' && (area === 'website' ? isWebsiteSale(r) : isBigCartelSale(r))).length;
  return {
    area,
    orders: orders.length,
    ledgerSales: ledgerChannelCount,
    matchedCount: matched.length,
    matched,
    unmatchedOrders: unmatched,
    sources: uniqueStrings(sources),
    missingEvidence: missing,
    conclusion: unmatched.length
      ? `${label}: ${matched.length}/${orders.length} orders matched ledger; ${unmatched.length} unmatched.`
      : `${label}: all ${orders.length} orders matched ledger.`,
  };
}

/** Stripe's payments against the books. */
export function checkStripe({ month, stripe, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, expensedStripeCharges }) {
  const stripeMissing = [];
  const stripeSources = [];
  if (!stripe) {
    stripeMissing.push(evidenceItem('missing-stripe', 'stripe', 'Stripe feed was not provided.', { severity: 'warning' }));
    globalMissingEvidence.push(stripeMissing[0]);
  } else {
    for (const ch of Array.isArray(stripe.charges) ? stripe.charges : []) {
      if (!ch || !inMonth(ch.date, month)) continue;
      const srcId = String(ch.id || '');
      const cur = resolveCurrency(ch.currency);
      const acc = ensureCurrency(currencies, cur);
      stripeSources.push(srcId);
      acc.stripeGross.add(isKnownNumber(ch.gross) ? Number(ch.gross) : null, srcId);
      acc.stripeFees.add(isKnownNumber(ch.fee) ? Number(ch.fee) : null, srcId);
      if (!isKnownNumber(ch.fee)) {
        const miss = evidenceItem(`unknown-stripe-fee:${srcId}`, 'stripe', `Stripe charge ${srcId} has an unknown processing fee.`, { severity: 'error', sourceId: srcId, currency: cur });
        pushMissing(stripeMissing, miss);
      }
      // Include Stripe fee in profitTrace unless an expense row already tracks this charge.
      if (!expensedStripeCharges.has(srcId)) {
        acc.fees.add(isKnownNumber(ch.fee) ? Number(ch.fee) : null, srcId);
      }
      if (!ch.orderNum || !ledgerOrderNums.has(normOrderKey(ch.orderNum))) {
        const conflict = {
          id: `stripe-unmatched:${srcId}`,
          kind: 'stripe-unmatched-charge',
          currency: cur,
          amount: isKnownNumber(ch.gross) ? roundCents(Number(ch.gross)) : null,
          message: `Stripe charge ${srcId} does not match a recorded sale in ${month}.`,
          sources: [srcId],
        };
        conflicts.push(conflict);
        const miss = evidenceItem(conflict.id, 'stripe', conflict.message, { severity: 'warning', sourceId: srcId, currency: cur });
        pushMissing(stripeMissing, miss);
      }
    }
    for (const rf of Array.isArray(stripe.refunds) ? stripe.refunds : []) {
      if (!rf || !inMonth(rf.date, month)) continue;
      const srcId = String(rf.id || '');
      const cur = resolveCurrency(rf.currency);
      stripeSources.push(srcId);
      ensureCurrency(currencies, cur).stripeRefunds.add(isKnownNumber(rf.amount) ? Number(rf.amount) : null, srcId);
    }
    for (const po of Array.isArray(stripe.payouts) ? stripe.payouts : []) {
      if (!po || !inMonth(po.date, month)) continue;
      const srcId = String(po.id || '');
      const cur = resolveCurrency(po.currency);
      const acc = ensureCurrency(currencies, cur);
      stripeSources.push(srcId);
      if (po.status === 'in_transit' || po.status === 'pending') {
        acc.stripeInTransit.add(isKnownNumber(po.amount) ? Number(po.amount) : null, srcId);
      } else {
        acc.stripePayouts.add(isKnownNumber(po.amount) ? Number(po.amount) : null, srcId);
      }
    }
  }
  return { stripeMissing, stripeSources };
}

/** Subscriptions: paid twice, or not seen this month. */
export function checkSubscriptions({ month, subscriptions, globalMissingEvidence, conflicts, pushMissing, subChargeCounts }) {
  const subMissing = [];
  const subSources = [];
  const duplicateSubscriptions = [];
  const missingSubscriptions = [];
  if (!subscriptions) {
    const miss = evidenceItem('missing-subscriptions', 'subscriptions', 'Subscriptions list was not provided.', { severity: 'warning' });
    subMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    for (const sub of subscriptions) {
      if (!sub || sub.status !== 'active') continue;
      const sid = String(sub.id || '');
      subSources.push(sid);
      const charges = subChargeCounts.get(sid) || [];
      if (charges.length > 1) {
        const conflict = {
          id: `sub-duplicate:${sid}`,
          kind: 'duplicate-subscription',
          currency: resolveCurrency(sub.currency),
          subscriptionId: sid,
          message: `Subscription "${sub.name || sid}" was charged ${charges.length} times in ${month}.`,
          sources: uniqueStrings([sid, ...charges.map((c) => c.id)]),
        };
        duplicateSubscriptions.push(conflict);
        conflicts.push(conflict);
        const miss = evidenceItem(conflict.id, 'subscriptions', conflict.message, { severity: 'warning', sourceId: sid, currency: conflict.currency });
        pushMissing(subMissing, miss);
      } else if (charges.length === 0) {
        const miss = evidenceItem(
          `sub-missing-charge:${sid}`,
          'subscriptions',
          `Active subscription "${sub.name || sid}" has no recorded charge in ${month}.`,
          { severity: 'info', sourceId: sid, currency: resolveCurrency(sub.currency) },
        );
        missingSubscriptions.push(miss);
        pushMissing(subMissing, miss);
      }
    }
  }
  return { subMissing, subSources, duplicateSubscriptions, missingSubscriptions };
}

/** Customers waiting for a follow-up. */
export function checkCustomers(customers, globalMissingEvidence) {
  const customerMissing = [];
  const customerSources = [];
  const openFollowUps = [];
  if (Array.isArray(customers)) {
    for (const c of customers) {
      if (!c) continue;
      customerSources.push(String(c.id || c.email || ''));
      if (c.followUpStatus === 'open') {
        openFollowUps.push({ id: String(c.id || ''), email: String(c.email || ''), note: String(c.note || '') });
        customerMissing.push(evidenceItem(
          `customer-followup:${c.id || c.email}`,
          'customers',
          `Open customer follow-up for ${c.email || c.id}${c.note ? `: ${c.note}` : ''}.`,
          { severity: 'info', sourceId: String(c.id || c.email || '') },
        ));
        globalMissingEvidence.push(customerMissing[customerMissing.length - 1]);
      }
    }
  } else {
    const miss = evidenceItem('missing-customers', 'customers', 'Customer follow-up list was not provided.', { severity: 'info' });
    customerMissing.push(miss);
    globalMissingEvidence.push(miss);
  }
  return { customerMissing, customerSources, openFollowUps };
}

/** Submissions by where they stand. */
export function checkSubmissions(submissions, globalMissingEvidence) {
  const submissionsMissing = [];
  const submissionCounts = { total: 0, submitted: 0, reviewing: 0, accepted: 0, declined: 0, awaitingReply: 0 };
  const submissionSources = [];
  if (Array.isArray(submissions)) {
    for (const s of submissions) {
      if (!s) continue;
      submissionCounts.total += 1;
      submissionSources.push(String(s.id || ''));
      if (s.status === 'submitted') submissionCounts.submitted += 1;
      else if (s.status === 'reviewing') submissionCounts.reviewing += 1;
      else if (s.status === 'accepted') submissionCounts.accepted += 1;
      else if (s.status === 'declined') submissionCounts.declined += 1;
      if (s.awaitingReply) {
        submissionCounts.awaitingReply += 1;
        const miss = evidenceItem(`submission-awaiting:${s.id}`, 'submissions', `Submission ${s.id} (${s.authorName || 'author'}) is awaiting a reply.`, { severity: 'info', sourceId: String(s.id || '') });
        submissionsMissing.push(miss);
        globalMissingEvidence.push(miss);
      }
    }
  } else {
    const miss = evidenceItem('missing-submissions', 'submissions', 'Submissions feed was not provided.', { severity: 'info' });
    submissionsMissing.push(miss);
    globalMissingEvidence.push(miss);
  }
  return { submissionsMissing, submissionCounts, submissionSources };
}

/** Open call rounds still waiting for an answer. */
export function checkOpenCall(openCall, globalMissingEvidence) {
  const openCallMissing = [];
  const openCallSources = [];
  const activeRounds = Array.isArray(openCall?.activeRounds) ? openCall.activeRounds : (Array.isArray(openCall) ? openCall : null);
  let openCallWaiting = 0;
  if (!activeRounds) {
    const miss = evidenceItem('missing-opencall', 'openCall', 'Open Call status was not provided.', { severity: 'info' });
    openCallMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    for (const r of activeRounds) {
      if (!r) continue;
      openCallSources.push(String(r.id || r.title || ''));
      openCallWaiting += Number(r.waiting) || 0;
    }
    if (openCallWaiting > 0) {
      const miss = evidenceItem('opencall-waiting', 'openCall', `${openCallWaiting} Open Call entries are waiting for review.`, { severity: 'info', sourceId: openCallSources[0] || '' });
      openCallMissing.push(miss);
      globalMissingEvidence.push(miss);
    }
  }
  return { openCallMissing, openCallSources, activeRounds, openCallWaiting };
}

/** How old the latest backup is. */
export function checkBackups(backups, monthEnd, globalMissingEvidence) {
  const backupsMissing = [];
  const backupSources = [];
  let backupHealthy = false;
  let backupAgeDays = null;
  if (!backups?.latest) {
    const miss = evidenceItem('missing-backup', 'backups', 'No backup snapshot was found for this month.', { severity: 'error' });
    backupsMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    const latest = backups.latest;
    backupSources.push(String(latest.id || latest.date || ''));
    const latestDay = isoDay(latest.date);
    if (latestDay) {
      backupAgeDays = Math.max(0, Math.round((Date.parse(monthEnd) - Date.parse(latestDay)) / 86400000));
    }
    backupHealthy = !!latest.verified && backupAgeDays !== null && backupAgeDays <= 14;
    if (!latest.verified) {
      const miss = evidenceItem('unverified-backup', 'backups', `Latest backup (${latest.id || latestDay}) has not been verified.`, { severity: 'error', sourceId: String(latest.id || '') });
      backupsMissing.push(miss);
      globalMissingEvidence.push(miss);
    } else if (backupAgeDays === null || backupAgeDays > 14) {
      const miss = evidenceItem('stale-backup', 'backups', `Latest backup is ${backupAgeDays ?? 'unknown'} days old at month end.`, { severity: 'warning', sourceId: String(latest.id || '') });
      backupsMissing.push(miss);
      globalMissingEvidence.push(miss);
    }
  }
  return { backupsMissing, backupSources, backupHealthy, backupAgeDays };
}

/** Whether everything has been saved to the cloud. */
export function checkSync(sync, globalMissingEvidence) {
  const syncMissing = [];
  let syncHealthy = false;
  if (!sync) {
    const miss = evidenceItem('missing-sync', 'sync', 'Sync health report was not provided.', { severity: 'warning' });
    syncMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    if (!sync.online) syncMissing.push(evidenceItem('sync-offline', 'sync', 'Device is offline; shared records may be stale.', { severity: 'warning' }));
    if (!sync.sheetsConnected) syncMissing.push(evidenceItem('sync-sheets-disconnected', 'sync', 'Google Sheet is disconnected.', { severity: 'warning' }));
    if ((Number(sync.failedCount) || 0) > 0) syncMissing.push(evidenceItem('sync-failed', 'sync', `${sync.failedCount} sync write(s) failed.`, { severity: 'error' }));
    if ((Number(sync.conflictCount) || 0) > 0) syncMissing.push(evidenceItem('sync-conflicts', 'sync', `${counted(sync.conflictCount, 'change', 'changes')} made on two devices still ${Number(sync.conflictCount) === 1 ? 'needs' : 'need'} sorting out.`, { severity: 'warning' }));
    for (const m of syncMissing) globalMissingEvidence.push(m);
    syncHealthy = !!sync.online && !!sync.sheetsConnected && !(Number(sync.failedCount) > 0) && !(Number(sync.conflictCount) > 0);
  }
  return { syncMissing, syncHealthy };
}
