// QR codes people scan to pay: one book's code with its own price and currency, every book's on the QR codes page, and the
// author's own.
import { BOOKS, BOOK_LIST, activeBook } from '../core/store.js';
import { getEffectiveBookPaymentLink } from './book-payments.js';
import { convertCurrency, currencyToCode } from './pos.js';
import { createStripePaymentLinkForAmount } from './stripe-links.js';
import { copyTextWithFallback } from '../lib/clipboard.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { bookCoverHtml } from './bento.js';
import { openM } from '../lib/modal.js';
import { putCurrencyFirst, setSelectCurrency } from '../lib/money.js';
import { renderQrCode } from '../lib/qrcode.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { applyBookAccentTokens } from './book-accent.js';

/** Save the code drawn in `selector` as a picture. False when there is none yet. */
function saveQrPicture(selector, fileName) {
  const canvas = /** @type {HTMLCanvasElement | null} */ (document.querySelector(`${selector} canvas`));
  if (!canvas) return false;
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = fileName;
  a.click();
  return true;
}

// ── One book's code (publisher only)

// Redraw the payment modal's QR for `url`, replacing whatever it showed before.
function drawPaymentQR(url) {
  const canvasContainer = $('payment-qr-canvas');
  if (!canvasContainer) return;
  canvasContainer.innerHTML = '';
  if (url) {
    renderQrCode(canvasContainer, {
      text: url,
      width: 230,
      height: 230,
      colorDark: '#000000',
      colorLight: '#ffffff',
      correctLevel: 'H',
    });
  }
}

function openPaymentQRModal() {
  if (!activeBook || activeBook === 'all' || isAuthor()) return;
  const book = BOOKS[activeBook];

  const titleEl = $('qr-book-title');
  if (titleEl) titleEl.textContent = book.title;

  const curSelect = $('pqr-currency');
  if (curSelect) {
    putCurrencyFirst(curSelect, currencyToCode(book.currency));
    setSelectCurrency(curSelect, currencyToCode(book.currency) || 'CAD');
  }

  const overrideInput = $('pqr-override-price');
  if (overrideInput) {
    const curCode = curSelect ? curSelect.value : 'CAD';
    overrideInput.value = book.priceOverrides?.[curCode] || '';
    overrideInput.placeholder = Number(book.listPrice || 0).toFixed(2);
  }

  updateSingleBookPaymentQR();
  openM('payment-qr');
}

function updateSingleBookPaymentQR() {
  if (!activeBook || activeBook === 'all') return;
  const book = BOOKS[activeBook];
  const curCode = $('pqr-currency')?.value || currencyToCode(book.currency) || 'CAD';
  const overrideVal = parseFloat($('pqr-override-price')?.value);
  const hasOverride = !isNaN(overrideVal) && overrideVal > 0;
  const targetPrice = hasOverride ? overrideVal : Number(book.listPrice || 0);

  let url = getEffectiveBookPaymentLink(book) || 'https://paypal.me/lyricalmyricalbooks';
  if (hasOverride && !url.includes('amount=')) {
    // Include parameter hint for payment processors if not custom Stripe link
    const joiner = url.includes('?') ? '&' : '?';
    url = `${url}${joiner}amount=${targetPrice.toFixed(2)}&currency=${curCode}`;
  }

  const linkInput = $('qr-payment-link');
  if (linkInput) linkInput.value = url;

  drawPaymentQR(url);
}

async function generateSingleBookStripeQR() {
  if (!activeBook || activeBook === 'all') return;
  const book = BOOKS[activeBook];
  const curCode = $('pqr-currency')?.value || 'CAD';
  const overrideVal = parseFloat($('pqr-override-price')?.value);
  // With no typed price, charge the list price converted into the chosen
  // currency, never the bare number (40 EUR is not 40 USD).
  const hasOverride = !isNaN(overrideVal) && overrideVal > 0;
  const converted = hasOverride ? null : convertCurrency(book.listPrice || 0, currencyToCode(book.currency) || 'CAD', curCode);
  if (!hasOverride && converted === null) {
    showToast(`No exchange rate for ${curCode} yet. Type the price in ${curCode} and try again.`, 'warn', 6000);
    return;
  }
  const targetPrice = hasOverride ? overrideVal : Math.round(converted * 100) / 100;

  const btn = $('pqr-gen-stripe-btn');
  const restoreText = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Making the link…'; }

  try {
    const url = await createStripePaymentLinkForAmount({
      amountMajor: targetPrice,
      currencyCode: curCode,
      description: `${book.title} (${curCode} ${targetPrice.toFixed(2)})`,
      metadata: { book_id: book.id, sku: book.id, override: 'true' }
    });

    if (!book.priceOverrides) book.priceOverrides = {};
    if (!isNaN(overrideVal) && overrideVal > 0) {
      book.priceOverrides[curCode] = overrideVal;
    }

    const linkInput = $('qr-payment-link');
    if (linkInput) linkInput.value = url;

    drawPaymentQR(url);
    showToast(`✓ Stripe QR generated for ${curCode} ${targetPrice.toFixed(2)}`);
  } catch (e) {
    showToast('Stripe: ' + (e.message || e), 'err', 6000);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = restoreText; }
  }
}

function copyPaymentLink() {
  const url = $('qr-payment-link')?.value;
  if (!url) { showToast('No payment link to copy yet', 'warn'); return; }
  copyTextWithFallback(url).then(() => showToast('Payment link copied'));
}

function downloadPaymentQR() {
  if (saveQrPicture('#payment-qr-canvas', `${BOOKS[activeBook]?.id}-payment-qr.png`)) showToast('Downloading QR Code image');
  else showToast('QR code not ready', 'warn');
}

// ── Every book's code (publisher only)
//
// One card per book: title leads (Playfair on --ink2), price is the second
// focal point (mono, gold), author recedes, the QR sits in a white plate that
// is the card's obvious centre, and Download leads Copy in the action row.
// Every wrapper here maps to a `.qr-*` class in styles/pages/qr-codes.css — no inline styles,
// so the token lint has nothing to complain about and the theme flip carries
// the whole card through --on-inverse tiers.
function renderAllQRCodes() {
  const grid = $('qr-all-grid');
  if (!grid) return;
  grid.innerHTML = '';

  BOOK_LIST.forEach(book => {
    const url = getEffectiveBookPaymentLink(book);
    const card = document.createElement('article');
    card.className = 'qr-card' + (url ? '' : ' is-empty');
    card.style.setProperty('--qr-accent', book.accent);

    // Header — accent dot + title stack. Author and price are separated so the
    // price can wear a heavier mono treatment while the author stays muted.
    const priceLabel = `${book.currency ?? ''}${book.listPrice ?? '—'}`;
    const author = escapeHtml(book.author) || '—';
    const header = document.createElement('header');
    header.className = 'qr-card-head';
    // Status pill: phone-only (CSS hides it on desktop). Says at a glance
    // whether this book already has a link to show.
    header.innerHTML = `
      <span class="qr-card-accent" aria-hidden="true"></span>${bookCoverHtml(book.id, 'mid')}
      <div class="qr-card-heading">
        <div class="qr-card-title">${escapeHtml(book.title)}</div>
        <div class="qr-card-meta">
          <span class="qr-card-author">${author}</span>
          <span class="qr-card-price" aria-label="List price">${escapeHtml(priceLabel)}</span>
        </div>
        <span class="qr-card-status pill ${url ? 'green' : 'amber'}">${url ? '✓ Link set' : '! No link yet'}</span>
      </div>`;
    card.appendChild(header);

    if (!url) {
      // No link yet: there is no code to show, so the card offers the one
      // useful step instead — open this book's editor where the link is set.
      const empty = document.createElement('div');
      empty.className = 'qr-card-empty';
      empty.innerHTML = `
        <span class="qr-card-spot" aria-hidden="true">${moreIconHtml('qr')}</span>
        <p class="qr-card-empty-note">Add this book's Stripe payment link and its QR code appears here.</p>
        <button type="button" class="btn gold qr-card-setlink">Set payment link</button>`;
      empty.querySelector('.qr-card-setlink').addEventListener('click', () => window.openEditBookModal(book.id));
      card.appendChild(empty);
      grid.appendChild(card);
      return;
    }

    // QR plate — kept as a bright white square regardless of theme; a QR
    // scanned by a phone camera needs the light background whatever the app
    // paints around it.
    const qrWrap = document.createElement('div');
    qrWrap.className = 'qr-frame';
    const qrEl = document.createElement('div');
    qrEl.id = `qr-all-${book.id}`;
    qrEl.className = 'qr-frame-target';
    qrWrap.appendChild(qrEl);
    card.appendChild(qrWrap);

    try {
      renderQrCode(qrEl, { text: url, width: 168, height: 168, colorDark: '#000', colorLight: '#fff', correctLevel: 'H' });
    } catch (e) {
      qrEl.innerHTML = '<div class="qr-frame-message">Could not encode QR</div>';
    }

    // Actions column — url line above, buttons below. Download leads (gold),
    // Copy is the secondary (ink), so the primary action reads first in an
    // event line-up.
    const linkRow = document.createElement('div');
    linkRow.className = 'qr-card-footer';
    // The link goes to the handler as a value, never spliced into an inline
    // onclick string, so a quote or backslash in it can't break out.
    linkRow.innerHTML = `
      <div class="qr-card-link" title="${escapeHtml(url)}">${escapeHtml(url)}</div>
      <div class="qr-card-actions">
        <button type="button" class="btn ink sm" data-qr-action="copy">Copy link</button>
        <button type="button" class="btn gold sm" data-qr-action="download">Download</button>
      </div>`;
    linkRow.querySelector('[data-qr-action="copy"]').addEventListener('click', () => window.copyBookQR(book.id, url));
    linkRow.querySelector('[data-qr-action="download"]').addEventListener('click', () => window.downloadBookQR(book.id));
    card.appendChild(linkRow);
    grid.appendChild(card);
  });
}

function copyBookQR(bookId, url) {
  if (!url) { showToast('No link set for this book', 'warn'); return; }
  copyTextWithFallback(url).then(() => showToast('Link copied'));
}

function downloadBookQR(bookId) {
  if (saveQrPicture(`#qr-all-${bookId}`, `${bookId}-payment-qr.png`)) showToast(`Downloading QR for ${BOOKS[bookId]?.title || bookId}`);
  else showToast('QR not ready', 'warn');
}

// ── The author's own code (author view, one book)
function renderAuthorQRPage() {
  const book = BOOKS[activeBook];
  if (!book) return;
  const url = getEffectiveBookPaymentLink(book);

  // Populate header
  const titleEl = $('myqr-book-title');
  const metaEl = $('myqr-book-meta');
  const statusEl = $('myqr-status');
  if (titleEl) titleEl.textContent = book.title;
  if (metaEl) metaEl.textContent = (book.author || '') + (book.author ? ' · ' : '') + book.currency + book.listPrice;

  applyBookAccentTokens(activeBook);

  // Clear previous QR and re-render
  const canvas = $('author-qr-canvas');
  if (!canvas) return;
  canvas.innerHTML = '';

  if (url) {
    renderQrCode(canvas, {
      text: url,
      width: 240,
      height: 240,
      colorDark: '#000000',
      colorLight: '#ffffff',
      correctLevel: 'H',
    });
    if (statusEl) statusEl.textContent = url;
  } else if (statusEl) {
    draw(statusEl, 'No payment link has been set for this book yet.<br>Ask your publisher to add the Stripe link.');
  }
  for (const id of ['myqr-dl-btn', 'myqr-copy-btn']) {
    const btn = $(id);
    if (btn) btn.disabled = !url;
  }
}

function copyAuthorQR() {
  const book = BOOKS[activeBook];
  if (!book) return;
  // The same link the QR above encodes.
  const url = getEffectiveBookPaymentLink(book);
  if (!url) { showToast('No link configured for this book', 'warn'); return; }
  copyTextWithFallback(url).then(() => showToast('Link copied'));
}

function downloadAuthorQR() {
  if (saveQrPicture('#author-qr-canvas', `${activeBook}-payment-qr.png`)) showToast('Downloading QR Code');
  else showToast('QR not ready', 'warn');
}

export {
  copyAuthorQR, copyBookQR, copyPaymentLink, downloadAuthorQR, downloadBookQR, downloadPaymentQR, generateSingleBookStripeQR,
  openPaymentQRModal, renderAllQRCodes, renderAuthorQRPage, updateSingleBookPaymentQR,
};
