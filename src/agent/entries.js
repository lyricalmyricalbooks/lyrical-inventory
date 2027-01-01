// What happened, told in words and recorded in one go: sales, gifts, costs, copies to and from shops, a reprint, a new
// shop, book or fair. The AI only says what the owner said; this file checks every entry against the records in the
// order they would be saved, works out the sums and writes the lines on the card. Nothing is saved here
// (record-entries.js does that, after the owner's yes). Pure.
import { RETURN_CONDITIONS, SALE_CHANNELS, SALE_PAYMENTS, checkInTurn, shopInBook } from '../lib/quick-log.js';
import { fmt, getBookCurrencyCode, getSym, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { isbnCheckDigitValid } from '../lib/intel-write-registry.js';
import { lookChange, readChanges } from './change-rules.js';

const S = { type: 'STRING' };
const N = { type: 'NUMBER' };
const WHOLE = { type: 'INTEGER' };
const DAY = { type: 'STRING', description: 'YYYY-MM-DD' };
export const ENTRY_TYPES = ['sale', 'gift', 'cost', 'sent_to_shop', 'shop_sold', 'shop_returned', 'reprint', 'new_shop', 'new_book', 'new_fair'];
const MAX_ENTRIES = 50;

export const entriesTool = {
  name: 'recordEntries',
  description:
    "Record something that happened, or add something new, exactly as the owner told it: sale (sold by the publisher), gift (given away free), cost (money spent; bookId only when it was for one book), sent_to_shop, shop_sold (a shop sold copies it held) and shop_returned (consignment), reprint (more copies of a book came back from the printer; not planning one), new_shop, new_book, new_fair. Put everything from one message in one call, one entry per book and kind, in the order it happened. Give only what was said: leave the rest out and the app fills in today, the list price and the usual commission. A bookId comes from the list of books; a book or shop being added in the same call goes by its name. The app does the sums and shows a card for the owner's yes. Never for a refund, an invoice being paid, a website order or a card payment.",
  parameters: {
    type: 'OBJECT',
    required: ['entries'],
    properties: {
      entries: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['type'],
          properties: {
            type: { type: 'STRING', enum: ENTRY_TYPES },
            bookId: { ...S, description: 'new_shop: the book it is going to sell' },
            copies: { ...WHOLE, description: '"A copy" is 1' },
            priceEach: { ...N, description: 'sale, shop_sold: what one copy sold for. new_book: its list price' },
            total: { ...N, description: 'sale, shop_sold: only when the owner gave the total and not the price of one' },
            amount: { ...N, description: 'cost: what was spent. reprint: what the print run cost. new_book: what it cost to make. new_fair: its budget' },
            currency: { ...S, description: 'Three letters, only when the owner said one' },
            what: { ...S, description: 'cost: what it was for, in a few words' },
            category: { ...S, description: 'cost: Travel, Meals & Entertainment, Events & Exhibitions, Shipping & Postage, Packaging Materials, Printing & Production, Office Supplies, Marketing & Advertising, Software & Subscriptions, Editorial & Proofreading, Professional Services or Other' },
            channel: { type: 'STRING', enum: SALE_CHANNELS.filter((c) => c !== 'Website'), description: 'sale: Book Fair for any fair or market' },
            paidBy: { type: 'STRING', enum: SALE_PAYMENTS },
            fair: { ...S, description: "sale, cost: the name of one of the owner's fairs, when they named it or it is being added in this call" },
            shop: { ...S, description: "The shop's name" },
            shopPaid: { type: 'BOOLEAN', description: 'shop_sold: true only when the shop has already paid' },
            damaged: { type: 'BOOLEAN', description: 'shop_returned: true when the copies came back damaged' },
            to: { ...S, description: 'gift: who it went to' },
            authorCopies: { type: 'BOOLEAN', description: "gift: true when it came from the author's own copies" },
            name: { ...S, description: 'new_book: its title. new_fair: its name' },
            author: S,
            isbn: S,
            commission: { ...N, description: 'new_shop: the percent the shop keeps' },
            place: { ...S, description: 'new_shop, new_fair: the city' },
            date: { ...DAY, description: 'The day it happened, YYYY-MM-DD. new_fair: its first day' },
            endDate: DAY,
          },
        },
      },
      replaces: { type: 'BOOLEAN', description: 'true when the owner is correcting the card you just made and has not answered yet. Send every entry again, with the correction' },
    },
  },
};

const text = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]+/g, ' ').trim().slice(0, max);
const key = (v) => text(v).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : '');
const given = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const cents = (v) => (given(v) && Number(v) >= 0 ? roundCents(Number(v)) : null);
const copiesOf = (n) => `${n} ${n === 1 ? 'copy' : 'copies'}`;
const own = (map, id) => Object.hasOwn(map || {}, String(id ?? ''));
/** An address, an email or a phone number has no place in an entry the AI wrote. */
const PRIVATE = /[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d[\d\s().-]{8,}\d/g;
const words = (v, max) => text(String(v ?? '').replace(PRIVATE, ''), max);

export const slug = (title) => key(title).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** The fairs already in the records: the ones added, and any a cost was filed under. */
export function fairNames(taxCenter = {}) {
  const names = [...(taxCenter.trips || []).map((t) => t?.name), ...(taxCenter.businessExpenses || []).map((e) => e?.trip), ...Object.keys(taxCenter.tripBudgets || {})];
  const seen = new Map();
  for (const n of names) if (text(n) && !seen.has(key(n))) seen.set(key(n), text(n));
  return [...seen.values()];
}
const findFair = (name, fairs) => {
  const k = key(name);
  if (!k) return '';
  const near = fairs.filter((f) => key(f).includes(k) || k.includes(key(f)));
  return fairs.find((f) => key(f) === k) || (near.length === 1 ? near[0] : '');
};

const TYPES = { sale: 'sale', gift: 'gratuity', cost: 'expense', sent_to_shop: 'dropoff', shop_sold: 'shopsale', shop_returned: 'shopreturn', reprint: 'reprint', new_shop: 'newshop', new_book: 'newbook', new_fair: 'newfair' };
const NEEDS_BOOK = new Set(['sale', 'gratuity', 'dropoff', 'shopsale', 'shopreturn', 'reprint', 'newshop']);
const NEEDS_COPIES = new Set(['sale', 'gratuity', 'dropoff', 'shopsale', 'shopreturn', 'reprint', 'newbook']);

/** A book by its id, or by its name as the AI was given it or as it is being added. */
function bookFor(v, books) {
  if (own(books, v)) return String(v);
  const k = key(v);
  const hit = k && Object.entries(books).filter(([, b]) => key(b.title) === k);
  return hit?.length === 1 ? hit[0][0] : '';
}

/** A shop's own details from another book's list, so it isn't typed twice. */
export function shopElsewhere(states, name) {
  for (const s of Object.values(states || {})) {
    const hit = shopInBook(s?.stores, name);
    if (hit) return hit;
  }
  return null;
}

/** What the AI said, as an entry the app can check. `{ entry }`, or `{ reason }` why not. */
function read(raw, world, ctx) {
  const type = TYPES[raw?.type];
  if (!type) return { reason: `“${text(raw?.type, 30)}” is not something that can be recorded here.` };
  const bookId = bookFor(raw.bookId, world.books);
  if (NEEDS_BOOK.has(type) && !bookId) return { reason: raw.bookId ? `There is no book “${text(raw.bookId, 60)}”.` : 'Which book is it?' };
  if (raw.bookId && !bookId && type === 'expense') return { reason: `There is no book “${text(raw.bookId, 60)}”.` };
  if (NEEDS_COPIES.has(type) && !(Number.isInteger(Number(raw.copies)) && Number(raw.copies) > 0)) return { reason: 'How many copies?' };
  const date = day(raw.date) || ctx.today;
  const qty = NEEDS_COPIES.has(type) ? Number(raw.copies) : 0;
  const currency = raw.currency ? normalizeCurrencyCode(text(raw.currency, 6), '') : '';
  if (raw.currency && !/^[A-Z]{3}$/.test(currency)) return { reason: `“${text(raw.currency, 6)}” is not a currency.` };
  const base = { type, date, include: true };
  const notes = [];

  if (type === 'sale' || type === 'shopsale') {
    const bookCode = getBookCurrencyCode(world.books[bookId]);
    if (currency && currency !== bookCode) return { reason: `${world.books[bookId].title} is counted in ${bookCode}. A sale in ${currency} needs its own form, so the rate is right.` };
    if (raw.channel === 'Website') return { reason: 'Website orders come in by themselves, so this one is not recorded twice.' };
    let price = cents(raw.priceEach);
    const total = cents(raw.total);
    if (price === null && total !== null) {
      price = roundCents(total / qty);
      if (roundCents(price * qty) !== total) notes.push(`${fmt(total, world.books[bookId].currency)} doesn't split evenly, so this adds up to ${fmt(roundCents(price * qty), world.books[bookId].currency)}.`);
    }
    if (type === 'shopsale') return { entry: { ...base, bookId, qty, price, shopName: words(raw.shop, 80), paid: raw.shopPaid === true ? 'paid' : 'pending' }, notes };
    const fair = findFair(raw.fair, world.fairs);
    return { entry: { ...base, bookId, qty, price, channel: SALE_CHANNELS.includes(raw.channel) ? raw.channel : fair ? 'Book Fair' : 'In Person', payment: SALE_PAYMENTS.includes(raw.paidBy) ? raw.paidBy : '', fair }, notes };
  }
  if (type === 'gratuity') return { entry: { ...base, bookId, qty, pile: raw.authorCopies === true ? 'author' : 'publisher', recipient: words(raw.to, 60), expense: false } };
  if (type === 'dropoff') return { entry: { ...base, bookId, qty, shopName: words(raw.shop, 80) } };
  if (type === 'shopreturn') return { entry: { ...base, bookId, qty, shopName: words(raw.shop, 80), condition: RETURN_CONDITIONS[raw.damaged === true ? 1 : 0] } };
  if (type === 'expense') {
    const description = words(raw.what);
    const category = (ctx.categories || []).find((c) => key(c) === key(raw.category)) || ctx.categorize?.(description) || 'Other';
    const home = bookId ? getBookCurrencyCode(world.books[bookId]) : ctx.baseCurrency || 'CAD';
    return { entry: { ...base, bookId, description, amount: cents(raw.amount), currency: currency || home, category, fair: bookId ? '' : findFair(raw.fair, world.fairs) } };
  }
  if (type === 'reprint') return { entry: { ...base, bookId, qty, amount: cents(raw.amount), was: Number(world.books[bookId].maxPrint) || 0, cost: Number(world.books[bookId].productionCost) || 0 } };
  if (type === 'newshop') {
    const shopName = words(raw.shop || raw.name, 80);
    const known = shopElsewhere(world.states, shopName);
    return { entry: { ...base, bookId, shopName: known?.name || shopName, rate: given(raw.commission) ? Number(raw.commission) : known?.rate ?? 40, city: words(raw.place, 60) || known?.city || '' } };
  }
  if (type === 'newfair') {
    const start = day(raw.date);
    const end = day(raw.endDate) || start;
    return { entry: { ...base, date: start, end, name: words(raw.name, 80), place: words(raw.place, 60), amount: cents(raw.amount) || null } };
  }
  return { entry: {
    ...base, bookId: slug(raw.name), title: words(raw.name, 160), author: words(raw.author, 120), isbn: text(raw.isbn, 20), price: cents(raw.priceEach), qty,
    amount: cents(raw.amount), currency: currency || ctx.baseCurrency || 'CAD',
  } };
}

const newShop = (e) => ({ id: `new:${key(e.shopName)}`, name: e.shopName, rate: e.rate, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 });

/** One entry against the records as they will be when its turn comes. `{ result: { blocking, notes, info? }, world }` */
function step(world, e, ctx) {
  const no = (reason) => ({ result: { blocking: [reason], notes: [] }, world });
  const yes = (next, notes = []) => ({ result: { blocking: [], notes }, world: { ...world, ...next } });
  if (e.type === 'change') {
    const seen = lookChange(e, ctx);
    return seen.stop ? no(seen.stop) : { result: { blocking: [], notes: seen.notes || [], line: seen.line }, world };
  }
  if (e.type === 'expense' && e.bookId && !own(world.books, e.bookId)) return no('That book is not in the catalogue.');
  if (['reprint', 'newshop'].includes(e.type) && !own(world.books, e.bookId)) return no('That book is not in the catalogue.');
  if (e.type === 'reprint') {
    const book = world.books[e.bookId];
    if ((Number(book.maxPrint) || 0) !== e.was && !e.moved) return no(`The print run of ${book.title} has changed since. Ask again for a fresh card.`);
    const s = world.states[e.bookId];
    return yes({
      books: { ...world.books, [e.bookId]: { ...book, maxPrint: (Number(book.maxPrint) || 0) + e.qty, productionCost: roundCents((Number(book.productionCost) || 0) + (e.amount || 0)) } },
      states: { ...world.states, [e.bookId]: { ...s, stock: (Number(s?.stock) || 0) + e.qty } },
    }, e.amount ? [] : ['No cost was given, so what the book has to earn back stays the same.']);
  }
  if (e.type === 'newshop') {
    if (!e.shopName) return no("What is the shop's name?");
    if (!(e.rate >= 0 && e.rate <= 100)) return no('A commission is between 0 and 100 percent.');
    const s = world.states[e.bookId];
    if (shopInBook(s?.stores, e.shopName)) return no(`${e.shopName} already has ${world.books[e.bookId].title}.`);
    return yes({ states: { ...world.states, [e.bookId]: { ...s, stores: [...(s?.stores || []), newShop(e)] } } });
  }
  if (e.type === 'newfair') {
    if (!e.name) return no('What is the fair called?');
    if (!e.date) return no('Which day does it start?');
    if (e.end < e.date) return no('The last day falls before the first.');
    if (world.fairs.some((f) => key(f) === key(e.name))) return no(`${e.name} is already in your fairs.`);
    return yes({ fairs: [...world.fairs, e.name] });
  }
  if (e.type === 'newbook') {
    if (!e.title || !e.bookId) return no('What is the book called?');
    if (own(world.books, e.bookId) || Object.values(world.books).some((b) => key(b.title) === key(e.title))) return no(`${e.title} is already in your books. Add something to the title to tell them apart, such as the edition.`);
    if (e.price === null) return no('What does it sell for?');
    if (e.isbn && !isbnCheckDigitValid(e.isbn)) return no(`${e.isbn} is not a valid ISBN. Check it, or leave it out for now.`);
    const book = { id: e.bookId, title: e.title, author: e.author, maxPrint: e.qty, listPrice: e.price, currency: getSym(e.currency), productionCost: e.amount || 0 };
    return yes({
      books: { ...world.books, [e.bookId]: book },
      states: { ...world.states, [e.bookId]: { stock: e.qty, hist: [], stores: [], ledger: [], expenses: [] } },
    }, e.author ? [] : ['No author was given. You can add one later.']);
  }
  const out = checkInTurn(world, e, { today: ctx.today, fmtMoney: fmt });
  return { result: out.result, world: { ...world, ...out.world } };
}

const shortDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }).replace('.', '') : '');
const DAYS = (from, to) => (to && to !== from ? `${shortDay(from)} to ${shortDay(to)}` : shortDay(from));
/** What the card and the record say about one entry. `was` and `now` are the copies here, when they move. */
function lineOf(e, before, after, result) {
  // What a change does is read with the record itself (change-rules.js). One that can't be done keeps the line it had.
  if (e.type === 'change') return result.line || null;
  const book = own(after.books, e.bookId) ? after.books[e.bookId] : null;
  const stock = (w) => (own(w.states, e.bookId) ? Number(w.states[e.bookId].stock) || 0 : 0);
  const when = shortDay(e.date);
  const each = e.price == null ? Number(book?.listPrice) || 0 : e.price;
  const moves = ['sale', 'gratuity', 'dropoff', 'reprint'].includes(e.type) || (e.type === 'shopreturn' && e.condition === RETURN_CONDITIONS[0]);
  const at = moves && !result.blocking.length ? { was: stock(before), now: stock(after) } : {};
  const line = (title, parts, more) => ({ title, sub: parts.filter(Boolean).join(' · '), ...at, ...more });
  switch (e.type) {
    case 'sale': return line(`Sold ${copiesOf(e.qty)} of ${book?.title}`, [`${fmt(each, book?.currency)} each`, e.fair || (e.channel === 'Book Fair' ? 'Fair or market' : e.channel), e.payment, when], { money: roundCents(each * e.qty), cur: book?.currency });
    case 'gratuity': return line(`Gave away ${copiesOf(e.qty)} of ${book?.title}`, [e.pile === 'author' ? "Author's copies" : '', when]);
    case 'dropoff': return line(`Sent ${copiesOf(e.qty)} of ${book?.title} to ${e.shopName}`, [when]);
    case 'shopsale': return line(`${e.shopName} sold ${copiesOf(e.qty)} of ${book?.title}`, [`${fmt(each, book?.currency)} each`, e.paid === 'paid' ? 'Paid to you' : 'Owed to you', when], { money: result.due ?? null, cur: book?.currency });
    case 'shopreturn': return line(`${e.shopName} returned ${copiesOf(e.qty)} of ${book?.title}`, [e.condition === RETURN_CONDITIONS[1] ? 'Damaged, written off' : 'Back in stock', when]);
    case 'expense': return line(e.description || 'A cost', [e.category, book?.title || e.fair, when], { money: e.amount == null ? null : -e.amount, cur: getSym(e.currency) });
    case 'reprint': return line(`${copiesOf(e.qty)} more of ${book?.title} from the printer`, [`Print run ${e.was} to ${e.was + e.qty}`], e.amount ? { money: -e.amount, cur: book?.currency } : {});
    case 'newshop': return line(`${e.shopName} sells ${book?.title}`, ['New shop', `keeps ${e.rate}%`, e.city]);
    case 'newfair': return line(e.name, ['New fair', DAYS(e.date, e.end), e.place, e.amount ? `budget ${fmt(e.amount, getSym('CAD'))}` : '']);
    default: return line(e.title, ['New book', e.author, `${fmt(e.price ?? 0, getSym(e.currency))}`, copiesOf(e.qty), e.amount ? `cost ${fmt(e.amount, getSym(e.currency))} to make` : ''], { cur: getSym(e.currency) });
  }
}
/** The same line as one sentence, for the record and for Undo. */
export const lineText = (l) => [l.title, l.sub].filter(Boolean).join(' · ');

const worldOf = (ctx) => ({ books: ctx.books || {}, states: ctx.states || {}, fairs: fairNames(ctx.taxCenter) });

/** Counts that carry on from the change above it on the same card. `moved` keeps how far each book has gone. */
function carryOn(line, bookId, moved) {
  if (line?.now === undefined) return line;
  const by = moved.get(bookId) || 0;
  moved.set(bookId, by + line.now - line.was);
  return by ? { ...line, was: line.was + by, now: line.now + by } : line;
}
const TOO_MANY = 'With what is above it, that is more copies than are here.';

/** Every entry checked in order: `[{ entry, result, line }]`. A left-out one takes no part. */
export function checkEntries(entries, ctx) {
  let world = worldOf(ctx);
  const added = new Set();
  const moved = new Map();
  return entries.map((entry) => {
    // A second reprint of one book counts on from the first.
    const e = entry.type === 'reprint' && added.has(entry.bookId) ? { ...entry, moved: true } : entry;
    if (!e.include) return { entry, result: { blocking: [], notes: [] }, line: null };
    const out = step(world, e, ctx);
    let line = lineOf(e, world, out.world, out.result);
    if (e.type === 'change' && line) {
      line = carryOn(line, e.bookId, moved);
      if (line.now < 0) out.result.blocking.push(TOO_MANY);
    }
    if (e.type === 'reprint' && !out.result.blocking.length) added.add(e.bookId);
    world = out.world;
    return { entry, result: out.result, line };
  });
}

const ALREADY = 'One just like this is already recorded.';
/**
 * Whether the records already hold an entry like this one: the same book, copies, day and price, or the same cost.
 * Each record answers for one entry only, so two real sales alike on one day are not both doubted.
 */
function alreadyThere(ctx) {
  const used = new Set();
  const same = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005;
  return (e) => {
    const s = ctx.states?.[e.bookId] || {};
    const each = e.price ?? Number(ctx.books?.[e.bookId]?.listPrice);
    const ledger = (type) => (s.ledger || []).filter((r) => r.type === type && r.date === e.date && Number(r.qty) === e.qty && key(r.storeName) === key(e.shopName));
    const like = {
      sale: () => (s.hist || []).filter((h) => !h.consignmentLink && h.date === e.date && Number(h.qty) === e.qty && same(h.price, each)),
      dropoff: () => ledger('Shipment'),
      shopsale: () => ledger('Sale'),
      expense: () => (e.bookId ? s.expenses || [] : ctx.taxCenter?.businessExpenses || []).filter((c) => c.date === e.date && same(c.origAmount ?? c.amount, e.amount)),
    }[e.type]?.() || [];
    const hit = like.find((r) => !used.has(r));
    if (hit) used.add(hit);
    return Boolean(hit);
  };
}

/**
 * args (the AI's) → `{ ok, batch }` for the card, or `{ ok: false, error, rejected }`.
 * ctx: { books, states, taxCenter, today, categories, categorize, baseCurrency, given (from a list or message the owner handed over: what is already recorded starts unticked) }
 */
export function prepareEntries(args, ctx) {
  const list = Array.isArray(args?.entries) ? args.entries : [];
  if (!list.length) return { ok: false, error: 'Nothing to record was given.' };
  if (list.length > MAX_ENTRIES) return { ok: false, error: `That is ${list.length} at once. ${MAX_ENTRIES} is the most for one card.` };
  let world = worldOf(ctx);
  const kept = [];
  const rejected = [];
  const reprinted = new Set();
  const known = alreadyThere(ctx);
  const take = (entry, extra = []) => {
    const again = known(entry);
    if (again && ctx.given) {
      kept.push({ entry, line: lineOf(entry, world, world, { blocking: [ALREADY] }), notes: [ALREADY], off: true });
      return;
    }
    const out = step(world, entry.type === 'reprint' && reprinted.has(entry.bookId) ? { ...entry, moved: true } : entry, ctx);
    if (out.result.blocking.length) { rejected.push({ at: '', reason: out.result.blocking.join(' ') }); return; }
    if (entry.type === 'reprint') reprinted.add(entry.bookId);
    const line = lineOf(entry, world, out.world, out.result);
    world = out.world;
    kept.push({ entry, line, notes: again ? [...extra, `${ALREADY} Leave this out if it is the same one.`] : extra });
  };
  for (const said of list) {
    // A new shop said without its book is there for the copies going to it in the same breath.
    const going = said?.type === 'new_shop' && !said.bookId && list.find((e) => e !== said && e?.bookId && key(e.shop) === key(said.shop || said.name));
    const raw = going ? { ...said, bookId: going.bookId } : said;
    const got = read(raw, world, ctx);
    if (!got.entry) { rejected.push({ at: '', reason: got.reason }); continue; }
    /** @type {Record<string, any>} */
    const e = got.entry;
    // A shop that already sells another book is put on this one's list too, with the details it has there.
    if (e.type === 'dropoff' && !shopInBook(world.states[e.bookId]?.stores, e.shopName)) {
      const shop = shopElsewhere(world.states, e.shopName);
      if (shop) take({ type: 'newshop', date: e.date, include: true, bookId: e.bookId, shopName: shop.name, rate: shop.rate ?? 40, city: shop.city || '' });
      else if (e.shopName) { rejected.push({ at: '', reason: `${e.shopName} is not one of the shops yet. If it is a new shop, send new_shop first in the same call.` }); continue; }
    }
    take(e, got.notes);
  }
  return cardFrom(kept, rejected, args, 'things to record');
}

/**
 * What the AI asked to put right, or one of the money jobs (change-rules.js), as the same kind of card.
 * ctx is prepareEntries' own, with `bankData` for the months already matched to the bank.
 */
export function prepareChanges(args, ctx) {
  if (!Array.isArray(args?.changes) || !args.changes.length) return { ok: false, error: 'No change was given.' };
  if (args.changes.length > MAX_ENTRIES) return { ok: false, error: `That is ${args.changes.length} at once. ${MAX_ENTRIES} is the most for one card.` };
  const { entries, rejected } = readChanges(args, ctx);
  const kept = [];
  const moved = new Map();
  for (const entry of entries) {
    const seen = lookChange(entry, ctx);
    if (seen.stop) { rejected.push({ at: '', reason: seen.stop }); continue; }
    if (seen.line.now + (moved.get(entry.bookId) || 0) < 0) { rejected.push({ at: '', reason: TOO_MANY }); continue; }
    kept.push({ entry: seen.seen === undefined ? entry : { ...entry, seen: seen.seen }, line: carryOn(seen.line, entry.bookId, moved) });
  }
  return cardFrom(kept, rejected, args, 'changes');
}

/** The checked entries as one card, and what the AI is told about it. */
function cardFrom(kept, rejected, args, many) {
  if (!kept.length) return { ok: false, error: rejected[0]?.reason || 'None of that could be prepared.', rejected };
  const items = JSON.parse(JSON.stringify(kept.map(({ entry, line, notes }, i) => ({
    ref: `r${i + 1}`, entry, line, record: line.title, fieldLabel: line.sub, fieldName: entry.type,
    before: null, beforeText: line.was === undefined ? '' : `${line.was} here`, after: null,
    afterText: line.now === undefined ? '' : `${line.now} here`, risk: 'money', ...(notes?.length ? { said: notes } : {}),
  }))));
  const skipped = items.filter((_i, n) => kept[n].off).map((i) => i.ref);
  return {
    ok: true, ready: items.filter((i) => !skipped.includes(i.ref)).map((i) => lineText(i.line)), rejected,
    ...(skipped.length ? { alreadyRecorded: items.filter((i) => skipped.includes(i.ref)).map((i) => lineText(i.line)) } : {}),
    batch: { kind: 'entries', summary: items.length === 1 ? items[0].record : `${items.length} ${many}`, items, rejected, warnings: [], ...(skipped.length ? { skipped } : {}), ...(args.replaces === true ? { replaces: true } : {}) },
  };
}

/** What a card says right now, from its kept entries: rows, whether it can be recorded, and the money in and out. */
export function cardOf(batch, ctx) {
  const skipped = new Set(batch.skipped || []);
  const checked = checkEntries(batch.items.map((i) => ({ ...i.entry, include: !skipped.has(i.ref) })), ctx);
  const rows = batch.items.map((i, n) => {
    const { result, line } = checked[n];
    return { ref: i.ref, type: i.entry.type, ...(i.entry.do ? { act: i.entry.do } : {}), off: skipped.has(i.ref), line: line || i.line, who: i.entry.recipient || '', whose: i.entry.whose, stop: result.blocking.join(' '), notes: [...(i.said || []), ...(result.info || []), ...result.notes] };
  });
  return { rows, blocked: rows.some((r) => r.stop), ...(rows.some((r) => r.act) ? { money: null } : moneyOf(rows.filter((r) => !r.off))) };
}
/** Money in and money out, only when the card is all in one currency. */
export function moneyOf(rows) {
  const with_ = rows.filter((r) => r.line.money);
  if (with_.length < 2 || new Set(with_.map((r) => r.line.cur)).size > 1) return { money: null };
  const sum = (sign) => roundCents(with_.reduce((n, r) => n + (Math.sign(r.line.money) === sign ? Math.abs(r.line.money) : 0), 0));
  return { money: { in: sum(1), out: sum(-1), cur: with_[0].line.cur } };
}
