// Enterprise Statement-Cycle Reconciliation, Account Summary, Period Lock,
// Discrepancy Diagnostics, and Audit Trail (pure, integer-cent math).

import { toCents, fromCents } from './cents.js';
import { accountOf } from './bank-combine.js';
import { prettyShop } from './bank-names.js';

export const AUDIT_LOG_CAP = 500;

/**
 * Determine whether an account acts as a credit card / liability (charges
 * increase balance, payments reduce balance) vs a bank / checking asset.
 * @param {string} accountName
 * @param {Record<string, any>} [accountMeta]
 * @returns {'credit' | 'checking'}
 */
export function accountKindOf(accountName, accountMeta = {}) {
  const meta = accountMeta?.[accountName];
  if (meta?.kind === 'credit' || meta?.kind === 'checking') return meta.kind;
  const lower = String(accountName || '').toLowerCase();
  if (/\b(credit|visa|mastercard|amex|card)\b/.test(lower)) return 'credit';
  return 'checking';
}

/**
 * Signed balance change in cents for one non-copy line inside `accountKind`.
 * Bank feed lines store charges/outflows as positive (`+`) and deposits/credits
 * as negative (`-`):
 *   - Checking/Asset: deposit adds (`-lineCents`), charge subtracts (`-lineCents`)
 *   - Credit Card/Liability: charge adds (`+lineCents`), payment subtracts (`+lineCents`)
 * @param {any} line
 * @param {'credit' | 'checking'} [accountKind]
 * @returns {number}
 */
export function lineBalanceDeltaCents(line, accountKind = 'checking') {
  const c = toCents(line?.amount);
  return accountKind === 'credit' ? c : -c;
}

/**
 * Map every locked-reconciliation line ID to its locking reconciliation object.
 * @param {Record<string, any>} reconciliations
 * @returns {Map<string, any>}
 */
export function reconciledLineMap(reconciliations = {}) {
  const map = new Map();
  for (const recon of Object.values(reconciliations || {})) {
    if (!recon || recon.status !== 'locked' || !Array.isArray(recon.clearedIds)) continue;
    for (const id of recon.clearedIds) {
      map.set(String(id), recon);
    }
  }
  return map;
}

/**
 * True when `lineId` is locked in a finished reconciliation period.
 * @param {string} lineId
 * @param {Record<string, any>} reconciliations
 * @returns {boolean}
 */
export function isLineReconciled(lineId, reconciliations = {}) {
  if (!lineId) return false;
  return reconciledLineMap(reconciliations).has(String(lineId));
}

/**
 * Checks whether a record (expense, bank line, or proposed edit) falls inside
 * a locked Bank Check reconciliation period.
 *
 * Matches either:
 *   1. An explicit `bankLine` (or `id` when `isBankLine` is true) cleared in a
 *      locked reconciliation; or
 *   2. An explicit `bankAccount` / `account` whose latest locked statement date
 *      is on or after the record's ISO `date`.
 *
 * Returns `{ recon, reason }` when blocked, or `null` when allowed.
 * @param {Record<string, any>} record
 * @param {{ reconciliations?: Record<string, any> } | null | undefined} bankData
 * @param {{ isBankLine?: boolean }} [opts]
 * @returns {{ recon: any, reason: string } | null}
 */
export function lockedBankPeriodFor(record, bankData, { isBankLine = false } = {}) {
  if (!record || typeof record !== 'object') return null;
  const reconciliations = bankData?.reconciliations;
  if (!reconciliations || typeof reconciliations !== 'object') return null;

  const reconMap = reconciledLineMap(reconciliations);
  const lineId = record.bankLine || (isBankLine ? record.id : '');
  if (lineId) {
    const lockedRecon = reconMap.get(String(lineId));
    if (lockedRecon) {
      const label = [lockedRecon.account, lockedRecon.statementDate].filter(Boolean).join(' · ') || lockedRecon.id;
      return {
        recon: lockedRecon,
        reason: `Locked bank reconciliation period (${label}). Reopen that period in Bank Check before changing this record.`,
      };
    }
  }

  const account = String(record.bankAccount || record.account || '').trim();
  const date = String(record.date || '').slice(0, 10);
  if (account && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const latest = latestLockedReconciliation(reconciliations, account);
    const stmtDate = String(latest?.statementDate || '').slice(0, 10);
    if (latest && /^\d{4}-\d{2}-\d{2}$/.test(stmtDate) && date <= stmtDate) {
      const label = [latest.account, stmtDate].filter(Boolean).join(' · ');
      return {
        recon: latest,
        reason: `Date ${date} falls inside the locked bank reconciliation period (${label}). Reopen that period in Bank Check before recording this entry.`,
      };
    }
  }

  return null;
}

/**
 * Return the most recent locked reconciliation for an account, or null.
 * @param {Record<string, any>} reconciliations
 * @param {string} account
 * @returns {any | null}
 */
export function latestLockedReconciliation(reconciliations = {}, account) {
  const locked = Object.values(reconciliations || {})
    .filter(r => r && r.status === 'locked' && String(r.account || '') === String(account || ''))
    .sort((a, b) => {
      const d = String(b.statementDate || '').localeCompare(String(a.statementDate || ''));
      if (d !== 0) return d;
      return (Number(b.lockedAt) || 0) - (Number(a.lockedAt) || 0);
    });
  return locked[0] || null;
}

/**
 * Build QuickBooks-style account summary cards with Register Balance,
 * unreviewed counts, reconciled progress, and last lock info.
 * @param {any[]} lines
 * @param {Record<string, any>} [reconciliations]
 * @param {Record<string, any>} [accountMeta]
 * @param {object} [workflow]
 * @param {Set<string>} [workflow.unreviewedOutIds]
 * @param {Set<string>} [workflow.unreviewedInIds]
 * @param {Set<string> | null} [workflow.copyIds]
 * @returns {Array<any>}
 */
export function summarizeAccounts(
  lines = [],
  reconciliations = {},
  accountMeta = {},
  { unreviewedOutIds = new Set(), unreviewedInIds = new Set(), copyIds = null } = {},
) {
  const byAcc = new Map();
  for (const l of lines || []) {
    if (!l || l.isCopy || (copyIds instanceof Set && copyIds.has(l.id))) continue;
    const acc = String(accountOf(l).name || 'Bank');
    if (!byAcc.has(acc)) byAcc.set(acc, []);
    byAcc.get(acc).push(l);
  }
  for (const acc of Object.keys(accountMeta || {})) {
    if (acc && !byAcc.has(acc)) byAcc.set(acc, []);
  }
  for (const r of Object.values(reconciliations || {})) {
    if (r?.account && !byAcc.has(r.account)) byAcc.set(r.account, []);
  }

  const reconMap = reconciledLineMap(reconciliations);
  const summaries = [];

  for (const [account, accLines] of byAcc.entries()) {
    const kind = accountKindOf(account, accountMeta);
    const meta = accountMeta?.[account] || {};
    const lastLocked = latestLockedReconciliation(reconciliations, account);

    const anchorBalance = lastLocked
      ? Number(lastLocked.endingBalance || 0)
      : Number(meta.openingBalance || 0);
    const anchorDate = lastLocked
      ? String(lastLocked.statementDate || '')
      : String(meta.openingDate || '');
    const anchorSet = Boolean(lastLocked) || (meta.openingBalance != null && meta.openingBalance !== '');

    let deltaCents = 0;
    let unreviewedOut = 0;
    let unreviewedIn = 0;
    let reconciledCount = 0;
    let lastSyncDate = '';

    for (const l of accLines) {
      const d = String(l.date || '').slice(0, 10);
      if (d > lastSyncDate) lastSyncDate = d;
      if (reconMap.has(l.id)) reconciledCount++;
      if (unreviewedOutIds.has(l.id)) unreviewedOut++;
      if (unreviewedInIds.has(l.id)) unreviewedIn++;

      if (lastLocked) {
        if (!reconMap.has(l.id) && (!anchorDate || d >= anchorDate)) {
          deltaCents += lineBalanceDeltaCents(l, kind);
        }
      } else if (!anchorDate || d >= anchorDate) {
        deltaCents += lineBalanceDeltaCents(l, kind);
      }
    }

    const baseCents = toCents(anchorBalance);
    const registerBalance = fromCents(baseCents + deltaCents);

    summaries.push({
      account,
      accountKind: kind,
      registerBalance,
      openingBalance: fromCents(baseCents),
      openingDate: anchorDate,
      hasAnchor: anchorSet,
      totalLines: accLines.length,
      reconciledCount,
      unreviewedOut,
      unreviewedIn,
      unreviewedCount: unreviewedOut + unreviewedIn,
      lastSyncDate,
      lastLockedRecon: lastLocked,
    });
  }

  return summaries.sort((a, b) => String(a.account).localeCompare(String(b.account)));
}

/**
 * Filter and sort lines eligible for a statement reconciliation up to `statementDate`.
 * @param {any[]} lines
 * @param {string} account
 * @param {string} statementDate
 * @param {Record<string, any>} [reconciliations]
 * @param {{ activeReconId?: string, includeLockedOther?: boolean, copyIds?: Set<string> | null }} [opts]
 * @returns {Array<{ line: any, lockedByOther: boolean, lockedRecon: any | null }>}
 */
export function reconcilableLines(
  lines = [],
  account,
  statementDate,
  reconciliations = {},
  { activeReconId = '', includeLockedOther = false, copyIds = null } = {},
) {
  const cutoff = String(statementDate || '9999-12-31').slice(0, 10);
  const reconMap = reconciledLineMap(reconciliations);
  const rows = [];

  for (const line of lines || []) {
    if (!line || line.isCopy || (copyIds instanceof Set && copyIds.has(line.id))) continue;
    if (account && String(accountOf(line).name) !== String(account)) continue;
    const d = String(line.date || '').slice(0, 10);
    if (d && d > cutoff) continue;

    const lockedRecon = reconMap.get(String(line.id)) || null;
    const lockedByOther = Boolean(lockedRecon && String(lockedRecon.id) !== String(activeReconId));
    if (lockedByOther && !includeLockedOther) continue;

    rows.push({ line, lockedByOther, lockedRecon });
  }

  return rows.sort((a, b) => {
    const dc = String(a.line.date || '').localeCompare(String(b.line.date || ''));
    return dc !== 0 ? dc : String(a.line.id || '').localeCompare(String(b.line.id || ''));
  });
}

/**
 * Compute exact integer-cent reconciliation totals and $0.00 balance status.
 * @param {object} params
 * @param {Array<{ line?: any } | any>} params.rows
 * @param {Set<string> | string[]} params.clearedIds
 * @param {number | string} params.openingBalance
 * @param {number | string} params.endingBalance
 * @param {'checking' | 'credit'} [params.accountKind]
 */
export function computeReconciliation({
  rows = [],
  clearedIds = [],
  openingBalance = 0,
  endingBalance = 0,
  accountKind = 'checking',
}) {
  const clearedSet = clearedIds instanceof Set ? clearedIds : new Set((clearedIds || []).map(String));
  const openingCents = toCents(openingBalance);
  const endingCents = toCents(endingBalance);

  let netClearedCents = 0;
  let clearedInflowsCents = 0;
  let clearedOutflowsCents = 0;
  let clearedCount = 0;
  const clearedLines = [];
  const unclearedLines = [];

  for (const entry of rows || []) {
    const line = entry?.line || entry;
    if (!line || !line.id) continue;
    if (clearedSet.has(String(line.id))) {
      clearedCount++;
      clearedLines.push(line);
      const rawCents = toCents(line.amount);
      if (rawCents < 0) clearedInflowsCents += Math.abs(rawCents);
      else clearedOutflowsCents += rawCents;
      netClearedCents += lineBalanceDeltaCents(line, accountKind);
    } else {
      unclearedLines.push(line);
    }
  }

  const clearedBalanceCents = openingCents + netClearedCents;
  const differenceCents = endingCents - clearedBalanceCents;

  return {
    accountKind,
    openingBalance: fromCents(openingCents),
    endingBalance: fromCents(endingCents),
    openingCents,
    endingCents,
    clearedInflows: fromCents(clearedInflowsCents),
    clearedOutflows: fromCents(clearedOutflowsCents),
    clearedInflowsCents,
    clearedOutflowsCents,
    netClearedCents,
    clearedBalance: fromCents(clearedBalanceCents),
    clearedBalanceCents,
    difference: fromCents(differenceCents),
    differenceCents,
    isBalanced: differenceCents === 0,
    clearedCount,
    unclearedCount: unclearedLines.length,
    clearedLines,
    unclearedLines,
  };
}

/**
 * Smart selection helper: selects all eligible non-locked statement lines up to `statementDate`.
 */
export function autoSelectStatementLines(rows = []) {
  const out = [];
  for (const entry of rows) {
    const line = entry?.line || entry;
    if (!line || entry?.lockedByOther) continue;
    out.push(String(line.id));
  }
  return out;
}

/**
 * QuickBooks-style discrepancy detector when Difference != $0.00.
 * @param {number} differenceCents
 * @param {Array<{ line?: any } | any>} rows
 * @param {Set<string> | string[]} clearedIds
 * @returns {Array<{ kind: string, message: string, lineId?: string }>}
 */
export function diagnoseReconDifference(differenceCents, rows = [], clearedIds = []) {
  if (!differenceCents || differenceCents === 0) return [];
  const clearedSet = clearedIds instanceof Set ? clearedIds : new Set((clearedIds || []).map(String));
  const absDiff = Math.abs(differenceCents);
  const hints = [];

  for (const entry of rows || []) {
    const line = entry?.line || entry;
    if (!line) continue;
    const label = line.shop || prettyShop(line.description) || line.description || line.id;
    const absLine = Math.abs(toCents(line.amount));
    const isCleared = clearedSet.has(String(line.id));
    if (!isCleared && absLine === absDiff) {
      hints.push({
        kind: 'uncleared_exact',
        lineId: line.id,
        message: `Uncleared ${line.date || ''} "${label}" matches the exact $${fromCents(absDiff).toFixed(2)} difference.`,
      });
    } else if (absDiff % 2 === 0 && absLine === absDiff / 2) {
      hints.push({
        kind: 'sign_flip',
        lineId: line.id,
        message: `"${label}" ($${fromCents(absLine).toFixed(2)}) is half the difference — check if a charge/deposit was entered with the opposite sign or account type.`,
      });
    }
  }

  if (hints.length === 0 && absDiff >= 9 && absDiff % 9 === 0) {
    hints.push({
      kind: 'transposition',
      message: `The $${fromCents(absDiff).toFixed(2)} difference is divisible by 9 — check for two swapped digits in the ending balance (e.g. 54 vs 45).`,
    });
  }

  if (hints.length === 0) {
    hints.push({
      kind: 'general',
      message: `Difference is $${fromCents(differenceCents).toFixed(2)}. Check your opening balance, statement closing date, or missing bank service fees/interest.`,
    });
  }

  return hints.slice(0, 5);
}

/** Zero equals zero before anything is typed in or ticked, which isn't a checked statement. */
export const nothingEntered = summary => !summary?.clearedCount && !summary?.openingCents && !summary?.endingCents;
export const NOTHING_ENTERED = 'Type in the balances from your statement and tick what is on it first.';

/**
 * Lock a reconciliation period. Refuses unless `summary.isBalanced` ($0.00 difference).
 * @param {any} recon
 * @param {ReturnType<typeof computeReconciliation>} summary
 * @param {{ now?: number, by?: string }} [opts]
 * @returns {{ recon?: any, error?: string }}
 */
export function lockReconciliation(recon, summary, { now = Date.now(), by = 'owner' } = {}) {
  if (!recon || !recon.account || !recon.statementDate) {
    return { error: 'Choose an account and statement closing date first.' };
  }
  if (!summary || !summary.isBalanced) {
    const diffStr = fromCents(summary?.differenceCents || 0).toFixed(2);
    return { error: `Difference must be $0.00 before finishing (currently $${diffStr}).` };
  }
  if (nothingEntered(summary)) return { error: NOTHING_ENTERED };
  const locked = {
    ...recon,
    id: String(recon.id || `rec_${String(recon.account).replace(/[^a-z0-9]/gi, '_')}_${recon.statementDate}`),
    status: 'locked',
    openingBalance: summary.openingBalance,
    endingBalance: summary.endingBalance,
    clearedIds: summary.clearedLines.map(l => String(l.id)),
    clearedCount: summary.clearedCount,
    unclearedCount: summary.unclearedCount,
    clearedInflows: summary.clearedInflows,
    clearedOutflows: summary.clearedOutflows,
    difference: 0,
    differenceCents: 0,
    lockedAt: now,
    lockedBy: by,
    at: now,
  };
  return { recon: locked };
}

/**
 * Reopen a locked reconciliation period (for audit-tracked adjustment).
 * @param {any} recon
 * @param {string} reason
 * @param {{ now?: number }} [opts]
 * @returns {any}
 */
export function reopenReconciliation(recon, reason = '', { now = Date.now() } = {}) {
  if (!recon) return null;
  return {
    ...recon,
    status: 'open',
    reopenedAt: now,
    reopenReason: String(reason || '').trim(),
    at: now,
  };
}

/**
 * Prepend an entry to the immutable Bank Check audit trail (capped at 500 items).
 * @param {any[]} auditLog
 * @param {{ id?: string, action: string, summary: string, account?: string, lineId?: string, reconId?: string, detail?: string, at?: number }} entry
 * @returns {any[]}
 */
export function appendAuditEntry(auditLog = [], entry) {
  const list = Array.isArray(auditLog) ? auditLog : [];
  if (!entry || !entry.action || !entry.summary) return list;
  const now = Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now();
  const next = {
    id: String(entry.id || `aud_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
    at: now,
    action: String(entry.action),
    summary: String(entry.summary),
    account: entry.account ? String(entry.account) : '',
    lineId: entry.lineId ? String(entry.lineId) : '',
    reconId: entry.reconId ? String(entry.reconId) : '',
    detail: entry.detail ? String(entry.detail) : '',
  };
  return [next, ...list].slice(0, AUDIT_LOG_CAP);
}

/**
 * Merge two audit logs cleanly across devices (newest first, deduped by id, capped).
 * @param {any[]} a
 * @param {any[]} b
 * @returns {any[]}
 */
export function mergeAuditLog(a = [], b = []) {
  const byId = new Map();
  for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!item || !item.id) continue;
    const prev = byId.get(item.id);
    if (!prev || (Number(item.at) || 0) >= (Number(prev.at) || 0)) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .slice(0, AUDIT_LOG_CAP);
}
