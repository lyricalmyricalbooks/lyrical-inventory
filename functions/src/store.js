import { getFirestore } from 'firebase-admin/firestore';
import { encryptSecret, decryptSecret } from './crypto.js';
import { PUBLISHER_EMAIL } from './config.js';
import { HttpsError } from 'firebase-functions/v2/https';

export function getDb(db) {
  return db || getFirestore();
}

export async function readDocJson(col, id, { db } = {}) {
  const snap = await getDb(db).collection(col).doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if (typeof data.data === 'string') {
    try { return JSON.parse(data.data); } catch { return null; }
  }
  return data;
}

export async function writeDoc(col, id, value, { db, merge = true } = {}) {
  await getDb(db).collection(col).doc(id).set(value, { merge });
}

export async function readCloudConfig(opts = {}) {
  const snap = await getDb(opts.db).collection('settings').doc('cloudConfig').get();
  return snap.exists ? (snap.data() || {}) : {};
}

export async function readPrivateJson(docId, encryptionKey, { db } = {}) {
  const snap = await getDb(db).collection('privateConfig').doc(docId).get();
  if (!snap.exists) return null;
  const raw = snap.data();
  if (!raw?.encrypted) return null;
  return JSON.parse(decryptSecret(raw.encrypted, encryptionKey));
}

export async function writePrivateJson(docId, value, encryptionKey, { db } = {}) {
  const encrypted = encryptSecret(JSON.stringify(value), encryptionKey);
  await getDb(db).collection('privateConfig').doc(docId).set({
    encrypted,
    updatedAt: Date.now(),
  });
}

export async function deletePrivateDoc(docId, { db } = {}) {
  await getDb(db).collection('privateConfig').doc(docId).delete();
}

export async function readSenderRules(opts = {}) {
  try {
    const data = await readDocJson('settings', 'receiptSenders', opts);
    if (!data) return { never: [], always: [] };
    const clean = (list) =>
      (Array.isArray(list) ? list : [])
        .map((d) => String(d || '').toLowerCase().trim())
        .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
        .slice(0, 500);
    return { never: clean(data.never), always: clean(data.always) };
  } catch {
    return { never: [], always: [] };
  }
}

export async function readAppBackupAiSettings(opts = {}) {
  try {
    const data = await readDocJson('settings', 'taxCenter', opts);
    const s = (data && data.settings) || {};
    return {
      key: String(s.openRouterKey || '').trim(),
      model: String(s.openRouterModel || '').trim(),
    };
  } catch {
    return { key: '', model: '' };
  }
}

/**
 * Checks whether a verified Firebase Auth token belongs to the publisher
 * or to a registered author listed in settings/bookOwners.authorEmails.
 */
export async function isRegisteredAuthorOrPublisher(auth, { db } = {}) {
  if (!auth?.token?.email || auth.token.email_verified !== true) return false;
  const email = String(auth.token.email).toLowerCase();
  if (email === PUBLISHER_EMAIL) return true;
  const snap = await getDb(db).collection('settings').doc('bookOwners').get();
  if (!snap.exists) return false;
  const authors = snap.data()?.authorEmails || {};
  const key = email.replaceAll('.', ',');
  return Object.prototype.hasOwnProperty.call(authors, key);
}

/**
 * Enforces verified publisher identity inside Firebase onCall handlers.
 */
export function assertCallablePublisher(request) {
  const email = String(request?.auth?.token?.email || '').toLowerCase();
  if (!request?.auth) {
    throw new HttpsError('unauthenticated', 'Sign in again (this action needs a signed-in account).');
  }
  if (request.auth.token?.email_verified !== true) {
    throw new HttpsError('permission-denied', 'Verified email required.');
  }
  if (email !== PUBLISHER_EMAIL) {
    throw new HttpsError('permission-denied', 'Publisher access required.');
  }
  return { uid: request.auth.uid, email };
}

/**
 * Enforces verified publisher or registered author inside Firebase onCall handlers.
 */
export async function assertCallableAuthorOrPublisher(request, opts = {}) {
  if (!request?.auth) {
    throw new HttpsError('unauthenticated', 'Sign in again (this action needs a signed-in account).');
  }
  if (request.auth.token?.email_verified !== true || !request.auth.token?.email) {
    throw new HttpsError('permission-denied', 'Verified email required.');
  }
  const ok = await isRegisteredAuthorOrPublisher(request.auth, opts);
  if (!ok) {
    throw new HttpsError('permission-denied', 'Only the publisher or a registered author may send alerts.');
  }
  return { uid: request.auth.uid, email: String(request.auth.token.email).toLowerCase() };
}

export async function writeEmailReceiptInbox(draft, { db } = {}) {
  const prefix = draft.source === 'gmail-addon' ? 'gmail_' : 'sweep_';
  const rawId = String(draft.gmailMessageId || Date.now()).replace(/[^A-Za-z0-9_-]/g, '_');
  const suffix = draft.receiptIndex ? `-${draft.receiptIndex}` : '';
  const docId = `${prefix}${rawId}${suffix}`;
  await getDb(db).collection('emailReceiptInbox').doc(docId).set({
    data: JSON.stringify(draft),
    ts: Date.now(),
    source: draft.source || 'hourly-sweep',
  });
  return docId;
}

/**
 * Simple per-caller sliding-window rate limiter stored in opsState/rateLimits.
 */
export async function checkRateLimit(bucket, limit, windowMs, { db, now = Date.now() } = {}) {
  const ref = getDb(db).collection('opsState').doc('rateLimits');
  return getDb(db).runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? (snap.data() || {}) : {};
    const entry = data[bucket] && typeof data[bucket] === 'object' ? data[bucket] : { start: now, count: 0 };
    const reset = now - entry.start >= windowMs;
    const count = reset ? 1 : entry.count + 1;
    const start = reset ? now : entry.start;
    if (count > limit) return false;
    tx.set(ref, { [bucket]: { start, count } }, { merge: true });
    return true;
  });
}

/**
 * Acquires a short distributed lease doc in opsState/<leaseId> to serialize
 * non-reentrant jobs (Sheets writes, scheduled sweeps) across Cloud Run instances.
 */
export async function withLease(leaseId, ttlMs, fn, { db, now = Date.now() } = {}) {
  const ref = getDb(db).collection('opsState').doc(leaseId);
  const token = `${now}-${Math.random().toString(36).slice(2, 10)}`;
  const acquired = await getDb(db).runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? (snap.data() || {}) : {};
    if (cur.until && cur.until > now) return false;
    tx.set(ref, { token, until: now + ttlMs, startedAt: now });
    return true;
  });
  if (!acquired) return { skipped: true };
  try {
    const result = await fn();
    return { skipped: false, result };
  } finally {
    try {
      await getDb(db).runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists && snap.data()?.token === token) {
          tx.set(ref, { token: '', until: 0, finishedAt: Date.now() });
        }
      });
    } catch { /* lease expires naturally via until */ }
  }
}
