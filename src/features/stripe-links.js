// Making Stripe payment links: one for a book at its list price, one for any
// amount, and the "Make the link" button in the book form.
import { isZeroDecimalCurrency } from '../lib/invoice-payments.js';
import { getBookCurrencyCode } from '../lib/money.js';
import { createStripePriceAndLink } from '../lib/stripe-payment-link.js';
import { showToast } from '../lib/toast.js';
import { getReconStripeKey } from '../core/stripe-memory.js';

// ─────────────────────────────────────────────────────────────────────────
// BOOK PAYMENT LINK WITH SKU METADATA
// Generate a Stripe Payment Link for a book at its list price, tagged with
// book_id/sku/isbn metadata so future direct sales self-identify in the
// Payments list (no manual book-picking needed next time).
// ─────────────────────────────────────────────────────────────────────────
async function createStripePaymentLinkForBook(book) {
  const key = getReconStripeKey();
  if (!key) throw new Error('Stripe key not set — add one in Invoice Settings, the Tax Centre, or the Payments tab.');
  if (!/^(rk|sk)_/.test(key)) throw new Error("That doesn't look like a Stripe restricted/secret key (expected rk_… or sk_…).");

  const curCode = (getBookCurrencyCode(book) || 'CAD').toLowerCase();
  const isZeroDec = isZeroDecimalCurrency(curCode);
  const major = Number(book.listPrice || 0);
  const amount = isZeroDec ? Math.round(major) : Math.round(major * 100);
  if (amount < 50 && !isZeroDec) throw new Error('List price too small for Stripe (minimum 0.50).');

  const priceParams = new URLSearchParams();
  priceParams.set('unit_amount', String(amount));
  priceParams.set('currency', curCode);
  priceParams.set('product_data[name]', (book.title || 'Book').slice(0, 250));
  priceParams.set('metadata[book_id]', book.id || '');
  priceParams.set('metadata[sku]', book.id || '');
  priceParams.set('metadata[isbn]', book.isbn && book.isbn !== '—' ? book.isbn : '');

  const linkParams = new URLSearchParams();
  linkParams.set('line_items[0][quantity]', '1');
  linkParams.set('line_items[0][adjustable_quantity][enabled]', 'true');
  linkParams.set('metadata[book_id]', book.id || '');
  linkParams.set('metadata[sku]', book.id || '');
  linkParams.set('payment_intent_data[description]', (book.title || 'Book').slice(0, 350));
  linkParams.set('payment_intent_data[metadata][book_id]', book.id || '');
  linkParams.set('payment_intent_data[metadata][sku]', book.id || '');
  linkParams.set('billing_address_collection', 'auto');
  const { link } = await createStripePriceAndLink(key, priceParams, linkParams, { permissionHint: true });
  return link.url;
}

// Mint a Stripe Payment Link for an arbitrary amount + currency. Used by the
// POS to collect the exact (possibly discounted) amount a customer owes —
// either for the whole sale or for a single adjusted line. Mirrors
// createStripePaymentLinkForBook but takes a free-form amount/description.
async function createStripePaymentLinkForAmount({ amountMajor, currencyCode, description, metadata, afterPaidUrl = '' }) {
  const key = getReconStripeKey();
  if (!key) throw new Error('Stripe key not set — add one in Invoice Settings, the Tax Centre, or the Payments tab.');
  if (!/^(rk|sk)_/.test(key)) throw new Error("That doesn't look like a Stripe restricted/secret key (expected rk_… or sk_…).");

  const curCode = (currencyCode || 'CAD').toUpperCase();
  const isZeroDec = isZeroDecimalCurrency(curCode);
  const major = Number(amountMajor || 0);
  if (!(major > 0)) throw new Error('Nothing to charge — the amount is zero.');
  const amount = isZeroDec ? Math.round(major) : Math.round(major * 100);
  if (amount < 50 && !isZeroDec) throw new Error('Amount too small for Stripe (minimum 0.50).');

  const meta = metadata || {};
  const priceParams = new URLSearchParams();
  priceParams.set('unit_amount', String(amount));
  priceParams.set('currency', curCode.toLowerCase());
  priceParams.set('product_data[name]', (description || 'Book fair sale').slice(0, 250));
  Object.entries(meta).forEach(([k, v]) => priceParams.set(`metadata[${k}]`, v == null ? '' : String(v)));

  const linkParams = new URLSearchParams();
  linkParams.set('line_items[0][quantity]', '1');
  linkParams.set('payment_intent_data[description]', (description || 'Book fair sale').slice(0, 350));
  Object.entries(meta).forEach(([k, v]) => {
    linkParams.set(`metadata[${k}]`, v == null ? '' : String(v));
    linkParams.set(`payment_intent_data[metadata][${k}]`, v == null ? '' : String(v));
  });
  // Stripe sends the payer here only after a successful payment — the one
  // reliable "it's paid" signal a static app can get without a server.
  if (afterPaidUrl) {
    linkParams.set('after_completion[type]', 'redirect');
    linkParams.set('after_completion[redirect][url]', afterPaidUrl);
  }
  linkParams.set('billing_address_collection', 'auto');
  const { link } = await createStripePriceAndLink(key, priceParams, linkParams, { permissionHint: true });
  return link.url;
}

// Wired to the "Generate SKU link" button in the book edit modal. Fills the
// Stripe link field with a freshly-created, metadata-tagged link (the user
// still saves the book to persist it).
async function generateBookStripeLink() {
  const btn = document.getElementById('nb-gen-stripe-btn');
  const field = document.getElementById('nb-paylink');
  const title = (document.getElementById('nb-title')?.value || '').trim();
  const idRaw = (document.getElementById('nb-id')?.value || '').trim();
  const id = idRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const listPrice = parseFloat(document.getElementById('nb-price')?.value) || 0;
  const currency = document.getElementById('nb-cur')?.value || '€';
  const isbn = (document.getElementById('nb-isbn')?.value || '').trim();
  if (!id || !title) { showToast('Set a book ID and title first', 'warn'); return; }
  if (!(listPrice > 0)) { showToast('Set a list price first', 'warn'); return; }
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Creating…'; }
  try {
    const url = await createStripePaymentLinkForBook({ id, title, listPrice, currency, isbn });
    if (field) field.value = url;
    showToast('✓ SKU-tagged Stripe link created — Save the book to keep it');
  } catch (e) {
    showToast('Stripe: ' + (e.message || e), 'err', 6000);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Make the link'; }
  }
}

export {
  createStripePaymentLinkForAmount,
  createStripePaymentLinkForBook,
  generateBookStripeLink,
};
