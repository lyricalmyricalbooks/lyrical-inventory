// Printing an invoice, and saving it as a file or a PDF.
import { invoiceHome } from '../core/invoice-records.js';
import { $ } from '../lib/dom.js';
import { downloadText } from '../lib/download.js';
import { HTML2CANVAS_SCRIPT_URL, JSPDF_SCRIPT_URL, loadExternalScript } from '../lib/external-scripts.js';
import { pdfLinkPlacements, pdfSafeLinkUrl } from '../lib/pdf-links.js';
import { showToast } from '../lib/toast.js';
import { buildStandaloneInvoiceHTML, invoicePaperBodyWithHeadlessQR, invoicePaperBodyWithQR } from './invoices-paper.js';
import { invoiceShownPayLink, openInvoice } from './invoices-state.js';

export function printInvoice() {
  if (!openInvoice.viewId) return;
  const inv = invoiceHome(openInvoice.viewId).inv;
  if (!inv) return;
  // Print the self-contained invoice document (its own clean stylesheet — no app
  // chrome, scripts, or print-isolation CSS) via a hidden, off-screen iframe.
  // An iframe can't be blocked like a popup and prints only its own document, so
  // "Save as PDF" renders the invoice instead of a blank page. buildStandalone-
  // InvoiceHTML captures the live QR. Falls back to a popup, then window.print().
  const html = buildStandaloneInvoiceHTML(inv);
  let iframe;
  try {
    iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    // Real page-sized dimensions but parked off-screen: some engines print a
    // blank page from a 0×0 or visibility:hidden frame, so size it and hide it
    // by position instead.
    iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;height:1123px;border:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    const triggerPrint = () => {
      try { iframe.contentWindow.focus(); iframe.contentWindow.print(); }
      catch (e) { printInvoiceViaPopup(html); }
      finally { setTimeout(() => { try { iframe.remove(); } catch (e) { } }, 1500); }
    };
    // Wait for the doc (and its embedded QR/image + fonts) to settle, otherwise
    // the QR/styles may be missing in the PDF.
    if (iframe.contentWindow.document.readyState === 'complete') {
      setTimeout(triggerPrint, 250);
    } else {
      iframe.addEventListener('load', () => setTimeout(triggerPrint, 250), { once: true });
    }
  } catch (e) {
    if (iframe) { try { iframe.remove(); } catch (_) { } }
    printInvoiceViaPopup(html);
  }
}

// Last-resort print path: open the standalone invoice doc in a new tab and print
// it. Used when the hidden-iframe route is unavailable (e.g. sandboxed frames).
export function printInvoiceViaPopup(html) {
  const w = window.open('', '_blank');
  if (!w) {
    // Popup blocked too — fall back to printing the page (the @media print CSS
    // in index.html isolates #m-invoice-view) and nudge toward Download instead.
    showToast('Allow popups to print, or use “Download” and print the saved file.', 'warn');
    window.print();
    return;
  }
  w.document.open(); w.document.write(html); w.document.close();
  const go = () => { try { w.focus(); w.print(); } catch (e) { } };
  if (w.document.readyState === 'complete') setTimeout(go, 250);
  else w.addEventListener('load', () => setTimeout(go, 250), { once: true });
}

export function downloadInvoiceHTML(opts) {
  const invoiceId = opts?.id || openInvoice.viewId;
  if (!invoiceId) return;
  const inv = invoiceHome(invoiceId).inv;
  if (!inv) return;
  const html = buildStandaloneInvoiceHTML(inv);
  downloadText(html, `${inv.num}.html`, 'text/html');
  if (!(opts && opts.silent)) {
    showToast(invoiceShownPayLink(inv)
      ? '✓ Invoice downloaded with the Stripe pay link embedded — attach it or print to PDF.'
      : '✓ Invoice downloaded (open & print to PDF).');
  }
}

// jsPDF + html2canvas are ~0.5 MB combined, so they're only fetched the first
// time the user actually exports a PDF (not on every page load).
export async function ensurePdfLibs() {
  if (!(window.jspdf && window.jspdf.jsPDF)) {
    await loadExternalScript(JSPDF_SCRIPT_URL);
  }
  if (!window.html2canvas) {
    await loadExternalScript(HTML2CANVAS_SCRIPT_URL);
  }
}

// The shared core of every invoice PDF this app produces: render `bodyInner`
// (the invoice paper's HTML, QR already burned in one way or another) into an
// off-screen node inside THIS document so the app's already-loaded fonts apply
// (correct typography even offline), rasterize with html2canvas, and place the
// result into an A4 jsPDF — paginated if the invoice is tall enough to need
// it. Returns the unsaved jsPDF instance; what happens to it (saved to disk,
// or read back out as base64 for an email attachment) is the caller's job.
/**
 * Every link on the paper, measured while it is still real HTML.
 *
 * Has to run before html2canvas: once the paper is a photograph there is
 * nothing left to measure. Positions come back relative to the paper's own
 * top-left corner, so they survive the holder being parked off-screen.
 *
 * The QR box carries its URL on a data attribute rather than an href — it is a
 * picture of a link, not a link — so that tapping the QR on a phone screen
 * does what pointing a camera at it would.
 */
function invoicePdfLinkRects(paperEl) {
  const out = [];
  if (!paperEl || typeof paperEl.getBoundingClientRect !== 'function') return out;
  const base = paperEl.getBoundingClientRect();
  const nodes = paperEl.querySelectorAll('a[href], [data-pdf-link]');
  for (const el of nodes) {
    const url = pdfSafeLinkUrl(el.getAttribute('data-pdf-link') || el.getAttribute('href'));
    if (!url) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    out.push({ x: box.left - base.left, y: box.top - base.top, w: box.width, h: box.height, url });
  }
  // Biggest first, so a broad catch-all region (the whole pay box) is laid
  // down before the precise targets inside it (the button, the QR). Where two
  // annotations overlap, a reader generally takes the later one, and the
  // specific one is the one whose tooltip and highlight should win. They point
  // at the same page either way, so the worst case is cosmetic — but only if
  // the order is deliberate rather than however the markup happened to nest.
  out.sort((a, b) => (b.w * b.h) - (a.w * a.h));
  return out;
}

// One A4 page's printable area, in the CSS pixels of the 780px-wide paper the
// PDF photographs: (842pt - 2×24pt margin) × 780px / (595pt - 2×24pt).
// Less a few pixels, so rounding in the photograph never spills a sliver onto
// a second page.
const INVOICE_PDF_PAGE_PX = Math.floor((842 - 48) * 780 / (595 - 48)) - 12;

async function buildInvoiceJsPdf(bodyInner) {
  await ensurePdfLibs();

  const holder = document.createElement('div');
  holder.setAttribute('aria-hidden', 'true');
  holder.style.cssText = 'position:fixed;left:-9999px;top:0;width:780px;background:#fff;'; /* token-ok: rasterised into a printed PDF — must not follow the theme */
  // A short invoice (no pay box, one line) used to end halfway down the page,
  // its outline stopping mid-sheet. The paper is stretched to one full A4 page
  // (the PDF's printable area, at this 780px width) with the thank-you line
  // pinned to the bottom, so every invoice reads as a whole page.
  // The paper comes first: it is the holder's first element, the one photographed.
  holder.innerHTML = `<div class="invoice-paper pdf-page-fill" style="box-shadow:none;border-radius:0;max-width:none;">${bodyInner}</div><style>.pdf-page-fill{box-sizing:border-box;display:flex;flex-direction:column;min-height:${INVOICE_PDF_PAGE_PX}px;}.pdf-page-fill>div{flex:1 0 auto;display:flex;flex-direction:column;}.pdf-page-fill .inv-foot{margin-top:auto;padding-top:24px;}</style>`;
  document.body.appendChild(holder);
  try {
    try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) { }

    const paper = holder.firstElementChild;
    // Measured before the photograph is taken, and after the fonts have
    // settled — a link measured against a fallback font sits over the wrong
    // words once the real one loads and reflows the line.
    const paperWidth = paper.getBoundingClientRect().width;
    const linkRects = invoicePdfLinkRects(paper);

    const canvas = await window.html2canvas(paper, {
      scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false
    });

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    const margin = 24;
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const imgW = pageW - margin * 2;
    const imgH = canvas.height * (imgW / canvas.width);
    const imgData = canvas.toDataURL('image/png');
    const contentH = pageH - margin * 2;

    if (imgH <= contentH) {
      pdf.addImage(imgData, 'PNG', margin, margin, imgW, imgH);
    } else {
      // Taller than one page: place the full image and shift it up per page so
      // each page shows the next slice (content outside the page is clipped).
      let heightLeft = imgH, position = margin;
      pdf.addImage(imgData, 'PNG', margin, position, imgW, imgH);
      heightLeft -= contentH;
      while (heightLeft > 0) {
        position = margin - (imgH - heightLeft);
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', margin, position, imgW, imgH);
        heightLeft -= contentH;
      }
    }

    // The image is a picture of the paper, links and all — flat, unselectable
    // and untappable. Lay the real links back over it as PDF annotations, so
    // the Pay button and the written-out URL do on the emailed invoice what
    // they do on screen. Scale is points-per-CSS-pixel of the paper itself,
    // which is independent of how sharp the photograph above is.
    const linkScale = paperWidth > 0 ? imgW / paperWidth : 0;
    const placements = pdfLinkPlacements(linkRects, {
      scale: linkScale,
      margin,
      contentHeight: contentH,
      pageCount: pdf.internal.getNumberOfPages(),
    });
    if (placements.length) {
      const lastPage = pdf.internal.getNumberOfPages();
      for (const spot of placements) {
        pdf.setPage(spot.page);
        pdf.link(spot.x, spot.y, spot.w, spot.h, { url: spot.url });
      }
      // Leave the cursor where the drawing left it, rather than on whichever
      // page happened to carry the last link.
      pdf.setPage(lastPage);
    }

    return pdf;
  } finally {
    holder.remove();
  }
}

/**
 * The invoice PDF, headless — built the same way as a downloaded PDF, but for
 * an invoice nobody has open: a reminder sent from the background sweep, or
 * the settings "send me a test reminder" button, both fire for an invoice
 * that may not be the one on screen. Returns `{ filename, mimeType, base64 }`,
 * or null on any failure — best-effort, since a reminder should still reach
 * the customer with its payment link even if the PDF render fails.
 */
export async function buildInvoicePdfAttachment(inv) {
  try {
    const pdf = await buildInvoiceJsPdf(invoicePaperBodyWithHeadlessQR(inv));
    const dataUri = pdf.output('datauristring');
    const base64 = dataUri.split(',')[1] || '';
    if (!base64) return null;
    return { filename: `${inv.num || 'invoice'}.pdf`, mimeType: 'application/pdf', base64 };
  } catch (e) {
    console.warn('Could not build the invoice PDF for a reminder email', e);
    return null;
  }
}

// One-click, true PDF download — no browser print dialog. Falls back to the
// print/Save-as-PDF flow if the libraries can't be loaded.
export async function downloadInvoicePDF() {
  if (!openInvoice.viewId) return;
  const inv = invoiceHome(openInvoice.viewId).inv;
  if (!inv) return;
  const btn = $('inv-pdf-btn');
  const prevLabel = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = '… Building PDF'; }

  try {
    const pdf = await buildInvoiceJsPdf(invoicePaperBodyWithQR(inv));
    pdf.save(`${inv.num || 'invoice'}.pdf`);
    showToast('✓ PDF downloaded');
  } catch (e) {
    console.error('PDF export failed:', e);
    showToast('Could not build the PDF — opening the print dialog instead.', 'warn');
    printInvoice();
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = prevLabel; }
  }
}
