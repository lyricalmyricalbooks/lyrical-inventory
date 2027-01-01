// Quick log: turning a sentence ("log a gratuity for the Hound", "sold two
// Altrove at the fair for 25 each", "spent 18 dollars on postage") into entries
// for the publisher to check before anything is saved.
//
// This is the reader that runs on the phone itself, with no AI and no signal:
// the short, repetitive things said at a fair table. A sentence it cannot read
// confidently is handed to the AI reader instead (features/quick-log.js), and
// both produce the same entry shape, so the review card is the same either way.
//
// Book names are read by booksInDescription (sale-codes.js), the same loose
// reading the Stripe matcher uses for "houn", "hond" and "2 hound, alt", and
// with the same caution: a word that could be either of two books names
// neither, and the card asks.
//
// Pure: no DOM, no ledger, no network.

import { booksInDescription } from './sale-codes.js';
import { consignmentSaleAmounts } from './consignment-fx.js';
import { getBookCurrencyCode } from './money.js';

/** @typedef {'gratuity'|'sale'|'expense'|'dropoff'|'shopsale'|'shopreturn'|'refund'} QuickLogType */

export const QUICK_LOG_TYPES = ['gratuity', 'sale', 'expense', 'dropoff', 'shopsale', 'shopreturn', 'refund'];
export const SALE_CHANNELS = ['In Person', 'Book Fair', 'Website', 'Other'];
export const SALE_PAYMENTS = ['Cash', 'Card', 'e-Transfer', 'PayPal'];
/** The two choices the Record return form offers, word for word. */
export const RETURN_CONDITIONS = ['Good — return to stock', 'Damaged — write off'];
/** Types that name a shop (consignment), and types that move a book's copies. */
const SHOP_TYPES = new Set(['dropoff', 'shopsale', 'shopreturn']);

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, single: 1, two: 2, couple: 2, pair: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

const GRATUITY_WORDS = /\b(gratuit(y|ies)|gift(ed|ing|s)?|gave|give|giving|given|comp(ed|s|ing)?|complimentary|freebies?|giveaways?|review cop(y|ies)|free cop(y|ies))\b/;
const SALE_WORDS = /\b(sold|sell(s|ing)?|sales?)\b/;
const EXPENSE_WORDS = /\b(spent|spend(ing)?|paid|pay(ing)?|bought|buy(ing)?|expensed?|costs?|purchased?)\b/;
const REFUND_WORDS = /\b(refund(s|ed|ing)?|money back)\b/;
const RETURN_WORDS = /\b(returned|returns?|got back|took back|picked up|came back)\b/;
// Taking copies to a shop to sell for you. "dropped off" and "consigned" always
// mean that; "left", "delivered", "brought" and "sent" only when a shop is named.
const DROPOFF_ALWAYS = /\b(dropped off|drop(ped|ping)? off|dropped|consign(ed|ing)?)\b/;
const DROPOFF_WITH_SHOP = /\b(left|leave|deliver(ed|ing)?|brought|bring|sent|send|took|take|stocked)\b/;
// Words that start a new entry when they follow "and" or a comma.
const CLAUSE_START = /^(?:log(?:ged)?\s+)?(?:a\s+|an\s+)?(gratuit|gift|gave|give|comp|sold|sell|sale|spent|spend|paid|pay|bought|buy|expense|purchas|refund|returned|got back|took back|picked up|dropped|drop|consign|delivered|left)/;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** @type {Array<[RegExp, string]>} */
const CURRENCY_WORDS = [
  [/\b(us|u\.s\.|american)\s+dollars?\b|\busd\b|\bus\$/, 'USD'],
  [/\beuros?\b|\beur\b|€/, 'EUR'],
  [/\b(pounds?|quid)\b|\bgbp\b|£/, 'GBP'],
  [/\b(canadian\s+dollars?|cad|ca\$)\b/, 'CAD'],
];

/** Words in a spoken sentence → digits: "two" → 2, "twenty five" → 25, "a couple" → 2. */
export function wordsToNumbers(text) {
  let out = ` ${String(text || '').toLowerCase()} `;
  // "twenty five" / "twenty-five" → 25
  out = out.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-]+(one|two|three|four|five|six|seven|eight|nine)\b/g,
    (_, tens, ones) => String(NUMBER_WORDS[tens] + NUMBER_WORDS[ones]));
  out = out.replace(/\ba\s+(couple|pair)(\s+of)?\b/g, '2');
  out = out.replace(/\b(one|single|two|couple|pair|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b/g,
    w => String(NUMBER_WORDS[w]));
  // "18 dollars 50" / "18 50" stay as said; "18 dollars and 50 cents" → 18.50
  out = out.replace(/\b(\d+)\s+dollars?\s+(?:and\s+)?(\d{1,2})\s+cents?\b/g, (_, d, c) => `${d}.${c.padStart(2, '0')} dollars`);
  return out.replace(/\s+/g, ' ').trim();
}

/** "2026-11-26" for a Date, in local time. */
function iso(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The day a sentence names — "yesterday", "on Saturday", "last friday",
 * "November 20", "the 20th" — or `today` when it names none. Weekdays and
 * dates without a year are always the most recent one, never a future day:
 * nobody logs a gratuity they have not given yet.
 */
export function readDate(text, today) {
  const t = String(text || '').toLowerCase();
  const base = new Date(`${today}T12:00:00`);
  if (/\byesterday\b/.test(t)) { base.setDate(base.getDate() - 1); return iso(base); }
  if (/\b(today|tonight|this morning|this afternoon)\b/.test(t)) return today;
  const wd = t.match(/\b(?:on|last|this past)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (wd) {
    const want = WEEKDAYS.indexOf(wd[1]);
    let back = (base.getDay() - want + 7) % 7;
    if (back === 0 && /\blast\b/.test(wd[0])) back = 7;
    base.setDate(base.getDate() - back);
    return iso(base);
  }
  const md = t.match(new RegExp(`\\b(${MONTHS.join('|')}|${MONTHS.map(m => m.slice(0, 3)).join('|')})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`))
    || t.match(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\s+of\\s+(${MONTHS.join('|')})\\b`));
  if (md) {
    const monthWord = isNaN(Number(md[1])) ? md[1] : md[2];
    const day = Number(isNaN(Number(md[1])) ? md[2] : md[1]);
    const month = MONTHS.findIndex(m => m.startsWith(monthWord.slice(0, 3)));
    if (month >= 0 && day >= 1 && day <= 31) {
      const d = new Date(base.getFullYear(), month, day, 12);
      if (d > base) d.setFullYear(d.getFullYear() - 1);
      return iso(d);
    }
  }
  return today;
}

/** Strip the date words readDate understood, so they are not read as a book or a description. */
function withoutDateWords(text) {
  return String(text || '')
    .replace(new RegExp(`\\b(on\\s+|last\\s+|this past\\s+)?(yesterday|today|tonight|this morning|this afternoon|${WEEKDAYS.join('|')})\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b(on\\s+)?(${MONTHS.join('|')}|${MONTHS.map(m => m.slice(0, 3)).join('|')})\\.?\\s+\\d{1,2}(st|nd|rd|th)?\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b(on\\s+)?(the\\s+)?\\d{1,2}(st|nd|rd|th)\\s+of\\s+(${MONTHS.join('|')})\\b`, 'g'), ' ');
}

/**
 * Money in a clause: "$18", "18 dollars", "18.50", "for 25 each", "at 20 a
 * copy". `each` is true when the amount was said per copy.
 */
export function readMoney(text) {
  const t = String(text || '').toLowerCase();
  const re = /(?:[$€£]\s*(\d+(?:[.,]\d{1,2})?))|(\d+(?:[.,]\d{1,2})?)\s*(?:dollars?|bucks|euros?|pounds?|quid|cad|usd|eur|gbp)\b|(?:\bfor|\bat|\bcost|\bcosts|\bwas)\s+(\d+(?:[.,]\d{1,2})?)\b(?!\s*(?:cop(?:y|ies)|books?|st|nd|rd|th))/;
  const m = t.match(re);
  if (!m) return null;
  const amount = Number(String(m[1] || m[2] || m[3]).replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const after = t.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 16);
  const each = /^\s*(each|apiece|a cop(y|ies)|per cop(y|ies)|per book|a book|a piece)\b/.test(after);
  let currency = '';
  for (const [pattern, code] of CURRENCY_WORDS) if (pattern.test(t)) { currency = code; break; }
  return { amount, each, currency, match: m[0] };
}

/**
 * A bare number said as an amount, for an expense: "spent 40 on a table fee",
 * "paid 12.99 for tape". Only the first number, and never one said as copies,
 * kilometres or a percentage.
 */
function readBareAmount(text) {
  const m = String(text || '').toLowerCase().match(/(?:^|\s)(\d+(?:[.,]\d{1,2})?)(?!\s*(?:cop(?:y|ies)|books?|km|kms|kilomet|%|percent|st\b|nd\b|rd\b|th\b))(?=\s|$)/);
  if (!m) return null;
  const amount = Number(m[1].replace(',', '.'));
  return Number.isFinite(amount) && amount > 0 ? { amount, each: false, currency: '', match: m[1] } : null;
}

/** How a sale was paid for, in the payment names the app uses, or ''. */
function readPayment(text) {
  const t = String(text || '').toLowerCase();
  if (/\bcash\b/.test(t)) return 'Cash';
  if (/\b(e-?\s?transfer|etransfer|interac)\b/.test(t)) return 'e-Transfer';
  if (/\bpaypal\b/.test(t)) return 'PayPal';
  if (/\b(card|credit|debit|tap(ped)?|square|stripe|visa|mastercard|amex)\b/.test(t)) return 'Card';
  return '';
}

/**
 * Which kind of entry a clause is, or '' when it names none. `shopNamed` says
 * whether a shop from the consignment list was named, which turns "sold" into
 * a shop's sale and "returned" into copies back from a shop.
 */
export function clauseType(text, { shopNamed = false } = {}) {
  const t = String(text || '').toLowerCase();
  if (REFUND_WORDS.test(t)) return 'refund';
  if (RETURN_WORDS.test(t)) return shopNamed || /\bfrom\s+\w/.test(t) ? 'shopreturn' : 'refund';
  if (DROPOFF_ALWAYS.test(t) || (shopNamed && DROPOFF_WITH_SHOP.test(t))) return 'dropoff';
  if (GRATUITY_WORDS.test(t)) return 'gratuity';
  if (SALE_WORDS.test(t)) return shopNamed ? 'shopsale' : 'sale';
  // "Type Books paid me" is a shop paying, not a business expense: left for the AI or the full form.
  if (EXPENSE_WORDS.test(t)) return shopNamed ? '' : 'expense';
  return '';
}

/** "Type Books" → "type books": what two spellings of a shop's name have in common. */
function shopKey(name) {
  return ` ${String(name || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `.replace(/^ the /, ' ');
}

/**
 * The shop a clause names, from the consignment list, or null. A shop is named
 * by its whole name, or its name without a trailing "books"/"bookshop"/"store"
 * when what is left is still at least four letters ("Type" for Type Books).
 * The longest name wins, so "Paper Moon East" beats "Paper Moon".
 */
export function findShop(text, shops = []) {
  const said = shopKey(text);
  let best = null;
  for (const shop of shops || []) {
    const full = shopKey(shop?.name).trim();
    if (!full) continue;
    const short = full.replace(/\s+(books?|bookshop|bookstore|book store|shop|store|gallery)$/, '');
    for (const form of short !== full && short.length >= 4 ? [full, short] : [full]) {
      if (said.includes(` ${form} `) && (!best || form.length > best.form.length)) best = { shop, form };
    }
  }
  return best;
}

/** The clause with the shop's name taken out, so its words are not read as a book. */
function withoutShop(text, found) {
  if (!found) return text;
  const words = found.form.split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return String(text).replace(new RegExp(`\\b(?:the\\s+)?${words.join("[^a-z0-9]+")}(?:'?s)?\\b`, 'i'), ' ');
}

/** A nickname the publisher taught the card ("hofh" → The Hound of Heaven) said as the book's own title. */
function withNicknames(text, nicknames = [], books = {}) {
  let out = ` ${text} `;
  for (const n of nicknames || []) {
    const words = String(n?.words || '').toLowerCase().trim();
    if (!words || !Object.hasOwn(books, String(n?.bookId ?? ''))) continue;
    const title = books[n.bookId]?.title;
    if (!title) continue;
    const re = new RegExp(`(^|[^a-z0-9])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9])`, 'gi');
    out = out.replace(re, (_, lead) => `${lead}${title}`);
  }
  return out.trim();
}

const NOT_A_BOOK = /\b(log(ged)?|gratuit(y|ies)|gifts?|gifted|gave|give|comp(ed)?|sold|sell|sale|copies|copy|books?|of|the|a|an|and|to|for|at|from|by|in|on|with|each|cash|card|tap|fair|market|today|yesterday|dropped|off|drop|consigned|returned|refund(ed)?|i|we|just|some|more|them|it)\b/g;

/** What is left of a clause once the known words are gone: the word(s) a book was probably called. */
function leftoverBookWords(text) {
  const left = String(text || '').toLowerCase()
    .replace(/\bto\s+.+$/, ' ')
    .replace(/[$€£]?\d+(?:[.,]\d+)?/g, ' ')
    .replace(NOT_A_BOOK, ' ')
    .replace(/[^a-z' -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = left.split(' ').filter(Boolean);
  return words.length >= 1 && words.length <= 3 && left.length >= 3 ? left : '';
}

/**
 * One sentence → its clauses, one per entry. "Gratuity for the Hound and sold
 * two Altrove" is two; "sold two Altrove and a Hound" is one (the "and" joins
 * books, not entries), because what follows it starts no new entry.
 */
export function splitClauses(text, shops = []) {
  const parts = String(text || '').split(/\s*(?:[;!?\n]+|\.(?=\s|$)|,?\s+then\s+|,?\s+also\s+)\s*/i).filter(Boolean);
  const out = [];
  for (const part of parts) {
    const pieces = part.split(/\s*(?:,\s*and\s+|,\s*|\s+and\s+|\s+plus\s+)\s*/i);
    let current = '';
    for (const piece of pieces) {
      // "…and expense it" asks for the gift to be expensed; it is not an entry.
      const asksToExpense = /^expens(e|ed|ing)?(\s+(it|them|that|those))?$/i.test(piece);
      // "…, and Type Books sold two" starts with the shop, then the verb.
      const shopFirst = shops.length && /^\s*(?:the\s+)?\S/.test(piece) && (() => {
        const found = findShop(piece, shops);
        return !!found && shopKey(piece).startsWith(` ${found.form} `) && !!clauseType(piece, { shopNamed: true });
      })();
      if (current && !asksToExpense && (shopFirst || (CLAUSE_START.test(piece.toLowerCase()) && clauseType(piece, { shopNamed: !!findShop(piece, shops) })))) {
        out.push(current);
        current = piece;
      } else {
        current = current ? `${current} and ${piece}` : piece;
      }
    }
    if (current) out.push(current);
  }
  return out.map(s => s.trim()).filter(Boolean);
}

/** The recipient of a gift: "to Sarah at CBC", "for the reviewer at the Star". */
function readRecipient(clause, bookTitles) {
  const m = clause.match(/\bto\s+(.+)$/i);
  if (!m) return '';
  let who = m[1]
    .replace(/\b(from\s+(the\s+)?(author|publisher|artist)('?s)?(\s+(pile|copies|stock|share))?)\b.*$/i, '')
    .replace(/\b(and\s+)?expense(d)?(\s+it|\s+them)?\b.*$/i, '')
    .trim();
  // A book title said after "to" is not a person ("give two to the hound" is unusual, but guard anyway).
  if (bookTitles.some(t => t && who.toLowerCase() === t.toLowerCase())) return '';
  who = who.replace(/[,.\s]+$/, '');
  return who.length > 60 ? who.slice(0, 60) : who;
}

/** What an expense was for, in the words used: "spent 18 dollars on postage at Canada Post" → "postage at Canada Post". */
function readExpenseDescription(clause, money) {
  let t = ` ${clause} `;
  if (money?.match) t = t.replace(money.match, ' ');
  t = t
    .replace(/\b(log(ged)?|add|record|an?|business|expense[sd]?|i|we|just|spent|spend|paid|pay|bought|buy|purchased?|cost|costs|was|it|for it)\b/gi, ' ')
    .replace(/\b(\d+(?:[.,]\d{1,2})?)\s*(dollars?|bucks|euros?|pounds?|quid|cad|usd|eur|gbp|us|canadian|american)?\b/gi, ' ')
    .replace(/[$€£]/g, ' ')
    .replace(/^\s*(on|for|at|to)\s+/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/^(on|for)\s+/i, '');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

/**
 * Per-book prices said in one breath: "hound for 30, altrove for 20",
 * "2 hound for 25 each and an altrove for 20". Each piece between commas and
 * "and"s that names one book and a price sets that book's price; a book named
 * twice ("sold hound and altrove, hound for 30") is still one line, its count
 * the largest said; a book given no price stays at its list price. Returns
 * null unless the prices really are per book (a single price at the end,
 * not said "each", is a total and is shared out instead).
 */
function linesWithOwnPrices(text, books) {
  const pieces = String(text).split(/\s*(?:,|\band\b|\bplus\b)\s*/i).filter(Boolean);
  const lines = new Map();
  let priced = 0;
  let each = false;
  for (const piece of pieces) {
    const money = readMoney(piece);
    const found = booksInDescription(money ? piece.replace(money.match, ' ') : piece, books);
    for (const f of found) {
      const line = lines.get(f.bookId) || { bookId: f.bookId, qty: 1, price: null };
      if (f.stated) line.qty = Math.max(line.stated ? line.qty : 0, f.qty);
      line.stated = line.stated || f.stated;
      if (money && found.length === 1) {
        line.price = money.each || !f.stated || f.qty <= 1 ? money.amount : Math.round((money.amount / f.qty) * 100) / 100;
        priced++;
        each = each || money.each;
      }
      lines.set(f.bookId, line);
    }
  }
  if (!priced || lines.size < 2) return null;
  // "three hound and two altrove for 100": one price at the end, not said
  // "each", with other books left unpriced, is the total for all of them.
  const unpriced = [...lines.values()].some(l => l.price == null);
  if (priced === 1 && !each && unpriced) return null;
  return [...lines.values()];
}

/**
 * One price said for several different books ("sold three hound and two
 * altrove for 100") is shared out by list price, so a dearer book carries more
 * of it. The card shows each book's share, to change if the split was different.
 */
function shareTotal(lines, total, books) {
  const weight = l => (Number(books[l.bookId]?.listPrice) || 0) * l.qty;
  const sum = lines.reduce((a, l) => a + weight(l), 0);
  const copies = lines.reduce((a, l) => a + l.qty, 0);
  return lines.map(l => {
    const each = sum > 0 ? (total * (Number(books[l.bookId]?.listPrice) || 0)) / sum : total / copies;
    return { ...l, price: Math.round(each * 100) / 100 };
  });
}

/** How many of the copies coming back from a shop were damaged: "one damaged", "2 were damaged", "all damaged". */
function damagedCount(text, qty) {
  const t = String(text || '').toLowerCase();
  if (!/\bdamaged|ruined|torn|water.?damaged|write (it |them )?off|written off\b/.test(t)) return 0;
  if (/\b(all|both|every one|all of them)\b[^.]*\bdamaged\b/.test(t)) return qty;
  const n = t.match(/\b(\d{1,3})\s+(?:of them\s+)?(?:were\s+|was\s+|are\s+|is\s+)?(?:damaged|ruined|torn)\b/);
  if (n) return Math.min(qty, Number(n[1]));
  return qty;
}

/**
 * Read one sentence into entries.
 *
 * @param {string} text  What was said or typed.
 * @param {object} [ctx]
 * @param {object} [ctx.books]   The catalogue, by id.
 * @param {string} [ctx.today]               "2026-11-26".
 * @param {string} [ctx.activeBookId]        The book on screen, used when a sale or gift names none.
 * @param {string} [ctx.baseCurrency]        The Tax Centre's currency, for an expense that names none.
 * @param {(desc: string) => string} [ctx.categorize]  An expense description → its category.
 * @param {{ id: string, name: string, bookId: string }[]} [ctx.shops]  The consignment shops, one row per book that has them.
 * @param {{ words: string, bookId: string }[]} [ctx.nicknames]  Names the publisher taught the card for a book.
 * @returns {{ entries: Record<string, any>[], unread: string[] }}
 *   `unread` holds the clauses that named no entry at all; an entry whose book
 *   or amount could not be read is still returned, with `missing` saying what.
 */
export function readQuickLog(text, ctx = {}) {
  const { books = {}, today, activeBookId = '', baseCurrency = 'CAD', categorize = () => '', shops = [], nicknames = [] } = ctx;
  const entries = [];
  const unread = [];
  const bookTitles = Object.values(books).map(b => b?.title || '');
  for (const raw of splitClauses(text, shops)) {
    const shop = findShop(withoutDateWords(raw), shops);
    let type = clauseType(raw, { shopNamed: !!shop });
    const said = withNicknames(wordsToNumbers(raw), nicknames, books);
    const date = readDate(said, today);
    const plain = withoutDateWords(said);
    // No verb at all: "two hound to Sarah" is a gift, "a hound, cash" a sale.
    if (!type && booksInDescription(plain, books).length) {
      if (/\bto\s+[a-z]/i.test(plain) && !shop) type = 'gratuity';
      else if (readMoney(plain) || readPayment(plain)) type = shop ? 'shopsale' : 'sale';
    }
    if (!type) { unread.push(raw); continue; }
    const money = readMoney(plain);

    if (type === 'expense') {
      const bare = money ? null : readBareAmount(plain);
      const description = readExpenseDescription(withoutDateWords(raw), readMoney(withoutDateWords(raw)) || (bare ? { match: bare.match } : null));
      const amount = money ? money.amount : bare ? bare.amount : null;
      const entry = { type, date, amount, currency: money?.currency || baseCurrency, description, category: categorize(description) || 'Other', said: raw };
      entry.missing = [!entry.amount && 'amount', !entry.description && 'description'].filter(Boolean);
      entries.push(entry);
      continue;
    }

    // The shop's name and the money words go before the books are read: "for
    // 25" is not a count of 25, and "Hound Books" (a shop) is not the Hound.
    const noShop = withoutShop(plain, shop);
    const forBooks = money ? noShop.replace(money.match, ' ') : noShop;
    const found = booksInDescription(forBooks, books);
    const lead = forBooks.match(/\b(\d{1,3})\b/);
    const bookWords = found.length ? '' : leftoverBookWords(forBooks);
    /** @type {Record<string, any>[]} */
    let lines = !found.length
      ? [{ bookId: '', qty: lead ? Number(lead[1]) : 1, stated: !!lead }]
      // The book reader counts up to 99; a bigger number said for one book is its count.
      : found.map(f => (found.length === 1 && lead && (!f.stated || Number(lead[1]) > 99)
        ? { bookId: f.bookId, qty: Number(lead[1]), stated: true }
        : { bookId: f.bookId, qty: f.qty, stated: f.stated }));
    const own = (type === 'sale' || type === 'shopsale') && lines.length > 1 ? linesWithOwnPrices(noShop, books) : null;
    if (own) lines = own;
    else if ((type === 'sale' || type === 'shopsale') && money && lines.length > 1 && !money.each) lines = shareTotal(lines, money.amount, books);

    for (const line of lines) {
      const qty = Math.max(1, Math.min(999, line.qty || 1));
      const base = { type, date, bookId: line.bookId, qty, said: raw, ...(bookWords ? { bookWords } : {}) };
      let entry;
      if (type === 'gratuity') {
        entry = {
          ...base,
          pile: /\b(author|artist)('?s)?\b/i.test(plain) ? 'author' : 'publisher',
          recipient: readRecipient(withoutDateWords(raw), bookTitles),
          expense: /\bexpens(e|ed|ing)\b/i.test(plain),
        };
      } else if (type === 'sale' || type === 'shopsale') {
        // A price said for several copies is the total unless "each" was said.
        // Books given their own prices keep them (or their list price) as read.
        let price = line.price ?? null;
        if (!own && price == null && money && lines.length === 1) price = money.each || qty === 1 ? money.amount : Math.round((money.amount / qty) * 100) / 100;
        else if (!own && price == null && money && money.each) price = money.amount;
        if (type === 'shopsale') {
          entry = { ...base, price, shopName: shop?.shop?.name || '', paid: /\b(paid|already paid|they paid)\b/i.test(plain) ? 'paid' : 'pending' };
        } else {
          const channel = /\b(fair|market|festival|table)\b/i.test(plain) ? 'Book Fair'
            : /\b(online|website|web site)\b/i.test(plain) ? 'Website' : 'In Person';
          entry = { ...base, price, channel, payment: readPayment(plain) };
        }
      } else if (type === 'dropoff') {
        const named = shop?.shop?.name || (noShop.match(/\b(?:at|to)\s+(?:the\s+)?([a-z][\w' &-]{1,40})$/i)?.[1] || '').trim();
        entry = { ...base, shopName: named };
      } else if (type === 'shopreturn') {
        const named = shop?.shop?.name || (noShop.match(/\bfrom\s+(?:the\s+)?([a-z][\w' &-]{1,40})$/i)?.[1] || '').trim();
        const bad = damagedCount(plain, qty);
        if (bad > 0 && bad < qty) {
          entries.push(finish({ ...base, qty: qty - bad, shopName: named, condition: RETURN_CONDITIONS[0] }));
          entry = { ...base, qty: bad, shopName: named, condition: RETURN_CONDITIONS[1] };
        } else {
          entry = { ...base, shopName: named, condition: RETURN_CONDITIONS[bad ? 1 : 0] };
        }
      } else {
        // A refund names the sale it takes back; the card finds that sale.
        // The date said is the sale's, so it is kept apart from today's.
        entry = { ...base, qtySaid: !!line.stated, saleDate: date !== today ? date : '', date: today };
      }
      entries.push(finish(entry));
    }
  }
  // A sale or gift that named no book, with exactly one book on screen and
  // nothing else to go on, is for that book — but it is still flagged, so the
  // card shows which book it picked rather than quietly assuming.
  for (const e of entries) {
    if (!SHOP_TYPES.has(e.type) && e.type !== 'expense' && !e.bookId && activeBookId && Object.hasOwn(books, activeBookId)) {
      e.bookId = activeBookId;
      e.assumedBook = true;
      e.missing = e.missing.filter(m => m !== 'book');
    }
  }
  return { entries, unread };
}

/** What an entry still needs before it can be logged. */
function finish(entry) {
  entry.missing = [
    !entry.bookId && 'book',
    SHOP_TYPES.has(entry.type) && !entry.shopName && 'shop',
  ].filter(Boolean);
  return entry;
}

/** Whether the phone's own reading is good enough to show without asking the AI. */
export function readConfidently(result) {
  return !!result && result.entries.length > 0 && result.unread.length === 0
    && result.entries.every(e => !e.missing?.length && !e.assumedBook);
}

/**
 * Copies of a book's gift allowance already given, per pile, from its history.
 * Mirrors the Log Gratuity form's own count (voided gifts don't count).
 */
export function gratuityUsed(hist = []) {
  let publisher = 0, author = 0;
  for (const h of hist || []) {
    if (!h || !h.gratuity || h.voided) continue;
    if (h.gratSource === 'publisher') publisher += h.qty || 0;
    else if (h.gratSource === 'author') author += h.qty || 0;
  }
  return { publisher, author };
}

/** The shop with this name in one book's consignment list, or null. */
export function shopInBook(stores = [], name = '') {
  const key = shopKey(name).trim();
  if (!key) return null;
  return (stores || []).find(st => shopKey(st?.name).trim() === key) || null;
}

/**
 * The sale a spoken refund takes back: the latest of the book's own sales
 * that is still standing, on the day said if one was said, and of the count
 * said if one was said. Gifts, shop sales, website orders, sales the author
 * still has to pass on and sales already settled with the author are never
 * picked: each of those has its own way back. `skip` holds sales already
 * claimed by another refund on the same card.
 */
export function findRefundableSale(hist = [], { qty = 1, qtySaid = false, saleDate = '', skip = [] } = {}) {
  const standing = (hist || []).filter(h => h && !h.voided && !h.gratuity && h.chan !== 'Gratuity' && !h.consignmentLink
    && !h.artistPending && !h.webOrderId && !h.artistSettlementId && Number(h.qty) > 0 && !skip.includes(h.num)
    && (!saleDate || h.date === saleDate));
  const latest = [...standing].sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')) || String(y.recordedAt || '').localeCompare(String(x.recordedAt || '')));
  return (qtySaid && latest.find(h => Number(h.qty) === Number(qty))) || latest[0] || null;
}

/**
 * What the card should warn about for one entry, in plain words. Nothing here
 * stops a save except what would make the save wrong (no book, no shop, not
 * enough copies, no sale to take back); the rest is "worth a second look", the
 * same caution the forms themselves show.
 *
 * @param {Record<string, any>} entry
 * @param {Record<string, any>} ctx  `{ books, states, today, pendingQty, skipSales, fmtMoney }` —
 *   pendingQty is copies already claimed by earlier rows on the same card, by
 *   book id for stock and by `shop:<book>:<shop>` for a shop's shelf; skipSales
 *   the sales earlier refunds on the card already take back.
 * @returns {{ blocking: string[], notes: string[], sale?: Record<string, any>, store?: Record<string, any> }}
 */
export function checkQuickLogEntry(entry, /** @type {{ books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, today?: string, pendingQty?: Record<string, any>, skipSales?: any[], fmtMoney?: (...args: any[]) => any }} */ { books = {}, states = {}, today = '', pendingQty = {}, skipSales = [], fmtMoney = (n) => Number(n).toFixed(2) } = {}) {
  const blocking = [];
  const notes = [];
  if (entry.type !== 'refund' && entry.date && today && entry.date > today) notes.push('This date is in the future.');
  if (entry.type === 'expense') {
    if (!(Number(entry.amount) > 0)) blocking.push('Say or type how much it was.');
    if (!String(entry.description || '').trim()) blocking.push('Say or type what it was for.');
    if (Number(entry.amount) >= 1000) notes.push('That is a large amount. Worth a second look.');
    return { blocking, notes };
  }
  const own = Object.hasOwn(books, String(entry.bookId ?? '')) && Object.hasOwn(states, String(entry.bookId ?? ''));
  const book = own ? books[entry.bookId] : null;
  const s = own ? states[entry.bookId] : null;
  if (!book || !s) { blocking.push('Pick the book.'); return { blocking, notes }; }
  if (entry.assumedBook) notes.push(`No book was named, so this is for ${book.title}, the book on screen.`);
  const qty = Math.max(1, Number(entry.qty) || 1);
  const copies = n => `${n} ${n === 1 ? 'copy' : 'copies'}`;
  const onHand = (Number(s.stock) || 0) - (pendingQty[entry.bookId] || 0);
  const priceNote = (price) => {
    const list = Number(book.listPrice) || 0;
    if (!(price >= 0)) blocking.push('Type a price.');
    else if (list > 0 && (price < list * 0.5 || price > list * 1.5)) notes.push('The price is far from the list price. Worth a second look.');
  };

  if (entry.type === 'refund') {
    const sale = findRefundableSale(s.hist, { qty, qtySaid: entry.qtySaid, saleDate: entry.saleDate, skip: skipSales });
    if (!sale) {
      blocking.push(entry.saleDate ? `No sale of ${book.title} on ${entry.saleDate} to take back.` : `No sale of ${book.title} to take back.`);
      return { blocking, notes };
    }
    if (entry.qtySaid && Number(sale.qty) !== qty) {
      blocking.push(`The sale found was for ${copies(Number(sale.qty))}. To take back only part of it, open the sale in History.`);
    }
    notes.push(`This takes back the sale of ${copies(Number(sale.qty))} on ${sale.date} at ${fmtMoney(Number(sale.price) || 0, book.currency)} each. The copies go back to stock.`);
    if (/^stripe-/.test(String(sale.num || '')) || sale.payment?.stripe) notes.push('That sale was paid by card through Stripe, so refund the money in Stripe too.');
    return { blocking, notes, sale };
  }

  if (SHOP_TYPES.has(entry.type)) {
    if (!String(entry.shopName || '').trim()) { blocking.push('Pick the shop.'); return { blocking, notes }; }
    const store = shopInBook(s.stores, entry.shopName);
    if (!store) {
      blocking.push(`${entry.shopName} isn't in ${book.title}'s consignment list yet. Add the shop there first, or open the full form.`);
      return { blocking, notes };
    }
    const shelf = (Number(store.outstanding) || 0) - (pendingQty[`shop:${entry.bookId}:${store.id}`] || 0);
    if (entry.type === 'dropoff') {
      if (qty > onHand) blocking.push(`Only ${copies(Math.max(0, onHand))} on hand.`);
    } else if (qty > shelf) {
      blocking.push(`${store.name} only has ${copies(Math.max(0, shelf))} of ${book.title}.`);
    }
    if (entry.type === 'shopsale') priceNote(entry.price == null ? Number(book.listPrice) || 0 : Number(entry.price));
    if (entry.type === 'shopreturn' && entry.condition === RETURN_CONDITIONS[1]) notes.push('Damaged copies are written off, not put back in stock.');
    return { blocking, notes, store };
  }

  if (qty > onHand) blocking.push(`Only ${copies(Math.max(0, onHand))} on hand.`);
  if (entry.type === 'gratuity') {
    const used = gratuityUsed(s.hist);
    const alloc = entry.pile === 'author' ? (Number(book.authorGratuity) || 0) : (Number(book.pubGratuity) || 0);
    const left = alloc - used[entry.pile === 'author' ? 'author' : 'publisher'];
    if (alloc > 0 && qty > left) notes.push(`The ${entry.pile === 'author' ? "author's" : "publisher's"} pile has ${Math.max(0, left)} of ${alloc} left, so this goes over.`);
  } else {
    priceNote(entry.price == null ? Number(book.listPrice) || 0 : Number(entry.price));
  }
  return { blocking, notes };
}

/** What a gifted copy is expensed at: what the Log Gratuity form pre-fills. */
export function unitCostOf(book) {
  if (!book) return 0;
  return Math.round(((Number(book.productionCost) || 0) / (Number(book.maxPrint) || 1)) * 100) / 100;
}

/** The books as they stand once an entry is saved, for checking the ones after it. Copies what it changes. */
function after(world, e, /** @type {{ sale?: import('../types/ledger').HistRow, store?: any }} */ { sale, store } = {}) {
  const s = world.states[e.bookId];
  if (!s) return world;
  const qty = Math.max(1, Number(e.qty) || 1);
  const stock = (n) => ({ ...s, stock: (Number(s.stock) || 0) + n });
  const shelf = (next, n) => ({ ...next, stores: s.stores.map(st => (st === store ? { ...st, outstanding: (Number(st.outstanding) || 0) + n } : st)) });
  let next = s;
  if (e.type === 'sale' || e.type === 'gratuity') next = stock(-qty);
  else if (e.type === 'refund' && sale) next = { ...stock(Number(sale.qty) || 0), hist: s.hist.map(h => (h === sale ? { ...h, voided: true } : h)) };
  else if (e.type === 'dropoff' && store) next = shelf(stock(-qty), qty);
  else if (e.type === 'shopsale' && store) next = shelf(s, -qty);
  else if (e.type === 'shopreturn' && store) next = shelf(e.condition === RETURN_CONDITIONS[1] ? s : stock(qty), -qty);
  return next === s ? world : { ...world, states: { ...world.states, [e.bookId]: next } };
}

/**
 * One entry checked against `world` ({ books, states }), and the world once it is saved. A card checks its entries in
 * order this way, as that is how they are saved: `{ result, world }`. `result` is checkQuickLogEntry's, with `info`
 * for what a person would want to know.
 */
export function checkInTurn(world, e, /** @type {{ today?: string, fmtMoney?: any }} */ { today = '', fmtMoney } = {}) {
  /** @type {Record<string, any>} */
  const result = checkQuickLogEntry(e, { ...world, today, fmtMoney });
  const book = Object.hasOwn(world.books, String(e.bookId ?? '')) ? world.books[e.bookId] : null;
  if (e.type === 'gratuity' && e.expense && book && !unitCostOf(book)) {
    result.notes.push('This book has no production cost yet, so the gift will be logged without an expense.');
  }
  if (e.type === 'shopsale' && result.store && book) {
    const code = getBookCurrencyCode(book);
    if (result.store.currency && result.store.currency !== code) {
      result.notes.push(`${result.store.name} usually sells in ${result.store.currency}. This is logged in ${code}; open the full form for another currency.`);
    }
    if (!result.blocking.length) {
      const price = e.price == null || e.price === '' ? Number(book.listPrice) || 0 : Number(e.price);
      const due = consignmentSaleAmounts({ qty: Number(e.qty) || 1, unitPrice: price, commission: result.store.rate, saleCur: code, bookCur: code });
      if (due) {
        result.due = due.due;
        result.info = [`${result.store.name} keeps ${result.store.rate}%, so ${fmtMoney(due.due, book.currency)} is ${e.paid === 'paid' ? 'paid' : 'owed'} to you.`];
      }
    }
  }
  return { result, world: result.blocking.length ? world : after(world, e, result) };
}

/** One line a person can read back: "Gratuity · The Hound of Heaven · 1 copy · publisher's pile". */
export function describeEntry(entry, books = {}, fmtMoney = (n, cur) => `${cur || ''}${Number(n).toFixed(2)}`) {
  const book = Object.hasOwn(books, String(entry.bookId ?? '')) ? books[entry.bookId] : null;
  const title = book?.title || 'Book not picked';
  const copies = n => `${n} ${n === 1 ? 'copy' : 'copies'}`;
  const price = () => (entry.price == null ? Number(book?.listPrice) || 0 : entry.price);
  if (entry.type === 'gratuity') {
    return ['Gratuity', title, copies(entry.qty), entry.pile === 'author' ? "author's pile" : "publisher's pile", entry.recipient ? `to ${entry.recipient}` : ''].filter(Boolean).join(' · ');
  }
  if (entry.type === 'sale') {
    // With no book picked there is no currency to show yet.
    const each = book ? fmtMoney(price(), book.currency) : Number(price()).toFixed(2);
    return ['Sale', title, copies(entry.qty), `${each} each`, entry.channel, entry.payment].filter(Boolean).join(' · ');
  }
  if (entry.type === 'dropoff') return ['Drop-off', title, copies(entry.qty), entry.shopName ? `at ${entry.shopName}` : 'shop not picked'].join(' · ');
  if (entry.type === 'shopsale') return ['Shop sale', title, copies(entry.qty), entry.shopName || 'shop not picked', `${fmtMoney(price(), book?.currency)} each`].join(' · ');
  if (entry.type === 'shopreturn') return ['Shop return', title, copies(entry.qty), entry.shopName ? `from ${entry.shopName}` : 'shop not picked', entry.condition === RETURN_CONDITIONS[1] ? 'damaged' : 'back to stock'].join(' · ');
  if (entry.type === 'refund') return ['Refund', title, entry.qtySaid ? copies(entry.qty) : '', entry.saleDate ? `sale on ${entry.saleDate}` : 'latest sale'].filter(Boolean).join(' · ');
  return ['Expense', fmtMoney(entry.amount || 0, entry.currency ? `${entry.currency} ` : ''), entry.description, entry.category].filter(Boolean).join(' · ');
}

/**
 * The AI reader's answer → the same entries the phone's reader makes. Anything
 * the AI said that this app cannot use — a book id that isn't in the
 * catalogue, a shop that isn't on the consignment list, a kind of entry the
 * card doesn't know — is dropped or left
 * for the card to ask about, never trusted.
 */
export function entriesFromAi(answer, /** @type {{ books?: Record<string, any>, today?: string, baseCurrency?: string, categories?: any[], categorize?: (...args: any[]) => any, shops?: any[] }} */ { books = {}, today, baseCurrency = 'CAD', categories = [], categorize = () => '', shops = [] } = {}) {
  const list = Array.isArray(answer?.entries) ? answer.entries : [];
  const okDate = d => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && String(d) <= today ? String(d) : today);
  const out = [];
  for (const a of list.slice(0, 12)) {
    const type = QUICK_LOG_TYPES.includes(a?.type) ? a.type : '';
    if (!type) continue;
    const date = okDate(a.date);
    if (type === 'expense') {
      const description = String(a.description || '').trim().slice(0, 120);
      const amount = Number(a.amount) > 0 ? Math.round(Number(a.amount) * 100) / 100 : null;
      const category = categories.includes(a.category) ? a.category : (categorize(description) || 'Other');
      const currency = /^[A-Z]{3}$/.test(String(a.currency || '')) ? a.currency : baseCurrency;
      const e = { type, date, amount, currency, description, category, said: '', fromAi: true };
      e.missing = [!amount && 'amount', !description && 'description'].filter(Boolean);
      out.push(e);
      continue;
    }
    const bookId = Object.hasOwn(books, String(a.bookId ?? '')) ? String(a.bookId) : '';
    const qty = Math.max(1, Math.min(999, parseInt(a.qty, 10) || 1));
    const price = Number(a.price) >= 0 && a.price !== null && a.price !== undefined && a.price !== '' ? Math.round(Number(a.price) * 100) / 100 : null;
    const base = { type, date, bookId, qty, said: '', fromAi: true };
    if (type === 'gratuity') {
      out.push(finish({ ...base, pile: a.pile === 'author' ? 'author' : 'publisher', recipient: String(a.recipient || '').trim().slice(0, 60), expense: a.expense === true }));
    } else if (type === 'sale') {
      out.push(finish({ ...base, price, channel: SALE_CHANNELS.includes(a.channel) ? a.channel : 'In Person', payment: SALE_PAYMENTS.includes(a.payment) ? a.payment : '' }));
    } else if (type === 'refund') {
      out.push(finish({ ...base, qtySaid: Number(a.qty) > 0, saleDate: date !== today ? date : '', date: today }));
    } else {
      // A shop the AI named only counts if it is on the consignment list.
      const shop = findShop(String(a.shopName || ''), shops);
      const shopName = shop && shopKey(a.shopName).trim() === shop.form ? shop.shop.name : '';
      const extra = type === 'shopsale' ? { price, paid: a.paid === 'paid' ? 'paid' : 'pending' }
        : type === 'shopreturn' ? { condition: a.damaged === true ? RETURN_CONDITIONS[1] : RETURN_CONDITIONS[0] } : {};
      out.push(finish({ ...base, shopName, ...extra }));
    }
  }
  return out;
}

/** The JSON shape the AI reader is asked to answer in. */
export const QUICK_LOG_AI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    entries: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: QUICK_LOG_TYPES },
          bookId: { type: 'STRING' },
          qty: { type: 'NUMBER' },
          price: { type: 'NUMBER' },
          channel: { type: 'STRING', enum: SALE_CHANNELS },
          payment: { type: 'STRING', enum: [...SALE_PAYMENTS, ''] },
          shopName: { type: 'STRING' },
          paid: { type: 'STRING', enum: ['paid', 'pending'] },
          damaged: { type: 'BOOLEAN' },
          pile: { type: 'STRING', enum: ['publisher', 'author'] },
          recipient: { type: 'STRING' },
          expense: { type: 'BOOLEAN' },
          date: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          currency: { type: 'STRING' },
          description: { type: 'STRING' },
          category: { type: 'STRING' },
        },
        required: ['type'],
      },
    },
  },
  required: ['entries'],
};

/** The instructions the AI reader gets: the catalogue, today, and the rules. */
export function quickLogAiPrompt(text, /** @type {{ books?: Record<string, any>, today?: string, categories?: any[], baseCurrency?: string, shops?: any[] }} */ { books = {}, today, categories = [], baseCurrency = 'CAD', shops = [] } = {}) {
  const catalogue = Object.values(books).filter(b => b?.id).map(b => `- ${b.id}: ${b.title}`).join('\n');
  const shopNames = [...new Set((shops || []).map(s => String(s?.name || '').trim()).filter(Boolean))];
  return [
    'You turn one sentence from a small book publisher into ledger entries for them to check. You never save anything.',
    'Entry types:',
    '- gratuity: copies given away free (gift, comp, review copy). Fields: bookId, qty, pile ("publisher" unless the author\'s copies are meant), recipient (who got it, if said), expense (true only if they asked to expense it), date.',
    '- sale: copies sold in person. Fields: bookId, qty, price (per copy, only if said; if a total for several copies was said, divide it), channel (Book Fair if at a fair or market, Website if online, else In Person), payment (Cash, Card, e-Transfer or PayPal if said), date.',
    '- dropoff: copies left at a shop to sell on consignment. Fields: bookId, qty, shopName, date.',
    '- shopsale: a shop reporting copies of yours it sold. Fields: bookId, qty, shopName, price (the shop\'s price per copy, only if said), paid ("paid" only if the shop already paid), date.',
    '- shopreturn: copies a shop gave back. Fields: bookId, qty, shopName, damaged (true if they came back damaged), date.',
    '- refund: taking back one of your own in-person sales. Fields: bookId, qty (only if said), date (the day of the sale, only if said).',
    '- expense: money the business spent. Fields: amount, currency (3-letter code, only if said; else leave empty), description (short, what it was for), category (one of the list), date.',
    `Today is ${today}. Dates are YYYY-MM-DD and never after today. Leave out anything not said.`,
    'Use only these book ids. If a book cannot be told apart from another, leave bookId empty:',
    catalogue || '(no books)',
    `Expense categories: ${categories.join('; ')}.`,
    `Shops (use the name exactly as written, or leave shopName empty): ${shopNames.join('; ') || '(none)'}.`,
    `If no currency is said for an expense, it is ${baseCurrency}.`,
    'One entry per book per kind. If the sentence names nothing to log, return no entries.',
    '',
    `Sentence: "${String(text || '').replace(/"/g, "'").slice(0, 600)}"`,
  ].join('\n');
}
