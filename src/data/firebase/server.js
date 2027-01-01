// The app's own server functions, the rows waiting to go to the Google Sheet, and what the server is set up to do.
import { doc, fns, fs, getDoc, getDocFromServer, httpsCallable, isPublisher, mustBePublisher, setDoc } from './sdk.js';

export const callServer = async (fnName, data = {}) => {
  // The AI thinks before it answers, so `money` waits as long as the server allows (120 s).
  const callable = httpsCallable(fns, fnName, fnName === 'money' ? { timeout: 125000 } : undefined);
  const res = await callable(data);
  return res.data;
};

export const writeSheetsOutbox = async (sheetsId, payload) => {
  if (!isPublisher()) return { skipped: true };
  const id = String(sheetsId || '').trim();
  if (!id) throw new Error('Missing sheetsId for outbox');
  const now = Date.now();
  await setDoc(doc(fs, 'sheetsOutbox', id), {
    sheetsId: id,
    payload,
    status: 'pending',
    attempts: 0,
    nextTryAt: now,
    lastError: '',
    updatedAt: now,
    createdAt: now,
    source: 'client',
  });
  return { ok: true, id };
};

// A sent row is deleted from the outbox, so a missing one has reached the Sheet.
// Read from the server: an offline cache cannot tell "sent" from "never seen".
export const sheetsOutboxState = async (sheetsId) => {
  if (!isPublisher()) return null;
  const snap = await getDocFromServer(doc(fs, 'sheetsOutbox', String(sheetsId)));
  if (!snap.exists()) return 'sent';
  return snap.data()?.status === 'failed' ? 'failed' : 'pending';
};

export const readOpsState = async (docId) => {
  if (!isPublisher()) return null;
  const snap = await getDoc(doc(fs, 'opsState', docId));
  return snap.exists() ? (snap.data() || null) : null;
};

export const readBackendRoutes = async () => {
  if (!isPublisher()) return {};
  const snap = await getDoc(doc(fs, 'settings', 'backendRoutes'));
  return snap.exists() ? (snap.data() || {}) : {};
};

export const saveBackendRoutes = async (routes) => {
  mustBePublisher();
  await setDoc(doc(fs, 'settings', 'backendRoutes'), { ...routes, updatedAt: Date.now() }, { merge: true });
  return true;
};

/**
 * What the owner set up for the server: the Google Sheet it writes to, how mail goes out, and which AI it asks.
 * @typedef {{ spreadsheetId?: string, spreadsheetUrl?: string, mailProvider?: string, mailFrom?: string, mailFromName?: string,
 *   mailDomain?: string, mailRegion?: string, geminiModel?: string, openRouterModel?: string, plaidEnv?: string }} CloudConfig
 */

/** @returns {Promise<CloudConfig>} */
export const readCloudConfig = async () => {
  if (!isPublisher()) return {};
  const snap = await getDoc(doc(fs, 'settings', 'cloudConfig'));
  return snap.exists() ? (snap.data() || {}) : {};
};

export const saveCloudConfig = async (cfg) => {
  mustBePublisher();
  await setDoc(doc(fs, 'settings', 'cloudConfig'), { ...cfg, updatedAt: Date.now() }, { merge: true });
  return true;
};
