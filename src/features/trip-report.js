/** The printable report of one trip, with its receipts. */
import { ensurePdfJs } from '../lib/external-scripts.js';
import { pdfSource } from '../lib/external-scripts.js';
import { _tcOpenTripName } from './tax-entries.js';
import { loadReceiptFolderHandle, resolveLocalReceiptFile } from './receipts.js';
import { escapeHtml } from '../lib/html.js';
import { fmtLongDate } from '../lib/dates.js';
import { fmt, getSym } from '../lib/money.js';
import { deductibleAmount, deductibleRate } from '../lib/deductibility.js';
import { _tcFindTripRecord } from './tax-records.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { showToast } from '../lib/toast.js';

// ── PRINTABLE TRIP REPORT ─────────────────────────────────────────────────
// A standalone document (its own stylesheet, no app chrome) printed from a
// popup, matching how invoices and the sales tracker already print. Remote
// receipt URLs embed as thumbnails; local:// receipts live in the publisher's
// own folder and can't be read from a detached document, so they are listed
// by filename instead of silently printing as broken images.
function _tcTripReportReceipts(items) {
  const refs = [];
  items.forEach(item => {
    const files = (Array.isArray(item.receiptFiles) && item.receiptFiles.length)
      ? item.receiptFiles
      : (item.receipt ? [item.receipt] : []);
    files.forEach(r => {
      if (typeof r !== 'string' || !r) return;
      const meta = { desc: item.desc || '', date: item.date || '' };
      if (r.startsWith('local://')) {
        const path = r.replace('local://', '');
        refs.push({ ...meta, source: 'local', path, name: path.split('/').pop() });
      } else if (/^https?:\/\//i.test(r)) {
        refs.push({ ...meta, source: 'remote', url: r, name: r.split('/').pop().split('?')[0] || 'receipt' });
      }
    });
  });
  return refs;
}

/** True when a filename/URL looks like a PDF rather than an image. */
function _tcIsPdfName(name) {
  return /\.pdf(?:$|[?#])/i.test(name || '');
}

function _tcBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('read failed'));
    fr.readAsDataURL(blob);
  });
}

// Rasterise a PDF receipt's pages to PNG data URLs. A printed <embed>/<iframe>
// of a PDF renders blank in every engine, so the only way to actually SHOW a
// PDF receipt on the page is to draw it. pdf.js is fetched on demand and this
// rejects offline, which the caller downgrades to a filename listing.
async function _tcPdfToImages(blob, maxPages = 3) {
  const pdfjsLib = await ensurePdfJs();
  const buf = await blob.arrayBuffer();
  const doc = await pdfjsLib.getDocument(pdfSource(buf)).promise;
  const pages = [];
  const count = Math.min(doc.numPages, maxPages);
  for (let n = 1; n <= count; n++) {
    const page = await doc.getPage(n);
    // 1.8× gives a thumbnail that still reads when printed at ~30% width.
    const viewport = page.getViewport({ scale: 1.8 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    pages.push({ dataUrl: canvas.toDataURL('image/png'), page: n, total: doc.numPages });
  }
  return pages;
}

// Turn every receipt reference into something printable. Local files are read
// through the connected folder handle; remote ones are fetched so they can be
// inlined as data URLs (a remote <img> often fails to load in time for the
// print dialog, and a cross-origin PDF can't be rasterised any other way).
// Anything that can't be resolved comes back in `missing` with a reason, so
// the report says why instead of silently dropping a receipt.
async function _tcResolveReceiptImages(refs) {
  const resolved = [];
  const missing = [];
  if (!refs.length) return { resolved, missing };

  let dirHandle = null;
  let folderReason = 'receipt folder not connected';
  if (refs.some(r => r.source === 'local')) {
    try { dirHandle = await loadReceiptFolderHandle(); } catch (e) { dirHandle = null; }
    // A stored handle can still be un-permissioned after a browser restart, so
    // ask once here rather than failing every file with a misleading reason.
    if (dirHandle?.queryPermission) {
      try {
        let perm = await dirHandle.queryPermission({ mode: 'read' });
        if (perm !== 'granted' && dirHandle.requestPermission) {
          perm = await dirHandle.requestPermission({ mode: 'read' });
        }
        if (perm !== 'granted') { dirHandle = null; folderReason = 'folder access not granted'; }
      } catch (e) { /* older engines without the permission API — just try the read */ }
    }
  }

  for (const ref of refs) {
    try {
      let blob = null;
      if (ref.source === 'local') {
        if (!dirHandle) { missing.push({ ...ref, reason: folderReason }); continue; }
        blob = await resolveLocalReceiptFile(dirHandle, ref.path);
      } else {
        const res = await fetch(ref.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = await res.blob();
      }

      const isPdf = _tcIsPdfName(ref.name) || (blob.type || '').includes('pdf');
      if (isPdf) {
        const pages = await _tcPdfToImages(blob);
        if (!pages.length) throw new Error('no pages rendered');
        pages.forEach(p => resolved.push({
          ...ref,
          dataUrl: p.dataUrl,
          pageLabel: p.total > 1 ? `page ${p.page} of ${p.total}` : '',
        }));
      } else {
        resolved.push({ ...ref, dataUrl: await _tcBlobToDataUrl(blob) });
      }
    } catch (e) {
      missing.push({ ...ref, reason: _tcIsPdfName(ref.name) ? 'PDF could not be rendered' : 'file could not be read' });
    }
  }
  return { resolved, missing };
}

async function exportTripPDF(tripName) {
  const name = (tripName || _tcOpenTripName || '').trim();
  const detail = window._tcTripDetail;
  if (!name || !detail || !detail.byName || !detail.byName[name]) {
    showToast('⚠ Trip details not found', 'warn');
    return;
  }

  // The window has to open in the click's own turn — a window.open() after an
  // await is treated as an unsolicited popup and blocked. It holds a placeholder
  // while the receipts are read, then gets the finished document written into it.
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) {
    showToast('Pop-up blocked — allow pop-ups to print the trip report', 'warn');
    return;
  }
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Trip report — ${escapeHtml(name)}</title></head>
    <body style="font-family:-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;padding:40px;color:#6b635c;">
    Preparing the trip report and its receipts…</body></html>`);
  win.document.close();

  const { baseCurrency } = detail;
  const { items, total, count, categories } = detail.byName[name];
  const deductibleTotal = detail.byName[name].deductible ?? total;
  const rec = _tcFindTripRecord(name);
  const budget = TAX_CENTER.tripBudgets?.[name] || 0;

  const sorted = items.slice().sort((a, b) => {
    const dA = a.date || '';
    const dB = b.date || '';
    return dA > dB ? 1 : dA < dB ? -1 : 0;
  });

  const { metaRows, budgetLine, catRows, expenseRows, resolved, thumbs, missingList } = await reportPieces({ baseCurrency, total, count, categories, rec, budget, sorted });
  const receiptsSection = (thumbs || missingList)
    ? `<h2>Receipts</h2>${thumbs ? `<div class="thumbs">${thumbs}</div>` : ''}${missingList}`
    : '';

  const printedOn = fmtLongDate(new Date());

  const html = tripPage({ name, baseCurrency, total, deductibleTotal, rec, metaRows, budgetLine, catRows, expenseRows, receiptsSection, printedOn });

  if (win.closed) return;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  // Images are inline data URLs, so they only need a paint before printing.
  setTimeout(() => { try { win.print(); } catch (e) { } }, resolved.length ? 600 : 350);
  showToast('✓ Trip report ready — use “Save as PDF” in the print dialog');
}

/** The facts, the costs by kind, the costs one by one, and the receipts. */
async function reportPieces({ baseCurrency, total, count, categories, rec, budget, sorted }) {
  const metaRows = [
    rec?.destination ? ['Destination', rec.destination] : null,
    (rec?.startDate || rec?.endDate) ? ['Dates', [rec.startDate, rec.endDate].filter(Boolean).join(' – ')] : null,
    rec?.purpose ? ['Business purpose', rec.purpose] : null,
    ['Expenses', `${count} item${count === 1 ? '' : 's'}`],
    ['Reporting currency', baseCurrency],
  ].filter(Boolean).map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('');

  let budgetLine = '';
  if (budget > 0) {
    const over = total > budget;
    const delta = Math.abs(total - budget);
    budgetLine = `<div class="budget ${over ? 'over' : 'under'}">
      Budget ${fmt(budget, baseCurrency)} &nbsp;·&nbsp;
      ${over ? `Over by ${fmt(delta, baseCurrency)}` : `${fmt(delta, baseCurrency)} remaining`}
    </div>`;
  }

  const catRows = Object.entries(categories || {})
    .sort((a, b) => b[1] - a[1])
    .map(([cat, amt]) => `<tr>
      <td>${escapeHtml(cat)}</td>
      <td class="r">${total > 0 ? ((amt / total) * 100).toFixed(1) : '0.0'}%</td>
      <td class="r">${fmt(amt, baseCurrency)}</td>
      <td class="r">${fmt(deductibleAmount(cat, amt), baseCurrency)}${deductibleRate(cat) < 1 ? ` <small>(${Math.round(deductibleRate(cat) * 100)}% limit)</small>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty">No expenses assigned to this trip.</td></tr>';

  const expenseRows = sorted.map(item => `<tr>
      <td>${escapeHtml(item.date || '—')}</td>
      <td>${escapeHtml(item.desc || '')}</td>
      <td>${escapeHtml(item.cat || '')}</td>
      <td class="r">${escapeHtml(getSym(item.origCurrency || 'CAD'))}${Number(item.origAmount || 0).toFixed(2)}</td>
      <td class="r">${fmt(item.baseAmount, baseCurrency)}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty">No expenses assigned to this trip yet.</td></tr>';

  // Receipts are read/rasterised before the document is written, so the print
  // window opens with every image already inlined as a data URL.
  const refs = _tcTripReportReceipts(sorted);
  let resolved = [];
  let missing = [];
  if (refs.length) {
    showToast(`Preparing ${refs.length} receipt${refs.length === 1 ? '' : 's'} for the report…`);
    ({ resolved, missing } = await _tcResolveReceiptImages(refs));
  }

  const thumbs = resolved.map(r => `<figure class="thumb">
      <img src="${r.dataUrl}" alt="${escapeHtml(r.desc || r.name)}">
      <figcaption>${escapeHtml([r.date, r.desc, r.pageLabel].filter(Boolean).join(' · '))}</figcaption>
    </figure>`).join('');
  const missingList = missing.length
    ? `<div class="local-note"><b>${missing.length} receipt${missing.length === 1 ? '' : 's'} could not be shown:</b>
        ${missing.map(m => `${escapeHtml(m.name)} (${escapeHtml(m.reason)})`).join(', ')}</div>`
    : '';
  return { metaRows, budgetLine, catRows, expenseRows, resolved, thumbs, missingList };
}

/** The page to print. */
function tripPage({ name, baseCurrency, total, deductibleTotal, rec, metaRows, budgetLine, catRows, expenseRows, receiptsSection, printedOn }) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>Trip report — ${escapeHtml(name)}</title>
  <style>
    @page { size: letter portrait; margin: 0.55in; }
    * { box-sizing: border-box; }
    html, body { background: #fff; color: #14110e; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; }
    .head { border-bottom: 2px solid #14110e; padding-bottom: 12px; margin-bottom: 18px; }
    .eyebrow { font-size: 8.5pt; font-weight: 800; letter-spacing: .16em; text-transform: uppercase; color: #B4271A; }
    h1 { margin: 6px 0 2px; font-size: 21pt; font-weight: 800; letter-spacing: -.01em; }
    .sub { font-size: 9.5pt; color: #6b635c; }
    .totals { display: flex; align-items: baseline; gap: 12px; margin: 16px 0 6px; }
    .totals .amount { font-size: 20pt; font-weight: 800; }
    .totals .label { font-size: 9pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #6b635c; }
    .budget { display: inline-block; font-size: 9.5pt; font-weight: 700; padding: 4px 10px; border-radius: 999px; margin-bottom: 14px; }
    .budget.under { background: #e7f4ea; color: #1f6b36; }
    .budget.over { background: #fbe9e6; color: #97281a; }
    h2 { font-size: 11pt; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: #B4271A; margin: 22px 0 8px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e3ddd3; vertical-align: top; }
    thead th { font-size: 8.5pt; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: #6b635c; border-bottom: 1.5px solid #14110e; }
    td.r, th.r { text-align: right; }
    td.empty { text-align: center; color: #6b635c; font-style: italic; }
    tfoot td { font-weight: 800; border-top: 1.5px solid #14110e; border-bottom: none; }
    .meta th { width: 34%; font-weight: 700; color: #6b635c; }
    .notes { margin-top: 10px; padding: 10px 12px; background: #faf7f1; border-left: 3px solid #E8402A; font-size: 9.5pt; }
    .thumbs { display: flex; flex-wrap: wrap; gap: 10px; }
    .thumb { margin: 0; width: 30%; }
    .thumb img { width: 100%; border: 1px solid #e3ddd3; border-radius: 4px; }
    .thumb figcaption { font-size: 8pt; color: #6b635c; margin-top: 3px; }
    .local-note { margin-top: 10px; font-size: 9pt; color: #6b635c; }
    .foot { margin-top: 26px; padding-top: 10px; border-top: 1px solid #e3ddd3; font-size: 8.5pt; color: #6b635c; }
    @media print { .thumb { break-inside: avoid; } tr { break-inside: avoid; } }
  </style>
  </head><body>
    <div class="head">
      <div class="eyebrow">Business trip report</div>
      <h1>${escapeHtml(name)}</h1>
      <div class="sub">Lyricalmyrical Books &nbsp;·&nbsp; prepared ${escapeHtml(printedOn)}</div>
    </div>

    <div class="totals">
      <div class="amount">${fmt(deductibleTotal, baseCurrency)}</div>
      <div class="label">Total deductible spend${deductibleTotal !== total ? ` (of ${fmt(total, baseCurrency)} spent)` : ''}</div>
    </div>
    ${budgetLine}

    <h2>Trip details</h2>
    <table class="meta"><tbody>${metaRows}</tbody></table>
    ${rec?.notes ? `<div class="notes">${escapeHtml(rec.notes)}</div>` : ''}

    <h2>Spend by tax category</h2>
    <table>
      <thead><tr><th>Tax category</th><th class="r">Share</th><th class="r">Spent (${escapeHtml(baseCurrency)})</th><th class="r">Deductible</th></tr></thead>
      <tbody>${catRows}</tbody>
      <tfoot><tr><td>Total</td><td class="r"></td><td class="r">${fmt(total, baseCurrency)}</td><td class="r">${fmt(deductibleTotal, baseCurrency)}</td></tr></tfoot>
    </table>

    <h2>Expenses</h2>
    <table>
      <thead><tr><th>Date</th><th>Description</th><th>Tax category</th><th class="r">Original</th><th class="r">${escapeHtml(baseCurrency)}</th></tr></thead>
      <tbody>${expenseRows}</tbody>
      <tfoot><tr><td colspan="4">Total</td><td class="r">${fmt(total, baseCurrency)}</td></tr></tfoot>
    </table>

    ${receiptsSection}

    <div class="foot">Amounts converted to ${escapeHtml(baseCurrency)} at the rate stored with each expense. Generated by Lyricalmyrical Inventory.</div>
  </body></html>`;
  return html;
}

export {
  _tcBlobToDataUrl, _tcIsPdfName, _tcPdfToImages, _tcResolveReceiptImages, _tcTripReportReceipts, exportTripPDF,
};
