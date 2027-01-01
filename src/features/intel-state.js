// The conversation with the AI: keeping it, and which AI answers.
import { BOOKS, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { readJson, storageRead, writeJson } from '../data/device.js';
import { AI_OFF, aiOff } from '../lib/ai-switch.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { claudeOn } from '../lib/claude-chat.js';
import { trimIntelHistory } from '../lib/intel-history.js';
import { vertexOn } from '../lib/vertex-chat.js';
import { attentionInput } from './attention.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { recognizedRevenueOf } from './dashboard.js';
import { _tcGetTripsSummaryAll } from './tax-records.js';
import { _tcBuildLedger } from './taxcentre.js';

/** The conversation. Every file of the chat reads and changes it here. */
export const intel = {
  // Displayed messages, and the Gemini turns behind them. Kept apart on purpose:
  // the transcript is what the publisher reads, the history is what the model is
  // re-sent, and they are not the same shape.
  messages: [],
  history: [],
  pending: false,
  abort: null,
  proposalSeq: 0,
  /** What the owner types on a card is kept with it, so it is what goes out and what is still there tomorrow. */
  wordsTimer: undefined,
  /** What was handed over with the question now being asked. */
  givenNow: null,
  // Whether the owner has reopened the full privacy card from its one-line summary.
  intelPrivacyDetailsOpen: false,
};

const THREAD_KEY = 'lm_intel_thread';
export const DISCLOSURE_KEY = 'lm_intel_disclosure_v1';
export const PROVIDER_KEY = 'lm_intel_provider';

// How much of the conversation is carried forward. Every earlier turn is
// re-sent on each question, tool results and all, so an unbounded thread would
// grow the request until it either costs the whole free-tier allowance or is
// refused outright. Eight turns holds up to four plain exchanges, fewer when an
// answer needed lookups: enough for a natural follow-up, while keeping every
// new question lean. The cut is only ever made where a question starts — see
// src/lib/intel-history.js for why a cut anywhere else breaks both providers.
export const HISTORY_LIMIT = 8;
export const INTEL_PROPOSALS = new Map();

export const $i = (id) => document.getElementById(id);

// ── PERSISTENCE ──────────────────────────────────────────────────────────────

export function loadIntelThread() {
  try {
    const saved = readJson(THREAD_KEY, null);
    if (!saved) return;
    intel.messages = Array.isArray(saved.messages) ? saved.messages : [];
    // Re-trimmed on the way in: a thread saved before trimming respected
    // question boundaries may start halfway through a tool exchange.
    intel.history = trimIntelHistory(saved.history, HISTORY_LIMIT);
    for (const p of (Array.isArray(saved.proposals) ? saved.proposals : [])) {
      // The app closed while a named button was being done, so nobody saw how it ended.
      if (p?.kind === 'press' && p.how === 'pressing') p.how = 'unsure';
      if (p && p.id) INTEL_PROPOSALS.set(p.id, p);
    }
    // Ids restart past the highest saved one, not the saved count — only the last
    // 20 batches are kept, so the count can sit below an id that still exists.
    intel.proposalSeq = [...INTEL_PROPOSALS.keys()].reduce((m, id) => Math.max(m, parseInt(String(id).replace(/^b/, ''), 10) || 0), INTEL_PROPOSALS.size);
  } catch (_) {
    // A corrupt thread is not worth blocking the panel over — start a fresh one.
    intel.messages = []; intel.history = [];
  }
}

export function saveIntelThread() {
  window.shopAgent?.changed(INTEL_PROPOSALS);
  writeJson(THREAD_KEY, {
    messages: intel.messages.slice(-40),
    history: trimIntelHistory(intel.history, HISTORY_LIMIT),
    proposals: [...INTEL_PROPOSALS.values()].slice(-20),
  });
}

export function disclosureAccepted() {
  return storageRead(DISCLOSURE_KEY) === 'yes';
}

/**
 * Which model the publisher wants answering: 'auto' (Gemini, falling back to
 * the backup on its own — the long-standing behaviour), or a manual pin to
 * one or the other. A value naming a provider that isn't configured anymore
 * is treated as 'auto' rather than refusing to answer.
 */
export function intelProviderPref() {
  const fallback = vertexOn(TAX_CENTER?.settings) ? 'vertex' : 'auto';
  const v = storageRead(PROVIDER_KEY);
  return v === 'vertex' || v === 'gemini' || v === 'backup' || v === 'claude' || v === 'auto' ? v : fallback;
}

// ── THE CONTEXT THE TOOLS READ ───────────────────────────────────────────────

/**
 * Assemble everything the tools need, from what the app already has loaded.
 *
 * No Firestore read happens here. loadAllBooks() has already hydrated `states`,
 * and the tax centre is in memory, which is why the read half of this panel
 * keeps working with no connection.
 */
export function intelContext() {
  let tripsSummary = {};
  let attentionSignals = null;
  try { tripsSummary = _tcGetTripsSummaryAll() || {}; } catch (_) { tripsSummary = {}; }
  try { attentionSignals = buildAttentionSignals(attentionInput()); } catch (_) { attentionSignals = null; }
  return {
    books: BOOKS,
    states,
    taxCenter: TAX_CENTER,
    tripsSummary,
    attentionSignals,
    expenseCategories: EXPENSE_CATEGORIES,
    buildLedger: (year) => _tcBuildLedger(year),
    recognizedRevenue: (s) => recognizedRevenueOf(s),
    now: new Date(),
  };
}
export const looseCards = (msg) => (msg.proposals || []).filter((id) => !(msg.plans || []).some((p) => p.batch === id || p.buttons?.includes(id)));

// ── BIGGER JOBS (agent/plans.js works them out; they are shown here) ──────────
export const planAt = (key) => intel.messages.findLastIndex((m) => m.plans?.some((p) => p.key === key));
export const findPlan = (key) => intel.messages[planAt(key)]?.plans.find((p) => p.key === key);

export function addProposal(batch) {
  const id = `b${++intel.proposalSeq}`;
  // `skipped` is the publisher's own unticking and lives with the batch, so
  // it survives a re-render and a reload the way the batch itself does.
  INTEL_PROPOSALS.set(id, { ...batch, id, status: 'open', skipped: batch.skipped || [] });
  return id;
}

/** Why the composer is unavailable right now, or '' when it is fine. */
/** A saved key is enough; a custom model is optional. */
export function backupProvider() {
  const key = TAX_CENTER?.settings?.openRouterKey?.trim();
  const model = TAX_CENTER?.settings?.openRouterModel?.trim() || 'openrouter/free';
  return key ? { key, model } : null;
}

export function intelBlocker() {
  if (aiOff()) return `${AI_OFF}. Your records, sales and orders work as usual.`;
  // Either provider is enough to answer a question. Requiring Google here would
  // mean a publisher whose Google key has been rotated or restricted cannot use
  // the panel at all, which is the exact situation the backup exists for.
  if (!vertexOn(TAX_CENTER?.settings) && !TAX_CENTER?.settings?.geminiKey && !backupProvider() && !claudeOn(TAX_CENTER?.settings)) {
    return 'Pick a Google Cloud Model Garden model in Settings › AI and receipts and this panel can start answering questions.';
  }
  if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) {
    return 'You are offline. Everything already asked is still here, but a new question needs a connection.';
  }
  return '';
}
