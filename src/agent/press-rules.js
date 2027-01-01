// What can't be taken back, each behind its own button: an email that leaves, postage that is paid for or refunded, and
// something deleted for good. The AI only names the job (prepareButton); this file reads it against the records as they
// are and writes the button, what the card says and what it rests on. The same plan is made again at the press: if one
// word of it has changed, the card is drawn again and nothing is done. press-saves.js does the job itself. Pure.
import { calcArtistEarnings } from '../lib/earnings.js';
import { describeBatchTotal } from '../lib/batch-shipping.js';
import { refundCarrier, refundState } from '../lib/carriers/label-refunds.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { fmt, getSym } from '../lib/money.js';
import { daysLate, invoiceReminderState } from '../lib/payment-reminders.js';
import { cash, shortDay, words } from './change-words.js';
import { billedTo, findRecord } from './change-rules.js';
import { CARRIERS, GROUPS, groupOf, sentIn } from './press-look.js';
import { EMAIL, NO_MAIL, S, STOP, letter, list, planStep, plural, readStep, sign } from './steps/frame.js';
import { areaOfStep, areaOfTool } from './steps/index.js';

export { letter, sign };
const MAX_TEXT = 6000;

const billed = (inv) => billedTo(inv, 'this person') || 'this shop';
/** An invoice's own currency sign, as its page prints it. */
const billMoney = (n, inv, book) => fmt(n, inv.currency || getSym(inv.currencyCode) || book?.currency);

function invoiceFor(r, ctx) {
  const hit = findRecord(r.id, ctx);
  return hit?.kind === 'invoice' ? { inv: hit.rec, book: ctx.books[hit.bookId] } : null;
}
function mailStop(to, whose, ctx) {
  if (!ctx.press?.canMail) return NO_MAIL;
  return EMAIL.test(String(to || '').trim()) ? null : STOP(`There is no email address for ${whose} yet. Add one first.`);
}

// Each answers { stop } or { button, title, summary, says, warn, state, edit }. `summary` is all the AI and the record
// read, so it never names a reader. `state`: what the job rests on beside what the card says.
const PLANS = {
  email_reminder(r, ctx) {
    const hit = invoiceFor(r, ctx);
    if (!hit) return STOP('That invoice is not in your books any more.');
    const { inv, book } = hit;
    const why = { paid: `${inv.num} is paid already.`, cancelled: `${inv.num} was cancelled.`, draft: `${inv.num} has not been sent yet.` }[inv.status || 'draft'];
    if (why) return STOP(why);
    const owed = invoiceAmountOwed(inv);
    if (!(owed > 0)) return STOP(`Nothing is owed on ${inv.num}.`);
    const stop = mailStop(inv.storeEmail, billed(inv), ctx);
    if (stop) return stop;
    const said = invoiceReminderState(inv);
    const late = daysLate(inv, ctx.today);
    return {
      button: `Email the reminder for ${billMoney(owed, inv, book)}`, title: `Remind ${billed(inv)} about ${inv.num}`, summary: `Reminder about ${inv.num} to ${billed(inv)}, ${billMoney(owed, inv, book)} owed`,
      says: [{ label: 'To', text: [inv.storeName, inv.storeEmail].filter(Boolean).join(', ') }, { label: 'Still owed', text: billMoney(owed, inv, book) }, { label: 'Due', text: inv.dueDate ? `${shortDay(inv.dueDate)}${late ? `, ${plural(late, 'day')} late` : ''}` : 'No date on it' }],
      warn: [
        said.count ? `You have reminded them ${said.count === 1 ? 'once' : `${said.count} times`} already.` : '',
        !late && inv.dueDate > ctx.today ? 'It is not due yet.' : '',
        said.snoozedUntil && ctx.today <= said.snoozedUntil ? `They promised to pay by ${shortDay(said.snoozedUntil)}.` : '',
      ].filter(Boolean).join(' '),
      edit: [{ name: 'words', label: 'Your words, in the middle of the email', max: 1200, lines: 4, value: r.words ?? ctx.press.reminderWords ?? '' }],
      state: inv.id,
    };
  },
  email_invoice(r, ctx) {
    const hit = invoiceFor(r, ctx);
    if (!hit) return STOP('That invoice is not in your books any more.');
    const { inv, book } = hit;
    if (inv.status === 'cancelled') return STOP(`${inv.num} was cancelled.`);
    const stop = mailStop(inv.storeEmail, billed(inv), ctx);
    if (stop) return stop;
    return {
      button: `Email ${inv.num} for ${billMoney(inv.total || 0, inv, book)}`, title: `Send ${inv.num} to ${billed(inv)}`, summary: `Invoice ${inv.num} emailed to ${billed(inv)}, ${billMoney(inv.total || 0, inv, book)}`,
      says: [{ label: 'To', text: [inv.storeName, inv.storeEmail].filter(Boolean).join(', ') }, { label: 'Total', text: billMoney(inv.total || 0, inv, book) }, { label: 'Lines', text: (inv.items || []).map((i) => `${i.description} × ${i.qty}`).join(', ').slice(0, 300) }, { label: 'Due', text: inv.dueDate ? shortDay(inv.dueDate) : 'No date on it' }],
      warn: inv.status === 'paid' ? 'It is paid already.' : inv.emailedAt ? `It was emailed on ${shortDay(new Date(inv.emailedAt).toLocaleDateString('en-CA'))}.` : '',
      state: `${inv.id} ${inv.status} ${sign(inv.items || [])}`,
    };
  },
  reminders_on(r, ctx) {
    const now = ctx.press?.reminders;
    if (!now) return NO_MAIL;
    if (now.auto) return STOP('Reminders send themselves already.');
    if (!ctx.press.canMail) return NO_MAIL;
    return {
      button: now.due.length ? `Turn on reminders, ${plural(now.due.length, 'invoice')} now` : 'Turn on reminders', title: 'Let reminders send themselves', summary: `Reminders to late payers turned on, ${plural(now.due.length, 'invoice')} waiting for one`,
      says: [{ label: 'Who gets one', text: `Every unpaid invoice more than ${plural(now.days, 'day')} late, once each` }, { label: 'When', text: 'Weekdays between 9 and 6, while this app is open' }, { label: 'Waiting now', text: now.due.length ? list(now.due.map((d) => `${d.inv.num} (${billed(d.inv)})`)).slice(0, 400) : 'None' }],
      warn: now.due.length ? 'Those emails go out by themselves soon after you press.' : '', state: '',
    };
  },
  send_newsletter(r, ctx) {
    const kept = r.id ? findRecord(r.id, ctx) : null;
    if (r.id && kept?.kind !== 'newsletter') return STOP('That newsletter is not there any more.');
    if (kept?.rec.status === 'sent') return STOP('That newsletter has gone out already.');
    const group = GROUPS[r.group || groupOf(kept?.rec.segment)];
    if (!group) return STOP('Who does it go to?');
    if (!ctx.press?.canMail) return NO_MAIL;
    const people = ctx.press.people(group[0]);
    if (!people.length) return STOP('Nobody is in that group yet.');
    const subject = r.subject ?? kept?.rec.subject ?? '';
    return {
      button: `Send to ${plural(people.length, 'person', 'people')}`, title: 'Send this newsletter', summary: `Newsletter “${words(subject, 90)}” to ${plural(people.length, 'person', 'people')}`,
      says: [{ label: 'To', text: `${group[1]}, ${plural(people.length, 'person', 'people')}` }],
      warn: 'Each one gets it by itself, with a link to unsubscribe under it.',
      edit: [
        { name: 'subject', label: 'Subject', max: 160, lines: 1, value: subject },
        { name: 'words', label: 'The newsletter', max: MAX_TEXT, lines: 9, value: r.words ?? kept?.rec.body ?? '' },
      ],
      segment: group[0],
      state: `${sign(people.map((p) => p.email).sort())} ${kept ? sign([kept.rec.subject, kept.rec.body]) : ''}`,
    };
  },
  ask_author_payment(r, ctx) {
    const book = ctx.books[r.bookId];
    if (!book) return STOP('That book is not in your list any more.');
    const owed = calcArtistEarnings(book, ctx.states[r.bookId])?.owedByArtist;
    if (!(owed > 0)) return STOP(`${book.author} owes you nothing for ${book.title}.`);
    const stop = mailStop(book.authorEmail, book.author, ctx);
    if (stop) return stop;
    return {
      button: `Ask ${book.author} for ${fmt(owed, book.currency)}`, title: `Ask ${book.author} to pay you`, summary: `${book.author} asked for ${fmt(owed, book.currency)} for ${book.title}`,
      says: [{ label: 'To', text: [book.author, book.authorEmail].filter(Boolean).join(', ') }, { label: 'Owed to you', text: fmt(owed, book.currency) }, { label: 'Book', text: book.title }], warn: '', state: '',
    };
  },
  buy_labels(r, ctx) {
    const quotes = r.quotes || [];
    if (!quotes.length) return STOP(r.held?.length ? r.held.map((h) => `Order ${h.orderNumber}: ${h.reason}`).join(' ') : 'No order in this app is waiting for a label.');
    if (!ctx.press) return STOP('Shipping is still opening. Try again in a moment.');
    const stale = quotes.map((q) => [q.orderNumber, ctx.press.labelProblem(q)]).find(([, why]) => why);
    if (stale) return STOP(`Order ${stale[0]}: ${stale[1]} Ask for the labels again.`);
    const total = describeBatchTotal(quotes);
    return {
      button: `Buy ${plural(quotes.length, 'label')} for ${total}`, title: quotes.length === 1 ? 'Buy a postage label' : 'Buy postage labels', summary: `${plural(quotes.length, 'postage label')} for ${total}`,
      says: [
        ...quotes.map((q) => ({ label: `Order ${q.orderNumber}`, text: `${[q.rate.provider, q.rate.servicelevel?.name].filter(Boolean).join(' ')}, ${cash(Number(q.rate.amount), q.rate.currency)}` })),
        ...(r.held || []).map((h) => ({ label: `Order ${h.orderNumber}, left out`, text: h.reason })),
      ],
      warn: r.test ? 'Shippo is on its test key, so these labels are for trying out and can’t be posted.' : 'Shippo charges your account when you press.', state: quotes.map((q) => q.rate.object_id).join(' '),
    };
  },
  label_refund(r, ctx) {
    const hit = findRecord(r.id, ctx);
    if (hit?.kind !== 'label') return STOP('That label is not in your books any more.');
    const all = ctx.taxCenter.businessExpenses || [];
    const stands = refundState(hit.rec, all);
    if (stands !== 'none') return STOP(stands === 'refunded' ? 'That label has been refunded already.' : 'Its money has been asked for already.');
    if (hit.rec.simulated) return STOP('That was a practice label, so nothing was paid for it.');
    const by = CARRIERS[refundCarrier(hit.rec)];
    const paid = cash(Number(hit.rec.amount), hit.rec.currency);
    return {
      button: `Ask ${by} for ${paid} back`, title: 'Refund a label you won’t use', summary: `${paid} asked back from ${by}${hit.rec.shippingOrderNumber ? `, order ${hit.rec.shippingOrderNumber}` : ''}`,
      says: [{ label: 'Label', text: `${by}, bought ${shortDay(hit.rec.date)}` }, ...(hit.rec.shippingOrderNumber ? [{ label: 'Order', text: hit.rec.shippingOrderNumber }] : []), { label: 'Paid', text: paid }],
      warn: 'The label stops working. The cost stays in your books until the money is back.', state: hit.rec.ref || '',
    };
  },
  refund_arrived(r, ctx) {
    const hit = findRecord(r.id, ctx);
    if (hit?.kind !== 'label') return STOP('That label is not in your books any more.');
    if (refundState(hit.rec, ctx.taxCenter.businessExpenses || []) !== 'requested') return STOP('No refund is waiting for that label.');
    const paid = cash(Number(hit.rec.amount), hit.rec.currency);
    return {
      button: `The ${paid} has arrived`, title: 'A label’s refund came back', summary: `${paid} back for a ${CARRIERS[refundCarrier(hit.rec)]} label`,
      says: [{ label: 'Label', text: `${CARRIERS[refundCarrier(hit.rec)]}, bought ${shortDay(hit.rec.date)}` }, { label: 'Back in your books', text: paid }], warn: '', state: hit.rec.ref || '',
    };
  },
  canada_post_manifest(r, ctx) {
    const waiting = ctx.press?.manifest || [];
    if (!waiting.length) return STOP('No Canada Post parcel is waiting to be sent on its list.');
    return {
      button: `Send the list of ${plural(waiting.length, 'parcel')}`, title: 'Tell Canada Post what you are dropping off', summary: `Canada Post told about ${plural(waiting.length, 'parcel')}`,
      says: [{ label: 'Parcels', text: waiting.map((w) => w.order || w.pin).join(', ').slice(0, 400) }], warn: 'Do this once a day, when every parcel is labelled and before you drop them off. They are charged to your Canada Post account.', state: sign(waiting.map((w) => w.pin).sort()),
    };
  },
  delete_invoice(r, ctx) {
    const hit = invoiceFor(r, ctx);
    if (!hit) return STOP('That invoice is not in your books any more.');
    const { inv, book } = hit;
    return {
      button: `Delete ${inv.num}`, title: `Delete invoice ${inv.num}`, summary: `Invoice ${inv.num} for ${billed(inv)} deleted, ${billMoney(inv.total || 0, inv, book)}`,
      says: [{ label: 'For', text: inv.storeName || 'No name' }, { label: 'Total', text: billMoney(inv.total || 0, inv, book) }, { label: 'Stands', text: { paid: 'Paid', sent: 'Sent, not paid', cancelled: 'Cancelled' }[inv.status] || 'A draft' }],
      warn: inv.status === 'paid' ? 'It is paid. Your sales stay, but the invoice itself is gone for good.' : 'What it billed can be billed again. The invoice itself is gone for good.', state: inv.id,
    };
  },
  delete_newsletter(r, ctx) {
    const hit = findRecord(r.id, ctx);
    if (hit?.kind !== 'newsletter') return STOP('That newsletter is not there any more.');
    const name = words(hit.rec.subject, 60) || 'No subject';
    return { button: `Delete “${name}”`, title: 'Delete a newsletter', summary: `Newsletter “${name}” deleted`, says: [{ label: 'It is', text: hit.rec.status === 'sent' ? `Sent ${shortDay(hit.rec.sentAt || hit.rec.createdAt)}` : 'A draft' }], warn: hit.rec.status === 'sent' ? 'Only your copy goes. It stays with everyone who got it.' : '', state: String(hit.rec.id) };
  },
  delete_book(r, ctx) {
    const book = ctx.books[r.bookId];
    if (!book) return STOP('That book is not in your list any more.');
    const s = ctx.states[r.bookId] || {};
    const has = [
      [(s.hist || []).filter((h) => !h.voided).length, 'sale'], [(s.stores || []).length, 'shop'], [(s.invoices || []).length, 'invoice'], [(s.expenses || []).length, 'cost'], [(s.artistPayouts || []).filter((p) => !p.voided).length, 'payment to the author', 'payments to the author'],
    ].filter(([n]) => n).map(([n, one, many]) => plural(n, one, many));
    return {
      button: `Delete ${words(book.title, 60)} for good`, title: 'Delete a book and all it holds', summary: `${book.title} deleted, with ${has.length ? list(has) : 'nothing recorded'}`,
      says: [{ label: 'Book', text: `${book.title}, ${book.author || 'no author'}` }, { label: 'Goes with it', text: has.length ? list(has) : 'Nothing was recorded on it' }],
      warn: has.length ? 'Your sales totals and tax figures lose everything it holds. Save a copy in Backups first if you may need it.' : '', state: '',
    };
  },
  approve_author_entry: (r, ctx) => sentEntry(r, ctx, true),
  reject_author_entry: (r, ctx) => sentEntry(r, ctx, false),
  undo_settlement(r, ctx) {
    const hit = findRecord(r.id, ctx);
    if (hit?.kind !== 'author_payment' || !hit.rec.settlement) return STOP('That is not a settlement in your books.');
    if (hit.rec.voided) return STOP('That settlement was undone already.');
    const book = ctx.books[hit.bookId];
    const amount = fmt(Number(hit.rec.amount) || 0, book.currency);
    return {
      button: `Undo the settlement of ${amount}`, title: `Undo a settlement with ${book.author}`, summary: `Settlement of ${amount} with ${book.author} undone`,
      says: [{ label: 'Book', text: book.title }, { label: 'Settled', text: `${shortDay(hit.rec.date)}, ${amount}` }], warn: 'It changes your books only. No money goes back. To put it back you would settle up again.', state: String(hit.rec.id),
    };
  },
};
function sentEntry(r, ctx, yes) {
  const hit = findRecord(r.id, ctx);
  if (hit?.kind !== 'author_entry') return STOP('That is not waiting any more.');
  const { rec } = hit;
  const book = ctx.books[hit.bookId];
  const what = sentIn(rec);
  const amount = rec.type === 'sales' ? cash((Number(rec.price) || 0) * (Number(rec.qty) || 0), rec.cur) : cash(Number(rec.origAmount ?? rec.amount) || 0, rec.origCurrency || rec.currency);
  const plain = what.replace(/^a /, '');
  const receipt = what === 'a receipt for a cost';
  return {
    button: `${yes ? 'Add' : 'Turn down'} the ${receipt ? 'receipt' : `${plain} of ${amount}`}`, title: `${book.author} sent in ${what}`, summary: `${book.author}’s ${plain}${receipt ? '' : ` of ${amount}`} ${yes ? 'added' : 'turned down'}, ${book.title}`,
    says: [
      { label: 'Book', text: book.title }, { label: 'Day', text: shortDay(rec.date) },
      ...(rec.type === 'sales' ? [{ label: 'Copies', text: `${rec.qty} at ${cash(Number(rec.price) || 0, rec.cur)}` }] : [{ label: 'For', text: String(rec.desc || 'No words with it').slice(0, 160) }]),
    ],
    warn: yes ? '' : 'It leaves the list and can’t be brought back. The author can send it again.', state: sign(rec.data),
  };
}

export const JOBS = Object.keys(PLANS);
/** Which kind of record each job is about, or 'book', or nothing. */
const ABOUT = {
  email_reminder: 'invoice', email_invoice: 'invoice', send_newsletter: '', ask_author_payment: 'book', label_refund: 'label', refund_arrived: 'label', delete_invoice: 'invoice', delete_newsletter: 'newsletter', delete_book: 'book',
  approve_author_entry: 'author_entry', reject_author_entry: 'author_entry', undo_settlement: 'author_payment',
};
const FIND = { invoice: 'Which invoice is it?', label: 'Which label is it?', newsletter: 'Which newsletter is it?', author_entry: 'Which one is it?', author_payment: 'Which settlement is it?' };

/** The card for one job as the records stand: `{ stop }`, or everything it shows with `seen`, what the press must still find. */
export function planPress(press, ctx) {
  const area = areaOfStep(press?.do);
  const plan = area ? planStep(area, press, ctx, findRecord) : Object.hasOwn(PLANS, press?.do) ? PLANS[press.do](press, ctx) : STOP('There is no such button.');
  if (plan.stop) return plan;
  const { edit = [], ...rest } = plan;
  return { ...rest, edit, seen: JSON.stringify([plan.button, plan.says, plan.warn, plan.state]) };
}
/** What still has to be filled in before it can go, or "". */
export function pressGap(plan) {
  const empty = (plan.edit || []).find((f) => !letter(f.value));
  if (empty) return empty.name === 'subject' ? 'Give it a subject first.' : 'Write what it says first.';
  return (plan.edit || []).some((f) => /\[[^\]\n]{1,40}\]/.test(f.value)) ? 'Fill in the part in [brackets] first.' : '';
}

export const pressTool = {
  name: 'prepareButton',
  description:
    'Gets one thing ready that can never be taken back, behind a button of its own that only the owner can press. Find what it is about first with lookUpRecords and give its id. do: email_reminder (an email to whoever owes an invoice: invoice id; words only when the owner said what to write), email_invoice (sends the invoice itself: invoice id), reminders_on (reminders to late payers that send themselves), send_newsletter (a newsletter id, or a subject and words you write from what the owner said; group says who gets it), ask_author_payment (an email asking an author for what they owe: bookId), buy_labels (postage through Shippo for orders this app ships: orders holds their numbers, or leave it out for all of them; the app gets the prices), label_refund (money back for a label that will not be used: label id), refund_arrived (that money is back: label id), canada_post_manifest (the list of parcels before they are dropped off), delete_invoice, delete_newsletter, delete_book (bookId), approve_author_entry or reject_author_entry (what an author sent in: author_entry id), undo_settlement (a settled author_payment id). Call it only when the owner asked for exactly this in their own words. One call for each button.',
  parameters: {
    type: 'OBJECT', required: ['do'],
    properties: {
      do: { type: 'STRING', enum: JOBS }, id: { ...S, description: 'From lookUpRecords' }, bookId: S,
      orders: { type: 'ARRAY', items: S, description: 'buy_labels: order numbers' },
      subject: { ...S, description: 'send_newsletter: its subject' },
      words: { ...S, description: 'send_newsletter: the whole text. email_reminder: the sentence or two in the middle. Never an address or a price nobody gave you. {{name}} becomes the reader\'s own name' },
      group: { type: 'STRING', enum: Object.keys(GROUPS), description: 'send_newsletter: mailing_list (signed up), repeat_buyers, big_spenders or all_buyers' },
    },
  },
};

/** One job from the AI as a card of its own, or why not. Prices for postage are fetched here, so it can take a moment.
 * @returns {Promise<Record<string, any>>} */
export async function preparePress(args = {}, ctx) {
  if (ctx.given) return { error: 'Nothing that can not be undone is prepared from what the owner was sent. Say what it asks for, and that they can ask you for it in their own words.' };
  const act = args.do;
  if (!JOBS.includes(act)) return { error: 'There is no such job.' };
  const press = { do: act };
  const about = ABOUT[act];
  if (about === 'book') {
    if (!Object.hasOwn(ctx.books || {}, String(args.bookId ?? ''))) return { error: 'Which book is it?' };
    press.bookId = String(args.bookId);
  } else if (about) {
    const hit = findRecord(args.id, ctx);
    if (hit?.kind !== about) return { error: `${FIND[about]} Look it up with lookUpRecords and give its id.` };
    press.id = hit.id;
  }
  if (act === 'email_reminder' && args.words) press.words = letter(args.words, 1200);
  if (act === 'send_newsletter') {
    if (args.id) press.id = String(args.id);
    if (args.group) press.group = String(args.group);
    if (!press.id && !Object.hasOwn(GROUPS, press.group || '')) return { error: 'Who does it go to: the mailing list, repeat buyers, the biggest buyers or everyone who has bought?' };
    if (!press.id && !(args.subject && args.words)) return { error: 'It needs a subject and its words.' };
    if (args.subject) press.subject = words(args.subject, 160);
    if (args.words) press.words = letter(args.words);
  }
  if (act === 'buy_labels') {
    if (!ctx.press) return { error: 'Shipping is not open here.' };
    const wanted = (Array.isArray(args.orders) ? args.orders : []).map((o) => String(o).replace(/^.*:/, '')).filter(Boolean);
    const here = new Map((ctx.press.toShip || []).map((o) => [String(o.orderNumber).replace(/^#/, ''), o]));
    const gone = wanted.find((o) => !here.has(o.replace(/^#/, '')));
    if (gone) return { error: `Order ${gone} is not waiting for a label in this app. One that is sent from the website gets its label there.` };
    try {
      const { ready, held, test } = await ctx.press.quoteLabels(wanted.map((o) => here.get(o.replace(/^#/, '')).orderNumber));
      Object.assign(press, { quotes: ready, held, test });
    } catch (e) {
      return { error: e.message };
    }
  }
  return putBehind(press, ctx, press.held?.length ? { leftOut: press.held.map((h) => `Order ${h.orderNumber}: ${words(h.reason, 160)}`) } : {});
}

/** One step from the AI (steps/*.js) as a card of its own, or why not.
 * @returns {Promise<Record<string, any>>} */
export async function prepareStep(tool, args = {}, ctx) {
  const { press, error } = await readStep(areaOfTool(tool), args, ctx, findRecord);
  return error ? { error } : putBehind(press, ctx);
}

/** What the record and the AI read of a card: its button, or the same without the name of a person. */
export const pressLine = (plan) => ({ record: plan.title, fieldLabel: plan.quiet || plan.button, afterText: plan.summary });

function putBehind(press, ctx, more = {}) {
  const plan = planPress(press, ctx);
  if (plan.stop) return { error: plan.stop };
  const item = { ref: 'press', press, fieldName: press.do, before: '', beforeText: '', after: press.do, ...pressLine(plan) };
  const out = { ok: true, ready: plan.title, button: plan.quiet || plan.button, ...(plan.quiet ? { does: plan.summary } : {}), waitingFor: "the owner's own press on that button", ...more };
  return Object.defineProperty(out, 'batch', { value: { kind: 'press', summary: plan.title, items: [item], plan, rejected: [], warnings: [] } });
}
