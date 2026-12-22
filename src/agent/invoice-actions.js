// The invoice jobs the assistant can do without opening a screen: bill a shop's
// unbilled sales, mark an invoice paid, and take either one back. The rules are
// the invoice screen's own (features/invoices.js and lib/invoice-actions.js).
import {
  fetchHistoricalRate, fetchLiveRate, ledgerById, renderHist, renderLedger, renderStores, saveState, sheetsUrl, today,
} from '../main.js';
import { updateDash } from '../features/dashboard.js';
import { BOOKS, states } from '../core/store.js';
import { localDayPlus } from '../lib/calendar-day.js';
import { billToPayload, BILL_TO_STORE, computeInvoiceTotals, deriveInvoiceBookIds } from '../lib/invoices.js';
import { consignmentSaleLine, finishSnapshot, paymentSnapshot, reversePayment, unbilledSales } from '../lib/invoice-actions.js';
import { consignmentPaymentRecord } from '../lib/consignment-fx.js';
import { consignmentSyncPayload } from '../lib/consignment.js';
import { getBookCurrencyCode, getSym, roundCents } from '../lib/money.js';
import { hasBackend } from '../lib/cloud-api.js';
import {
  attachStripeLink,
  bumpInvoiceSeq,
  dropInvoice,
  emailInvoice,
  getInvoiceSettings,
  invoiceHome,
  invoicePaymentTarget,
  linkInvoiceSales,
  nextInvoiceNumber,
  recordInvoicePayment,
  renderInvoices,
  wantsStripeLink,
} from '../features/invoices.js';
import { syncToSheets } from '../features/sheets-bridge.js';

function repaint() {
  for (const fn of [renderInvoices, renderStores, renderLedger, renderHist, updateDash]) {
    try { fn?.(); } catch (err) { setTimeout(() => { throw err; }, 0); }
  }
}

const bookState = (bookId) => {
  if (!Object.hasOwn(BOOKS, bookId) || !states[bookId]) throw Error('That title is not loaded. Try again in a moment.');
  return { s: states[bookId], book: BOOKS[bookId] };
};

/** What billing this shop would save, for the card he checks first. Changes nothing. */
export function previewShopInvoice(bookId, storeId) {
  const { s, book } = bookState(bookId);
  const shop = unbilledSales(s).find((r) => r.storeId === storeId);
  if (!shop) throw Error('Nothing is left to bill for that shop.');
  const items = shop.rows.map((e) => consignmentSaleLine(e, book, bookId));
  const totals = computeInvoiceTotals({ items, discountType: 'percent', discountValue: 0, taxRate: 0 });
  return {
    bookId,
    storeId,
    storeName: shop.store.name || 'Shop',
    email: shop.store.email || '',
    currency: getBookCurrencyCode(book),
    total: totals.total,
    due: localDayPlus(30),
    ledgerIds: shop.rows.map((e) => e.id),
    lines: shop.rows.map((e) => ({
      title: book.title,
      date: e.date || '',
      qty: e.qty,
      unitPrice: e.qty ? e.amountDue / e.qty : 0,
      amount: roundCents(Number(e.amountDue) || 0),
    })),
  };
}

/** Save the invoice that was previewed. Nothing is emailed. */
export function createShopInvoice(preview, { dueDate, email } = {}) {
  const { s, book } = bookState(preview.bookId);
  const now = previewShopInvoice(preview.bookId, preview.storeId);
  if (now.total !== preview.total || String(now.ledgerIds) !== String(preview.ledgerIds)) {
    throw Error('These sales changed while you were checking. Look again before saving.');
  }
  const store = s.stores.find((st) => st.id === preview.storeId);
  const rows = unbilledSales(s).find((r) => r.storeId === preview.storeId).rows;
  const items = rows.map((e) => consignmentSaleLine(e, book, preview.bookId));
  const totals = computeInvoiceTotals({ items, discountType: 'percent', discountValue: 0, taxRate: 0 });
  const num = nextInvoiceNumber([preview.bookId]);
  const settings = getInvoiceSettings();
  const payload = {
    id: 'inv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
    num,
    ...billToPayload(BILL_TO_STORE, { store }),
    date: today(),
    dueDate: dueDate ?? preview.due,
    items,
    ...totals,
    currency: getSym(preview.currency),
    currencyCode: preview.currency,
    paymentLink: '',
    hidePayLink: false,
    notes: '',
    terms: settings.terms || 'Net 30. Payment via Stripe, PayPal, or bank transfer.',
    status: 'sent',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  if (email !== undefined) payload.storeEmail = String(email).trim();
  payload.bookIds = deriveInvoiceBookIds(payload, preview.bookId, Object.values(BOOKS));
  s.invoices = s.invoices || [];
  s.invoices.push(payload);
  bumpInvoiceSeq(s, book, num);
  linkInvoiceSales(s, book, payload);
  saveState(preview.bookId);
  repaint();
  const link = wantsStripeLink(payload)
    ? attachStripeLink(payload.id).catch((err) => { console.error('Stripe link creation failed:', err); return null; })
    : null;
  return { invoice: payload, link };
}

/** Why a just-made invoice can't be removed by Undo; '' when it can. */
export function madeInvoiceBlock(made) {
  const s = states[made.bookId];
  const inv = s?.invoices?.find((i) => i.id === made.invoiceId);
  if (!inv) return `${made.num} is not on this device. It may already have been deleted.`;
  if (inv.status === 'paid' || inv.updatedAt !== made.updatedAt) return `${made.num} has changed since, so it was not removed. Open it to delete it yourself.`;
  const ledger = ledgerById(s);
  if ((inv.items || []).some((it) => it._ledgerId && ledger.get(it._ledgerId)?.status === 'paid')) {
    return `A sale on ${made.num} has been paid since, so it was not removed.`;
  }
  return '';
}

export function removeMadeInvoice(made) {
  const block = madeInvoiceBlock(made);
  if (block) throw Error(block);
  const { s, book } = bookState(made.bookId);
  dropInvoice(s, book, s.invoices.find((i) => i.id === made.invoiceId));
  saveState(made.bookId);
  repaint();
}

/** What the "mark it paid" card starts with. */
export function previewPayment(invoiceId) {
  const t = invoicePaymentTarget(invoiceId);
  if (!t || t.inv.status === 'paid') throw Error('That invoice is already paid or no longer here.');
  return {
    invoiceId,
    num: t.inv.num,
    storeName: t.inv.storeName || 'Customer',
    currency: t.expected.currency,
    bookCurrency: t.bookCode,
    total: t.expected.amount,
    sales: t.rows.length,
  };
}

/** "1 from = rate to" for that day, or 0 when it can't be looked up. */
export async function lookupRate(from, to, date) {
  if (from === to) return 1;
  try {
    const dated = await fetchHistoricalRate(from, to, date);
    if (dated?.rate) return dated.rate;
    return (await fetchLiveRate(from, to))?.rate || 0;
  } catch { return 0; }
}

/** Record the money that arrived. Returns what Undo needs to put it back. */
export function payInvoice(invoiceId, { amount, currency, date, rate, method }) {
  const t = invoicePaymentTarget(invoiceId);
  if (!t || t.inv.status === 'paid') throw Error('That invoice is already paid or no longer here.');
  if (!(Number(amount) > 0)) throw Error('Enter the amount you received.');
  const rec = consignmentPaymentRecord({
    amountDue: t.baseDue == null ? 0 : t.baseDue,
    bookCur: t.bookCode,
    payCur: currency || t.bookCode,
    payAmount: Number(amount),
    fxRate: Number(rate),
    date,
  });
  if (!rec) throw Error(`Enter how many ${t.bookCode} one ${currency} is worth.`);
  if (t.baseDue == null) rec.difference = 0;
  const snap = paymentSnapshot(t.s, t.inv, t.rows);
  const stripeLink = t.inv.stripe?.url || '';
  recordInvoicePayment(t, rec, { method });
  repaint();
  return {
    ...finishSnapshot(t.s, t.inv, snap),
    bookId: t.bookId,
    stripeLink,
    received: `${getBookCurrencyCode({ currency: rec.currency })}\u00a0${Number(rec.amount).toFixed(2)}`,
    storeName: t.inv.storeName || 'Customer',
  };
}

export function undoPayment(snap) {
  const { s, book } = bookState(snap.bookId);
  const changed = reversePayment(s, snap);
  const inv = s.invoices.find((i) => i.id === snap.invoiceId);
  // Paying it switched the Stripe link off for good, so a dead one is not left on the invoice.
  if (snap.stripeLink && inv.stripe?.url === snap.stripeLink) {
    delete inv.stripe;
    if (inv.paymentLink === snap.stripeLink) inv.paymentLink = '';
  }
  saveState(snap.bookId);
  if (hasBackend('sheets', sheetsUrl)) {
    for (const e of changed) if (e.sheetsId) {
      try { syncToSheets(consignmentSyncPayload(book, e)); } catch (err) { console.error(err); }
    }
  }
  repaint();
}

/** Open the email for him to send; the app never sends it itself from here. */
export async function emailMadeInvoice(invoiceId) {
  if (!invoiceHome(invoiceId).inv) throw Error('That invoice is no longer here.');
  await emailInvoice(invoiceId);
}
