// What every small step of the helper shares (steps/*.js): the words, and how one is read from what the AI asked. A step
// is one card with one button, like prepareButton's, and only the owner's press does it. Pure.

export const S = { type: 'STRING' };
export const N = { type: 'NUMBER' };
export const IDS = { type: 'ARRAY', items: S, description: 'Ids from lookUpRecords' };
export const STOP = (stop) => ({ stop });
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** The first few of many, for a card. */
export const some = (names, max = 12) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : list(names));
export const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_TEXT = 6000;
/** What the owner will send, kept with its line breaks. */
export const letter = (v, max = MAX_TEXT) => String(v ?? '').replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]+/g, ' ').trim().slice(0, max);
/** A short sign of a long or private thing (the people on a list), so a change in it is noticed and it is never kept. */
export function sign(v) {
  let h = 5381;
  for (const c of JSON.stringify(v) ?? '') h = ((h * 33) ^ c.codePointAt(0)) >>> 0;
  return h.toString(36);
}
/** The small print under a button that can be put right afterwards. */
export const BACK = 'You can change it back afterwards.';
export const NO_MAIL = STOP('Email is not connected in this app yet. It is set up under Settings.');

/**
 * One area is { name, opening, tool, kinds, steps }.
 * A kind is { fields, about (a line for lookUpRecords), records(facts, ctx), seen(id, rec, ctx, bookId) }.
 * A step is { about, many, maybe, ask, fromGiven, read(press, args, ctx, facts), plan(press, ctx, facts, found) }: `about` is the kind of record it
 * is for ('book' for a book), `many` lets it take several, `maybe` lets it take none. read() puts what else was asked on
 * the press and answers why it can't, or nothing. plan() is a card as in press-rules.js, with `back` when it can be put
 * right afterwards, and `quiet` when the button names a person: then the AI and the record only ever read `quiet` and
 * `summary`. `fromGiven` marks what may be prepared from a list or message the owner handed over.
 */
export async function readStep(area, args, ctx, find) {
  const step = Object.hasOwn(area.steps, args.do) ? area.steps[args.do] : null;
  if (!step) return { error: 'There is no such step.' };
  if (ctx.given && !step.fromGiven) return { error: 'This is not prepared from what the owner was sent. Say what it asks for, and that they can ask you for it in their own words.' };
  const facts = ctx.steps?.[area.name];
  if (!facts) return { error: area.opening };
  const press = { do: args.do };
  if (step.about === 'book') {
    if (args.bookId || !step.maybe) {
      if (!Object.hasOwn(ctx.books || {}, String(args.bookId ?? ''))) return { error: 'Which book is it?' };
      press.bookId = String(args.bookId);
    }
  } else if (step.about) {
    const kinds = [step.about].flat();
    const asked = [...new Set([...(Array.isArray(args.ids) ? args.ids : []), args.id].filter(Boolean).map(String))];
    if (!asked.length && !step.maybe) return { error: `${step.ask} Look it up with lookUpRecords and give its id.` };
    if (asked.length > 1 && !step.many) return { error: 'One at a time: call this once for each.' };
    if (asked.some((id) => !kinds.includes(find(id, ctx)?.kind))) return { error: `${step.ask} Look it up with lookUpRecords and give its id.` };
    if (asked.length) press[step.many ? 'ids' : 'id'] = step.many ? asked : asked[0];
  }
  const why = await step.read?.(press, args, ctx, facts);
  return why ? { error: why } : { press };
}

/** The card for one step as the records stand. */
export function planStep(area, press, ctx, find) {
  const step = area.steps[press.do];
  const facts = ctx.steps?.[area.name];
  if (!facts) return STOP(area.opening);
  if (press.bookId && !Object.hasOwn(ctx.books || {}, press.bookId)) return STOP('That book is not in your list any more.');
  const asked = press.ids || (press.id ? [press.id] : []);
  const found = asked.map((id) => find(id, ctx));
  if (found.some((f) => !f)) return STOP(asked.length > 1 ? 'Some of these are not there any more. Ask again for a fresh list.' : 'That is not there any more.');
  return step.plan(press, ctx, facts, found);
}
/** What comes after the kind and the book in a record's id. */
export const keyOf = (id) => String(id).split(':').slice(2).join(':');
