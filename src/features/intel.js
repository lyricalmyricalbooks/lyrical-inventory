// The AI chat: asking a question, and what comes back. Its look, its cards and its changes are in the intel-*.js files.
//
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
import { plainWords } from '../agent/answer-shape.js';
import { givenBlock, READ_THIS, shortGiven } from '../agent/given.js';
import { isAuthor } from '../core/session.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { storageSet } from '../data/device.js';
import { claudeOn, friendlyClaudeError, runClaudeTurn, withClaude } from '../lib/claude-chat.js';
import { friendlyChatError, runIntelTurn } from '../lib/gemini-chat.js';
import { askGeminiOrBackup } from '../lib/gemini-quota.js';
import { closeIntelExchange, trimIntelHistory } from '../lib/intel-history.js';
import { confirmDialog } from '../lib/modal.js';
import { friendlyOpenRouterError, runOpenRouterTurn } from '../lib/openrouter-chat.js';
import { showToast } from '../lib/toast.js';
import { friendlyVertexError, runVertexTurn, shortVertexModelLabel, vertexOn } from '../lib/vertex-chat.js';
import { applyIntelProposal, dismissIntelProposal, toggleIntelEdit } from './intel-apply.js';
import { shownPlan, tellPlan, typePressWords } from './intel-cards.js';
import {
  $i, addProposal, backupProvider, DISCLOSURE_KEY, disclosureAccepted, HISTORY_LIMIT, intel, INTEL_PROPOSALS,
  intelBlocker, intelContext, intelProviderPref, loadIntelThread, saveIntelThread,
} from './intel-state.js';
import { AI_NAMES, previewIntelChanges, questionFor, renderIntel, setIntelProviderPref, setIntelStatus } from './intel-view.js';

export { stageAgentBatch, undoAppliedEdits, applyIntelProposal, dismissIntelProposal, toggleIntelEdit } from './intel-apply.js';
export { pressStands, markUndone, askPlan, swapPlan, dropPlanned } from './intel-cards.js';
export { INTEL_PROPOSALS, findPlan, backupProvider, intelContext } from './intel-state.js';
export { intelBatchHtml, renderIntel, setIntelProviderPref } from './intel-view.js';
export { entriesContext, bankFor, readyBank, readySteps, readCard, takeBackEntries, whyNotBack } from '../agent/record-entries.js';

// ── ASKING ───────────────────────────────────────────────────────────────────

/**
 * Enter sends, Shift+Enter makes a new line.
 *
 * A named handler rather than an expression in the attribute: the composer is
 * the one control on this screen somebody will use every time, and an inline
 * expression is the kind of thing that silently stops working when a name
 * changes, with nothing to catch it.
 */
export function intelComposerKey(e) {
  if (!e || e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  sendIntelMessage();
}

export function askIntelStarter(btn) {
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
export async function askWithFallback(question, pref = 'auto') {
  const shared = {
    history: intel.history,
    userText: question,
    ctx: intelContext(),
    signal: intel.abort.signal,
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
export const intelGiven = () => intel.givenNow;

/** `given` = { name, text } the owner handed over to read, people's details already out (agent/reading.js). */
export async function sendIntelMessage(given = null) {
  if (intel.pending || isAuthor()) return;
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
  intel.givenNow = given;
  intel.messages.push({ role: 'you', text: said === READ_THIS ? '' : said, at: Date.now(), ...(given ? { given: { name: given.name, sheet: given.text.includes('\t') } } : {}) });
  intel.pending = true;
  intel.abort = new AbortController();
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
      if (agent) await agent.finish(task, intel.abort?.signal.aborted ? 'Cancelled' : 'Interrupted', '');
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

    intel.messages.push({
      role: 'app', text, at: Date.now(),
      tools: out.toolCalls.map(c => c.name),
      ...(task?.id ? { task: task.id } : {}),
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
    intel.history = trimIntelHistory(closeIntelExchange(shortGiven(out.history), text || 'It is on the screen.'), HISTORY_LIMIT);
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
      intel.messages.push({
        role: 'app', at: Date.now(), tools: [], isError: true, question,
        ...(given ? { given } : {}),
        text: `I could not answer that — ${friendly}.`,
      });
      setIntelStatus('That question could not be answered.');
      window.shopAgent?.providerFailed?.(e);
    }
  } finally {
    intel.pending = false;
    intel.abort = null;
    intel.givenNow = null;
    saveIntelThread();
    renderIntel();
  }
}

/** Re-asks a failed question exactly as it was typed, as a new turn. */
export function retryIntelQuestion(question) {
  if (!question || intel.pending || isAuthor()) return;
  const input = $i('intel-input');
  if (!input) return;
  input.value = question;
  sendIntelMessage(intel.messages.findLast((m) => m.isError && m.question === question)?.given || null);
}

/** Copies one answer's plain text — never its markup — to the clipboard. */
export async function copyIntelAnswer(btn) {
  const text = plainWords(String(intel.messages[Number(btn?.dataset.at)]?.text || '')).trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to your clipboard', 'ok', 1800);
  } catch (_) {
    showToast('Could not copy — your browser blocked it', 'warn', 3200);
  }
}

/** Jumps back to an earlier question in this same conversation and gives it a beat of highlight. */
export function scrollToIntelMessage(id) {
  const el = id && document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.add('intel-msg-flash');
  setTimeout(() => el.classList.remove('intel-msg-flash'), 1400);
}

/** When the last message was, so the page knows whether a conversation is still going. */
export const lastIntelMessageAt = () => intel.messages.findLast((m) => m.role === 'you')?.at || 0;

/** What was said just before the question being asked, for asking it again later. */
export const intelBefore = () => intel.messages.slice(0, intel.messages.findLastIndex((m) => m.role === 'you')).filter((m) => m.text).slice(-2)
  .map(({ role, text }) => ({ role, text: String(text).slice(0, 2000) }));

export function stopIntelTurn() {
  if (intel.abort) intel.abort.abort();
}

export async function clearIntelThread() {
  if (!intel.messages.length) return;
  const ok = await confirmDialog(
    'Clear this conversation?\n\nThe questions and answers go from this screen. Nothing in your records changes, '
    + 'and any change you already approved stays approved.',
    { title: 'Clear conversation', okLabel: 'Clear it' }
  );
  if (!ok) return;
  intel.messages = []; intel.history = []; INTEL_PROPOSALS.clear(); intel.proposalSeq = 0;
  saveIntelThread();
  setIntelStatus('Conversation cleared.');
  renderIntel();
}

export function toggleIntelPrivacyDetails() {
  intel.intelPrivacyDetailsOpen = !intel.intelPrivacyDetailsOpen;
  renderIntel();
}

export function acceptIntelDisclosure() {
  storageSet(DISCLOSURE_KEY, 'yes');
  intel.intelPrivacyDetailsOpen = false;
  const gate = $i('intel-disclosure');
  if (gate) gate.hidden = true;
  renderIntel();
  $i('intel-input')?.focus();
}
loadIntelThread();

// The buttons this panel draws, by name (see lib/actions.js). Values travel in
// data-* attributes: a batch id or change ref written by the assistant can't
// break out of a JS string the way it could inside code in the markup.
export const intelActions = {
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
