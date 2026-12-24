// The Intelligence panel — ask the books a question in plain English.
//
// Everything the model is told comes from tools that wrap the app's own
// aggregations (src/lib/publisher-intel-tools.js), so an answer here and the
// screen it came from cannot disagree about a figure. The model never sees the
// Firestore documents, only tool results, and it cannot write: a correction it
// suggests is staged as a card the publisher approves, and the write then goes
// through the ordinary save path with its offline queue and merge intact.
//
// Publisher only. The tab is hidden for authors and switchTab redirects them,
// but the boundary that actually matters is firestore.rules — settings/taxCenter
// (the key AND every business expense) is on the publisher-only denylist there,
// so an author session cannot read any of this whatever the UI does.

import { AI_OFF, aiOff } from '../lib/ai-switch.js';
import {
  TAX_CENTER,
  attentionInput,
  isAuthor,
  isPublisherSession,
  saveCatalogWithDeletions,
  saveState,
  showToast,
} from '../main.js';
import { BOOKS, states } from '../core/store.js';
import { bulkModes, previewBulk } from '../lib/intel-bulk.js';
import { recognizedRevenueOf } from './dashboard.js';
import { escapeHtml } from '../lib/html.js';
import { localDay } from '../lib/calendar-day.js';
import { confirmDialog } from '../lib/modal.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { INTEL_TOOL_SCHEMAS } from '../lib/publisher-intel-tools.js';
import { assistantRules } from '../agent/rules.js';
import { questionTools } from '../agent/toolset.js';
import { onScreen } from '../agent/jobs.js';
import { READ_THIS, givenBlock, givenSentHtml, shortGiven } from '../agent/given.js';
import { FACE } from '../agent/views/note-view.js';
import { entriesHtml } from '../agent/views/entries-view.js';
import { pressHtml } from '../agent/views/press-view.js';
import { planPress, pressGap, pressLine, sign } from '../agent/press-rules.js';
import { doPress, pressBlocked } from '../agent/press-saves.js';
import { lineText, moneyOf } from '../agent/entries.js';
import { bankFor, currentBankData, entriesContext, needsBank, readCard, readyBank, readySteps, saveEntries, takeBackEntries, whyNotBack } from '../agent/record-entries.js';
import { friendlyChatError, runIntelTurn } from '../lib/gemini-chat.js';
import { askGeminiOrBackup } from '../lib/gemini-quota.js';
import { friendlyOpenRouterError, runOpenRouterTurn } from '../lib/openrouter-chat.js';
import { claudeOn, friendlyClaudeError, runClaudeTurn, withClaude } from '../lib/claude-chat.js';
import { friendlyVertexError, runVertexTurn, shortVertexModelLabel, vertexOn } from '../lib/vertex-chat.js';
import { closeIntelExchange, trimIntelHistory } from '../lib/intel-history.js';
import { EXPENSE_CATEGORIES } from './receipts.js';
import { _tcBuildLedger, _tcGetTripsSummaryAll, saveTaxCenter } from './taxcentre.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';

const THREAD_KEY = 'lm_intel_thread';
const DISCLOSURE_KEY = 'lm_intel_disclosure_v1';
const PROVIDER_KEY = 'lm_intel_provider';

// How much of the conversation is carried forward. Every earlier turn is
// re-sent on each question, tool results and all, so an unbounded thread would
// grow the request until it either costs the whole free-tier allowance or is
// refused outright. Eight turns holds up to four plain exchanges, fewer when an
// answer needed lookups: enough for a natural follow-up, while keeping every
// new question lean. The cut is only ever made where a question starts — see
// src/lib/intel-history.js for why a cut anywhere else breaks both providers.
const HISTORY_LIMIT = 8;

// Displayed messages, and the Gemini turns behind them. Kept apart on purpose:
// the transcript is what the publisher reads, the history is what the model is
// re-sent, and they are not the same shape.
let INTEL_MESSAGES = [];
let INTEL_HISTORY = [];
const INTEL_PROPOSALS = new Map();
let intelPending = false;
let intelAbort = null;
let proposalSeq = 0;

const $i = (id) => document.getElementById(id);

// ── PERSISTENCE ──────────────────────────────────────────────────────────────

function loadIntelThread() {
  try {
    const saved = JSON.parse(localStorage.getItem(THREAD_KEY) || 'null');
    if (!saved) return;
    INTEL_MESSAGES = Array.isArray(saved.messages) ? saved.messages : [];
    // Re-trimmed on the way in: a thread saved before trimming respected
    // question boundaries may start halfway through a tool exchange.
    INTEL_HISTORY = trimIntelHistory(saved.history, HISTORY_LIMIT);
    for (const p of (Array.isArray(saved.proposals) ? saved.proposals : [])) {
      // The app closed while a named button was being done, so nobody saw how it ended.
      if (p?.kind === 'press' && p.how === 'pressing') p.how = 'unsure';
      if (p && p.id) INTEL_PROPOSALS.set(p.id, p);
    }
    // Ids restart past the highest saved one, not the saved count — only the last
    // 20 batches are kept, so the count can sit below an id that still exists.
    proposalSeq = [...INTEL_PROPOSALS.keys()].reduce((m, id) => Math.max(m, parseInt(String(id).replace(/^b/, ''), 10) || 0), INTEL_PROPOSALS.size);
  } catch (_) {
    // A corrupt thread is not worth blocking the panel over — start a fresh one.
    INTEL_MESSAGES = []; INTEL_HISTORY = [];
  }
}

function saveIntelThread() {
  window.shopAgent?.changed(INTEL_PROPOSALS);
  try {
    localStorage.setItem(THREAD_KEY, JSON.stringify({
      messages: INTEL_MESSAGES.slice(-40),
      history: trimIntelHistory(INTEL_HISTORY, HISTORY_LIMIT),
      proposals: [...INTEL_PROPOSALS.values()].slice(-20),
    }));
  } catch (_) {
    // Private browsing, or a full quota. The thread still works for this
    // session; only its survival across a reload is lost.
  }
}

function disclosureAccepted() {
  try { return localStorage.getItem(DISCLOSURE_KEY) === 'yes'; } catch (_) { return false; }
}

/**
 * Which model the publisher wants answering: 'auto' (Gemini, falling back to
 * the backup on its own — the long-standing behaviour), or a manual pin to
 * one or the other. A value naming a provider that isn't configured anymore
 * is treated as 'auto' rather than refusing to answer.
 */
function intelProviderPref() {
  const fallback = vertexOn(TAX_CENTER?.settings) ? 'vertex' : 'auto';
  try {
    const v = localStorage.getItem(PROVIDER_KEY);
    return v === 'vertex' || v === 'gemini' || v === 'backup' || v === 'claude' || v === 'auto' ? v : fallback;
  } catch (_) { return fallback; }
}

function setIntelProviderPref(value) {
  const allowed = value === 'vertex' || value === 'gemini' || value === 'backup' || value === 'claude' || value === 'auto';
  try { localStorage.setItem(PROVIDER_KEY, allowed ? value : (vertexOn(TAX_CENTER?.settings) ? 'vertex' : 'auto')); } catch (_) { /* still works this session */ }
  renderIntel();
}

// ── THE CONTEXT THE TOOLS READ ───────────────────────────────────────────────

/**
 * Assemble everything the tools need, from what the app already has loaded.
 *
 * No Firestore read happens here. loadAllBooks() has already hydrated `states`,
 * and the tax centre is in memory, which is why the read half of this panel
 * keeps working with no connection.
 */
function intelContext() {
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

/**
 * The tools and the rules for one question. Only the AI model that passed the practice may prepare changes, so a backup
 * (no `model`) can look things up and nothing more.
 */
function questionFor(model) {
  const turn = window.shopAgent?.turn(INTEL_TOOL_SCHEMAS, setIntelStatus, model) || questionTools({ tools: INTEL_TOOL_SCHEMAS });
  return {
    ...turn,
    systemInstruction: assistantRules({ today: localDay(), books: BOOKS, mayPrepare: turn.mayPrepare, website: turn.website, rules: turn.rules, corrections: turn.corrections }),
  };
}

// ── RENDERING ────────────────────────────────────────────────────────────────

/**
 * Model output is untrusted text and is escaped before anything else happens.
 *
 * Deliberately NOT parseMarkdownToHtml() from opencall.js: that one restores
 * `<span style>` and `<mark style>` from its input on purpose, which is right
 * for the Open Call template editor where the publisher wrote the text, and
 * wrong here where a remote service did. This only ever emits tags it wrote
 * itself, so nothing in the model's reply can become markup.
 */
function intelText(raw) {
  return escapeHtml(String(raw == null ? '' : raw))
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/^[-•]\s+/gm, '· ')
    .replace(/\n/g, '<br>');
}

/**
 * What the answer was worked out from, in the publisher's words.
 *
 * Shown on every answer rather than hidden behind a toggle: an assistant that
 * says "you made $4,120 at the fairs" is worth exactly as much as the reader's
 * confidence that it looked rather than guessed.
 */
function toolTrace(names, msg) {
  const backup = msg && msg.via === 'backup'
    ? `<span class="intel-via">answered by your backup model${msg.viaModel ? ` (${escapeHtml(msg.viaModel)})` : ''}</span>`
    : msg && msg.via === 'vertex'
    ? `<span class="intel-via">answered by ${escapeHtml(msg.viaModel ? shortVertexModelLabel(msg.viaModel) : 'DeepSeek V4.1 Flash')} (Cloud)</span>`
    : msg && msg.via === 'claude'
    ? '<span class="intel-via">answered by Claude</span>'
    : '';
  if (!names || !names.length) return backup ? `<div class="intel-trace">${backup}</div>` : '';
  const label = [...new Set(names)].map(n => TOOL_LABELS[n] || n).join(', ');
  return `<div class="intel-trace">Checked: ${escapeHtml(label)}${backup ? ` · ${backup}` : ''}</div>`;
}

/** Who answered, as the record names it. */
const AI_NAMES = { vertex: 'DeepSeek', openrouter: 'Backup AI', claude: 'Claude' };
const TOOL_LABELS = {
  queryLedger: 'the money ledger',
  querySales: 'sales history',
  queryExpenses: 'expenses',
  queryEvents: 'fairs and trips',
  queryCatalog: 'the catalogue and stock',
  findAnomalies: 'record checks',
  proposeEdits: 'changes for you to approve',
  recordEntries: 'entries for you to approve',
  lookUpRecords: 'single records',
  changeRecords: 'changes for you to approve',
  sortBank: 'changes for you to approve',
  changeSettings: 'changes for you to approve',
  prepareButton: 'a button for you to press',
  openCallStep: 'a button for you to press',
  readerStep: 'a button for you to press',
  shippingStep: 'a button for you to press',
  moneyStep: 'a button for you to press',
  tidyStep: 'a button for you to press',
  appStep: 'a button for you to press',
  planJob: 'both apps',
};

/**
 * A failed turn gets its own card — a rose accent and a "Try again" button —
 * instead of reading as an ordinary answer. The question that failed travels
 * with it via a data attribute rather than a JS string literal, so an
 * apostrophe or quote in what the publisher typed can never break the button.
 */
function intelErrorHtml(msg) {
  return `<div class="intel-error">
      <div class="intel-error-body">${intelText(msg.text)}</div>
      <button type="button" class="btn gold sm sys-target" data-question="${escapeHtml(msg.question || '')}"
        data-action="intel.retry" ${msg.question ? '' : 'disabled'}>Try again</button>
    </div>`;
}

function intelMessageHtml(msg, i) {
  const mine = msg.role === 'you';
  const isError = !mine && msg.isError;
  const body = mine ? (msg.given ? givenSentHtml(msg.given, escapeHtml) : '') + escapeHtml(msg.text) : intelText(msg.text);
  return `<article class="intel-msg ${mine ? 'is-you' : 'is-app'}${isError ? ' is-error' : ''}" id="intel-msg-${i}">
      ${mine ? '' : `<div class="intel-msg-avatar" aria-hidden="true">${FACE(36)}</div>`}
      <div class="intel-msg-content">
        <div class="intel-msg-who">${mine ? 'You' : 'Lyricalmyrical Intelligence'}</div>
        ${isError ? intelErrorHtml(msg) : `${body ? `<div class="intel-msg-body">${body}</div>` : ''}
        ${mine ? '' : toolTrace(msg.tools, msg)}
        ${mine || !body ? '' : `<div class="intel-msg-actions">
          <button type="button" class="intel-msg-action" data-action="intel.copy" aria-label="Copy this answer" title="Copy">⧉</button>
        </div>`}`}
        ${(msg.plans || []).map(plan => intelPlanHtml(plan, i)).join('')}
        ${(msg.proposals || []).filter(id => !(msg.plans || []).some(p => p.batch === id || p.buttons?.includes(id))).map(id => intelBatchHtml(INTEL_PROPOSALS.get(id))).join('')}
      </div>
    </article>`;
}

// ── BIGGER JOBS (agent/plans.js works them out; they are shown here) ──────────
const planAt = (key) => INTEL_MESSAGES.findLastIndex((m) => m.plans?.some((p) => p.key === key));
const findPlan = (key) => INTEL_MESSAGES[planAt(key)]?.plans.find((p) => p.key === key);

/** The plan's card, with this app's own changes under it. One planned again further down only says so. */
function intelPlanHtml(plan, i) {
  const batch = INTEL_PROPOSALS.get(plan.batch);
  const old = planAt(plan.key) !== i;
  return (window.shopAgent?.planHtml?.(plan, { old, batch }) || '')
    + (old ? '' : intelBatchHtml(batch) + (plan.buttons || []).map((id) => intelBatchHtml(INTEL_PROPOSALS.get(id))).join(''));
}

function addProposal(batch) {
  const id = `b${++proposalSeq}`;
  // `skipped` is the publisher's own unticking and lives with the batch, so
  // it survives a re-render and a reload the way the batch itself does.
  INTEL_PROPOSALS.set(id, { ...batch, id, status: 'open', skipped: batch.skipped || [] });
  return id;
}
const shownPlan = ({ plan, batch, buttons = [] }) => ({ ...plan, batch: batch ? addProposal(batch) : '', buttons: buttons.map(addProposal) });

/** What a button did, told to the AI as an exchange so "make that 50" still makes sense. */
const tellPlan = (words, plan) => [
  ...INTEL_HISTORY,
  { role: 'user', parts: [{ text: `${words}\n${onScreen(plan)}` }] },
  { role: 'model', parts: [{ text: 'It is on the screen.' }] },
];

/** A bigger job from its button: the same card as when it is asked for in words, without the AI. */
async function askPlan(words, work) {
  if (intelPending || isAuthor()) return;
  INTEL_MESSAGES.push({ role: 'you', text: words, at: Date.now() });
  intelPending = true;
  setIntelStatus('Working out the plan…');
  renderIntel();
  try {
    const made = await work();
    INTEL_MESSAGES.push({ role: 'app', text: '', at: Date.now(), tools: [], proposals: [], plans: [shownPlan(made)] });
    INTEL_HISTORY = trimIntelHistory(tellPlan(words, made.plan), HISTORY_LIMIT);
    setIntelStatus('The plan is ready.');
  } catch (e) {
    INTEL_MESSAGES.push({ role: 'app', text: e.message, at: Date.now(), tools: [] });
    setIntelStatus('That could not be planned.');
  } finally {
    intelPending = false;
    saveIntelThread();
    renderIntel();
  }
}

/** The same plan with new numbers, in the same place. */
function swapPlan(key, made) {
  const m = INTEL_MESSAGES[planAt(key)];
  if (!m) return;
  m.plans = m.plans.map((p) => (p.key === key ? shownPlan(made) : p));
  INTEL_HISTORY = trimIntelHistory(tellPlan('I changed the plan.', made.plan), HISTORY_LIMIT);
  saveIntelThread();
}

/** Changes from a plan that is being made again are left alone, unless they were already made. */
function dropPlanned(key) {
  for (const b of INTEL_PROPOSALS.values()) if (b.planKey === key && b.status === 'open') b.status = 'dismissed';
}

const bankAsked = new Set();
/** A card about the bank reads the bank lines, which open a moment after the app does: it is drawn again once they have. */
function openBankFor(b) {
  if (bankAsked.has(b.id)) return;
  bankAsked.add(b.id);
  const entries = b.items.map((it) => it.entry);
  if (needsBank(entries)) bankFor(entries).then(() => renderIntel({ keep: true }));
}

/** An answered entries card, as it was recorded: the books have moved on since. */
function keptCard(b) {
  const rows = b.items.map((it) => ({ ref: it.ref, type: it.entry.type, act: it.entry.do, off: b.skipped.includes(it.ref), line: it.line, who: it.entry.recipient || '', whose: it.entry.whose, stop: '', notes: [] }));
  return { rows, blocked: false, ...moneyOf(rows.filter((r) => !r.act && !r.off && (!b.saved || b.saved.includes(r.ref)))) };
}

/**
 * Record what an entries card holds. The card itself is the check (every row, amount and count is on it, read fresh), so
 * one press is the yes, as it is on Quick log's card; Undo takes back all of it.
 */
async function recordEntriesCard(b) {
  const live = b.items.filter((it) => !b.skipped.includes(it.ref));
  if (!live.length || !isPublisherSession() || window.isAuthor?.()) return;
  await bankFor(live.map((it) => it.entry));
  const operation = window.shopAgent;
  if (!operation?.ready()) {
    showToast('Wait until your current records have loaded.', 'warn'); return;
  }
  if (readCard(b).blocked) {
    showToast('Something on this card has changed. Look at it again.', 'warn', 5000);
    renderIntel({ keep: true });
    return;
  }
  if (!(await operation.claim(b, live))) return;
  // What the owner saw is what was agreed to, so the lines are kept as they are at this moment.
  const lines = new Map(readCard(b).rows.map((r) => [r.ref, r.line]));
  for (const it of live) it.line = lines.get(it.ref) || it.line;
  const { logged, problem } = await saveEntries(live);
  const saved = live.filter((it) => logged.some((l) => l.ref === it.ref));
  b.saved = saved.map((it) => it.ref);
  b.status = saved.length ? 'applied' : 'dismissed';
  b.problem = problem;
  await operation.result(b, saved.length ? 'Saved locally' : 'Changed', saved, saved.length ? { of: 'entries', lines: saved.map((it) => lineText(it.line)), logged } : {});
  setIntelStatus(saved.length ? `${saved.length} saved.` : 'Nothing was saved.');
  saveIntelThread();
  renderIntel({ keep: true });
  if (problem) showToast(saved.length ? `${saved.length} of ${live.length} saved. ${problem}` : problem, 'warn', 6000);
  else if (live[0].entry.type === 'change') showToast(saved.length === 1 ? 'Done' : `${saved.length} changes made`, 'ok', 3200);
  else showToast(saved.length === 1 ? 'Recorded' : `${saved.length} entries recorded`, 'ok', 3200);
}

/** Its card says so once what it recorded has been taken back. */
function markUndone(agentId) {
  for (const b of INTEL_PROPOSALS.values()) if (b.agentId === agentId) b.undone = true;
  saveIntelThread();
  renderIntel({ keep: true });
}

// ── WHAT CAN'T BE TAKEN BACK: ONE BUTTON EACH ────────────────────────────────

/** The card of a named button, planned from the records as they are for as long as it waits. */
function pressCard(b) {
  if (b.status === 'open') b.plan = planPress(b.items[0].press, entriesContext());
  return pressHtml(b, b.plan || {}, sign(b.plan?.seen || ''), escapeHtml);
}

/** What the owner types on a card is kept with it, so it is what goes out and what is still there tomorrow. */
let wordsTimer;
function typePressWords(el) {
  const b = INTEL_PROPOSALS.get(el.dataset.batch);
  if (b?.kind !== 'press' || b.status !== 'open' || isAuthor() || !b.plan?.edit?.some((f) => f.name === el.dataset.name)) return;
  b.items[0].press[el.dataset.name] = el.value;
  clearTimeout(wordsTimer);
  wordsTimer = setTimeout(saveIntelThread, 800);
}

/** Whether a card still stands exactly as it was pressed. */
const pressStands = (b) => planPress(b.items[0].press, entriesContext()).seen === b.plan?.seen;

/** Do the one thing its button says. `mark` signs what the pressed card showed: if anything on it has changed, it is only drawn again. */
async function pressButton(b, mark) {
  clearTimeout(wordsTimer);
  const again = (problem) => { b.problem = problem; renderIntel({ keep: true }); window.shopAgent?.changed(INTEL_PROPOSALS); };
  const operation = window.shopAgent;
  if (!operation?.ready()) { showToast('Wait until your current records have loaded.', 'warn'); return; }
  const blocked = pressBlocked();
  if (blocked) return again(blocked);
  const [item] = b.items;
  const plan = planPress(item.press, entriesContext());
  if (plan.stop || sign(plan.seen) !== mark) return again(plan.stop ? '' : 'Something here has changed since it was drawn. Read it once more, then press.');
  const gap = pressGap(plan);
  if (gap) return again(gap);
  Object.assign(b, { plan, problem: '', summary: plan.title });
  Object.assign(item, pressLine(plan));
  if (!(await operation.claim(b, b.items))) return;
  // Kept before it is done: if the app closes half way, the card says to check instead of offering it again.
  Object.assign(b, { status: 'applied', how: 'pressing', step: '' });
  saveIntelThread();
  renderIntel({ keep: true });
  const out = await doPress(item.press, plan, {
    segment: plan.segment,
    onStep: (words) => {
      b.step = words;
      for (const el of document.querySelectorAll(`[data-press-step="${b.id}"]`)) el.textContent = words;
    },
  });
  Object.assign(b, { step: '', said: out.said || '', links: out.links || [], problem: out.ok ? '' : out.problem });
  if (out.ok || out.unsure) {
    b.how = out.ok ? 'done' : 'unsure';
    if (out.ok) b.summary = plan.summary;
    await operation.result(b, out.ok ? 'Done' : 'Check this one', out.ok ? b.items : [], { of: 'press' });
  } else {
    await operation.result(b, 'Not done', [], { of: 'press' });
    // That try is over in the record. The card can be pressed again as a new one.
    b.status = 'dismissed';
    saveIntelThread();
    Object.assign(b, { status: 'open', how: '', agentId: crypto.randomUUID() });
  }
  const told = out.ok ? 'Done' : out.problem || 'The answer never came back. Look before you ask for it again.';
  setIntelStatus(told);
  saveIntelThread();
  renderIntel({ keep: true });
  showToast(told, out.ok ? 'ok' : 'warn', out.ok ? 3200 : 6000);
  try { window.updateDash?.(); } catch { /* the job is done whatever a refresh does */ }
}

/**
 * A staged batch of changes, awaiting a yes or a no.
 *
 * Every row is shown with what it is now and what it would become, because the
 * publisher approving this has to be able to check the work — an assistant that
 * says "I have updated four books" and shows nothing is asking to be trusted
 * rather than read. Rows can be unticked individually: on a batch of twelve
 * ISBNs, one wrong entry should cost that one row, not the whole job.
 */
function intelBatchHtml(b) {
  if (!b) return '';
  if (b.kind === 'press') return pressCard(b);
  if (b.kind === 'entries' && b.status === 'open') openBankFor(b);
  if (b.kind === 'entries') return entriesHtml(b, b.status === 'open' ? readCard(b) : keptCard(b), escapeHtml);
  const settled = b.status === 'applied' || b.status === 'dismissed';

  // ⚡ Bolt Optimization: Use O(1) Set lookup and Loop Fusion
  // to avoid O(N*M) complexity with .includes() and multiple array passes
  const skippedSet = new Set(b.skipped || []);
  const live = [];
  let money = 0;
  for (let i = 0; i < b.items.length; i++) {
    const it = b.items[i];
    if (!skippedSet.has(it.ref)) {
      live.push(it);
      if (it.risk === 'money') money++;
    }
  }

  const pill = b.status === 'applied'
    ? '<span class="pill green">✓ Done</span>'
    : b.status === 'dismissed'
      ? '<span class="pill gray">✕ Left alone</span>'
      : `<span class="pill amber">● ${live.length} ${live.length === 1 ? 'change needs' : 'changes need'} your OK</span>`;

  const rows = b.items.map(it => {
    const off = b.skipped.includes(it.ref);
    const applied = b.status === 'applied' && !off;
    return `<tr class="intel-edit ${off ? 'is-off' : ''}">
        <td class="intel-edit-tick">${settled
          ? (applied ? '<span aria-label="changed">✓</span>' : '<span aria-label="not changed">—</span>')
          : `<button type="button" class="intel-tick ${off ? '' : 'is-on'}" role="switch" aria-checked="${off ? 'false' : 'true'}"
               aria-label="Include this change" data-action="intel.toggle" data-batch="${escapeHtml(b.id)}" data-ref="${escapeHtml(it.ref)}">${off ? '' : '✓'}</button>`}</td>
        <td class="intel-edit-what">
          <span class="intel-edit-record">${escapeHtml(it.record)}</span>
          <span class="intel-edit-field">${escapeHtml(it.fieldLabel)}${it.risk === 'money' ? ' <span class="intel-money-flag" title="This one changes money">$</span>' : ''}</span>
          ${it.book ? `<span class="intel-edit-book">${escapeHtml(it.book)}</span>` : ''}
        </td>
        <td class="intel-edit-was intel-fig">${escapeHtml(it.beforeText)}</td>
        <td class="intel-edit-now intel-fig"><strong>${escapeHtml(it.afterText)}</strong></td>
      </tr>
      ${it.sideEffect || it.reason ? `<tr class="intel-edit-note ${off ? 'is-off' : ''}"><td></td><td colspan="3">
        ${it.reason ? escapeHtml(it.reason) : ''}${it.reason && it.sideEffect ? ' · ' : ''}${it.sideEffect ? `Also, ${escapeHtml(it.sideEffect)}.` : ''}
      </td></tr>` : ''}`;
  }).join('');

  return `<div class="intel-proposal ${settled ? 'is-settled' : ''}" data-proposal="${escapeHtml(b.id)}">
      <div class="intel-proposal-head">
        ${pill}
        <strong>${escapeHtml(b.summary || 'Changes to your records')}</strong>
      </div>

      ${!settled && b.items.length > 1 ? `<div class="intel-proposal-actions">
        <button type="button" class="btn ghost sm sys-target" data-action="intel.select" data-batch="${escapeHtml(b.id)}" data-all="yes">Select all</button>
        <button type="button" class="btn ghost sm sys-target" data-action="intel.select" data-batch="${escapeHtml(b.id)}">Select none</button>
      </div>` : ''}
      <table class="intel-edits"><tbody>${rows}</tbody></table>

      ${money && !settled ? `<p class="intel-proposal-warn">${money === 1 ? 'One of these changes' : `${money} of these changes`} affects money — prices, shares, amounts or a shop's commission. Worth a second look.</p>` : ''}
      ${(b.warnings || []).map(w => `<p class="intel-proposal-warn">${escapeHtml(w)}</p>`).join('')}
      ${(b.rejected || []).length ? `<details class="intel-rejected">
        <summary>${b.rejected.length} could not be prepared</summary>
        <ul>${b.rejected.map(r => `<li>${escapeHtml(r.reason)}</li>`).join('')}</ul>
      </details>` : ''}

      ${settled ? '' : `<div class="intel-proposal-actions">
        <button type="button" class="btn gold sm sys-target" data-action="intel.apply" data-batch="${escapeHtml(b.id)}" ${live.length ? '' : 'disabled'}>
          ${live.length === 1 ? 'Make this change' : `Make these ${live.length} changes`}
        </button>
        <button type="button" class="btn ghost sm sys-target" data-action="intel.dismiss" data-batch="${escapeHtml(b.id)}">Leave everything as it is</button>
      </div>`}
    </div>`;
}

const STARTERS = [
  'How am I doing this year?',
  'What did each fair cost me, and did it pay off?',
  'Is anything filed under the wrong category?',
  'Which book is closest to covering its printing cost?',
];

function intelEmptyHtml() {
  return `<div class="empty-state sys-empty intel-empty">
      <div class="intel-empty-mark" aria-hidden="true">✦</div>
      <strong>What would you like to understand?</strong>
      <span>Ask about sales, costs, fairs, stock, or something that looks wrong. Answers are grounded in your own records.</span>
    </div>`;
}

/**
 * The left rail: the same starter questions every time, plus a jump-list back
 * to whatever the publisher has already asked in this conversation.
 *
 * This is deliberately not a list of separate past conversations — the thread
 * is one ongoing conversation (THREAD_KEY holds exactly one), so "already
 * asked" jumps to where that question sits in the scrollback rather than
 * pretending to reopen a different chat.
 */
function intelRailHtml() {
  const quick = STARTERS
    .map(q => `<button type="button" class="intel-rail-btn sys-target" data-action="intel.starter">${escapeHtml(q)}</button>`)
    .join('');

  const asked = [];
  INTEL_MESSAGES.forEach((m, i) => { if (m.role === 'you' && m.text) asked.push({ text: m.text, i }); });
  const recent = asked.length > 1
    ? asked.slice(-8).reverse()
      .map(({ text, i }) => `<button type="button" class="intel-rail-btn intel-rail-recent sys-target" data-target="intel-msg-${i}"
          data-action="intel.scrollTo" title="${escapeHtml(text)}">${escapeHtml(text)}</button>`)
      .join('')
    : '';

  return `<div class="intel-rail-group">
      <h3 class="intel-rail-heading">Quick asks</h3>
      ${quick}
    </div>
    ${recent ? `<div class="intel-rail-group">
      <h3 class="intel-rail-heading">Already asked</h3>
      ${recent}
    </div>` : ''}`;
}

function intelPendingHtml() {
  return `<article class="intel-msg is-app is-thinking" aria-hidden="true">
      <div class="intel-msg-avatar">${FACE(36)}</div>
      <div class="intel-msg-content">
        <div class="intel-msg-who">Lyricalmyrical Intelligence</div>
        <div class="intel-msg-body">
          <div class="skeleton-line" style="width:82%"></div>
          <div class="skeleton-line" style="width:64%"></div>
          <div class="skeleton-line" style="width:71%"></div>
        </div>
      </div>
    </article>`;
}

/** Why the composer is unavailable right now, or '' when it is fine. */
/** A saved key is enough; a custom model is optional. */
function backupProvider() {
  const key = TAX_CENTER?.settings?.openRouterKey?.trim();
  const model = TAX_CENTER?.settings?.openRouterModel?.trim() || 'openrouter/free';
  return key ? { key, model } : null;
}

function intelBlocker() {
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

/**
 * The model picker, shown only when there's an actual choice to make — a
 * lone Gemini key has nothing to switch to. Auto is the long-standing
 * behaviour (Gemini, then the backup on failure); the other two pin every
 * question to one model until the publisher picks something else.
 */
function intelModelSwitchHtml() {
  const hasVertex = vertexOn(TAX_CENTER?.settings);
  const backup = backupProvider();
  const hasGemini = !!TAX_CENTER?.settings?.geminiKey;
  const hasClaude = claudeOn(TAX_CENTER?.settings);
  const count = [hasVertex, backup, hasGemini, hasClaude].filter(Boolean).length;
  if (!count) return '';
  if (!hasVertex && count < 2) return '';
  const options = [];
  if (hasVertex) {
    const label = shortVertexModelLabel(TAX_CENTER.settings.vertexModel);
    options.push({ value: 'vertex', text: `${label} (Cloud)` });
  }
  if (count >= 2) {
    options.push({ value: 'auto', text: hasVertex ? `Auto (${shortVertexModelLabel(TAX_CENTER.settings.vertexModel)} first)` : 'Auto' });
  }
  if (hasGemini) options.push({ value: 'gemini', text: 'Gemini' });
  if (backup) options.push({ value: 'backup', text: backup.model });
  if (hasClaude) options.push({ value: 'claude', text: 'Claude' });
  let pref = intelProviderPref();
  if (!options.some(o => o.value === pref)) pref = hasVertex ? 'vertex' : 'auto';
  return `<select id="intel-provider-select" class="intel-model-select" aria-label="Choose which AI model answers" data-on-change="intel.provider">${
    options.map(o => `<option value="${escapeHtml(o.value)}"${o.value === pref ? ' selected' : ''}>${escapeHtml(o.text)}</option>`).join('')
  }</select>`;
}

function setupBulkEditor() {
  const panel = $i('intel-bulk');
  if (!panel) return;
  panel.hidden = isAuthor();
  if (panel.hidden || panel.dataset.ready) return;
  const mode = $i('intel-operation');
  const category = $i('intel-category');
  const value = $i('intel-value');
  for (const [key, [title]] of Object.entries(bulkModes)) mode.add(new Option(title, key));
  category.add(new Option('Choose a category', ''));
  for (const name of EXPENSE_CATEGORIES) category.add(new Option(name, name));
  mode.onchange = () => {
    const expense = mode.value === 'category';
    value.hidden = expense;
    value.value = category.value = '';
    category.hidden = !expense;
    $i('intel-search').value = '';
    $i('intel-search').placeholder = expense ? 'Expense description' : 'Title, author, ISBN or all if blank';
    $i('intel-value-label').textContent = bulkModes[mode.value][1];
    $i('intel-value-label').htmlFor = expense ? category.id : value.id;
    $i('intel-bulk-error').textContent = '';
  };
  mode.onchange();
  panel.dataset.ready = 'true';
}

function previewIntelChanges() {
  if (isAuthor()) return;
  const error = $i('intel-bulk-error');
  if (intelPending) { error.textContent = 'Wait for the answer or stop the chat first.'; return; }
  const mode = $i('intel-operation').value;
  const result = previewBulk({
    mode, search: $i('intel-search').value,
    value: $i(mode === 'category' ? 'intel-category' : 'intel-value').value,
  }, { books: BOOKS, taxCenter: TAX_CENTER, expenseCategories: EXPENSE_CATEGORIES });
  error.textContent = result.error || '';
  if (!result.ok) return;
  const id = 'b' + (++proposalSeq);
  INTEL_PROPOSALS.set(id, { ...result.batch, id, status: 'open', skipped: [] });
  INTEL_MESSAGES.push({ role: 'app', text: 'Local bulk edit', at: Date.now(), proposals: [id] });
  $i('intel-bulk').open = false;
  saveIntelThread();
  renderIntel();
  document.querySelector('[data-proposal="' + id + '"]')?.scrollIntoView({ block: 'start' });
  setIntelStatus('Preview ready. Review the selected changes.');
}

/** keep: something on a card changed, so the page stays where it is and so does the box being typed in. */
function renderIntel({ keep = false } = {}) {
  setupBulkEditor();
  const thread = $i('intel-thread');
  if (!thread) return;
  const typing = keep && thread.contains(document.activeElement) && document.activeElement.dataset.planRow ? document.activeElement : null;
  const card = typing?.closest('.ag-plan')?.dataset.plan;
  const top = thread.scrollTop;
  if (isAuthor()) {
    thread.innerHTML = '';
    const rail = $i('intel-rail'); if (rail) rail.innerHTML = '';
    const modelSwitch = $i('intel-model-switch'); if (modelSwitch) modelSwitch.innerHTML = '';
    return;
  }

  const rail = $i('intel-rail');
  if (rail) rail.innerHTML = intelRailHtml();

  const modelSwitch = $i('intel-model-switch');
  if (modelSwitch) modelSwitch.innerHTML = intelModelSwitchHtml();

  const gate = $i('intel-disclosure');
  const accepted = disclosureAccepted();
  if (gate) gate.hidden = accepted && !intelPrivacyDetailsOpen;
  // Once accepted, the one-line summary stands in for the card (phone CSS shows it).
  const privacyLine = $i('intel-privacy-line');
  if (privacyLine) privacyLine.hidden = !accepted;
  const privacyToggle = $i('intel-privacy-toggle');
  if (privacyToggle) privacyToggle.setAttribute('aria-expanded', String(intelPrivacyDetailsOpen));

  const blocker = intelBlocker();
  const notice = $i('intel-notice');
  if (notice) {
    notice.hidden = !blocker;
    notice.textContent = blocker;
  }

  const input = $i('intel-input');
  const send = $i('intel-send');
  const stop = $i('intel-stop');
  // The composer is permanent markup and is only ever enabled or disabled here.
  // Rebuilding it would drop the caret out of a half-typed question.
  if (input) input.disabled = !!blocker || intelPending;
  if (send) send.disabled = !!blocker || intelPending;
  if (stop) stop.hidden = !intelPending;

  const clear = $i('intel-clear');
  if (clear) clear.hidden = INTEL_MESSAGES.length === 0;

  thread.innerHTML = INTEL_MESSAGES.length
    ? INTEL_MESSAGES.map(intelMessageHtml).join('') + (intelPending ? intelPendingHtml() : '')
    : (intelPending ? intelPendingHtml() : intelEmptyHtml());

  if (keep) {
    thread.scrollTop = top;
    if (typing) [...thread.querySelectorAll('[data-plan-row]')].find((n) => n.dataset.planRow === typing.dataset.planRow && n.closest('.ag-plan').dataset.plan === card)?.focus({ preventScroll: true });
  } else if (INTEL_MESSAGES.length || intelPending) {
    thread.scrollTop = thread.scrollHeight;
    thread.dispatchEvent(new Event('intel-drawn', { bubbles: true }));
  }
}

/**
 * The status line is a permanent node outside the rebuilt thread — a live
 * region replaced wholesale announces nothing.
 */
function setIntelStatus(text) {
  const el = $i('intel-status');
  if (el) el.textContent = text;
}

// ── ASKING ───────────────────────────────────────────────────────────────────

/**
 * Enter sends, Shift+Enter makes a new line.
 *
 * A named handler rather than an expression in the attribute: the composer is
 * the one control on this screen somebody will use every time, and an inline
 * expression is the kind of thing that silently stops working when a name
 * changes, with nothing to catch it.
 */
function intelComposerKey(e) {
  if (!e || e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  sendIntelMessage();
}

function askIntelStarter(btn) {
  const input = $i('intel-input');
  if (!input || !btn) return;
  input.value = btn.textContent.trim();
  sendIntelMessage();
}

/**
 * Ask whichever model the publisher's picked (pref: 'auto' | 'gemini' |
 * 'backup' — the caller reads this from intelProviderPref()), or, on
 * 'auto', ask Google and only fall back to the backup if Google won't answer.
 *
 * On auto, this falls back on ANY Google failure, not only an exhausted
 * allowance. A rotated key, a restricted key, a switched-off API and an
 * outage all leave the publisher equally unable to ask a question, and a
 * backup that only covers one of those is a backup that is missing whenever
 * it is actually needed.
 *
 * A manual pick is a promise kept, not a preference: 'gemini' or 'backup'
 * means exactly that model answers or the question fails — silently trying
 * the other one would make the switcher a suggestion instead of a choice.
 *
 * A cancel is never a failure to fall back from: the publisher pressed stop, and
 * quietly asking somebody else instead is the opposite of what that means.
 */
async function askWithFallback(question, pref = 'auto') {
  const shared = {
    history: INTEL_HISTORY,
    userText: question,
    ctx: intelContext(),
    signal: intelAbort.signal,
    ...questionFor(),
  };
  const hasVertex = vertexOn(TAX_CENTER?.settings);
  const backup = backupProvider();
  const hasGemini = !!TAX_CENTER?.settings?.geminiKey;
  const hasClaude = claudeOn(TAX_CENTER?.settings);

  // A pin to a provider that's no longer configured degrades cleanly.
  if (pref === 'vertex' && !hasVertex) pref = 'auto';
  if (pref === 'backup' && !backup) pref = hasVertex ? 'vertex' : 'auto';
  if (pref === 'gemini' && !hasGemini) pref = hasVertex ? 'vertex' : 'auto';
  if (pref === 'claude' && !hasClaude) pref = hasVertex ? 'vertex' : 'auto';

  // Google Cloud Model Garden (DeepSeek V4.1 Flash) is always tried first
  // whenever it is active — both when selected directly and in Auto mode.
  const runVertexFirst = () => {
    setIntelStatus(`Asking ${shortVertexModelLabel(TAX_CENTER.settings.vertexModel)}…`);
    return runVertexTurn({
      ...shared,
      ...questionFor(TAX_CENTER.settings.vertexModel),
      model: TAX_CENTER.settings.vertexModel,
      location: TAX_CENTER.settings.vertexLocation,
    });
  };
  if (pref === 'vertex' && hasVertex) return runVertexFirst();
  if (pref === 'auto' && hasVertex) {
    try {
      return await runVertexFirst();
    } catch (vErr) {
      if (vErr?.name === 'AbortError' || vErr?.aiOff) throw vErr;
      if (!hasGemini && !backup && !hasClaude) throw vErr;
      console.warn('Intelligence: Model Garden failed, trying fallback —', vErr && vErr.message);
      setIntelStatus('Model Garden could not answer — trying your backup AI…');
    }
  }

  // Claude (through the website, on prepaid credits) joins on auto: first when
  // the publisher chose that in Settings, otherwise only when the others can't
  // answer. A pin to Claude asks Claude alone; a pin elsewhere leaves it out.
  const claude = hasClaude && (pref === 'auto' || pref === 'claude')
    ? () => runClaudeTurn({ ...shared }).catch((e) => { if (e && typeof e === 'object') e.__viaClaude = true; throw e; })
    : null;
  if (pref === 'claude') return claude();
  const others = (hasGemini && pref !== 'backup') || (backup && pref !== 'gemini') ? () => askOthers(shared, pref, backup, hasGemini) : null;
  return withClaude({
    claude, others,
    claudeFirst: TAX_CENTER?.settings?.claudeFirst === true,
    onSwitch: (_e, { toClaude }) => setIntelStatus(toClaude ? 'Asking Claude instead…' : 'Claude could not answer — asking your other AI…'),
  });
}

/** Gemini, then the OpenRouter backup: the long-standing path, unchanged. */
function askOthers(shared, pref, backup, hasGemini) {
  // When Google is asked and when the backup takes over is the same rule the
  // receipt scanner follows (askGeminiOrBackup in gemini-quota.js): on auto, a
  // Google allowance already known to be spent — by this panel or by a receipt
  // scan, the account is shared — is not asked again until it resets, and any
  // other Google failure is recorded before the backup gets the question. A
  // pin simply leaves the other provider out.
  return askGeminiOrBackup({
    google: hasGemini && pref !== 'backup'
      ? () => runIntelTurn({ apiKey: TAX_CENTER.settings.geminiKey, ...shared })
      : null,
    backup: backup && pref !== 'gemini'
      ? () => runOpenRouterTurn({ apiKey: backup.key, model: backup.model, ...shared })
      : null,
    onFallback: ({ googleError, skipped }) => {
      if (skipped) {
        setIntelStatus('Google’s allowance is used up for now — asking your backup model…');
        return;
      }
      console.warn('Intelligence: Google failed, trying the backup model —', googleError && googleError.message);
      setIntelStatus('Google could not answer — asking the backup model…');
    },
    bothFailed: (backupErr, { googleError }) => {
      // Both failed. Report both, because "it did not work" without saying
      // which half broke leaves nothing to act on.
      if (googleError) {
        const combined = new Error(
          `${friendlyChatError(googleError)} — and the backup could not either: ${friendlyOpenRouterError(backupErr)}`
        );
        combined.__alreadyFriendly = true;
        return combined;
      }
      // Only the backup was asked. Tagged so the caller reaches for
      // friendlyOpenRouterError instead of the Gemini-specific
      // friendlyChatError — an OpenRouter 401 read through Gemini's own error
      // patterns falls through to raw API text instead of "the backup key was
      // rejected".
      if (backupErr) backupErr.__viaOpenRouter = true;
      return backupErr;
    },
  });
}

/** What was handed over with the question now being asked. */
let givenNow = null;
const intelGiven = () => givenNow;

/** `given` = { name, text } the owner handed over to read, people's details already out (agent/reading.js). */
async function sendIntelMessage(given = null) {
  if (intelPending || isAuthor()) return;
  const input = $i('intel-input');
  const said = (input?.value || '').trim();
  const question = said || (given ? READ_THIS : '');
  if (!question) return;

  const blocker = intelBlocker();
  if (blocker) { showToast(blocker, 'warn', 4200); return; }
  if (!disclosureAccepted()) {
    showToast('Have a read of the note above first, then tap "I understand".', 'warn', 4200);
    return;
  }

  input.value = '';
  const words = given ? `${question}\n\n${givenBlock(given)}` : question;
  givenNow = given;
  INTEL_MESSAGES.push({ role: 'you', text: said === READ_THIS ? '' : said, at: Date.now(), ...(given ? { given: { name: given.name, sheet: given.text.includes('\t') } } : {}) });
  intelPending = true;
  intelAbort = new AbortController();
  setIntelStatus('Working it out…');
  renderIntel();

  try {
    const agent = window.shopAgent;
    const task = await agent?.start(given ? `${question} (with ${given.name})` : question);
    let out;
    try {
      try {
        out = await askWithFallback(words, intelProviderPref());
      } catch (e) {
        // A plan is already made and waiting, so it is shown even when the words about it never came.
        const plans = agent?.takePlans?.() || [];
        if (!plans.length) throw e;
        out = { text: '', toolCalls: [{ name: 'planJob' }], proposals: [], plans, history: tellPlan(words, plans.at(-1).plan) };
      }
      out.plans ||= agent?.takePlans?.() || [];
      // Each batch gets its own id before the question is written down, so the record knows what came of it.
      for (const b of out.proposals) b.agentId ||= crypto.randomUUID();
      if (agent) {
        await agent.finish(task, out.hitRoundCap ? 'Incomplete' : 'Answered', out.text, {
          ai: AI_NAMES[out.via] || 'Gemini', costMicros: out.costMicros || 0,
          batches: [...out.proposals, ...out.plans.flatMap((p) => [p.batch, ...(p.buttons || [])]).filter(Boolean)].map((b) => b.agentId),
          ...(out.plans.length ? { site: out.plans.flatMap((p) => p.plan.site) } : {}),
        });
      }
    } catch (e) {
      if (agent) await agent.finish(task, intelAbort?.signal.aborted ? 'Cancelled' : 'Interrupted', '');
      throw e;
    }

    // "Make that 3": the corrected card takes the place of the one still waiting.
    if (out.proposals.some((b) => b.replaces)) {
      const waiting = [...INTEL_PROPOSALS.values()].findLast((b) => b.kind === 'entries' && b.status === 'open');
      if (waiting) waiting.status = 'dismissed';
    }
    const ids = out.proposals.map(addProposal);
    const plans = out.plans.map(shownPlan);
    const text = out.text || (plans.length ? '' : out.hitRoundCap
      ? 'I looked in several places but could not pull that together into an answer. Try asking about one thing at a time — a single book, or a single fair.'
      : 'I could not find an answer to that in your records.');

    INTEL_MESSAGES.push({
      role: 'app', text, at: Date.now(),
      tools: out.toolCalls.map(c => c.name),
      proposals: ids,
      ...(plans.length ? { plans } : {}),
      // Only recorded when the backup answered. A figure from the backup model
      // and a figure from Google are not equally trustworthy, and the publisher
      // is entitled to know which one they are reading.
      ...(out.via === 'openrouter' ? { via: 'backup', viaModel: String(out.model || '') } : {}),
      ...(out.via === 'vertex' ? { via: 'vertex', viaModel: String(out.model || '') } : {}),
      ...(out.via === 'claude' ? { via: 'claude' } : {}),
    });
    // The stored history always ends with the words the publisher actually saw,
    // and is only ever cut where a question starts: a cut between a tool call
    // and its result is refused outright by Google AND by the backup, which
    // used to make the next follow-up fail on both.
    INTEL_HISTORY = trimIntelHistory(closeIntelExchange(shortGiven(out.history), text || 'It is on the screen.'), HISTORY_LIMIT);
    const staged = out.proposals.reduce((n, b) => n + (b.items ? b.items.length : 0), 0);
    setIntelStatus(out.proposals.some((b) => b.kind === 'press') && staged === out.proposals.length
      ? 'Answered. It waits for your press.'
      : staged
      ? `Answered, with ${staged} ${staged === 1 ? 'change' : 'changes'} for you to approve.`
      : 'Answered.');
  } catch (e) {
    if (e && e.name === 'AbortError') {
      setIntelStatus('Stopped.');
    } else {
      console.error('Intelligence turn failed', e);
      const own = e?.__alreadyFriendly ? e.message : (e?.__viaVertex ? friendlyVertexError(e) : (e?.__viaOpenRouter ? friendlyOpenRouterError(e) : friendlyChatError(e)));
      const friendly = e?.claudeError ? `${own} — and Claude could not either: ${friendlyClaudeError(e.claudeError)}` : own;
      INTEL_MESSAGES.push({
        role: 'app', at: Date.now(), tools: [], isError: true, question,
        ...(given ? { given } : {}),
        text: `I could not answer that — ${friendly}.`,
      });
      setIntelStatus('That question could not be answered.');
      window.shopAgent?.providerFailed?.(e);
    }
  } finally {
    intelPending = false;
    intelAbort = null;
    givenNow = null;
    saveIntelThread();
    renderIntel();
  }
}

/** Re-asks a failed question exactly as it was typed, as a new turn. */
function retryIntelQuestion(question) {
  if (!question || intelPending || isAuthor()) return;
  const input = $i('intel-input');
  if (!input) return;
  input.value = question;
  sendIntelMessage(INTEL_MESSAGES.findLast((m) => m.isError && m.question === question)?.given || null);
}

/** Copies one answer's plain text — never its markup — to the clipboard. */
async function copyIntelAnswer(btn) {
  const body = btn?.closest('.intel-msg-content')?.querySelector('.intel-msg-body');
  const text = body ? body.textContent.trim() : '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to your clipboard', 'ok', 1800);
  } catch (_) {
    showToast('Could not copy — your browser blocked it', 'warn', 3200);
  }
}

/** Jumps back to an earlier question in this same conversation and gives it a beat of highlight. */
function scrollToIntelMessage(id) {
  const el = id && document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.add('intel-msg-flash');
  setTimeout(() => el.classList.remove('intel-msg-flash'), 1400);
}

/** When the last message was, so the page knows whether a conversation is still going. */
const lastIntelMessageAt = () => INTEL_MESSAGES.findLast((m) => m.role === 'you')?.at || 0;

/** What was said just before the question being asked, for asking it again later. */
const intelBefore = () => INTEL_MESSAGES.slice(0, INTEL_MESSAGES.findLastIndex((m) => m.role === 'you')).filter((m) => m.text).slice(-2)
  .map(({ role, text }) => ({ role, text: String(text).slice(0, 2000) }));

function stopIntelTurn() {
  if (intelAbort) intelAbort.abort();
}

async function clearIntelThread() {
  if (!INTEL_MESSAGES.length) return;
  const ok = await confirmDialog(
    'Clear this conversation?\n\nThe questions and answers go from this screen. Nothing in your records changes, '
    + 'and any change you already approved stays approved.',
    { title: 'Clear conversation', okLabel: 'Clear it' }
  );
  if (!ok) return;
  INTEL_MESSAGES = []; INTEL_HISTORY = []; INTEL_PROPOSALS.clear(); proposalSeq = 0;
  saveIntelThread();
  setIntelStatus('Conversation cleared.');
  renderIntel();
}

// Whether the owner has reopened the full privacy card from its one-line summary.
let intelPrivacyDetailsOpen = false;

function toggleIntelPrivacyDetails() {
  intelPrivacyDetailsOpen = !intelPrivacyDetailsOpen;
  renderIntel();
}

function acceptIntelDisclosure() {
  try { localStorage.setItem(DISCLOSURE_KEY, 'yes'); } catch (_) { /* nothing to do */ }
  intelPrivacyDetailsOpen = false;
  const gate = $i('intel-disclosure');
  if (gate) gate.hidden = true;
  renderIntel();
  $i('intel-input')?.focus();
}

// ── APPROVING CHANGES ────────────────────────────────────────────────────────

/** Untick one row without touching the rest of the batch. */
function toggleIntelEdit(batchId, ref) {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open' || isAuthor()) return;
  const at = b.skipped.indexOf(ref);
  if (at === -1) b.skipped.push(ref); else b.skipped.splice(at, 1);
  saveIntelThread();
  renderIntel();
}

/** Where a record family's changes get saved, and under which key. */
function saveGroupFor(item) {
  const t = item.target;
  if (t === 'book') return { kind: 'catalog', key: 'catalog' };
  if (t === 'businessExpense' || t === 'tripBudget') return { kind: 'taxCenter', key: 'taxCenter' };
  return { kind: 'bookState', key: `book:${item.bookId}`, bookId: item.bookId };
}

/**
 * Find the live record an item names, right now.
 *
 * Deliberately re-resolved at apply time rather than held from when the batch
 * was staged: the thread survives a reload, so a change can outlive the record
 * it describes, and the publisher may have edited the same row on another
 * screen in between. Anything that has gone is reported and skipped rather than
 * recreated.
 */
function liveRecordFor(item) {
  if (item.target === 'book') return BOOKS[item.id] || null;
  if (item.target === 'businessExpense') {
    return (TAX_CENTER.businessExpenses || []).find(e => e && String(e.id) === String(item.id)) || null;
  }
  if (item.target === 'tripBudget') {
    if (!TAX_CENTER.tripBudgets || typeof TAX_CENTER.tripBudgets !== 'object') TAX_CENTER.tripBudgets = {};
    return TAX_CENTER.tripBudgets;
  }
  const list = item.target === 'store'
    ? (states[item.bookId]?.stores || [])
    : (states[item.bookId]?.expenses || []);
  return list.find(e => e && String(e.id) === String(item.id)) || null;
}

/** Change one key, remembering what it held so a failed save can put it back. */
function setKey(restore, rec, key, val, remove = false) {
  restore.push([rec, key, Object.prototype.hasOwnProperty.call(rec, key), rec[key]]);
  if (remove) delete rec[key]; else rec[key] = val;
}

/** Save each touched record family once. A family that fails goes back to how it was. */
async function saveGroups(groups, restores) {
  const failed = [];
  for (const g of groups.values()) {
    try {
      if (g.kind === 'catalog') {
        if (await saveCatalogWithDeletions() === false) throw new Error('Catalogue save refused');
      } else if (g.kind === 'taxCenter') {
        if (await saveTaxCenter({ rethrow: true }) === false) throw new Error('Expense save refused');
      } else await saveState(g.bookId);
    } catch (e) {
      console.error('Could not save changes for', g.key, e);
      for (const [rec, key, had, prev] of (restores.get(g) || []).reverse()) {
        if (had) rec[key] = prev; else delete rec[key];
      }
      failed.push(g);
    }
  }
  return failed;
}

/**
 * What undoing these applied changes would write. Throws, in words the
 * publisher can act on, unless every record still holds what was written.
 */
function planEditUndo(items) {
  if (!items?.length || items.some(it => !it.restore?.length)) {
    throw new Error('This change was made before Undo existed. Use Preview undo instead.');
  }
  const bankData = currentBankData();
  const keys = new Map();
  for (const it of items) {
    const rec = liveRecordFor(it);
    if (!rec) throw new Error(`${it.record} is no longer there, so nothing was undone.`);
    const repaid = it.target === 'bookExpense'
      && expensesRepaidBySettlement(states[it.bookId]?.artistPayouts).has(String(it.id));
    if (rec.voided || rec.webOrderId || rec.artistSettlementId || rec.bankLine || repaid) {
      throw new Error(`${it.record} is now protected. Change it on its own screen.`);
    }
    const locked = lockedBankPeriodFor(rec, bankData);
    if (locked) throw new Error(locked.reason);
    const family = `${it.target}|${it.bookId || ''}|${it.target === 'tripBudget' ? '' : it.id}`;
    for (const [key, had, prev, next] of it.restore) {
      const slot = `${family}|${key}`;
      if (keys.has(slot)) keys.get(slot).next = next;
      else keys.set(slot, { item: it, rec, key, had, prev, next });
    }
  }
  for (const k of keys.values()) {
    if (JSON.stringify(k.rec[k.key] ?? null) !== JSON.stringify(k.next ?? null)) {
      throw new Error(`${k.item.record} has changed since, so nothing was undone.`);
    }
  }
  return [...keys.values()];
}

/**
 * Put back exactly what an approved batch changed, and nothing else.
 * Returns null if the publisher backs out, otherwise the items put back.
 */
async function undoAppliedEdits(items) {
  if (!isPublisherSession() || isAuthor() || window.isAuthor?.()) return null;
  planEditUndo(items);
  const ok = await confirmDialog('Only the values this change wrote are put back.', {
    title: items.length === 1 ? 'Undo this change?' : `Undo these ${items.length} changes?`,
    okLabel: 'Undo',
    cancelLabel: 'Keep',
    danger: true,
    details: items.slice(0, 12).map(it => [`${it.record} · ${it.fieldLabel}`, `${it.afterText} → ${it.beforeText}`])
      .concat(items.length > 12 ? [['…and more', `${items.length - 12} further changes`]] : []),
  });
  if (!ok || !isPublisherSession() || isAuthor()) return null;
  const groups = new Map();
  const restores = new Map();
  // Checked again: records can change while the question is on screen.
  for (const k of planEditUndo(items)) {
    const g = saveGroupFor(k.item);
    const bucket = groups.get(g.key) || { ...g, items: [] };
    if (!bucket.items.includes(k.item)) bucket.items.push(k.item);
    groups.set(g.key, bucket);
    if (!restores.has(bucket)) restores.set(bucket, []);
    setKey(restores.get(bucket), k.rec, k.key, k.prev, !k.had);
  }
  const failed = await saveGroups(groups, restores);
  try {
    if (typeof window.updateDash === 'function') window.updateDash();
  } catch (_) { /* a refresh that fails must not undo a save that worked */ }
  return items.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)));
}

/**
 * Apply every ticked change in a batch.
 *
 * Two things this does that a naive loop would not. It saves ONCE per record
 * family rather than once per change — twenty ISBNs are one catalogue write,
 * not twenty — because each save is a network round trip and a merge, and doing
 * it twenty times is both slow and twenty chances to half-finish. And it applies
 * every change in memory first, then saves: if a save fails, the whole family's
 * changes fail together and are reported together, rather than leaving the
 * publisher guessing which half of a batch landed.
 */
async function applyIntelProposal(batchId, mark = '') {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open' || isAuthor()) return;
  if (b.kind === 'press') return pressButton(b, mark);
  if (b.kind === 'entries') return recordEntriesCard(b);

  // ⚡ Bolt Optimization: Use O(1) Set lookup and Loop Fusion
  // to avoid O(N*M) complexity with .includes() and multiple array passes
  const skippedSet = new Set(b.skipped || []);
  const live = [];
  const money = [];
  for (let i = 0; i < b.items.length; i++) {
    const it = b.items[i];
    if (!skippedSet.has(it.ref)) {
      live.push(it);
      if (it.risk === 'money') money.push(it);
    }
  }

  if (!live.length) return;

  const ok = await confirmDialog(
    `This edits ${live.length === 1 ? 'a record' : 'records'} in your books. `
    + (window.shopAgent ? 'You can undo this afterwards in Activity.' : `You can change ${live.length === 1 ? 'it' : 'them'} back any time from the screen ${live.length === 1 ? 'it lives' : 'they live'} on.`)
    + (money.length ? `\n\n${money.length === 1 ? 'One change affects' : `${money.length} changes affect`} money — prices, shares, amounts or a shop's commission.` : ''),
    {
      title: live.length === 1 ? 'Make this change?' : `Make these ${live.length} changes?`,
      okLabel: live.length === 1 ? 'Make the change' : 'Make them all',
      danger: money.length > 0,
      // The facts go in aligned rows rather than a sentence, so what actually
      // changes is the easiest thing on the dialog to read. Capped, because a
      // dialog nobody can scroll to the bottom of is not a confirmation.
      details: live.slice(0, 12).map(it => [
        `${it.record} · ${it.fieldLabel}`,
        `${it.beforeText} → ${it.afterText}`,
      ]).concat(live.length > 12 ? [['…and more', `${live.length - 12} further changes`]] : []),
    }
  );
  if (!ok || !isPublisherSession() || isAuthor() || window.isAuthor?.() || b.status !== 'open' || INTEL_PROPOSALS.get(batchId) !== b) return;
  if (b.agentId && !window.shopAgent) {
    showToast('Open the Agent workspace to review this saved batch.', 'warn'); return;
  }
  if (window.shopAgent && !window.shopAgent.ready()) {
    showToast('Wait until your current records have loaded.', 'warn'); return;
  }
  if (live.some(it => b.skipped.includes(it.ref)) || live.length !== b.items.filter(it=>!b.skipped.includes(it.ref)).length) return;

  const bankData = currentBankData();
  const groups = new Map();
  for (const it of live) {
    const rec = liveRecordFor(it);
    if (rec && ((Object.hasOwn(it, 'before') && (rec[it.mapKey || it.field] ?? null) !== it.before) || rec.voided || rec.webOrderId ||
        rec.artistSettlementId || rec.expensesRepaidBySettlement || rec.bankLine)) {
      showToast('A record changed or is protected. Review it in its original screen.', 'warn', 6000);
      return;
    }
    const locked = rec && lockedBankPeriodFor(rec, bankData);
    if (locked) {
      showToast(locked.reason, 'warn', 6500);
      return;
    }
    if (it.snapshot) {
      const current = !rec ? null : it.target === 'book'
        ? [rec.title, rec.author, rec.currency]
        : [rec.desc, rec.date, rec.amount, rec.currency, rec.voided];
      if (!rec || (rec[it.field] ?? null) !== it.before || JSON.stringify(current) !== JSON.stringify(it.snapshot)) {
        showToast('Records changed since this preview. Nothing saved. Create a fresh preview.', 'warn', 6000);
        return;
      }
    }
    if (!rec) { showToast('A record is no longer there. Create a fresh preview.', 'warn', 5000); return; }
    const g = saveGroupFor(it);
    const bucket = groups.get(g.key) || { ...g, items: [] };
    bucket.items.push({ item: it, rec });
    groups.set(g.key, bucket);
  }

  const operation = window.shopAgent;
  const observed = live.map(it => liveRecordFor(it));
  if (operation && !(await operation.claim(b, live))) return;
  if (operation && (!operation.ready() || b.status !== 'open' || INTEL_PROPOSALS.get(batchId) !== b ||
      live.some((it,i) => b.skipped.includes(it.ref) || observed[i] !== liveRecordFor(it) ||
        (observed[i]?.[it.mapKey || it.field] ?? null) !== it.before))) {
    await operation.result(b, 'Changed', []); return;
  }
  // Everything in memory first, so a failed save fails a whole family together.
  // Each touched key's prior value is remembered so a failed family can be put
  // back rather than left live in memory but unsaved.
  const undo = new Map();
  for (const g of groups.values()) {
    const restore = [];
    undo.set(g, restore);
    for (const { item, rec } of g.items) {
      // What each key held before, kept on the item so Activity can undo it later.
      item.restore = [];
      const set = (key, val) => {
        const had = Object.prototype.hasOwnProperty.call(rec, key);
        item.restore.push([key, had, had ? rec[key] : null, val]);
        setKey(restore, rec, key, val);
      };
      if (item.target === 'tripBudget') set(item.mapKey || item.id, item.after);
      else set(item.field, item.after);
      if (item.sidePatch) for (const [k, v] of Object.entries(item.sidePatch)) set(k, v);
    }
  }

  const failed = await saveGroups(groups, undo);
  const saved = [...groups.values()].filter(g => !failed.includes(g)).reduce((t, g) => t + g.items.length, 0);

  if (operation) await operation.result(b, failed.length ? 'Check saved records' : 'Saved locally',
    live.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)) && liveRecordFor(it)?.[it.mapKey || it.field] === it.after));
  if (failed.length) {
    const n = failed.reduce((t, g) => t + g.items.length, 0);
    showToast(`${n} ${n === 1 ? 'change' : 'changes'} could not be saved. Review the remaining rows before retrying.`, 'warn', 5200);
  }
  if (saved && !failed.length) {
    showToast(`${saved} ${saved === 1 ? 'change' : 'changes'} saved`, 'ok', 3200);
  }

  if (failed.length) {
    // Not "Done": preserve successful rows and require a fresh review for failed writes.
    const complete = live.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)));
    b.skipped = [...new Set([...b.skipped,...complete.map(it=>it.ref)])];
    if (operation) {
      b.status='dismissed';
      saveIntelThread();
      setIntelStatus('Check Activity and create a fresh proposal for unsaved rows.');
      renderIntel();
      return;
    }
    setIntelStatus(`${saved} of ${live.length} ${live.length === 1 ? 'change' : 'changes'} saved — the rest can be retried.`);
    renderIntel();
    return;
  }

  b.status = 'applied';
  setIntelStatus(`${saved} of ${live.length} ${live.length === 1 ? 'change' : 'changes'} saved.`);
  saveIntelThread();
  renderIntel();

  // Every other screen rebuilds when it is navigated to, so the only one that
  // can be left showing a stale figure is the dashboard, which is also the one
  // most likely to be behind this panel.
  try {
    if (typeof window.updateDash === 'function') window.updateDash();
  } catch (_) { /* a refresh that fails must not undo a save that worked */ }
}

function dismissIntelProposal(batchId) {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open') return;
  b.status = 'dismissed';
  saveIntelThread();
  setIntelStatus('Left as they are.');
  renderIntel();
}

function stageAgentBatch(batch, agentId) {
  if (!isPublisherSession() || isAuthor() || window.isAuthor?.()) return;
  const id = 'b' + (++proposalSeq);
  INTEL_PROPOSALS.set(id, { ...batch, id, agentId, status:'open', skipped:[] });
  INTEL_MESSAGES.push({role:'app',text:batch.summary,at:Date.now(),proposals:[id]});
  saveIntelThread();
  renderIntel();
}
loadIntelThread();

// The buttons this panel draws, by name (see lib/actions.js). Values travel in
// data-* attributes: a batch id or change ref written by the assistant can't
// break out of a JS string the way it could inside an inline onclick.
const intelActions = {
  'intel.retry': (el) => retryIntelQuestion(el.dataset.question),
  'intel.copy': (el) => copyIntelAnswer(el),
  'intel.toggle': (el) => {
    const thread = $i('intel-thread');
    const top = thread.scrollTop;
    const { batch, ref } = el.dataset;
    toggleIntelEdit(batch, ref);
    thread.scrollTop = top;
    Array.from(thread.querySelectorAll('.intel-tick')).find(btn =>
      btn.dataset.batch === batch && btn.dataset.ref === ref)?.focus({ preventScroll: true });
  },
  'intel.apply': (el) => applyIntelProposal(el.dataset.batch, el.dataset.mark),
  'intel.words': typePressWords,
  'intel.dismiss': (el) => dismissIntelProposal(el.dataset.batch),
  'intel.preview': previewIntelChanges,
  'intel.select': (el) => {
    const b = INTEL_PROPOSALS.get(el.dataset.batch);
    if (!b || isAuthor() || b.status !== 'open') return;
    b.skipped = el.dataset.all ? [] : b.items.map(it => it.ref);
    saveIntelThread();
    renderIntel();
  },
  'intel.starter': (el) => askIntelStarter(el),
  'intel.scrollTo': (el) => scrollToIntelMessage(el.dataset.target),
  'intel.provider': (el) => setIntelProviderPref(el.value ?? el.dataset.value),
};

export {
  stageAgentBatch,
  pressStands,
  entriesContext,
  bankFor,
  readyBank,
  readySteps,
  readCard,
  markUndone,
  takeBackEntries,
  whyNotBack,
  undoAppliedEdits,
  INTEL_PROPOSALS,
  intelActions,
  acceptIntelDisclosure,
  toggleIntelPrivacyDetails,
  askPlan,
  findPlan,
  swapPlan,
  dropPlanned,
  askWithFallback,
  backupProvider,
  applyIntelProposal,
  askIntelStarter,
  clearIntelThread,
  intelBefore,
  intelGiven,
  lastIntelMessageAt,
  copyIntelAnswer,
  dismissIntelProposal,
  intelBatchHtml,
  intelComposerKey,
  intelContext,
  intelText,
  renderIntel,
  retryIntelQuestion,
  scrollToIntelMessage,
  sendIntelMessage,
  setIntelProviderPref,
  stopIntelTurn,
  toggleIntelEdit,
};
