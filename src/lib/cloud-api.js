// Unified client transport for Firebase Cloud Functions v2,
// per-feature rollback routing (`settings/backendRoutes`), idempotency keys,
// and the offline-safe Firestore `sheetsOutbox` helper.
import { isTestProfileActive } from './test-profile.js';
import { cloud } from '../data/cloud.js';

export const CLOUD_REGION = 'us-central1';
export const CLOUD_PROJECT_ID = 'lyricalmyrical-37c46';
export const GOOGLE_AUTH_URL = `https://${CLOUD_REGION}-${CLOUD_PROJECT_ID}.cloudfunctions.net/googleAuth`;
export const RUNTIME_SERVICE_ACCOUNT = `inventory-functions@${CLOUD_PROJECT_ID}.iam.gserviceaccount.com`;

export const BACKEND_FEATURES = [
  { key: 'shipping', label: 'Shipping & store proxies', hint: 'Canada Post, Chit Chats, Zonos, Big Cartel API, receipt links' },
  { key: 'plaid', label: 'Bank connections (Plaid)', hint: 'Bank Check sync, connect, and disconnect' },
  { key: 'receiptAi', label: 'Receipt AI extraction', hint: 'Gemini + OpenRouter invoice reader and pre-scan self-test' },
  { key: 'mail', label: 'Email delivery', hint: 'Publisher alerts, author payments, Open Call & mailing-list campaigns' },
  { key: 'gmail', label: 'Gmail & Open Call scans', hint: 'Email Receipt Import, Receipts & Shippo searches, Big Cartel & Open Call scans' },
  { key: 'sheets', label: 'Google Sheets sync', hint: 'Outbox writes, book-tab reads, reset, prune & rename' },
];

const NON_RETRYABLE_CODES = new Set([
  'functions/permission-denied',
  'functions/unauthenticated',
  'functions/invalid-argument',
  'functions/failed-precondition',
  'functions/not-found',
  'functions/already-exists',
  'permission-denied',
  'unauthenticated',
  'invalid-argument',
  'failed-precondition',
  'not-found',
  'already-exists',
]);

let _routesCache = {};
let _routesLoaded = false;

export function getCachedBackendRoutes() {
  return { ..._routesCache };
}

export async function loadBackendRoutes() {
  if (typeof window === 'undefined' || typeof cloud.readBackendRoutes !== 'function') {
    return _routesCache;
  }
  try {
    const raw = await cloud.readBackendRoutes();
    _routesCache = raw && typeof raw === 'object' ? { ...raw } : {};
    _routesLoaded = true;
  } catch (_) { /* keep cached routes */ }
  return _routesCache;
}

/**
 * Returns `'cloud'` when a feature is switched onto Firebase Cloud Functions v2,
 * or `'appsScript'` (safe default until secrets & OAuth are configured).
 */
export function routeFor(feature) {
  return _routesCache[feature] === 'cloud' ? 'cloud' : 'appsScript';
}

export function isCloudRoute(feature) {
  return routeFor(feature) === 'cloud';
}

export function hasBackend(feature, legacyUrl = '') {
  return isCloudRoute(feature) || Boolean(legacyUrl);
}

export function isRoutesLoaded() {
  return _routesLoaded;
}

export function setRoutesCacheForTest(routes = {}) {
  _routesCache = { ...routes };
  _routesLoaded = true;
}

/**
 * Distinguishes retryable network/5xx errors from permanent auth or validation errors.
 */
export function isRetryableCloudError(err) {
  const code = String(err?.code || '').toLowerCase();
  if (NON_RETRYABLE_CODES.has(code)) return false;
  return true;
}

export function makeIdempotencyKey(prefix = 'op') {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${rand}`;
}

/**
 * Calls a Firebase Cloud Function v2 callable endpoint (`shipping`, `money`, `mail`, `gmail`, `sheets`).
 * Automatically blocked inside the Test Profile.
 */
export async function callCloud(fnName, op, payload = {}, opts = {}) {
  if (isTestProfileActive()) {
    throw new Error('Cloud Functions are not called in the Test Profile');
  }
  if (typeof window === 'undefined' || typeof cloud.callServer !== 'function') {
    throw new Error('Firebase Cloud Functions client is not ready yet');
  }
  const req = { op, payload };
  if (opts.idempotencyKey) req.idempotencyKey = String(opts.idempotencyKey);
  return cloud.callServer(fnName, req);
}

let _drainTimer = null;

/**
 * Queues a single Google Sheet mutation in the offline-safe Firestore `sheetsOutbox`
 * collection and schedules a debounced server drain (`sheets` callable).
 */
export async function queueSheetsOutbox(sheetsId, payload) {
  if (isTestProfileActive() || typeof window === 'undefined' || typeof cloud.writeSheetsOutbox !== 'function') {
    return { skipped: true };
  }
  const out = await cloud.writeSheetsOutbox(sheetsId, payload);
  if (_drainTimer) clearTimeout(_drainTimer);
  _drainTimer = setTimeout(() => {
    _drainTimer = null;
    void callCloud('sheets', 'drain').catch(() => { /* 15-min tick picks up stragglers */ });
  }, 1500);
  return out;
}

/**
 * Extracts a clean Google Sheets spreadsheet ID from a URL or raw ID string.
 */
export function extractSpreadsheetId(input) {
  const s = String(input || '').trim();
  const match = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  return /^[a-zA-Z0-9-_]{20,}$/.test(s) ? s : '';
}
