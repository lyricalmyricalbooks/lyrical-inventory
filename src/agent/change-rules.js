// Putting right what is already in the books, and the money jobs around shops, invoices, authors and subscriptions. The
// AI names a record (found with lookUpRecords) and what should become of it; this file reads that against the records as
// they are and writes the line on the card. Nothing is saved here: change-saves.js does that after the owner's yes, and
// knows how to take each one back. A change card is an entries card (entries.js), so ticks, the record and Undo all work.
// Pure.
import { unbilledSales } from '../lib/invoice-actions.js';
import { clampPercent, computeInvoiceTotals } from '../lib/invoices.js';
import { isWebsiteInvoice } from '../lib/website-invoice.js';
import { calcArtistEarnings } from '../lib/earnings.js';
import { deriveStockBreakdown } from '../lib/inventory.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';
import { expectedConsignmentPayment } from '../lib/consignment-fx.js';
import { fmt, getBookCurrencyCode, getSym, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import { planArtistSettlement } from '../lib/artist-settlement.js';
import { RECURRING_FREQUENCIES, amountOnDate, frequencyLabel, lastPostedChargeDate } from '../lib/recurring.js';
import { SALE_CHANNELS, shopInBook } from '../lib/quick-log.js';
import { change, day, given, key, money, shortDay, STOP, text, words } from './change-words.js';
import { BANK_CHANGES, BANK_FIELDS, BANK_ON, bankLook, bankRecords, bankSeen, couldBe, OPENING, readBank, receiptRecords } from './change-bank.js';
import { SETTING_CHANGES, SETTING_FIELDS, SETTING_ON, readSetting, settingLook, settingRecords, settingSeen } from './change-settings.js';
import { PRESS_FIELDS, pressRecords, pressSeen } from './press-look.js';
import { STEP_KINDS } from './steps/index.js';

/** The reasons the write-off form offers, word for word. */
export const WRITEOFF_REASONS = ['Damaged or defective inventory', 'Lost or missing inventory', 'Destroyed inventory', 'Obsolete edition or title', 'Slow-moving inventory'];
const S = { type: 'STRING' };
const N = { type: 'NUMBER' };
const WHOLE = { type: 'INTEGER' };
const DAY = { type: 'STRING', description: 'YYYY-MM-DD' };

const whole = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const copiesOf = (n) => `${n} ${n === 1 ? 'copy' : 'copies'}`;
const own = (map, id) => Object.hasOwn(map || {}, String(id ?? ''));
/** Who an invoice is for, in words the AI may read: a bookshop by its name, a reader never by theirs. */
export const billedTo = (inv, person = 'a person') => {
  if (isWebsiteInvoice(inv)) return inv.storeName && inv.storeName !== inv.storeContact ? inv.storeName : 'a bookshop';
  return inv.billTo === 'person' ? person : inv.storeName;
};
const KEPT = 'Changed since this card was made. Ask again for a fresh one.';

// ── FINDING A RECORD ─────────────────────────────────────────────────────────

/** What a record's own fields come to, so a card can tell when one has moved on since. */
const FIELDS = {
  sale: ['qty', 'price', 'date', 'chan', 'num', 'notes', 'voided', 'artistPending', 'artistSettlementId'],
  shop_entry: ['type', 'qty', 'rate', 'date', 'amountDue', 'status', 'notes', 'voided', 'invoiceId'],
  invoice: ['num', 'status', 'total', 'dueDate', 'notes', 'taxRate', 'discount', 'discountRate', 'updatedAt'],
  author_payment: ['amount', 'date', 'method', 'notes', 'voided'],
  cost: ['desc', 'cat', 'amount', 'date', 'trip', 'bankLine', 'received'],
  subscription: ['desc', 'cat', 'amount', 'currency', 'frequency', 'startDate', 'endDate', 'paused', 'rateChanges'],
  fair: ['name', 'destination', 'startDate', 'endDate'],
  ...BANK_FIELDS, ...SETTING_FIELDS, ...PRESS_FIELDS,
};
export const mark = (kind, rec) => JSON.stringify((FIELDS[kind] || []).map((f) => rec?.[f] ?? null));

const saleKey = (h) => String(h.sheetsId || h.num);
/** Every record of one kind, as `{ id, bookId, rec }`. The id is what the AI names it by. */
export function recordsOf(kind, ctx) {
  const { states = {}, taxCenter = {} } = ctx;
  if (kind === 'bank_line') return bankRecords(ctx);
  if (kind === 'receipt') return receiptRecords(ctx);
  if (kind === 'setting' || kind === 'sorting_rule') return settingRecords(kind, ctx);
  if (PRESS_FIELDS[kind]) return pressRecords(kind, ctx);
  const inBooks = (list, of) => Object.entries(states).flatMap(([bookId, s]) => (s?.[list] || []).filter(Boolean).map((rec) => ({ id: `${kind}:${bookId}:${of(rec)}`, bookId, rec })));
  if (kind === 'sale') return inBooks('hist', saleKey).filter((r) => !r.rec.consignmentLink);
  if (kind === 'shop_entry') return inBooks('ledger', (r) => r.id);
  if (kind === 'invoice') return inBooks('invoices', (r) => r.id);
  if (kind === 'author_payment') return inBooks('artistPayouts', (r) => r.id);
  if (kind === 'cost') return [...(taxCenter.businessExpenses || []).filter(Boolean).map((rec) => ({ id: `cost::${rec.id}`, bookId: '', rec })), ...inBooks('expenses', (r) => r.id)];
  if (kind === 'subscription') return (taxCenter.recurring || []).filter(Boolean).map((rec) => ({ id: `subscription::${rec.id}`, bookId: '', rec }));
  if (kind === 'fair') return (taxCenter.trips || []).filter(Boolean).map((rec) => ({ id: `fair::${rec.id}`, bookId: '', rec }));
  return [];
}
/** The record an id names, or null. Two that share a key are never guessed between. */
export function findRecord(id, ctx) {
  const kind = String(id || '').split(':')[0];
  const hits = recordsOf(kind, ctx).filter((r) => r.id === String(id));
  return hits.length === 1 ? { kind, ...hits[0] } : null;
}

const MOVES = { Shipment: 'sent to the shop', Sale: 'sold by the shop', Return: 'returned by the shop', 'Inventory Disposal': 'written off' };
/** One found record in the words the AI may see. A person's name on a bill never leaves the app. */
function shown(kind, { id, bookId, rec }, ctx) {
  const book = ctx.books?.[bookId]?.title;
  const cancelled = rec.voided ? { cancelled: true } : {};
  const cur = bookId ? getBookCurrencyCode(ctx.books[bookId] || {}) : '';
  if (BANK_FIELDS[kind]) return bankSeen(kind, id, rec);
  if (SETTING_FIELDS[kind]) return settingSeen(kind, id, rec);
  if (PRESS_FIELDS[kind]) return pressSeen(kind, id, rec, ctx, bookId);
  switch (kind) {
    case 'sale': return { id, book, date: rec.date, copies: rec.qty, each: rec.price, currency: cur, channel: rec.chan, order: rec.num, ...(rec.gratuity ? { gift: true } : {}), ...(rec.webOrderId ? { fromWebsite: true } : {}), ...cancelled };
    case 'shop_entry': return { id, book, shop: rec.storeName, ...(rec.storeId ? { shopId: rec.storeId } : {}), what: MOVES[rec.type] || rec.type, date: rec.date, copies: rec.qty, ...(rec.type === 'Sale' ? { owedToYou: rec.amountDue, currency: cur, paid: rec.status === 'paid', shopKeepsPercent: rec.rate, ...(rec.invoiceNum ? { invoice: rec.invoiceNum } : {}) } : {}), ...cancelled };
    case 'invoice': return { id, book, number: rec.num, for: billedTo(rec), ...(isWebsiteInvoice(rec) ? { orderedOnWebsite: true } : {}), status: rec.status, date: rec.date, due: rec.dueDate, total: rec.total, currency: rec.currencyCode || cur, taxPercent: rec.taxRate || 0, discount: rec.discount || 0, lines: (rec.items || []).slice(0, 12).map((i) => ({ what: text(i.description, 90), copies: i.qty, each: roundCents(i.unitPrice || 0) })) };
    case 'author_payment': return { id, book, date: rec.date, amount: rec.amount, currency: cur, method: words(rec.method, 40), ...(rec.settlement ? { settledEverything: true } : {}), ...cancelled };
    case 'cost': return { id, ...(book ? { book } : {}), date: rec.date, what: words(rec.desc, 90), amount: rec.origAmount ?? rec.amount, currency: rec.origCurrency || rec.currency || cur, category: rec.cat, ...(rec.trip ? { fair: rec.trip } : {}) };
    case 'subscription': return { id, what: rec.desc, amountNow: amountOnDate(rec, ctx.today), currency: rec.currency || 'CAD', every: rec.frequency || 'monthly', from: rec.startDate, ...(rec.endDate ? { until: rec.endDate } : {}), paused: !!rec.paused, ...(rec.rateChanges?.length ? { priceChanges: rec.rateChanges.map((r) => ({ from: r.effectiveFrom, amount: r.amount })) } : {}) };
    default: return { id, name: rec.name, place: rec.destination, from: rec.startDate, to: rec.endDate };
  }
}

const KINDS = ['sale', 'shop_entry', 'invoice', 'author_payment', 'author_balance', 'cost', 'subscription', 'fair', 'bank_line', 'receipt', 'setting', 'sorting_rule', ...Object.keys(PRESS_FIELDS)];
export const lookUpTool = {
  name: 'lookUpRecords',
  description:
    'Finds single records with the id that changeRecords, sortBank, changeSettings and prepareButton need: sale (sold or given away by the publisher; order is its number), shop_entry (copies sent to, sold by or returned from a consignment shop, and copies written off), invoice, author_payment (what an author was paid), author_balance (royalties each author is owed, costs to pay them back and what they owe, worked out by the app), cost, subscription (a cost that repeats), fair, bank_line (one line of the bank or card statement, and where it stands: waiting for an answer, maybe matched, done or set aside), receipt (an emailed receipt waiting to be filed), setting (what is set in this app: invoices, reminders, letterhead, shipping companies, look), sorting_rule (what files costs and bank lines by itself), newsletter (drafts and what went out), label (postage bought, and whether its money was asked back), author_entry (a sale or cost an author sent in, waiting to be added or turned down), order_to_ship (orders still waiting for a postage label), ' + Object.values(STEP_KINDS).map((k) => k.about).join(', ') + '. Cancelled ones are included and marked. Newest first.',
  parameters: {
    type: 'OBJECT',
    required: ['kind'],
    properties: {
      kind: { type: 'STRING', enum: KINDS },
      bookId: S,
      shop: { ...S, description: "The shop's name" },
      find: { ...S, description: 'Words, an order or invoice number, or an amount to look for' },
      from: DAY,
      to: DAY,
      waiting: { type: 'BOOLEAN', description: 'bank_line: true for only the lines that still need an answer' },
    },
  },
};

const LIMIT = 25;
/** @returns {Record<string, any>} */
export function lookUpRecords(args = {}, ctx) {
  const { kind } = args;
  if (!KINDS.includes(kind)) return { error: 'There is no such kind of record.' };
  if (args.bookId && !own(ctx.books, args.bookId)) return { error: 'There is no such book.' };
  if (kind === 'author_balance') {
    const rows = Object.keys(ctx.books || {}).filter((id) => !args.bookId || id === args.bookId).flatMap((bookId) => {
      const stats = own(ctx.states, bookId) && calcArtistEarnings(ctx.books[bookId], ctx.states[bookId]);
      const plan = stats && planArtistSettlement(ctx.books[bookId], ctx.states[bookId]);
      return stats ? [{ bookId, book: ctx.books[bookId].title, author: ctx.books[bookId].author, royaltiesOwed: stats.owedToArtist, ...(plan?.balance?.expensesOwed > 0 ? { costsToPayBack: plan.balance.expensesOwed } : {}), authorOwesYou: stats.owedByArtist, paidSoFar: stats.totalPaidToArtist, currency: getBookCurrencyCode(ctx.books[bookId]) }] : [];
    });
    return { found: rows.length, records: rows };
  }
  if (kind === 'bank_line' && !ctx.bank) return { error: 'The bank lines are not here: no bank or card is connected on this device yet, or they are still opening.' };
  const when = (rec) => String(rec.date || rec.startDate || '');
  const all = recordsOf(kind, ctx)
    .filter((r) => !args.bookId || r.bookId === args.bookId)
    .filter((r) => !args.shop || key(r.rec.storeName).includes(key(args.shop)))
    .filter((r) => (!args.from || when(r.rec) >= args.from) && (!args.to || when(r.rec) <= args.to))
    .filter((r) => !args.waiting || kind !== 'bank_line' || ['waiting', 'maybe'].includes(r.rec.place))
    .map((r) => ({ at: when(r.rec), row: shown(kind, r, ctx), also: r.rec.hidden || '' }));
  const need = key(args.find).split(' ').filter(Boolean);
  const holds = ({ row, also }) => {
    const { id: _id, ...rest } = row;
    const raw = JSON.stringify(rest).toLowerCase();
    const hay = key(Object.values(rest).map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)).join(' ').slice(0, 2000));
    return need.filter((w) => raw.includes(w) || hay.includes(w) || key(also).includes(w)).length;
  };
  const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  const hits = (need.length ? all.filter((r) => holds(r) === need.length) : all).sort(newest);
  if (!hits.length && need.length) return nothingFound(kind, need.length > 2 ? all.filter((r) => holds(r) === need.length - 1).sort(newest) : []);
  const few = kind === 'bank_line' && hits.length <= 5;
  const notes = [
    hits.length > LIMIT ? `Only the newest ${LIMIT} are listed.` : '',
    // Asked about a cost by name, the AI read the statement, didn't see it there and said it doesn't exist.
    kind === 'bank_line' && !need.length ? 'These are only lines of the statement. A charge or cost the owner named is most likely in the books already: look it up as cost before you say it was not found.' : '',
  ].filter(Boolean);
  return { found: hits.length, records: hits.slice(0, LIMIT).map((h) => (few ? { ...h.row, ...couldBe(h.row.id, ctx) } : h.row)), ...(notes.length ? { note: notes.join(' ') } : {}) };
}

/** The kinds a cost can sit under. The owner calls all of them a cost, a charge or a deposit. */
const COST_KINDS = ['cost', 'waiting_cost', 'subscription', 'bank_line', 'receipt'];
/** What to answer when no record holds every word: those that miss one word only, and where else a cost can be. */
function nothingFound(kind, near) {
  const others = COST_KINDS.includes(kind) ? COST_KINDS.filter((k) => k !== kind).join(', ') : '';
  const note = [
    near.length ? 'No record holds every word. Those under close miss one word: use one only when it is plainly what the owner means, and ask when it could be another.' : '',
    others && !near.length ? `Nothing here. The same cost can also be under ${others}: look there before you say it was not found.` : '',
  ].filter(Boolean).join(' ');
  return { found: 0, records: [], ...(near.length ? { close: near.slice(0, 5).map((h) => h.row) } : {}), ...(note ? { note } : {}) };
}

// ── WHAT CAN BE CHANGED ──────────────────────────────────────────────────────

export const CHANGES = [
  'cancel', 'bring_back', 'correct', 'shop_paid', 'invoice_paid', 'bill_shop', 'new_invoice', 'change_invoice', 'write_off', 'to_author', 'from_author',
  'author_paid', 'settle_author', 'undo_author_payment', 'remove_cost', 'new_subscription', 'change_subscription', 'pause_subscription', 'resume_subscription',
  'stop_subscription', 'change_fair', 'remove_fair', 'remove_shop',
];
const EVERY = RECURRING_FREQUENCIES.map((f) => f.id);
export const changesTool = {
  name: 'changeRecords',
  description:
    "Puts right a record that is already there, or does one of the money jobs around shops, invoices, authors and subscriptions. Find the record first with lookUpRecords and give its id. cancel or bring_back (a sale, gift or shop_entry recorded by mistake, or cancelled by mistake), correct (its copies, priceEach, date, channel, commission or notes: give only what changes), shop_paid (a shop paid for a sale it made: shop_entry id), invoice_paid (money already received for an invoice: id, and amount only when it differs), bill_shop (an invoice for everything a shop has sold and not been billed: bookId, shop), new_invoice (any other invoice: bookId, shop or billTo, lines), change_invoice (dueDate, notes, discountPercent, taxPercent or lines), write_off (copies damaged, lost or destroyed: bookId, copies, reason), to_author and from_author (copies handed to the author or given back: bookId, copies), author_paid (money the owner already paid an author: bookId, amount), settle_author (everything between the owner and an author squared up in one go: bookId), undo_author_payment (a payment recorded by mistake: id), remove_cost (id), new_subscription (what, amount, every), change_subscription (id with amount and the date the new price starts, or what, category, every, endDate), pause_subscription, resume_subscription, stop_subscription (id), change_fair (id with name, place, date, endDate), remove_fair (id), remove_shop (bookId, shop). Put everything asked in one message in one call. It shows a card for the owner's yes. It only writes in the books: it never moves money, sends anything or changes a website order.",
  parameters: {
    type: 'OBJECT',
    required: ['changes'],
    properties: {
      changes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['do'],
          properties: {
            do: { type: 'STRING', enum: CHANGES },
            id: { ...S, description: 'From lookUpRecords' },
            bookId: S,
            shop: { ...S, description: "The shop's name" },
            copies: WHOLE,
            priceEach: { ...N, description: 'correct: what one copy sold for' },
            amount: { ...N, description: 'What was paid, or what a subscription costs' },
            currency: { ...S, description: 'Three letters, only when the owner said one' },
            date: { ...DAY, description: 'The day it happened. change_subscription: when the new price starts. change_fair: its first day' },
            endDate: DAY,
            dueDate: DAY,
            channel: { type: 'STRING', enum: SALE_CHANNELS.filter((c) => c !== 'Website') },
            commission: { ...N, description: 'correct: the percent the shop keeps' },
            notes: S,
            method: { ...S, description: 'How it was paid: Cash, Card, e-Transfer, Cheque, PayPal, Bank transfer or Other' },
            reason: { type: 'STRING', enum: WRITEOFF_REASONS },
            evidence: { ...S, description: 'write_off: what shows it, such as photos or a count, only when the owner said' },
            billTo: { ...S, description: "new_invoice: a person's or business's name, when it is not one of the shops" },
            discountPercent: N,
            taxPercent: N,
            lines: { type: 'ARRAY', description: 'new_invoice, change_invoice: every line that is not a shop sale', items: { type: 'OBJECT', required: ['what', 'copies', 'priceEach'], properties: { what: S, copies: N, priceEach: N } } },
            what: { ...S, description: "A subscription's name" },
            category: { ...S, description: 'An expense category' },
            every: { type: 'STRING', enum: EVERY },
            name: { ...S, description: "change_fair: the fair's new name" },
            place: S,
          },
        },
      },
      replaces: { type: 'BOOLEAN', description: 'true when the owner is correcting the card you just made and has not answered yet. Send every change again, with the correction' },
    },
  },
};

/** Every change there is, over the three tools that prepare them. */
const EVERYTHING = [...CHANGES, ...BANK_CHANGES, ...SETTING_CHANGES];
const ON = {
  ...BANK_ON, ...SETTING_ON,
  cancel: ['sale', 'shop_entry'], bring_back: ['sale', 'shop_entry'], correct: ['sale', 'shop_entry'], shop_paid: ['shop_entry'], invoice_paid: ['invoice'], change_invoice: ['invoice'],
  undo_author_payment: ['author_payment'], remove_cost: ['cost'], change_subscription: ['subscription'], pause_subscription: ['subscription'], resume_subscription: ['subscription'],
  stop_subscription: ['subscription'], change_fair: ['fair'], remove_fair: ['fair'],
};
const lineOf = (l) => ({ what: words(l?.what, 160), copies: Number(l?.copies) || 0, priceEach: given(l?.priceEach) ? roundCents(Number(l.priceEach)) : -1 });

/** What the AI said, as a change the app can check: `{ entry }` or `{ reason }`. */
export function readChange(raw, ctx) {
  const act = raw?.do;
  if (!EVERYTHING.includes(act)) return { reason: `“${text(act, 30)}” is not something that can be changed here.` };
  const e = { type: 'change', do: act, include: true, date: day(raw.date) || ctx.today };
  let rec = null;
  if (ON[act]) {
    const found = findRecord(raw.id, ctx);
    if (!found && ON[act].includes('bank_line') && !ctx.bank) return { reason: OPENING };
    if (!found) return { reason: raw.id ? 'That record was not found. Look it up again with lookUpRecords.' : 'Which record is it? Look it up with lookUpRecords first.' };
    if (!ON[act].includes(found.kind)) return { reason: 'That can not be done with that kind of record.' };
    Object.assign(e, { on: found.kind, id: found.id, bookId: found.bookId, mark: mark(found.kind, found.rec) });
    rec = found.rec;
  } else if (act !== 'new_subscription' && act !== 'add_rule') {
    if (!own(ctx.books, raw.bookId)) return { reason: 'Which book is it?' };
    e.bookId = String(raw.bookId);
  }
  if (BANK_CHANGES.includes(act)) return readBank(e, raw, ctx, rec);
  if (SETTING_CHANGES.includes(act)) return readSetting(e, raw, ctx, rec);
  const shopNeeded = ['bill_shop', 'remove_shop'].includes(act) || (act === 'new_invoice' && !raw.billTo);
  if (shopNeeded) {
    const shop = shopInBook(ctx.states[e.bookId]?.stores, raw.shop);
    if (!shop) return { reason: raw.shop ? `${ctx.books[e.bookId].title} has no shop called ${words(raw.shop, 60)}.` : 'Which shop is it?' };
    Object.assign(e, { storeId: shop.id, shopName: shop.name });
  }
  const put = (k, v) => { if (v !== undefined && v !== null && v !== '') e[k] = v; };
  if (act === 'correct') {
    if (raw.copies !== undefined) { if (!whole(raw.copies)) return { reason: 'How many copies should it be?' }; e.qty = Number(raw.copies); }
    if (raw.priceEach !== undefined) { if (!money(raw.priceEach)) return { reason: 'What did one copy sell for?' }; e.price = money(raw.priceEach); }
    if (raw.commission !== undefined) { if (!(Number(raw.commission) >= 0 && Number(raw.commission) < 100)) return { reason: 'A commission is between 0 and 99 percent.' }; e.rate = Number(raw.commission); }
    put('day', day(raw.date));
    if (SALE_CHANNELS.includes(raw.channel) && raw.channel !== 'Website') e.channel = raw.channel;
    if (raw.notes !== undefined) e.notes = words(raw.notes, 300);
  }
  if (['invoice_paid', 'author_paid', 'shop_paid'].includes(act)) {
    put('amount', money(raw.amount));
    put('method', words(raw.method, 40));
    const code = raw.currency ? normalizeCurrencyCode(text(raw.currency, 6), '') : '';
    if (raw.currency && !/^[A-Z]{3}$/.test(code)) return { reason: `“${text(raw.currency, 6)}” is not a currency.` };
    put('currency', code);
    if (act === 'author_paid') { if (!e.amount) return { reason: 'How much was the author paid?' }; put('notes', words(raw.notes, 200)); }
  }
  if (act === 'settle_author') put('method', words(raw.method, 40));
  if (act === 'write_off' || act === 'to_author' || act === 'from_author') {
    if (!whole(raw.copies)) return { reason: 'How many copies?' };
    e.qty = Number(raw.copies);
    put('notes', words(raw.notes, 200));
    if (act === 'write_off') {
      if (!WRITEOFF_REASONS.includes(raw.reason)) return { reason: `Why are they written off? One of: ${WRITEOFF_REASONS.join('; ')}.` };
      e.reason = raw.reason;
      e.evidence = words(raw.evidence, 200) || 'Told to the assistant by the owner';
    }
  }
  if (act === 'new_invoice' || act === 'change_invoice') {
    for (const [from, to] of [['discountPercent', 'discount'], ['taxPercent', 'tax']]) {
      if (raw[from] === undefined) continue;
      if (!(Number(raw[from]) >= 0 && Number(raw[from]) <= 100)) return { reason: 'A percentage is between 0 and 100.' };
      e[to] = clampPercent(raw[from]);
    }
    put('due', day(raw.dueDate));
    if (raw.notes !== undefined) e.notes = words(raw.notes, 400);
    if (raw.lines !== undefined || act === 'new_invoice') {
      const lines = (Array.isArray(raw.lines) ? raw.lines : []).slice(0, 40).map(lineOf);
      if (act === 'new_invoice' && !lines.length) return { reason: 'What is on the invoice? Give each line with its copies and price.' };
      if (lines.some((l) => !l.what || !(l.copies > 0) || l.priceEach < 0)) return { reason: 'Every line needs words, how many, and a price for one.' };
      e.lines = lines;
    }
    if (raw.billTo && act === 'new_invoice' && !e.storeId) e.recipient = words(raw.billTo, 80);
    if (act === 'new_invoice' && !e.storeId && !e.recipient) return { reason: 'Who is the invoice for?' };
  }
  if (act === 'bill_shop' || act === 'new_invoice') Object.assign(e, { date: ctx.today, due: day(raw.dueDate) || addDays(ctx.today, 30) });
  if (act === 'new_subscription' || act === 'change_subscription') {
    put('what', words(raw.what, 80));
    put('amount', money(raw.amount));
    const cat = (ctx.categories || []).find((c) => key(c) === key(raw.category));
    if (raw.category && !cat) return { reason: `There is no category called ${words(raw.category, 40)}.` };
    put('category', cat);
    if (EVERY.includes(raw.every)) e.every = raw.every;
    put('end', day(raw.endDate));
    if (act === 'new_subscription') {
      if (!e.what) return { reason: 'What is the subscription for?' };
      if (!e.amount) return { reason: 'What does it cost each time?' };
      const code = normalizeCurrencyCode(text(raw.currency, 6), ctx.baseCurrency || 'CAD');
      if (!/^[A-Z]{3}$/.test(code)) return { reason: `“${text(raw.currency, 6)}” is not a currency.` };
      Object.assign(e, { asked: ctx.today, currency: code, category: e.category || ctx.categorize?.(e.what) || 'Software & Subscriptions', every: e.every || 'monthly' });
    }
  }
  if (act === 'change_fair') {
    put('name', words(raw.name, 80));
    put('place', words(raw.place, 60));
    put('start', day(raw.date));
    put('end', day(raw.endDate));
  }
  return { entry: e };
}

// ── READ AGAINST THE BOOKS ───────────────────────────────────────────────────

/** Why a sale can't be touched here, or "". */
function saleHeld(h) {
  if (h.webOrderId) return 'That sale follows the website. A refund there changes it here by itself.';
  if (h.artistSettlementId) return 'That sale is part of a settlement with the author. Undo the settlement first.';
  if (h.artistPending) return 'The author still holds the money for that sale. Settle that first.';
  return '';
}
const copiesHere = (s) => Number(s?.stock) || 0;

const LOOK = {
  ...bankLook, ...settingLook,
  cancel(e, { s, book, rec }) {
    if (rec.voided) return STOP('That one is cancelled already.');
    if (e.on === 'sale') {
      const held = saleHeld(rec);
      if (held) return STOP(held);
      const back = Number(rec.stockTaken ?? rec.qty) || 0;
      return { line: { title: rec.gratuity ? `Cancel the gift of ${copiesOf(rec.qty)} of ${book.title}` : `Cancel the sale of ${copiesOf(rec.qty)} of ${book.title}`, sub: [rec.num, rec.chan, shortDay(rec.date)].filter(Boolean).join(' · '), was: copiesHere(s), now: copiesHere(s) + back, ...(rec.gratuity ? {} : { money: -roundCents(rec.qty * rec.price), cur: book.currency }) }, notes: rec.gratuity ? [] : ['Money you were paid is not sent back by this.'] };
    }
    if (rec.type === 'Sale' && rec.status === 'paid') return STOP('The shop has paid for that sale. It is put right on the shop’s own page.');
    if (rec.type === 'Sale' && liveInvoice(s, rec)) return STOP(`That sale is on invoice ${rec.invoiceNum}. Take it off the invoice first.`);
    if (rec.type === 'Inventory Disposal') return STOP('Copies written off are also in the Tax Centre. Undo it from the record, or change it there.');
    const st = (s.stores || []).find((x) => x.id === rec.storeId);
    if (rec.type === 'Shipment' && st && (Number(st.outstanding) || 0) < rec.qty) return STOP(`${rec.storeName} has only ${copiesOf(Number(st.outstanding) || 0)} left, so copies it has sold or returned since would be left hanging.`);
    const here = rec.type === 'Shipment' ? rec.qty : rec.type === 'Return' && rec.status === 'restocked' ? -rec.qty : 0;
    if (copiesHere(s) + here < 0) return STOP('Those copies have left your shelf since.');
    return { line: { title: `Cancel ${copiesOf(rec.qty)} of ${book.title} ${MOVES[rec.type] || ''}`.trim(), sub: [rec.storeName, shortDay(rec.date)].join(' · '), ...(here ? { was: copiesHere(s), now: copiesHere(s) + here } : {}), ...(rec.type === 'Sale' ? { money: -roundCents(rec.amountDue || 0), cur: book.currency } : {}) } };
  },
  bring_back(e, { s, book, rec }) {
    if (!rec.voided) return STOP('That one is not cancelled.');
    if (e.on === 'sale' && (rec.webOrderId || rec.artistSettlementId)) return STOP(saleHeld(rec));
    const st = (s.stores || []).find((x) => x.id === rec.storeId);
    if (e.on === 'shop_entry' && !st) return STOP('That shop is no longer on this book’s list.');
    if (e.on === 'shop_entry' && rec.type === 'Inventory Disposal') return STOP('Write the copies off again instead.');
    const takes = e.on === 'sale' || rec.type === 'Shipment' ? rec.qty : rec.type === 'Return' && rec.status === 'restocked' ? -rec.qty : 0;
    if (takes > copiesHere(s)) return STOP(`Only ${copiesOf(copiesHere(s))} of ${book.title} here.`);
    if (e.on === 'shop_entry' && rec.type !== 'Shipment' && (Number(st.outstanding) || 0) < rec.qty) return STOP(`${rec.storeName} has only ${copiesOf(Number(st.outstanding) || 0)} left.`);
    return { line: { title: `Bring back ${copiesOf(rec.qty)} of ${book.title}`, sub: [e.on === 'sale' ? `${rec.num}, ${rec.gratuity ? 'gift' : 'sale'}` : `${rec.storeName}, ${MOVES[rec.type] || rec.type}`, shortDay(rec.date)].join(' · '), ...(takes ? { was: copiesHere(s), now: copiesHere(s) - takes } : {}) } };
  },
  correct(e, { s, book, rec }) {
    if (rec.voided) return STOP('That one is cancelled. Bring it back first.');
    const f = (n) => fmt(n, book.currency);
    const moves = [];
    let here = 0;
    if (e.on === 'sale') {
      if (rec.artistSettlementId || rec.artistPending) return STOP(saleHeld(rec));
      if (rec.webOrderId && (e.qty || e.channel)) return STOP('The copies and channel of a website sale follow the website.');
      if (rec.gratuity && e.price) return STOP('A gift has no price.');
      if (e.rate !== undefined) return STOP('Only a shop’s sale has a commission.');
      const code = getBookCurrencyCode(book);
      if ((e.price || e.qty) && rec.payment && normalizeCurrencyCode(rec.payment.currency, code) !== code) return STOP(`That sale was paid in ${rec.payment.currency}, so its price is changed in History, where the rate can be checked.`);
      const qty = e.qty || rec.qty;
      here = -(qty - rec.qty);
      moves.push(change('Copies', rec.qty, qty), change('Price', f(rec.price), f(e.price || rec.price)), change('Where', rec.chan, e.channel || rec.chan));
    } else {
      if (rec.type === 'Inventory Disposal') return STOP('Copies written off are changed in the Tax Centre.');
      if (e.channel) return STOP('Only your own sales have a channel.');
      if (rec.type !== 'Sale' && (e.price || e.rate !== undefined)) return STOP('Only a sale has a price or a commission.');
      if (rec.type === 'Sale' && rec.status === 'paid' && (e.qty || e.price || e.rate !== undefined)) return STOP('The shop has paid for that sale, so its amount stays.');
      if (rec.sale && (e.price || e.qty || e.rate !== undefined)) return STOP('That sale was made in the shop’s own currency, so its amount is changed on the shop’s page.');
      if (rec.type === 'Sale' && !(rec.amountDue > 0) && rec.rate < 100 && !e.price) return STOP('That sale was recorded without a price. Give its price too.');
      const st = (s.stores || []).find((x) => x.id === rec.storeId);
      const qty = e.qty || rec.qty;
      const more = qty - rec.qty;
      const left = Number(st?.outstanding) || 0;
      if (rec.type === 'Shipment') { here = -more; if (left + more < 0) return STOP(`${rec.storeName} has only ${copiesOf(left)} left.`); }
      if (rec.type !== 'Shipment' && more > left) return STOP(`${rec.storeName} has only ${copiesOf(left)} left.`);
      if (rec.type === 'Return' && rec.status === 'restocked') here = more;
      moves.push(change('Copies', rec.qty, qty), e.rate === undefined ? '' : change('Shop keeps', `${rec.rate}%`, `${e.rate}%`));
      if (e.price) moves.push(`Price each to ${f(e.price)}`);
    }
    moves.push(change('Date', shortDay(rec.date), shortDay(e.day || rec.date)), e.notes === undefined || e.notes === (rec.notes || '') ? '' : `Note: ${e.notes || 'none'}`);
    const said = moves.filter(Boolean);
    if (!said.length) return STOP('It says that already.');
    if (copiesHere(s) + here < 0) return STOP(`Only ${copiesOf(copiesHere(s))} of ${book.title} here.`);
    const billed = e.on === 'shop_entry' && rec.type === 'Sale' && (e.qty || e.price || e.rate !== undefined) && liveInvoice(s, rec);
    return { line: { title: `${book.title}, ${e.on === 'sale' ? `${rec.gratuity ? 'gift' : 'sale'} ${rec.num}` : `${rec.storeName}, ${MOVES[rec.type]}`}`, sub: said.join(' · '), ...(here ? { was: copiesHere(s), now: copiesHere(s) + here } : {}) }, notes: billed ? [`It is on invoice ${rec.invoiceNum}, which keeps its old amount.`] : [] };
  },
  shop_paid(e, { s, book, rec }) {
    if (rec.type !== 'Sale' || rec.voided) return STOP('Only a sale the shop made can be paid for.');
    if (rec.status === 'paid') return STOP('That sale is marked paid already.');
    if (liveInvoice(s, rec)) return STOP(`That sale is on invoice ${rec.invoiceNum}. Mark the invoice paid instead.`);
    const code = getBookCurrencyCode(book);
    const due = expectedConsignmentPayment(rec, code);
    if ((e.currency && e.currency !== code) || due.currency !== code) return STOP(`That was paid in another currency, so it is recorded on the shop’s page, where the rate can be checked.`);
    const got = e.amount || due.amount;
    return { line: { title: `${rec.storeName} paid for ${copiesOf(rec.qty)} of ${book.title}`, sub: ['Sale', shortDay(rec.date), 'paid', shortDay(e.date)].join(' '), money: got, cur: book.currency }, notes: got === due.amount ? [] : [`${fmt(due.amount, book.currency)} was owed. It counts as paid in full.`] };
  },
  invoice_paid(e, { book, rec }) {
    if (rec.status === 'paid') return STOP(`${rec.num} is marked paid already.`);
    if (rec.status === 'cancelled') return STOP(`${rec.num} is cancelled.`);
    const code = normalizeCurrencyCode(rec.currencyCode, getBookCurrencyCode(book));
    if (code !== getBookCurrencyCode(book) || (e.currency && e.currency !== code)) return STOP(`${rec.num} was paid in another currency, so it is recorded on the invoice, where the rate can be checked.`);
    const got = e.amount || roundCents(rec.total || 0);
    return { line: { title: `${rec.num} was paid`, sub: [billedTo(rec, ''), e.method, shortDay(e.date)].filter(Boolean).join(' · '), money: got, cur: book.currency }, notes: [...(got === roundCents(rec.total || 0) ? [] : [`The invoice is for ${fmt(rec.total, book.currency)}. It counts as paid in full.`]), ...(rec.stripe?.url ? ['Its card payment link is switched off, so it can’t be paid twice.'] : []), ...(isWebsiteInvoice(rec) ? ['The website still counts this order as owed until you mark it paid there too.'] : [])] };
  },
  bill_shop(e, { s, book }) {
    const shop = unbilledSales(s).find((r) => r.storeId === e.storeId);
    if (!shop) return STOP(`${e.shopName} has no sales of ${book.title} left to bill.`);
    return { seen: shop.amount, line: { title: `Invoice for ${e.shopName}`, sub: [`${copiesOf(shop.qty)} of ${book.title}`, shop.rows.length > 1 ? `${shop.rows.length} sales` : '', `due ${shortDay(e.due)}`].filter(Boolean).join(' · '), money: shop.amount, cur: book.currency }, notes: ['It is made here and not sent.'] };
  },
  new_invoice(e, { book }) {
    const t = invoiceTotals(e);
    if (!(t.total > 0)) return STOP('The invoice comes to nothing.');
    return { line: { title: e.storeId ? `Invoice for ${e.shopName}` : 'New invoice', sub: [e.lines.map((l) => `${l.copies} × ${l.what}`).join(', '), t.discount ? `${e.discount}% off` : '', t.tax ? `${e.tax}% tax` : '', `due ${shortDay(e.due)}`].filter(Boolean).join(' · '), money: t.total, cur: book.currency }, notes: ['It is made here and not sent.'] };
  },
  change_invoice(e, { book, rec }) {
    if (rec.status === 'paid' || rec.status === 'cancelled') return STOP(`${rec.num} is ${rec.status}, so it stays as it is.`);
    const next = invoiceAfter(rec, e);
    if (!(next.total > 0)) return STOP('The invoice would come to nothing.');
    const cur = rec.currency || book.currency;
    const said = [
      e.due ? change('Due', shortDay(rec.dueDate), shortDay(e.due)) : '', e.lines ? `Lines: ${e.lines.map((l) => `${l.copies} × ${l.what}`).join(', ') || 'only the shop sales'}` : '',
      e.discount === undefined ? '' : `Discount ${e.discount}%`, e.tax === undefined ? '' : change('Tax', `${rec.taxRate || 0}%`, `${e.tax}%`), change('Total', fmt(rec.total, cur), fmt(next.total, cur)),
      e.notes === undefined || e.notes === (rec.notes || '') ? '' : `Note: ${e.notes || 'none'}`,
    ].filter(Boolean);
    if (!said.length) return STOP('It says that already.');
    return { line: { title: `Invoice ${rec.num}`, sub: said.join(' · ') }, notes: [...(rec.status === 'sent' ? ['A copy you sent before still shows the old details.'] : []), ...(isWebsiteInvoice(rec) && next.total !== rec.total ? [`The bookshop agreed to ${fmt(rec.total, cur)} on the website, and the order there keeps that total.`] : [])] };
  },
  write_off(e, { s, book }) {
    const mine = deriveStockBreakdown(s, book).publisherOnHand;
    if (e.qty > mine) return STOP(`You hold ${copiesOf(mine)} of ${book.title}.`);
    return { line: { title: `Write off ${copiesOf(e.qty)} of ${book.title}`, sub: [e.reason, shortDay(e.date)].join(' · '), was: copiesHere(s), now: copiesHere(s) - e.qty }, notes: ['What they cost to make goes in the Tax Centre. No money moves.', ...(e.evidence.startsWith('Told to') ? ['Keep a photo or a count with your papers.'] : [])] };
  },
  to_author: (e, at) => handOver(e, at, true),
  from_author: (e, at) => handOver(e, at, false),
  author_paid(e, { s, book }) {
    const stats = calcArtistEarnings(book, s);
    if (!stats) return STOP(`${book.title} has no share set for its author yet.`);
    const code = getBookCurrencyCode(book);
    if (e.currency && e.currency !== code) return STOP(`${book.title} is counted in ${code}. A payment in ${e.currency} is recorded on the book’s page, where the rate can be checked.`);
    const left = roundCents(stats.owedToArtist - e.amount);
    return { line: { title: `Paid ${book.author || 'the author'} for ${book.title}`, sub: [e.method, shortDay(e.date), left > 0 ? `${fmt(left, book.currency)} still owed after` : left < 0 ? '' : 'nothing owed after'].filter(Boolean).join(' · '), money: -e.amount, cur: book.currency }, notes: [...(left < 0 ? [`That is ${fmt(-left, book.currency)} more than they are owed.`] : []), ...(stats.owedByArtist > 0 ? [`They also owe you ${fmt(stats.owedByArtist, book.currency)}, which this leaves as it is.`] : [])] };
  },
  settle_author(e, { s, book }) {
    const plan = planArtistSettlement(book, s);
    if (!plan) return STOP(`${book.title} has no share set for its author yet.`);
    if (plan.error) return STOP('An earlier settlement with this author needs a look first.');
    if (!plan.hasWork) return STOP(`Nothing is open between you and ${book.author || 'the author'}.`);
    const { direction, amount } = plan.balance;
    const cash = fmt(amount, book.currency);
    return { seen: plan.id, plan, line: { title: `Settle up with ${book.author || 'the author'} for ${book.title}`, sub: [direction === 'to-artist' ? `You paid them ${cash}` : direction === 'to-publisher' ? `They paid you ${cash}` : 'The two sides cancel out', e.method, shortDay(e.date)].filter(Boolean).join(' · '), ...(direction === 'to-artist' ? { money: -amount, cur: book.currency } : direction === 'to-publisher' ? { money: amount, cur: book.currency } : {}) }, notes: ['It clears everything owed either way. No money moves by itself.'] };
  },
  undo_author_payment(e, { s, book, rec }) {
    if (rec.voided) return STOP('That payment is undone already.');
    if (rec.sourceNum !== undefined) return STOP(`That payment belongs to sale ${rec.sourceNum}. Change it on the book’s page.`);
    if (rec.settlement) return STOP('That payment settled everything between you. Undoing it has a button of its own: prepareButton, undo_settlement.');
    if ((s.artistPayouts || []).some((p) => !p.voided && p.settlement?.priorPayoutIds?.includes(rec.id))) return STOP('A later settlement with the author counted that payment, so that comes off first, on the book’s page.');
    return { line: { title: `Take out a payment to ${book.author || 'the author'}`, sub: [book.title, words(rec.method, 40), shortDay(rec.date)].filter(Boolean).join(' · '), money: roundCents(rec.amount || 0), cur: book.currency }, notes: ['It changes the records only. No money comes back by itself.'] };
  },
  remove_cost(e, { s, book, rec, bankData }) {
    if (e.bookId && (rec.received || expensesRepaidBySettlement(s?.artistPayouts).has(String(rec.id)))) return STOP('That cost was paid back in a settlement with the author. Undo that first.');
    if (rec.bankLine) return STOP('That cost is matched to a bank line. Take the match off in Bank check first.');
    if (rec.inventoryAdjustment || rec.gratuity) return STOP('That cost was made by the app for copies that left. Undo those copies instead.');
    const locked = lockedBankPeriodFor(rec, bankData);
    if (locked) return STOP(locked.reason);
    const files = [].concat(rec.receiptFiles || [], rec.receipt || []).filter(Boolean).length;
    return { line: { title: `Take out: ${rec.desc || 'a cost'}`, sub: [rec.cat, book?.title || rec.trip, shortDay(rec.date)].filter(Boolean).join(' · '), money: roundCents(rec.origAmount ?? rec.amount ?? 0), cur: getSym(rec.origCurrency || rec.currency || 'CAD') }, notes: [...(files ? ['Its receipt file is kept.'] : []), ...(rec.recurringId ? ['It came from a subscription, which carries on.'] : [])] };
  },
  new_subscription(e, { taxCenter }) {
    if ((taxCenter.recurring || []).some((r) => r && !r.paused && key(r.desc) === key(e.what))) return STOP(`${e.what} is one of your subscriptions already.`);
    if (e.end && e.end < e.date) return STOP('It ends before it starts.');
    return { line: { title: e.what, sub: ['New subscription', frequencyLabel(e.every), e.category, `from ${shortDay(e.date)}`, e.end ? `until ${shortDay(e.end)}` : ''].filter(Boolean).join(' · '), money: -e.amount, cur: getSym(e.currency) }, notes: e.date < e.asked ? ['The charges since then are added too.'] : [] };
  },
  change_subscription(e, { rec }) {
    const cur = getSym(rec.currency || 'CAD');
    const now = amountOnDate(rec, e.date);
    if (e.amount && e.date <= (rec.startDate || '')) return STOP(`The new price has to start after ${shortDay(rec.startDate)}, its first charge.`);
    if (e.end && e.end < rec.startDate) return STOP('It would end before it starts.');
    if (e.amount && rec.endDate && e.date > rec.endDate) return STOP('That is after the subscription ends.');
    const said = [
      e.amount && e.amount !== now ? `${fmt(now, cur)} to ${fmt(e.amount, cur)} from ${shortDay(e.date)}` : '', e.what ? change('Name', rec.desc, e.what) : '', e.category ? change('Category', rec.cat, e.category) : '',
      e.every ? change('Every', rec.frequency || 'monthly', e.every) : '', e.end ? change('Until', rec.endDate ? shortDay(rec.endDate) : '', shortDay(e.end)) : '',
    ].filter(Boolean);
    if (!said.length) return STOP('It says that already.');
    const last = lastPostedChargeDate(rec);
    return { line: { title: rec.desc, sub: said.join(' · ') }, notes: e.amount && last && e.date <= last ? [`The charges up to ${shortDay(last)} are in your costs already and keep their amount.`] : [] };
  },
  pause_subscription: (e, { rec }) => (rec.paused ? STOP('It is paused already.') : { line: { title: `Pause ${rec.desc}`, sub: 'No charges are added until you resume it' } }),
  resume_subscription: (e, { rec }) => (rec.paused ? { line: { title: `Resume ${rec.desc}`, sub: 'The next charge is added when it falls due' } } : STOP('It is not paused.')),
  stop_subscription: (e, { rec }) => ({ line: { title: `Stop ${rec.desc}`, sub: 'The charges already in your costs stay' } }),
  change_fair(e, { rec, taxCenter }) {
    const start = e.start || rec.startDate || '';
    // Moved without a new last day, it stays as long as it was.
    const days = rec.startDate && rec.endDate ? Math.max(0, Math.round((Date.parse(rec.endDate) - Date.parse(rec.startDate)) / 864e5)) : 0;
    const end = e.end || (e.start ? addDays(e.start, days) : rec.endDate) || '';
    if (end && start && end < start) return STOP('The last day falls before the first.');
    if (e.name && key(e.name) !== key(rec.name) && (taxCenter.trips || []).some((t) => key(t?.name) === key(e.name))) return STOP(`${e.name} is already in your fairs.`);
    const said = [e.name ? change('Name', rec.name, e.name) : '', e.place ? change('Place', rec.destination, e.place) : '', start === rec.startDate && end === rec.endDate ? '' : `Dates to ${shortDay(start)}${end && end !== start ? ` to ${shortDay(end)}` : ''}`].filter(Boolean);
    return said.length ? { dates: { start, end }, line: { title: rec.name, sub: said.join(' · ') } } : STOP('It says that already.');
  },
  remove_fair(e, { rec, taxCenter }) {
    const costs = (taxCenter.businessExpenses || []).filter((x) => (x?.trip || '').trim() === String(rec.name || '').trim()).length;
    return { line: { title: `Take ${rec.name} off your fairs`, sub: [rec.destination, shortDay(rec.startDate)].filter(Boolean).join(' · ') }, notes: costs ? [`Its ${costs === 1 ? 'cost stays' : `${costs} costs stay`} in your records, without the fair.`] : [] };
  },
  remove_shop(e, { s, book }) {
    const st = (s.stores || []).find((x) => x.id === e.storeId);
    if (!st) return STOP(`${e.shopName} is no longer on this book’s list.`);
    if (Number(st.outstanding) > 0) return STOP(`${st.name} still has ${copiesOf(Number(st.outstanding))} of ${book.title}. Record what came back first.`);
    if (Number(st.amountOwed) > 0) return STOP(`${st.name} still owes you ${fmt(st.amountOwed, book.currency)}.`);
    if ((s.invoices || []).some((i) => i.storeId === st.id && ['draft', 'sent'].includes(i.status))) return STOP(`${st.name} still has an open invoice.`);
    return { line: { title: `Take ${st.name} off ${book.title}`, sub: 'Its past sales stay in your records' } };
  },
};

function liveInvoice(s, row) {
  const inv = row.invoiceId && (s.invoices || []).find((i) => i.id === row.invoiceId);
  return Boolean(inv && inv.status !== 'cancelled');
}
function handOver(e, { s, book }, out) {
  const b = deriveStockBreakdown(s, book);
  const most = out ? b.publisherOnHand : b.authorHeld;
  if (e.qty > most) return STOP(out ? `You hold ${copiesOf(most)} of ${book.title}.` : `The author holds ${copiesOf(most)} of ${book.title}.`);
  return { line: { title: out ? `${copiesOf(e.qty)} of ${book.title} to the author` : `${copiesOf(e.qty)} of ${book.title} back from the author`, sub: [`The author holds ${b.authorHeld + (out ? e.qty : -e.qty)} after`, shortDay(e.date)].join(' · ') } };
}
const asItem = (l) => ({ description: l.what, qty: l.copies, unitPrice: l.priceEach, _ledgerId: null, bookId: null });
export const invoiceTotals = (e) => computeInvoiceTotals({ items: e.lines.map(asItem), discountType: 'percent', discountValue: e.discount || 0, taxRate: e.tax || 0 });
/** An invoice's own fields once changed. The shop sales on it always stay. */
export function invoiceAfter(inv, e) {
  const items = e.lines ? [...(inv.items || []).filter((i) => i._ledgerId), ...e.lines.map(asItem)] : inv.items || [];
  const percent = e.discount !== undefined || inv.discountType === 'percent';
  return {
    items, ...computeInvoiceTotals({ items, discountType: percent ? 'percent' : 'flat', discountValue: e.discount ?? (percent ? inv.discountRate || 0 : inv.discount || 0), taxRate: e.tax ?? (inv.taxRate || 0) }),
    dueDate: e.due || inv.dueDate || '', notes: e.notes ?? inv.notes ?? '',
  };
}
export const invoiceItems = (e, bookId) => e.lines.map((l) => ({ ...asItem(l), bookId }));

/** One change against the records as they are now: `{ stop }`, or `{ line, notes, … }` for the card and for saving. */
export function lookChange(e, ctx) {
  const book = e.bookId ? ctx.books?.[e.bookId] : null;
  const s = e.bookId ? ctx.states?.[e.bookId] : null;
  if (e.bookId && (!book || !s)) return STOP('That book is not here right now.');
  let rec = null;
  if (e.id) {
    if (e.on === 'bank_line' && !ctx.bank) return STOP(OPENING);
    const found = findRecord(e.id, ctx);
    if (!found) return STOP('That record is no longer there.');
    rec = found.rec;
    if (mark(found.kind, rec) !== e.mark) return STOP(KEPT);
  }
  const out = LOOK[e.do](e, { s, book, rec, taxCenter: ctx.taxCenter || {}, bankData: ctx.bankData, ctx });
  // What a job adds up to can move without any one record being named: a new sale, or a payment.
  return e.seen !== undefined && !out.stop && out.seen !== e.seen ? STOP(KEPT) : { ...out, rec };
}

const slot = (e) => e.id || `${e.do}|${e.bookId || ''}|${e.storeId || ''}|${key(e.what)}|${key(e.recipient)}|${JSON.stringify(e.lines || '')}|${e.reason || ''}`;
/** args (the AI's) → `{ entries, rejected }`. One record is changed once per card. */
export function readChanges(args, ctx) {
  const list = Array.isArray(args?.changes) ? args.changes.slice(0, 50) : [];
  const seen = new Set();
  const entries = [];
  const rejected = [];
  for (const raw of list) {
    const got = readChange(raw, ctx);
    if (!got.entry) { rejected.push({ at: '', reason: got.reason }); continue; }
    if (seen.has(slot(got.entry))) { rejected.push({ at: '', reason: 'The same record was named twice. Put both parts in one change.' }); continue; }
    seen.add(slot(got.entry));
    entries.push(got.entry);
  }
  return { entries, rejected };
}
