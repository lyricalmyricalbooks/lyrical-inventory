// The invoice as a page: what is on it, and its look as a file of its own.
import { isDynamicStripeLink } from '../actions/invoice-paid.js';
import { getInvoiceSettings, invoiceOwnerBook } from '../core/invoice-records.js';
import { localDay, today } from '../lib/calendar-day.js';
import { escapeHtml } from '../lib/html.js';
import { clampPercent, formatInvoiceUnitPrice, invoiceHasLineDiscounts, invoiceLineAmount } from '../lib/invoices.js';
import { fmt, fmtD, fmtPaperD, getSym } from '../lib/money.js';
import { invoiceReminderState } from '../lib/payment-reminders.js';
import { pdfSafeLinkUrl } from '../lib/pdf-links.js';
import { renderQrCode } from '../lib/qrcode.js';
import { followableUrl } from '../lib/receipt-links.js';
import { isExtraLine, isWebsiteInvoice } from '../lib/website-invoice.js';
import { getAcceptedPaymentMethodsForBook } from './book-payments.js';
import { invoiceShownPayLink } from './invoices-state.js';

// `showChase` is the publisher's own view of the invoice. The same paper is
// also what gets downloaded, printed and emailed to the customer, and how many
// times you have chased them is not something to hand them a note about — so it
// is opt-in, and only the on-screen preview opts in.
export function renderInvoicePaperHTML(inv, { showChase = false } = {}) {
  const settings = getInvoiceSettings();
  // The issuing book, so a shared invoice prints the same document whichever
  // title it was opened from rather than picking up the viewer's accent.
  const book = invoiceOwnerBook(inv);
  const cur = inv.currency || book.currency;
  const payUrl = invoiceShownPayLink(inv);
  const todayStr = today();
  const overdue = inv.status === 'sent' && inv.dueDate && inv.dueDate < todayStr;
  const status = inv.status || 'draft';
  const statusLabel = overdue ? 'Overdue' : status.charAt(0).toUpperCase() + status.slice(1);
  const statusCls = overdue ? 'overdue' : (inv.status || 'draft');

  const accent = book.accent || '#c8913a';
  // A "Disc." column only appears when a line actually has its own discount,
  // so an ordinary invoice prints exactly as it always has.
  const lineDisc = invoiceHasLineDiscounts(inv.items);
  const { itemsHtml, totalQty, settlesLine, chaseNote, divergedNote, payBlock, bankBlock } = invoicePieces({ inv, showChase, settings, book, cur, payUrl, accent, lineDisc });

  return `<div style="--book-accent:${accent};">
    <header class="inv-head">
      <div class="inv-brand">
        <h1>${escapeHtml(settings.name || 'Lyricalmyrical Books')}</h1>
        <div class="inv-addr">${escapeHtml(settings.addr || '')}${settings.email ? '\n' + escapeHtml(settings.email) : ''}${settings.phone ? '\n' + escapeHtml(settings.phone) : ''}${settings.web ? '\n' + escapeHtml(settings.web) : ''}${settings.vat ? '\nVAT/Tax ID: ' + escapeHtml(settings.vat) : ''}</div>
      </div>
      <div class="inv-id">
        <div class="inv-word">Invoice</div>
        <div class="inv-num">${escapeHtml(inv.num)}</div>
        <div><span class="inv-status ${statusCls}">${statusLabel}</span></div>
      </div>
    </header>

    <section class="inv-meta-grid">
      <div>
        <label>Billed to</label>
        <strong>${escapeHtml(inv.storeName || '—')}</strong>
        <div class="inv-meta-sub">${[inv.storeContact, inv.storeEmail, inv.storePhone, inv.storeAddress, [inv.storeCity, inv.storeRegion, inv.storePostal].filter(Boolean).join(', '), inv.storeCountry].filter(Boolean).map(escapeHtml).join('\n')}</div>
      </div>
      <div>
        <label>Issue date</label>
        <strong>${fmtPaperD(inv.date)}</strong>
        ${inv.dueDate ? `<div class="inv-meta-sub">Due ${fmtPaperD(inv.dueDate)}</div>` : ''}
      </div>
      <div class="inv-due ${statusCls}">
        <label>Amount due</label>
        <strong style="color:${statusCls === 'paid' ? '#1d7a4a' : '#0e0c0a'};font-size:19px;">${fmt(inv.total || 0, cur)}</strong>
        <div class="inv-meta-sub">${totalQty} item${totalQty === 1 ? '' : 's'}</div>
        ${settlesLine}
        ${chaseNote}
        ${divergedNote}
      </div>
    </section>

    <table class="inv-items">
      <thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th>${lineDisc ? '<th class="r">Disc.</th>' : ''}<th class="r">Amount</th></tr></thead>
      <tbody>${itemsHtml}</tbody>
    </table>

    <div class="inv-totals">
      <div class="tr"><span>Subtotal</span><span class="val">${fmt(inv.subtotal || 0, cur)}</span></div>
      ${(inv.discount || 0) > 0 ? `<div class="tr"><span>Discount${inv.discountType === 'percent' && inv.discountRate ? ` (${inv.discountRate}%)` : ''}</span><span class="val">−${fmt(inv.discount, cur)}</span></div>` : ''}
      ${(inv.taxRate || 0) > 0 ? `<div class="tr"><span>Tax (${inv.taxRate}%)</span><span class="val">${fmt(inv.tax || 0, cur)}</span></div>` : ''}
      <div class="grand"><div class="tr" style="padding:0;color:inherit;"><span>Total due</span><span class="val">${fmt(inv.total || 0, cur)}</span></div></div>
    </div>

    ${payBlock}

    <div class="inv-notes">
      ${inv.notes ? `<div class="inv-notes-block"><h4>Notes</h4><div>${escapeHtml(inv.notes)}</div></div>` : ''}
      ${inv.terms ? `<div class="inv-notes-block"><h4>Terms</h4><div>${escapeHtml(inv.terms)}</div></div>` : ''}
      ${bankBlock}
    </div>

    <div class="inv-foot">${escapeHtml(settings.footer || 'Thank you for stocking our books.')}</div>
  </div>`;
}

/** The lines, the ways to pay and the reminder, ready to go on the page. */
function invoicePieces({ inv, showChase, settings, book, cur, payUrl, accent, lineDisc }) {
  const itemsHtml = (inv.items || []).map(it => `<tr>
    <td>${escapeHtml(it.description || '—')}</td>
    <td class="r">${(it.qty || 0)}</td>
    <td class="r">${formatInvoiceUnitPrice(it.unitPrice, getSym(cur))}</td>
    ${lineDisc ? `<td class="r">${clampPercent(it.discountPct) > 0 ? `${clampPercent(it.discountPct)}%` : '—'}</td>` : ''}
    <td class="r"><strong>${fmt(invoiceLineAmount(it), cur)}</strong></td>
  </tr>`).join('');

  const acceptedMethods = getAcceptedPaymentMethodsForBook(book.id);
  const payMethodsLabel = [
    acceptedMethods.includes('stripe') && payUrl && /buy\.stripe\.com/i.test(payUrl) ? 'Stripe' : null,
    acceptedMethods.includes('paypal') && payUrl && /paypal/i.test(payUrl) ? 'PayPal' : null,
    acceptedMethods.includes('interac') && payUrl && /^[^\s@]+@[^\s@]+$/.test(payUrl) ? 'Interac e-Transfer' : null,
    settings.bank ? 'Bank transfer' : null,
  ].filter(Boolean).join(' · ') || 'See payment instructions below';

  // ⚡ Bolt Optimization: Calculate total item quantity upfront using a single imperative loop instead of two separate reduce calls in the template literal
  let totalQty = 0;
  // Shipping and tax lines on a website order's invoice are not books.
  for (const it of (inv.items || [])) if (!isWebsiteInvoice(inv) || !isExtraLine(it)) totalQty += (it.qty || 0);
  const settlesLine = '';

  // The chase record, shown where the invoice is read.
  const chase = invoiceReminderState(inv);
  const chaseNote = (() => {
    if (!showChase) return '';
    if (inv.status === 'paid' || inv.status === 'cancelled') return '';
    if (chase.snoozedUntil && today() <= chase.snoozedUntil) {
      return `<div class="inv-meta-sub no-print" style="margin-top:4px;">📅 Promised to pay by ${escapeHtml(fmtD(chase.snoozedUntil))}</div>`;
    }
    if (chase.lastStatus === 'failed') {
      return `<div class="inv-meta-sub no-print" style="margin-top:4px;">⏰ The last reminder could not be sent</div>`;
    }
    if (!chase.count) return '';
    const lastDay = chase.lastAt ? localDay(chase.lastAt) : '';
    const when = lastDay ? fmtD(lastDay) : '';
    return `<div class="inv-meta-sub no-print" style="margin-top:4px;">⏰ Reminded ${chase.count === 1 ? 'once' : `${chase.count} times`}${when ? `, last on ${escapeHtml(when)}` : ''}</div>`;
  })();
  const divergedNote = inv.ledgerDivergedAt
    ? `<div class="inv-meta-sub" style="margin-top:6px;color:var(--os-text-bad);font-weight:600;">⚠ ledger changed since invoiced — reopen to re-import amounts</div>`
    : '';

  const dyn = isDynamicStripeLink(inv);
  const testBadge = (dyn && inv.stripe.livemode === false) ? `<span style="display:inline-block;margin-left:8px;background:var(--os-red);color:var(--os-text-bad);font-size:12.5px;font-weight:700;padding:3px 8px;border-radius:var(--os-r-pill);">Test mode</span>` : '';
  const dynBadge = dyn ? `<div style="display:inline-flex;align-items:center;gap:6px;background:var(--os-inset);color:var(--os-ink);font-size:12.5px;font-weight:700;padding:5px 12px;border-radius:var(--os-r-pill);margin-bottom:10px;">✓ Stripe checkout · exact amount${testBadge ? ' ' : ''}${testBadge}</div>` : '';
  const payCopy = dyn
    ? `Click below to pay <strong>${fmt(inv.total || 0, cur)}</strong> via Stripe Checkout.`
    : `Click below to pay <strong>${fmt(inv.total || 0, cur)}</strong> securely, or scan the QR with your phone.`;

  // An Interac e-Transfer address is an email, not a page. Putting it in an
  // href made it a RELATIVE link, so the Pay button on a customer's invoice
  // navigated to a path that does not exist. Show the address to send to
  // instead, and only ever link something with a real scheme.
  const payHref = followableUrl(payUrl);

  const payFallback = payUrl ? (payHref
    ? `
    <p class="inv-pay-fallback">Pay online: <a href="${escapeHtml(payHref)}" target="_blank" rel="noopener">${escapeHtml(payUrl)}</a></p>`
    : `
    <p class="inv-pay-fallback">Send an Interac e-Transfer to: <strong>${escapeHtml(payUrl)}</strong></p>`) : '';

  const payBlock = payUrl ? `
    <section class="inv-pay"${payHref ? ` data-pdf-link="${escapeHtml(payHref)}"` : ''} style="--book-accent:${accent};">
      <div class="inv-pay-info">
        ${dynBadge}
        <h3>Pay this invoice</h3>
        <p>${payCopy}</p>
        ${payHref
    ? `<a class="pay-btn" href="${escapeHtml(payHref)}" target="_blank" rel="noopener">Pay ${fmt(inv.total || 0, cur)} →</a>`
    : `<p class="inv-pay-address">Send <strong>${fmt(inv.total || 0, cur)}</strong> by Interac e-Transfer to<br><strong>${escapeHtml(payUrl)}</strong></p>`}
        <div class="pay-methods">${payMethodsLabel}</div>
      </div>
      <div class="inv-qr"></div>
    </section>
    ${payFallback}` : '';

  const bankBlock = settings.bank ? `
    <div class="inv-notes-block">
      <h4>Bank transfer details</h4>
      <div>${escapeHtml(settings.bank)}</div>
    </div>` : '';
  return { itemsHtml, totalQty, settlesLine, chaseNote, divergedNote, payBlock, bankBlock };
}

// Pulls just the .invoice-paper visual styles from the live page so the
// standalone invoice document stays pixel-identical to the on-screen preview
// without duplicating ~60 lines of CSS in JS. We deliberately grab only the
// invoice-scoped rules — NOT the whole <head> — because copying document.head
// dragged in the app's print-isolation rule (`body > *:not(#m-invoice-view)
// {display:none}`), which has no #m-invoice-view to match in this standalone doc
// and so blanked the entire page in the PDF. Cross-origin sheets (Google Fonts)
// throw on .cssRules access and are skipped — their fonts come via the <link>.
export function collectInvoicePaperCss() {
  const out = [];
  for (const sheet of Array.from(document.styleSheets || [])) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    if (!rules) continue;
    for (const rule of Array.from(rules)) {
      // Plain style rules scoped to the invoice paper; @media/@font-face blocks
      // (no selectorText) are skipped — we supply our own clean print rules.
      if (rule.selectorText && rule.selectorText.includes('.invoice-paper')) {
        out.push(rule.cssText);
      }
    }
  }
  return out.join('\n');
}

// Returns the invoice paper's inner HTML with the live QR (drawn to a <canvas>
// at view time) inlined as a PNG <img>, so it survives outside the live preview
// (standalone file, print window, or rasterized PDF).
/**
 * The QR box's tappable-in-a-PDF attribute, or nothing.
 *
 * Only ever a real, followable payment page: an Interac e-Transfer "link" is
 * an email address, and the QR for one is an instruction to send money from
 * your banking app, not somewhere to be sent on tapping.
 */
function qrLinkAttr(inv) {
  const url = pdfSafeLinkUrl(followableUrl(invoiceShownPayLink(inv)));
  return url ? ` data-pdf-link="${escapeHtml(url)}"` : '';
}

export function invoicePaperBodyWithQR(inv) {
  let bodyInner = renderInvoicePaperHTML(inv);
  const liveQr = document.querySelector('#invoice-print-area .inv-qr canvas');
  if (liveQr) {
    try {
      // data-pdf-link, not an href: this is a picture of a link, and wrapping
      // it in an anchor would change how the paper prints and emails. The PDF
      // builder reads the attribute and lays a tappable rectangle over the
      // code, so a customer reading on a phone — the one device that cannot
      // scan its own screen — can still get to the payment page.
      bodyInner = bodyInner.replace(
        '<div class="inv-qr"></div>',
        `<div class="inv-qr"${qrLinkAttr(inv)}><img src="${liveQr.toDataURL('image/png')}" width="104" height="104" alt="Scan to pay" style="display:block;"></div>`
      );
    } catch (e) { }
  }
  return bodyInner;
}

// The invoice paper's inner HTML with its OWN QR drawn in, for the invoices
// with nobody looking at them — a reminder sent from the background sweep, or
// a test-send, has no open invoice view to borrow a live canvas from the way
// invoicePaperBodyWithQR does. Mirrors the QR draw in viewInvoice() (the QRCode
// library, not a live view) into a detached node instead.
export function invoicePaperBodyWithHeadlessQR(inv) {
  let bodyInner = renderInvoicePaperHTML(inv);
  const payUrl = invoiceShownPayLink(inv);
  if (!payUrl) return bodyInner;
  let qrHolder;
  try {
    qrHolder = document.createElement('div');
    qrHolder.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(qrHolder);
    const canvas = renderQrCode(qrHolder, { text: payUrl, width: 104, height: 104, colorDark: '#0e0c0a', colorLight: '#ffffff', correctLevel: 'M' });
    if (canvas) {
      bodyInner = bodyInner.replace(
        '<div class="inv-qr"></div>',
        `<div class="inv-qr"${qrLinkAttr(inv)}><img src="${canvas.toDataURL('image/png')}" width="104" height="104" alt="Scan to pay" style="display:block;"></div>`
      );
    }
  } catch (e) { /* the PDF still carries the link as text — the QR is a nicety */ }
  finally { if (qrHolder) { try { qrHolder.remove(); } catch (e) { } } }
  return bodyInner;
}

// Builds a fully self-contained invoice document with the Stripe pay link embedded
// (clickable button + scannable QR + plain-text URL) that survives PDF export and
// email-client styling — so the link is never dropped when the invoice is sent.
export function buildStandaloneInvoiceHTML(inv) {
  const bodyInner = invoicePaperBodyWithQR(inv);

  // Only the font stylesheets/preconnects are carried over from the page; the
  // rest of the document is our own clean, print-safe CSS.
  const fontLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"], link[rel="preconnect"]'))
    .filter(l => /fonts\.(googleapis|gstatic)\.com/.test(l.href || ''))
    .map(l => l.outerHTML).join('\n');

  const css = `
    *{box-sizing:border-box;}
    html,body{margin:0;padding:0;}
    body{background:#f0ece4;padding:40px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;}
    .invoice-paper{background:#fff;} /* token-ok: standalone document, no :root loaded */
    ${collectInvoicePaperCss()}
    .invoice-paper .inv-pay{display:flex !important;}
    @page{margin:0.4in !important;}
    @media print{
      html,body{background:#fff !important;margin:0 !important;padding:0 !important;} /* token-ok: standalone document */
      body{padding:0 !important;}
      .invoice-paper{border-radius:0 !important;}
      .invoice-paper .inv-head{margin-bottom: 8px !important; padding: 20px 24px !important;}
      .invoice-paper .inv-meta-grid{margin-bottom: 16px !important; gap: 8px !important;}
      .invoice-paper .inv-meta-grid > div{padding: 12px 14px !important;}
      .invoice-paper .inv-items{margin-bottom: 12px !important;}
      .invoice-paper .inv-items th{padding-bottom: 6px !important;}
      .invoice-paper .inv-items td{padding: 8px 12px !important;}
      .invoice-paper .inv-totals{margin-bottom: 16px !important;}
      .invoice-paper .inv-totals .tr{padding: 4px 12px !important;}
      .invoice-paper .inv-totals .grand{margin-top: 4px !important; padding: 10px 12px !important;}
      .invoice-paper .inv-pay{margin-bottom: 16px !important; padding: 12px 16px !important; gap: 12px !important; display:flex !important; -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important;}
      .invoice-paper .inv-pay .pay-btn{display:inline-block !important; -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important;}
      .invoice-paper .inv-pay .inv-qr{padding: 6px !important;}
      .invoice-paper .inv-pay .inv-qr img,
      .invoice-paper .inv-pay .inv-qr canvas { width: 80px !important; height: 80px !important; }
      .invoice-paper .inv-pay-fallback{margin: -8px 2px 12px !important;}
      .invoice-paper .inv-notes{padding-top: 10px !important;}
      .invoice-paper .inv-notes .inv-notes-block{margin-bottom: 8px !important;}
      .invoice-paper .inv-foot{margin-top: 12px !important;}
    }
  `;

  const head = `<meta charset="utf-8"><title>Invoice ${escapeHtml(inv.num || '')}</title>${fontLinks}<style>${css}</style>`;
  const body = `<body><div class="invoice-paper">${bodyInner}</div></body>`;
  return `<!doctype html><html><head>${head}</head>${body}</html>`;
}
