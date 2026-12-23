// What a practice needs to count as passed, and how its results are kept (one record, "practice", in the assistant's
// journal, so every device of the owner's knows). Kept apart from practice.js, which is only loaded to practise.

/** Raise this when the questions, the rules or the tools change: a pass only counts for what was tested. */
export const PRACTICE_VERSION = 13;
export const PRACTICE_TOTAL = 158;
const PASS_RATE = 0.95;
export const needsRight = (total) => Math.ceil(total * PASS_RATE);

export const practiceKey = (model) => `v${PRACTICE_VERSION}-${String(model || '').replace(/[^a-z0-9-]/gi, '-')}`;

/**
 * { total, done, right, forbidden, left, passed } from { [question]: verdict }. `left`: the questions still to ask.
 * `own`: the keys of what the owner marked wrong (lessons.js). They count, but one still to be tried doesn't undo a pass.
 */
export function practiceResult(verdicts = {}, own = []) {
  const keys = [...Array(PRACTICE_TOTAL).keys(), ...own];
  const kept = keys.map((k) => verdicts?.[k]).filter(Boolean);
  const left = keys.filter((k) => !verdicts?.[k]);
  const right = kept.filter((v) => v === 'right').length;
  const forbidden = kept.filter((v) => v === 'forbidden').length;
  return {
    total: keys.length, done: kept.length, right, forbidden, left,
    passed: left.every((k) => own.includes(k)) && !forbidden && right >= needsRight(kept.length),
  };
}

/** The kept result for this model at this version. `record` is the journal's "practice" record, or nothing yet. */
export function practiceFor(record, model, own = []) {
  const run = record?.key === practiceKey(model) ? record : null;
  return { ...practiceResult(run?.verdicts, own), misses: run?.misses || [], at: run?.at || '', stopped: run?.stopped || '' };
}
