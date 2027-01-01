// What the buttons about invoices, artists and receipts do. Each one that writes a record goes through the step the desktop
// uses: features/invoices.js, payment-reminders.js, dashboard.js, author-settling.js and review-inbox.js.
import { screens } from '../../core/screens.js';
import { BOOKS, states } from '../../core/store.js';
import { confirmDialog } from '../../lib/modal.js';
import { askAuthorForPayLink } from '../../features/author-money.js';
import { keepArtistPaymentLink } from '../../features/author-owed.js';
import { markArtistTransferReceived, settleArtistTransferKeepAll, settleArtistTransferKeepShare } from '../../features/author-settling.js';
import { dropArtistPayout, editArtistPayout, keepArtistPayout, keepArtistSettlement, undoRecordedArtistSettlement } from '../../features/dashboard.js';
import { copyInvoicePayLink, deleteInvoice, downloadInvoicePDF, duplicateInvoiceFromView, openCreateInvoice, pointAtInvoice, printInvoice, sendInvoiceFromView } from '../../features/invoices.js';
import { chaseInvoiceNow, holdInvoiceReminders } from '../../features/payment-reminders.js';
import { pressReview, reviewQueueSnapshot } from '../../features/review-inbox.js';
import { receipts } from '../../features/receipts-door.js';
import { shippingScreen } from '../../features/shipping-door.js';
import { pickProfitBook } from '../../features/profit-settings.js';
import { openSettingsSection } from '../../features/settings-home.js';
import { canOffset, clearPayout, payoutOf, statementOf } from './artist.js';
import { inBook, quietly } from './frame.js';
import { invoiceBook, keepInvoicePaid } from './invoice.js';
import { S, shortDate, typed } from './kit.js';
import { localDayPlus } from '../../lib/calendar-day.js';
import { back, backTo, closeSheet, go, hashOf, top } from './nav.js';
import { once } from './press-tax.js';
import { alone, redraw, saved, say, whenAt } from './shell.js';

const off = () => document.getElementById('toast')?.classList.remove('show');
/** The app's own invoice steps work on the one that is open. @param {string} id @param {(inv: any, bookId: string) => any} run */
function onInvoice(id, run) {
  const r = invoiceBook(id);
  if (!r) { say('That invoice isn’t here any more.', { bad: true }); return; }
  inBook(r.bookId, () => { pointAtInvoice(r.inv.id); void Promise.resolve(run(r.inv, r.bookId)).then(redraw, (e) => { console.error(e); redraw(); }); });
}
/** @param {string} text */
export const copy = (text) => navigator.clipboard.writeText(text).then(() => say('Copied'), () => say('This phone didn’t let the app copy it.', { bad: true }));

/** The phone's own share list, or a copy where it has none. @param {string} title @param {string} text */
export async function share(title, text) {
  try { if (typeof navigator.share === 'function') { await navigator.share({ title, text }); return; } } catch (e) { if (/** @type {Error} */ (e)?.name === 'AbortError') return; }
  await copy(text);
}

/** Opened by openPhoneTool, next to the ones in press.js. @type {Record<string, (...args: any[]) => void>} */
export const MONEY_TOOLS = {
  'change-invoice': (id) => onInvoice(id, (inv) => openCreateInvoice(null, inv.id)),
  'pdf-invoice': (id) => onInvoice(id, () => downloadInvoicePDF()),
  'print-invoice': (id) => onInvoice(id, () => printInvoice()),
  'link-invoice': (id) => onInvoice(id, () => copyInvoicePayLink()),
  'copy-invoice': (id) => onInvoice(id, () => duplicateInvoiceFromView()),
  'paid-invoice-other': (id) => onInvoice(id, (inv, bookId) => screens.openConsignPayment({ kind: 'invoice', id: inv.id, bookId, after: redraw })),
  'ask-link': (bookId) => inBook(bookId, () => askAuthorForPayLink()),
  'share-of': (bookId) => { openSettingsSection('profit'); pickProfitBook(bookId); },
  // Its form is a part of the book's own page, so that page has to be the one on screen.
  'change-payout': (bookId, payoutId) => {
    go(hashOf('page', `dashboard/${bookId}`));
    once(() => {
      if (!document.getElementById('tab-dashboard')?.classList.contains('active') || !document.getElementById(`artist-payout-form-${bookId}`)) return false;
      quietly(() => { void editArtistPayout(bookId, payoutId).then(() => document.getElementById(`artist-payout-form-${bookId}`)?.scrollIntoView?.({ block: 'center' })); });
      return true;
    });
  },
  'copy-settlement': (bookId, payoutId) => { void copy((states[bookId]?.artistPayouts || []).find((/** @type {any} */ p) => String(p.id) === payoutId)?.settlement?.statement || ''); },
  'copy-statement': (bookId) => { void copy(statementOf(bookId)); },
  'share-statement': (bookId) => { void share(`Statement, ${BOOKS[bookId].title}`, statementOf(bookId)); },
  'receipts-many': () => { void receipts.call('openBatchExpenseModal', 'business'); },
  'label-amount': (key) => onLabel(key, 'openPostageAmountEditor'),
  'label-order': (key) => onLabel(key, 'openRecoverWebsiteOrder'),
};
/** @param {string} key @param {string} what */
const onLabel = (key, what) => { const ref = reviewQueueSnapshot().rows.get(key)?.entry?.expense.ref; if (ref) void shippingScreen.call(what, ref); };

// ── Invoices ───────────────────────────────────────────

/** Asks first, with who it goes to, in the app's own words. @param {string} id */
export function phoneSendInvoice(id) { onInvoice(id, () => sendInvoiceFromView()); }
/** @param {string} id */
export function phoneRemind(id) { onInvoice(id, (inv) => chaseInvoiceNow(inv.id)); }
/** @param {string} id */
export function phoneInvoicePaid(id) {
  if (!keepInvoicePaid(id)) { closeSheet(() => MONEY_TOOLS['paid-invoice-other'](id)); return; }
  closeSheet(() => { redraw(); say('Paid. Written down.'); });
}
/** @param {string} id @param {string} how 'off' starts the reminders again */
export function phoneHoldInvoice(id, how) {
  const day = how === 'off' ? '' : S.typed[`hold:${id}`] || invoiceBook(id)?.inv.remindAfter || localDayPlus(14);
  delete S.typed[`hold:${id}`];
  closeSheet(() => onInvoice(id, (inv, bookId) => { const was = inv.remindAfter || ''; void holdInvoiceReminders(inv, bookId, day); saved(day ? `No reminder before ${shortDate(day)}` : 'Reminders are on again', () => { void holdInvoiceReminders(inv, bookId, was); }); }));
}
/** @param {string} id */
export function phoneDropInvoice(id) {
  closeSheet(() => onInvoice(id, async (inv) => { await deleteInvoice(inv.id); if (!invoiceBook(id)) back(); }));
}

// ── Artists ────────────────────────────────────────────

/** @param {string} bookId */
export const phonePayArtist = (bookId) => alone(`payout:${bookId}`, () => payArtist(bookId));
/** @param {string} bookId */
async function payArtist(bookId) {
  const p = payoutOf(bookId);
  if (!p || !(p.amount > 0 || canOffset(p))) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date)) { say('Pick the day first.', { bad: true }); return; }
  const how = { date: p.date, method: p.method, notes: p.notes };
  /** @type {() => void} */
  let undo;
  if (p.whole) {
    const record = await keepArtistSettlement(bookId, p.plan, how);
    if (!record) { redraw(); say('The balance changed just now. Check it, then try again.', { bad: true }); return; }
    undo = () => { void undoRecordedArtistSettlement(bookId, record.id, { asked: true }).then(() => { off(); redraw(); }); };
  } else {
    const id = await keepArtistPayout(bookId, { ...how, amount: p.amount });
    undo = () => { void dropArtistPayout(bookId, id).then(redraw); };
  }
  clearPayout(bookId); off();
  whenAt('artist', () => saved('Written down. No money moved.', undo));
  backTo('artist', bookId);
}
/** @param {string} bookId @param {string} payoutId */
export function phoneDropPayout(bookId, payoutId) {
  closeSheet(async () => {
    const p = (states[bookId]?.artistPayouts || []).find((/** @type {any} */ x) => String(x?.id) === payoutId);
    if (!p) return;
    if (p.settlement) { await undoRecordedArtistSettlement(bookId, payoutId); redraw(); return; }
    if (!(await confirmDialog('Delete this payment? Only the record goes. No money moves.', { danger: true, okLabel: 'Delete it' }))) return;
    await dropArtistPayout(bookId, payoutId);
    redraw(); say('Deleted');
  });
}
/** What became of the money for a copy the artist sold. @param {string} bookId @param {string} transferId @param {string} how */
export function phoneHeld(bookId, transferId, how) {
  const t = (states[bookId]?.artistTransfers || []).find((/** @type {any} */ x) => String(x?.id) === transferId);
  closeSheet(async () => {
    if (!t) { redraw(); return; }
    if (how === 'all') { if (!(await confirmDialog(`Did ${BOOKS[bookId].author || 'the artist'} send you the whole amount?`, { okLabel: 'Yes, all of it' }))) return; markArtistTransferReceived(t.id, bookId); } else if (how === 'share') await settleArtistTransferKeepShare(t.id, { bookId }); else await settleArtistTransferKeepAll(t.id, { bookId });
    redraw();
  });
}
/** @param {string} bookId */
export function phoneArtistLink(bookId) {
  const key = `paylink:${bookId}`, was = states[bookId]?.artistPaymentLink || '', link = typed(key, was).trim();
  if (link && !/^https?:\/\/\S+\.\S+$/i.test(link)) { say('That doesn’t look like a web address.', { bad: true }); return; }
  delete S.typed[key];
  void keepArtistPaymentLink(bookId, link);
  closeSheet(() => { redraw(); saved('Saved', () => { void keepArtistPaymentLink(bookId, was); }); });
}

// ── Receipts ───────────────────────────────────────────

/** One of the review inbox's own buttons. Back to the list once this one has left it. @param {string} what @param {string} key */
export const phoneReview = (what, key) => alone(`review:${key}`, async () => {
  await pressReview(what, key);
  if (key && top()?.place.screen === 'receipt' && !reviewQueueSnapshot().rows.has(key)) back(); else redraw();
});
/** @param {string} key @param {string} number */
export const phoneReviewOrder = (key, number) => alone(`review:${key}`, async () => { await pressReview('link', key, number); delete S.pick[`label:${key}`]; if (!reviewQueueSnapshot().rows.has(key)) back(); else redraw(); });
/** @param {string} key @param {string} field @param {string} value */
export function phoneReviewField(key, field, value) {
  const draft = reviewQueueSnapshot().rows.get(key)?.draft;
  if (draft) receipts.call('editReviewedReceipt', draft, field, value);
  redraw();
}
/** @param {string} key @param {string} ref */
export function phoneReviewLabel(key, ref) {
  const r = reviewQueueSnapshot().rows.get(key), has = new Set(r?.item.shippo?.selectedRefs || []);
  if (has.has(ref)) has.delete(ref); else has.add(ref);
  if (r?.draft) receipts.call('editReviewedReceipt', r.draft, 'shippoTargetRefs', [...has]);
  redraw();
}
