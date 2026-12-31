// Matching the bank and filing the emailed receipts, for the assistant's change card (change-rules.js). A bank line is
// named with lookUpRecords, and what it was for is the owner's answer: this file reads that against the line as it stands
// and writes the card's words. A person's name on an e-transfer or a deposit goes on the card and never to the AI. Pure.
import { OTHER_INCOME_CATEGORIES, detectProcessorPayout } from '../lib/bank-deposits.js';
import { getSym, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { dismissalKey } from '../lib/receipt-dismissals.js';
import { cash, day, given, key, money, shortDay, STOP, text, words } from './change-words.js';

export const BANK_CHANGES = ['file_bank', 'match_bank', 'bank_back', 'file_receipt', 'drop_receipt'];
export const BANK_ON = { file_bank: ['bank_line'], match_bank: ['bank_line'], bank_back: ['bank_line'], file_receipt: ['receipt'], drop_receipt: ['receipt'] };
export const BANK_FIELDS = {
  bank_line: ['place', 'as', 'locked'],
  receipt: ['vendor', 'description', 'amount', 'currency', 'date', 'category', 'amountUnknown', 'subscriptionId', 'subscriptionAmount', 'notSubscription', 'shippoMode'],
};
export const OPENING = 'Your bank lines are not open here. If a bank or card is connected, they are still loading: try again in a moment.';

/** What a line can be, in the card's words. */
const OUT = {
  business: 'a business cost', split: 'part business', personal: 'personal', transfer: 'a transfer between your own accounts', cash: 'cash taken out', author: 'a payment to an author', subscription: 'the charge of a subscription',
};
const IN = {
  payout: 'sales paid out to you', consignment: 'a shop paying you', debt_repayment: 'an author paying you back', other_income: 'other income', refund: 'a refund', transfer_in: 'a transfer between your own accounts',
  owner_contrib: 'your own money put in', skip: 'not business',
};
const PLACES = { waiting: 'waiting for an answer', maybe: 'may be in the books already, to confirm', done: 'done', aside: 'set aside, not business' };

const S = { type: 'STRING' };
const N = { type: 'NUMBER' };
export const bankTool = {
  name: 'sortBank',
  description:
    'Answers what a bank or card line was for, or files an emailed receipt. Find each one first with lookUpRecords (bank_line, waiting true; or receipt) and give its id. file_bank says what a line was. Money out: business (with a category; bookId when it was for one book, fair when it was for one), split (amount is the part that was business), personal, transfer (between the owner\'s own accounts), cash, subscription (give the subscription\'s id). Money in: payout (sales), consignment (a shop paying), debt_repayment (an author paying back), other_income (with a category), refund, transfer_in, owner_contrib (the owner\'s own money), skip (not business). match_bank ties a line to what is in the books already: match holds the ids (from couldBe on a bank_line, or a sale, invoice or cost id). bank_back puts an answered line back to be looked at (one that stands as done needs that before another answer; one set aside does not). file_receipt puts a waiting receipt in the books, with anything the owner corrected (what, amount, currency, date, category), and answer only when the app asks about its subscription. drop_receipt throws one away. Never guess what a line was: file only what the owner said, or what the app suggests when the owner asked for the suggestions. It shows a card for the owner\'s yes. It never moves money.',
  parameters: {
    type: 'OBJECT',
    required: ['changes'],
    properties: {
      changes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['do', 'id'],
          properties: {
            do: { type: 'STRING', enum: BANK_CHANGES },
            id: { ...S, description: 'From lookUpRecords' },
            as: { type: 'STRING', enum: [...Object.keys(OUT), ...Object.keys(IN)] },
            category: { ...S, description: `An expense category, or for other_income one of: ${OTHER_INCOME_CATEGORIES.join(', ')}` },
            bookId: S,
            fair: { ...S, description: "The fair's name" },
            amount: { ...N, description: 'split: the business part. file_receipt: the right amount' },
            subscription: { ...S, description: "The subscription's id" },
            match: { type: 'ARRAY', items: S },
            what: { ...S, description: 'file_receipt: what was bought' },
            currency: { ...S, description: 'file_receipt: three letters' },
            date: { ...S, description: 'file_receipt: YYYY-MM-DD' },
            answer: { type: 'STRING', enum: ['keep', 'receipt', 'price', 'separate'], description: 'file_receipt, when it looks like a subscription: keep (the charge stays as it is), receipt (this charge takes the receipt\'s amount), price (so do the ones after it), separate (another purchase)' },
          },
        },
      },
      replaces: { type: 'BOOLEAN', description: 'true when the owner is correcting the card you just made and has not answered yet. Send every change again, with the correction' },
    },
  },
};

// ── FINDING ──────────────────────────────────────────────────────────────────

/** What a deposit can be called without its own words: who paid, when it is a card company or the bank. */
const payer = (l) => {
  const hint = detectProcessorPayout({ description: l.name });
  return hint && hint.processor !== 'interac' ? hint.label : /\binterest\b|\brebate\b|\bcash ?back\b/i.test(l.name) ? 'Interest or a rebate from the bank' : '';
};
/** Whether a line's words could be a person's name. */
const isPerson = (l) => (l.out ? !!l.person : !payer(l));
const nameOf = (l) => (l.out ? (l.person ? 'an e-transfer to a person' : words(l.name, 70) || 'a bank line') : payer(l) || 'money in');

export const bankRecords = (ctx) => (ctx.bank || []).map((l) => ({ id: `bank_line::${l.id}`, bookId: '', rec: { ...l, hidden: !l.out || l.person ? `${l.name} ${l.with || ''}` : '' } }));
export const receiptRecords = (ctx) => (ctx.receipts?.drafts || []).filter((d) => dismissalKey(d)).map((rec) => ({ id: `receipt::${dismissalKey(rec)}`, bookId: '', rec }));

export function bankSeen(kind, id, rec) {
  if (kind === 'receipt') {
    return {
      id, date: rec.date, from: words(rec.vendor, 60), what: words(rec.description, 90), amount: rec.amountUnknown ? 'could not be read' : rec.amount, currency: rec.currency, category: rec.category || 'Other',
      ...(rec._attachError ? { problem: text(rec._attachError, 200) } : {}),
    };
  }
  return {
    id, date: rec.date, what: nameOf(rec), amount: rec.amount, currency: rec.currency, direction: rec.out ? 'money out' : 'money in', account: words(rec.account, 40), stands: PLACES[rec.place],
    ...(rec.as ? { filedAs: rec.as } : {}), ...(rec.cat ? { category: rec.cat } : {}), ...(rec.guess ? { appSuggests: [rec.guess, rec.guessCat].filter(Boolean).join(', ') } : {}),
    ...(rec.bill ? { subscriptionCharge: words(rec.bill.name, 60) } : {}), ...(rec.locked ? { monthFinished: true } : {}),
  };
}

/** What a waiting line could be matched to, for a look that found only a few. */
export function couldBe(id, ctx) {
  const line = bankRecords(ctx).find((r) => r.id === id)?.rec;
  if (!line || !['waiting', 'maybe'].includes(line.place)) return {};
  const near = (ctx.bankMatches?.(line.id, '') || []).slice(0, 5);
  return near.length ? { couldBe: near.map((m) => ({ id: m.id, what: words(m.safe ?? m.label, 90), amount: m.amount, currency: m.currency, date: m.date })) } : {};
}
/** The id bank matching knows a record by, from the one lookUpRecords gives. */
function poolId(raw, out) {
  const [kind, book, ...rest] = String(raw || '').split(':');
  const id = rest.join(':');
  if (kind === 'invoice' && id) return `inv:${book}:${id}`;
  if (kind === 'cost' && id) return `${out ? '' : 'refund_src:'}${book ? `book:${book}:${id}` : id}`;
  return String(raw || '');
}

// ── WHAT THE AI SAID ─────────────────────────────────────────────────────────

const categoryIn = (list, said) => list.find((c) => key(c) === key(said));
export function readBank(e, raw, ctx, rec) {
  if (e.do === 'file_receipt') return readReceipt(e, raw, ctx);
  if (e.do === 'bank_back' || e.do === 'drop_receipt') return { entry: withPerson(e, rec) };
  if (e.do === 'match_bank') {
    const ids = [...new Set((Array.isArray(raw.match) ? raw.match : []).map((m) => poolId(m, rec.out)))].filter(Boolean).slice(0, 12);
    if (!ids.length) return { reason: 'What does it match? Look the line up on its own to see what it could be.' };
    return { entry: { ...withPerson(e, rec), ids } };
  }
  const names = rec.out ? OUT : IN;
  if (!Object.hasOwn(names, raw.as)) return { reason: rec.out ? 'That is money out. Was it business, part business, personal, a transfer, cash or a subscription?' : `That is money in. Was it one of: ${Object.values(IN).join(', ')}?` };
  const out = { ...withPerson(e, rec), as: raw.as };
  if (raw.as === 'business' || raw.as === 'split') {
    const list = ctx.categories || [];
    const cat = raw.category ? categoryIn(list, raw.category) : categoryIn(list, rec.guessCat) || categoryIn(list, ctx.categorize?.(rec.name) || '');
    if (!cat) return { reason: raw.category ? `There is no category called ${words(raw.category, 40)}.` : `Which category does ${nameOf(rec)} go under?` };
    out.category = cat;
    if (raw.bookId) {
      if (!Object.hasOwn(ctx.books || {}, raw.bookId)) return { reason: 'There is no such book.' };
      out.forBook = String(raw.bookId);
    }
    if (raw.fair) {
      const fair = (ctx.taxCenter?.trips || []).find((t) => key(t?.name) === key(raw.fair));
      if (!fair) return { reason: `There is no fair called ${words(raw.fair, 60)}.` };
      out.trip = fair.name;
    }
    if (raw.as === 'split') {
      out.amount = money(raw.amount);
      if (!out.amount || out.amount >= rec.amount) return { reason: `How much of the ${cash(rec.amount, rec.currency)} was business?` };
    }
  }
  if (raw.as === 'subscription') {
    const sub = (ctx.taxCenter?.recurring || []).find((r) => r && `subscription::${r.id}` === String(raw.subscription || (rec.bill && `subscription::${rec.bill.id}`)));
    if (!sub) return { reason: 'Which subscription is it for? Look it up first.' };
    out.subId = String(sub.id);
  }
  if (raw.as === 'other_income') {
    const cat = raw.category ? categoryIn(OTHER_INCOME_CATEGORIES, raw.category) : 'Other Business Income';
    if (!cat) return { reason: `Other income is one of: ${OTHER_INCOME_CATEGORIES.join(', ')}.` };
    out.category = cat;
  }
  return { entry: out };
}
/** The name on the line, for the card only. */
const withPerson = (e, rec) => (e.on === 'bank_line' && isPerson(rec) ? { ...e, recipient: text(rec.name, 80), whose: 'bank' } : e);

function readReceipt(e, raw, ctx) {
  const fix = {};
  if (raw.what) fix.description = words(raw.what, 120);
  if (raw.amount !== undefined) { if (!money(raw.amount)) return { reason: 'What did it come to?' }; fix.amount = money(raw.amount); }
  if (raw.currency) {
    const code = normalizeCurrencyCode(text(raw.currency, 6), '');
    if (!/^[A-Z]{3}$/.test(code)) return { reason: `“${text(raw.currency, 6)}” is not a currency.` };
    fix.currency = code;
  }
  if (raw.date) { if (!day(raw.date)) return { reason: 'What day was it?' }; fix.date = day(raw.date); }
  if (raw.category) {
    const cat = categoryIn(ctx.categories || [], raw.category);
    if (!cat) return { reason: `There is no category called ${words(raw.category, 40)}.` };
    fix.category = cat;
  }
  if (raw.subscription) {
    const sub = (ctx.taxCenter?.recurring || []).find((r) => r && `subscription::${r.id}` === String(raw.subscription));
    if (!sub) return { reason: 'Which subscription is it for? Look it up first.' };
    fix.subscriptionId = sub.id;
  }
  if (raw.answer === 'separate') Object.assign(fix, { notSubscription: true, shippoMode: 'separate' });
  else if (['keep', 'receipt', 'price'].includes(raw.answer)) fix.subscriptionAmount = raw.answer;
  return { entry: { ...e, fix } };
}

// ── READ AGAINST THE BOOKS ───────────────────────────────────────────────────

const FINISHED = 'That month is matched to your bank and finished, so its lines stay as they are. Open the month again in Bank check first.';
const lineSub = (rec) => [shortDay(rec.date), words(rec.account, 40)].filter(Boolean).join(' · ');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const bankLook = {
  file_bank(e, { rec, ctx, taxCenter }) {
    if (rec.locked) return STOP(FINISHED);
    // One that was only set aside put nothing in the books, so its answer can simply be changed.
    if (rec.place === 'aside' ? rec.as === e.as : !['waiting', 'maybe'].includes(rec.place)) return STOP(`${cap(nameOf(rec))} is ${rec.place === 'aside' ? 'filed as that' : 'answered'} already.${rec.place === 'aside' ? '' : ' Put it back first if that was wrong.'}`);
    const cur = getSym(rec.currency);
    const cost = e.as === 'business' || e.as === 'split';
    const sub = e.as === 'subscription' ? (taxCenter.recurring || []).find((r) => String(r?.id) === e.subId) : null;
    if (e.as === 'subscription' && !sub) return STOP('That subscription is no longer there.');
    if (e.trip && !(taxCenter.trips || []).some((t) => t?.name === e.trip)) return STOP(`${e.trip} is no longer in your fairs.`);
    if (e.forBook && !ctx.books?.[e.forBook]) return STOP('That book is not here right now.');
    const where = cost ? [e.category, e.forBook ? ctx.books[e.forBook].title : '', e.trip || ''] : e.as === 'other_income' ? [e.category] : e.as === 'subscription' ? [sub.desc] : [];
    const notes = [];
    if (rec.bill && e.as === 'business') notes.push(`It pays for ${rec.bill.name}, which your books count already, so it is kept as that charge’s proof and nothing is counted twice.`);
    if (rec.maybe && (cost || e.as === 'other_income')) notes.push(`It may be ${rec.maybe.label}, which is in your books already. If it is, this counts it twice.`);
    const part = e.as === 'split' ? e.amount : rec.amount;
    return {
      line: { title: `${cap(nameOf(rec))}: ${(rec.out ? OUT : IN)[e.as]}`, sub: [...where, lineSub(rec), e.as === 'split' ? `${cash(e.amount, rec.currency)} of ${cash(rec.amount, rec.currency)}` : ''].filter(Boolean).join(' · '), money: rec.out ? -part : part, cur },
      notes,
    };
  },
  match_bank(e, { rec, ctx }) {
    if (rec.locked) return STOP(FINISHED);
    if (!['waiting', 'maybe'].includes(rec.place)) return STOP(`${cap(nameOf(rec))} is answered already. Put it back first if that was wrong.`);
    const pool = ctx.bankMatches?.(rec.id, '', Infinity) || [];
    const to = e.ids.map((id) => pool.find((m) => m.id === id));
    if (to.some((m) => !m)) return STOP('One of those could not be matched to this line. Look the line up on its own to see what it could be.');
    const answers = new Set(to.map((m) => m.answer || ''));
    if (answers.size > 1) return STOP('Those are different kinds of money. Match them one at a time.');
    const sum = roundCents(to.reduce((n, m) => n + Math.abs(m.amount), 0));
    const same = to.every((m) => (m.currency || rec.currency) === rec.currency);
    const notes = same && Math.abs(sum - rec.amount) >= 0.01 ? [`The line is ${cash(rec.amount, rec.currency)} and ${to.length === 1 ? 'that is' : 'those add up to'} ${cash(sum, rec.currency)}.`] : [];
    return {
      line: { title: `${cap(nameOf(rec))}: match to ${to.length === 1 ? words(to[0].safe ?? to[0].label, 90) : `${to.length} records`}`, sub: lineSub(rec), money: rec.out ? -rec.amount : rec.amount, cur: getSym(rec.currency) },
      notes: [...(to.length > 1 ? [to.map((m) => m.label).join('; ')] : []), ...notes], to: to.map((m) => m.label).join(' + '), answer: to[0].answer || '',
    };
  },
  bank_back(e, { rec }) {
    if (rec.locked) return STOP(FINISHED);
    if (['waiting', 'maybe'].includes(rec.place)) return STOP('That line is waiting for an answer already.');
    const made = ['business', 'split', 'other_income'].includes(rec.as);
    return { line: { title: `${cap(nameOf(rec))}: back to be looked at`, sub: [`Was ${(rec.out ? OUT : IN)[rec.as] || (rec.with ? 'matched' : 'answered')}`, lineSub(rec)].join(' · '), money: rec.out ? -rec.amount : rec.amount, cur: getSym(rec.currency) }, notes: made ? ['What it put in your books comes out again.'] : [] };
  },
  file_receipt(e, { rec, ctx }) {
    const d = { ...rec, ...e.fix };
    if (e.fix.amount) d.amountUnknown = false;
    if (d.amountUnknown || !given(d.amount) || !(Number(d.amount) > 0)) return STOP(`The amount on the receipt from ${words(d.vendor, 60) || 'that shop'} could not be read. What did it come to?`);
    const notes = [];
    const label = ctx.receipts.shippo?.(d);
    if (label && !['matched', 'already-attached'].includes(label.status)) return STOP('It is not clear which shipping label that receipt is for. Pick the label on the Receipts by email page, or say it is a separate charge.');
    if (label) notes.push('It is kept with the shipping label it pays for.');
    const found = label ? null : ctx.receipts.subscription?.(d);
    let kept = !!label;
    if (found && !found.match?.paused) {
      if (found.ambiguous) return STOP(`That receipt fits more than one subscription: ${(found.candidates || []).map((c) => c.sub?.desc).filter(Boolean).join(', ')}. Which one is it?`);
      const m = found.match;
      kept = true;
      if (m.covered) notes.push(`${m.sub.desc} has its receipt already, so this one is only cleared from the list.`);
      else if (!m.amountMatches && !['keep', 'receipt', 'price'].includes(d.subscriptionAmount)) return STOP(`That looks like ${m.sub.desc}, which your books count at another amount. Keep the charge as it is, use the receipt’s amount this once, use it from now on, or is it a separate purchase?`);
      else notes.push(`It is kept as the proof for ${m.sub.desc}${d.subscriptionAmount === 'receipt' ? ', which takes the receipt’s amount this once' : d.subscriptionAmount === 'price' ? ', which takes the receipt’s amount from now on' : ''}.`);
    } else if (!kept && ctx.receipts.duplicate?.(d)) { kept = true; notes.push('A cost for the same amount and day is in your books already, so the receipt is kept with it and nothing is counted twice.'); }
    return {
      line: { title: `File the receipt from ${words(d.vendor, 60) || 'an email'}`, sub: [words(d.description, 80) === words(d.vendor, 80) ? '' : words(d.description, 80), kept ? '' : d.category || 'Other', shortDay(d.date)].filter(Boolean).join(' · '), money: -roundCents(Number(d.amount)), cur: getSym(d.currency || 'CAD') },
      notes,
    };
  },
  drop_receipt: (_e, { rec }) => ({ line: { title: `Throw away the receipt from ${words(rec.vendor, 60) || 'an email'}`, sub: [words(rec.description, 80), shortDay(rec.date)].filter(Boolean).join(' · ') }, notes: ['It is not put in your books. The email itself stays in your inbox.'] }),
};
