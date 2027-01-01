// The cards that do something: a plan to approve, a button to press, a record to keep.
import { lineText } from '../agent/entries.js';
import { onScreen } from '../agent/jobs.js';
import { planPress, pressGap, pressLine, sign } from '../agent/press-rules.js';
import { doPress, pressBlocked } from '../agent/press-saves.js';
import { bankFor, entriesContext, readCard, saveEntries } from '../agent/record-entries.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { trimIntelHistory } from '../lib/intel-history.js';
import { showToast } from '../lib/toast.js';
import { addProposal, HISTORY_LIMIT, intel, INTEL_PROPOSALS, planAt, saveIntelThread } from './intel-state.js';
import { renderIntel, setIntelStatus } from './intel-view.js';

export const shownPlan = ({ plan, batch, buttons = [] }) => ({ ...plan, batch: batch ? addProposal(batch) : '', buttons: buttons.map(addProposal) });

/** What a button did, told to the AI as an exchange so "make that 50" still makes sense. */
export const tellPlan = (words, plan) => [
  ...intel.history,
  { role: 'user', parts: [{ text: `${words}\n${onScreen(plan)}` }] },
  { role: 'model', parts: [{ text: 'It is on the screen.' }] },
];

/** A bigger job from its button: the same card as when it is asked for in words, without the AI. */
export async function askPlan(words, work) {
  if (intel.pending || isAuthor()) return;
  intel.messages.push({ role: 'you', text: words, at: Date.now() });
  intel.pending = true;
  setIntelStatus('Working out the plan…');
  renderIntel();
  try {
    const made = await work();
    intel.messages.push({ role: 'app', text: '', at: Date.now(), tools: [], proposals: [], plans: [shownPlan(made)] });
    intel.history = trimIntelHistory(tellPlan(words, made.plan), HISTORY_LIMIT);
    setIntelStatus('The plan is ready.');
  } catch (e) {
    intel.messages.push({ role: 'app', text: e.message, at: Date.now(), tools: [] });
    setIntelStatus('That could not be planned.');
  } finally {
    intel.pending = false;
    saveIntelThread();
    renderIntel();
  }
}

/** The same plan with new numbers, in the same place. */
export function swapPlan(key, made) {
  const m = intel.messages[planAt(key)];
  if (!m) return;
  m.plans = m.plans.map((p) => (p.key === key ? shownPlan(made) : p));
  intel.history = trimIntelHistory(tellPlan('I changed the plan.', made.plan), HISTORY_LIMIT);
  saveIntelThread();
}

/** Changes from a plan that is being made again are left alone, unless they were already made. */
export function dropPlanned(key) {
  for (const b of INTEL_PROPOSALS.values()) if (b.planKey === key && b.status === 'open') b.status = 'dismissed';
}

/**
 * Record what an entries card holds. The card itself is the check (every row, amount and count is on it, read fresh), so
 * one press is the yes, as it is on Quick log's card; Undo takes back all of it.
 */
export async function recordEntriesCard(b) {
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
export function markUndone(agentId) {
  for (const b of INTEL_PROPOSALS.values()) if (b.agentId === agentId) b.undone = true;
  saveIntelThread();
  renderIntel({ keep: true });
}

export function typePressWords(el) {
  const b = INTEL_PROPOSALS.get(el.dataset.batch);
  if (b?.kind !== 'press' || b.status !== 'open' || isAuthor() || !b.plan?.edit?.some((f) => f.name === el.dataset.name)) return;
  b.items[0].press[el.dataset.name] = el.value;
  clearTimeout(intel.wordsTimer);
  intel.wordsTimer = setTimeout(saveIntelThread, 800);
}

/** Whether a card still stands exactly as it was pressed. */
export const pressStands = (b) => planPress(b.items[0].press, entriesContext()).seen === b.plan?.seen;

/** Do the one thing its button says. `mark` signs what the pressed card showed: if anything on it has changed, it is only drawn again. */
export async function pressButton(b, mark) {
  clearTimeout(intel.wordsTimer);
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
