// The website's Assistant and this one leave each other requests (docs/website-link.md › Requests between the
// Assistants). Out: look something up on the website, or prepare a change there; it waits for the owner's yes on the
// website. In: cards marked "From the website" in Approvals; one about a price, name or ISBN becomes this app's own
// proposal, checked against the live book, before anything can be saved.
import { askStockroomClaude } from '../lib/claude-chat.js';

const S = { type: 'STRING' };
const DAY = { type: 'STRING', description: 'YYYY-MM-DD' };
const LOOKS = { books: 'website_books', orders: 'website_sales', words: 'book_words', codes: 'discount_codes' };
const CHANGES = {
  books: 'change_books', startSale: 'start_sale', endSale: 'end_sale', code: 'make_code', draft: 'draft_book',
};

export const websiteTools = [
  {
    name: 'lookAtWebsite',
    description:
      'Read the website itself. books: every website book with its website id, price, sale, status. orders: paid website orders and copies between two days. words: one book\'s description and search words. codes: discount codes. This app\'s Website channel already holds those orders, so never add the two together.',
    parameters: {
      type: 'OBJECT',
      required: ['look'],
      properties: {
        look: { type: 'STRING', enum: Object.keys(LOOKS) },
        from: DAY,
        to: DAY,
        id: { type: 'STRING', description: 'For words: the website book id' },
      },
    },
  },
  {
    name: 'prepareWebsiteChange',
    description:
      'Prepare a change to the website, only when the owner asked for one: website price, name or words (books), a sale (startSale, endSale), a discount code (code) or a hidden new book page (draft). It waits on the website for the owner\'s yes and changes nothing until then. Use website ids from lookAtWebsite. For this app\'s own records use proposeEdits. Stock of a book in this app is changed here, not on the website. Never say it has been changed.',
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
      },
    },
  },
];
export const isWebsiteTool = (name) => websiteTools.some((t) => t.name === name);

/** Whether the website's Assistant is on. Asking also tells the website whose Approvals its requests belong in. */
export async function websiteLinkOn(ask = askStockroomClaude) {
  try {
    return (await ask({ op: 'website' })).on === true;
  } catch {
    return false;
  }
}

export async function runWebsiteTool(name, args = {}, ask = askStockroomClaude) {
  const { look, change, ...input } = args || {};
  const table = name === 'lookAtWebsite' ? LOOKS : CHANGES;
  const wanted = name === 'lookAtWebsite' ? look : change;
  if (!Object.hasOwn(table, wanted)) return { error: 'The website cannot do that.' };
  try {
    return await ask({ op: 'website', [name === 'lookAtWebsite' ? 'look' : 'change']: table[wanted], input });
  } catch (e) {
    // askStockroomClaude's messages are already plain words.
    return { error: e?.__alreadyFriendly ? e.message : 'The website could not be reached just now.' };
  }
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
