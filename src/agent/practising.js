// The practice starts only when the owner presses for it: nothing here may ask the AI by itself (the owner's standing
// instruction, 24 December 2026). A repeat is kept beside the last result ("practice-again") and takes its place only when
// it is finished, so the assistant carries on meanwhile. If it fails, the assistant rests: it answers, and prepares nothing.
import { getLocalStorage } from '../data/device.js';
import { aiOff, aiOffError } from '../lib/ai-switch.js';
import { callCloud } from '../lib/cloud-api.js';
import { INTEL_TOOL_SCHEMAS } from '../lib/publisher-intel-tools.js';
import { askStockroomClaude } from '../lib/claude-chat.js';
import { practiceFor, practiceKey, practiceResult } from './practice-result.js';
import { lessonKey, lessonsOf, makeLesson, MAX_LESSONS, practiceSay, recentLooks, WHY_WORDS } from './lessons.js';

const HOUR = 3600000;
const STALE = 48 * HOUR;
/* global __AGENT_PRINT__ */
const PRINT = typeof __AGENT_PRINT__ === 'undefined' ? '' : __AGENT_PRINT__;

/**
 * host: { uid, signal, get(id), records(), save(record), ai() → { model, location } or null, ready(), websiteOn(),
 * context() (the planner's), intelContext(), entriesContext() (what an entry is checked against), aiName, changed(), ended() }.
 */
export function createPractising(host, { storage = getLocalStorage(), now = () => Date.now(), online = () => navigator.onLine, print = PRINT, load = () => import('./practice.js') } = {}) {
  const looks = recentLooks(host.uid, storage);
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
        going.run = run;
        if (saveNow) await host.save(run);
        host.changed();
      },
    });
  }

  /** The whole practice, once: from the start, or from where it stopped. */
  async function whole() {
    const { practise } = await load();
    const key = practiceKey(host.ai().model);
    const kept = host.get('practice-again');
    const record = kept && !kept.over && kept.key === key && kept.print === print && now() - kept.startedAt < STALE ? kept : null;
    const about = { id: 'practice-again', why: WHY_WORDS.asked, print, startedAt: record?.startedAt || now(), over: false };
    const asked = lessons();
    const run = await sit(practise, about, record, asked);
    const { left, right, total, forbidden, passed } = practiceResult(run.verdicts, asked.map(lessonKey));
    if (left.length) {
      // Stopped by the owner, a busy AI or the month's limit: it keeps its place, and never counts against it.
      await host.save(run);
      return;
    }
    const finished = Object.fromEntries(['key', 'kind', 'why', 'print', 'verdicts', 'misses', 'at', 'costMicros'].map((k) => [k, run[k]]));
    await host.save({ ...finished, stopped: '', id: 'practice', say: practiceSay({ right, total, forbidden, passed }), ai: host.aiName });
    await host.save({ id: 'practice-again', kind: 'practice', key, over: true, verdicts: {}, misses: [] });
  }

  function run(job) {
    going = { stop: new AbortController(), run: null };
    host.changed();
    return job().finally(() => {
      going = null;
      host.ended();
    });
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
    /** From the owner's button, and nowhere else. */
    start() {
      if (going) return Promise.resolve();
      if (aiOff()) return Promise.reject(aiOffError());
      if (!host.ai()) return Promise.reject(Error('Turn on the AI first, in the app\'s Settings.'));
      if (!online()) return Promise.reject(Error('Connect to the internet to practise.'));
      return run(whole);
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
