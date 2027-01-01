// A quiet weekly test of the AI keys.
//
// The Google AI key and the OpenRouter backup key are only used when something
// is read: a receipt, an invoice, an email, a chat question. A key that expired
// in October was found out in November, mid-scan, by a failure. This asks each
// saved key once a week whether it still works, using the calls that cost
// nothing: Google's model list and OpenRouter's key report. Neither runs a model
// or touches a daily allowance.
//
// A refused key raises the usual card ("Google AI key needs attention") with a
// button to AI settings, and its row in Settings › Connections turns red. A
// working key clears both. Being offline, rate-limited or a Google outage says
// nothing about the key, so those are left alone and tried again next time.

import { getLocalStorage } from '../data/device.js';
import { noteIntegrationFailure, noteIntegrationSuccess } from './integration-watch.js';
import { browserWatchState, dueForCheck, startWatch } from './watch-schedule.js';

export const AI_KEY_CHECK_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const STAMP_KEY = 'lm-ai-key-checked';
const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/**
 * What one answer says about the key: 'ok', 'refused', or 'unknown' (offline,
 * busy, outage: not the key's fault, so nothing is said).
 */
export function keyVerdict(status, message = '') {
  const code = Number(status) || 0;
  if (code >= 200 && code < 300) return 'ok';
  if (code === 401 || code === 403) return 'refused';
  // Google answers a bad or expired key with 400 API_KEY_INVALID.
  if (code === 400 && /API key|API_KEY_INVALID|expired/i.test(String(message))) return 'refused';
  return 'unknown';
}

async function ask(fetchImpl, url, headers) {
  try {
    const res = await fetchImpl(url, { method: 'GET', headers });
    let message = '';
    if (!res.ok) {
      try { const body = await res.json(); message = body?.error?.message || ''; } catch (_) { /* not JSON */ }
    }
    return { status: res.status, message };
  } catch (e) {
    return { status: 0, message: String(e?.message || e) };
  }
}

function record(id, { status, message }) {
  const verdict = keyVerdict(status, message);
  if (verdict === 'ok') noteIntegrationSuccess(id);
  else if (verdict === 'refused') noteIntegrationFailure(id, { status: 401, message: message || `HTTP ${status}` });
  return verdict;
}

/**
 * Test the saved keys now. Returns { gemini, openrouter } with each verdict,
 * or 'none' for a key that isn't saved.
 */
export async function checkAiKeys({
  geminiKey = '',
  openRouterKey = '',
  fetchImpl = (typeof fetch === 'function' ? fetch.bind(globalThis) : null),
} = {}) {
  const out = { gemini: 'none', openrouter: 'none' };
  if (typeof fetchImpl !== 'function') return out;
  const google = String(geminiKey || '').trim();
  const backup = String(openRouterKey || '').trim();
  const [g, o] = await Promise.all([
    google ? ask(fetchImpl, GEMINI_MODELS_URL, { 'x-goog-api-key': google }) : null,
    backup ? ask(fetchImpl, OPENROUTER_KEY_URL, { Authorization: `Bearer ${backup}` }) : null,
  ]);
  if (g) out.gemini = record('gemini', g);
  if (o) out.openrouter = record('openrouter', o);
  return out;
}

let started = false;
let busy = false;

/**
 * Look once a week while the app is open. `settings` returns the saved
 * settings ({ geminiKey, openRouterKey }); it is read each time, so a key
 * changed in Settings is the one tested.
 */
export function startAiKeyWatch(settings, /** @type {{ store?: any, fetchImpl?: typeof fetch, now?: (...args: any[]) => any }} */ {
  store = getLocalStorage(),
  fetchImpl,
  now = () => Date.now(),
} = {}) {
  if (started || typeof window === 'undefined') return () => {};
  started = true;
  return startWatch(async () => {
    const s = (typeof settings === 'function' ? settings() : settings) || {};
    const configured = !!(s.geminiKey || s.openRouterKey);
    let last = 0;
    try { last = Number(store?.getItem(STAMP_KEY)) || 0; } catch (_) { /* blocked storage */ }
    const { online, visible } = browserWatchState();
    if (!dueForCheck({ lastCheckedAt: last, now: now(), intervalMs: AI_KEY_CHECK_EVERY_MS, online, configured, visible, busy })) return;
    busy = true;
    try {
      const result = await checkAiKeys({ geminiKey: s.geminiKey, openRouterKey: s.openRouterKey, fetchImpl });
      // An outage proves nothing, so the week starts again only after a real answer.
      if (result.gemini !== 'unknown' && result.openrouter !== 'unknown') {
        try { store?.setItem(STAMP_KEY, String(now())); } catch (_) { /* blocked storage */ }
      }
    } finally {
      busy = false;
    }
  }, { intervalMs: 60 * 60 * 1000 });
}

/** For tests. */
export function _resetAiKeyWatch() { started = false; busy = false; }
