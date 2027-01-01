// Chasing a late invoice: the automatic reminder, the heads-up the day before,
// the review list, the test email, and the by-hand buttons on an invoice.
import { BOOKS, states } from '../core/store.js';
import { personHtml } from './bento.js';
import { buildInvoicePdfAttachment, currentViewInvoiceId, invoiceShownPayLink } from './invoices.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { localDayPlus, today } from '../lib/calendar-day.js';
import { hasBackend } from '../lib/cloud-api.js';
import { escapeHtml } from '../lib/html.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { confirmDialog, openM, promptDialog } from '../lib/modal.js';
import { fmt, fmtD } from '../lib/money.js';
import {
  buildReminderEmail, canSendNow, daysLate, describeReminderNotice, describeReminderSweep, dueForReminder,
  dueForReminderTomorrow, invoiceReminderState, reminderBlockReason, reminderSettings, sampleReminderInvoice,
} from '../lib/payment-reminders.js';
import { storageRead } from '../lib/safe-storage.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { startWatch } from '../lib/watch-schedule.js';
import { on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { isTestBookId } from '../core/test-books.js';
import { getInvoiceSettings, invoiceHome, invoiceOwnerBook } from '../core/invoice-records.js';
import { sendSingleEmailViaBackend } from './send-email.js';
import { screens } from '../core/screens.js';

// ── CHASING A LATE INVOICE ──────────────────────────────────────────────────
//
// The counterpart to the Stripe payment check: that one notices money arriving, this one
// notices it not arriving. When an invoice is more days past due than the
// publisher chose, the customer gets one polite email with a link to pay it.
//
// Deliberately started AFTER the Stripe sweep at boot, and it re-reads each
// invoice's status the moment before sending: chasing somebody for an invoice
// they paid an hour ago is worse than not chasing them at all.
//
// Every judgement — who qualifies, what it says, whether now is a decent hour —
// lives in lib/payment-reminders.js. This part touches the network and the
// store, so it is kept to the wiring (tests/payment-reminders-screen.test.js runs it).

const REMINDER_WATCH_INTERVAL_MS = 60 * 60 * 1000;
/** Sends per run, and per day. A mistake that mails five people is survivable. */
const REMINDER_MAX_PER_RUN = 5;
const REMINDER_MAX_PER_DAY = 20;
const REMINDER_DAY_KEY = 'lm-invoice-reminder-day';

let _reminderWatchStarted = false;
let _reminderSweeping = false;

/** How many were sent today, from this browser. Resets when the date changes. */
function reminderDayCount() {
  try {
    const raw = JSON.parse(storageRead(REMINDER_DAY_KEY) || '{}');
    return raw && raw.day === today() ? (Number(raw.count) || 0) : 0;
  } catch (_) { return 0; }
}

function bumpReminderDayCount(by = 1) {
  try {
    localStorage.setItem(REMINDER_DAY_KEY, JSON.stringify({ day: today(), count: reminderDayCount() + by }));
  } catch (_) { /* private mode — the per-invoice log is the real guard */ }
}

/**
 * Every unpaid bill that could be chased by hand, soonest-due first.
 *
 * Wider than invoicesAwaitingReminder on purpose: that one answers "who does
 * the automatic sweep owe an email to today", which is nobody at all until
 * something is past its due date. This one answers "which real bill is
 * outstanding" — what the test email needs so it reads with a live customer,
 * a live amount and a live payment link rather than a made-up one.
 */
function invoicesChaseable() {
  const out = [];
  for (const bookId of Object.keys(states || {})) {
    if (isTestBookId(bookId)) continue;
    for (const inv of ((states[bookId] || {}).invoices || [])) {
      if (!inv || inv.status !== 'sent') continue;
      if (!String(inv.storeEmail || '').trim()) continue;
      out.push({ bookId, inv });
    }
  }
  out.sort((a, b) => {
    const da = String(a.inv.dueDate || '');
    const db = String(b.inv.dueDate || '');
    return da < db ? -1 : (da > db ? 1 : 0);
  });
  return out;
}

/**
 * Every invoice across every book that would be chased right now.
 *
 * Used both by the sweep and by the confirmation shown when the feature is
 * switched on, so the number the publisher is warned about is the number that
 * actually goes out.
 */
function invoicesAwaitingReminder(days, max = 0) {
  const out = [];
  for (const bookId of Object.keys(states || {})) {
    if (isTestBookId(bookId)) continue;
    const due = dueForReminder((states[bookId] || {}).invoices || [], { today: today(), days, max: 0 });
    for (const inv of due) out.push({ bookId, inv });
  }
  out.sort((a, b) => {
    const da = String(a.inv.dueDate || '');
    const db = String(b.inv.dueDate || '');
    return da < db ? -1 : (da > db ? 1 : 0);
  });
  return max > 0 ? out.slice(0, max) : out;
}

/** The amount still owed (total less card part payments), in the invoice's own currency. */
function invoiceAmountLabel(inv) {
  const book = invoiceOwnerBook(inv);
  return fmt(invoiceAmountOwed(inv), inv.currency || (book && book.currency) || '');
}

/**
 * Send one reminder and write down that it happened.
 *
 * Stamped BEFORE the network call, deliberately. Two devices with the app open
 * would otherwise both find the same invoice unchased and both email it; a
 * stamp that lands first means the second one sees `already-chased`. The cost
 * of that order is a reminder recorded as `failed` when the send throws, which
 * shows on the invoice and can be retried by hand — much the better failure.
 */
async function sendInvoiceReminder(inv, bookId, { kind = 'auto', message = '' } = {}) {
  const s = states[bookId];
  if (!s || !inv) return { ok: false, error: 'missing invoice' };
  const to = String(inv.storeEmail || '').trim();
  if (!to) return { ok: false, error: 'no email address' };

  const entry = { at: Date.now(), kind, to, status: 'sending', error: '' };
  changeBook(bookId, 'Reminder going out', () => {
    inv.reminders = Array.isArray(inv.reminders) ? inv.reminders : [];
    inv.reminders.push(entry);
  });

  const settings = getInvoiceSettings();
  // Built before the email copy, so the copy can say "I've attached the
  // invoice" only when one genuinely made it — a render failure must not stop
  // the reminder going out, just stop it claiming an attachment it lacks.
  const attachment = await buildInvoicePdfAttachment(inv);
  const mail = buildReminderEmail(inv, {
    settings: { ...reminderSettings(settings), ...(message ? { message } : {}) },
    payLink: invoiceShownPayLink(inv) || '',
    publisher: settings.name || 'Lyricalmyrical Books',
    amountLabel: invoiceAmountLabel(inv),
    attached: !!attachment,
  });

  try {
    await sendSingleEmailViaBackend(to, mail.subject, mail.text, settings.email || '', mail.html, null, false, attachment ? [attachment] : null);
    changeBook(bookId, 'Reminder sent', () => { entry.status = 'sent'; });
    bumpReminderDayCount(1);
    return { ok: true };
  } catch (error) {
    const why = String((error && error.message) || error || 'send failed').slice(0, 200);
    changeBook(bookId, 'Reminder not sent', () => { entry.status = 'failed'; entry.error = why; });
    return { ok: false, error: why };
  }
}

async function sweepPaymentReminders() {
  if (_reminderSweeping) return null;
  const cfg = reminderSettings(getInvoiceSettings());
  if (!cfg.auto) return null;
  if (!hasBackend('mail', sheetsUrl)) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  if (!canSendNow(new Date())) return null;

  const remainingToday = REMINDER_MAX_PER_DAY - reminderDayCount();
  if (remainingToday <= 0) return null;

  const batch = invoicesAwaitingReminder(cfg.days, Math.min(REMINDER_MAX_PER_RUN, remainingToday));
  if (!batch.length) return null;

  _reminderSweeping = true;
  let sent = 0, failed = 0;
  try {
    for (const { bookId, inv } of batch) {
      // Re-asked immediately before sending: the Stripe sweep runs on its own
      // clock and may have settled this very invoice since the batch was built.
      if (reminderBlockReason(inv, { today: today(), days: cfg.days })) continue;
      const res = await sendInvoiceReminder(inv, bookId, { kind: 'auto' });
      if (res.ok) sent++; else failed++;
    }
  } finally {
    _reminderSweeping = false;
  }

  if (sent || failed) {
    const said = describeReminderSweep({ sent, failed });
    if (said) {
      pushAppAlert({
        id: 'invoice-reminders',
        icon: '⏰',
        title: said.title,
        detail: said.detail,
        tone: said.needsReview ? SYNC_TONES.FAILED : '',
        actionLabel: 'Open invoices',
        action: ['switchTab', 'consignment'],
      });
    }
    screens.renderInvoices();
  }
  return { sent, failed };
}

// ── THE DAY BEFORE ──────────────────────────────────────────────────────────
//
// The sweep above only knows about money that arrived through the payment link.
// A shop that paid by bank transfer, or handed cash over at a fair, is still
// "sent" here until it is marked paid — and would be chased for money already
// handed over. So before any of that happens, say who is about to be chased
// while there is still a day to stop it.

const REMINDER_NOTICE_KEY = 'lm-invoice-reminder-notice';

/** Has the heads-up already been given today, from this browser? */
function reminderNoticeShownToday() {
  try { return storageRead(REMINDER_NOTICE_KEY) === today(); }
  catch (_) { return false; }
}

function markReminderNoticeShown() {
  try { localStorage.setItem(REMINDER_NOTICE_KEY, today()); }
  catch (_) { /* private mode — a repeated card is the harmless failure here */ }
}

/** Everything across every book that tomorrow's sweep would chase. */
function invoicesDueTomorrow(days) {
  const out = [];
  for (const bookId of Object.keys(states || {})) {
    if (isTestBookId(bookId)) continue;
    for (const inv of dueForReminderTomorrow((states[bookId] || {}).invoices || [], { today: today(), days })) {
      out.push({ bookId, inv });
    }
  }
  out.sort((a, b) => {
    const da = String(a.inv.dueDate || '');
    const db = String(b.inv.dueDate || '');
    return da < db ? -1 : (da > db ? 1 : 0);
  });
  return out;
}

/**
 * The morning heads-up.
 *
 * Runs whatever the hour, unlike the sweep: this sends nothing, and the whole
 * point is that it is waiting before the 9am send window opens. Once per
 * calendar day, so an app left open all day doesn't repaint it hourly.
 */
function noticeUpcomingReminders() {
  const cfg = reminderSettings(getInvoiceSettings());
  // A warning about automatic chasing is noise when nothing will be sent.
  if (!cfg.auto) return null;
  if (reminderNoticeShownToday()) return null;

  const batch = invoicesDueTomorrow(cfg.days);
  if (!batch.length) return null;

  const said = describeReminderNotice({ count: batch.length });
  if (!said) return null;
  pushAppAlert({
    id: 'invoice-reminders-tomorrow',
    icon: '📋',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.PENDING,
    actionLabel: 'Review them',
    action: ['openReminderReview'],
  });
  markReminderNoticeShown();
  return { count: batch.length };
}

// ── THE REVIEW LIST ─────────────────────────────────────────────────────────
// Who is about to be chased, with the two ways out of it: this one already
// paid, or this one has promised a date. Both call the existing behaviour —
// there is exactly one writer of `inv.status = 'paid'` in this app and this
// list must not become the second.

function openReminderReview() {
  renderReminderReview();
  openM('reminder-review');
}

function renderReminderReview() {
  const host = $('reminder-review-body');
  if (!host) return;
  const cfg = reminderSettings(getInvoiceSettings());
  const batch = invoicesDueTomorrow(cfg.days);
  const count = $('reminder-review-count');

  if (!batch.length) {
    if (count) count.textContent = 'Nothing waiting';
    host.innerHTML = `<div class="empty-state"><div class="e-icon">✅</div><strong>Nobody to chase</strong><p>Invoices appear here the day before the app would send a reminder.</p></div>`;
    return;
  }

  if (count) count.textContent = `${batch.length} invoice${batch.length === 1 ? '' : 's'} · chased tomorrow`;
  const manyBooks = new Set(batch.map(r => r.bookId)).size > 1;
  host.innerHTML = `<div class="rr-list">${batch.map(({ bookId, inv }) => {
    const late = daysLate(inv, today()) || 0;
    const book = BOOKS[bookId];
    return `<div class="rr-row">
        ${personHtml(inv.storeName)}
        <div class="rr-who"><strong>${escapeHtml(inv.storeName) || 'No name'}</strong><span>${escapeHtml(inv.storeEmail) || 'No email address'}${manyBooks && book ? ' · ' + escapeHtml(book.title) : ''}</span></div>
        <div class="rr-inv"><strong class="mono-num">${escapeHtml(invoiceAmountLabel(inv))}</strong><span>${escapeHtml(inv.num)}, due ${escapeHtml(fmtD(inv.dueDate))}</span></div>
        <span class="rr-late">${late} day${late === 1 ? '' : 's'} late</span>
        <div class="rr-act">
          <button type="button" class="btn" ${on.click('reminderReviewHoldOff', String(inv.id))} title="They told you when they'll pay. No reminder goes out before then.">Hold off</button>
          <button type="button" class="btn" ${on.click('reminderReviewMarkPaid', String(inv.id))} title="They already paid. Settle it and send nothing.">Paid</button>
        </div>
      </div>`;
  }).join('')}</div>`;
}

/** Settle one from the list — the same payment form the invoice view uses. */
function reminderReviewMarkPaid(id) {
  const { inv, bookId } = invoiceHome(id);
  if (!inv || inv.status === 'paid') return;
  screens.openConsignPayment({ kind: 'invoice', id: inv.id, bookId, after: () => renderReminderReview() });
}

/** Hold off on one from the list, on a date they gave you. */
async function reminderReviewHoldOff(id) {
  const { inv, bookId } = invoiceHome(id);
  if (!inv) return;
  const suggested = inv.remindAfter || localDayPlus(14);
  const picked = await promptDialog(
    `When did ${inv.storeName || 'they'} say they would pay ${inv.num}? No reminder goes out before then.`,
    suggested,
    { title: 'Promised to pay', okLabel: 'Save date', inputType: 'date' },
  );
  if (picked === null) return;
  const value = String(picked).trim();
  if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { showToast('That is not a date I can read', 'warn'); return; }
  holdInvoiceReminders(inv, bookId, value);
  renderReminderReview();
  showToast(value ? `✓ Holding off on ${inv.num} until ${fmtD(value)}` : `✓ ${inv.num} is back in the chasing list`);
}

/**
 * Send the reminder to yourself.
 *
 * Reads the settings out of the FORM rather than out of storage, so the wording
 * can be tweaked and re-tested without saving first — the point is to read what
 * a customer would receive before any customer does.
 *
 * Writes nothing at all: no reminder logged, no daily count, no state saved. A
 * test is not a chase, and an invoice borrowed as the sample must not fall out
 * of the queue because it was previewed.
 */
async function sendTestReminderEmail() {
  if (!hasBackend('mail', sheetsUrl)) { showToast('Connect email delivery in Settings first', 'warn'); return; }

  const stored = getInvoiceSettings();
  const cfg = reminderSettings({
    remindAuto: true,
    remindDays: $('ivs-remind-days') ? $('ivs-remind-days').value : stored.remindDays,
    remindMsg: $('ivs-remind-msg') ? $('ivs-remind-msg').value : stored.remindMsg,
  });

  let to = ($('ivs-email') ? $('ivs-email').value : stored.email || '').trim();
  if (!to) {
    const asked = await promptDialog(
      'Where should the test go? Nobody else receives it.',
      '',
      { title: 'Send me a test reminder', okLabel: 'Send', placeholder: 'you@email.com', inputType: 'email' },
    );
    if (asked === null) return;
    to = String(asked).trim();
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { showToast('That does not look like an email address', 'warn'); return; }

  // The whole point of the test is to read what a customer will receive, so it
  // is built from a real outstanding bill wherever one exists — real store,
  // real amount, real payment link, real PDF. Preference order is how close
  // the invoice is to actually being chased: already due a reminder, chased
  // tomorrow, then any bill still waiting to be paid. The invented sample is
  // the last resort, for a fresh app with nothing outstanding on file.
  const real = invoicesAwaitingReminder(cfg.days, 1)[0]
    || invoicesDueTomorrow(cfg.days)[0]
    || invoicesChaseable()[0]
    || null;
  const inv = real ? real.inv : sampleReminderInvoice({ today: today(), days: cfg.days });
  // Works for the sample too: with no id to locate, invoiceOwnerBook falls back
  // to the book on screen, so the amount reads in the currency she works in.
  const amountLabel = invoiceAmountLabel(inv);

  const attachment = await buildInvoicePdfAttachment(inv);
  // A real invoice carries its own live link and nothing else will do — an
  // example link pasted into a real bill's email is precisely the thing this
  // test exists to catch. If it comes back empty, the test still goes out and
  // says so, because that missing link is the finding.
  const livePayLink = real ? (invoiceShownPayLink(inv) || '') : 'https://buy.stripe.com/example';
  const mail = buildReminderEmail(inv, {
    settings: cfg,
    payLink: livePayLink,
    publisher: ($('ivs-name') ? $('ivs-name').value : stored.name) || 'Lyricalmyrical Books',
    amountLabel,
    attached: !!attachment,
  });

  showToast('Sending your test reminder…');
  try {
    await sendSingleEmailViaBackend(to, `[TEST] ${mail.subject}`, mail.text, stored.email || '', mail.html, null, false, attachment ? [attachment] : null);
    // Name the bill it was built from: the publisher asked for this to read
    // with live details, so say which live details arrived.
    const said = real
      ? `reads as ${inv.num} for ${inv.storeName || 'that customer'}${livePayLink ? '' : ' — but that invoice has no payment link, so the email has nothing to pay with'}`
      : 'using a sample invoice — nothing is outstanding to build it from';
    showToast(`✓ Test reminder sent to ${to} — ${said}`, livePayLink || !real ? 'ok' : 'warn', 7000);
  } catch (error) {
    showToast(`Could not send the test: ${String((error && error.message) || error)}`, 'err', 5000);
  }
}

function startPaymentReminderWatch() {
  if (_reminderWatchStarted || typeof window === 'undefined') return;
  _reminderWatchStarted = true;
  // The heads-up first: it sends nothing, runs at any hour, and its whole
  // purpose is to be waiting before the sweep's send window opens.
  startWatch(() => { noticeUpcomingReminders(); sweepPaymentReminders(); }, { intervalMs: REMINDER_WATCH_INTERVAL_MS });
}

/**
 * Chase one invoice now, whatever the automatic setting says.
 *
 * The single by-hand chase path in this app. Both the button on the open
 * invoice and the one-click button on each unpaid row come through here, so a
 * reminder sent from the list passes exactly the same guards — already paid,
 * cancelled, no email, no sheet — and is logged exactly the same way as one
 * sent from the invoice itself. Two copies of this would eventually differ,
 * and the way they would differ is an email chasing somebody who already paid.
 *
 * `asked`: agreed on the assistant's own button, which said the same things.
 * `message` is that email's own middle paragraph, in place of the usual one.
 */
async function chaseInvoiceNow(id, { asked = false, message = '' } = {}) {
  const { inv, bookId } = invoiceHome(id);
  if (!inv) return { ok: false, error: 'missing invoice' };
  // Belt and braces with the hidden buttons above: this is callable from the
  // console and from a stale modal, and the cost of getting it wrong is an
  // email chasing a customer who already paid.
  if (inv.status === 'paid') { showToast(`${inv.num} is already paid — nothing to chase`, 'warn'); return { ok: false, error: 'already paid' }; }
  if (inv.status === 'cancelled') { showToast(`${inv.num} was cancelled — nothing to chase`, 'warn'); return { ok: false, error: 'cancelled' }; }
  if (inv.status === 'draft') { showToast(`${inv.num} has not been sent yet — send it before chasing it`, 'warn'); return { ok: false, error: 'draft' }; }
  const to = String(inv.storeEmail || '').trim();
  if (!to) { showToast('No email address on this invoice — add one to remind them', 'warn'); return { ok: false, error: 'no email address' }; }
  if (!hasBackend('mail', sheetsUrl)) { showToast('Connect email delivery in Settings first', 'warn'); return { ok: false, error: 'sheet not connected' }; }

  const state = invoiceReminderState(inv);
  const already = state.count
    ? `You have already reminded them ${state.count === 1 ? 'once' : `${state.count} times`}. `
    : '';
  const late = daysLate(inv, today());
  const lateSaid = late ? `${late} day${late === 1 ? '' : 's'} past due. ` : '';
  // From the list this is one press away from a bill that isn't late yet, or
  // one somebody has already promised to pay — both are the publisher's call
  // to make, but neither should be made without being told.
  const earlySaid = (!late && inv.dueDate && inv.dueDate > today()) ? `Not due until ${fmtD(inv.dueDate)}. ` : '';
  const promisedSaid = (state.snoozedUntil && today() <= state.snoozedUntil)
    ? `They promised to pay by ${fmtD(state.snoozedUntil)}. `
    : '';
  if (!asked && !(await confirmDialog(
    `${lateSaid}${earlySaid}${promisedSaid}${already}Email ${to} a reminder about ${inv.num}, with a link to pay it?`,
    { okLabel: 'Send reminder', title: 'Remind this customer' },
  ))) return { ok: false, error: 'cancelled by user' };

  showToast('Sending reminder…');
  const res = await sendInvoiceReminder(inv, bookId, { kind: 'manual', message });
  screens.renderInvoices();
  if (res.ok) showToast(`✓ Reminder sent to ${to}`);
  else showToast(`Reminder failed: ${res.error}`, 'err', 5000);
  return res;
}

/** Chase the invoice that is open on screen. */
async function remindInvoiceFromView() {
  if (!currentViewInvoiceId) return;
  const id = currentViewInvoiceId;
  await chaseInvoiceNow(id);
  // Repaint the invoice only if it is still the one on screen — the send is
  // slow enough for the publisher to have moved on to another bill.
  if (currentViewInvoiceId === id) screens.viewInvoice(id);
}

/**
 * Chase straight from the invoice list — one press per unpaid bill.
 *
 * The pressed button goes quiet for the duration: the send takes a couple of
 * seconds through the sheet, and without this the row looks untouched, which
 * invites a second press and a second email to the same customer.
 */
async function remindInvoiceFromList(id) {
  const btn = $(`inv-chase-${id}`);
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Sending…'; }
  try {
    await chaseInvoiceNow(id);
  } finally {
    // renderInvoices() usually replaces the row outright; this only matters
    // when the chase stopped before it (declined, or a guard said no).
    const still = $(`inv-chase-${id}`);
    if (still && still === btn) { still.disabled = false; still.textContent = label; }
  }
}

/**
 * "They said they'd pay on the 15th" — hold off until then.
 *
 * Worth its own control rather than switching the whole feature off: the
 * customer who answered you is exactly the one who should stop being chased,
 * and everybody else should carry on being chased.
 */
function holdInvoiceReminders(inv, bookId, day) {
  const { saved } = changeBook(bookId, 'Reminders held', () => { inv.remindAfter = day; });
  screens.renderInvoices();
  return saved;
}
async function snoozeInvoiceFromView() {
  if (!currentViewInvoiceId) return;
  const { inv, bookId } = invoiceHome(currentViewInvoiceId);
  if (!inv) return;
  const suggested = inv.remindAfter || (() => {
    return localDayPlus(14);
  })();
  const picked = await promptDialog(
    `When did ${inv.storeName || 'they'} say they would pay ${inv.num}? No reminder goes out before then. Clear the date to start chasing again.`,
    suggested,
    { title: 'Promised to pay', okLabel: 'Save date', inputType: 'date' },
  );
  if (picked === null) return;
  const value = String(picked).trim();
  if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { showToast('That is not a date I can read', 'warn'); return; }
  holdInvoiceReminders(inv, bookId, value);
  screens.viewInvoice(currentViewInvoiceId);
  showToast(value ? `✓ Holding off on ${inv.num} until ${fmtD(value)}` : `✓ ${inv.num} is back in the chasing list`);
}

export {
  chaseInvoiceNow,
  holdInvoiceReminders,
  invoicesAwaitingReminder,
  noticeUpcomingReminders,
  openReminderReview,
  remindInvoiceFromList,
  remindInvoiceFromView,
  reminderReviewHoldOff,
  reminderReviewMarkPaid,
  sendTestReminderEmail,
  snoozeInvoiceFromView,
  startPaymentReminderWatch,
  sweepPaymentReminders,
};
