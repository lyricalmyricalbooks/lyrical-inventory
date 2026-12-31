// The invoice a bookshop's website order turns into, as pure rules.
//
// A trusted bookshop can order on the shop's website and pay later. The website
// sends that order with `paymentStatus: 'invoiced'` and a `trade` block
// (docs/website-link.md). The sale goes into the books like any other website
// order, and this module writes the matching invoice as a DRAFT: the owner
// checks it and sends it. Nothing here emails anybody or takes money.
//
// The website decides whether the order is paid or called off; the invoice
// follows (followWebsiteInvoice). DOM- and Firestore-free, so it is tested directly.

import { localDay } from './calendar-day.js';
import { toCents, fromCents } from './cents.js';
import { countryName } from './countries.js';
import {
  BILL_TO_PERSON,
  billToPayload,
  buildInvoiceNumber,
  computeInvoiceTotals,
  invoiceLineAmount,
  nextInvoiceSeq,
} from './invoices.js';
import { websiteOrderNumber } from './website-link.js';

/** Every invoice for a bookshop's website order is numbered INV-TRADE-<year>-<nnn>. */
export const TRADE_INVOICE_PREFIX = 'TRADE';
// Canadian sales tax rates, tried when naming the tax on the invoice as a percentage.
const TAX_RATES = [5, 11, 12, 13, 14, 14.975, 15];

const clean = (value) => String(value ?? '').trim();
const day = (value) => (/^\d{4}-\d{2}-\d{2}/.test(clean(value)) ? clean(value).slice(0, 10) : '');

/** The same id on every device, so one order can never become two invoices. */
export function websiteInvoiceId(orderId) {
  return `inv-web-${clean(orderId)}`;
}

const SHIPPING = 'Shipping';
const SALES_TAX = 'Sales tax';
const ADJUSTMENT = 'Adjustment, as ordered on the website';

/** Shipping, tax and the like: a line that isn't copies of a book. */
export function isExtraLine(item) {
  return [SHIPPING, SALES_TAX, ADJUSTMENT].includes(clean(item && item.description));
}

/** True for an invoice this module wrote. */
export function isWebsiteInvoice(inv) {
  return !!(inv && inv.webOrderId);
}

/** A bookshop's order still to be paid by invoice. */
export function wantsWebsiteInvoice(web) {
  return !!(web && web.paymentStatus === 'invoiced' && web.test !== true
    && web.trade && web.trade.invoice && Array.isArray(web.trade.lines) && web.trade.lines.length);
}

/** One line: the full price with the shop's discount when that is exact to the cent, else the price it pays. */
function tradeLine(line, percent) {
  const qty = Math.max(0, Math.floor(Number(line.qty) || 0));
  const due = toCents(line.unitCAD) * qty;
  const isbn = clean(line.isbn);
  const base = { description: `${clean(line.title) || 'Book'}${isbn ? ` · ISBN ${isbn}` : ''}`, qty, _ledgerId: null, bookId: clean(line.book) || null };
  const listed = { ...base, unitPrice: Number(line.listCAD) || 0, discountPct: percent };
  if (percent > 0 && listed.unitPrice > 0 && toCents(invoiceLineAmount(listed)) === due) return listed;
  return { ...base, unitPrice: fromCents(toCents(line.unitCAD)) };
}

/**
 * The draft invoice for one order. Its total is exactly what the shop agreed to
 * on the website, to the cent. Null when the order isn't one to invoice.
 *
 * @param {any} web the website's copy of the order
 * @param {{ allInvoices?: any[], now?: number }} [opts]
 */
export function buildWebsiteInvoice(web, { allInvoices = [], now = Date.now() } = {}) {
  if (!wantsWebsiteInvoice(web)) return null;
  const { trade } = web;
  const totals = web.totals || {};
  const customer = web.customer || {};
  const address = customer.address || {};
  const issued = day(web.paidDay) || day(web.paidAt) || localDay(now);
  const percent = Math.min(100, Math.max(0, Number(trade.percent) || 0));
  const items = trade.lines.map(l => tradeLine(l, percent)).filter(l => l.qty > 0);
  const extra = (description, amount) => items.push({ description, qty: 1, unitPrice: fromCents(toCents(amount)), _ledgerId: null, bookId: null });
  if (toCents(totals.shipping) > 0) extra(SHIPPING, totals.shipping);

  const discountType = 'flat';
  const discountValue = fromCents(toCents(totals.discount));
  const wanted = toCents(totals.total);
  const taxCents = toCents(totals.tax);
  const totalsAt = (taxRate) => computeInvoiceTotals({ items, discountType, discountValue, taxRate });
  // Named as a percentage only when that comes to exactly the tax the website charged.
  const rate = taxCents > 0 ? TAX_RATES.find(r => { const t = totalsAt(r); return toCents(t.tax) === taxCents && toCents(t.total) === wanted; }) : 0;
  if (taxCents > 0 && !rate) extra(SALES_TAX, totals.tax);
  let sums = totalsAt(rate || 0);
  // Anything the lines can't explain (a gift card, a rounding cent) is said on its own line, never hidden.
  const off = wanted - toCents(sums.total);
  if (off > 0) { extra(ADJUSTMENT, fromCents(off)); sums = totalsAt(rate || 0); }
  else if (off < 0) sums = computeInvoiceTotals({ items, discountType, discountValue: fromCents(toCents(discountValue) - off), taxRate: rate || 0 });

  const year = issued.slice(0, 4);
  const days = Math.max(0, Math.round(Number(trade.invoice.days) || 30));
  const po = clean(trade.po);
  return {
    id: websiteInvoiceId(web.orderId),
    webOrderId: clean(web.orderId),
    num: buildInvoiceNumber(TRADE_INVOICE_PREFIX, year, nextInvoiceSeq(allInvoices, TRADE_INVOICE_PREFIX, year)),
    ...billToPayload(BILL_TO_PERSON, { person: {
      name: clean(trade.shop) || clean(customer.name),
      email: customer.email,
      phone: customer.phone,
      address: [clean(address.street), clean(address.unit)].filter(Boolean).join(', '),
      city: address.city,
      region: address.state,
      postal: address.zip,
      country: clean(address.country) ? countryName(address.country) : '',
    } }),
    storeContact: clean(trade.contact) || clean(customer.name),
    date: issued,
    dueDate: day(trade.invoice.dueDay),
    items,
    ...sums,
    currency: 'CA$',
    currencyCode: 'CAD',
    paymentLink: '',
    hidePayLink: false,
    notes: [po ? `Your order number: ${po}` : '', `Website order ${websiteOrderNumber(web)}`].filter(Boolean).join('\n'),
    terms: `Net ${days}. Non-returnable.`,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * What the website's copy of the order now means for its invoice:
 *   'paid'      the money arrived: settle it
 *   'cancelled' the order was called off: withdraw it
 *   ''          nothing to do
 */
export function followWebsiteInvoice(inv, web) {
  if (!isWebsiteInvoice(inv) || !web) return '';
  if (web.paymentStatus === 'paid' && inv.status !== 'paid') return 'paid';
  if (web.paymentStatus === 'cancelled' && inv.status !== 'cancelled' && inv.status !== 'paid') return 'cancelled';
  return '';
}

/** Marked paid here (or paid by its card link) while the website still counts the order as owed. */
export function paidHereOnly(inv, hist = []) {
  if (!isWebsiteInvoice(inv) || inv.status !== 'paid') return false;
  return (hist || []).some(h => h && h.webOrderId === inv.webOrderId && h.webPaymentStatus === 'invoiced');
}
