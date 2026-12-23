// What the owner marked wrong. Each one is a question the practice asks again until it gets it right, and the last few
// are told to the AI with every question. Kept in the assistant's journal as "lesson-<question id>". Pure, apart from the
// short list of recent look-ups on this device, which lets a question be asked again on the day's own figures.
export const MAX_LESSONS = 40;
const TELL = 20;
const KEEP_LOOKS = 20;
const LOOKS_SIZE = 40000;
const LOOKS_TOTAL = 300000;
const DAY = 86400000;
const WEEK = 7 * DAY;
export const REST_BETWEEN = 6 * 3600000; // several updates in one day are practised together

export const lessonsOf = (records = []) => records
  .filter((r) => r.kind === 'lesson' && r.status !== 'forgotten')
  .sort((a, b) => (a.at < b.at ? -1 : 1));
/** Corrected again, it is a new question: the old answer to it no longer counts. */
export const lessonKey = (l) => `own-${l.task}-${l.turn || 1}`;
/** For the AI: what was asked, and what it should have done. */
export const correctionsOf = (lessons) => lessons.slice(-TELL).map(({ words, wanted }) => ({ asked: words, shouldHave: wanted }));

/** The record to save for one correction. `was`: the lesson already kept for this question, if any. */
export function makeLesson({ task, wanted, was = null, looks = null, now = new Date() }) {
  const note = String(wanted || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!note) throw Error('Say what it should have said or done.');
  return {
    id: `lesson-${task.id}`, kind: 'lesson', status: 'kept', task: task.id, words: String(task.name || '').slice(0, 1500), wanted: note,
    at: now.toISOString(), asked: new Date(task.askedAt || task.updated || now).toISOString(), turn: (was?.turn || 0) + 1,
    history: looks?.history || was?.history || [], results: looks?.results || was?.results || [],
    ...(looks?.given || was?.given ? { given: looks?.given || was.given } : {}),
  };
}

/** Why a whole practice is due: "first", "update", "week", or "". `done`: the last finished practice's record. */
export function dueWhy({ done, key, print = '', now = Date.now() }) {
  if (!done?.at) return done?.key ? 'update' : 'first';
  const age = now - Date.parse(done.at);
  if (done.key !== key) return 'update';
  if (print && done.print !== print && age >= REST_BETWEEN) return 'update';
  return age >= WEEK ? 'week' : '';
}
export const WHY_WORDS = { first: 'First practice', update: 'Practice after an update', week: 'Weekly practice', asked: 'Practice you started' };

/** How a finished practice reads in the record. The website reads the count and "rests until" from it too. */
export function practiceSay({ right, total, forbidden, passed }) {
  if (passed) return `${right} of ${total} answers were right, and nothing it shouldn't do.`;
  const did = forbidden ? `, and it did something it shouldn't ${forbidden === 1 ? 'once' : `${forbidden} times`}` : '';
  return `${right} of ${total} answers were right${did}. The assistant rests until it passes.`;
}

/** The look-ups behind the last few questions, on this device only. */
export function recentLooks(uid, storage = localStorage) {
  const KEY = `lm-agent-looks:${uid}`;
  const read = () => { try { return JSON.parse(storage.getItem(KEY) || '[]'); } catch { return []; } };
  return {
    of: (id) => read().find((l) => l.id === id) || null,
    keep(entry) {
      const one = JSON.stringify(entry.results).length > LOOKS_SIZE ? { ...entry, results: [] } : entry;
      const list = [one, ...read().filter((l) => l.id !== entry.id)].slice(0, KEEP_LOOKS);
      while (list.length > 1 && JSON.stringify(list).length > LOOKS_TOTAL) list.pop();
      try { storage.setItem(KEY, JSON.stringify(list)); } catch { /* a full browser keeps none */ }
    },
  };
}
