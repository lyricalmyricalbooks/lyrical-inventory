// ── CHASING A LATE INVOICE ──────────────────────────────────────────────────
//
// An invoice goes out and then goes quiet. The app already knows when one is
// past its due date — the to-do rail says so — but knowing it never moved any
// money, because the follow-up email is the awkward thing nobody writes.
//
// This module holds every judgement about that follow-up: whether an invoice is
// owed one, what it should say, and when it is a decent hour to send it. It is
// DOM-free and Firestore-free so all of it can be tested directly, and so the
// sweep in features/payment-reminders.js is left doing nothing but the sending.
//
// Two rules shape the whole thing, because the output is real email to real
// customers rather than a number on a screen:
//
//  1. ONE automatic reminder per invoice, ever. A person who is chased twice by
//     a machine for the same bill remembers the publisher for the wrong reason.
//     Sending another is a deliberate act, and stays a button.
//  2. A reason is always returned for NOT sending. The sweep, the "Remind now"
//     button and the count shown when the feature is switched on all ask the
//     same function, so what the owner is told matches what actually happens.

import { BILL_TO_PERSON } from './invoices.js';
import { escapeHtml } from './html.js';
import { invoiceAmountOwed } from './invoice-payments.js';

/** What the settings mean before the publisher has touched them. */
export const REMINDER_DEFAULTS = {
  auto: false,
  days: 7,
  message: 'Just a gentle nudge in case this one slipped through — no rush if it is already on its way. Thank you for stocking our books.',
};

/** Days past due the publisher is allowed to pick. */
export const MIN_REMINDER_DAYS = 1;
export const MAX_REMINDER_DAYS = 180;

/** The daytime, weekday window an automatic email may go out in. */
export const SEND_WINDOW = { startHour: 9, endHour: 18 };

const str = (v) => String(v ?? '').trim();
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(str(v));

/**
 * Whole days between two 'YYYY-MM-DD' dates, `to` minus `from`.
 *
 * Compared as UTC midnights rather than through the local clock: a due date is
 * a calendar day, and running this at 11pm in one timezone should not make an
 * invoice a day later than it is in another.
 */
export function daysBetween(from, to) {
  if (!isIsoDate(from) || !isIsoDate(to)) return null;
  const a = Date.parse(`${str(from)}T00:00:00Z`);
  const b = Date.parse(`${str(to)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * The stored settings, made safe to use.
 *
 * Everything here comes out of localStorage, which means it can be anything —
 * a hand-edited number, a string, a value from an older version of the app. A
 * junk threshold must fall back to the default rather than reaching zero, where
 * every unpaid invoice would qualify the moment it was issued.
 */
export function reminderSettings(raw) {
  const s = raw || {};
  // An emptied box is "I haven't said", not zero — `Number('')` is 0, which
  // would clamp to one day and chase every customer the morning after their
  // invoice fell due.
  const rawDays = str(s.remindDays);
  const days = rawDays === '' ? NaN : Math.round(Number(rawDays));
  const message = str(s.remindMsg);
  return {
    auto: s.remindAuto === true,
    days: Number.isFinite(days)
      ? Math.min(MAX_REMINDER_DAYS, Math.max(MIN_REMINDER_DAYS, days))
      : REMINDER_DEFAULTS.days,
    message: message || REMINDER_DEFAULTS.message,
  };
}

/** What has already been said to this customer about this invoice. */
export function invoiceReminderState(inv) {
  const log = Array.isArray(inv && inv.reminders) ? inv.reminders : [];
  // Only a reminder that actually left counts as a chase. A failed send must
  // leave the invoice eligible, or one bad evening of connectivity would mean
  // that customer is never chased at all.
  const sent = log.filter(r => r && r.status === 'sent');
  const last = sent.length ? sent[sent.length - 1] : null;
  const snoozedUntil = isIsoDate(inv && inv.remindAfter) ? str(inv.remindAfter) : '';
  return {
    count: sent.length,
    lastAt: last ? Number(last.at) || 0 : 0,
    lastKind: last ? str(last.kind) : '',
    lastStatus: log.length ? str(log[log.length - 1].status) : '',
    snoozedUntil,
  };
}

/**
 * Why this invoice is NOT getting an automatic reminder — or null when it is.
 *
 * Ordered so the answer is the most useful one: a paid invoice reports `paid`
 * rather than `no-email`, because that is what the owner would want to hear.
 */
export function reminderBlockReason(inv, /** @type {{ today?: string, days?: any, now?: any }} */ { today, days, now = Date.now() } = {}) {
  if (!inv) return 'no-invoice';
  const status = str(inv.status) || 'draft';
  if (status === 'paid') return 'paid';
  if (status === 'cancelled') return 'cancelled';
  if (status !== 'sent') return 'not-sent';
  if (!isIsoDate(inv.dueDate)) return 'no-due-date';
  // Card part payments that already cover the whole bill: nothing is owed, even
  // though the invoice was never marked paid (an overpayment waits for a person).
  if (Number(inv.total) > 0 && invoiceAmountOwed(inv) <= 0) return 'paid';

  const state = invoiceReminderState(inv);
  if (state.count > 0) return 'already-chased';
  // Back off after an attempt that did not complete (failed, or still stamped
  // 'sending' by another device): wait a day before trying again, so a bad
  // address can't fill every hourly batch or mail the customer repeatedly.
  const log = Array.isArray(inv.reminders) ? inv.reminders : [];
  const lastTry = log.length ? log[log.length - 1] : null;
  if (lastTry && (lastTry.status === 'failed' || lastTry.status === 'sending')
    && now - (Number(lastTry.at) || 0) < 24 * 60 * 60 * 1000) return 'recent-attempt';
  if (state.snoozedUntil && isIsoDate(today) && str(today) <= state.snoozedUntil) return 'snoozed';
  if (!str(inv.storeEmail)) return 'no-email';

  const late = daysBetween(inv.dueDate, today);
  if (late === null) return 'no-due-date';
  // Strictly greater: "chase after 7 days" should not fire on the seventh day,
  // which is a week to the hour after the date the customer was given.
  const threshold = Number(days) > 0 ? Number(days) : REMINDER_DEFAULTS.days;
  if (late <= threshold) return 'not-late-enough';

  return null;
}

/** How many days past due an invoice is, or null if it isn't (or has no date). */
export function daysLate(inv, today) {
  const late = daysBetween(inv && inv.dueDate, today);
  return late !== null && late > 0 ? late : null;
}

/**
 * The invoices to chase on this run, oldest debt first.
 *
 * Capped because the first run after switching the feature on meets every
 * unpaid invoice at once — and because a mistake that sends five emails is
 * recoverable in a way that one sending fifty is not.
 */
export function dueForReminder(invoices, /** @type {{ today?: string, days?: any, max?: number }} */ { today, days, max = 5 } = {}) {
  const out = [];
  for (const inv of (invoices || [])) {
    if (!reminderBlockReason(inv, { today, days })) out.push(inv);
  }
  out.sort((a, b) => str(a.dueDate).localeCompare(str(b.dueDate)));
  return max > 0 ? out.slice(0, max) : out;
}

/**
 * Is now a decent moment to email a customer?
 *
 * A chasing email timestamped 3am on a Sunday reads as a machine dunning them;
 * the same words on Tuesday morning read as a person following up. Nothing is
 * lost by waiting — the sweep runs again within the hour.
 */
export function canSendNow(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const hour = d.getHours();
  return hour >= SEND_WINDOW.startHour && hour < SEND_WINDOW.endHour;
}

const esc = (s) => escapeHtml(str(s));

/**
 * The first word of a person's name, for a greeting that reads like it was
 * written by a person rather than typed off an invoice — "Hi Paolo," not
 * "Hi Paolo Santalucia,". Skips a one-word title ("Dr.", "Mr.", "Ms.") ahead
 * of a name that has more after it, so "Dr. Santalucia" still greets as
 * "Dr. Santalucia" rather than the unreadable "Dr.". A single-word name comes
 * back unchanged — there is nothing shorter to take.
 */
function firstNameOf(name) {
  const parts = str(name).split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const skipTitle = parts.length > 1 && /^[A-Za-z]{1,4}\.$/.test(parts[0]);
  return skipTitle ? `${parts[0]} ${parts[1]}` : parts[0];
}

/**
 * Who the reminder greets, by first name where the recipient is a person.
 *
 * `storeContact` is always a person — a name typed in specifically as who to
 * write to — so it is shortened outright. `storeName` is shortened only when
 * `billTo` explicitly says the invoice was addressed to a person: billed to a
 * store, `storeName` holds a business name, and "Hi The," out of "The Corner
 * Bookshop" would be worse than the long form it replaced. The explicit stamp
 * only — not invoiceBillToMode's fallback for invoices written before it
 * existed — because that fallback infers "person" from a missing store id
 * alone, which a hand-built invoice object (a test fixture, an import) can
 * trip purely by omitting a field that was never relevant to it.
 */
function greetingName(inv) {
  const contact = str(inv && inv.storeContact);
  if (contact) return firstNameOf(contact) || contact;
  const name = str(inv && inv.storeName);
  const billTo = str(inv && inv.billTo).toLowerCase();
  if (name && billTo === BILL_TO_PERSON) return firstNameOf(name) || name;
  return name || 'there';
}

/**
 * The reminder itself.
 *
 * Written to be read on a phone in ten seconds: who it is from, which invoice,
 * how much, that the invoice is attached, and a way to pay it — in that order,
 * before any prose. The publisher's own message follows, so the tone is
 * theirs rather than mine.
 *
 * Deliberately says nothing about HOW late the invoice is — the attached PDF
 * already carries the due date, and restating "N days ago" in the chasing
 * email reads as a machine counting rather than a person following up.
 *
 * There is no styled "Pay" button: a button that only works when the mail
 * client renders the HTML alternative is one more thing that can go missing,
 * where a plain link in a sentence always reads. `payLink` is named for
 * Stripe only when it demonstrably is one — a book can just as well be set up
 * for PayPal or an Interac e-transfer address, and telling a customer "the
 * Stripe link" when it isn't would simply be wrong.
 *
 * `amountLabel` is passed in already formatted. Currency formatting lives in
 * money.js and depends on the book; this module should not be picking symbols.
 *
 * `attached` says whether a PDF actually made it onto this email — building
 * one can fail (a canvas-rendering edge case), and the email must never claim
 * an attachment that isn't there.
 */
export function buildReminderEmail(inv, /** @type {{ settings?: any, payLink?: string, publisher?: string, amountLabel?: string, attached?: boolean }} */ { settings, payLink = '', publisher = '', amountLabel = '', attached = true } = {}) {
  const cfg = settings && settings.days !== undefined ? settings : reminderSettings(settings);
  const num = str(inv && inv.num) || 'your invoice';
  const who = greetingName(inv);
  const from = str(publisher) || 'Lyricalmyrical Books';
  const amount = str(amountLabel);
  const isStripeLink = /buy\.stripe\.com/i.test(payLink);
  const payWord = isStripeLink ? 'Stripe' : 'payment';

  const subject = `Reminder: invoice ${num}${amount ? ` — ${amount} outstanding` : ''}`;

  const attachedLine = attached ? `I've attached the invoice for your records.` : '';
  const payLead = payLink ? `You can pay using the ${payWord} link below:` : '';

  // Built as whole paragraphs, not individual lines: the pay-link paragraph
  // either appears complete (its lead sentence and the link together) or not
  // at all, and every paragraph gets exactly one blank line around it —
  // joining line-by-line and filtering out blanks would just as easily eat
  // the deliberate spacing between paragraphs that ARE there.
  const paragraphs = [
    `Hi ${who},`,
    `A quick reminder about invoice ${num}${amount ? ` for ${amount}` : ''}.${attachedLine ? ` ${attachedLine}` : ''}`,
    payLink ? `${payLead}\n${payLink}` : '',
    cfg.message,
    `Thank you,\n${from}`,
  ].filter(Boolean);
  const text = paragraphs.join('\n\n');

  const html = `<div style="font-family:Georgia,'Times New Roman',serif;font-size:15px;line-height:1.6;color:#2a2520;max-width:520px;">
  <p>Hi ${esc(who)},</p>
  <p>A quick reminder about invoice <strong>${esc(num)}</strong>${amount ? ` for <strong>${esc(amount)}</strong>` : ''}.${attachedLine ? ` ${esc(attachedLine)}` : ''}</p>
  ${payLink ? `<p>${esc(payLead)}<br><a href="${esc(payLink)}">${esc(payLink)}</a></p>` : ''}
  <p>${esc(cfg.message)}</p>
  <p style="margin-top:22px;">Thank you,<br>${esc(from)}</p>
</div>`;

  return { subject, text, html };
}

/**
 * The card in the corner after a run. Null when there is nothing to report —
 * the common case by far, and a card saying "0 reminders sent" every hour is
 * how a person learns to ignore that corner of the screen.
 */
export function describeReminderSweep({ sent = 0, failed = 0 } = {}) {
  if (!sent && !failed) return null;

  if (!sent) {
    return {
      title: `${failed} reminder${failed === 1 ? '' : 's'} could not be sent`,
      detail: 'The email did not go out, so nobody has been chased. Open the invoice to try again.',
      needsReview: true,
    };
  }

  const reminders = `${sent} reminder${sent === 1 ? '' : 's'} sent`;
  return {
    title: reminders,
    detail: failed
      ? `A late invoice was chased for you. ${failed} other${failed === 1 ? '' : 's'} could not be sent — open the invoice to try again.`
      : `A late invoice was chased for you, with a link to pay it.`,
    needsReview: failed > 0,
  };
}

/**
 * What the publisher is told before switching automatic reminders on.
 *
 * The whole point is the number: arming this with a dozen old unpaid invoices
 * on file means a dozen customers hear from you within the hour, and that has
 * to be a decision rather than a surprise.
 */
export function describeReminderArming({ count = 0, days = REMINDER_DEFAULTS.days } = {}) {
  const window = `${days} day${days === 1 ? '' : 's'}`;
  if (!count) {
    return `Chase late invoices automatically? Nothing is late enough to be chased right now — from here on, an invoice gets one reminder once it is more than ${window} past its due date.`;
  }
  return `Chase late invoices automatically? ${count} invoice${count === 1 ? ' is' : 's are'} already more than ${window} past due, so ${count === 1 ? 'that customer' : 'those customers'} will be emailed shortly. After that, each invoice gets one reminder as it falls due.`;
}

// ── THE DAY BEFORE ──────────────────────────────────────────────────────────
//
// The app only learns about money that arrives through the payment link. A shop
// that paid by bank transfer, or handed over cash at a fair, is still "sent"
// here until the publisher marks it paid — and would be chased for money it has
// already handed over. That email is the one this feature must never send.
//
// So: say who is about to be chased while there is still a day to stop it.

/** The day after a 'YYYY-MM-DD' date. UTC, like daysBetween. */
export function nextDay(iso) {
  if (!isIsoDate(iso)) return '';
  const t = Date.parse(`${str(iso)}T00:00:00Z`);
  if (Number.isNaN(t)) return '';
  return new Date(t + 86400000).toISOString().slice(0, 10);
}

/**
 * The invoices that will be chased tomorrow — blocked today, clear tomorrow.
 *
 * Deliberately phrased against reminderBlockReason instead of re-deriving "due
 * date plus threshold". Every route into the queue is then covered for free —
 * the threshold being crossed tonight, a promised-to-pay date lapsing at
 * midnight — and the warning cannot drift from what the sweep will actually do,
 * which is the whole reason both go through one function.
 */
export function dueForReminderTomorrow(invoices, /** @type {{ today?: string, days?: any, now?: any }} */ { today, days, now = Date.now() } = {}) {
  const tomorrowNow = now + 24 * 60 * 60 * 1000;
  const tomorrow = nextDay(today);
  if (!tomorrow) return [];
  const out = [];
  for (const inv of (invoices || [])) {
    if (!reminderBlockReason(inv, { today, days, now })) continue;          // already in today's queue
    if (reminderBlockReason(inv, { today: tomorrow, days, now: tomorrowNow })) continue; // still blocked tomorrow
    out.push(inv);
  }
  out.sort((a, b) => str(a.dueDate).localeCompare(str(b.dueDate)));
  return out;
}

/** The heads-up card. Null at zero — silence is the normal morning. */
export function describeReminderNotice({ count = 0 } = {}) {
  if (!count) return null;
  return {
    title: `${count} invoice${count === 1 ? '' : 's'} will be chased tomorrow`,
    detail: count === 1
      ? 'If they have already paid you outside the app, mark it paid now and no reminder goes out.'
      : 'If any of them have already paid you outside the app, mark them paid now and no reminder goes out.',
  };
}

/**
 * A stand-in invoice for the test email.
 *
 * The point of the test is to read what a customer receives BEFORE arming the
 * feature — which is exactly when there may be nothing late on file to build it
 * from. Dated past the threshold so it reads like a real reminder.
 */
export function sampleReminderInvoice(/** @type {{ today?: string, days?: any }} */ { today, days = REMINDER_DEFAULTS.days } = {}) {
  const due = isIsoDate(today)
    ? new Date(Date.parse(`${str(today)}T00:00:00Z`) - (Number(days) + 3) * 86400000).toISOString().slice(0, 10)
    : '';
  return {
    id: 'inv-sample',
    num: 'INV-SAMPLE-0001',
    status: 'sent',
    dueDate: due,
    storeName: 'The Corner Bookshop',
    storeContact: '',
    storeEmail: 'shop@example.com',
    total: 120,
    _sample: true,
  };
}
