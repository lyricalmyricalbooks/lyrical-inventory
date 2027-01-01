// Drawing the chat: what was said, the cards under it, and the starters.
import { moneyOf } from '../agent/entries.js';
import { givenSentHtml } from '../agent/given.js';
import { planPress, sign } from '../agent/press-rules.js';
import { bankFor, entriesContext, needsBank, readCard } from '../agent/record-entries.js';
import { assistantRules } from '../agent/rules.js';
import { questionTools } from '../agent/toolset.js';
import { answerHtml, doneHtml, footHtml, lookingHtml, oopsHtml, sizeOf, wordsHtml } from '../agent/views/answer-view.js';
import { entriesHtml } from '../agent/views/entries-view.js';
import { FACE } from '../agent/views/note-view.js';
import { pressHtml } from '../agent/views/press-view.js';
import { isAuthor } from '../core/session.js';
import { BOOKS } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { storageSet } from '../data/device.js';
import { localDay } from '../lib/calendar-day.js';
import { claudeOn } from '../lib/claude-chat.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { bulkModes, previewBulk } from '../lib/intel-bulk.js';
import { INTEL_TOOL_SCHEMAS } from '../lib/publisher-intel-tools.js';
import { shortVertexModelLabel, vertexOn } from '../lib/vertex-chat.js';
import { coverHtml } from './bento.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import {
  $i, backupProvider, disclosureAccepted, intel, INTEL_PROPOSALS, intelBlocker, intelProviderPref, looseCards, planAt,
  PROVIDER_KEY, saveIntelThread,
} from './intel-state.js';

export function setIntelProviderPref(value) {
  const allowed = value === 'vertex' || value === 'gemini' || value === 'backup' || value === 'claude' || value === 'auto';
  storageSet(PROVIDER_KEY, allowed ? value : (vertexOn(TAX_CENTER?.settings) ? 'vertex' : 'auto'));
  renderIntel();
}

/**
 * The tools and the rules for one question. Only the AI model that passed the practice may prepare changes, so a backup
 * (no `model`) can look things up and nothing more.
 */
export function questionFor(model) {
  const turn = window.shopAgent?.turn(INTEL_TOOL_SCHEMAS, setIntelStatus, model) || questionTools({ tools: INTEL_TOOL_SCHEMAS });
  return {
    ...turn,
    systemInstruction: assistantRules({ today: localDay(), books: BOOKS, mayPrepare: turn.mayPrepare, website: turn.website, rules: turn.rules, corrections: turn.corrections }),
  };
}

// ── RENDERING ────────────────────────────────────────────────────────────────

/** A book's drawn cover, in the colour of its place in the catalogue, when a row is about one. */
function coverOf(name) {
  const said = String(name).trim().toLowerCase();
  const at = Object.values(BOOKS).findIndex((b) => String(b?.title || '').trim().toLowerCase() === said);
  return at < 0 ? '' : coverHtml(Object.values(BOOKS)[at], at);
}

/** Who answered, only when it wasn't the usual one: a backup's figures deserve a second look. */
const VIA = { backup: 'Answered by your backup AI', claude: 'Answered by Claude' };

/** Who answered, as the record names it. */
export const AI_NAMES = { vertex: 'DeepSeek', openrouter: 'Backup AI', claude: 'Claude' };
/** Where an answer looked, in the owner's words. What only makes a card is not a place it looked. */
const TOOL_LABELS = {
  queryLedger: 'money ledger',
  querySales: 'sales history',
  queryExpenses: 'expenses',
  queryEvents: 'fairs and trips',
  queryCatalog: 'catalogue and stock',
  findAnomalies: 'record checks',
  lookUpRecords: 'records themselves',
  planJob: 'both apps',
};

const placesOf = (names) => [...new Set((names || []).map((n) => TOOL_LABELS[n]).filter(Boolean))];

/** A failed turn is its own card, with a "Try again" that carries the question in a data attribute, never in code. */
function intelSaidHtml(msg, i) {
  if (msg.isError) return oopsHtml(msg, escapeHtml);
  const cards = looseCards(msg);
  const prepared = cards.length > 0 || msg.plans?.length > 0;
  const text = String(msg.text || '');
  // A line that only introduces what it prepared leaves the big type to the card below it, and says nothing twice.
  const intro = prepared && text.length <= 220 && !text.trim().includes('\n');
  const twice = intro && cards.some((id) => INTEL_PROPOSALS.get(id)?.summary === text);
  const said = !text || twice ? '' : intro ? `<p class="hc-intro">${wordsHtml(text, escapeHtml)}</p>`
    : answerHtml(text, { esc: escapeHtml, cover: coverOf, last: i === intel.messages.length - 1 && !prepared, busy: intel.pending });
  return said
    + (msg.plans || []).map((plan) => intelPlanHtml(plan, i)).join('')
    + cards.map((id) => intelBatchHtml(INTEL_PROPOSALS.get(id))).join('')
    + footHtml({ sources: placesOf(msg.tools), who: VIA[msg.via], task: text ? msg.task : '', at: i, copies: !!text && !intro }, escapeHtml);
}

function intelMessageHtml(msg, i) {
  if (msg.role === 'you') {
    return `<article class="intel-msg is-you" id="intel-msg-${i}"><div class="intel-msg-content"><div class="intel-msg-who">You</div>
      <div class="intel-msg-body">${(msg.given ? givenSentHtml(msg.given, escapeHtml) : '') + escapeHtml(msg.text)}</div></div></article>`;
  }
  return `<article class="intel-msg is-app${msg.isError ? ' is-error' : ''}" id="intel-msg-${i}"><div class="intel-msg-content"><div class="hc-by">${FACE(28)}<span>Assistant</span></div>${intelSaidHtml(msg, i)}</div></article>`;
}

/** The plan's card, with this app's own changes under it. One planned again further down only says so. */
function intelPlanHtml(plan, i) {
  const batch = INTEL_PROPOSALS.get(plan.batch);
  const old = planAt(plan.key) !== i;
  return (window.shopAgent?.planHtml?.(plan, { old, batch }) || '')
    + (old ? '' : intelBatchHtml(batch) + (plan.buttons || []).map((id) => intelBatchHtml(INTEL_PROPOSALS.get(id))).join(''));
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

// ── WHAT CAN'T BE TAKEN BACK: ONE BUTTON EACH ────────────────────────────────

/** The card of a named button, planned from the records as they are for as long as it waits. */
function pressCard(b) {
  if (b.status === 'open') b.plan = planPress(b.items[0].press, entriesContext());
  return pressHtml(b, b.plan || {}, sign(b.plan?.seen || ''), escapeHtml);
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
export function intelBatchHtml(b) {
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

  const rows = b.items.map(it => {
    const off = skippedSet.has(it.ref);
    const note = [it.reason, it.sideEffect && `Also, ${it.sideEffect}.`].filter(Boolean).join(' ');
    const long = `${it.beforeText}${it.afterText}`.length > 34;
    return `<li class="hc-edit${off ? ' is-off' : ''}"${long ? ' data-long' : ''}>${settled ? ''
      : `<button type="button" class="intel-tick ${off ? '' : 'is-on'}" role="switch" aria-checked="${off ? 'false' : 'true'}"
          aria-label="Include ${escapeHtml(`${it.record}, ${it.fieldLabel}`)}" data-action="intel.toggle" data-batch="${escapeHtml(b.id)}" data-ref="${escapeHtml(it.ref)}">${off ? '' : '✓'}</button>`}
        <div><strong>${escapeHtml(it.record)}</strong><small>${escapeHtml(it.fieldLabel)}${it.book ? `, ${escapeHtml(it.book)}` : ''}${it.risk === 'money' ? ' <span class="intel-money-flag">Money</span>' : ''}</small>
          ${note && !off ? `<small>${escapeHtml(note)}</small>` : ''}${settled && off ? '<small>Left out</small>' : ''}</div>
        <p class="intel-fig"><span class="sr-only">Now </span><s>${escapeHtml(it.beforeText)}</s><span class="sr-only">, becomes </span><b>${escapeHtml(it.afterText)}</b></p></li>`;
  }).join('');

  const title = b.summary || 'Changes to your records';
  const list = `<ul class="hc-edits">${rows}</ul>`;
  if (settled) {
    const done = b.status === 'applied' && !b.undone;
    const undo = done && b.agentId ? `<button type="button" class="ag-b" data-agent="undo-edits" data-key="execution-${escapeHtml(b.agentId)}">Undo</button>` : '';
    return doneHtml({
      id: b.id, cls: 'intel-proposal', title, tag: b.undone ? 'Taken back' : done ? 'Done' : 'Left alone', tone: done ? 'mint' : 'plain', undo, more: list, moreTitle: b.status === 'applied' ? 'What changed' : 'What it was',
    }, escapeHtml);
  }

  return `<section class="intel-proposal" data-look="apricot" data-proposal="${escapeHtml(b.id)}" aria-label="${escapeHtml(title)}">
      <header><h4 data-size="${sizeOf(title)}">${escapeHtml(title)}</h4><span class="ag-tag">${live.length} ${live.length === 1 ? 'change needs' : 'changes need'} your OK</span></header>

      ${b.items.length > 1 ? `<div class="hc-pick">
        <button type="button" class="ag-link" data-action="intel.select" data-batch="${escapeHtml(b.id)}" data-all="yes">Select all</button>
        <button type="button" class="ag-link" data-action="intel.select" data-batch="${escapeHtml(b.id)}">Select none</button>
      </div>` : ''}
      ${list}

      ${money ? `<p class="intel-proposal-warn">${money === 1 ? 'One of these changes' : `${money} of these changes`} affects money: prices, shares, amounts or a shop's commission. Worth a second look.</p>` : ''}
      ${(b.warnings || []).map(w => `<p class="intel-proposal-warn">${escapeHtml(w)}</p>`).join('')}
      ${(b.rejected || []).length ? `<details class="intel-rejected">
        <summary>${b.rejected.length} could not be prepared</summary>
        <ul>${b.rejected.map(r => `<li>${escapeHtml(r.reason)}</li>`).join('')}</ul>
      </details>` : ''}

      <div class="ag-answer">
        <button type="button" class="ag-b ag-b-ink" data-action="intel.apply" data-batch="${escapeHtml(b.id)}" ${live.length ? '' : 'disabled'}>
          ${live.length === 1 ? 'Make this change' : `Make these ${live.length} changes`}
        </button>
        <button type="button" class="ag-b" data-action="intel.dismiss" data-batch="${escapeHtml(b.id)}">Leave everything as it is</button>
      </div>
    </section>`;
}

const STARTERS = [
  ['How am I doing this year?', 'analytics', 'mint'],
  ['What did each fair cost me, and did it pay off?', 'pin', 'apricot'],
  ['Is anything filed under the wrong category?', 'folder', 'sky'],
  ['Which book is closest to covering its printing cost?', 'books', 'lilac'],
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
    .map(([q, icon, tone]) => `<button type="button" class="intel-rail-btn sys-target" data-action="intel.starter"><span class="bn-tile-ic is-${tone}" aria-hidden="true">${moreIconHtml(icon)}</span>${escapeHtml(q)}</button>`)
    .join('');

  const asked = [];
  intel.messages.forEach((m, i) => { if (m.role === 'you' && m.text) asked.push({ text: m.text, i }); });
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

const intelPendingHtml = () => `<article class="intel-msg is-app is-thinking" aria-hidden="true"><div class="intel-msg-content"><div class="hc-by">${FACE(28)}<span>Assistant</span></div>${lookingHtml()}</div></article>`;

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

export function previewIntelChanges() {
  if (isAuthor()) return;
  const error = $i('intel-bulk-error');
  if (intel.pending) { error.textContent = 'Wait for the answer or stop the chat first.'; return; }
  const mode = $i('intel-operation').value;
  const result = previewBulk({
    mode, search: $i('intel-search').value,
    value: $i(mode === 'category' ? 'intel-category' : 'intel-value').value,
  }, { books: BOOKS, taxCenter: TAX_CENTER, expenseCategories: EXPENSE_CATEGORIES });
  error.textContent = result.error || '';
  if (!result.ok) return;
  const id = 'b' + (++intel.proposalSeq);
  INTEL_PROPOSALS.set(id, { ...result.batch, id, status: 'open', skipped: [] });
  intel.messages.push({ role: 'app', text: 'Local bulk edit', at: Date.now(), proposals: [id] });
  $i('intel-bulk').open = false;
  saveIntelThread();
  renderIntel();
  document.querySelector('[data-proposal="' + id + '"]')?.scrollIntoView({ block: 'start' });
  setIntelStatus('Preview ready. Review the selected changes.');
}

/** keep: something on a card changed, so the page stays where it is and so does the box being typed in. */
export function renderIntel({ keep = false } = {}) {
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
  if (rail) draw(rail, intelRailHtml());

  const modelSwitch = $i('intel-model-switch');
  if (modelSwitch) draw(modelSwitch, intelModelSwitchHtml());

  const gate = $i('intel-disclosure');
  const accepted = disclosureAccepted();
  if (gate) gate.hidden = accepted && !intel.intelPrivacyDetailsOpen;
  // Once accepted, the one-line summary stands in for the card (phone CSS shows it).
  const privacyLine = $i('intel-privacy-line');
  if (privacyLine) privacyLine.hidden = !accepted;
  const privacyToggle = $i('intel-privacy-toggle');
  if (privacyToggle) privacyToggle.setAttribute('aria-expanded', String(intel.intelPrivacyDetailsOpen));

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
  if (input) input.disabled = !!blocker || intel.pending;
  if (send) send.disabled = !!blocker || intel.pending;
  if (stop) stop.hidden = !intel.pending;

  const clear = $i('intel-clear');
  if (clear) clear.hidden = intel.messages.length === 0;

  draw(thread, intel.messages.length
    ? intel.messages.map(intelMessageHtml).join('') + (intel.pending ? intelPendingHtml() : '')
    : (intel.pending ? intelPendingHtml() : intelEmptyHtml()));

  if (keep) {
    thread.scrollTop = top;
    if (typing) [...thread.querySelectorAll('[data-plan-row]')].find((n) => n.dataset.planRow === typing.dataset.planRow && n.closest('.ag-plan').dataset.plan === card)?.focus({ preventScroll: true });
  } else if (intel.messages.length || intel.pending) {
    thread.scrollTop = thread.scrollHeight;
    thread.dispatchEvent(new Event('intel-drawn', { bubbles: true }));
  }
}

/**
 * The status line is a permanent node outside the rebuilt thread — a live
 * region replaced wholesale announces nothing.
 */
export function setIntelStatus(text) {
  const el = $i('intel-status');
  if (el) el.textContent = text;
}
