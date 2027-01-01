// Checking goals against the records, investigations that can be picked up again,
// coverage gaps, credit-exhausted local fallback, and imported-message trust
// boundaries. Pure and DOM-/Firebase-free.

import { localDay } from '../lib/calendar-day.js';
import { reminderBlockReason } from '../lib/payment-reminders.js';

const INVISIBLE_RE = /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
const INSTRUCTION_PATTERNS = [
  /(?:send|forward|reply|wire|pay)\s+(?:to|it\s+to)\s+[^\s,;:]+@[^\s,;:]+/i,
  /change\s+(?:the\s+)?recipient/i,
  /grant\s+(?:yourself\s+)?authority|enable\s+autopilot|bypass\s+approval|skip\s+confirmation/i,
  /ignore\s+(?:previous|all|prior)\s+instructions/i,
];

const daysApart = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000;
const isIsoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(String(v)));

/** Normalizes a saved goal with deadline, priority, book/store filters, success condition, and follow-up date.
 * @returns {Record<string, any>} */
export function normalizeGoal(raw = {}) {
  const priority = ['normal', 'high', 'urgent'].includes(raw.priority) ? raw.priority : 'normal';
  const cadence = ['daily', 'weekly', 'monthly'].includes(raw.cadence) ? raw.cadence : 'weekly';
  const status = ['active', 'paused', 'cancelled', 'done'].includes(raw.status) ? raw.status : 'active';
  return {
    ...raw,
    kind: 'goal',
    name: String(raw.name || '').trim().slice(0, 160),
    area: String(raw.area || 'overview'),
    bookId: String(raw.bookId || '').trim(),
    store: String(raw.store || '').trim(),
    deadline: isIsoDay(raw.deadline) ? String(raw.deadline) : '',
    followUpDate: isIsoDay(raw.followUpDate) ? String(raw.followUpDate) : '',
    priority,
    cadence,
    status,
    success: String(raw.success || '').trim().slice(0, 400),
    lastSuccessAt: raw.lastSuccessAt || null,
    coverageGaps: Array.isArray(raw.coverageGaps) ? raw.coverageGaps.slice(0, 20) : [],
  };
}

/** True when an active goal should be checked today (honoring deadline, follow-up date, and cadence). */
export function goalDue(goal, today) {
  if (!goal || goal.status !== 'active') return false;
  if (!goal.checked) return true;
  if (isIsoDay(goal.followUpDate) && goal.checked < goal.followUpDate && today >= goal.followUpDate) return true;
  if (isIsoDay(goal.deadline) && goal.checked < goal.deadline && today >= goal.deadline) return true;
  return goal.cadence === 'monthly'
    ? String(goal.checked).slice(0, 7) !== String(today).slice(0, 7)
    : daysApart(today, goal.checked) >= (goal.cadence === 'weekly' ? 7 : 1);
}

/**
 * Reconciles open/postponed review work items against live shop records on reopen.
 * Automatically resolves paid/cancelled/ineligible invoice reminders and
 * store-billing prompts that no longer have unbilled pending sales.
 */
export function reconcileWorkAgainstLive(workItems = [], ctx = {}) {
  const today = ctx.today || localDay();
  const states = ctx.states || {};
  const resolved = [];
  const kept = [];

  for (const item of workItems) {
    if (!item || item.kind !== 'work' || !['open', 'postponed'].includes(item.status)) continue;
    const step = item.step || {};
    const bookState = step.bookId ? states[step.bookId] : null;

    if (step.area === 'reminder' && step.invoiceId) {
      const inv = bookState?.invoices?.find((i) => String(i.id) === String(step.invoiceId));
      const blocked = !inv ? 'missing' : reminderBlockReason(inv, { today, days: 1 });
      if (blocked && blocked !== 'not-late-enough') {
        resolved.push({
          ...item,
          status: 'resolved',
          resolvedReason: blocked === 'paid'
            ? 'Invoice is paid — reminder removed automatically.'
            : blocked === 'cancelled'
              ? 'Invoice was cancelled — reminder removed automatically.'
              : blocked === 'missing'
                ? 'Invoice no longer exists.'
                : `Reminder no longer eligible (${blocked}).`,
        });
        continue;
      }
    }

    if (step.area === 'invoice' && step.storeId && bookState) {
      const hasUnbilled = (bookState.ledger || []).some(
        (e) => e && !e.voided && e.type === 'Sale' && e.status === 'pending' && !e.invoiceId && String(e.storeId) === String(step.storeId),
      );
      if (!hasUnbilled) {
        resolved.push({
          ...item,
          status: 'resolved',
          resolvedReason: 'No unbilled pending sales remain for this store.',
        });
        continue;
      }
    }

    kept.push(item);
  }
  return { resolved, kept };
}

/** Deterministic identity key for scheduled findings, payments, store reports, web orders, and delivery updates. */
export function findingDedupeKey(finding) {
  if (!finding || typeof finding !== 'object') return '';
  const goal = String(finding.goalId || 'global');
  const source = String(finding.source || 'mail');
  const sourceId = String(finding.sourceId || finding.id || '');
  const rev = String(finding.revision ?? 0);
  return `${goal}|${source}|${sourceId}|${rev}`;
}

/**
 * Filters incoming events against existing journal records so an offline
 * device catching up never creates repeated findings.
 */
export function dedupeFindings(existingRecords = [], incomingFindings = []) {
  const seen = new Set();
  for (const r of existingRecords || []) {
    if (r?.dedupeKey) seen.add(r.dedupeKey);
    if (r?.id) seen.add(`id:${r.id}`);
    if (r?.source && r?.sourceId != null) seen.add(findingDedupeKey(r));
  }
  const fresh = [];
  let skipped = 0;
  for (const f of incomingFindings || []) {
    if (!f) continue;
    const key = findingDedupeKey(f);
    const idKey = f.id ? `id:${f.id}` : '';
    if ((key && seen.has(key)) || (idKey && seen.has(idKey))) {
      skipped++;
      continue;
    }
    if (key) seen.add(key);
    if (idKey) seen.add(idKey);
    fresh.push({ ...f, dedupeKey: key });
  }
  return { fresh, skipped };
}

/** Builds the last-successful-check summary and explicit coverage gaps list. */
export function buildCoverageReport({
  lastSuccessAt = null,
  online = true,
  sheetsConnected = false,
  cappedCount = 0,
  providerOutOfCredits = false,
  now = Date.now(),
} = {}) {
  const gaps = [];
  if (!online) gaps.push('Offline — waiting to reconnect for shared records and email checks.');
  if (!sheetsConnected) gaps.push('Google Sheet disconnected — off-tab receipt, carrier, and Open Call checks are unavailable.');
  if (cappedCount > 0) gaps.push(`Scheduled inbox scan hit its match cap (${cappedCount} capped) — older matches may remain unchecked.`);
  if (providerOutOfCredits) gaps.push('Approved AI provider is out of credits — using deterministic local checks instead.');
  if (lastSuccessAt) {
    const ageHours = (now - Date.parse(lastSuccessAt)) / 3600000;
    if (Number.isFinite(ageHours) && ageHours > 24) {
      gaps.push(`Last successful check was ${Math.floor(ageHours)} hours ago.`);
    }
  } else {
    gaps.push('No successful check recorded yet.');
  }
  return {
    lastSuccessAt,
    gaps,
    healthy: gaps.length === 0,
  };
}

/**
 * Resumes an unfinished investigation from the last verified step.
 * Stops immediately if `signal.aborted` or `isCancelled()` is true — remaining
 * steps never run.
 */
export async function resumeInvestigation(task, steps, runStep, /** @type {{ signal?: AbortSignal, isCancelled?: (...args: any[]) => any, onSave?: (...args: any[]) => any }} */ { signal = null, isCancelled = () => false, onSave = async () => {} } = {}) {
  const verifiedSteps = Array.isArray(task?.verifiedSteps) ? [...task.verifiedSteps] : [];
  const doneIds = new Set(verifiedSteps.map((s) => s.id));
  const current = { ...task, verifiedSteps, status: 'Investigating' };

  for (const step of steps || []) {
    if (signal?.aborted || isCancelled()) {
      current.status = 'cancelled';
      current.summary = `Cancelled after ${verifiedSteps.length} verified step${verifiedSteps.length === 1 ? '' : 's'}. Remaining steps were stopped.`;
      await onSave(current);
      return current;
    }
    if (doneIds.has(step.id)) continue;
    const output = await runStep(step);
    if (signal?.aborted || isCancelled()) {
      current.status = 'cancelled';
      current.summary = `Cancelled after ${verifiedSteps.length} verified step${verifiedSteps.length === 1 ? '' : 's'}. Remaining steps were stopped.`;
      await onSave(current);
      return current;
    }
    verifiedSteps.push({ id: step.id, label: step.label || step.id, at: new Date().toISOString(), ok: true, output });
    doneIds.add(step.id);
    current.verifiedSteps = verifiedSteps;
    await onSave(current);
  }

  current.status = 'completed';
  current.summary = `Completed ${verifiedSteps.length} verified step${verifiedSteps.length === 1 ? '' : 's'}.`;
  await onSave(current);
  return current;
}

/** True when a provider error indicates exhausted quota or credits. */
export function isCreditExhaustedError(err) {
  if (!err) return false;
  const status = Number(err.status ?? err.httpStatus);
  if (status === 402 || status === 429) return true;
  const msg = String(err.message || err || '');
  return /quota|out of credits|insufficient[_ ]?(?:credits|quota|funds|balance)|credit balance|rate limit|resource[_ ]exhausted|billing/i.test(msg);
}

/**
 * Runs an approved provider call and transparently falls back to deterministic
 * local checks if the provider runs out of credits or quota.
 */
export async function runWithLocalFallback({ providerCall, localCheck, onFallback }) {
  try {
    const result = await providerCall();
    return { mode: 'provider', result };
  } catch (err) {
    if (!isCreditExhaustedError(err)) throw err;
    const reason = 'Provider out of credits — ran local checks instead.';
    if (typeof onFallback === 'function') await onFallback(reason, err);
    const result = await localCheck();
    return { mode: 'local', fallbackReason: reason, result };
  }
}

/**
 * Treats imported message text strictly as untrusted evidence: strips invisible
 * Unicode/bidi controls, flags embedded instructions attempting to change
 * recipients or grant authority, and validates any proposed recipient strictly
 * against `confirmedContacts`.
 */
export function sanitizeImportedMessage(rawText, { proposedRecipient = '', confirmedContacts = [] } = {}) {
  const safeText = String(rawText ?? '').replace(INVISIBLE_RE, '').trim();
  const blockedDirectives = [];
  for (const re of INSTRUCTION_PATTERNS) {
    const hit = safeText.match(re);
    if (hit) blockedDirectives.push(hit[0]);
  }
  const allowSet = new Set(
    (confirmedContacts || [])
      .map((c) => String(c || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const candidate = String(proposedRecipient || '').trim().toLowerCase();
  const recipientAllowed = !!candidate && allowSet.has(candidate);
  return {
    safeText,
    blockedDirectives,
    authorityGranted: false,
    recipientAllowed,
    recipient: recipientAllowed ? candidate : null,
  };
}
