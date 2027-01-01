// The bank check's "brain": a guess on every charge, how sure it is, and why.
//
// Bookkeeping apps (QuickBooks, Xero) no longer wait for a rule before they
// guess. Every charge gets a best answer with a confidence colour and one line
// saying where it came from, and the sure ones are gathered so they can be
// checked and filed in one go. This file does that from what the app already
// knows, strongest first (Kick's order, and the publisher's standing rule that
// their own choice always wins):
//
//   1. the publisher's own bank rule for the shop        → sure
//   2. how they answered this shop before                → sure after a few
//                                                          answers that agree,
//                                                          likely before that
//   3. their Sorting rules and how they filed its receipts → likely
//   4. the bank's own shop type (Plaid)                  → a guess
//   5. an AI guess, or the app's word list               → a guess
//      (two of these agreeing make it likely)
//
// Nothing here files anything: it only says what a charge looks like. Filing
// stays with bank-sort.js and a press of a button. Pure.

import { localDay } from './calendar-day.js';
import { shopWords } from './bank-match.js';
import { normalizeRuleText } from './expense-rules.js';

export const LEVELS = ['sure', 'likely', 'guess'];
/** Answers it takes this many times, all the same, before a shop is "sure". */
export const SURE_AFTER = 3;
/** A charge above this is always asked about, however sure the guess. */
export const ASK_ABOVE_DEFAULT = 250;
/** Days a charge from a shop that usually sends a receipt waits for it. */
export const RECEIPT_WAIT_DAYS = 7;

const HISTORY_ANSWERS = ['business', 'personal', 'transfer', 'split', 'cash'];

/** The key a shop is known by: its name without branch numbers and card words. */
export function shopKey(line) {
  const words = shopWords(line?.description) || String(line?.description || '').toLowerCase();
  return normalizeRuleText(words).slice(0, 60);
}

/**
 * What the publisher has done with each shop before, from their own answers and
 * the ledger rows those answers made. A category changed later in the ledger is
 * read from the ledger row, so correcting it there teaches the bank check too.
 * Copies of a charge (the same one held twice) count once.
 *
 * @returns {Map<string, {n:number, as:Record<string,number>, cats:Record<string,number>, receipts:number, filed:number}>}
 */
export function shopHistory({ lines = [], answers = {}, links = {}, expenses = [], skip = new Set() } = {}) {
  const byId = new Map((expenses || []).filter(e => e && e.id != null && !e.deleted && !e.voided).map(e => [String(e.id), e]));
  const out = new Map();
  const seen = new Set();
  for (const line of lines || []) {
    if (!line || !(line.amount > 0) || skip.has(line.id) || seen.has(line.id)) continue;
    seen.add(line.id);
    const key = shopKey(line);
    if (!key) continue;
    const entry = answers?.[line.id];
    const as = entry && typeof entry === 'object' ? entry.as : entry;
    const link = links?.[line.id];
    const row = link && link !== 'none' && link !== 'nomatch' ? byId.get(String(link)) : null;
    let record = null;
    if (HISTORY_ANSWERS.includes(as)) {
      const filedAs = as === 'split' ? 'business' : as;
      record = { as: filedAs, cat: filedAs === 'business' ? (row?.cat || (entry && entry.cat) || '') : '' };
    } else if (row && !row.recurringId) {
      // Matched to a receipt the publisher filed themselves (not a row this screen made).
      record = { as: 'business', cat: row.cat || '', receipt: row.bankLine !== line.id };
    }
    if (!record) continue;
    const h = out.get(key) || { n: 0, as: {}, cats: {}, receipts: 0, filed: 0 };
    h.n++;
    h.as[record.as] = (h.as[record.as] || 0) + 1;
    if (record.cat && record.cat !== 'Other') h.cats[record.cat] = (h.cats[record.cat] || 0) + 1;
    if (record.receipt) h.receipts++; else if (record.as === 'business') h.filed++;
    out.set(key, h);
  }
  return out;
}

const top = counts => {
  let best = '', n = 0, total = 0;
  for (const [key, count] of Object.entries(counts || {})) { total += count; if (count > n) { best = key; n = count; } }
  return { best, n, total };
};

// ── The bank's own shop type (Plaid's personal finance category) ───────────
// Detailed types first, then the broad one. A personal type only suggests
// Personal: a publisher's groceries are rarely a business cost.
/** @type {Array<[RegExp, string]>} */
const PLAID_DETAIL = [
  [/POSTAGE_AND_SHIPPING/, 'Shipping & Postage'],
  [/OFFICE_SUPPLIES/, 'Office Supplies'],
  [/BOOKSTORES_AND_NEWSSTANDS/, 'Books, Research & Reference'],
  [/CONSULTING_AND_LEGAL|ACCOUNTING_AND_FINANCIAL_PLANNING/, 'Professional Services'],
  [/GENERAL_SERVICES_STORAGE/, 'Warehousing & Fulfillment'],
  [/INTERNET_AND_CABLE|TELEPHONE/, 'Home Office'],
  [/ELECTRONICS/, 'Office Supplies'],
  [/^TRAVEL_|TAXIS_AND_RIDE_SHARES|PUBLIC_TRANSIT|PARKING|TOLLS/, 'Travel'],
  [/RESTAURANT|COFFEE|FAST_FOOD/, 'Meals & Entertainment'],
];
const PLAID_PERSONAL = /GROCERIES|^PERSONAL_CARE|^MEDICAL|^HOME_IMPROVEMENT|CLOTHING_AND_ACCESSORIES|RENT_AND_UTILITIES_RENT|GAS_AND_ELECTRICITY|WATER|PET_SUPPLIES|GYMS_AND_FITNESS|ALCOHOL_AND_BARS|CASINOS|LOTTERY|VIDEO_GAMES|SPORTING_EVENTS|TOBACCO|CHILDCARE/;

/** The bank's shop type in everyday words: "postage and shipping". */
export function plaidWords(line) {
  const raw = String(line?.kindDetail || line?.kind || '');
  const primary = String(line?.kind || '');
  const rest = primary && raw.startsWith(`${primary}_`) ? raw.slice(primary.length + 1) : raw;
  return rest.toLowerCase().replace(/_/g, ' ').trim();
}

/**
 * What the bank's own shop type suggests: {as, category, words} or null.
 * @param {Record<string, any>} line
 * @param {string[]} [allowed] the publisher's categories; a category not in it is dropped
 */
export function plaidHint(line, allowed = null) {
  const detail = String(line?.kindDetail || '');
  const kind = String(line?.kind || '');
  if (!detail && !kind) return null;
  const words = plaidWords(line);
  if (PLAID_PERSONAL.test(detail) || PLAID_PERSONAL.test(kind)) return { as: 'personal', category: '', words };
  for (const [re, category] of PLAID_DETAIL) {
    if (re.test(detail) || (!detail && re.test(kind))) {
      if (allowed && !allowed.includes(category)) return null;
      return { as: 'business', category, words };
    }
  }
  return null;
}

// ── One charge's guess ───────────────────────────────────────────────────────
/**
 * The best answer for a charge, how sure, and why. Null when nothing at all
 * points anywhere.
 *
 * @param {Record<string, any>} line
 * @param {object} ctx
 * @param {Map} [ctx.history]   shopHistory()
 * @param {Record<string, any>|null} [ctx.rule]  the publisher's bank rule for this charge
 * @param {(line:Record<string, any>)=>string} [ctx.sortingRule]  a Sorting rule's category
 * @param {(line:Record<string, any>)=>string} [ctx.habit]  how this shop's receipts were filed
 * @param {(line:Record<string, any>)=>string} [ctx.words]  the app's word list (keyword category)
 * @param {Record<string, any>} [ctx.ai]     {as, cat, alt, why} from an AI guess, if one was asked
 * @param {string[]} [ctx.allowed] the publisher's categories
 * @returns {{as:string, category:string, level:'sure'|'likely'|'guess', by:string, why:string, alt?:string, rule?:Record<string, any>}|null}
 */
export function guessCharge(line, ctx = {}) {
  const allowed = Array.isArray(ctx.allowed) ? ctx.allowed : null;
  const okCat = cat => (cat && (!allowed || allowed.includes(cat)) ? cat : '');
  const call = fn => { try { return okCat(typeof fn === 'function' ? fn(line) : ''); } catch { return ''; } };
  const h = ctx.history?.get(shopKey(line)) || null;
  const pastAs = h ? top(h.as) : null;
  const pastCat = h ? top(h.cats) : null;
  // The category this shop is filed under, from the strongest place that knows.
  const sortingCat = call(ctx.sortingRule);
  const habitCat = call(ctx.habit);
  const historyCat = pastCat?.best ? okCat(pastCat.best) : '';
  const plaid = plaidHint(line, allowed);
  const ai = ctx.ai && !ctx.ai.failed ? ctx.ai : null;
  const aiCat = ai ? okCat(ai.cat) : '';
  const wordCat = call(ctx.words);
  const bestCat = sortingCat || historyCat || habitCat || (plaid?.as === 'business' ? plaid.category : '') || aiCat || wordCat;

  // 1. The publisher's own rule.
  if (ctx.rule) {
    const cat = ctx.rule.as === 'business' ? (okCat(ctx.rule.cat) || bestCat) : '';
    return { as: ctx.rule.as, category: cat, level: 'sure', by: 'rule', rule: ctx.rule, why: `Your rule for “${ctx.rule.match}”` };
  }
  // 2. How this shop was answered before.
  if (h && pastAs.n > 0) {
    const allSame = pastAs.n === pastAs.total;
    const catSteady = pastAs.best !== 'business' || !pastCat.total || pastCat.n === pastCat.total;
    const share = pastAs.n / pastAs.total;
    if (share >= 0.6) {
      const level = allSame && catSteady && pastAs.n >= SURE_AFTER ? 'sure' : 'likely';
      const cat = pastAs.best === 'business' ? (sortingCat || historyCat || habitCat || bestCat) : '';
      const times = pastAs.n === 1 ? 'once' : `${pastAs.n} times`;
      const word = { business: cat ? cat : 'business', personal: 'personal', transfer: 'a transfer', cash: 'business cash' }[pastAs.best] || pastAs.best;
      const why = allSame ? `You filed this shop as ${word} ${times}` : `You filed this shop as ${word} ${pastAs.n} of ${pastAs.total} times`;
      return { as: pastAs.best, category: cat, level, by: 'history', why };
    }
  }
  // 3. The publisher's Sorting rules, then how they filed this shop's receipts.
  if (sortingCat) return { as: 'business', category: sortingCat, level: 'likely', by: 'sorting', why: 'Your Sorting rules' };
  if (habitCat) return { as: 'business', category: habitCat, level: 'likely', by: 'habit', why: 'How you filed this shop’s receipts' };
  // 4 and 5. Hints from outside: the bank's shop type, an AI guess, the word list.
  const hints = [];
  if (plaid) hints.push({ as: plaid.as, category: plaid.category, by: 'bank', why: `Your bank calls this ${plaid.words}` });
  if (ai && ['business', 'personal', 'transfer'].includes(ai.as)) hints.push({ as: ai.as, category: ai.as === 'business' ? aiCat : '', by: 'ai', why: ai.why ? `AI: ${String(ai.why).slice(0, 120)}` : 'AI guess from the shop’s name', alt: okCat(ai.alt) });
  if (wordCat) hints.push({ as: 'business', category: wordCat, by: 'words', why: 'Shops like this are usually filed here' });
  if (!hints.length) return null;
  const first = hints[0];
  const agree = hints.slice(1).find(o => o.as === first.as && (first.as !== 'business' || o.category === first.category));
  /** @type {ReturnType<typeof guessCharge>} */
  const guess = { as: first.as, category: first.category || (first.as === 'business' ? bestCat : ''), level: agree ? 'likely' : 'guess', by: first.by, why: agree ? `${first.why}, and ${agree.by === 'ai' ? 'the AI agrees' : 'the shop name agrees'}` : first.why };
  const alt = hints.find(o => o.alt)?.alt || hints.find(o => o.as === 'business' && o.category && o.category !== guess.category)?.category;
  if (alt && alt !== guess.category) guess.alt = alt;
  return guess;
}

/** True when this shop's charges usually turn out to have a receipt the publisher filed. */
export function usuallyHasReceipt(line, history) {
  const h = history?.get(shopKey(line));
  return !!h && h.receipts >= 2 && h.receipts / h.n >= 0.6;
}

const dayNumber = iso => {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
};

/**
 * Clearly publishing/business-only vendor keywords for a mostly-personal card.
 * Mixed/everyday shops (Amazon, Costco, Etsy, PayPal, Airbnb, rent, dining)
 * are intentionally excluded so they don't falsely land in Possible business.
 */
const PUBLISHING_VENDOR_WORDS = [
  ['canada post', 'Shipping & Postage'],
  ['stallion', 'Shipping & Postage'],
  ['chit chats', 'Shipping & Postage'],
  ['chitchats', 'Shipping & Postage'],
  ['shippo', 'Shipping & Postage'],
  ['postage', 'Shipping & Postage'],
  ['courier', 'Shipping & Postage'],
  ['ingram', 'Printing & Production'],
  ['lulu', 'Printing & Production'],
  ['blurb', 'Printing & Production'],
  ['vistaprint', 'Printing & Production'],
  ['marquis', 'Printing & Production'],
  ['printing', 'Printing & Production'],
  ['printer', 'Printing & Production'],
  ['booknet', 'Marketing & Advertising'],
  ['bowker', 'Other'],
  ['isbn', 'Other'],
  ['book fair', 'Travel'],
  ['tcaf', 'Travel'],
  ['canzine', 'Travel'],
  ['uline', 'Packaging Materials'],
  ['canva', 'Software & Subscriptions'],
  ['adobe', 'Software & Subscriptions'],
  ['github', 'Software & Subscriptions'],
  ['openai', 'Software & Subscriptions'],
  ['anthropic', 'Software & Subscriptions'],
  ['gemini', 'Software & Subscriptions'],
  ['notion', 'Software & Subscriptions'],
  ['staples', 'Office Supplies'],
];

/**
 * Category for clearly publishing-related vendors only, or '' for everyday/mixed shops.
 */
export function publishingWordCategory(line, allowed = null) {
  const hay = `${line?.description || ''} ${line?.bankText || ''}`.toLowerCase();
  if (!hay.trim()) return '';
  const ok = Array.isArray(allowed) && allowed.length ? cat => allowed.includes(cat) : () => true;
  for (const [kw, cat] of PUBLISHING_VENDOR_WORDS) {
    if (hay.includes(kw)) {
      if (ok(cat)) return cat;
      if (ok('Other')) return 'Other';
      return allowed?.[0] || '';
    }
  }
  return '';
}

/**
 * Split unanswered review items for a personal-first triage flow:
 * - possibleBusiness: anything worth checking carefully (business/transfer/cash
 *   guesses, cash withdrawals, e-transfers, receipt-wait or over-limit flags).
 * - likelyPersonal:   personal guesses and unguessed everyday charges, safe to
 *   clear in one sweep with Undo.
 */
export function splitPersonalFirst(items) {
  const possibleBusiness = [];
  const likelyPersonal = [];
  for (const item of items || []) {
    const as = item?.suggest?.as || '';
    const flag = Boolean(
      item?.cash
      || item?.recipient
      || item?.noReceipt
      || item?.held
      || as === 'business'
      || as === 'transfer'
      || as === 'cash',
    );
    if (flag) possibleBusiness.push(item);
    else likelyPersonal.push(item);
  }
  return { possibleBusiness, likelyPersonal };
}

/**
 * Split "To review" the way QuickBooks' Ready to post does:
 *  - ready:   sure guesses (personal always included; non-personal only at or
 *             under the always-ask amount), to check and file together
 *  - waiting: new charges from a shop that usually sends a receipt, held a few days for it
 *  - ask:     everything else, each with its guess (if any) shown
 * Each item keeps its own fields; `held` says why a sure guess was kept back.
 */
export function planReview(items, { history = null, askAbove = ASK_ABOVE_DEFAULT, today = localDay() } = {}) {
  const ready = [], waiting = [], ask = [];
  const now = dayNumber(today);
  for (const item of items || []) {
    const { line, suggest } = item;
    const age = now !== null && dayNumber(line.date) !== null ? now - dayNumber(line.date) : 99;
    const receiptShop = !item.cash && !item.recipient && usuallyHasReceipt(line, history);
    if (receiptShop && age <= RECEIPT_WAIT_DAYS && (!suggest || suggest.as === 'business')) {
      waiting.push({ ...item, waitDays: Math.max(0, RECEIPT_WAIT_DAYS - age) });
      continue;
    }
    const late = receiptShop && age > RECEIPT_WAIT_DAYS ? { noReceipt: true } : {};
    if (suggest?.level === 'sure' && !item.hold) {
      const limit = Number(askAbove);
      if (suggest.as !== 'personal' && Number.isFinite(limit) && limit >= 0 && line.amount > limit) { ask.push({ ...item, ...late, held: 'amount' }); continue; }
      if (late.noReceipt && suggest.as === 'business') { ask.push({ ...item, ...late, held: 'receipt' }); continue; }
      ready.push({ ...item, ...late });
      continue;
    }
    ask.push({ ...item, ...late });
  }
  return { ready, waiting, ask };
}

// ── Asking AI about the charges nothing else can guess ──────────────────────
export const AI_BATCH = 30;

/** The answer shape asked for: one guess per charge, from the publisher's own categories. */
export function bankAiSchema(categories) {
  return {
    type: 'OBJECT',
    properties: {
      guesses: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            n: { type: 'NUMBER' },
            as: { type: 'STRING', enum: ['business', 'personal', 'transfer'] },
            category: { type: 'STRING', enum: categories },
            alt: { type: 'STRING', enum: categories },
            why: { type: 'STRING' },
          },
          required: ['n', 'as'],
        },
      },
    },
    required: ['guesses'],
  };
}

/**
 * The question for the AI. Only the shop's wording, the amount and the bank's
 * shop type go out: no account numbers, balances, dates or names of people.
 * A few of the publisher's own past answers show how they file.
 */
export function bankAiPrompt(lines, { categories = [], examples = [] } = {}) {
  const list = (lines || []).slice(0, AI_BATCH).map((line, i) => {
    const kind = plaidWords(line);
    return `${i + 1}. "${String(line.description || '').slice(0, 80)}"${line.bankText ? ` (bank text "${String(line.bankText).slice(0, 60)}")` : ''}, ${Number(line.amount).toFixed(2)} ${line.currency || 'CAD'}${kind ? `, bank says: ${kind}` : ''}`;
  }).join('\n');
  const shown = (examples || []).slice(0, 15).map(e => `- "${e.shop}" → ${e.as === 'business' ? `business, ${e.cat || 'Other'}` : e.as}`).join('\n');
  return `You help a one-person book publisher in Canada sort their bank and card charges.
Most charges on this account are PERSONAL, not business. Default to "personal" for everyday, mixed, or uncertain charges (groceries, restaurants, clothes, pharmacies, gyms, streaming, travel, general retail like Amazon/Costco/Target unless clearly printing or publishing supplies).
Only pick "business" when the charge clearly looks like a publishing cost (printers, editors, illustrators, postage, shipping/packaging supplies, ISBN agencies, book fairs, design/publishing software, ads).
For a business cost, pick the best category from this list and a second-best one: ${categories.join('; ')}.
Use "transfer" only for transfers between the owner's own accounts or credit card payments.
When unsure, lean "personal" and say so in "why". Keep "why" under 12 words, in plain English.
${shown ? `How they filed shops before:\n${shown}\n` : ''}
Charges (answer each by its number "n"):
${list}`;
}

/**
 * The AI's answer, checked: only charges that were asked about, only known
 * answers, only the publisher's own categories. Returns {lineId: {as, cat, alt, why}}.
 */
export function readBankAi(answer, lines, categories = []) {
  let parsed = answer;
  if (typeof answer === 'string') { try { parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return {}; } }
  const out = {};
  const asked = (lines || []).slice(0, AI_BATCH);
  for (const g of Array.isArray(parsed?.guesses) ? parsed.guesses : []) {
    const line = asked[Math.round(Number(g?.n)) - 1];
    if (!line || !['business', 'personal', 'transfer'].includes(g.as)) continue;
    const cat = categories.includes(g.category) ? g.category : '';
    const alt = categories.includes(g.alt) && g.alt !== cat ? g.alt : '';
    out[line.id] = { as: g.as, cat: g.as === 'business' ? cat : '', alt: g.as === 'business' ? alt : '', why: String(g.why || '').replace(/\s+/g, ' ').trim().slice(0, 120) };
  }
  return out;
}

/** A few of the publisher's own past answers, one per shop, for the AI to copy their style. */
export function aiExamples(history, limit = 15) {
  const out = [];
  for (const [shop, h] of history || []) {
    const as = top(h.as);
    if (as.n < 2 || as.n !== as.total) continue;
    out.push({ shop, as: as.best, cat: as.best === 'business' ? top(h.cats).best : '', n: as.n });
  }
  return out.sort((a, b) => b.n - a.n).slice(0, limit);
}
