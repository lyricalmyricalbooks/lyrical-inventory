// Planning a bigger job from the chat: asks the website to work it out, puts this app's parts in Approvals, and keeps the
// card in the chat true to what became of each part. Nothing here is sent, paid or closed.
import { askStockroomClaude } from '../lib/claude-chat.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { artistSettlementStatement, planArtistSettlement } from '../lib/artist-settlement.js';
import { needsSettleUp } from '../lib/settle-up-view.js';
import { websiteAdmin } from '../lib/app-switch.js';
import { readPlan, plannedWords } from './jobs.js';
import { billedTo } from './change-rules.js';
import { preparePress } from './press-rules.js';
import { changeDid } from './record.js';
import { renderPlan } from './views/plan-view.js';

const DAYS_WATCHED = 30;
const MAX_STATEMENTS = 8;
const MAX_BUTTONS = 6;

/** A statement for every author whose account isn't settled, in the words the settle-up screen uses. */
export function authorStatements({ books = {}, states = {}, today = '' }) {
  return Object.entries(books).flatMap(([id, book]) => {
    const settle = states[id] ? planArtistSettlement(book, states[id]) : null;
    if (!settle?.hasWork || !needsSettleUp(settle.balance)) return [];
    return [{ title: `Statement for ${book.author || 'the author'}, ${book.title}`, text: artistSettlementStatement(book, settle.balance, today) }];
  }).slice(0, MAX_STATEMENTS);
}

/**
 * What can't be taken back at the end of a job, each a card of its own under the plan with its own button: a reminder for
 * every late invoice, and at month end asking an author who owes you. `ctx`: what the named buttons are checked against.
 */
export async function planButtons(job, ctx, key) {
  if (!['month', 'shops'].includes(job) || !ctx?.press || ctx.given) return { buttons: [], reminded: [] };
  const late = ctx.press.reminders?.due || [];
  const wanted = [
    ...late.map(({ bookId, inv }) => ({ args: { do: 'email_reminder', id: `invoice:${bookId}:${inv.id}` }, shop: billedTo(inv, '') })),
    ...(job === 'month' ? Object.keys(ctx.books || {}).map((bookId) => ({ args: { do: 'ask_author_payment', bookId } })) : []),
  ];
  const buttons = [];
  const missed = new Set();
  const shops = new Set();
  for (const { args, shop } of wanted) {
    const batch = buttons.length < MAX_BUTTONS ? (await preparePress(args, ctx)).batch : null;
    if (batch) buttons.push({ ...batch, agentId: crypto.randomUUID(), planKey: key });
    if (shop) (batch ? shops : missed).add(shop);
  }
  return { buttons, reminded: [...shops].filter((s) => !missed.has(s)) };
}

const said = (e) => {
  const words = e?.__alreadyFriendly ? String(e.message || '').trim() : '';
  return words ? `${words[0].toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? '' : '.'}` : 'The website could not be reached just now, so this was not planned.';
};

/** Every card that came with a plan, so the record knows what became of each. */
export const batchesOf = ({ batch, buttons = [] }) => [...(batch ? [batch] : []), ...buttons].map((b) => b.agentId);

/** host: { esc, get, records, save, context(), intelContext(), entries() (what the named buttons are checked against), intel(), task() (the question being answered), online(), redraw() } */
export function createPlans(host, { ask = askStockroomClaude } = {}) {
  const { esc, get } = host;
  let made = [];
  const typed = new Map();
  let busy = '';
  let trouble = { key: '', text: '' };

  /** The same job planned before: the parts nobody has answered are let go, as the website does with its own. */
  async function letGo(key) {
    for (const x of host.records()) {
      if (x.kind === 'work' && x.from === 'plan' && x.plan === key && ['open', 'postponed'].includes(x.status)) await host.save({ ...x, status: 'cancelled' });
    }
    host.intel().dropPlanned(key);
  }

  async function layOut(input, task = host.task()?.id) {
    let out;
    try {
      out = await ask({ op: 'website', job: input });
    } catch (e) {
      throw Error(said(e));
    }
    const { plan, steps, edits } = readPlan(out);
    await letGo(plan.key);
    plan.task = task || '';
    let batch = null;
    if (edits.length) {
      const res = runIntelTool('proposeEdits', { edits, summary: plan.title }, host.intelContext());
      if (res.ok) batch = { ...res.batch, agentId: crypto.randomUUID(), planKey: plan.key };
      else plan.notes.push(res.rejected?.[0]?.reason || res.error);
    }
    for (const { step, summary } of steps) {
      const id = crypto.randomUUID();
      await host.save({ id, kind: 'work', from: 'plan', plan: plan.key, name: summary, status: 'open', step, task, summary: step.reason });
      plan.here.push(id);
    }
    const { buttons, reminded } = await planButtons(plan.job, host.entries?.(), plan.key);
    // A shop with a button doesn't need the same reminder as a draft to copy.
    plan.texts = plan.texts.filter((t) => !(/^Reminder\b/i.test(t.title) && reminded.some((s) => t.title.includes(s))));
    if (plan.job === 'month') plan.texts.push(...authorStatements(host.context()));
    return { plan, batch, buttons, words: plannedWords(plan, [...steps.map((s) => s.summary), ...(batch ? batch.items.map((i) => `${i.record}: ${i.fieldLabel} to ${i.afterText}`) : [])], buttons.map((b) => b.plan.button)) };
  }

  const said_ = (plan) => [`${plan.title}. ${plan.basis}`, ...plan.rows.map((r) => `${r.title}${r.copies == null ? '' : `, ${r.copies}`}: ${r.sub}`)].join('\n').slice(0, 4000);
  /** A job from a button, without the AI: written down like any other question. */
  async function fromButton(input, words) {
    const id = crypto.randomUUID();
    const made_ = await layOut(input, id);
    await host.save({
      id, kind: 'task', name: words, status: 'Answered', summary: said_(made_.plan), steps: ['planJob'], askedAt: Date.now(),
      batches: batchesOf(made_), site: made_.plan.site,
    });
    return made_;
  }

  async function again(key, input) {
    if (busy) return;
    const old = host.intel().findPlan(key);
    if (!old) return;
    busy = key;
    trouble = { key: '', text: '' };
    host.redraw();
    try {
      const next = await layOut(input, old.task || undefined);
      const task = get(old.task);
      if (task) await host.save({ ...task, summary: said_(next.plan), site: next.plan.site, batches: [...(task.batches || []), ...batchesOf(next)] });
      typed.delete(key);
      host.intel().swapPlan(key, next);
    } catch (e) {
      trouble = { key, text: e.message };
    }
    busy = '';
    host.redraw();
  }

  const siteOf = (plan) => {
    const kept = new Map((get(plan.task)?.site || []).map((s) => [s.id, s]));
    return plan.site.map((s) => kept.get(s.id) || s);
  };

  return {
    fromButton,
    /** For the AI's own call: the plan is held until its answer is shown. */
    async layOut(input) {
      const one = await layOut(input);
      made = [...made.filter((m) => m.plan.key !== one.plan.key), one];
      return one.words;
    },
    take() {
      const out = made;
      made = [];
      return out;
    },
    html(plan, { old = false, batch = null } = {}) {
      return renderPlan({
        plan, old, typed: typed.get(plan.key), busy: busy === plan.key, problem: trouble.key === plan.key ? trouble.text : '',
        parts: plan.here.map(get).filter(Boolean), site: siteOf(plan), books: host.context().books,
        edits: batch?.status === 'open' ? batch.items.length : 0, answered: Boolean(batch && batch.status !== 'open'),
        websiteAdmin: websiteAdmin(), esc,
      });
    },
    type(key, id, value) {
      typed.set(key, { ...typed.get(key), [id]: value });
    },
    acts: {
      'plan-numbers'(key) {
        const plan = host.intel().findPlan(key);
        const now = typed.get(key) || {};
        if (Object.values(now).some((n) => !/^\d{1,6}$/.test(String(n).trim()))) {
          trouble = { key, text: 'Use whole numbers.' };
          return host.redraw();
        }
        const copies = new Map((plan.input.copies || []).map((c) => [c.id, c.copies]));
        for (const [id, n] of Object.entries(now)) copies.set(id, Number(n));
        return again(key, { ...plan.input, copies: [...copies].map(([id, n]) => ({ id, copies: n })) });
      },
      'plan-back'(key) {
        typed.delete(key);
        trouble = { key: '', text: '' };
        host.redraw();
      },
      'plan-side'(id) {
        const [key, side] = JSON.parse(id);
        const plan = host.intel().findPlan(key);
        return plan?.choice?.value === side ? undefined : again(key, { ...plan.input, side });
      },
    },
    /** What became of the parts waiting on the website. An older website answers without them, and they stay as they were. */
    async watch() {
      if (!host.online()) return;
      const since = Date.now() - DAYS_WATCHED * 86400000;
      const tasks = host.records().filter((x) => x.kind === 'task' && (x.askedAt || 0) > since && x.site?.some((s) => s.status === 'waiting'));
      const ids = tasks.flatMap((t) => t.site.filter((s) => s.status === 'waiting').map((s) => s.id)).slice(0, 40);
      if (!ids.length) return;
      const { changes } = await ask({ op: 'website', parts: ids });
      if (!Array.isArray(changes)) return;
      const now = new Map(changes.map((c) => [c.id, changeDid(c).status]));
      let moved = false;
      for (const t of tasks) {
        const site = t.site.map((s) => (now.has(s.id) ? { ...s, status: now.get(s.id) } : s));
        if (JSON.stringify(site) === JSON.stringify(t.site)) continue;
        await host.save({ ...get(t.id), site });
        moved = true;
      }
      if (moved) host.redraw();
    },
  };
}
