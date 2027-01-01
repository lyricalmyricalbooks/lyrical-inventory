// Fair kit — the paper a stall needs: the packing list, the price sign, the
// pay-by-phone codes and the tally sheet, and the one window they print from.
//
// Every sheet is a function from plain data to a whole page of HTML. Which
// books, how many and at what price is decided on the fair set-up page
// (fair-setup.js); nothing here reads the screen.
import { createStripePaymentLinkForAmount } from './stripe-links.js';
import { codeToSymbol, convertCurrency, currencyToCode, posFormat } from './pos.js';
import { escapeHtml } from '../lib/html.js';
import { fairDates } from '../lib/fair-plan.js';
import { computeTallyRowHeights, computeQrCardSize } from '../lib/print-sheet-layout.js';
import { qrToSvg } from '../lib/qrcode.js';
import { showToast } from '../lib/toast.js';
import { getReconStripeKey } from '../core/stripe-memory.js';

// ── TALLY SHEET ──
// Same shape as computeQrSheetLayoutSizes() below: a pure lookup from row
// count to the font/spacing tier that keeps the printed sheet on one page.
function computeSalesTrackerLayoutSizes(visualRows, includeNotes) {
  let rowHeight = 56;
  let priceRowHeight = 28;
  let thHeight = 32;
  let titleFontSize = '11.5pt';
  let authorFontSize = '9pt';
  let packedFontSize = '8.5pt';
  let thFontSize = '11pt';
  let metaFontSize = '12pt';
  let metaGap = '36px';
  let grandBoxW = '110px';
  let grandBoxH = '44px';
  let grandLabelFontSize = '14pt';
  let grandMarginTop = '18px';

  if (visualRows === 1) {
    rowHeight = 220;
    thHeight = 44;
    titleFontSize = '18pt';
    authorFontSize = '12.5pt';
    packedFontSize = '11.5pt';
    thFontSize = '13pt';
    metaFontSize = '13.5pt';
    metaGap = '48px';
    grandBoxW = '140px';
    grandBoxH = '56px';
    grandLabelFontSize = '16pt';
    grandMarginTop = '28px';
  } else if (visualRows === 2) {
    rowHeight = 150;
    priceRowHeight = 50;
    thHeight = 40;
    titleFontSize = '15pt';
    authorFontSize = '11pt';
    packedFontSize = '10.5pt';
    thFontSize = '12pt';
    metaFontSize = '13pt';
    metaGap = '42px';
    grandBoxW = '130px';
    grandBoxH = '50px';
    grandLabelFontSize = '15pt';
    grandMarginTop = '24px';
  } else if (visualRows <= 4) {
    rowHeight = 100;
    priceRowHeight = 38;
    thHeight = 36;
    titleFontSize = '13.5pt';
    authorFontSize = '10pt';
    packedFontSize = '9.5pt';
    thFontSize = '11.5pt';
    metaFontSize = '12.5pt';
    metaGap = '38px';
    grandBoxW = '120px';
    grandBoxH = '46px';
    grandLabelFontSize = '14.5pt';
    grandMarginTop = '20px';
  } else if (visualRows <= 6) {
    rowHeight = 75;
    priceRowHeight = 32;
    thHeight = 32;
    titleFontSize = '12pt';
    authorFontSize = '9.5pt';
    packedFontSize = '9pt';
    thFontSize = '11pt';
  } else if (visualRows <= 9) {
    rowHeight = 56;
    priceRowHeight = 28;
    thHeight = 32;
    titleFontSize = '11.5pt';
    authorFontSize = '9pt';
    packedFontSize = '8.5pt';
    thFontSize = '11pt';
  } else if (visualRows <= 14) {
    rowHeight = 42;
    priceRowHeight = 24;
    thHeight = 28;
    titleFontSize = '10.5pt';
    authorFontSize = '8.5pt';
    packedFontSize = '8pt';
    thFontSize = '10pt';
    grandBoxW = '100px';
    grandBoxH = '38px';
    grandLabelFontSize = '13pt';
    grandMarginTop = '14px';
  } else {
    rowHeight = 32;
    priceRowHeight = 20;
    thHeight = 24;
    titleFontSize = '9.5pt';
    authorFontSize = '8pt';
    packedFontSize = '7.5pt';
    thFontSize = '9.5pt';
    grandBoxW = '90px';
    grandBoxH = '32px';
    grandLabelFontSize = '12pt';
    grandMarginTop = '10px';
  }

  return {
    rowHeight, priceRowHeight, thHeight, titleFontSize, authorFontSize, packedFontSize,
    thFontSize, metaFontSize, metaGap, grandBoxW, grandBoxH, grandLabelFontSize, grandMarginTop,
    effectiveTallyRowHeight: includeNotes ? Math.max(32, Math.round(rowHeight * 0.95)) : rowHeight,
    effectivePriceRowHeight: priceRowHeight,
  };
}

function tallySheetHtml({ name, start, end, cols = 10, currency, includePrices: includeNotes = false, books: selectedBooks }) {
  const eventName = name || '';
  const currencySymbol = codeToSymbol(currency);
  const dateLabel = fairDates(start, end);

  const colHeaders = Array.from({ length: cols }, (_, i) => `<th class="num">${i + 1}</th>`).join('');

  // ⚡ Bolt: Imperative loops instead of .reduce() avoid array allocations in rendering functions
  let totalPacked = 0;
  for (const b of selectedBooks) {
    totalPacked += b.qty;
  }

  const bookRows = selectedBooks.map(({ title, author, qty }) => {
    const packedNote = qty > 0 ? `<div class="title-packed">Packed: ${qty}</div>` : '';
    const tallyCells = Array.from({ length: cols }, () => '<td class="tally"></td>').join('');
    if (includeNotes) {
      const priceCells = Array.from({ length: cols }, () => '<td class="price-paid"></td>').join('');
      return `
        <tr>
          <td class="title" rowspan="2">
            <div class="title-name">${escapeHtml(title)}</div>
            ${author ? `<div class="title-meta">${escapeHtml(author)}</div>` : ''}
            ${packedNote}
          </td>
          ${tallyCells}
          <td class="total" rowspan="2"></td>
        </tr>
        <tr class="price-row">
          ${priceCells}
        </tr>
      `;
    }
    return `
      <tr>
        <td class="title">
          <div class="title-name">${escapeHtml(title)}</div>
          ${author ? `<div class="title-meta">${escapeHtml(author)}</div>` : ''}
          ${packedNote}
        </td>
        ${tallyCells}
        <td class="total"></td>
      </tr>
    `;
  }).join('');

  const numBooks = selectedBooks.length;
  const visualRows = numBooks * (includeNotes ? 2 : 1);

  const {
    thHeight, titleFontSize, authorFontSize, packedFontSize,
    thFontSize, metaFontSize, metaGap, grandBoxW, grandBoxH, grandLabelFontSize, grandMarginTop,
  } = computeSalesTrackerLayoutSizes(visualRows, includeNotes);
  // Row heights come from the page itself so a short list fills the sheet and
  // a long one flows onto extra pages (header repeats) instead of overflowing.
  const { tallyRowHeight: effectiveTallyRowHeight, priceRowHeight: effectivePriceRowHeight } =
    computeTallyRowHeights(numBooks, { includeNotes, thHeight });

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
    <title>Book Sales Tracker${eventName ? ' — ' + escapeHtml(eventName) : ''}</title>
    <style>
      @page { size: letter landscape; margin: 0.4in; }
      * { box-sizing: border-box; }
      html, body { background: #fff; color: #17130f; margin: 0; padding: 0; }
      body {
        font-family: "Archivo", "Helvetica Neue", Helvetica, Arial, sans-serif;
        padding: 0.2in;
        min-height: calc(100vh - 0.4in);
        display: flex;
        flex-direction: column;
        justify-content: flex-start;
      }
      .header { text-align: center; margin-bottom: 14px; border-bottom: 2px solid #17130f; padding-bottom: 8px; }
      .header h1 { margin: 0; font-family: "Anton", Impact, sans-serif; font-size: 26pt; font-weight: 800; letter-spacing: .035em; text-transform: uppercase; }
      .meta { display: flex; gap: ${metaGap}; margin-bottom: 12px; font-size: ${metaFontSize}; }
      .meta-row { flex: 1; display: flex; align-items: baseline; gap: 8px; border-bottom: 1.5px solid #17130f; padding-bottom: 4px; min-height: 1.4em; }
      .meta-row .label { font-weight: 800; }
      .meta-row:first-child { flex: 1.6; }
      .meta-row .value { flex: 1; min-width: 0; font-weight: 500; min-height: 1.2em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      th, td { border: 1.2px solid #17130f; padding: 0; }
      thead th { background: #e8e1d6; font-size: ${thFontSize}; font-weight: 800; text-align: center; height: ${thHeight}px; padding: 4px; text-transform: uppercase; letter-spacing: .04em; }
      thead th.title-col { text-align: left; padding-left: 10px; width: 22%; }
      thead th.total-col { background: #e6b4a8; width: 80px; }
      td.title { padding: 8px 10px; vertical-align: middle; }
      td.title .title-name { font-family: "Anton", Impact, sans-serif; font-weight: 700; font-size: ${titleFontSize}; line-height: 1.2; text-transform: uppercase; letter-spacing: .02em; }
      td.title .title-meta { font-size: ${authorFontSize}; color: #555; margin-top: 2px; }
      td.title .title-packed { font-size: ${packedFontSize}; font-weight: 700; color: #654400; margin-top: 2px; }
      thead { display: table-header-group; }
      tbody tr { break-inside: avoid; page-break-inside: avoid; }
      td.tally { background: #fff; height: ${effectiveTallyRowHeight}px; }
      td.total { background: #f4ded8; height: ${effectiveTallyRowHeight}px; }
      td.price-paid { background: #fafafa; height: ${effectivePriceRowHeight}px; font-size: 9pt; color: #666; text-align: center; vertical-align: middle; }
      tr.price-row td.price-paid::before { content: "${escapeHtml(currencySymbol)} ___"; color: #bbb; font-size: 8pt; }
      tfoot td { border: none; padding-top: 14px; }
      .grand-row { display: flex; justify-content: flex-end; align-items: center; gap: 10px; margin-top: ${grandMarginTop}; }
      .grand-label { font-size: ${grandLabelFontSize}; font-weight: 800; }
      .grand-box { width: ${grandBoxW}; height: ${grandBoxH}; border: 2px solid #17130f; background: #f4ded8; }
      @media print {
        body { padding: 0; min-height: 100%; }
      }
    </style>
    </head><body>
      <div class="header"><h1>Book Sales Tracker</h1></div>
      <div class="meta">
        <div class="meta-row"><span class="label">Event:</span><span class="value">${eventName ? escapeHtml(eventName) : '&nbsp;'}</span></div>
        <div class="meta-row"><span class="label">Date:</span><span class="value">${dateLabel ? escapeHtml(dateLabel) : '&nbsp;'}</span></div>
        ${totalPacked > 0 ? `<div class="meta-row"><span class="label">Packed:</span><span class="value">${totalPacked} book${totalPacked === 1 ? '' : 's'}</span></div>` : ''}
      </div>
      <table>
        <thead>
          <tr>
            <th class="title-col">Book Title</th>
            ${colHeaders}
            <th class="total-col">TOTAL</th>
          </tr>
        </thead>
        <tbody>${bookRows}</tbody>
      </table>
      <div class="grand-row">
        <div class="grand-label">GRAND TOTAL</div>
        <div class="grand-box"></div>
      </div>
    </body></html>`;

  return html;
}

// ── PAY-BY-PHONE CODES ──
// Card / QR typography and spacing scale down as more books are packed onto
// one sheet. Pulled out of printPaymentQRCodes() as a pure lookup so that
// function's own logic (selecting books, pricing them, building the HTML)
// isn't buried under this six-way branch.
function computeQrSheetLayoutSizes(count, rowCount, effectiveCols, fitOnePage) {
  const sizes = {
    headerPadding: '32px 28px 20px',
    brandFontSize: fitOnePage ? '1.8rem' : '2.2rem',
    taglineFontSize: '0.6rem',
    cardPadding: '24px 18px 20px',
    cardMaxWidth: 'none',
    cardNumSize: '0.5rem',
    cardNumMargin: '8px',
    qrFrameSize: '140px',
    qrRenderSize: 120,
    cornerBracketSize: '6px',
    cornerBracketWidth: '1px',
    titleFontSize: '1.05rem',
    authorFontSize: '0.68rem',
    priceThFontSize: '0.5rem',
    priceTdPadding: '4px 0',
    priceCurFontSize: '0.58rem',
    priceValFontSize: '0.8rem',
    urlFontSize: '0.48rem',
  };

  Object.assign(sizes, QR_SHEET_SIZES[qrSheetShape(count, rowCount, effectiveCols)]);

  return sizes;
}

/** Which row of QR_SHEET_SIZES fits this many codes. */
function qrSheetShape(count, rowCount, effectiveCols) {
  if (count === 1) return 'one';
  if (count === 2 || (rowCount === 1 && effectiveCols === 2)) return 'pair';
  if (count === 3 || (rowCount === 1 && effectiveCols === 3)) return 'trio';
  if (rowCount === 2) return 'twoRows';
  if (rowCount === 3) return 'threeRows';
  return 'more';
}

const QR_SHEET_SIZES = {
  // Single QR showcase / stall sign poster
  one: {
    headerPadding: '32px 32px 18px',
    brandFontSize: '2.6rem',
    taglineFontSize: '0.72rem',
    cardPadding: '44px 36px 36px',
    cardMaxWidth: '580px',
    cardNumSize: '0.72rem',
    cardNumMargin: '14px',
    qrFrameSize: '280px',
    qrRenderSize: 250,
    cornerBracketSize: '12px',
    cornerBracketWidth: '2px',
    titleFontSize: '2.1rem',
    authorFontSize: '0.95rem',
    priceThFontSize: '0.65rem',
    priceTdPadding: '8px 4px',
    priceCurFontSize: '0.82rem',
    priceValFontSize: '1.35rem',
    urlFontSize: '0.56rem',
  },
  // Pair of books in a single row
  pair: {
    headerPadding: '24px 24px 14px',
    brandFontSize: '2.2rem',
    taglineFontSize: '0.65rem',
    cardPadding: '30px 22px 24px',
    cardNumSize: '0.62rem',
    cardNumMargin: '10px',
    qrFrameSize: '210px',
    qrRenderSize: 185,
    cornerBracketSize: '10px',
    cornerBracketWidth: '1.5px',
    titleFontSize: '1.5rem',
    authorFontSize: '0.82rem',
    priceThFontSize: '0.58rem',
    priceTdPadding: '6px 2px',
    priceCurFontSize: '0.72rem',
    priceValFontSize: '1.1rem',
    urlFontSize: '0.5rem',
  },
  // Trio in a single row
  trio: {
    headerPadding: '20px 20px 12px',
    brandFontSize: '2.0rem',
    taglineFontSize: '0.62rem',
    cardPadding: '22px 18px 18px',
    cardNumSize: '0.55rem',
    cardNumMargin: '8px',
    qrFrameSize: '160px',
    qrRenderSize: 140,
    cornerBracketSize: '8px',
    cornerBracketWidth: '1.2px',
    titleFontSize: '1.25rem',
    authorFontSize: '0.72rem',
    priceThFontSize: '0.54rem',
    priceTdPadding: '5px 0',
    priceCurFontSize: '0.65rem',
    priceValFontSize: '0.98rem',
    urlFontSize: '0.48rem',
  },
  // 2 rows (4-6 books)
  twoRows: {
    headerPadding: '16px 20px 10px',
    brandFontSize: '1.9rem',
    taglineFontSize: '0.6rem',
    cardPadding: '16px 14px 14px',
    cardNumSize: '0.5rem',
    cardNumMargin: '6px',
    qrFrameSize: '126px',
    qrRenderSize: 108,
    cornerBracketSize: '7px',
    cornerBracketWidth: '1px',
    titleFontSize: '1.05rem',
    authorFontSize: '0.65rem',
    priceThFontSize: '0.5rem',
    priceTdPadding: '3px 0',
    priceCurFontSize: '0.58rem',
    priceValFontSize: '0.85rem',
    urlFontSize: '0.46rem',
  },
  // 3 rows (7-9 books)
  threeRows: {
    headerPadding: '12px 16px 8px',
    brandFontSize: '1.7rem',
    taglineFontSize: '0.55rem',
    cardPadding: '10px 8px 8px',
    cardNumSize: '0.48rem',
    cardNumMargin: '4px',
    qrFrameSize: '96px',
    qrRenderSize: 80,
    cornerBracketSize: '6px',
    cornerBracketWidth: '1px',
    titleFontSize: '0.9rem',
    authorFontSize: '0.58rem',
    priceThFontSize: '0.48rem',
    priceTdPadding: '2px 0',
    priceCurFontSize: '0.54rem',
    priceValFontSize: '0.78rem',
    urlFontSize: '0.44rem',
  },
  // 4+ rows (10+ books or dense fit-one-page)
  more: {
    headerPadding: '8px 14px 4px',
    brandFontSize: '1.5rem',
    taglineFontSize: '0.52rem',
    cardPadding: '8px 6px 6px',
    cardNumSize: '0.45rem',
    cardNumMargin: '3px',
    qrFrameSize: '78px',
    qrRenderSize: 64,
    cornerBracketSize: '5px',
    cornerBracketWidth: '1px',
    titleFontSize: '0.8rem',
    authorFontSize: '0.52rem',
    priceThFontSize: '0.46rem',
    priceTdPadding: '1px 0',
    priceCurFontSize: '0.5rem',
    priceValFontSize: '0.72rem',
    urlFontSize: '0.42rem',
  },
};

// What each card charges and shows. A door price needs its own payment link,
// made once and kept with the plan (`links`), so printing twice doesn't make a
// second one. Without a saved key the card shows the price its saved link
// really charges: the paper must never promise a price the code doesn't take.
async function payCodeCards({ books, currency, currencies, links = {} }) {
  const stripeKey = getReconStripeKey();
  const madeLinks = {};
  const listPriced = [];
  const cards = await Promise.all(books.map(async ({ id, book, price }) => {
    const nativeCode = currencyToCode(book.currency);
    let url = book.stripeLink || book.paymentLink || '';
    let listedCode = nativeCode;
    let listedAmount = book.listPrice || 0;
    const ownPrice = price && !(currency === nativeCode && price === listedAmount && url);
    if (ownPrice) {
      const kept = links[id];
      let own = kept && kept.price === price && kept.currency === currency ? kept.url : '';
      if (!own && stripeKey) {
        try {
          own = await createStripePaymentLinkForAmount({
            amountMajor: price,
            currencyCode: currency,
            description: `${book.title} (${currency} ${price.toFixed(2)})`,
            metadata: { book_id: book.id, sku: book.id, override: 'true' },
          });
          if (own) madeLinks[id] = { price, currency, url: own };
        } catch (err) {
          console.warn('Stripe link creation failed for a door price:', err);
        }
      }
      if (own) { url = own; listedCode = currency; listedAmount = price; } else if (url) listPriced.push(book.title);
    }
    if (!url) return null;
    const prices = currencies.map((code) => {
      const base = code === listedCode;
      const amount = base ? listedAmount : convertCurrency(listedAmount, listedCode, code);
      return { currency: code, amount: amount == null ? '—' : `${base ? '' : '~'}${codeToSymbol(code)}${amount.toFixed(2)}`, base };
    });
    // The price the code charges is always on the card, whichever columns are picked.
    if (!prices.some((p) => p.base)) prices.unshift({ currency: listedCode, amount: `${codeToSymbol(listedCode)}${listedAmount.toFixed(2)}`, base: true });
    return { id, title: book.title, author: book.author || '', url, prices };
  }));
  return { cards: cards.filter(Boolean), without: books.filter((_, i) => !cards[i]).map((b) => b.book.title), listPriced, madeLinks };
}

/** Will this title get a pay-by-phone card? Asked before printing, so nobody finds a gap at the table. */
function canTakeCode(book, price) {
  return !!(book?.stripeLink || book?.paymentLink || (price > 0 && getReconStripeKey()));
}

function payCodesHtml({ cards: booksData, cols = 3, fitOnePage = true, dateLine = '' }) {
  const priceRowsShown = Math.max(0, ...booksData.map((b) => b.prices.length));
  const count = booksData.length;

  let effectiveCols = cols;
  if (fitOnePage && count > 8 && cols < 4) {
    effectiveCols = 4;
  }
  // Cap effectiveCols at count so a single book or small batch doesn't get squished into thin columns
  effectiveCols = Math.min(effectiveCols, Math.max(1, count));
  const rowCount = Math.ceil(count / effectiveCols);

  const {
    headerPadding, brandFontSize, taglineFontSize, cardPadding, cardMaxWidth, cardNumSize, cardNumMargin,
    cornerBracketSize, cornerBracketWidth, titleFontSize, authorFontSize,
    priceThFontSize, priceTdPadding, priceCurFontSize, priceValFontSize, urlFontSize,
  } = computeQrSheetLayoutSizes(count, rowCount, effectiveCols, fitOnePage);
  // The code itself grows or shrinks to the space each card actually gets on
  // the page, rather than jumping between a few fixed sizes.
  const { frameSize, renderSize: qrRenderSize } = computeQrCardSize({
    count, cols: effectiveCols, fitOnePage,
    marginIn: fitOnePage ? 0.1 : 0.25,
    headerPx: rowCount >= 3 ? 64 : 90,
    priceRows: priceRowsShown,
    hasAuthor: booksData.some((b) => b.author),
  });
  const qrFrameSize = `${frameSize}px`;

  const cardsHtml = payCardsHtml(booksData, qrRenderSize);

  const html = payCodesPage({ fitOnePage, dateLine, count, effectiveCols, headerPadding, brandFontSize, taglineFontSize, cardPadding, cardMaxWidth, cardNumSize, cardNumMargin, cornerBracketSize, cornerBracketWidth, titleFontSize, authorFontSize, priceThFontSize, priceTdPadding, priceCurFontSize, priceValFontSize, urlFontSize, qrFrameSize, cardsHtml });

  return html;
}

/** One card for each book. */
function payCardsHtml(booksData, qrRenderSize) {
  const cardsHtml = booksData.map((book, i) => {
    const priceRows = book.prices.map((p) => `
      <tr${p.base ? ' class="base-price"' : ''}>
        <td>${escapeHtml(p.currency)}</td>
        <td>${escapeHtml(p.amount)}</td>
      </tr>
    `).join('');
    const pricesTable = book.prices.length ? `
      <table class="prices">
        <thead><tr><th>Currency</th><th>Price</th></tr></thead>
        <tbody>${priceRows}</tbody>
      </table>
    ` : '';
    const authorLine = book.author ? `<div class="card-author">${escapeHtml(book.author)}</div>` : '';
    return `
      <div class="card">
        <div class="card-num">${String(i + 1).padStart(2, '0')}</div>
        <div class="qr-frame"><div id="qr-${i}" data-url="${escapeHtml(book.url)}">${qrToSvg(book.url, { size: qrRenderSize, colorDark: '#1c1814', colorLight: '#ffffff', correctLevel: 'M' })}</div></div>
        <div class="card-title">${escapeHtml(book.title)}</div>
        ${authorLine}
        ${pricesTable}
        <div class="card-url">${escapeHtml(book.url)}</div>
      </div>
    `;
  }).join('');
  return cardsHtml;
}

/** The sheet to print. */
function payCodesPage({ fitOnePage, dateLine, count, effectiveCols, headerPadding, brandFontSize, taglineFontSize, cardPadding, cardMaxWidth, cardNumSize, cardNumMargin, cornerBracketSize, cornerBracketWidth, titleFontSize, authorFontSize, priceThFontSize, priceTdPadding, priceCurFontSize, priceValFontSize, urlFontSize, qrFrameSize, cardsHtml }) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Lyricalmyrical Books — Payment QR Codes</title>
<link href="https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@400;500;600;700;800&family=DM+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --ink: #17130f;
    --paper: #f5f0e7;
    --rule: #c9c0b3;
    --accent: #d84a3a;
    --accent-light: #f4ded8;
    --blue-light: #dce8ee;
    --mono: "DM Mono", monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%;
    min-height: 100vh;
    background: var(--paper);
    font-family: "Archivo", Arial, sans-serif;
    font-weight: 400;
    color: var(--ink);
  }
  body {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .header { text-align: center; padding: ${headerPadding}; border-bottom: 2px solid var(--ink); flex-shrink: 0; }
  .header::before { content: ''; display: block; width: 32px; height: 4px; background: var(--accent); margin: 0 auto 10px; }
  .brand { font-family: Anton, Impact, sans-serif; font-size: ${brandFontSize}; font-weight: 400; letter-spacing: 0.06em; line-height: 1; text-transform: uppercase; }
  .brand em { font-style: normal; }
  .tagline { margin-top: 6px; font-size: ${taglineFontSize}; font-weight: 800; letter-spacing: 0.16em; text-transform: uppercase; color: var(--ink); }
  .date-line { margin-top: 4px; font-family: var(--mono); font-size: 0.55rem; letter-spacing: 0.12em; text-transform: uppercase; color: #62594f; }

  .page-main {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    width: 100%;
  }

  .grid {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: stretch;
    width: 100%;
    ${cardMaxWidth !== 'none' ? `max-width: ${cardMaxWidth};` : ''}
  }

  .card {
    width: calc(100% / ${effectiveCols});
    padding: ${cardPadding};
    border: 2px solid var(--ink);
    border-right-width: 0;
    border-bottom-width: 0;
    background: var(--paper);
    display: flex; flex-direction: column; align-items: center; position: relative;
    page-break-inside: avoid; break-inside: avoid;
    ${count <= 2 ? 'box-shadow: 6px 6px 0 var(--ink);' : ''}
  }
  .card:nth-child(${effectiveCols}n) { border-right-width: 2px; }
  .card:nth-last-child(-n + ${effectiveCols}) { border-bottom-width: 2px; }
  .card::before, .card::after { content: ''; position: absolute; width: ${cornerBracketSize}; height: ${cornerBracketSize}; border-color: var(--accent); border-style: solid; opacity: 1; }
  .card::before { top: 6px; left: 6px; border-width: ${cornerBracketWidth} 0 0 ${cornerBracketWidth}; }
  .card::after  { bottom: 6px; right: 6px; border-width: 0 ${cornerBracketWidth} ${cornerBracketWidth} 0; }

  .card-num { font-family: var(--mono); font-size: ${cardNumSize}; letter-spacing: 0.16em; color: #a32e24; text-transform: uppercase; margin-bottom: ${cardNumMargin}; font-weight: 500; }

  .qr-frame { width: ${qrFrameSize}; height: ${qrFrameSize}; padding: 6px; background: #fff; border: 2px solid var(--ink); display: flex; align-items: center; justify-content: center; margin-bottom: 10px; flex-shrink: 0; }

  .card-title { font-family: Anton, Impact, sans-serif; font-size: ${titleFontSize}; font-style: normal; font-weight: 400; text-transform: uppercase; letter-spacing: .02em; text-align: center; line-height: 1.15; margin-bottom: 4px; }
  .card-author { font-size: ${authorFontSize}; color: #51483f; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 8px; text-align: center; }

  .prices { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  .prices thead tr { border-bottom: 2px solid var(--ink); }
  .prices thead th { font-size: ${priceThFontSize}; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: #51483f; padding: 0 0 3px; text-align: left; }
  .prices thead th:last-child { text-align: right; }
  .prices tbody tr { border-bottom: 1px solid var(--rule); }
  .prices tbody tr:last-child { border-bottom: none; }
  .prices tbody td { font-size: ${priceCurFontSize}; padding: ${priceTdPadding}; color: var(--ink); letter-spacing: 0.04em; }
  .prices tbody td:first-child { color: #a32e24; font-size: ${priceCurFontSize}; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 700; }
  .prices tbody td:last-child { text-align: right; font-family: var(--mono); font-size: ${priceValFontSize}; font-variant-numeric: tabular-nums; }
  .prices .base-price td:first-child { color: var(--ink); }

  .card-url { font-family: var(--mono); font-size: ${urlFontSize}; color: #62594f; word-break: break-all; text-align: center; margin-top: 4px; line-height: 1.4; }

  .footer { border-top: 2px solid var(--ink); padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; margin-top: auto; }
  .footer-brand { font-family: Anton, Impact, sans-serif; font-size: 0.78rem; text-transform: uppercase; color: var(--ink); letter-spacing: 0.08em; }
  .footer-note { font-size: 0.55rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #51483f; }


  @media print {
    @page { size: portrait; margin: ${fitOnePage ? '0.1in' : '0.25in'}; }
    html, body {
      background: white !important;
      height: 100%;
      min-height: 100vh;
      ${fitOnePage ? 'max-height: 100vh; overflow: hidden !important;' : ''}
    }
    .page-main { flex: 1; }
  }
</style>
</head>
<body>

<header class="header">
  <div class="brand"><em>Lyricalmyrical</em> Books</div>
  <div class="tagline">Scan to purchase · Secured by Stripe</div>
  <div class="date-line">${escapeHtml(dateLine)}</div>
</header>

<main class="page-main">
  <div class="grid">${cardsHtml}</div>
</main>

<footer class="footer">
  <span class="footer-brand">Lyricalmyrical Books</span>
  <span class="footer-note">All transactions secured by Stripe · Adaptive Pricing enabled</span>
</footer>

</body>
</html>`;
  return html;
}

// ── PACKING LIST ──
// One line per book with a box to tick as it goes in, then everything else on
// the checklist. The last column stays empty for the count on the way home.
const PAPER_CSS = `
  * { box-sizing: border-box; margin: 0; }
  body { font-family: "Archivo", "Helvetica Neue", Helvetica, Arial, sans-serif; color: #17130f; background: #fff; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; border-bottom: 2.5px solid #17130f; padding-bottom: 10px; }
  h1 { font-size: 25pt; line-height: 1.05; letter-spacing: -.02em; }
  .when { margin-top: 4px; font-size: 11pt; }`;

function packingListHtml({ name, start, end, books, checks = [], float = '' }) {
  const total = books.reduce((n, b) => n + (b.qty || 0), 0);
  const dense = books.length > 18;
  const groups = new Map();
  for (const c of checks) groups.set(c.group, [...(groups.get(c.group) || []), c]);
  const label = (c) => (/^cash float$/i.test(c.label) && float ? `${c.label}: ${float}` : c.label);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Packing list${name ? ` · ${escapeHtml(name)}` : ''}</title><style>
  @page { size: letter portrait; margin: .5in; }${PAPER_CSS}
  .total { text-align: right; white-space: nowrap; font-size: 11pt; } .total b { display: block; font-size: 25pt; line-height: 1; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  thead { display: table-header-group; } tr { break-inside: avoid; }
  th { text-align: left; font-size: 9.5pt; font-weight: 500; padding: 6px 6px; } th.n, td.n { text-align: right; width: .9in; }
  td { border-top: 1px solid #b9b2a6; padding: ${dense ? '5px' : '9px'} 6px; font-size: ${dense ? '11pt' : '12.5pt'}; vertical-align: middle; }
  td.n { font-size: ${dense ? '13pt' : '16pt'}; font-weight: 700; } td small { display: block; font-size: 9.5pt; color: #4d463d; }
  .box { display: inline-block; width: 17px; height: 17px; border: 1.8px solid #17130f; border-radius: 3px; vertical-align: -3px; }
  td.b { width: 30px; } .home { display: inline-block; width: .7in; border-bottom: 1.4px solid #17130f; height: 18px; }
  .lists { margin-top: 22px; columns: 2; column-gap: 34px; } .lists section { break-inside: avoid; margin-bottom: 16px; }
  h2 { font-size: 12pt; margin-bottom: 5px; } .lists p { font-size: 11.5pt; padding: 4px 0; } .lists .box { margin-right: 9px; }
  </style></head><body>
  <div class="top"><div><h1>${escapeHtml(name || 'Packing list')}</h1><div class="when">${escapeHtml(['Packing list', fairDates(start, end)].filter((x, i) => x && (i || name)).join(', '))}</div></div>
  ${total ? `<div class="total"><b>${total}</b>${total === 1 ? 'copy' : 'copies'} in all</div>` : ''}</div>
  <table><thead><tr><th></th><th>Book</th><th class="n">Copies</th><th class="n">Came home</th></tr></thead><tbody>
  ${books.map((b) => `<tr><td class="b"><span class="box"></span></td><td>${escapeHtml(b.title)}${b.author ? `<small>${escapeHtml(b.author)}</small>` : ''}</td><td class="n">${b.qty || ''}</td><td class="n"><span class="home"></span></td></tr>`).join('')}
  </tbody></table>
  ${groups.size ? `<div class="lists">${[...groups].map(([group, list]) => `<section><h2>${escapeHtml(group)}</h2>${list.map((c) => `<p><span class="box"></span>${escapeHtml(label(c))}</p>`).join('')}</section>`).join('')}</div>` : ''}
  </body></html>`;
}

// ── PRICE SIGN ──
// Read from the far side of the table, so the type grows until the page is full.
function priceSignHtml({ name, books }) {
  const n = Math.max(1, books.length);
  const row = Math.max(38, Math.min(118, Math.floor(790 / n)));
  const size = Math.round(Math.max(15, Math.min(40, row * .4)));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Price sign${name ? ` · ${escapeHtml(name)}` : ''}</title><style>
  @page { size: letter portrait; margin: .6in; }${PAPER_CSS}
  h1 { font-size: 30pt; }
  .row { display: flex; align-items: center; gap: 24px; min-height: ${row}px; border-bottom: 1px solid #b9b2a6; break-inside: avoid; }
  .row div { flex: 1; min-width: 0; font-size: ${size}px; font-weight: 600; line-height: 1.12; letter-spacing: -.01em; padding: 5px 0; }
  .row small { display: block; font-size: ${Math.max(12, Math.round(size * .5))}px; font-weight: 400; letter-spacing: 0; margin-top: 3px; }
  .row b { font-size: ${Math.round(size * 1.3)}px; letter-spacing: -.02em; white-space: nowrap; font-variant-numeric: tabular-nums; }
  </style></head><body><div class="top"><h1>Lyricalmyrical Books</h1></div>
  ${books.map((b) => `<div class="row"><div>${escapeHtml(b.title)}${b.author ? `<small>${escapeHtml(b.author)}</small>` : ''}</div><b>${escapeHtml(b.priceText)}</b></div>`).join('')}
  </body></html>`;
}

/** A price for the sign: whole amounts without the cents, the way signs are written. */
function signPrice(amount, currency) {
  return amount > 0 ? posFormat(amount, currency).replace(/\.00$/, '') : '';
}

// ── THE PRINT WINDOW ──
// One window for the whole kit. It opens inside the click, before anything is
// waited for: a window asked for later is a pop-up the browser blocks, which is
// what used to happen to the second sheet.
function openPrintWindow(sheets) {
  const win = window.open('', '_blank', 'width=1180,height=860');
  if (!win) {
    showToast('Your browser blocked the print window. Allow pop-ups for this page, then press Print again.', 'warn', 7000);
    return null;
  }
  const doc = win.document;
  doc.open();
  doc.write(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Print the fair kit</title><style>
  * { box-sizing: border-box; margin: 0; } body { background: #efede8; color: #1f1e1b; font: 15px/1.45 Archivo, "Helvetica Neue", Arial, sans-serif; }
  header { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 12px 18px; align-items: center; padding: 16px 24px; background: #efede8; }
  h1 { font-size: 22px; letter-spacing: -.02em; flex: 1 1 200px; } button { font: 600 15px/1 inherit; font-family: inherit; min-height: 44px; padding: 0 20px; border: 0; border-radius: 99px; cursor: pointer; background: #fff; color: #1f1e1b; }
  button.main { background: #1f1e1b; color: #fff; } button:disabled { opacity: .5; cursor: default; } button:focus-visible { outline: 3px solid #23588a; outline-offset: 2px; }
  main { padding: 4px 24px 40px; display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
  section { background: #f8f7f3; border-radius: 22px; padding: 16px; } .cap { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; } h2 { font-size: 17px; flex: 1; }
  p { font-size: 14px; color: #55524b; margin-bottom: 10px; } p:empty { display: none; } .cap button { background: #efede8; }
  .page { height: 560px; overflow: auto; border-radius: 12px; background: #f5f4ef; } iframe { display: block; width: 816px; height: 1056px; border: 0; background: #fff; transform-origin: 0 0; } iframe.wide { width: 1056px; height: 816px; }
  </style></head><body><header><h1>Your fair kit</h1><button class="main" id="all">Print ${sheets.length === 1 ? 'it' : `all ${sheets.length}`}</button></header>
  <main>${sheets.map((s, i) => `<section><div class="cap"><h2>${escapeHtml(s.title)}</h2><button data-i="${i}" disabled>Print</button></div><p data-note="${i}">Getting it ready…</p><div class="page"><iframe data-sheet="${i}"${s.wide ? ' class="wide"' : ''} title="${escapeHtml(s.title)}"></iframe></div></section>`).join('')}</main></body></html>`);
  doc.close();
  const at = (sel) => doc.querySelector(sel);
  const ready = new Set();
  const failed = new Set();
  const all = at('#all');
  all.disabled = true;
  const print = (i) => { const f = at(`[data-sheet="${i}"]`).contentWindow; f.focus(); f.print(); };
  const settle = () => { all.disabled = !ready.size || ready.size + failed.size < sheets.length; };
  doc.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => print(b.dataset.i)));
  // Browsers show one print box at a time; the next one opens when it closes.
  all.addEventListener('click', () => { for (const i of [...ready].sort()) print(i); });
  // A whole page, shrunk to the tile. Printing ignores this and uses the paper.
  const fit = () => {
    if (win.closed) return;
    doc.querySelectorAll('.page').forEach((box) => {
      const frame = box.firstElementChild;
      const scale = Math.min(1, box.clientWidth / frame.offsetWidth);
      frame.style.transform = `scale(${scale})`;
      frame.style.marginBottom = `${frame.offsetHeight * (scale - 1)}px`;
      frame.style.marginRight = `${frame.offsetWidth * (scale - 1)}px`;
      box.style.height = `${Math.min(620, frame.offsetHeight * scale)}px`;
    });
  };
  fit();
  win.addEventListener('resize', fit);
  win.focus();
  return {
    show(i, html, note = '') {
      if (win.closed) return;
      const frame = at(`[data-sheet="${i}"]`);
      frame.addEventListener('load', () => { ready.add(i); at(`[data-i="${i}"]`).disabled = false; settle(); }, { once: true });
      frame.srcdoc = html;
      at(`[data-note="${i}"]`).textContent = note;
    },
    skip(i, why) {
      if (win.closed) return;
      failed.add(i);
      at(`[data-sheet="${i}"]`).parentElement.remove();
      at(`[data-note="${i}"]`).textContent = why;
      settle();
    },
  };
}

export { canTakeCode, openPrintWindow, packingListHtml, payCodeCards, payCodesHtml, priceSignHtml, signPrice, tallySheetHtml };
