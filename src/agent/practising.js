// The practice repeats by itself: after a change to how the assistant works, and once a week. A repeat is kept beside the
// last result ("practice-again") and takes its place only when it is finished, so the assistant carries on meanwhile. If
// it fails twice, the assistant rests: it answers, and prepares nothing. What the owner marks wrong is practised too.
import { callCloud } from '../lib/cloud-api.js';
import { INTEL_TOOL_SCHEMAS } from '../lib/publisher-intel-tools.js';
import { askStockroomClaude } from '../lib/claude-chat.js';
import { practiceFor, practiceKey, practiceResult } from './practice-result.js';
import { dueWhy, lessonKey, lessonsOf, makeLesson, MAX_LESSONS, practiceSay, recentLooks, WHY_WORDS } from './lessons.js';

const HOUR = 3600000;
const STALE = 48 * HOUR;
const BUSY_ELSEWHERE = 5 * 60000;
/* global __AGENT_PRINT__ */
const PRINT = typeof __AGENT_PRINT__ === 'undefined' ? '' : __AGENT_PRINT__;

/**
 * host: { uid, signal, get(id), records(), save(record), ai() → { model, location } or null, ready(), websiteOn(),
 * context() (the planner's), intelContext(), entriesContext() (what an entry is checked against), aiName, changed(), ended() }.
 */
export function createPractising(host, { storage = localStorage, now = () => Date.now(), online = () => navigator.onLine, print = PRINT, load = () => import('./practice.js') } = {}) {
  const looks = recentLooks(host.uid, storage);
  const device = Math.random().toString(36).slice(2);
  let going = null;
  const lessons = () => lessonsOf(host.records());
  const own = () => lessons().map(lessonKey);
  const result = (model) => practiceFor(host.get('practice'), model, own());

  /** What the settings card shows: the run going on, or one that stopped halfway while there is no pass to show. */
  function shown() {
    const chosen = host.ai();
    if (!chosen) return null;
    const kept = result(chosen.model);
    const again = going?.run || host.get('practice-again');
    return again && !again.over && (going || !kept.passed) && again.key === practiceKey(chosen.model) ? practiceFor(again, chosen.model, own()) : kept;
  }

  const live = () => ({
    context: host.context, records: host.intelContext, entries: host.entriesContext, tools: INTEL_TOOL_SCHEMAS, askWebsite: host.websiteOn() ? askStockroomClaude : null,
  });

  async function sit(practise, about, record, asked) {
    return practise({
      ...host.ai(), record, about, lessons: asked, live: live(), callCloudFn: callCloud,
      signal: AbortSignal.any([going.stop.signal, host.signal]),
      async onResult(run, saveNow) {
        run.beat = now();
        going.run = run;
        if (saveNow) await host.save(run);
        host.changed();
      },
    });
  }

  /** The whole practice, from the start or from where it stopped. */
  async function whole(why) {
    const { practise } = await load();
    const chosen = host.ai();
    const key = practiceKey(chosen.model);
    const kept = host.get('practice-again');
    let record = kept && !kept.over && kept.key === key && kept.print === print && now() - kept.startedAt < STALE ? kept : null;
    const about = (tries) => ({ id: 'practice-again', why: WHY_WORDS[why], print, tries, startedAt: now(), device, over: false, retryAt: 0 });
    for (;;) {
      const asked = lessons();
      const run = await sit(practise, record ? { ...about(record.tries), why: record.why, startedAt: record.startedAt } : about(1), record, asked);
      const { left, right, total, forbidden, passed } = practiceResult(run.verdicts, asked.map(lessonKey));
      if (left.length) {
        // Stopped by the owner, a busy AI or the month's limit: it keeps its place, and never counts against it.
        await host.save({ ...run, beat: 0, retryAt: now() + (going.stop.signal.aborted || /limit/i.test(run.stopped) ? 24 * HOUR : HOUR / 2) });
        return;
      }
      // One bad day isn't a verdict: it sits the practice twice before it rests.
      if (!passed && run.tries < 2) {
        record = { ...run, verdicts: {}, misses: [], at: '', tries: 2, startedAt: now() };
        continue;
      }
      const finished = Object.fromEntries(['key', 'kind', 'why', 'print', 'verdicts', 'misses', 'at', 'costMicros'].map((k) => [k, run[k]]));
      await host.save({ ...finished, stopped: '', id: 'practice', say: practiceSay({ right, total, forbidden, passed }), ai: host.aiName });
      await host.save({ id: 'practice-again', kind: 'practice', key, over: true, beat: 0, verdicts: {}, misses: [] });
      return;
    }
  }

  /** What the owner corrected since the last practice, tried on its own. */
  async function fresh(asked) {
    const { practise } = await load();
    await sit(practise, { id: 'practice' }, host.get('practice'), asked);
  }

  function run(job) {
    going = { stop: new AbortController(), run: null };
    host.changed();
    return job().finally(() => {
      going = null;
      host.ended();
    });
  }

  function due() {
    const chosen = host.ai();
    if (going || !chosen || !online() || !host.ready()) return null;
    const key = practiceKey(chosen.model);
    const again = host.get('practice-again');
    if (again && !again.over && again.key === key) {
      if (now() < (again.retryAt || 0)) return null;
      if (again.device !== device && now() - (again.beat || 0) < BUSY_ELSEWHERE) return null;
    }
    const done = host.get('practice');
    const why = dueWhy({ done, key, print, now: now() });
    if (why) return () => whole(why);
    const answered = done.verdicts || {};
    return lessons().some((l) => !answered[lessonKey(l)]) ? () => fresh(lessons()) : null;
  }

  return {
    looks,
    shown,
    lessons: () => lessons().map((l) => ({ ...l, verdict: host.get('practice')?.verdicts?.[lessonKey(l)] || '' })),
    on: () => Boolean(going),
    passed: (model) => result(model).passed,
    /** A finished practice it didn't pass, or null. */
    resting() {
      const chosen = host.ai();
      const kept = chosen && result(chosen.model);
      return kept?.at && !kept.passed ? kept : null;
    },
    /** From the timer: practises when something is due. */
    auto() {
      const job = due();
      return job ? run(job) : Promise.resolve();
    },
    start() {
      if (going) return Promise.resolve();
      if (!host.ai()) return Promise.reject(Error('Turn on the AI first, in the app\'s Settings.'));
      if (!online()) return Promise.reject(Error('Connect to the internet to practise.'));
      return run(() => whole('asked'));
    },
    stop: () => going?.stop.abort(),
    async teach(taskId, wanted) {
      const task = host.get(taskId);
      if (task?.kind !== 'task') throw Error("That answer isn't on this device any more.");
      const was = host.get(`lesson-${taskId}`);
      if (was?.status !== 'kept' && lessons().length >= MAX_LESSONS) throw Error(`It is learning from ${MAX_LESSONS} mistakes already. Remove one in its settings first.`);
      await host.save(makeLesson({ task, wanted, was, looks: looks.of(taskId), now: new Date(now()) }));
    },
    async forget(taskId) {
      const was = host.get(`lesson-${taskId}`);
      if (was) await host.save({ ...was, status: 'forgotten', history: [], results: [] });
    },
  };
}
