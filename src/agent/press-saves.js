// Behind the named buttons (press-rules.js): what they are checked against, and doing the one thing that was pressed. Each
// job goes through the same function as the button on its own screen, already agreed to. Nothing here asks or retries.
import { dropBookRecord } from '../features/book-catalogue.js';
import { BOOKS, states } from '../core/store.js';
import { campaignsNow, deleteCampaign, getSegmentRecipients, sendCampaignNow } from '../features/customers.js';
import { undoRecordedArtistSettlement } from '../features/dashboard.js';
import { deleteInvoice, sendInvoiceNow } from '../features/invoices.js';
import { chaseInvoiceNow, invoicesAwaitingReminder } from '../features/payment-reminders.js';
import {
  buyQuotedLabels, markLabelRefundArrived, ordersToShip, quoteOrderLabels, quotedLabelProblem, requestLabelRefund,
  transmitCanadaPostManifestHandler
} from '../features/shipping.js';
import { emailArtistForPayment } from '../features/sheets-bridge.js';
import { listArchivedShipments } from '../lib/carriers/canadapost.js';
import { hasBackend } from '../lib/cloud-api.js';
import { reminderSettings } from '../lib/payment-reminders.js';
import { followableUrl } from '../lib/receipt-links.js';
import { EMAIL, letter } from './steps/frame.js';
import { STEP_DOES } from './steps/index-saves.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { isSubmissionApproved } from '../features/author-approvals.js';
import { getInvoiceSettings, saveInvoiceSettingsObj } from '../core/invoice-records.js';

/** Who a newsletter to this group reaches: one line for each address. */
const people = (segment) => [...new Map(getSegmentRecipients(segment).filter((p) => EMAIL.test(String(p?.email || '').trim())).map((p) => [p.email.trim().toLowerCase(), p])).values()];

/** The part of the checks only the named buttons read. */
export function pressFacts() {
  const reminders = reminderSettings(getInvoiceSettings());
  return {
    canMail: hasBackend('mail', sheetsUrl), people, reminderWords: reminders.message, newsletters: campaignsNow(), submissions: window.authorSubmissions || {},
    get reminders() { return { ...reminders, due: invoicesAwaitingReminder(reminders.days) }; },
    get toShip() { return ordersToShip(); },
    get manifest() { return listArchivedShipments().filter((s) => !s.isSimulated && (s.manifestRequired || s.shipmentStatus === 'created')).map((s) => ({ pin: s.pin, order: s.orderNum })); },
    quoteLabels: quoteOrderLabels, labelProblem: quotedLabelProblem,
  };
}

const OK = (said = '', more = {}) => ({ ok: true, said, ...more });
const NO = (problem, unsure = false) => ({ ok: false, unsure, problem: problem || 'It could not be done. Nothing was changed.' });
/** Whether nobody can say if it went through: the line dropped after it was sent. */
const lost = (err) => !(err?.status >= 400 && err.status < 500) && /network|failed to fetch|load failed|timed? ?out|abort|offline/i.test(`${err?.name} ${err?.message}`);
/** A sure no in these words, or not sure at all: then the card says to look before asking again. */
const failed = (err, problem) => (lost(err) ? { ok: false, unsure: true, problem: '' } : NO(problem));
const recordId = (id) => String(id).split(':').slice(2).join(':');
const bookIn = (id) => String(id).split(':')[1];
const invoiceIn = (id) => states[bookIn(id)]?.invoices?.find((i) => String(i.id) === recordId(id));
const carrier = (out) => (out?.ok ? OK() : NO(out?.error, out?.unsure));

const DOES = {
  async email_reminder(p, w) {
    const out = await chaseInvoiceNow(invoiceIn(p.id).id, { asked: true, message: w.words });
    return out.ok ? OK() : failed({ message: out.error }, `The email did not go: ${out.error}.`);
  },
  async email_invoice(p) {
    const { pdf } = await sendInvoiceNow(invoiceIn(p.id).id);
    return OK(pdf ? '' : 'The invoice is in the email itself. Its PDF could not be made, so none is attached.');
  },
  async reminders_on() {
    return saveInvoiceSettingsObj({ ...getInvoiceSettings(), remindAuto: true }) ? OK('Turn them off again any time in Invoices, Settings.') : NO('The setting could not be kept on this device.');
  },
  async send_newsletter(p, w, { segment, onStep }) {
    const to = people(segment);
    const draft = p.id && campaignsNow().find((c) => String(c.id) === recordId(p.id));
    const out = await sendCampaignNow({ subject: w.subject, body: w.words, segment, ...(draft?.replyTo ? { replyTo: draft.replyTo } : {}), draftId: draft?.id || '', recipients: to, onStep: (n) => onStep?.(`${n} of ${to.length} sent`) });
    if (!out.success) return failed({ message: out.problem }, `None of them went: ${out.problem}.`);
    return OK(out.failed ? `${out.success} of ${to.length} went. ${out.failed} did not: ${out.problem}.` : '');
  },
  async ask_author_payment(p) { await emailArtistForPayment({ bookId: p.bookId, asked: true }); return OK(); },
  async buy_labels(p, _w, { onStep }) {
    const { rows, unsure } = await buyQuotedLabels(p.quotes, (n) => onStep?.(`${n} of ${p.quotes.length} done`));
    const bought = rows.filter((r) => r.status === 'bought');
    const links = bought.flatMap((r) => { const url = followableUrl(r.labelUrl); return url ? [{ label: `Open the label for ${r.orderNumber}`, url }] : []; });
    const lines = rows.filter((r) => r.status !== 'bought').map((r) => `Order ${r.orderNumber}: ${r.reason}`).join(' ');
    if (unsure) return { ...NO(`${bought.length} bought. The next one may or may not have been: check it in Shipping before you buy another. ${lines}`.trim(), true), links };
    return bought.length ? OK(lines && `${bought.length} of ${p.quotes.length} bought. ${lines}`, { links }) : NO(lines);
  },
  label_refund: async (p) => carrier(await requestLabelRefund(recordId(p.id), { asked: true })),
  refund_arrived: async (p) => ((await markLabelRefundArrived(recordId(p.id), { asked: true })) ? OK() : NO()),
  canada_post_manifest: async () => carrier(await transmitCanadaPostManifestHandler()),
  async delete_invoice(p) { await deleteInvoice(invoiceIn(p.id).id, { asked: true }); return invoiceIn(p.id) ? NO() : OK(); },
  async delete_newsletter(p) { await deleteCampaign(recordId(p.id), { asked: true }); return OK(); },
  async delete_book(p) { await dropBookRecord(p.bookId, { fresh: true }); return Object.hasOwn(BOOKS, p.bookId) ? NO() : OK(); },
  async approve_author_entry(p) {
    const [bookId, type, ...rest] = String(p.id).split(':').slice(1);
    await window.approveSubmission(type, rest.join(':'), { bookId, asked: true });
    return isSubmissionApproved(states[bookId], type, rest.join(':')) ? OK() : NO('It was not added. Look at it on the book’s own page.');
  },
  async reject_author_entry(p) {
    const [bookId, type, ...rest] = String(p.id).split(':').slice(1);
    return (await window.rejectSubmission(type, rest.join(':'), { bookId, asked: true })) ? OK() : NO('It could not be taken off the list. Check your connection and try again.');
  },
  async undo_settlement(p) {
    const bookId = bookIn(p.id);
    const row = states[bookId].artistPayouts.find((x) => String(x.id) === recordId(p.id));
    await undoRecordedArtistSettlement(bookId, row.id, { asked: true });
    return states[bookId].artistPayouts.find((x) => String(x.id) === recordId(p.id))?.voided ? OK() : NO('A sale it settled has changed since, so nothing was undone.');
  },
};

/** Why nothing can be pressed right now, or "". */
export function pressBlocked() {
  if (isAuthor() || !isPublisherSession()) return 'Only the publisher can press this.';
  return navigator.onLine ? '' : 'You are offline. This one needs a connection.';
}
/**
 * Do the one thing, once. `{ ok, said, links }`, or `{ ok: false, unsure, problem }`: unsure when nobody can say whether
 * it went through, so it is never offered again by itself.
 */
export async function doPress(press, plan, more = {}) {
  const typed = Object.fromEntries((plan.edit || []).map((f) => [f.name, letter(f.value, f.max)]));
  try {
    return await (DOES[press.do] || STEP_DOES[press.do])(press, typed, { ...more, plan });
  } catch (e) {
    console.error('Assistant: a named button did not finish', e);
    return failed(e, e?.message);
  }
}
