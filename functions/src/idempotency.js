import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getDb } from './store.js';

const DEFAULT_TTL_MS = 48 * 60 * 60 * 1000;

function keyDocId(scope, key) {
  return crypto.createHash('sha256').update(`${scope}:${key}`, 'utf8').digest('hex');
}

/**
 * Executes `fn` at most once per (scope, idempotencyKey) within 48 hours.
 * If the key is already completed, returns the stored result instead of running `fn` again.
 * Protects money-spending and sending actions (labels, refunds, transmits, emails, Plaid exchange).
 */
export async function runIdempotent(scope, idempotencyKey, fn, { db, ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  const cleanKey = String(idempotencyKey || '').trim();
  if (!cleanKey) {
    return { replayed: false, value: await fn() };
  }
  if (cleanKey.length > 200) {
    throw new Error('Invalid idempotency key');
  }
  const ref = getDb(db).collection('idempotencyKeys').doc(keyDocId(scope, cleanKey));
  const claim = await getDb(db).runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data() || {};
      if (data.state === 'done') return { hit: true, value: data.result };
      if (data.state === 'in_progress' && (data.lockUntil || 0) > now) {
        return { conflict: true };
      }
    }
    tx.set(ref, {
      scope,
      state: 'in_progress',
      lockUntil: now + 60_000,
      createdAt: now,
      expiresAt: Timestamp.fromMillis(now + ttlMs),
    });
    return { hit: false };
  });

  if (claim.hit) return { replayed: true, value: claim.value };
  if (claim.conflict) {
    const err = new Error('This request is already being processed. Wait a moment and check the result before retrying.');
    err.code = 'aborted';
    throw err;
  }

  let value;
  try {
    value = await fn();
  } catch (err) {
    // Allow retry only when the caller's handler failed before completing.
    await ref.delete().catch(() => {});
    throw err;
  }
  try {
    await ref.set({
      scope,
      state: 'done',
      result: value ?? null,
      finishedAt: Date.now(),
      expiresAt: Timestamp.fromMillis(now + ttlMs),
    });
  } catch (err) {
    // The label is bought or the email sent: an unsaved note about it must not be reported as a failure, or it is
    // done a second time.
    console.error('[idempotency] result not saved', err);
  }
  return { replayed: false, value };
}
