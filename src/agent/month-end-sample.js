// A made-up shop, to try the month-end review on.

/**
 * Repeatable multi-currency (CAD, USD, EUR) sample shop fixture for proving
 * a full month-end review across all operational and accounting areas.
 */
export function buildSampleShopFixture() {
  const month = '2026-11';
  const books = sampleBooks();

  const states = sampleStates();

  const taxCenter = {
    businessExpenses: [
      { id: 'exp-cad-sub-1', date: '2026-11-03', cat: 'Software', desc: 'Cloud storage plan', amount: 15, tax: 0.75, currency: 'CAD', subscriptionId: 'sub-cloud', receipt: '' },
      { id: 'exp-cad-sub-1b', date: '2026-11-03', cat: 'Software', desc: 'Cloud storage plan duplicate charge', amount: 15, tax: 0.75, currency: 'CAD', subscriptionId: 'sub-cloud', receipt: 'local://General/sub-dup.pdf' },
    ],
  };

  const stripe = {
    charges: [
      { id: 'ch_cad_1', date: '2026-11-12', currency: 'CAD', gross: 50, fee: 1.75, orderNum: 'WEB-901' },
      { id: 'ch_cad_2', date: '2026-11-16', currency: 'CAD', gross: 25, fee: 1.05, orderNum: 'BC-501' },
      { id: 'ch_cad_unmatched', date: '2026-11-27', currency: 'CAD', gross: 10, fee: 0.59, orderNum: '' },
      { id: 'ch_usd_1', date: '2026-11-10', currency: 'USD', gross: 60, fee: 2.04, orderNum: 'WEB-U1' },
      { id: 'ch_eur_1', date: '2026-11-22', currency: 'EUR', gross: 60, fee: 1.95, orderNum: 'BC-E1' },
    ],
    refunds: [
      { id: 're_cad_1', date: '2026-11-22', currency: 'CAD', amount: 25, chargeId: 'ch_cad_1', orderNum: 'WEB-901-R' },
    ],
    payouts: [
      { id: 'po_cad_1', date: '2026-11-28', currency: 'CAD', amount: 47.20, status: 'paid' },
      { id: 'po_usd_1', date: '2026-11-25', currency: 'USD', amount: 57.96, status: 'paid' },
      { id: 'po_eur_1', date: '2026-11-29', currency: 'EUR', amount: 58.05, status: 'paid' },
    ],
  };

  const website = {
    orders: [
      { id: 'wo-1', num: 'WEB-901', date: '2026-11-12', currency: 'CAD', total: 50, shippingPaid: 12, postage: 14.50, status: 'fulfilled' },
      { id: 'wo-2', num: 'WEB-U1', date: '2026-11-10', currency: 'USD', total: 60, shippingPaid: 0, postage: 6.50, status: 'fulfilled' },
      { id: 'wo-3', num: 'WEB-MISSING-1', date: '2026-11-29', currency: 'CAD', total: 25, shippingPaid: 5, postage: 8.00, status: 'unrecorded' },
    ],
  };

  const bigCartel = {
    orders: [
      { id: 'bc-1', num: 'BC-501', date: '2026-11-16', currency: 'CAD', total: 25, discount: 0, postage: 0, status: 'fulfilled' },
      { id: 'bc-2', num: 'BC-E1', date: '2026-11-22', currency: 'EUR', total: 60, discount: 0, postage: null, status: 'fulfilled' },
      { id: 'bc-3', num: 'BC-E2', date: '2026-11-27', currency: 'EUR', total: 30, discount: 0, postage: 7.50, status: 'unrecorded' },
    ],
  };

  const subscriptions = [
    { id: 'sub-cloud', name: 'Cloud Storage', currency: 'CAD', amount: 15, cadence: 'monthly', status: 'active' },
    { id: 'sub-domain', name: 'Domain & DNS', currency: 'USD', amount: 10, cadence: 'monthly', status: 'active' },
  ];

  const customers = [
    { id: 'cust-alex', email: 'alex@reader.test', followUpStatus: 'open', note: 'Confirm return parcel arrival' },
    { id: 'cust-sam', email: 'sam@reader.test', followUpStatus: 'resolved', note: '' },
  ];

  const submissions = [
    { id: 'subm-1', bookId: 'harbour', authorName: 'A. Rivera', status: 'reviewing', receivedAt: '2026-11-02', awaitingReply: false },
    { id: 'subm-2', bookId: 'canal', authorName: 'L. Chen', status: 'submitted', receivedAt: '2026-11-19', awaitingReply: true },
    { id: 'subm-3', bookId: 'desert', authorName: 'K. Patel', status: 'accepted', receivedAt: '2026-11-06', awaitingReply: false },
  ];

  const openCall = {
    activeRounds: [
      { id: 'oc-winter-2026', title: 'Winter 2026 Zine Call', waiting: 12, status: 'open', fee: 5, currency: 'CAD', paidEntries: 0 },
    ],
  };

  const backups = {
    latest: {
      id: 'bkp-2026-11-25',
      date: '2026-11-25',
      verified: true,
      storage: 'cloud+local',
      sizeBytes: 4281920,
    },
  };

  const sync = {
    online: true,
    sheetsConnected: true,
    pendingCount: 2,
    failedCount: 0,
    conflictCount: 1,
    lastSuccessAt: '2026-11-30T22:00:00Z',
  };

  // Explicit historical rate exists only for USD->CAD on 2026-11-10.
  // USD->CAD on 2026-11-18 and EUR->CAD on 2026-11-22 are intentionally missing.
  const fxRates = [
    { date: '2026-11-10', from: 'USD', to: 'CAD', rate: 1.38, source: 'BoC-fixture' },
  ];

  // Independent hand-computed manual shop reports for zero-drift verification.
  const manualReports = sampleManualReports();

  return {
    month,
    books,
    states,
    taxCenter,
    stripe,
    website,
    bigCartel,
    subscriptions,
    customers,
    submissions,
    openCall,
    backups,
    sync,
    fxRates,
    manualReports,
  };
}

/** The made-up shop's books. */
function sampleBooks() {
  const books = {
    harbour: {
      id: 'harbour',
      title: 'Harbour Lights',
      currency: 'CAD',
      authorId: 'author-maya',
      authorName: 'Maya Lin',
      productionCost: 200,
      profitTiers: [
        { label: 'Pre Break-even', revenueUpTo: 200, artistPct: 20 },
        { label: 'Post Break-even', revenueUpTo: null, artistPct: 50 },
      ],
    },
    desert: {
      id: 'desert',
      title: 'Desert Notes',
      currency: 'USD',
      authorId: 'author-theo',
      authorName: 'Theo Park',
      productionCost: 150,
      profitTiers: [
        { label: 'Flat', revenueUpTo: null, artistPct: 40 },
      ],
    },
    canal: {
      id: 'canal',
      title: 'Canal Postcards',
      currency: 'EUR',
      authorId: 'author-ines',
      authorName: 'Ines Moreau',
      productionCost: 180,
      profitTiers: [
        { label: 'Flat', revenueUpTo: null, artistPct: 35 },
      ],
    },
  };
  return books;
}

/** The made-up shop's sales, costs and stores. */
function sampleStates() {
  const states = {
    harbour: {
      hist: [
        // Newest first, matching the app's stored history ordering.
        { id: 'h-cad-direct-1', date: '2026-11-24', chan: 'Book Fair', event: 'Montreal Indie Fair', qty: 1, price: 25, discount: 0, tax: 1.25, artistPending: true, num: 'FAIR-02' },
        { id: 'h-cad-ret-1', date: '2026-11-22', chan: 'Website', type: 'Return', qty: -1, price: 25, discount: 0, tax: -1.25, num: 'WEB-901-R', shipEmail: 'alex@reader.test' },
        { id: 'h-cad-pos-1', date: '2026-11-20', chan: 'POS', qty: 2, price: 25, discount: 5, tax: 2.25, num: 'POS-101', shipEmail: 'sam@reader.test' },
        { id: 'h-cad-bc-1', date: '2026-11-16', chan: 'Big Cartel', qty: 1, price: 25, discount: 0, tax: 1.25, num: 'BC-501', shipEmail: 'sam@reader.test' },
        { id: 'h-cad-web-1', date: '2026-11-12', chan: 'Website', qty: 2, price: 25, discount: 0, tax: 2.50, shippingPaid: 12, num: 'WEB-901', shipEmail: 'alex@reader.test' },
        { id: 'h-cad-fair-1', date: '2026-11-08', chan: 'Book Fair', event: 'Montreal Indie Fair', qty: 4, price: 25, discount: 0, tax: 5.00, num: 'FAIR-01', shipEmail: 'pat@reader.test' },
        { id: 'h-cad-grat-1', date: '2026-11-06', chan: 'Gratuity', qty: 2, price: 0, gratuity: true, num: 'GRAT-01' },
        { id: 'h-cad-void-1', date: '2026-11-05', chan: 'Website', qty: 10, price: 25, voided: true, num: 'VOID-01' },
        // Prior month sale drives break-even tier progression into November.
        { id: 'h-cad-oct-1', date: '2026-10-15', chan: 'Website', qty: 4, price: 25, discount: 0, tax: 5.00, num: 'WEB-800', shipEmail: 'oct@reader.test' },
      ],
      expenses: [
        { id: 'exp-cad-print', date: '2026-11-04', cat: 'Printing', desc: 'Short reprint run', amount: 80, tax: 4.00, currency: 'CAD', receipt: 'local://Harbour/print-nov.pdf' },
        { id: 'exp-cad-post', date: '2026-11-12', cat: 'Postage', desc: 'Parcel WEB-901', amount: 14.50, tax: 0.73, currency: 'CAD', ref: 'canadapost:WEB-901', orderNum: 'WEB-901', receipt: 'https://firebasestorage.googleapis.com/v0/b/demo/post-901.pdf' },
        { id: 'exp-cad-booth', date: '2026-11-07', cat: 'Fair Booth Fee', desc: 'Montreal Indie Fair table', amount: 35, tax: 1.75, currency: 'CAD', event: 'Montreal Indie Fair', receipt: 'local://Harbour/booth-nov.pdf' },
        { id: 'exp-cad-rent', date: '2026-11-01', cat: 'Rent', desc: 'Studio shelf rent', amount: 100, tax: 0, currency: 'CAD', receipt: '' },
      ],
      artistPayouts: [
        { id: 'pay-cad-1', date: '2026-11-26', amount: 40, method: 'Interac' },
      ],
      artistReceivables: [],
      stores: [
        { id: 'st-bay', name: 'Bay Books', sent: 10, sold: 3, returned: 1 },
      ],
      ledger: [
        { id: 'ldg-bay-1', storeId: 'st-bay', date: '2026-10-20', type: 'Shipment', qty: 10 },
        { id: 'ldg-bay-2', storeId: 'st-bay', date: '2026-11-10', type: 'Sale', qty: 2, status: 'pending', amountDue: 30, cur: 'CAD' },
        { id: 'ldg-bay-3', storeId: 'st-bay', date: '2026-11-18', type: 'Return', qty: 1 },
      ],
      invoices: [
        {
          id: 'inv-cad-1',
          num: 'HARB-2026-001',
          storeId: 'st-bay',
          status: 'sent',
          currencyCode: 'CAD',
          total: 60,
          dueDate: '2026-11-15',
          stripePartPayments: [
            { chargeId: 'ch_part_1', verdict: 'short', currency: 'CAD', amountMinor: 2000 },
          ],
        },
      ],
    },
    desert: {
      hist: [
        { id: 'h-usd-pos-1', date: '2026-11-18', chan: 'POS', qty: 2, price: 20, discount: 4, tax: 0, num: 'POS-U1', shipEmail: 'dev@reader.test' },
        { id: 'h-usd-web-1', date: '2026-11-10', chan: 'Website', qty: 3, price: 20, discount: 0, tax: 0, num: 'WEB-U1', shipEmail: 'maya.b@reader.test' },
      ],
      expenses: [
        { id: 'exp-usd-print', date: '2026-11-09', cat: 'Printing', desc: 'Desert reprint', amount: 22, tax: 0, currency: 'USD', receipt: 'local://Desert/print-nov.pdf' },
        { id: 'exp-usd-post', date: '2026-11-10', cat: 'Postage', desc: 'Shippo label WEB-U1', amount: 6.50, tax: 0, currency: 'USD', ref: 'shippo:WEB-U1', orderNum: 'WEB-U1', receipt: 'https://firebasestorage.googleapis.com/v0/b/demo/usd-post.pdf' },
      ],
      artistPayouts: [],
      artistReceivables: [],
      stores: [
        { id: 'st-oak', name: 'Oak Street Books', sent: 5, sold: 1, returned: 0 },
      ],
      ledger: [
        { id: 'ldg-oak-1', storeId: 'st-oak', date: '2026-10-05', type: 'Shipment', qty: 5 },
        { id: 'ldg-oak-2', storeId: 'st-oak', date: '2026-11-12', type: 'Sale', qty: 1, status: 'billed', invoiceId: 'inv-usd-1', amountDue: 32, cur: 'USD' },
      ],
      invoices: [
        {
          id: 'inv-usd-1',
          num: 'DESE-2026-001',
          storeId: 'st-oak',
          status: 'sent',
          currencyCode: 'USD',
          total: 32,
          dueDate: '2026-11-20',
        },
      ],
    },
    canal: {
      hist: [
        { id: 'h-eur-bc-1', date: '2026-11-22', chan: 'Big Cartel', qty: 2, price: 30, discount: 0, tax: 3, num: 'BC-E1', shipEmail: 'luc@reader.test' },
      ],
      expenses: [
        { id: 'exp-eur-print', date: '2026-11-15', cat: 'Printing', desc: 'EU risograph batch', amount: 18, tax: 0.90, currency: 'EUR', receipt: '' },
      ],
      artistPayouts: [],
      artistReceivables: [],
      stores: [
        { id: 'st-seine', name: 'Librairie Seine', sent: 6, sold: 2, returned: 0 },
      ],
      ledger: [
        { id: 'ldg-seine-1', storeId: 'st-seine', date: '2026-10-12', type: 'Shipment', qty: 6 },
        { id: 'ldg-seine-2', storeId: 'st-seine', date: '2026-11-21', type: 'Sale', qty: 2, status: 'billed', invoiceId: 'inv-eur-1', amountDue: 45, cur: 'EUR' },
      ],
      invoices: [
        {
          id: 'inv-eur-1',
          num: 'CANA-2026-001',
          storeId: 'st-seine',
          status: 'sent',
          currencyCode: 'EUR',
          total: 45,
          dueDate: '2026-11-28',
        },
      ],
    },
  };
  return states;
}

/** The made-up month, worked out by hand. */
function sampleManualReports() {
  const manualReports = {
    CAD: {
      grossSales: 250.00,
      discounts: 5.00,
      returns: 25.00,
      netSales: 220.00,
      printCosts: 80.00,
      fees: 38.39,
      postage: 14.50,
      otherExpenses: 130.00,
      royalties: 95.00,
      netProfit: -137.89,
      taxCollected: 11.00,
      taxPaid: 7.98,
      netTax: 3.02,
      outstandingReceivables: 40.00,
      outstandingPayables: 62.50,
      stripeGross: 85.00,
      stripeFees: 3.39,
      stripeRefunds: 25.00,
      stripePayouts: 47.20,
      stripeVariance: 9.41,
    },
    USD: {
      grossSales: 100.00,
      discounts: 4.00,
      returns: 0.00,
      netSales: 96.00,
      printCosts: 22.00,
      fees: 2.04,
      postage: 6.50,
      otherExpenses: 0.00,
      royalties: 40.00,
      netProfit: 25.46,
      taxCollected: 0.00,
      taxPaid: 0.00,
      netTax: 0.00,
      outstandingReceivables: 32.00,
      outstandingPayables: 40.00,
      stripeGross: 60.00,
      stripeFees: 2.04,
      stripeRefunds: 0.00,
      stripePayouts: 57.96,
      stripeVariance: 0.00,
    },
    EUR: {
      grossSales: 60.00,
      discounts: 0.00,
      returns: 0.00,
      netSales: 60.00,
      printCosts: 18.00,
      fees: 1.95,
      postage: null,
      otherExpenses: 0.00,
      royalties: 21.00,
      netProfit: null,
      taxCollected: 3.00,
      taxPaid: 0.90,
      netTax: 2.10,
      outstandingReceivables: 45.00,
      outstandingPayables: 21.00,
      stripeGross: 60.00,
      stripeFees: 1.95,
      stripeRefunds: 0.00,
      stripePayouts: 58.05,
      stripeVariance: 0.00,
    },
  };
  return manualReports;
}
