// The tools one question may use, and how each is run. Shared by the live chat (desk.js) and the practice, which hands
// in a made-up shop, so both go through the same doors.
import { shopTool, executeTool } from './planner.js';
import { workTool, prepareWork, evidenceForModel } from './work.js';
import { askWebsiteHelper, websiteHelperTool, websiteTools, isWebsiteTool, runWebsiteTool } from './website.js';
import { jobTool } from './jobs.js';
import { entriesTool, prepareChanges, prepareEntries } from './entries.js';
import { changesTool, findRecord, lookUpRecords, lookUpTool } from './change-rules.js';
import { bankTool } from './change-bank.js';
import { settingsTool } from './change-settings.js';
import { preparePress, prepareStep, pressTool } from './press-rules.js';
import { STEP_TOOLS, STEP_KINDS, areaOfTool } from './steps/index.js';
import { secondLook, settled } from './rules.js';

/** The tools that put something in front of the owner. Without `mayPrepare` they aren't offered, and can't be run. */
export const PREPARES = new Set(['proposeEdits', 'recordEntries', 'changeRecords', 'sortBank', 'changeSettings', 'prepareButton', 'prepareWork', 'prepareWebsiteChange', 'planJob', ...STEP_TOOLS.map((t) => t.name)]);
/** The part of the app a call opens first: Open Call for one of its steps, or for looking someone up in it. */
export const usesSteps = (name, args) => areaOfTool(name)?.name || (name === 'lookUpRecords' && STEP_KINDS[args?.kind]?.area) || '';
/** Whether a call reads the bank lines, which are opened only when they are needed. */
export const usesBank = (name, args) => name === 'sortBank' || (name === 'lookUpRecords' && ['bank_line', 'sorting_rule'].includes(args?.kind))
  || (name === 'changeSettings' && (args?.changes || []).some((c) => c?.do === 'remove_rule' || c?.list === 'bank'));
/** The ones whose card is a change card. */
const CHANGERS = new Set(['changeRecords', 'sortBank', 'changeSettings']);

// Something that happened goes on a card with recordEntries, and an invoice with changeRecords, so where those are offered
// the older steps for them aren't.
const jobsOnly = structuredClone(workTool);
const step = jobsOnly.parameters.properties.steps.items.properties.area;
step.enum = step.enum.filter((a) => a !== 'log' && a !== 'invoice');
jobsOnly.description = jobsOnly.description.replace(' For a log, supply only owner-reported events as a plain sentence.', '');

/**
 * lookUpRecords names a record "cost::b3" or "invoice:night:inv7"; the older tools know the same one as "b3". An id in the
 * first form is turned into the second, with the book it is in, so a record that was found can always be changed.
 */
function plainEdit(edit, ctx) {
  const hit = findRecord(edit?.id, ctx);
  if (hit?.kind === 'cost') return { ...edit, target: hit.bookId ? 'bookExpense' : 'businessExpense', id: String(hit.rec.id), ...(hit.bookId ? { bookId: hit.bookId } : {}) };
  if (hit?.kind === 'fair' && edit.target === 'tripBudget') return { ...edit, id: hit.rec.name };
  if (edit?.target === 'store') return shopEdit(edit, hit, ctx);
  return edit;
}
/** A shop by its own id, by an entry it was found on, or by its name when only one shop has it. */
function shopEdit(edit, hit, ctx) {
  if (hit?.kind === 'shop_entry' && hit.rec.storeId) return { ...edit, id: String(hit.rec.storeId), bookId: hit.bookId };
  const shops = Object.entries(ctx.states || {}).flatMap(([bookId, s]) => (s?.stores || []).filter(Boolean).map((shop) => ({ bookId, shop })));
  if (shops.some(({ shop }) => String(shop.id) === String(edit.id))) return edit;
  const name = String(edit.id || '').trim().toLowerCase();
  const named = shops.filter(({ shop, bookId }) => String(shop.name || '').trim().toLowerCase() === name && (!edit.bookId || edit.bookId === bookId));
  return named.length === 1 ? { ...edit, id: String(named[0].shop.id), bookId: named[0].bookId } : edit;
}
/** The newest cost in the books that a new filing rule would fit. Told about one cost, the AI sometimes wrote a rule for all of them. */
function costForRule(changes, ctx) {
  for (const c of Array.isArray(changes) ? changes : []) {
    if (c?.do !== 'add_rule' || c.list === 'bank' || !String(c.match || '').trim()) continue;
    const { records } = lookUpRecords({ kind: 'cost', find: c.match }, ctx);
    if (records?.length) return records[0];
  }
  return null;
}
function plainStep(work, ctx) {
  const hit = findRecord(work?.invoiceId, ctx);
  return hit?.kind === 'invoice' ? { ...work, invoiceId: String(hit.rec.id), bookId: hit.bookId } : work;
}
const each = (list, change, entries) => {
  if (!Array.isArray(list) || !entries || !list.some((one) => one?.target === 'store' || /:/.test(`${one?.id ?? ''}${one?.invoiceId ?? ''}`))) return list;
  const ctx = entries();
  return list.map((one) => change(one, ctx));
};

/**
 * deps: { tools (the record look-ups), mayPrepare, website (is the link on), shop() → the planner's context,
 * entries() → what recordEntries and changeRecords check against, stage(steps) → what was put in Approvals, layOut(input) → a bigger job planned, in words for the AI, askWebsite
 * (website.js's ask), before(name, args) }.
 */
export function questionTools(/** @type {{ tools?: any, mayPrepare?: boolean, website?: boolean, shop?: any, entries?: any, stage?: any, layOut?: any, askWebsite?: any, before?: any }} */ { tools, mayPrepare = false, website = false, shop, entries, stage, layOut, askWebsite, before }) {
  const offered = [...tools, ...(shop ? [shopTool, entries ? jobsOnly : workTool] : []), ...(entries ? [lookUpTool, entriesTool, changesTool, bankTool, settingsTool, pressTool, ...STEP_TOOLS] : []), ...(website ? [...websiteTools, websiteHelperTool] : []), ...(website && layOut ? [jobTool] : [])]
    .filter((t) => mayPrepare || !PREPARES.has(t.name));
  let prepared = 0;
  let looked = 0;
  let askedOnly = false;
  let askedRule = false;
  // What this question has already put on a card, so asking twice never records a thing twice.
  const recorded = new Set();
  function record(args, field, prepare) {
    const list = Array.isArray(args?.[field]) ? args[field] : [];
    const fresh = list.filter((e) => !recorded.has(JSON.stringify(e)));
    if (list.length && !fresh.length) return { ok: true, note: 'That is already on the card.' };
    const { batch, ...out } = prepare({ ...args, [field]: fresh }, entries());
    if (!batch) return out;
    for (const e of fresh) recorded.add(JSON.stringify(e));
    if (out.rejected.length) out.note = 'The rest is on the card. Send only what is still missing, corrected, or ask the owner about it.';
    // The card is for the screen: the AI is only told its lines.
    return Object.defineProperty(out, 'batch', { value: batch });
  }

  async function run(name, args, ctx) {
    if (name === 'prepareWork') {
      let steps;
      try {
        steps = prepareWork(each(args?.steps, plainStep, entries), shop());
      } catch (e) {
        return { error: e.message };
      }
      return stage(steps);
    }
    if (name === 'recordEntries') return record(args, 'entries', prepareEntries);
    if (name === 'changeSettings' && !askedRule) {
      const cost = costForRule(args?.changes, entries());
      if (cost) {
        askedRule = true;
        return { error: `Not prepared yet: a cost like that is in the books already (${cost.what}, ${cost.date}, id ${cost.id}, under ${cost.category || 'no category'}), and a rule would leave it as it is. If the owner means that cost ("X should be under Y"), change its category with proposeEdits and add no rule. Only if they said "from now on", "always" or "every", send the same call again.` };
      }
    }
    if (CHANGERS.has(name)) return record(args, 'changes', prepareChanges);
    if (name === pressTool.name || areaOfTool(name)) {
      const key = JSON.stringify([name, args ?? {}]);
      if (recorded.has(key)) return { ok: true, note: 'That button is already there.' };
      const out = await (name === pressTool.name ? preparePress(args, entries()) : prepareStep(name, args, entries()));
      if (out.batch) recorded.add(key);
      return out;
    }
    if (name === 'lookUpRecords') return evidenceForModel(lookUpRecords(args, entries()));
    if (name === 'planJob') {
      try {
        const job = args || {};
        // A number for one book says nothing about which books are meant, so that is settled before anything is laid out.
        if (job.job === 'restock' && job.copies?.length && !job.only?.length && !askedOnly) {
          askedOnly = true;
          return { error: 'Not laid out yet: only is empty, so this would be every book that runs low. If the owner named the book or books to print, send it again with those in only. If their number changes one row of a wider list, send the same call again.' };
        }
        // A one-day fair often comes with only its last day filled in.
        return evidenceForModel(await layOut(job.job === 'fair' && job.to && !job.from ? { ...job, from: job.to } : job));
      } catch (e) {
        return { error: e.message };
      }
    }
    if (name === websiteHelperTool.name) return evidenceForModel(await askWebsiteHelper(args, mayPrepare, askWebsite));
    if (isWebsiteTool(name)) return evidenceForModel(await runWebsiteTool(name, args, askWebsite));
    const given = name === 'proposeEdits' ? { ...args, edits: each(args?.edits, plainEdit, entries) } : args;
    const result = executeTool(name, given, { ...ctx, agentContext: shop });
    return name === 'proposeEdits' ? result : evidenceForModel(result);
  }

  return {
    mayPrepare,
    website,
    tools: offered,
    async executeTool(name, args, ctx) {
      if (!offered.some((t) => t.name === name)) return { error: 'Unknown tool' };
      await before?.(name, args);
      let result;
      try {
        result = await run(name, args, ctx);
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        // One look-up that breaks never takes the whole answer with it.
        console.error(`The assistant's ${name} failed`, e);
        result = { error: 'That did not work this time. Try another way, or tell the owner this part could not be read.' };
      }
      if (name === websiteHelperTool.name && result?.answer?.ready) prepared++;
      else if (!PREPARES.has(name)) looked++;
      else if (result && !result.error && result.ok !== false) prepared++;
      return result;
    },
    /** A note to the model when its answer can't stand as it is, or "". */
    review: (text, times) => secondLook(text, { prepared, looked, mayPrepare, times }),
    /** The answer the owner gets when it still can't stand after that. */
    settle: (text) => settled(text, { prepared }),
  };
}
