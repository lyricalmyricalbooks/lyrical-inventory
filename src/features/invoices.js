// The Invoices tab of a book: the list, its numbers, and where invoices are sent from. Writing, reading, sending and printing one are in the invoices-*.js files.
import { isDynamicStripeLink } from '../actions/invoice-paid.js';
import { invoicesVisibleHere } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';
import { activeBook, BOOK_LIST, getBook, states } from '../core/store.js';
import { isTestBookId } from '../core/test-books.js';
import { on } from '../lib/actions.js';
import { localDay, today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { BILL_TO_PERSON, invoiceBillToMode, invoicesForBook, invoiceShareForBook, otherBookTitles } from '../lib/invoices.js';
import { fmt, fmtD } from '../lib/money.js';
import { invoiceReminderState } from '../lib/payment-reminders.js';
import { isWebsiteInvoice } from '../lib/website-invoice.js';
import { applyConSection } from './bookshop-ledger.js';

export { openInvoiceTemplateSettings, saveInvoiceSettings, invoiceFromLines } from './invoices-settings.js';
export {
  createStripePaymentLinkForInvoice, bumpInvoiceSeq, linkInvoiceSales, syncInvoiceLinksToSheet, dropInvoice,
  wantsStripeLink, attachStripeLink, saveInvoice, renewInvoiceStripeLink, regenerateStripeLinkFromView, deleteInvoice,
  addWebsiteInvoice, updateWebsiteInvoice,
} from './invoices-save.js';
export {
  openCreateInvoice, duplicateInvoiceFromView, applyInvoiceDueTerm, onInvoiceIssueDateChange, onInvoiceDueDateChange,
  setInvoiceBillToMode, onInvoiceStoreChange, onInvoiceCurrencyChange, prefillFromPendingSales,
} from './invoices-form.js';
export { nextInvoiceNumber, getInvoiceCurrency } from './invoices-numbers.js';
export {
  addInvoiceItem, removeInvoiceItem, updateInvoiceItem, renderInvoiceItems, addInvoiceBookLine, focusLastInvoiceLine,
  onInvoiceLineKey, onDiscountTypeChange, onDiscountInput, applyDiscountPreset, recalcInvoiceTotals,
} from './invoices-lines.js';
export { viewInvoice, editInvoiceFromView, markInvoicePaidFromView, copyInvoicePayLink } from './invoices-view.js';
export { effectivePaymentLink, invoiceShownPayLink, invoicePaymentTarget, pointAtInvoice } from './invoices-state.js';
export { renderInvoicePaperHTML, collectInvoicePaperCss, invoicePaperBodyWithQR, buildStandaloneInvoiceHTML } from './invoices-paper.js';
export {
  printInvoice, printInvoiceViaPopup, downloadInvoiceHTML, ensurePdfLibs, buildInvoicePdfAttachment, downloadInvoicePDF,
} from './invoices-pdf.js';
export {
  invoiceEmailPlainText, buildInvoiceEmailHTML, copyInvoiceEmailToClipboard, emailInvoice, sendInvoiceNow,
  sendInvoiceFromView,
} from './invoices-send.js';

export function renderInvoices() {
  const section = $('invoices-section');
  if (!section) return;
  if (!invoicesVisibleHere()) { section.style.display = 'none'; applyConSection(); return; }
  section.style.display = '';
  applyConSection();

  const book = getBook(), cur = book.currency, list = $('invoices-list'), summary = $('inv-summary');
  // An invoice bills a store, and one invoice can list several titles. Gather
  // every invoice that charges for THIS book — the ones it holds itself plus
  // the ones another title holds but that bill this one too — so a multi-title
  // invoice is reachable from each title on it, not just the one it was
  // written from.
  const rows = invoicesForBook(states, BOOK_LIST, activeBook, isTestBookId);
  // ⚡ Bolt Optimization: Use string comparison instead of localeCompare for sorting ISO "YYYY-MM-DD" dates
  // A website order's draft waits at the top until it is sent.
  const waits = r => (isWebsiteInvoice(r.inv) && (r.inv.status || 'draft') === 'draft' ? 1 : 0);
  rows.sort((a, b) => { if (waits(a) !== waits(b)) return waits(b) - waits(a); const dA = a.inv.date || ''; const dB = b.inv.date || ''; return dA > dB ? -1 : (dA < dB ? 1 : ((b.inv.createdAt || 0) - (a.inv.createdAt || 0))); });
  const invs = rows.map(r => r.inv);
  screens.setConTabCount('invoices', invs.length);

  // Mark overdue automatically (visual only, not persisted)
  const todayStr = today();
  // Never written onto the stored invoice (it would be saved and outlive a paid/cancelled status).
  const overdueIds = new Set();
  for (const inv of invs) {
    delete inv._overdue; // clear any flag an older version saved
    if (inv.status === 'sent' && inv.dueDate && inv.dueDate < todayStr) overdueIds.add(inv.id);
  }

  // Summary line
  // ⚡ Bolt Optimization: Calculate outstanding, paid, and drafts in a single pass instead of iterating over the `invs` array three times.
  // Totals are kept per currency: an invoice in another currency is never added into the book's.
  const outByCur = new Map(), paidByCur = new Map();
  let drafts = 0, shared = 0;
  const addTo = (m, i) => { const c = i.currency || cur; m.set(c, (m.get(c) || 0) + (i.total || 0)); };
  for (const r of rows) {
    const i = r.inv;
    if (r.shared) shared++;
    if (i.status === 'sent') addTo(outByCur, i);
    else if (i.status === 'paid') addTo(paidByCur, i);
    else if (i.status === 'draft') drafts++;
  }
  const sumText = m => m.size ? [...m].map(([c, v]) => fmt(v, c)).join(' + ') : fmt(0, cur);
  // One figure per span, so a phone can stack them. The separators are kept in
  // the DOM (hidden on a phone) so the line reads the same everywhere.
  const sumParts = [`${invs.length} total`, `${sumText(outByCur)} outstanding`, `${sumText(paidByCur)} collected`];
  if (drafts) sumParts.push(`${drafts} draft${drafts > 1 ? 's' : ''}`);
  if (shared) sumParts.push(`${shared} shared with another title`);
  summary.replaceChildren(...sumParts.flatMap((text, i) => {
    const part = document.createElement('span');
    part.className = 'inv-sum-part';
    part.textContent = text;
    if (!i) return [part];
    const sep = document.createElement('span');
    sep.className = 'inv-sum-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = ' · ';
    return [sep, part];
  }));

  if (!invs.length) {
    draw(list, `<div class="empty-state"><div class="e-icon">📄</div><strong>No invoices yet</strong><p>Bill a store for the copies it sold, or anyone else who owes you.</p><button class="btn gold" ${on.click('openCreateInvoice')}>+ New invoice</button></div>`);
    return;
  }

  draw(list, rows.map(({ inv, ownerBookId }) => {
    const statusRaw = inv.status || 'draft';
    const statusLabel = overdueIds.has(inv.id) ? 'Overdue' : statusRaw.charAt(0).toUpperCase() + statusRaw.slice(1);
    const statusCls = overdueIds.has(inv.id) ? 'overdue' : (inv.status || 'draft');
    const due = inv.dueDate ? fmtD(inv.dueDate) : '—';
    const stripeChip = isDynamicStripeLink(inv)
      ? `<span class="chip-status gold sm" title="Dynamic Stripe Checkout · exact amount">💳 Stripe</span>`
      : '';
    // Name the other titles on the invoice so a shared one reads as one bill
    // covering several books, not as a stray record filed under the wrong title.
    const others = otherBookTitles(inv, ownerBookId, activeBook, BOOK_LIST);
    const sharedChip = others.length
      ? `<span class="chip-status gray sm" title="This invoice also bills: ${escapeHtml(others.join(', '))}">＋ ${escapeHtml(others.join(' · '))}</span>`
      : '';
    // An invoice carries its own currency, and a shared one may well be priced
    // in a different one than the book being viewed — show what it actually bills.
    const invCur = inv.currency || cur;
    // On a bill covering several titles, the headline total is what the shop
    // pays for all of them — so say what this title's share of it is, rather
    // than leaving the whole amount to read as this book's earnings.
    const share = others.length ? invoiceShareForBook(inv, ownerBookId, activeBook, BOOK_LIST) : null;
    const shareLine = share
      ? `<div class="inv-c-store-meta" style="margin-top:2px;">${escapeHtml(book.title)}'s share: <strong class="mono-num">${fmt(share.total, invCur)}</strong></div>`
      : '';
    // Say when a bill went to somebody who isn't a consignment store, so a
    // direct sale isn't read as a shop that owes money on the shelf.
    const fromWebsite = isWebsiteInvoice(inv);
    const personChip = fromWebsite
      ? '<span class="chip-status gray sm" title="A bookshop ordered this on your website">From your website</span>'
      : invoiceBillToMode(inv) === BILL_TO_PERSON
      ? `<span class="chip-status gray sm" title="Billed to a person, not a consignment store">\u{1F464} Person</span>`
      : '';
    // What has been said to this customer about this bill, where the bill is
    // listed — so a reminder is never sent twice by hand, and a promise to pay
    // is visible without opening anything.
    const remState = invoiceReminderState(inv);
    const isSettled = inv.status === 'paid' || inv.status === 'cancelled';
    let chaseChip = '';
    if (!isSettled && remState.snoozedUntil && today() <= remState.snoozedUntil) {
      chaseChip = `<span class="chip-status gray sm" title="They said they would pay by then — no reminder goes out before it">\u{1F4C5} Promised ${escapeHtml(fmtD(remState.snoozedUntil))}</span>`;
    } else if (!isSettled && remState.lastStatus === 'failed') {
      chaseChip = `<span class="chip-status red sm" title="The reminder email did not go out — open the invoice to try again">\u{23F0} Reminder failed</span>`;
    } else if (remState.count) {
      // The day on the publisher's own clock: an evening reminder in Canada
      // is already tomorrow in UTC.
      const lastDay = remState.lastAt ? localDay(remState.lastAt) : '';
      const when = lastDay ? fmtD(lastDay) : '';
      chaseChip = `<span class="chip-status gray sm" title="A payment reminder was emailed to this customer">\u{23F0} Chased${when ? ' ' + escapeHtml(when) : ''}</span>`;
    }
    // Chasing from the list, where the unpaid bills already are. The invoice
    // view has had this button for a while, but getting to it means opening
    // the one row you were already looking at — so the follow-up for a bill
    // that has gone quiet is one press from the list it is listed on.
    // Drafts are excluded deliberately: nobody has been billed yet, so there
    // is nothing to chase them about.
    const chaseEmail = String(inv.storeEmail || '').trim();
    const chaseBtn = inv.status === 'sent'
      ? (chaseEmail
        ? `<button class="btn sm gold" id="inv-chase-${escapeHtml(inv.id)}" ${on.click('remindInvoiceFromList', String(inv.id))} title="Email ${escapeHtml(chaseEmail)} a follow-up about ${escapeHtml(inv.num)}, with a link to pay it">⏰ ${remState.count ? 'Chase again' : 'Remind'}</button>`
        : `<button class="btn sm" disabled title="No email address on this invoice — add one and you can chase it from here">⏰ Remind</button>`)
      : '';
    return `<div class="invoice-card">
      <div class="inv-c-num">${escapeHtml(inv.num)}${stripeChip}${personChip}${chaseChip}${sharedChip}</div>
      <div class="inv-c-store">${escapeHtml(inv.storeName) || '—'}<div class="inv-c-store-meta">${[inv.storeEmail, inv.storeCity].filter(Boolean).map(escapeHtml).join(' · ') || '—'}</div>${shareLine}</div>
      <div class="inv-c-cell">Issued<strong>${fmtD(inv.date)}</strong></div>
      <div class="inv-c-cell">Due<strong>${due}</strong></div>
      <div class="inv-c-cell amt">Total<strong>${fmt(inv.total || 0, invCur)}</strong></div>
      <div class="inv-c-actions">
        <span class="inv-status ${statusCls}">${statusLabel}</span>
        <div class="inv-c-btns">
          ${chaseBtn}
          ${fromWebsite && statusRaw === 'draft'
    ? `<button class="btn sm gold" ${on.click('viewInvoice', String(inv.id))}>Check and send</button>`
    : `<button class="btn sm" ${on.click('viewInvoice', String(inv.id))}>View</button>`}
          <button class="btn sm" ${on.click('openCreateInvoice', null, String(inv.id))}>Edit</button>
        </div>
      </div>
    </div>`;
  }).join(''));
}
