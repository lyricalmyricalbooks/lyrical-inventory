// The bigger jobs: asked for once, laid out across both apps, with a yes for each part. The website works every one out
// (docs/website-link.md › Requests between the Assistants), so both apps count the same way. Its own parts wait there;
// the parts that are this app's come back to be prepared here. Pure.
import { changeDid } from './record.js';

const S = { type: 'STRING' };
const DAY = { type: 'STRING', description: 'YYYY-MM-DD' };
const IDS = { type: 'ARRAY', items: S };
/** The ones the AI may plan. The last two come from a button or the note; their look-ups answer a question about them. */
export const AI_JOBS = ['restock', 'orders', 'fair', 'fair_back', 'new_book', 'shops', 'month', 'match'];
export const JOBS = [...AI_JOBS, 'check', 'ahead'];

export const jobTool = {
  name: 'planJob',
  description:
    "Lay out a whole job across both apps, ready for the owner's yes to each part: restock (which books run out and how many to print, with a note to the printer), orders (paid orders with a problem: waiting too long, an address with something missing, a refund only one app knows), fair (what to pack, and a discount code if wanted), fair_back (after a fair: count what came back against what was packed and sold), new_book (a hidden page on the website and the book in this app), shops (shops that owe or have gone quiet, with a draft to each and a button for each late invoice), month (what is missing before a month is closed, the author statements, and a button for each late invoice or author who owes), match (everything the two apps disagree on, each with its fix). It works out every number, row and draft itself: pass on only what the owner said. Getting the day's website orders packed and sent, and launching a book on a day, are asked for in the website's own Assistant, so for those say that and prepare nothing.",
  parameters: {
    type: 'OBJECT',
    required: ['job'],
    properties: {
      job: { type: 'STRING', enum: AI_JOBS },
      only: { ...IDS, description: 'Only these books (their ids here), or these shops by name. Leave out for all' },
      copies: {
        type: 'ARRAY',
        description: "The owner's own numbers of copies to print or pack",
        items: { type: 'OBJECT', required: ['id', 'copies'], properties: { id: S, copies: { type: 'INTEGER' } } },
      },
      fair: { type: 'STRING', description: 'fair, fair_back: its name, such as Montreal fair' },
      from: DAY,
      to: DAY,
      codePercent: { type: 'NUMBER', description: 'fair: percent off, only when the owner wants a code' },
      code: { type: 'STRING', description: 'fair: the code, when the owner named one' },
      title: { type: 'STRING', description: 'new_book: its title' },
      author: S,
      price: { type: 'NUMBER' },
      stock: { type: 'INTEGER' },
      description: { type: 'STRING', description: 'new_book: only when the owner said something about the book to write it from' },
      searchTitle: S,
      searchDescription: S,
      month: { type: 'STRING', description: 'month: YYYY-MM. Leave out for the last finished month' },
      side: { type: 'STRING', enum: ['inventory', 'website'], description: "match: whose values are right. Leave out for this app's" },
    },
  },
};

/** The jobs behind the button beside the question box. One that needs a detail first puts its opening words in the box. */
export const JOB_MENU = [
  { title: 'Restock list', sub: 'What runs out, and how many to print', job: { job: 'restock' } },
  { title: 'Order problems', sub: "Waiting too long, or an address that isn't complete", job: { job: 'orders' } },
  { title: 'Look ahead', sub: 'When books run out, what a reprint costs, who owes you', job: { job: 'ahead' } },
  { title: 'What looks wrong', sub: 'Prices under cost, sales that stopped, codes that never end', job: { job: 'check' } },
  { title: 'Fair kit', sub: 'What to pack, and a code for the weekend', words: 'Get me ready for this fair: ' },
  { title: 'Back from a fair', sub: 'Count what came back against the packing list', job: { job: 'fair_back' } },
  { title: 'New book', sub: 'In both apps, hidden until you publish it', words: 'Set up a new book in both apps: ' },
  { title: 'Shops to write to', sub: 'Who owes you or has gone quiet, with a draft each', job: { job: 'shops' } },
  { title: 'Month end', sub: 'What is missing, and the author statements', job: { job: 'month' } },
  { title: 'Match both apps', sub: 'Prices, names, stock and orders that differ', job: { job: 'match' } },
];

const list = (v) => (Array.isArray(v) ? v : []);
const text = (v, max = 400) => String(v ?? '').trim().slice(0, max);
const whole = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const AREAS = ['stock', 'fair', 'book', 'close', 'other'];

/** The website names a part from where it stands ("Ask the inventory app to plan a fair"). Here it is simply "Plan a fair". */
const fromHere = (summary) => {
  const words = summary.replace(/^Ask the inventory app(?: to|:)?\s+/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Old beside new for a part that waits on the website. Its heading names the book already, so a row says only what changes. */
const siteRows = (c) => {
  const products = new Set(list(c.changes).map((l) => l?.product));
  const own = products.size === 1 ? { ...c, changes: c.changes.map((l) => ({ ...l, product: '' })) } : c;
  return c.make ? [] : changeDid(own).rows.slice(0, 12).map((r) => ({ label: text(r.label, 200), from: text(r.from), to: text(r.to) }));
};

/**
 * The website's answer in one tidy shape, kept with the chat.
 * site: its parts, waiting there. steps: the parts to put in this app's Approvals. edits: changes to this app's books.
 */
export function readPlan(out) {
  const p = out?.plan;
  if (!p || !JOBS.includes(p.job)) throw Error('The website could not plan that just now.');
  const there = list(out.there).slice(0, 20);
  return {
    plan: {
      job: p.job,
      key: text(p.key, 200) || p.job,
      title: text(p.title, 200),
      basis: text(p.basis, 600),
      input: p.input && typeof p.input === 'object' ? p.input : { job: p.job },
      edit: text(p.edit, 60),
      rows: list(p.rows).filter((r) => !r?.part).slice(0, 40).map((r) => ({
        id: text(r.id, 200), title: text(r.title, 200), sub: text(r.sub), ...(p.edit ? { copies: whole(r.copies) } : {}),
      })),
      choice: p.choice ? { value: text(p.choice.value, 20), options: list(p.choice.options).slice(0, 3).map((o) => [text(o?.[0], 20), text(o?.[1], 60)]) } : null,
      texts: list(p.texts).slice(0, 12).map((t) => ({ title: text(t?.title, 200), text: text(t?.text, 4000) })),
      links: list(p.links).slice(0, 4).filter((l) => l?.tab).map((l) => ({ label: text(l.label, 60), tab: text(l.tab, 40) })),
      notes: list(p.notes).slice(0, 6).map((n) => text(n)),
      site: list(out.changes).filter((c) => c?.id).map((c) => ({ id: text(c.id, 200), summary: text(c.summary), rows: siteRows(c), status: 'waiting' })),
      here: [],
    },
    steps: there.filter((t) => !list(t?.edits).length).map((t) => ({
      summary: fromHere(text(t.summary, 200)) || 'A job for you',
      step: {
        area: AREAS.includes(t.area) ? t.area : 'other',
        bookId: text(t.bookId, 200),
        reason: text(t.reason, 1500),
        draft: text(t.draft, 2500),
        ...(list(t.pack).length ? { pack: list(t.pack).slice(0, 200).filter((x) => x?.id && whole(x.copies) !== null).map((x) => ({ id: String(x.id), copies: x.copies })) } : {}),
      },
    })),
    edits: there.flatMap((t) => list(t?.edits)),
  };
}

/** What the AI is told once a job is planned: enough to speak about it, never to repeat it. */
export const plannedWords = (plan, waiting = [], buttons = []) => ({
  planned: plan.title,
  onItsCard: { about: plan.basis, rows: plan.rows, waitingForAYes: [...plan.site.map((s) => s.summary), ...waiting], drafts: plan.texts.map((t) => t.title) },
  ...(buttons.length ? { buttonsUnderIt: buttons } : {}),
  ...(plan.notes.length ? { notPrepared: plan.notes } : {}),
});

/** How a plan the owner made or changed with a button is told to the AI with the next question. */
export const onScreen = (plan) =>
  `(Plan on screen: ${JSON.stringify(plan.input)}${plan.edit ? `; ${plan.rows.map((r) => `${r.title} ${r.copies ?? 'no number'}`).join(', ').slice(0, 900)}` : ''})`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "Check and close November 2026" → "2026-11", or "" when no month is named. */
export function monthIn(words) {
  const m = new RegExp(`\\b(${MONTHS.join('|')}) (\\d{4})\\b`).exec(String(words || ''));
  return m ? `${m[2]}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, '0')}` : '';
}
