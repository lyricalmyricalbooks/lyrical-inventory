// The Google Sheet row for postage a customer paid.
import { cadEquivalentForSale } from './money.js';

export function shippingPurchaseRowPayload(book, nativeCur, h) {
  const amount = Number(h.shippingPaid || 0) || 0;
  return {
    type: 'shipping',
    book: book.title,
    date: h.date,
    num: h.num,
    chan: 'Website shipping',
    qty: '',
    price: '',
    total: amount,
    stockAfter: h.after,
    notes: `Customer shipping paid${h.num ? ` on ${h.num}` : ''}`,
    sheetsId: (h.sheetsId || `ship-${String(h.num || '').replace(/^#/, '').replace(/[^A-Za-z0-9-]/g, '')}`) + '-shipping',
    currency: nativeCur,
    paymentCurrency: nativeCur,
    paymentAmount: amount,
    convertedTotal: cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative: amount }),
    status: 'OK'
  };
}

export const cpText = (value) => String(value ?? '').trim();
