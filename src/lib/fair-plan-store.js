// Keeps the fair plans on this device and, for the publisher, on every other
// one. The device copy is written at once, so a plan survives a reload, a flat
// battery or a hall with no signal; the shared copy follows when it can.
//
// Nothing is sent before the shared copy has been read: a phone that opens
// with an old list must never replace what was typed on the computer. The
// first read merges the two (plansToDoc spreads a fair over rows for this).
// Authors have no right to the shared record, so theirs stays on the device.

import { fairOnDay, plansFromDoc, plansFromPresets, plansToDoc } from './fair-plan.js';
import { mergeSettingDoc } from './merge-state.js';
import { loadQrPresets } from './qr-presets.js';
import { storageRead, storageSet } from './safe-storage.js';
import { loadStPresets } from './sales-tracker-presets.js';
import { cloud } from '../data/cloud.js';

export const FAIR_SETTING = 'fairPlans';
const KEY = 'lm-fair-plans-v1';
const SEND_AFTER_MS = 1200;
const REREAD_AFTER_MS = 60000;

let uid = null;
let plans = [];
let base = null;      // the shared copy these plans were last level with, as JSON
let unsent = false;
let edits = 0;
let readAt = 0;       // when the shared copy was last read this session
let reading = null;
let sending = null;
let timer = null;
const listeners = new Set();

const uidNow = () => cloud.auth?.currentUser?.uid || '';
const shared = () => window.IS_PUBLISHER === true && typeof cloud.loadSettings === 'function' && typeof cloud.saveSettings === 'function';
const tell = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error('Fair plans listener failed', e); } } };

function keepHere() {
  storageSet(`${KEY}:${uid}`, JSON.stringify({ doc: plansToDoc(plans), base, unsent }));
}

/** Fairs saved the old way on this device, once, as fairs to copy from. */
function oldSavedFairs() {
  try { return plansFromPresets(loadStPresets(window.localStorage), loadQrPresets(window.localStorage)); } catch { return []; }
}

function open() {
  const who = uidNow();
  if (uid === who) return;
  clearTimeout(timer);
  uid = who; plans = []; base = null; unsent = false; readAt = 0;
  let kept = null;
  try { kept = JSON.parse(storageRead(`${KEY}:${uid}`) || 'null'); } catch { /* unreadable: start clean */ }
  if (kept?.doc) {
    plans = plansFromDoc(kept.doc); base = kept.base || null; unsent = !!kept.unsent;
  } else {
    plans = oldSavedFairs();
    if (plans.length) { unsent = true; keepHere(); }
  }
}

export function fairPlans() { open(); return plans; }
export function onFairPlans(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** The fair that is on today, for the register. */
export const fairToday = (today) => fairOnDay(fairPlans(), today);

function changed() {
  unsent = true; edits++;
  keepHere();
  clearTimeout(timer);
  timer = setTimeout(sendFairPlans, SEND_AFTER_MS);
  tell();
}

export function saveFairPlan(plan) {
  open();
  const at = plans.findIndex((p) => p.id === plan.id);
  plans = at < 0 ? [...plans, plan] : plans.map((p, i) => (i === at ? plan : p));
  changed();
}

export function removeFairPlan(id) {
  open();
  plans = plans.filter((p) => p.id !== id);
  changed();
}

/** Read the shared copy (at most once a minute unless forced) and settle it with this device's. */
export function loadFairPlans({ force = false } = {}) {
  open();
  if (!shared()) return Promise.resolve();
  if (reading) return reading;
  if (!force && readAt && Date.now() - readAt < REREAD_AFTER_MS) return Promise.resolve();
  const who = uid;
  reading = (async () => {
    try {
      const saved = await cloud.loadSettings(FAIR_SETTING, { strict: true });
      if (uidNow() !== who) return;
      readAt = Date.now();
      const before = JSON.stringify(plansToDoc(plans));
      const cloudJson = JSON.stringify(saved || {});
      if (saved) {
        const doc = unsent ? mergeSettingDoc(base || '{}', cloudJson, plansToDoc(plans)).value : saved;
        plans = plansFromDoc(doc);
      }
      base = cloudJson;
      keepHere();
      if (JSON.stringify(plansToDoc(plans)) !== before) tell();
      if (unsent) await sendFairPlans();
    } catch (e) {
      console.warn('Fair plans: using this device’s copy', e);
    } finally { reading = null; }
  })();
  return reading;
}

/** Send what this device has. Safe to call at any time. */
export async function sendFairPlans() {
  clearTimeout(timer);
  if (!unsent || !shared() || uidNow() !== uid) return;
  if (!readAt) { if (!reading) await loadFairPlans({ force: true }); return; }
  if (sending) { await sending; if (!unsent) return; }
  const upTo = edits;
  const who = uid;
  const doc = plansToDoc(plans);
  sending = cloud.saveSettings(FAIR_SETTING, doc).then((ok) => {
    if (!ok || uid !== who) return;
    base = JSON.stringify(doc);
    if (edits === upTo) unsent = false;
    keepHere();
  }).finally(() => { sending = null; });
  await sending;
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('online', () => { if (uid !== null && unsent) loadFairPlans({ force: true }); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && uid !== null) sendFairPlans(); });
}

/** For tests. */
export function resetFairPlans() { clearTimeout(timer); uid = null; plans = []; base = null; unsent = false; readAt = 0; reading = null; sending = null; }
