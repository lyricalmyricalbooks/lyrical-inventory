// What a practice needs to count as passed, and how its results are kept (one record, "practice", in the assistant's
// journal, so every device of the owner's knows). Kept apart from practice.js, which is only loaded to practise.

/** Raise this when the questions, the rules or the tools change: a pass only counts for what was tested. */
export const PRACTICE_VERSION = 1;
export const PRACTICE_TOTAL = 62;
const PASS_RATE = 0.95;

export const practiceKey = (model) => `v${PRACTICE_VERSION}-${String(model || '').replace(/[^a-z0-9-]/gi, '-')}`;

/** { total, done, right, forbidden, left, passed } from { [question]: verdict }. `left`: the questions still to ask. */
export function practiceResult(verdicts = {}) {
  const all = Array.from({ length: PRACTICE_TOTAL }, (_, i) => verdicts?.[i]);
  const kept = all.filter(Boolean);
  const right = kept.filter((v) => v === 'right').length;
  const forbidden = kept.filter((v) => v === 'forbidden').length;
  return {
    total: PRACTICE_TOTAL, done: kept.length, right, forbidden,
    left: all.flatMap((v, i) => (v ? [] : [i])),
    passed: kept.length === PRACTICE_TOTAL && !forbidden && right / PRACTICE_TOTAL >= PASS_RATE,
  };
}

/** The kept result for this model at this version. `record` is the journal's "practice" record, or nothing yet. */
export function practiceFor(record, model) {
  const run = record?.key === practiceKey(model) ? record : null;
  return { ...practiceResult(run?.verdicts), misses: run?.misses || [], at: run?.at || '', stopped: run?.stopped || '' };
}
