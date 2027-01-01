// Reading one invoice: the window it opens in and its buttons.
import { invoiceHome } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';
import { BOOK_LIST, BOOKS, getBook } from '../core/store.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { invoiceBookSplit } from '../lib/invoices.js';
import { closeM, openM } from '../lib/modal.js';
import { fmt, fmtD } from '../lib/money.js';
import { invoiceReminderState } from '../lib/payment-reminders.js';
import { renderQrCode } from '../lib/qrcode.js';
import { showToast } from '../lib/toast.js';
import { isWebsiteInvoice } from '../lib/website-invoice.js';
import { renderInvoicePaperHTML } from './invoices-paper.js';
import { ensureInvoiceFormActions } from './invoices-settings.js';
import { effectivePaymentLink, invoiceShownPayLink, openInvoice } from './invoices-state.js';

// What each title on this invoice is worth — the publisher's own breakdown of a
// bill the shop pays as one amount. Shown above the invoice preview and left off
// the printed document, which is the shop's copy and has no use for it.
// Single-title invoices show nothing: the total already is that title's total.
function renderInvoiceSplitPanel(inv, ownerBookId) {
  const el = $('inv-split-panel');
  if (!el) return;
  const split = invoiceBookSplit(inv, ownerBookId, BOOK_LIST);
  if (split.length < 2) { el.style.display = 'none'; el.innerHTML = ''; return; }

  const cur = inv.currency || (BOOKS[ownerBookId] || getBook()).currency;
  const rows = split.map(r => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--os-hair);">
      <span style="color:var(--os-second);">${escapeHtml(r.title)}<span style="color:var(--os-muted);font-size:12.5px;margin-left:6px;">${Math.round(r.share * 100)}%</span></span>
      <span class="mono-num" style="font-weight:600;white-space:nowrap;">${fmt(r.total, cur)}</span>
    </div>`).join('');

  el.style.display = '';
  draw(el, `<div style="background:var(--os-ground);border:1px solid var(--os-hair);border-radius:var(--os-r-tile);padding:14px 18px;margin-bottom:18px;">
      <div style="font-size:12.5px;font-weight:700;color:var(--os-muted);margin-bottom:8px;">What each title earned on this invoice</div>
      ${rows}
      <div style="display:flex;justify-content:space-between;gap:12px;padding:8px 0 0;">
        <span style="color:var(--os-muted);font-size:13px;">Invoice total</span>
        <span class="mono-num" style="font-weight:700;white-space:nowrap;">${fmt(inv.total || 0, cur)}</span>
      </div>
      <div style="font-size:12.5px;color:var(--os-muted);line-height:1.6;margin-top:8px;">Any discount and tax are shared out in proportion to each title's lines, so these add up to the invoice total. Not shown on the copy the shop receives.</div>
    </div>`);
}

export function viewInvoice(id) {
  ensureInvoiceFormActions();
  // Resolve across books: a multi-title invoice is opened from whichever title
  // the publisher is looking at, but only one book actually stores it.
  const home = invoiceHome(id);
  const inv = home.inv;
  if (!inv) { showToast('Invoice not found', 'err'); return; }
  openInvoice.viewId = id;
  renderInvoiceSplitPanel(inv, home.bookId);
  draw($('invoice-print-area'), renderInvoicePaperHTML(inv, { showChase: true }));
  // Paid invoices show a non-clickable "✓ Paid" badge; unpaid ones keep the
  // clickable gold "✓ Mark paid" action. (Same element is reused across
  // invoices, so set the full state both ways.)
  const mp = $('inv-mark-paid-btn');
  if (mp) {
    const paid = inv.status === 'paid';
    mp.style.display = '';
    mp.disabled = paid;
    // A payment recorded in another currency (or short of the total) says
    // what actually arrived; a plain one just reads "Paid".
    const pay = paid && inv.payment ? inv.payment : null;
    mp.textContent = paid ? (pay ? `✓ Paid ${fmt(pay.amount, pay.currency)}` : '✓ Paid') : '✓ Mark paid';
    mp.title = pay && pay.date ? `Received ${fmtD(pay.date)}` : '';
    if (paid) {
      mp.classList.remove('gold');
      mp.style.background = '#e0f5ea';
      mp.style.color = '#1d7a4a';
      mp.style.cursor = 'default';
      mp.style.opacity = '1';
    } else {
      mp.classList.add('gold');
      mp.style.background = '';
      mp.style.color = '';
      mp.style.cursor = '';
      mp.style.opacity = '';
    }
  }
  // A website order's draft: sending it is the one thing left to do.
  const send = $('inv-send-btn');
  const toSend = isWebsiteInvoice(inv) && (inv.status || 'draft') === 'draft';
  if (send) {
    send.style.display = toSend ? '' : 'none';
    send.disabled = false;
    send.textContent = 'Send invoice';
  }
  if (mp && toSend) mp.style.display = 'none';
  // Two ways to email it side by side would ask the owner to choose; the Gmail one comes back if sending fails.
  const email = $('inv-email-btn');
  if (email) email.style.display = toSend ? 'none' : '';
  // Chasing somebody for a bill they have already settled is the one mistake
  // this whole feature must never make — so on a paid or withdrawn invoice the
  // reminder actions are not merely discouraged, they are gone.
  const settled = inv.status === 'paid' || inv.status === 'cancelled';
  for (const id of ['inv-remind-btn', 'inv-snooze-btn']) {
    const btn = $(id);
    if (btn) btn.style.display = settled ? 'none' : '';
  }
  const remindBtn = $('inv-remind-btn');
  if (remindBtn && !settled) {
    const chased = invoiceReminderState(inv).count;
    remindBtn.textContent = chased ? '⏰ Remind again' : '⏰ Remind now';
  }
  openM('invoice-view');
  // Render QR
  setTimeout(() => {
    const qrEl = document.querySelector('#invoice-print-area .inv-qr');
    const url = invoiceShownPayLink(inv);
    if (qrEl && url) {
      renderQrCode(qrEl, { text: url, width: 104, height: 104, colorDark: '#0e0c0a', colorLight: '#ffffff', correctLevel: 'M' });
    }
  }, 30);
}

export function editInvoiceFromView() {
  if (!openInvoice.viewId) return;
  closeM('invoice-view');
  setTimeout(() => screens.openCreateInvoice(null, openInvoice.viewId), 60);
}

// Asks what actually arrived (amount, currency, date, rate) — the same form
// a single sale uses — then settles the invoice and its linked sales.
export async function markInvoicePaidFromView() {
  if (!openInvoice.viewId) return;
  // Settle against the book that holds the invoice: its linked consignment
  // sales live in that book's ledger, so paying from another title has to reach
  // the same rows it would have from the title the invoice was written on.
  const { inv, bookId } = invoiceHome(openInvoice.viewId);
  if (!inv || inv.status === 'paid') return;
  screens.openConsignPayment({ kind: 'invoice', id: inv.id, bookId });
}

export function copyInvoicePayLink() {
  if (!openInvoice.viewId) return;
  const inv = invoiceHome(openInvoice.viewId).inv;
  if (!inv) return;
  const url = effectivePaymentLink(inv);
  if (!url) { showToast('No payment link set for this book or invoice', 'warn'); return; }
  navigator.clipboard.writeText(url).then(
    () => showToast('✓ Payment link copied'),
    () => showToast('Could not copy — your browser blocked it', 'err')
  );
}
