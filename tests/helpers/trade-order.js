/** A bookshop's order on invoice, in the shape the shop's website sends it (docs/website-link.md). */
export function tradeOrder(over = {}) {
  return {
    v: 1, orderId: 'TRADE-0A1B2C3D4E', number: '#TRADE-0A1B2C3D4E', hash: 'h1', test: false,
    paidAt: '2026-12-23T15:00:00.000Z', paidDay: '2026-12-23', sourceUpdatedAt: '2026-12-23T15:00:01.000Z',
    paymentMethod: 'Invoice', paymentStatus: 'invoiced', refundState: 'none', refund: null, stripePaymentIntentId: null,
    totals: { subtotal: 120, discount: 0, discountCode: '', shipping: 14.5, tax: 6.73, total: 141.23, giftCard: 0 },
    charged: { currency: 'CAD', amountMinor: 14123 },
    customer: { name: 'Robin Vale', email: 'hello@harbourbooks.example', phone: '', address: { street: '12 Water St', unit: '2', city: 'Halifax', state: 'NS', zip: 'B3J 1A1', country: 'CA' } },
    fulfillment: { method: 'shipping', status: 'unfulfilled', trackingNumber: '', trackingCarrier: '', trackingUrl: '', shippedDay: null, labelSource: null },
    books: { harbour: { net: 5, sold: 5, restocked: 0, unitCAD: 24, merchCAD: 120, preorder: false, titles: ['Harbour Lights'] } },
    firstBook: 'harbour',
    unlinked: [],
    trade: {
      shop: 'Harbour Books', contact: 'Robin Vale', po: 'PO-77', percent: 40,
      invoice: { days: 30, dueDay: '2027-01-22' },
      lines: [{ title: 'Harbour Lights', isbn: '9781234567897', qty: 5, listCAD: 40, unitCAD: 24, book: 'harbour' }],
    },
    ...over,
  };
}
