// One invoice: who owes it, what is on it, and the next thing to do with it. Sending, reminding and taking the money go through
// the same steps as the desktop's invoice (features/invoices.js, payment-reminders.js, actions/invoice-paid.js).
import { BOOKS, BOOK_LIST } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { localDay, localDayPlus, today } from '../../lib/calendar-day.js';
import { consignmentPaymentRecord } from '../../lib/consignment-fx.js';
import { invoiceBookSplit, invoiceLineAmount } from '../../lib/invoices.js';
import { daysLate, invoiceReminderState } from '../../lib/payment-reminders.js';
import { qrToSvg } from '../../lib/qrcode.js';
import { recordInvoicePayment } from '../../actions/invoice-paid.js';
import { effectivePaymentLink, invoicePaymentTarget, invoiceShownPayLink } from '../../features/invoices.js';
import { S, box, btn, choose, coverOf, dots, esc, item, list, many, money, note, pageTop, row, sec, sheet, shortDate, sums, typed } from './kit.js';
import { codeOn, invoices } from '../../features/money-sums.js';

/** @param {string} id */
export const invoiceOf = (id) => invoices().find((r) => String(r.inv.id) === id) || null;
/** @param {number} at */
const dayOf = (at) => shortDate(localDay(at));
export const PAID_BY = ['E-transfer', 'Card', 'Cheque', 'Cash', 'PayPal', 'Bank transfer'];

/** @param {NonNullable<ReturnType<typeof invoiceOf>>} r */
function standing({ inv, state }) {
  const chased = invoiceReminderState(inv).count, late = daysLate(inv, today());
  if (state === 'paid') return note(`Paid${inv.paidAt ? ` ${dayOf(inv.paidAt)}` : ''}${inv.paidMethod ? `, ${esc(String(inv.paidMethod).toLowerCase())}` : ''}.`, 'ok');
  if (state === 'off') return note('This one was cancelled.');
  if (state === 'draft') return note(inv.storeEmail ? `A draft. Nobody has it yet. It goes to ${esc(inv.storeEmail)}.` : 'A draft. Add their email address to send it.');
  if (state === 'late') return note(`${many(late, 'day')} late. ${chased ? `${many(chased, 'reminder')} went out.` : 'No reminder sent yet.'}`, 'hot');
  return note(inv.dueDate ? `Due ${shortDate(inv.dueDate)}.${chased ? ` ${many(chased, 'reminder')} went out.` : ''}` : 'No day to pay by was set.');
}
/** The invoice as the shop sees it. @param {any} inv @param {string} code */
function paper(inv, code) {
  const sum = (/** @type {any} */ n) => esc(money(Number(n) || 0, code)), link = inv.status === 'paid' ? '' : invoiceShownPayLink(inv);
  return `<div class="paper wide"><h3>${esc(inv.num || 'Invoice')}</h3><p>To ${esc(inv.storeName || 'nobody yet')}</p><p>${[inv.date && `Written ${shortDate(inv.date)}`, inv.dueDate && `due ${shortDate(inv.dueDate)}`].filter(Boolean).join(', ')}</p>
    ${(inv.items || []).map((/** @type {any} */ it, /** @type {number} */ i) => `<div${i ? '' : ' class="ln0"'}><span>${esc(`${Number(it.qty) || 0} × ${it.description || 'A book'}`)}</span><span>${sum(invoiceLineAmount(it))}</span></div>`).join('')}
    ${Number(inv.discount) > 0 ? `<div><span>Discount</span><span>−${sum(inv.discount)}</span></div>` : ''}${Number(inv.taxRate) > 0 ? `<div><span>Tax, ${esc(inv.taxRate)}%</span><span>${sum(inv.tax)}</span></div>` : ''}
    <div class="tt"><span>Total</span><span>${sum(inv.total)}</span></div>${link ? `<span class="qr1">${qrToSvg(link, { size: 112 })}</span><p class="mid">Scan to pay</p>` : ''}</div>`;
}

/** @param {string} id @returns {import('./kit.js').Screen} */
export function invoiceScreen(id) {
  const r = invoiceOf(id);
  if (!r) return { hd: pageTop(''), bd: note('This invoice isn’t here any more.') };
  const { inv, bookId, state } = r, code = codeOn(inv), split = invoiceBookSplit(inv, bookId, BOOK_LIST), chase = invoiceReminderState(inv), waiting = state === 'late' || state === 'open';
  return {
    hd: pageTop(esc(inv.storeName || inv.num || 'Invoice'), dots(sheet('invoice', id))),
    bd: `${standing(r)}${paper(inv, code)}
      ${split.length > 1 ? sec('What each book earned') + list(split.map((/** @type {any} */ x) => row({ t: x.title, pic: coverOf(x.bookId, 'th'), end: esc(money(x.total, code)) }))) : ''}
      ${sec('So far')}${list([
    inv.date && row({ t: 'Written', end: shortDate(inv.date), lo: true }),
    inv.emailedAt && row({ t: 'Emailed', end: dayOf(inv.emailedAt), lo: true }),
    chase.lastAt && row({ t: chase.count > 1 ? `${chase.count} reminders, the last one` : 'Reminder sent', end: dayOf(chase.lastAt), lo: true }),
    inv.payment && row({ t: 'What came in', end: esc(money(Number(inv.payment.amount) || 0, inv.payment.currency || code)), lo: true }),
    waiting && row({ t: 'They promised to pay', d: 'No reminder goes out before that day', end: chase.snoozedUntil ? shortDate(chase.snoozedUntil) : 'Set', act: sheet('inv-hold', id) }),
  ], 'Nothing has happened with it yet.')}`,
    ft: state === 'draft' ? btn('Change it', on.click('openPhoneTool', 'change-invoice', id), 'w') + btn('Send it', on.click('phoneSendInvoice', id), 'k w', !inv.storeEmail)
      : waiting ? btn('They paid', sheet('inv-paid', id), 'w') + btn('Remind them', on.click('phoneRemind', id), 'k w', !inv.storeEmail) : '',
  };
}

/** @param {string} id @returns {import('./kit.js').Sheet} */
export function invoiceSheet(id) {
  const r = invoiceOf(id);
  if (!r) return { t: 'Invoice', b: '' };
  const open = r.state === 'late' || r.state === 'open', t = (/** @type {string} */ what) => on.click('openPhoneTool', what, id);
  return {
    t: esc(r.inv.num || 'Invoice'),
    b: list([
      item('Keep it as a PDF', 'doc', t('pdf-invoice')),
      item('Print it', 'print', t('print-invoice')),
      effectivePaymentLink(r.inv) && r.state !== 'paid' && item('Copy the link to pay', 'link', t('link-invoice')),
      open && item('Hold off reminding them', 'clock', sheet('inv-hold', id)),
      r.state !== 'paid' && item('Change it', 'pencil', t('change-invoice')),
      item('Make another like it', 'copy', t('copy-invoice')),
      item('Delete it', 'bin', on.click('phoneDropInvoice', id)),
    ]),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function invoiceHoldSheet(id) {
  const r = invoiceOf(id);
  if (!r) return { t: 'Hold off', b: '' };
  const held = invoiceReminderState(r.inv).snoozedUntil, key = `hold:${id}`, soon = (/** @type {string} */ name, /** @type {number} */ days) => `<button type="button" ${on.click('showPhoneTyped', key, localDayPlus(days))} aria-pressed="${typed(key, held) === localDayPlus(days)}">${name}</button>`;
  return {
    t: 'When did they say they’d pay?',
    b: `<p class="under1">No reminder goes out before that day.</p><div class="opts">${soon('In a week', 7)}${soon('Two weeks', 14)}${soon('A month', 30)}</div><div class="in1">${box('The day', key, held || localDayPlus(14), { type: 'date' })}</div>`,
    f: (held ? btn('Start again now', on.click('phoneHoldInvoice', id, 'off'), 'i w') : '') + btn('Hold off', on.click('phoneHoldInvoice', id, ''), 'k w'),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function invoicePaidSheet(id) {
  const r = invoiceOf(id);
  if (!r || r.state === 'paid') return { t: 'They paid', b: note('This one is paid.', 'ok') };
  const { inv, left } = r, code = codeOn(inv), sold = (inv.items || []).filter((/** @type {any} */ i) => i._ledgerId).length;
  return {
    t: `${esc(inv.storeName || 'They')} paid`,
    b: `<div class="card">${sums([[esc(inv.num || 'This invoice'), esc(money(left, code)), true]])}</div>
      <div class="in1">${choose('How', `how:${id}`, PAID_BY, PAID_BY[0])}${box('The day', `paid:${id}`, today(), { type: 'date' })}</div>
      <p class="sm pad">${sold ? `The ${many(sold, 'sale')} on it ${sold === 1 ? 'is' : 'are'} marked paid too. ` : ''}This only writes it down.</p>
      <button type="button" class="tag" ${on.click('openPhoneTool', 'paid-invoice-other', id)}>A different amount or currency came in</button>`,
    f: btn(`They paid ${esc(money(left, code))}`, on.click('phoneInvoicePaid', id), 'k full'),
  };
}
/** All of it came in, in the invoice's own money. False when that needs the longer form. @param {string} id */
export function keepInvoicePaid(id) {
  const r = invoiceOf(id), t = r && invoicePaymentTarget(r.inv.id);
  if (!r || !t || r.state === 'paid' || t.expected.currency !== t.bookCode || Math.abs(r.left - t.expected.amount) > 0.004) return false;
  const rec = consignmentPaymentRecord({ amountDue: t.baseDue ?? t.expected.amount, bookCur: t.bookCode, payCur: t.bookCode, payAmount: t.expected.amount, fxRate: 1, date: typed(`paid:${id}`, today()) || today() });
  if (!rec) return false;
  recordInvoicePayment(t, rec, { method: S.pick[`how:${id}`] || PAID_BY[0] });
  return true;
}
export const invoiceBook = (/** @type {string} */ id) => { const r = invoiceOf(id); return r && BOOKS[r.bookId] ? r : null; };
