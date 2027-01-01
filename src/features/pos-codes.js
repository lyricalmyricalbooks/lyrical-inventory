// The register: payment codes a customer scans, for the whole sale or one line.
import { copyTextWithFallback } from '../lib/clipboard.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { openM } from '../lib/modal.js';
import { renderQrCode } from '../lib/qrcode.js';
import { showToast } from '../lib/toast.js';
import { buildPOSCartRows } from './pos-cart.js';
import { posFormat } from './pos-money.js';
import { till } from './pos-state.js';
import { createStripePaymentLinkForAmount } from './stripe-links.js';

// ── PAYMENT QR FOR THE EXACT (DISCOUNTED) AMOUNT ──
// Mint a Stripe Payment Link for what the customer actually owes — either the
// whole sale or a single adjusted line — and show a scannable QR. Needs the
// network and a saved Stripe restricted key (same one the catalog QR uses).
let _posQRLink = '';

export function _showPosQR(url, amountLabel, sub) {
  _posQRLink = url || '';
  $('pos-qr-amount').textContent = amountLabel || '';
  $('pos-qr-sub').textContent = sub || '';
  $('pos-qr-link').value = url || '';
  const wrap = $('pos-qr-canvas');
  wrap.innerHTML = '';
  if (url) {
    renderQrCode(wrap, { text: url, width: 220, height: 220, colorDark: '#000', colorLight: '#fff', correctLevel: 'H' });
  } else {
    draw(wrap, '<div style="color:var(--os-muted);font-size:13px;">No payment link available.</div>');
  }
  openM('pos-qr');
}

export function copyPosQRLink() {
  if (!_posQRLink) { showToast('No link yet', 'warn'); return; }
  copyTextWithFallback(_posQRLink).then(() => showToast('Payment link copied'));
}

export function downloadPosQR() {
  const canvas = document.querySelector('#pos-qr-canvas canvas');
  if (!canvas) { showToast('QR not ready', 'warn'); return; }
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `pos-payment-qr.png`;
  a.click();
  showToast('Downloading QR Code image');
}

// QR for the whole cart at the exact total (discounts included), in the
// transaction currency the customer is paying.
export async function posGenerateSaleQR() {
  const btn = $('pos-sale-qr-btn');
  const restore = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Creating…'; }
  try {
    const link = await posSaleLink();
    if (link.problem) { showToast(link.problem, 'warn', 5000); return; }
    _showPosQR(link.url, link.amount, link.words);
    showToast('✓ Payment QR ready');
  } catch (e) {
    showToast('Stripe: ' + (e.message || e), 'err', 6000);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = restore; }
  }
}

/** The payment link for what is in the cart, or `problem` in words. Throws when Stripe says no. @returns {Promise<{ url?: string, amount?: string, words?: string, problem?: string }>} */
export async function posSaleLink() {
  const rows = buildPOSCartRows();
  if (!rows.length) return { problem: 'Cart is empty' };
  if (rows.some((r) => r.convertedLine === null)) return { problem: 'Set FX rates first — some lines have no rate for ' + till.currency };

  // ⚡ Bolt Optimization: Loop Fusion
  // Calculate total and units in a single pass instead of multiple .reduce() calls
  let total = 0, units = 0;
  for (const r of rows) {
    total += r.convertedLine || 0;
    units += r.qty || 0;
  }

  const words = rows.length === 1
    ? `${rows[0].book.title}${rows[0].qty > 1 ? ` ×${rows[0].qty}` : ''}`
    : `Book fair sale — ${units} item${units === 1 ? '' : 's'}`;
  const url = await createStripePaymentLinkForAmount({
    amountMajor: total,
    currencyCode: till.currency,
    description: words,
    metadata: { source: 'pos_sale', sku: rows.length === 1 ? rows[0].book.id : 'pos-multi' },
  });
  return { url, amount: posFormat(total, till.currency), words };
}

// QR for a single cart line at its adjusted price, in the transaction currency.
export async function posGenerateLineQR(bookId) {
  const row = buildPOSCartRows().find((r) => r.book.id === bookId);
  if (!row) { showToast('Item not in cart', 'warn'); return; }
  if (row.convertedLine === null) {
    showToast('Set FX rates first — no rate for ' + till.currency, 'warn', 5000);
    return;
  }
  const desc = `${row.book.title}${row.qty > 1 ? ` ×${row.qty}` : ''}`;
  try {
    const url = await createStripePaymentLinkForAmount({
      amountMajor: row.convertedLine,
      currencyCode: till.currency,
      description: desc,
      metadata: { source: 'pos_line', book_id: row.book.id, sku: row.book.id },
    });
    _showPosQR(url, posFormat(row.convertedLine, till.currency), desc);
    showToast('✓ Payment QR ready');
  } catch (e) {
    showToast('Stripe: ' + (e.message || e), 'err', 6000);
  }
}
