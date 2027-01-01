// Emailing an invoice: its words, its look, and sending it.
import { changeBook } from '../actions/change-book.js';
import { isDynamicStripeLink } from '../actions/invoice-paid.js';
import { getInvoiceSettings, invoiceHome } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';
import { activeBook, BOOKS, getBook } from '../core/store.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { clampPercent, formatInvoiceUnitPrice, invoiceHasLineDiscounts, invoiceLineAmount } from '../lib/invoices.js';
import { confirmDialog } from '../lib/modal.js';
import { fmt, fmtPaperD, getSym } from '../lib/money.js';
import { followableUrl } from '../lib/receipt-links.js';
import { showToast } from '../lib/toast.js';
import { buildInvoicePdfAttachment, downloadInvoiceHTML } from './invoices-pdf.js';
import { attachStripeLink, wantsStripeLink } from './invoices-save.js';
import { invoiceShownPayLink, openInvoice } from './invoices-state.js';
import { sendSingleEmailViaBackend } from './send-email.js';

export function invoiceEmailPlainText(inv) {
  const settings = getInvoiceSettings();
  const cur = inv.currency || getBook().currency;
  const payUrl = invoiceShownPayLink(inv);
  return [
    `Hi ${inv.storeContact || inv.storeName || 'there'},`,
    ``,
    `Your invoice ${inv.num} for ${fmt(inv.total || 0, cur)} is below. Issued ${fmtPaperD(inv.date)}${inv.dueDate ? ', due ' + fmtPaperD(inv.dueDate) : ''}.`,
    payUrl ? `` : null,
    payUrl ? `Pay securely online${isDynamicStripeLink(inv) ? ' (exact amount via Stripe)' : ''}: ${payUrl}` : null,
    inv.notes ? `` : null,
    inv.notes ? `Notes: ${inv.notes}` : null,
    ``,
    `Thank you,`,
    settings.name || 'Lyricalmyrical Books',
  ].filter(v => v !== null).join('\n');
}

// Gmail compose URLs only support plain-text bodies. To make invoice emails look
// like the invoice itself, copy a rich, inline-styled email (greeting + invoice
// card + pay button) to the clipboard, then open Gmail with just recipient and
// subject filled so the user can paste the formatted invoice into the message.
export function buildInvoiceEmailHTML(inv) {
  const settings = getInvoiceSettings();
  const cur = inv.currency || getBook().currency;
  const payUrl = invoiceShownPayLink(inv);
  const accent = (BOOKS[activeBook] || getBook()).accent || '#c8913a';
  const contact = escapeHtml(inv.storeContact || inv.storeName || 'there');
  const lineDisc = invoiceHasLineDiscounts(inv.items);
  const items = (inv.items || []).map(it => `
    <tr>
      <td style="padding:12px 10px;border-bottom:1px solid #f1eadc;color:#1a1814;">${escapeHtml(it.description || '—')}</td>
      <td align="right" style="padding:12px 10px;border-bottom:1px solid #f1eadc;color:#1a1814;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${it.qty || 0}</td>
      <td align="right" style="padding:12px 10px;border-bottom:1px solid #f1eadc;color:#1a1814;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${formatInvoiceUnitPrice(it.unitPrice, getSym(cur))}</td>
      ${lineDisc ? `<td align="right" style="padding:12px 10px;border-bottom:1px solid #f1eadc;color:#1a1814;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${clampPercent(it.discountPct) > 0 ? `${clampPercent(it.discountPct)}%` : '—'}</td>` : ''}
      <td align="right" style="padding:12px 10px;border-bottom:1px solid #f1eadc;color:#1a1814;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;">${fmt(invoiceLineAmount(it), cur)}</td>
    </tr>`).join('');
  const billedTo = [inv.storeContact, inv.storeEmail, inv.storePhone, inv.storeAddress, [inv.storeCity, inv.storeRegion, inv.storePostal].filter(Boolean).join(', '), inv.storeCountry]
    .filter(Boolean).map(escapeHtml).join('<br>');
  const notes = [
    inv.notes ? `<div style="margin-top:16px;"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#6b6459;font-weight:700;margin-bottom:4px;">Notes</div><div style="white-space:pre-wrap;">${escapeHtml(inv.notes)}</div></div>` : '',
    inv.terms ? `<div style="margin-top:16px;"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#6b6459;font-weight:700;margin-bottom:4px;">Terms</div><div style="white-space:pre-wrap;">${escapeHtml(inv.terms)}</div></div>` : '',
  ].join('');
  return `
<div style="margin:0;padding:0;background:#f7f2e9;color:#1a1814;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:760px;margin:0 auto;padding:24px 14px;">
    <p style="font-size:16px;line-height:1.55;margin:0 0 16px;">Hi ${contact},</p>
    <p style="font-size:15px;line-height:1.55;margin:0 0 22px;">Here is invoice <strong>${escapeHtml(inv.num)}</strong> for <strong>${fmt(inv.total || 0, cur)}</strong>. It is also ready to print or save as a PDF from the invoice screen.</p>
    <div style="background:#ffffff;border:1px solid #eadfca;border-radius:12px;overflow:hidden;box-shadow:0 8px 28px rgba(14,12,10,.10);">
      <div style="height:7px;background:${escapeHtml(accent)};"></div>
      <div style="padding:30px 34px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:26px;">
          <tr>
            <td style="vertical-align:top;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:28px;font-weight:700;color:#0e0c0a;line-height:1.1;">${escapeHtml(settings.name || 'Lyricalmyrical Books')}</div>
              <div style="font-size:12px;line-height:1.55;color:#756e64;margin-top:10px;white-space:pre-wrap;">${escapeHtml(settings.addr || '')}${settings.email ? '<br>' + escapeHtml(settings.email) : ''}${settings.phone ? '<br>' + escapeHtml(settings.phone) : ''}${settings.web ? '<br>' + escapeHtml(settings.web) : ''}${settings.vat ? '<br>VAT/Tax ID: ' + escapeHtml(settings.vat) : ''}</div>
            </td>
            <td align="right" style="vertical-align:top;white-space:nowrap;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:22px;color:${escapeHtml(accent)};letter-spacing:.16em;text-transform:uppercase;font-weight:700;">Invoice</div>
              <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:700;margin-top:8px;">${escapeHtml(inv.num)}</div>
            </td>
          </tr>
        </table>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border-top:1px solid #eadfca;border-bottom:1px solid #eadfca;margin-bottom:22px;">
          <tr>
            <td style="padding:16px 12px 16px 0;vertical-align:top;width:45%;"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#6b6459;font-weight:700;margin-bottom:6px;">Billed to</div><div style="font-weight:700;">${escapeHtml(inv.storeName || '—')}</div><div style="font-size:12px;line-height:1.5;color:#756e64;margin-top:4px;">${billedTo}</div></td>
            <td style="padding:16px 12px;vertical-align:top;"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#6b6459;font-weight:700;margin-bottom:6px;">Issue date</div><div style="font-weight:700;">${fmtPaperD(inv.date)}</div>${inv.dueDate ? `<div style="font-size:12px;color:#756e64;margin-top:4px;">Due ${fmtPaperD(inv.dueDate)}</div>` : ''}</td>
            <td align="right" style="padding:16px 0 16px 12px;vertical-align:top;"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#6b6459;font-weight:700;margin-bottom:6px;">Amount due</div><div style="font-size:22px;font-weight:800;color:#0e0c0a;">${fmt(inv.total || 0, cur)}</div></td>
          </tr>
        </table>
        <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:18px;">
          <thead><tr><th align="left" style="padding:0 10px 9px;border-bottom:1px solid #eadfca;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#6b6459;">Description</th><th align="right" style="padding:0 10px 9px;border-bottom:1px solid #eadfca;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#6b6459;">Qty</th><th align="right" style="padding:0 10px 9px;border-bottom:1px solid #eadfca;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#6b6459;">Unit price</th>${lineDisc ? '<th align="right" style="padding:0 10px 9px;border-bottom:1px solid #eadfca;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#6b6459;">Disc.</th>' : ''}<th align="right" style="padding:0 10px 9px;border-bottom:1px solid #eadfca;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#6b6459;">Amount</th></tr></thead>
          <tbody>${items}</tbody>
        </table>
        <table role="presentation" align="right" width="300" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:22px;">
          <tr><td style="padding:6px 12px;color:#4a443c;">Subtotal</td><td align="right" style="padding:6px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${fmt(inv.subtotal || 0, cur)}</td></tr>
          ${(inv.discount || 0) > 0 ? `<tr><td style="padding:6px 12px;color:#4a443c;">Discount${inv.discountType === 'percent' && inv.discountRate ? ` (${inv.discountRate}%)` : ''}</td><td align="right" style="padding:6px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">−${fmt(inv.discount, cur)}</td></tr>` : ''}
          ${(inv.taxRate || 0) > 0 ? `<tr><td style="padding:6px 12px;color:#4a443c;">Tax (${inv.taxRate}%)</td><td align="right" style="padding:6px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${fmt(inv.tax || 0, cur)}</td></tr>` : ''}
          <tr><td style="padding:14px 12px;background:#0e0c0a;color:#f7f2e9;border-radius:6px 0 0 6px;font-weight:800;">Total due</td><td align="right" style="padding:14px 12px;background:#0e0c0a;color:#f0c060;border-radius:0 6px 6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:18px;font-weight:800;">${fmt(inv.total || 0, cur)}</td></tr>
        </table>
        <div style="clear:both;"></div>
        ${payUrl ? `<div style="background:#faf6ec;border:1px solid #eadfca;border-radius:10px;padding:18px 20px;margin:16px 0 20px;"><div style="font-family:Georgia,'Times New Roman',serif;font-size:18px;font-weight:700;margin-bottom:6px;">Pay this invoice</div><div style="font-size:13px;line-height:1.5;color:#675f55;margin-bottom:14px;">${followableUrl(payUrl)
    ? `Pay <strong>${fmt(inv.total || 0, cur)}</strong> securely online${isDynamicStripeLink(inv) ? ' via Stripe Checkout' : ''}.`
    : `Pay <strong>${fmt(inv.total || 0, cur)}</strong> by Interac e-Transfer.`}</div>${followableUrl(payUrl)
    ? `<a href="${escapeHtml(followableUrl(payUrl))}" style="display:inline-block;background:#0e0c0a;color:#f0c060;text-decoration:none;border-radius:999px;padding:11px 22px;font-size:12px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;">Pay ${fmt(inv.total || 0, cur)} →</a>`
    : `<div style="font-size:14px;line-height:1.5;color:#0e0c0a;">Send by Interac e-Transfer to <strong>${escapeHtml(payUrl)}</strong></div>`}<div style="font-size:11px;line-height:1.4;color:#6b6459;margin-top:10px;word-break:break-all;">${escapeHtml(payUrl)}</div></div>` : ''}
        ${notes}
        <div style="text-align:center;font-size:12px;color:#6b6459;margin-top:24px;font-style:italic;">${escapeHtml(settings.footer || 'Thank you for stocking our books.')}</div>
      </div>
    </div>
    <p style="font-size:15px;line-height:1.55;margin:22px 0 0;">Thank you,<br>${escapeHtml(settings.name || 'Lyricalmyrical Books')}</p>
  </div>
</div>`;
}

export async function copyInvoiceEmailToClipboard(inv) {
  const html = buildInvoiceEmailHTML(inv);
  const text = invoiceEmailPlainText(inv);
  if (navigator.clipboard && window.ClipboardItem) {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })
    ]);
    return true;
  }
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return false; }
  throw new Error('Clipboard unavailable');
}

export async function emailInvoice(id) {
  const invoiceId = typeof id === 'string' ? id : openInvoice.viewId;
  if (!invoiceId) return;
  const inv = invoiceHome(invoiceId).inv;
  if (!inv) return;
  const settings = getInvoiceSettings();
  const subject = `Invoice ${inv.num} — ${settings.name || 'Lyricalmyrical Books'}`;
  const to = inv.storeEmail || '';
  let richCopied = false;
  try {
    richCopied = await copyInvoiceEmailToClipboard(inv);
  } catch (e) {
    showToast('Could not copy the formatted invoice email. Your browser may have blocked clipboard access.', 'warn');
  }
  // Still download the one-page invoice file as a backup attachment / PDF source,
  // but the email body itself is now the formatted invoice copied above.
  downloadInvoiceHTML({ silent: true, id: invoiceId });
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}`;
  const w = window.open(gmailUrl, '_blank');
  const msg = richCopied
    ? '✓ Formatted invoice email copied. Paste into Gmail compose, then attach the downloaded invoice if you want.'
    : '✓ Plain invoice text copied. Paste into Gmail compose, then attach the downloaded invoice if you want.';
  if (w) {
    try { w.opener = null; } catch (e) { }
    showToast(msg);
  } else {
    const mailtoUrl = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(invoiceEmailPlainText(inv))}`;
    window.location.href = mailtoUrl;
    showToast('Popup blocked — opened your mail app with the plain invoice text instead.');
  }
}

/**
 * Email the invoice from the app itself, its PDF attached: the assistant's own button, which has already checked that it
 * can go and that the owner said yes. Throws when it did not go.
 */
export async function sendInvoiceNow(id) {
  const { inv, bookId } = invoiceHome(id);
  if (!inv) throw new Error('That invoice is not there any more.');
  const settings = getInvoiceSettings();
  const was = inv.status;
  let attachment = null;
  // A draft that is emailed has been sent, and only a sent one can be given its link to pay.
  if ((was || 'draft') === 'draft') inv.status = 'sent';
  try {
    if (wantsStripeLink(inv)) await attachStripeLink(id).catch((e) => console.warn('This invoice goes without a link to pay', e));
    attachment = await buildInvoicePdfAttachment(inv);
    await sendSingleEmailViaBackend(
      String(inv.storeEmail || '').trim(), `Invoice ${inv.num} — ${settings.name || 'Lyricalmyrical Books'}`,
      invoiceEmailPlainText(inv), settings.email || '', buildInvoiceEmailHTML(inv), null, false, attachment ? [attachment] : null,
    );
  } catch (e) {
    await changeBook(bookId, 'Invoice not sent', () => { invoiceHome(id).inv.status = was; }).saved;
    screens.renderInvoices();
    throw e;
  }
  await changeBook(bookId, 'Invoice sent', () => { invoiceHome(id).inv.emailedAt = Date.now(); }).saved;
  screens.renderInvoices();
  return { pdf: Boolean(attachment) };
}

/** "Send invoice" on a website order's draft: says who it goes to, then emails it with its PDF. */
export async function sendInvoiceFromView() {
  const id = openInvoice.viewId;
  const { inv } = invoiceHome(id);
  if (!inv) return;
  const to = String(inv.storeEmail || '').trim();
  if (!to) { showToast('Add the shop’s email address first: press Edit.', 'err', 5000); return; }
  const ok = await confirmDialog(`Email invoice ${inv.num} for ${fmt(inv.total || 0, inv.currency)} to ${inv.storeName} at ${to}?`, { title: 'Send this invoice', okLabel: 'Send invoice' });
  if (!ok) return;
  const btn = $('inv-send-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  let failed = false;
  try {
    const { pdf } = await sendInvoiceNow(id);
    showToast(`✓ Invoice sent to ${inv.storeName}${pdf ? '' : '. Its PDF could not be made, so the invoice is in the email itself'}`, 'ok', 5000);
  } catch (e) {
    failed = true;
    console.error('Invoice email failed', e);
    showToast(`The invoice did not go: ${e.message}. It is still a draft. Press Email to send it from Gmail yourself.`, 'err', 8000);
  }
  if (openInvoice.viewId === id && $('m-invoice-view')?.style.display !== 'none') screens.viewInvoice(id);
  if (failed && $('inv-email-btn')) $('inv-email-btn').style.display = '';
}
