// The website's Assistant and this one leave each other requests (docs/website-link.md › Requests between the
// Assistants). Out: look something up on the website, or prepare a change there; it waits for the owner's yes on the
// website. In: cards marked "From the website" in Approvals; one about a price, name or ISBN becomes this app's own
// proposal, checked against the live book, before anything can be saved.
import { askStockroomClaude } from '../lib/claude-chat.js';

const S = { type: 'STRING' };
const DAY = { type: 'STRING', description: 'YYYY-MM-DD' };
const LOOKS = { books: 'website_books', orders: 'website_sales', words: 'book_words', codes: 'discount_codes', openJobs: 'open_jobs', runsOut: 'stock_ahead', reprint: 'reprint_sums', owed: 'money_coming', wrong: 'odd_things' };
const CHANGES = {
  books: 'change_books', startSale: 'start_sale', endSale: 'end_sale', code: 'make_code', draft: 'draft_book', openJob: 'keep_open', tickJob: 'tick_step',
};

export const websiteTools = [
  {
    name: 'lookAtWebsite',
    description:
      'Read the website itself. books: every website book with its website id, price, sale, status. orders: paid website orders and copies between two days. words: one book\'s description and search words. codes: discount codes. It also works out sums over both apps: runsOut (the day each book runs out), reprint (what printing more copies of one book costs, how many must sell to earn it back and by when), owed (what shops still owe and when to remind them), wrong (what looks wrong in either app: a price under cost, sales that stopped, counts that can\'t be right). Give their figures as they are, never your own. openJobs: the jobs kept open until they are done. This app\'s Website channel already holds those orders, so never add the two together.',
    parameters: {
      type: 'OBJECT',
      required: ['look'],
      properties: {
        look: { type: 'STRING', enum: Object.keys(LOOKS) },
        from: DAY,
        to: DAY,
        id: { type: 'STRING', description: 'For words: the website book id' },
        inventoryIds: { type: 'ARRAY', items: S, description: "For runsOut: only these of this app's books. Leave out for all" },
        inventoryId: { type: 'STRING', description: "For reprint: this app's book id" },
        copies: { type: 'INTEGER', description: 'For reprint' },
        cost: { type: 'NUMBER', description: "For reprint: the printer's whole price, only when the owner named it" },
      },
    },
  },
  {
    name: 'prepareWebsiteChange',
    description:
      'Prepare a change to the website, only when the owner asked for one: website price, name or words (books), a sale (startSale, endSale), a discount code (code) or a hidden new book page (draft). Also a job to keep open until every step is done (openJob: title and steps, when the owner has a goal that takes days or weeks; a fair is planJob instead), or ticking off or stopping one (tickJob, with ids from openJobs). It waits on the website for the owner\'s yes and changes nothing until then. Use website ids from lookAtWebsite. For this app\'s own records use proposeEdits. Stock of a book in this app is changed here, not on the website. Never say it has been changed.',
    parameters: {
      type: 'OBJECT',
      required: ['change'],
      properties: {
        change: { type: 'STRING', enum: Object.keys(CHANGES) },
        items: {
          type: 'ARRAY',
          description: 'For books: one entry per book or edition',
          items: {
            type: 'OBJECT',
            required: ['productId', 'set'],
            properties: {
              productId: S,
              variantId: { type: 'STRING', description: 'The edition id, for the price of a book with editions' },
              set: {
                type: 'OBJECT',
                properties: { title: S, description: S, metaTitle: S, metaDescription: S, price: { type: 'NUMBER' } },
              },
            },
          },
        },
        productIds: { type: 'ARRAY', items: S, description: 'For startSale and endSale. A sale without dates starts now and runs until it is ended' },
        percentOff: { type: 'NUMBER' },
        startsAt: DAY,
        endsAt: DAY,
        code: S,
        type: { type: 'STRING', enum: ['percentage', 'fixed'] },
        value: { type: 'NUMBER' },
        startDate: DAY,
        expiryDate: DAY,
        usageLimit: { type: 'NUMBER' },
        title: S,
        description: S,
        price: { type: 'NUMBER' },
        stock: { type: 'NUMBER' },
        steps: { type: 'ARRAY', description: 'For openJob, in order', items: { type: 'OBJECT', required: ['what'], properties: { what: S, by: { type: 'STRING', description: 'YYYY-MM-DD, only where the owner gave a day' } } } },
        jobId: S,
        done: { type: 'ARRAY', items: S, description: 'For tickJob: the ids of the finished steps' },
        stop: { type: 'BOOLEAN', description: 'For tickJob: the owner wants to stop the whole job' },
      },
    },
  },
];
/** The website's own Assistant, for all the rest of it: it has practised on every part, so nothing about it is repeated here. */
export const websiteHelperTool = {
  name: 'askWebsiteHelper',
  description:
    "Hand anything else about the website to the website's own assistant, in one plain request that holds everything the owner said about it: its orders (what each needs next, hold, packed, a corrected address or tracking, put away), what a customer's note or tags should say, reviews, collections, artist pages, website pages, changing a discount code, and every detail of a book's page beyond its price, name and words (size, weight, pages, format, tags, editions, pre-order, coming soon). It looks things up, or prepares the change, which then waits on the website for the owner's yes. It knows nothing of this conversation, so name the book, order or person. It can't see this app's records. Not for a sale, a new code, a price or a job kept open: those have their own tool.",
  parameters: { type: 'OBJECT', required: ['request'], properties: { request: { type: 'STRING', description: 'The whole request, in plain words' } } },
};
export const isWebsiteTool = (name) => websiteTools.some((t) => t.name === name);

/** The website's side of the two switches: { on, off, inventoryOff }. `change` = { site?, inventory? } is the owner's own press. */
export async function websiteSwitches(change, ask = askStockroomClaude) {
  const out = await ask({ op: 'website', ...(change ? { switch: change } : {}) });
  return { on: out.on === true, off: out.off, inventoryOff: out.inventoryOff };
}

/** Whether the website's Assistant is on. Asking also tells the website whose Approvals its requests belong in. */
export async function websiteLinkOn(ask = askStockroomClaude) {
  try {
    return (await ask({ op: 'website' })).on === true;
  } catch {
    return false;
  }
}

export async function askWebsiteHelper(args, mayPrepare, ask = askStockroomClaude) {
  const request = String(args?.request || '').trim();
  if (!request) return { error: 'Say what the website should look up or change.' };
  return reach(() => ask({ op: 'website', ask: request.slice(0, 1500), mayPrepare: mayPrepare === true }));
}

async function reach(call) {
  try {
    return await call();
  } catch (e) {
    // askStockroomClaude's messages are already plain words.
    return { error: e?.__alreadyFriendly ? e.message : 'The website could not be reached just now.' };
  }
}

/** "20% off" comes in the way a code's does as often as in its own. */
const saleOf = (/** @type {Record<string, any>} */ { type, value, ...input }) => (type === 'percentage' && value && !input.percentOff ? { ...input, percentOff: value } : input);

export async function runWebsiteTool(name, args = {}, ask = askStockroomClaude) {
  const { look, change, ...input } = args || {};
  const table = name === 'lookAtWebsite' ? LOOKS : CHANGES;
  const wanted = name === 'lookAtWebsite' ? look : change;
  if (!Object.hasOwn(table, wanted)) return { error: 'The website cannot do that.' };
  const got = await reach(() => ask({ op: 'website', [name === 'lookAtWebsite' ? 'look' : 'change']: table[wanted], input: wanted === 'startSale' ? saleOf(input) : input }));
  if (name !== 'lookAtWebsite' || look !== 'orders' || !got || got.error) return got;
  return { ...got, note: [got.note, 'These are counts only. Which orders are packed or on hold is not in them: ask askWebsiteHelper for that now, never tell the owner to ask again.'].filter(Boolean).join(' ') };
}

const FIELDS = { listPrice: 'Price', title: 'Name', isbn: 'ISBN' };
export const fromWebsite = (x) => x?.kind === 'work' && x.from === 'website';
/** A job worked out elsewhere: the website's request, or one part of a bigger job planned here (jobs.js). */
export const handedOver = (x) => fromWebsite(x) || (x?.kind === 'work' && x.from === 'plan');

/** The changes a website card asks for: only a book's own price, name or ISBN, whatever else it might hold. */
export function websiteEdits(x) {
  if (!fromWebsite(x) || !Array.isArray(x.edits)) return [];
  return x.edits
    .filter((e) => e?.target === 'book' && Object.hasOwn(FIELDS, e.field))
    .map(({ id, field, value, was }) => ({
      target: 'book', id: String(id), bookId: String(id), field, value: String(value), was: String(was ?? ''),
    }));
}

// A book's currency is a symbol (CA$) or a code (USD).
const priceText = (v, cur) => (/^[A-Z]{3}$/.test(cur) ? `${Number(v).toFixed(2)} ${cur}` : `${cur}${Number(v).toFixed(2)}`);
/** Old beside new for the card, with a note when the book changed since the request was made. */
export function websiteRows(x, books = {}) {
  return websiteEdits(x).map((e) => {
    const now = books[e.id]?.[e.field];
    const text = (v) => (v === undefined || v === null || v === '' ? 'None' : e.field === 'listPrice' ? priceText(v, books[e.id]?.currency || 'CA$') : String(v));
    const same = e.field === 'listPrice' ? Number(now || 0) === Number(e.was || 0) : String(now ?? '') === e.was;
    return { label: FIELDS[e.field], from: text(now), to: text(e.value), moved: !same };
  });
}
