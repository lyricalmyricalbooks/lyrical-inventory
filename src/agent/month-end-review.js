// Phase Two · Step 5: Complete multi-currency month-end review, reconciliation
// against manual shop reports, publisher-only access guard, and operational
// metrics tracker.
//
// Pure and DOM-/Firebase-free: reuses money.js, earnings.js,
// invoice-payments.js, and receipt-storage.js directly.
//
// Accounting invariants:
//   - Currencies stay strictly separate unless an exact historical FX rate for
//     that ISO date and currency pair is explicitly supplied in `fxRates`.
//   - Unknown costs, fees, postage, taxes, or unconfigured royalties stay
//     `null` / `'unknown'` and are NEVER coerced to `0`.
//   - Every material number links back to source record IDs (`sources`).
//   - Missing evidence sits directly beside every section conclusion and
//     currency profit trace.
//   - Store shelf discrepancies and unmatched payment/order feeds are surfaced
//     as conflicts/gaps — never invented as sales or double-counted.

import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { calcArtistEarnings } from '../lib/earnings.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { expenseMissingReceipt, isGratuityExpense } from '../lib/receipt-storage.js';

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-\d{2}$/;

const isIsoDay = (v) => ISO_DAY_RE.test(String(v || '').slice(0, 10)) && Number.isFinite(Date.parse(String(v).slice(0, 10)));
const isoDay = (v) => (isIsoDay(v) ? String(v).slice(0, 10) : '');
const inMonth = (dateVal, month) => String(dateVal || '').slice(0, 7) === month;
const isFairSale = (h) => /fair|market|festival/i.test(String(h?.chan || '')) || !!h?.event;
const isPosSale = (h) => /\bpos\b|in[- ]person|square|tap/i.test(String(h?.chan || ''));
const isWebsiteSale = (h) => /website|web store|online/i.test(String(h?.chan || ''));
const isBigCartelSale = (h) => /big\s*cartel/i.test(String(h?.chan || ''));
const isReturnEntry = (h) => h?.type === 'Return' || Number(h?.qty) < 0 || Number(h?.returnedAmount) > 0;
const normOrderKey = (v) => String(v || '').trim().toUpperCase();
const uniqueStrings = (list) => [...new Set((list || []).filter((x) => x != null && String(x).trim() !== '').map(String))];
const isKnownNumber = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

function resolveCurrency(raw, book = null) {
  if (raw != null && String(raw).trim() !== '') {
    const code = normalizeCurrencyCode(raw, '');
    if (code) return code;
  }
  if (book) return getBookCurrencyCode(book);
  return 'UNKNOWN';
}

function classifyExpense(exp) {
  const cat = String(exp?.cat || '').toLowerCase();
  const ref = String(exp?.ref || '');
  if (/print|production|binding|paper/i.test(cat)) return 'printCosts';
  if (/postage|shipping|freight|courier/i.test(cat) || /^(shippo:|canadapost:|postage[:-]|chitchats:)/i.test(ref)) {
    return 'postage';
  }
  if (/fee|stripe|platform|booth|table|commission|merchant/i.test(cat)) return 'fees';
  return 'otherExpenses';
}

const counted = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;

/**
 * Publisher-only access guard for reading month-end reviews.
 * Blocks signed-out sessions, author view, non-publisher roles, and account
 * switches away from `expectedPublisherUid`.
 */
export function requirePublisherReviewAccess(session = null, expectedPublisherUid = '') {
  if (!session || typeof session !== 'object' || !session.signedIn || !String(session.uid || '').trim()) {
    return {
      allowed: false,
      reason: 'signed-out',
      message: 'Sign in as the publisher to read the month-end review.',
      uid: null,
    };
  }
  if (session.isAuthor === true || session.authorView === true || session.role === 'author') {
    return {
      allowed: false,
      reason: 'author-view',
      message: 'Month-end reviews are restricted to publisher view.',
      uid: null,
    };
  }
  if (session.isPublisher === false || (session.role && session.role !== 'publisher')) {
    return {
      allowed: false,
      reason: 'not-publisher',
      message: 'Only the publisher account can open this month-end review.',
      uid: null,
    };
  }
  const uid = String(session.uid).trim();
  const expected = String(expectedPublisherUid || session.publisherUid || '').trim();
  if (session.switchingAccount === true || (expected && uid !== expected)) {
    return {
      allowed: false,
      reason: 'account-switched',
      message: 'Signed-in account changed. Reload as the original publisher to read this review.',
      uid: null,
    };
  }
  if (session.expectedEpoch != null && session.sessionEpoch != null && session.sessionEpoch !== session.expectedEpoch) {
    return {
      allowed: false,
      reason: 'account-switched',
      message: 'Publisher session changed. Reopen the month-end review in the current session.',
      uid: null,
    };
  }
  return { allowed: true, reason: null, message: '', uid };
}

/**
 * Strictly resolves an established historical FX rate for an exact ISO date and
 * currency pair. Never falls back to nearby dates, inverted pairs, or today's rate.
 */
export function lookupHistoricalFxRate(fxRates, date, fromCur, toCur) {
  const from = normalizeCurrencyCode(fromCur, '');
  const to = normalizeCurrencyCode(toCur, '');
  const day = isoDay(date);
  if (!from || !to) return null;
  if (from === to) return { rate: 1, date: day, pair: `${from}->${to}`, source: 'identity' };
  if (!day || !fxRates) return null;

  const pair = `${from}->${to}`;
  if (Array.isArray(fxRates)) {
    for (const row of fxRates) {
      if (!row || typeof row !== 'object') continue;
      const rDate = isoDay(row.date);
      const rPair = row.pair
        ? String(row.pair).toUpperCase().replace(/\s+/g, '')
        : `${normalizeCurrencyCode(row.from, '')}->${normalizeCurrencyCode(row.to, '')}`;
      const rate = Number(row.rate);
      if (rDate === day && rPair === pair && Number.isFinite(rate) && rate > 0) {
        return { rate, date: day, pair, source: String(row.source || 'fx-table') };
      }
    }
    return null;
  }

  if (typeof fxRates === 'object') {
    const byDate = fxRates[day];
    if (byDate && typeof byDate === 'object') {
      const entry = byDate[pair];
      const rate = Number(typeof entry === 'object' && entry !== null ? entry.rate : entry);
      if (Number.isFinite(rate) && rate > 0) {
        return {
          rate,
          date: day,
          pair,
          source: String((typeof entry === 'object' && entry?.source) || 'fx-table'),
        };
      }
    }
    const flatEntry = fxRates[`${day}|${pair}`];
    if (flatEntry != null) {
      const rate = Number(typeof flatEntry === 'object' && flatEntry !== null ? flatEntry.rate : flatEntry);
      if (Number.isFinite(rate) && rate > 0) {
        return {
          rate,
          date: day,
          pair,
          source: String((typeof flatEntry === 'object' && flatEntry?.source) || 'fx-table'),
        };
      }
    }
  }
  return null;
}

function makeMetricTracker() {
  return {
    known: 0,
    unknown: false,
    unknownCount: 0,
    sources: [],
    add(value, sourceId) {
      if (sourceId != null && String(sourceId) !== '') this.sources.push(String(sourceId));
      if (!isKnownNumber(value)) {
        this.unknown = true;
        this.unknownCount += 1;
        return;
      }
      this.known = roundCents(this.known + Number(value));
    },
    value() {
      return this.unknown ? null : roundCents(this.known);
    },
    status() {
      return this.unknown ? 'unknown' : 'complete';
    },
  };
}

function createCurrencyAccumulator(currency) {
  return {
    currency,
    grossSales: makeMetricTracker(),
    discounts: makeMetricTracker(),
    returns: makeMetricTracker(),
    printCosts: makeMetricTracker(),
    fees: makeMetricTracker(),
    postage: makeMetricTracker(),
    otherExpenses: makeMetricTracker(),
    royalties: makeMetricTracker(),
    taxCollected: makeMetricTracker(),
    taxPaid: makeMetricTracker(),
    outstandingReceivables: makeMetricTracker(),
    outstandingPayables: makeMetricTracker(),
    authorHeldPublisherCut: makeMetricTracker(),
    stripeGross: makeMetricTracker(),
    stripeFees: makeMetricTracker(),
    stripeRefunds: makeMetricTracker(),
    stripePayouts: makeMetricTracker(),
    stripeInTransit: makeMetricTracker(),
    missingEvidence: [],
  };
}

function ensureCurrency(map, cur) {
  if (!map.has(cur)) map.set(cur, createCurrencyAccumulator(cur));
  return map.get(cur);
}

function monthBounds(month) {
  const [y, m] = String(month).split('-').map(Number);
  const start = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

function evidenceItem(id, area, reason, { severity = 'warning', sourceId = '', currency = '' } = {}) {
  return {
    id: String(id),
    area: String(area),
    severity,
    reason: String(reason),
    sourceId: String(sourceId || ''),
    ...(currency ? { currency: String(currency) } : {}),
  };
}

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

function finalizeProfitTrace(acc) {
  const grossSales = acc.grossSales.value();
  const discounts = acc.discounts.value();
  const returns = acc.returns.value();
  const netSales = (grossSales !== null && discounts !== null && returns !== null)
    ? roundCents(grossSales - discounts - returns)
    : null;

  const printCosts = acc.printCosts.value();
  const fees = acc.fees.value();
  const postage = acc.postage.value();
  const otherExpenses = acc.otherExpenses.value();
  const royalties = acc.royalties.value();

  const knownComponents = {
    grossSales: acc.grossSales.known,
    discounts: acc.discounts.known,
    returns: acc.returns.known,
    printCosts: acc.printCosts.known,
    fees: acc.fees.known,
    postage: acc.postage.known,
    otherExpenses: acc.otherExpenses.known,
    royalties: acc.royalties.known,
  };

  const trackedFields = [
    'grossSales',
    'discounts',
    'returns',
    'printCosts',
    'fees',
    'postage',
    'otherExpenses',
    'royalties',
  ];
  const unknownFields = trackedFields.filter((f) => acc[f].unknown);
  const netProfit = unknownFields.length === 0
    ? roundCents(netSales - printCosts - fees - postage - otherExpenses - royalties)
    : null;

  const taxCollected = acc.taxCollected.value();
  const taxPaid = acc.taxPaid.value();
  const netTax = (taxCollected !== null && taxPaid !== null)
    ? roundCents(taxCollected - taxPaid)
    : null;

  const stripeGross = acc.stripeGross.value();
  const stripeFees = acc.stripeFees.value();
  const stripeRefunds = acc.stripeRefunds.value();
  const stripePayouts = acc.stripePayouts.value();
  const stripeInTransit = acc.stripeInTransit.value();
  const stripeVariance = (
    stripeGross !== null &&
    stripeFees !== null &&
    stripeRefunds !== null &&
    stripePayouts !== null &&
    stripeInTransit !== null
  )
    ? roundCents(stripeGross - stripeFees - stripeRefunds - stripePayouts - stripeInTransit)
    : null;

  const sourceMap = {
    grossSales: uniqueStrings(acc.grossSales.sources),
    discounts: uniqueStrings(acc.discounts.sources),
    returns: uniqueStrings(acc.returns.sources),
    printCosts: uniqueStrings(acc.printCosts.sources),
    fees: uniqueStrings(acc.fees.sources),
    postage: uniqueStrings(acc.postage.sources),
    otherExpenses: uniqueStrings(acc.otherExpenses.sources),
    royalties: uniqueStrings(acc.royalties.sources),
    taxCollected: uniqueStrings(acc.taxCollected.sources),
    taxPaid: uniqueStrings(acc.taxPaid.sources),
    outstandingReceivables: uniqueStrings(acc.outstandingReceivables.sources),
    outstandingPayables: uniqueStrings(acc.outstandingPayables.sources),
    stripe: uniqueStrings([
      ...acc.stripeGross.sources,
      ...acc.stripeFees.sources,
      ...acc.stripeRefunds.sources,
      ...acc.stripePayouts.sources,
      ...acc.stripeInTransit.sources,
    ]),
  };

  const sources = uniqueStrings(Object.values(sourceMap).flat());
  const status = unknownFields.length === 0 ? 'complete' : 'unknown';

  const conclusion = status === 'complete'
    ? `${acc.currency}: net sales ${netSales.toFixed(2)}, net profit ${netProfit.toFixed(2)}.`
    : `${acc.currency}: net profit is unknown because ${unknownFields.join(', ')} has missing values.`;

  return {
    currency: acc.currency,
    status,
    conclusion,
    grossSales,
    discounts,
    returns,
    netSales,
    printCosts,
    fees,
    postage,
    otherExpenses,
    royalties,
    netProfit,
    knownComponents,
    unknownFields,
    costStatuses: {
      printCosts: acc.printCosts.status(),
      fees: acc.fees.status(),
      postage: acc.postage.status(),
      otherExpenses: acc.otherExpenses.status(),
      royalties: acc.royalties.status(),
    },
    taxCollected,
    taxPaid,
    netTax,
    outstandingReceivables: acc.outstandingReceivables.value(),
    outstandingPayables: acc.outstandingPayables.value(),
    authorHeldPublisherCut: acc.authorHeldPublisherCut.value(),
    stripeGross,
    stripeFees,
    stripeRefunds,
    stripePayouts,
    stripeInTransit,
    stripeVariance,
    sources,
    sourceMap,
    missingEvidence: acc.missingEvidence,
  };
}

/**
 * Runs a complete multi-currency month-end review across sales/POS, fairs,
 * Stripe, website, Big Cartel, subscriptions, customers, authors/royalties,
 * stores/invoices, tax records, submissions, Open Call, backups, and sync health.
 */
export function runMonthEndReview(/** @type {{ month?: any, books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, taxCenter?: Record<string, any>, stripe?: any, website?: any, bigCartel?: any, subscriptions?: any, customers?: any, submissions?: any, openCall?: any, sync?: any, backups?: any, fxRates?: any[], baseCurrency?: string, session?: any, expectedPublisherUid?: string }} */ {
  month,
  books = {},
  states = {},
  taxCenter = {},
  stripe = null,
  website = null,
  bigCartel = null,
  subscriptions = null,
  customers = null,
  submissions = null,
  openCall = null,
  sync = null,
  backups = null,
  fxRates = [],
  baseCurrency = 'CAD',
  session,
  expectedPublisherUid = '',
} = {}) {
  requirePublisher(session, expectedPublisherUid);
  if (!ISO_MONTH_RE.test(String(month || ''))) {
    throw new Error('Supply a valid review month in YYYY-MM format.');
  }

  const { start: monthStart, end: monthEnd } = monthBounds(month);
  const reportingBase = normalizeCurrencyCode(baseCurrency, 'CAD');
  const currencies = new Map();
  const globalMissingEvidence = [];
  const conflicts = [];

  const pushMissing = (bucketEvidence, item) => {
    if (bucketEvidence && bucketEvidence !== globalMissingEvidence) bucketEvidence.push(item);
    globalMissingEvidence.push(item);
    if (item.currency && item.currency !== 'UNKNOWN') {
      ensureCurrency(currencies, item.currency).missingEvidence.push(item);
    }
  };

  // Indexes for cross-feed matching without double-counting.
  const ledgerOrderNums = new Map(); // normalized order num -> sale record metadata
  const postedOrderExpenses = new Set(); // normalized order num already expensed for postage
  const expensedStripeCharges = new Set();

  // Section accumulators
  const salesRecords = [];
  const posRecords = [];
  const fairEvents = new Map();
  const missingReceiptItems = [];
  const authorAccounts = [];
  const storeDiscrepancies = [];
  const openInvoices = [];
  const buyerOrders = new Map(); // email -> Set(orderKey)
  const monthTaxItems = [];
  const fxItemsToCheck = [];

  // 1. Walk books, history (sales, POS, fairs, returns), expenses, authors, stores, invoices.
  readBooks({ month, books, states, monthStart, monthEnd, reportingBase, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, expensedStripeCharges, salesRecords, posRecords, fairEvents, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, buyerOrders, monthTaxItems, fxItemsToCheck });

  // 2. General business expenses in taxCenter.
  const subChargeCounts = new Map();
  readBusinessCosts({ month, taxCenter, reportingBase, currencies, pushMissing, missingReceiptItems, monthTaxItems, fxItemsToCheck, subChargeCounts });

  // 3. Stripe gross vs fees vs refunds vs payouts.
  const { stripeMissing, stripeSources } = checkStripe({ month, stripe, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, expensedStripeCharges });

  // 4. Website & Big Cartel order feeds (reconciled against ledger; never double-counted).
  const known = { month, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, salesRecords };
  const websiteSummary = auditChannelFeed(website, 'website', 'Website', known);
  const bigCartelSummary = auditChannelFeed(bigCartel, 'bigCartel', 'Big Cartel', known);

  // 5. Subscriptions & recurring expenses.
  const { subMissing, subSources, duplicateSubscriptions, missingSubscriptions } = checkSubscriptions({ month, subscriptions, globalMissingEvidence, conflicts, pushMissing, subChargeCounts });

  // 6. Customers summary.
  const { customerMissing, customerSources, openFollowUps } = checkCustomers(customers, globalMissingEvidence);
  const uniqueBuyers = buyerOrders.size;
  const repeatBuyers = [...buyerOrders.values()].filter((set) => set.size > 1).length;

  // 7. Submissions & Open Call.
  const { submissionsMissing, submissionCounts, submissionSources } = checkSubmissions(submissions, globalMissingEvidence);

  const { openCallMissing, openCallSources, activeRounds, openCallWaiting } = checkOpenCall(openCall, globalMissingEvidence);

  // 8. Backups health.
  const { backupsMissing, backupSources, backupHealthy, backupAgeDays } = checkBackups(backups, monthEnd, globalMissingEvidence);

  // 9. Sync health.
  const { syncMissing, syncHealthy } = checkSync(sync, globalMissingEvidence);

  // 10. Strict historical FX audit (never mixes currencies without exact date/pair rate).
  const { fxConverted, fxUnconverted, fxMissing, hasAnyUnconverted, consolidatedBaseTotal } = convertToBase({ fxRates, reportingBase, currencies, pushMissing, fxItemsToCheck });

  // 11. Finalize per-currency profit traces (strictly separated by ISO currency).
  const { profitTrace, stripeByCurrency, taxByCurrency } = traceByCurrency(currencies);

  const fairsList = [...fairEvents.values()].map((ev) => ({
    ...ev,
    net: roundCents(ev.gross - ev.discounts - ev.boothFees),
    sources: uniqueStrings(ev.sources),
  }));

  const allSources = uniqueStrings([
    ...Object.values(profitTrace).flatMap((t) => t.sources),
    ...stripeSources,
    ...websiteSummary.sources,
    ...bigCartelSummary.sources,
    ...subSources,
    ...customerSources,
    ...submissionSources,
    ...openCallSources,
    ...backupSources,
  ]);

  const sections = sectionsOf({ month, stripe, subscriptions, sync, backups, globalMissingEvidence, salesRecords, posRecords, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, monthTaxItems, stripeMissing, stripeSources, websiteSummary, bigCartelSummary, subMissing, subSources, duplicateSubscriptions, missingSubscriptions, customerMissing, customerSources, openFollowUps, uniqueBuyers, repeatBuyers, submissionsMissing, submissionCounts, submissionSources, openCallMissing, openCallSources, activeRounds, openCallWaiting, backupsMissing, backupSources, backupHealthy, backupAgeDays, syncMissing, syncHealthy, profitTrace, stripeByCurrency, taxByCurrency, fairsList });

  return {
    month,
    baseCurrency: reportingBase,
    currenciesSeparated: true,
    profitTrace,
    fx: {
      baseCurrency: reportingBase,
      converted: fxConverted,
      unconverted: fxUnconverted,
      consolidatedBaseTotal,
      status: hasAnyUnconverted ? 'incomplete-missing-rates' : 'complete',
      missingEvidence: fxMissing,
    },
    sections,
    conflicts,
    missingEvidence: globalMissingEvidence,
    sources: allSources,
    conclusion: `${counted(Object.keys(profitTrace).length, 'currency', 'currencies')} checked for ${month}. ${conflicts.length ? `${counted(conflicts.length, 'thing disagrees', 'things disagree')}, and ` : ''}${globalMissingEvidence.length ? `${counted(globalMissingEvidence.length, 'record is', 'records are')} missing or could not be checked.` : 'nothing is missing.'}`,
  };
}

/** Only the publisher may read the month. */
function requirePublisher(session, expectedPublisherUid) {
  if (session !== undefined || expectedPublisherUid) {
    const access = requirePublisherReviewAccess(session, expectedPublisherUid);
    if (!access.allowed) {
      const err = new Error(access.message);
      err.code = access.reason;
      throw err;
    }
  }
}

/** Walks every book: sales, costs, its author, its stores and its invoices. */
function readBooks({ month, books, states, monthStart, monthEnd, reportingBase, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, expensedStripeCharges, salesRecords, posRecords, fairEvents, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, buyerOrders, monthTaxItems, fxItemsToCheck }) {
  for (const [bookId, book] of Object.entries(books || {})) {
    const state = states?.[bookId];
    if (!state || state._loadFailed) {
      pushMissing(globalMissingEvidence, evidenceItem(
        `missing-state:${bookId}`,
        'books',
        `Book "${book?.title || bookId}" did not load; excluded from month totals.`,
        { severity: 'error', sourceId: bookId },
      ));
      continue;
    }

    const bookCur = getBookCurrencyCode(book);
    const hist = Array.isArray(state.hist) ? state.hist : [];

    readSales({ month, reportingBase, currencies, pushMissing, ledgerOrderNums, salesRecords, posRecords, fairEvents, buyerOrders, monthTaxItems, fxItemsToCheck, bookId, book, hist });

    // Book expenses
    readBookCosts({ month, reportingBase, currencies, pushMissing, postedOrderExpenses, expensedStripeCharges, fairEvents, missingReceiptItems, monthTaxItems, fxItemsToCheck, bookId, book, state });

    // Author royalties via calcArtistEarnings (chronological delta for `month`).
    readAuthorAccount({ month, monthStart, monthEnd, currencies, pushMissing, authorAccounts, bookId, book, state, bookCur, hist });

    // Store shelf vs ledger reconciliation (never infer a sale from a discrepancy).
    readStores({ monthEnd, conflicts, pushMissing, storeDiscrepancies, bookId, state, bookCur });

    // Open invoices via invoiceAmountOwed.
    readOpenInvoices({ currencies, openInvoices, bookId, book, state });
  }
}

/** Orders from one place they come in, checked against the books. Nothing is counted twice. */
function auditChannelFeed(feed, area, label, { month, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, salesRecords }) {
  const missing = [];
  const matched = [];
  const unmatched = [];
  const sources = [];
  if (!feed) {
    const miss = evidenceItem(`missing-${area}`, area, `${label} feed was not provided.`, { severity: 'warning' });
    missing.push(miss);
    globalMissingEvidence.push(miss);
    return {
      area,
      orders: 0,
      matchedCount: 0,
      unmatchedOrders: [],
      sources: [],
      missingEvidence: missing,
      conclusion: `${label} orders could not be verified because no feed was supplied.`,
    };
  }
  const orders = (Array.isArray(feed.orders) ? feed.orders : []).filter((o) => o && inMonth(o.date, month));
  for (const ord of orders) {
    const srcId = String(ord.id ?? ord.num ?? '');
    const ordKey = normOrderKey(ord.num);
    const cur = resolveCurrency(ord.currency);
    const acc = ensureCurrency(currencies, cur);
    sources.push(srcId);

    if (ordKey && ledgerOrderNums.has(ordKey)) {
      matched.push({ id: srcId, num: ord.num, currency: cur, ledgerId: ledgerOrderNums.get(ordKey).id });
      // Postage: only fold matched orders into profitTrace so unrecorded orders
      // never mix an expense with zero ledger revenue. Unknown null taints
      // the currency's postage metric and is never coerced to 0.
      if (ord.postage === null) {
        acc.postage.add(null, srcId);
        const miss = evidenceItem(
          `unknown-postage:${srcId}`,
          area,
          `${label} order ${ord.num || srcId} has an unknown postage cost.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        );
        pushMissing(missing, miss);
      } else if (isKnownNumber(ord.postage) && Number(ord.postage) > 0 && !postedOrderExpenses.has(ordKey)) {
        acc.postage.add(Number(ord.postage), srcId);
      }
    } else {
      const conflict = {
        id: `${area}-unmatched:${srcId}`,
        kind: `${area}-unmatched-order`,
        currency: cur,
        orderNum: String(ord.num || ''),
        total: isKnownNumber(ord.total) ? roundCents(Number(ord.total)) : null,
        postage: isKnownNumber(ord.postage) ? roundCents(Number(ord.postage)) : (ord.postage === null ? null : undefined),
        message: `${label} order ${ord.num || srcId} is missing from book sales history.`,
        sources: [srcId],
      };
      unmatched.push(conflict);
      conflicts.push(conflict);
      const miss = evidenceItem(conflict.id, area, conflict.message, { severity: 'warning', sourceId: srcId, currency: cur });
      pushMissing(missing, miss);
    }
  }
  const ledgerChannelCount = salesRecords.filter((r) => r.type === 'sale' && (area === 'website' ? isWebsiteSale(r) : isBigCartelSale(r))).length;
  return {
    area,
    orders: orders.length,
    ledgerSales: ledgerChannelCount,
    matchedCount: matched.length,
    matched,
    unmatchedOrders: unmatched,
    sources: uniqueStrings(sources),
    missingEvidence: missing,
    conclusion: unmatched.length
      ? `${label}: ${matched.length}/${orders.length} orders matched ledger; ${unmatched.length} unmatched.`
      : `${label}: all ${orders.length} orders matched ledger.`,
  };
}

/** The review, one section for each part of the shop. */
function sectionsOf({ month, stripe, subscriptions, sync, backups, globalMissingEvidence, salesRecords, posRecords, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, monthTaxItems, stripeMissing, stripeSources, websiteSummary, bigCartelSummary, subMissing, subSources, duplicateSubscriptions, missingSubscriptions, customerMissing, customerSources, openFollowUps, uniqueBuyers, repeatBuyers, submissionsMissing, submissionCounts, submissionSources, openCallMissing, openCallSources, activeRounds, openCallWaiting, backupsMissing, backupSources, backupHealthy, backupAgeDays, syncMissing, syncHealthy, profitTrace, stripeByCurrency, taxByCurrency, fairsList }) {
  const sections = {
    sales: {
      count: salesRecords.length,
      records: salesRecords,
      sources: uniqueStrings(salesRecords.map((r) => r.id)),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'sales'),
      conclusion: `${salesRecords.length} sale/return record(s) reviewed across ${Object.keys(profitTrace).length} separated currenc${Object.keys(profitTrace).length === 1 ? 'y' : 'ies'}.`,
    },
    pos: {
      count: posRecords.length,
      records: posRecords,
      sources: uniqueStrings(posRecords.map((r) => r.id)),
      missingEvidence: [],
      conclusion: `${posRecords.length} in-person POS sale(s) recorded in ${month}.`,
    },
    fairs: {
      events: fairsList,
      sources: uniqueStrings(fairsList.flatMap((e) => e.sources)),
      missingEvidence: fairsList.flatMap((e) => e.missingEvidence),
      conclusion: `${fairsList.length} fair event(s) summarized with booth fees deducted separately.`,
    },
    stripe: {
      byCurrency: stripeByCurrency,
      sources: uniqueStrings(stripeSources),
      missingEvidence: stripeMissing,
      conclusion: stripe ? `Stripe reconciled per currency across ${Object.keys(stripeByCurrency).length} currencies.` : 'Stripe data missing.',
    },
    website: websiteSummary,
    bigCartel: bigCartelSummary,
    subscriptions: {
      activeCount: Array.isArray(subscriptions) ? subscriptions.filter((s) => s?.status === 'active').length : 0,
      duplicateSubscriptions,
      missingSubscriptions,
      sources: uniqueStrings(subSources),
      missingEvidence: subMissing,
      conclusion: `${duplicateSubscriptions.length} duplicate charge(s) and ${missingSubscriptions.length} missing charge(s) detected.`,
    },
    customers: {
      uniqueBuyers,
      repeatBuyers,
      openFollowUps,
      sources: uniqueStrings(customerSources),
      missingEvidence: customerMissing,
      conclusion: `${uniqueBuyers} unique buyer(s), ${repeatBuyers} repeat buyer(s), ${openFollowUps.length} open follow-up(s).`,
    },
    authors: {
      accounts: authorAccounts,
      sources: uniqueStrings(authorAccounts.flatMap((a) => a.sources)),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'authors'),
      conclusion: `${authorAccounts.length} author book account(s) traced through tier rules.`,
    },
    stores: {
      discrepancies: storeDiscrepancies,
      openInvoices,
      sources: uniqueStrings([
        ...storeDiscrepancies.flatMap((d) => d.sources),
        ...openInvoices.map((i) => i.id),
      ]),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'stores'),
      conclusion: `${openInvoices.length} open invoice(s); ${storeDiscrepancies.length} shelf discrepancy case(s) (never inferred as sales).`,
    },
    tax: {
      byCurrency: taxByCurrency,
      missingReceipts: missingReceiptItems,
      itemCount: monthTaxItems.length,
      sources: uniqueStrings([...monthTaxItems.map((t) => t.sourceId), ...missingReceiptItems.map((r) => r.sourceId)]),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'tax' || m.area === 'receipts'),
      conclusion: `${missingReceiptItems.length} non-exempt expense(s) missing receipts across ${Object.keys(taxByCurrency).length} currencies.`,
    },
    submissions: {
      counts: submissionCounts,
      sources: uniqueStrings(submissionSources),
      missingEvidence: submissionsMissing,
      conclusion: `${submissionCounts.total} submission(s), ${submissionCounts.awaitingReply} awaiting reply.`,
    },
    openCall: {
      roundCount: activeRounds ? activeRounds.length : 0,
      waiting: openCallWaiting,
      sources: uniqueStrings(openCallSources),
      missingEvidence: openCallMissing,
      conclusion: `${openCallWaiting} Open Call submission(s) waiting for review.`,
    },
    backups: {
      healthy: backupHealthy,
      latest: backups?.latest || null,
      ageDays: backupAgeDays,
      sources: uniqueStrings(backupSources),
      missingEvidence: backupsMissing,
      conclusion: backupHealthy ? `Latest backup verified (${backupAgeDays} day(s) before month end).` : 'Backup requires attention.',
    },
    sync: {
      healthy: syncHealthy,
      pendingCount: Number(sync?.pendingCount) || 0,
      failedCount: Number(sync?.failedCount) || 0,
      conflictCount: Number(sync?.conflictCount) || 0,
      lastSuccessAt: sync?.lastSuccessAt || null,
      sources: [],
      missingEvidence: syncMissing,
      conclusion: syncHealthy ? 'Sync is online and healthy.' : 'Sync has gaps or conflicts requiring review.',
    },
  };
  return sections;
}

/** The month's sales, returns and fairs for one book. */
function readSales({ month, reportingBase, currencies, pushMissing, ledgerOrderNums, salesRecords, posRecords, fairEvents, buyerOrders, monthTaxItems, fxItemsToCheck, bookId, book, hist }) {
  for (const h of hist) {
    if (!h || h.voided || h.gratuity || h.chan === 'Gratuity') continue;
    if (!inMonth(h.date, month)) continue;
    const srcId = String(h.id ?? h.sheetsId ?? h.num ?? `${bookId}:${h.date}`);
    const cur = resolveCurrency(h.cur || h.currency, book);
    const acc = ensureCurrency(currencies, cur);

    if (h.num) ledgerOrderNums.set(normOrderKey(h.num), { id: srcId, bookId, cur, entry: h });

    if (isReturnEntry(h)) {
      const retRaw = h.returnedAmount !== undefined
        ? h.returnedAmount
        : (isKnownNumber(h.qty) && isKnownNumber(h.price)
          ? roundCents(Math.abs(Number(h.qty)) * Number(h.price))
          : null);
      acc.returns.add(retRaw, srcId);
      if (!isKnownNumber(retRaw)) {
        pushMissing(null, evidenceItem(
          `unknown-return:${srcId}`,
          'sales',
          `Return ${srcId} has no usable amount.`,
          { severity: 'error', sourceId: srcId, currency: cur },
        ));
      }
      if (h.tax !== undefined) {
        acc.taxCollected.add(isKnownNumber(h.tax) ? Number(h.tax) : null, srcId);
        monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'collected', amount: isKnownNumber(h.tax) ? Number(h.tax) : null });
      }
      salesRecords.push({ id: srcId, bookId, currency: cur, type: 'return', amount: isKnownNumber(retRaw) ? roundCents(Number(retRaw)) : null });
      continue;
    }

    if (h.consignmentLink) continue;

    const grossRaw = isKnownNumber(h.qty) && isKnownNumber(h.price)
      ? roundCents(Number(h.qty) * Number(h.price))
      : null;
    const discRaw = h.discount === undefined ? 0 : (isKnownNumber(h.discount) ? roundCents(Math.max(0, Number(h.discount))) : null);
    acc.grossSales.add(grossRaw, srcId);
    acc.discounts.add(discRaw, srcId);
    if (grossRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-sale:${srcId}`,
        'sales',
        `Sale ${srcId} is missing quantity or unit price.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }
    if (discRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-discount:${srcId}`,
        'sales',
        `Sale ${srcId} has an unknown discount value.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      ));
    }
    if (h.tax !== undefined) {
      acc.taxCollected.add(isKnownNumber(h.tax) ? Number(h.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'collected', amount: isKnownNumber(h.tax) ? Number(h.tax) : null });
      if (!isKnownNumber(h.tax)) {
        pushMissing(null, evidenceItem(
          `unknown-tax:${srcId}`,
          'tax',
          `Sale ${srcId} has an unknown tax amount.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        ));
      }
    }
    if (h.printCost !== undefined && !isKnownNumber(h.printCost)) {
      acc.printCosts.add(null, srcId);
      pushMissing(null, evidenceItem(
        `unknown-print-cost:${srcId}`,
        'sales',
        `Sale ${srcId} has an unknown print cost.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      ));
    }

    if (cur !== reportingBase && isKnownNumber(grossRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(h.date), from: cur, amount: grossRaw, kind: 'sale' });
    }

    const saleRow = {
      id: srcId,
      bookId,
      currency: cur,
      type: 'sale',
      chan: String(h.chan || ''),
      qty: isKnownNumber(h.qty) ? Number(h.qty) : null,
      gross: grossRaw,
      discount: discRaw,
      artistPending: !!h.artistPending,
    };
    salesRecords.push(saleRow);

    if (isPosSale(h)) posRecords.push(saleRow);

    if (isFairSale(h)) {
      const key = `${String(h.event || 'Unnamed fair')}::${cur}`;
      if (!fairEvents.has(key)) {
        fairEvents.set(key, {
          event: String(h.event || 'Unnamed fair'),
          currency: cur,
          copies: 0,
          gross: 0,
          discounts: 0,
          boothFees: 0,
          sources: [],
          missingEvidence: [],
        });
      }
      const ev = fairEvents.get(key);
      ev.copies += Number(h.qty) || 0;
      if (isKnownNumber(grossRaw)) ev.gross = roundCents(ev.gross + grossRaw);
      if (isKnownNumber(discRaw)) ev.discounts = roundCents(ev.discounts + discRaw);
      ev.sources.push(srcId);
    }

    const email = String(h.shipEmail || h.email || h.customerEmail || h.customer?.email || '').trim().toLowerCase();
    if (email) {
      if (!buyerOrders.has(email)) buyerOrders.set(email, new Set());
      buyerOrders.get(email).add(h.num ? `${h.chan || ''}|${h.num}` : srcId);
    }
  }
}

/** The month's costs for one book. */
function readBookCosts({ month, reportingBase, currencies, pushMissing, postedOrderExpenses, expensedStripeCharges, fairEvents, missingReceiptItems, monthTaxItems, fxItemsToCheck, bookId, book, state }) {
  for (const exp of Array.isArray(state.expenses) ? state.expenses : []) {
    if (!exp || exp.voided || exp.deleted || isGratuityExpense(exp)) continue;
    if (!inMonth(exp.date, month)) continue;
    const srcId = String(exp.id ?? `${bookId}:exp:${exp.date}`);
    const cur = resolveCurrency(exp.currency || exp.origCurrency, book);
    const acc = ensureCurrency(currencies, cur);
    const bucket = classifyExpense(exp);
    const amtRaw = isKnownNumber(exp.amount) ? roundCents(Number(exp.amount)) : null;

    acc[bucket].add(amtRaw, srcId);
    if (amtRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-expense:${srcId}`,
        'expenses',
        `Expense ${srcId} (${exp.desc || bucket}) has an unknown amount.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }

    if (bucket === 'postage') {
      if (exp.orderNum) postedOrderExpenses.add(normOrderKey(exp.orderNum));
      const refMatch = /^(?:shippo|canadapost|postage|chitchats):(.+)$/i.exec(String(exp.ref || ''));
      if (refMatch) postedOrderExpenses.add(normOrderKey(refMatch[1]));
    }
    if (exp.stripeChargeId) expensedStripeCharges.add(String(exp.stripeChargeId));
    if (exp.event && bucket === 'fees' && isKnownNumber(amtRaw)) {
      const key = `${String(exp.event)}::${cur}`;
      if (!fairEvents.has(key)) {
        fairEvents.set(key, {
          event: String(exp.event),
          currency: cur,
          copies: 0,
          gross: 0,
          discounts: 0,
          boothFees: 0,
          sources: [],
          missingEvidence: [],
        });
      }
      const ev = fairEvents.get(key);
      ev.boothFees = roundCents(ev.boothFees + amtRaw);
      ev.sources.push(srcId);
    }

    if (exp.tax !== undefined) {
      acc.taxPaid.add(isKnownNumber(exp.tax) ? Number(exp.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'paid', amount: isKnownNumber(exp.tax) ? Number(exp.tax) : null });
      if (!isKnownNumber(exp.tax)) {
        pushMissing(null, evidenceItem(
          `unknown-exp-tax:${srcId}`,
          'tax',
          `Expense ${srcId} has an unknown tax amount.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        ));
      }
    }

    if (expenseMissingReceipt(exp)) {
      const miss = evidenceItem(
        `missing-receipt:${srcId}`,
        'receipts',
        `Expense ${srcId} (${exp.desc || 'untitled'}) is missing a receipt.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      );
      missingReceiptItems.push(miss);
      pushMissing(null, miss);
    }

    if (cur !== reportingBase && isKnownNumber(amtRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(exp.date), from: cur, amount: amtRaw, kind: 'expense' });
    }
  }
}

/** What one book's author is owed at the end of the month. */
function readAuthorAccount({ month, monthStart, monthEnd, currencies, pushMissing, authorAccounts, bookId, book, state, bookCur, hist }) {
  const histThroughEnd = hist.filter((h) => h && isoDay(h.date) <= monthEnd);
  const histBeforeStart = hist.filter((h) => h && isoDay(h.date) < monthStart);
  const earningsEnd = calcArtistEarnings(book, { ...state, hist: histThroughEnd });
  const earningsBefore = calcArtistEarnings(book, { ...state, hist: histBeforeStart });
  const acc = ensureCurrency(currencies, bookCur);
  const hasMonthSales = hist.some((h) => h && !h.voided && !h.gratuity && inMonth(h.date, month) && Number(h.qty) > 0);

  if (!earningsEnd) {
    if (book.authorId && hasMonthSales) {
      acc.royalties.add(null, `author:${bookId}`);
      pushMissing(null, evidenceItem(
        `missing-tiers:${bookId}`,
        'authors',
        `Book "${book.title || bookId}" has an author and monthly sales but no profit tiers configured.`,
        { severity: 'error', sourceId: bookId, currency: bookCur },
      ));
    }
    authorAccounts.push({
      bookId,
      authorId: book.authorId || '',
      authorName: book.authorName || '',
      currency: bookCur,
      monthEarned: book.authorId && hasMonthSales ? null : 0,
      owedToArtist: null,
      owedByArtist: null,
      publisherCutHeldByArtist: null,
      sources: [bookId],
    });
  } else {
    const monthEarned = roundCents(earningsEnd.totalArtistEarned - (earningsBefore?.totalArtistEarned || 0));
    const payoutsInMonth = (state.artistPayouts || []).filter((p) => p && !p.voided && inMonth(p.date, month));
    const monthPaid = payoutsInMonth.reduce((n, p) => roundCents(n + (Number(p.amount) || 0)), 0);
    const roySources = uniqueStrings([
      bookId,
      ...histThroughEnd.filter((h) => inMonth(h.date, month) && !h.voided && !h.gratuity && Number(h.qty) > 0).map((h) => h.id ?? h.num ?? h.date),
      ...payoutsInMonth.map((p) => p.id),
    ]);
    acc.royalties.add(monthEarned, `royalties:${bookId}`);
    acc.outstandingPayables.add(earningsEnd.owedToArtist, `royalty-balance:${bookId}`);
    acc.authorHeldPublisherCut.add(earningsEnd.publisherCutHeldByArtist, `held-cut:${bookId}`);
    authorAccounts.push({
      bookId,
      authorId: book.authorId || '',
      authorName: book.authorName || '',
      currency: bookCur,
      monthEarned,
      monthPaid,
      totalArtistEarned: earningsEnd.totalArtistEarned,
      owedToArtist: earningsEnd.owedToArtist,
      owedByArtist: earningsEnd.owedByArtist,
      netPayable: earningsEnd.netPayable,
      publisherCutHeldByArtist: earningsEnd.publisherCutHeldByArtist,
      sources: roySources,
    });
  }
}

/** Stores whose count doesn't add up, for one book. */
function readStores({ monthEnd, conflicts, pushMissing, storeDiscrepancies, bookId, state, bookCur }) {
  const byStore = new Map();
  for (const st of Array.isArray(state.stores) ? state.stores : []) {
    if (!st || st.id == null) continue;
    const shelf = (Number(st.sent) || 0) - (Number(st.sold) || 0) - (Number(st.returned) || 0);
    byStore.set(String(st.id), { id: String(st.id), name: String(st.name || st.id), shelf, ledgerShelf: 0, sources: [String(st.id)] });
  }
  for (const e of Array.isArray(state.ledger) ? state.ledger : []) {
    if (!e || e.voided || !['Shipment', 'Return', 'Sale'].includes(e.type)) continue;
    if (isIsoDay(e.date) && e.date > monthEnd) continue;
    const st = byStore.get(String(e.storeId));
    if (!st) continue;
    st.ledgerShelf += (e.type === 'Shipment' ? 1 : -1) * (Number(e.qty) || 0);
    if (e.id != null) st.sources.push(String(e.id));
  }
  for (const st of byStore.values()) {
    if (st.shelf !== st.ledgerShelf) {
      const conflict = {
        id: `store-discrepancy:${bookId}:${st.id}`,
        kind: 'store-shelf-discrepancy',
        bookId,
        storeId: st.id,
        currency: bookCur,
        message: `${st.name}: shelf count (${st.shelf}) differs from ledger (${st.ledgerShelf}). Not treated as a sale.`,
        inferredSale: false,
        sources: uniqueStrings(st.sources),
      };
      storeDiscrepancies.push(conflict);
      conflicts.push(conflict);
      pushMissing(null, evidenceItem(
        conflict.id,
        'stores',
        conflict.message,
        { severity: 'warning', sourceId: st.id, currency: bookCur },
      ));
    }
  }
}

/** Invoices still waiting to be paid, for one book. */
function readOpenInvoices({ currencies, openInvoices, bookId, book, state }) {
  for (const inv of Array.isArray(state.invoices) ? state.invoices : []) {
    if (!inv || ['paid', 'cancelled'].includes(inv.status)) continue;
    const cur = resolveCurrency(inv.currencyCode || inv.currency || inv.cur, book);
    const owed = roundCents(invoiceAmountOwed(inv));
    const invId = String(inv.id ?? inv.num ?? '');
    ensureCurrency(currencies, cur).outstandingReceivables.add(owed, invId);
    openInvoices.push({
      id: invId,
      num: String(inv.num || ''),
      bookId,
      storeId: String(inv.storeId || ''),
      status: String(inv.status || ''),
      currency: cur,
      owed,
      dueDate: isoDay(inv.dueDate),
    });
  }
}

/** The month's costs that belong to no single book. */
function readBusinessCosts({ month, taxCenter, reportingBase, currencies, pushMissing, missingReceiptItems, monthTaxItems, fxItemsToCheck, subChargeCounts }) {
  const businessExpenses = Array.isArray(taxCenter?.businessExpenses) ? taxCenter.businessExpenses : [];
  for (const exp of businessExpenses) {
    if (!exp || exp.voided || exp.deleted || isGratuityExpense(exp)) continue;
    if (!inMonth(exp.date, month)) continue;
    const srcId = String(exp.id ?? `biz:${exp.date}`);
    const cur = resolveCurrency(exp.currency || exp.origCurrency || reportingBase);
    const acc = ensureCurrency(currencies, cur);
    const bucket = classifyExpense(exp);
    const amtRaw = isKnownNumber(exp.amount) ? roundCents(Number(exp.amount)) : null;

    acc[bucket].add(amtRaw, srcId);
    if (amtRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-biz-expense:${srcId}`,
        'expenses',
        `Business expense ${srcId} has an unknown amount.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }
    if (exp.tax !== undefined) {
      acc.taxPaid.add(isKnownNumber(exp.tax) ? Number(exp.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'paid', amount: isKnownNumber(exp.tax) ? Number(exp.tax) : null });
    }
    if (expenseMissingReceipt(exp)) {
      const miss = evidenceItem(
        `missing-receipt:${srcId}`,
        'receipts',
        `Business expense ${srcId} (${exp.desc || 'untitled'}) is missing a receipt.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      );
      missingReceiptItems.push(miss);
      pushMissing(null, miss);
    }
    if (exp.subscriptionId) {
      const k = String(exp.subscriptionId);
      if (!subChargeCounts.has(k)) subChargeCounts.set(k, []);
      subChargeCounts.get(k).push({ id: srcId, currency: cur, amount: amtRaw });
    }
    if (cur !== reportingBase && isKnownNumber(amtRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(exp.date), from: cur, amount: amtRaw, kind: 'business-expense' });
    }
  }
}

/** Stripe's payments against the books. */
function checkStripe({ month, stripe, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, expensedStripeCharges }) {
  const stripeMissing = [];
  const stripeSources = [];
  if (!stripe) {
    stripeMissing.push(evidenceItem('missing-stripe', 'stripe', 'Stripe feed was not provided.', { severity: 'warning' }));
    globalMissingEvidence.push(stripeMissing[0]);
  } else {
    for (const ch of Array.isArray(stripe.charges) ? stripe.charges : []) {
      if (!ch || !inMonth(ch.date, month)) continue;
      const srcId = String(ch.id || '');
      const cur = resolveCurrency(ch.currency);
      const acc = ensureCurrency(currencies, cur);
      stripeSources.push(srcId);
      acc.stripeGross.add(isKnownNumber(ch.gross) ? Number(ch.gross) : null, srcId);
      acc.stripeFees.add(isKnownNumber(ch.fee) ? Number(ch.fee) : null, srcId);
      if (!isKnownNumber(ch.fee)) {
        const miss = evidenceItem(`unknown-stripe-fee:${srcId}`, 'stripe', `Stripe charge ${srcId} has an unknown processing fee.`, { severity: 'error', sourceId: srcId, currency: cur });
        pushMissing(stripeMissing, miss);
      }
      // Include Stripe fee in profitTrace unless an expense row already tracks this charge.
      if (!expensedStripeCharges.has(srcId)) {
        acc.fees.add(isKnownNumber(ch.fee) ? Number(ch.fee) : null, srcId);
      }
      if (!ch.orderNum || !ledgerOrderNums.has(normOrderKey(ch.orderNum))) {
        const conflict = {
          id: `stripe-unmatched:${srcId}`,
          kind: 'stripe-unmatched-charge',
          currency: cur,
          amount: isKnownNumber(ch.gross) ? roundCents(Number(ch.gross)) : null,
          message: `Stripe charge ${srcId} does not match a recorded sale in ${month}.`,
          sources: [srcId],
        };
        conflicts.push(conflict);
        const miss = evidenceItem(conflict.id, 'stripe', conflict.message, { severity: 'warning', sourceId: srcId, currency: cur });
        pushMissing(stripeMissing, miss);
      }
    }
    for (const rf of Array.isArray(stripe.refunds) ? stripe.refunds : []) {
      if (!rf || !inMonth(rf.date, month)) continue;
      const srcId = String(rf.id || '');
      const cur = resolveCurrency(rf.currency);
      stripeSources.push(srcId);
      ensureCurrency(currencies, cur).stripeRefunds.add(isKnownNumber(rf.amount) ? Number(rf.amount) : null, srcId);
    }
    for (const po of Array.isArray(stripe.payouts) ? stripe.payouts : []) {
      if (!po || !inMonth(po.date, month)) continue;
      const srcId = String(po.id || '');
      const cur = resolveCurrency(po.currency);
      const acc = ensureCurrency(currencies, cur);
      stripeSources.push(srcId);
      if (po.status === 'in_transit' || po.status === 'pending') {
        acc.stripeInTransit.add(isKnownNumber(po.amount) ? Number(po.amount) : null, srcId);
      } else {
        acc.stripePayouts.add(isKnownNumber(po.amount) ? Number(po.amount) : null, srcId);
      }
    }
  }
  return { stripeMissing, stripeSources };
}

/** Subscriptions: paid twice, or not seen this month. */
function checkSubscriptions({ month, subscriptions, globalMissingEvidence, conflicts, pushMissing, subChargeCounts }) {
  const subMissing = [];
  const subSources = [];
  const duplicateSubscriptions = [];
  const missingSubscriptions = [];
  if (!subscriptions) {
    const miss = evidenceItem('missing-subscriptions', 'subscriptions', 'Subscriptions list was not provided.', { severity: 'warning' });
    subMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    for (const sub of subscriptions) {
      if (!sub || sub.status !== 'active') continue;
      const sid = String(sub.id || '');
      subSources.push(sid);
      const charges = subChargeCounts.get(sid) || [];
      if (charges.length > 1) {
        const conflict = {
          id: `sub-duplicate:${sid}`,
          kind: 'duplicate-subscription',
          currency: resolveCurrency(sub.currency),
          subscriptionId: sid,
          message: `Subscription "${sub.name || sid}" was charged ${charges.length} times in ${month}.`,
          sources: uniqueStrings([sid, ...charges.map((c) => c.id)]),
        };
        duplicateSubscriptions.push(conflict);
        conflicts.push(conflict);
        const miss = evidenceItem(conflict.id, 'subscriptions', conflict.message, { severity: 'warning', sourceId: sid, currency: conflict.currency });
        pushMissing(subMissing, miss);
      } else if (charges.length === 0) {
        const miss = evidenceItem(
          `sub-missing-charge:${sid}`,
          'subscriptions',
          `Active subscription "${sub.name || sid}" has no recorded charge in ${month}.`,
          { severity: 'info', sourceId: sid, currency: resolveCurrency(sub.currency) },
        );
        missingSubscriptions.push(miss);
        pushMissing(subMissing, miss);
      }
    }
  }
  return { subMissing, subSources, duplicateSubscriptions, missingSubscriptions };
}

/** Customers waiting for a follow-up. */
function checkCustomers(customers, globalMissingEvidence) {
  const customerMissing = [];
  const customerSources = [];
  const openFollowUps = [];
  if (Array.isArray(customers)) {
    for (const c of customers) {
      if (!c) continue;
      customerSources.push(String(c.id || c.email || ''));
      if (c.followUpStatus === 'open') {
        openFollowUps.push({ id: String(c.id || ''), email: String(c.email || ''), note: String(c.note || '') });
        customerMissing.push(evidenceItem(
          `customer-followup:${c.id || c.email}`,
          'customers',
          `Open customer follow-up for ${c.email || c.id}${c.note ? `: ${c.note}` : ''}.`,
          { severity: 'info', sourceId: String(c.id || c.email || '') },
        ));
        globalMissingEvidence.push(customerMissing[customerMissing.length - 1]);
      }
    }
  } else {
    const miss = evidenceItem('missing-customers', 'customers', 'Customer follow-up list was not provided.', { severity: 'info' });
    customerMissing.push(miss);
    globalMissingEvidence.push(miss);
  }
  return { customerMissing, customerSources, openFollowUps };
}

/** Submissions by where they stand. */
function checkSubmissions(submissions, globalMissingEvidence) {
  const submissionsMissing = [];
  const submissionCounts = { total: 0, submitted: 0, reviewing: 0, accepted: 0, declined: 0, awaitingReply: 0 };
  const submissionSources = [];
  if (Array.isArray(submissions)) {
    for (const s of submissions) {
      if (!s) continue;
      submissionCounts.total += 1;
      submissionSources.push(String(s.id || ''));
      if (s.status === 'submitted') submissionCounts.submitted += 1;
      else if (s.status === 'reviewing') submissionCounts.reviewing += 1;
      else if (s.status === 'accepted') submissionCounts.accepted += 1;
      else if (s.status === 'declined') submissionCounts.declined += 1;
      if (s.awaitingReply) {
        submissionCounts.awaitingReply += 1;
        const miss = evidenceItem(`submission-awaiting:${s.id}`, 'submissions', `Submission ${s.id} (${s.authorName || 'author'}) is awaiting a reply.`, { severity: 'info', sourceId: String(s.id || '') });
        submissionsMissing.push(miss);
        globalMissingEvidence.push(miss);
      }
    }
  } else {
    const miss = evidenceItem('missing-submissions', 'submissions', 'Submissions feed was not provided.', { severity: 'info' });
    submissionsMissing.push(miss);
    globalMissingEvidence.push(miss);
  }
  return { submissionsMissing, submissionCounts, submissionSources };
}

/** Open call rounds still waiting for an answer. */
function checkOpenCall(openCall, globalMissingEvidence) {
  const openCallMissing = [];
  const openCallSources = [];
  const activeRounds = Array.isArray(openCall?.activeRounds) ? openCall.activeRounds : (Array.isArray(openCall) ? openCall : null);
  let openCallWaiting = 0;
  if (!activeRounds) {
    const miss = evidenceItem('missing-opencall', 'openCall', 'Open Call status was not provided.', { severity: 'info' });
    openCallMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    for (const r of activeRounds) {
      if (!r) continue;
      openCallSources.push(String(r.id || r.title || ''));
      openCallWaiting += Number(r.waiting) || 0;
    }
    if (openCallWaiting > 0) {
      const miss = evidenceItem('opencall-waiting', 'openCall', `${openCallWaiting} Open Call entries are waiting for review.`, { severity: 'info', sourceId: openCallSources[0] || '' });
      openCallMissing.push(miss);
      globalMissingEvidence.push(miss);
    }
  }
  return { openCallMissing, openCallSources, activeRounds, openCallWaiting };
}

/** How old the latest backup is. */
function checkBackups(backups, monthEnd, globalMissingEvidence) {
  const backupsMissing = [];
  const backupSources = [];
  let backupHealthy = false;
  let backupAgeDays = null;
  if (!backups?.latest) {
    const miss = evidenceItem('missing-backup', 'backups', 'No backup snapshot was found for this month.', { severity: 'error' });
    backupsMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    const latest = backups.latest;
    backupSources.push(String(latest.id || latest.date || ''));
    const latestDay = isoDay(latest.date);
    if (latestDay) {
      backupAgeDays = Math.max(0, Math.round((Date.parse(monthEnd) - Date.parse(latestDay)) / 86400000));
    }
    backupHealthy = !!latest.verified && backupAgeDays !== null && backupAgeDays <= 14;
    if (!latest.verified) {
      const miss = evidenceItem('unverified-backup', 'backups', `Latest backup (${latest.id || latestDay}) has not been verified.`, { severity: 'error', sourceId: String(latest.id || '') });
      backupsMissing.push(miss);
      globalMissingEvidence.push(miss);
    } else if (backupAgeDays === null || backupAgeDays > 14) {
      const miss = evidenceItem('stale-backup', 'backups', `Latest backup is ${backupAgeDays ?? 'unknown'} days old at month end.`, { severity: 'warning', sourceId: String(latest.id || '') });
      backupsMissing.push(miss);
      globalMissingEvidence.push(miss);
    }
  }
  return { backupsMissing, backupSources, backupHealthy, backupAgeDays };
}

/** Whether everything has been saved to the cloud. */
function checkSync(sync, globalMissingEvidence) {
  const syncMissing = [];
  let syncHealthy = false;
  if (!sync) {
    const miss = evidenceItem('missing-sync', 'sync', 'Sync health report was not provided.', { severity: 'warning' });
    syncMissing.push(miss);
    globalMissingEvidence.push(miss);
  } else {
    if (!sync.online) syncMissing.push(evidenceItem('sync-offline', 'sync', 'Device is offline; shared records may be stale.', { severity: 'warning' }));
    if (!sync.sheetsConnected) syncMissing.push(evidenceItem('sync-sheets-disconnected', 'sync', 'Google Sheet is disconnected.', { severity: 'warning' }));
    if ((Number(sync.failedCount) || 0) > 0) syncMissing.push(evidenceItem('sync-failed', 'sync', `${sync.failedCount} sync write(s) failed.`, { severity: 'error' }));
    if ((Number(sync.conflictCount) || 0) > 0) syncMissing.push(evidenceItem('sync-conflicts', 'sync', `${counted(sync.conflictCount, 'change', 'changes')} made on two devices still ${Number(sync.conflictCount) === 1 ? 'needs' : 'need'} sorting out.`, { severity: 'warning' }));
    for (const m of syncMissing) globalMissingEvidence.push(m);
    syncHealthy = !!sync.online && !!sync.sheetsConnected && !(Number(sync.failedCount) > 0) && !(Number(sync.conflictCount) > 0);
  }
  return { syncMissing, syncHealthy };
}

/** Everything in another currency, turned into the shop's own. */
function convertToBase({ fxRates, reportingBase, currencies, pushMissing, fxItemsToCheck }) {
  const fxConverted = [];
  const fxUnconverted = [];
  const fxMissing = [];
  for (const item of fxItemsToCheck) {
    const hit = lookupHistoricalFxRate(fxRates, item.date, item.from, reportingBase);
    if (hit) {
      fxConverted.push({
        ...item,
        to: reportingBase,
        rate: hit.rate,
        rateSource: hit.source,
        convertedAmount: roundCents(item.amount * hit.rate),
        status: 'converted',
      });
    } else {
      fxUnconverted.push({
        ...item,
        to: reportingBase,
        rate: null,
        convertedAmount: null,
        status: 'missing-fx-rate',
      });
      const miss = evidenceItem(
        `missing-fx:${item.sourceId}`,
        'fx',
        `No historical ${item.from}->${reportingBase} rate for ${item.date || 'unknown date'} (${item.sourceId}). Currency kept separate.`,
        { severity: 'warning', sourceId: item.sourceId, currency: item.from },
      );
      pushMissing(fxMissing, miss);
    }
  }
  const hasAnyUnconverted = fxUnconverted.length > 0;
  const consolidatedBaseTotal = hasAnyUnconverted
    ? null
    : roundCents(
      (currencies.get(reportingBase)?.grossSales.value() || 0) +
      fxConverted.filter((x) => x.kind === 'sale').reduce((n, x) => n + x.convertedAmount, 0),
    );
  return { fxConverted, fxUnconverted, fxMissing, hasAnyUnconverted, consolidatedBaseTotal };
}

/** The month's profit in each currency, with where each figure came from. */
function traceByCurrency(currencies) {
  const profitTrace = {};
  const stripeByCurrency = {};
  const taxByCurrency = {};
  const outstandingByCurrency = {};
  for (const [cur, acc] of [...currencies.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const trace = finalizeProfitTrace(acc);
    profitTrace[cur] = trace;
    stripeByCurrency[cur] = {
      currency: cur,
      gross: trace.stripeGross,
      fees: trace.stripeFees,
      refunds: trace.stripeRefunds,
      payouts: trace.stripePayouts,
      inTransit: trace.stripeInTransit,
      variance: trace.stripeVariance,
      sources: trace.sourceMap.stripe,
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'stripe'),
    };
    taxByCurrency[cur] = {
      currency: cur,
      collected: trace.taxCollected,
      paid: trace.taxPaid,
      net: trace.netTax,
      sources: uniqueStrings([...trace.sourceMap.taxCollected, ...trace.sourceMap.taxPaid]),
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'tax' || m.area === 'receipts'),
    };
    outstandingByCurrency[cur] = {
      currency: cur,
      receivables: trace.outstandingReceivables,
      payables: trace.outstandingPayables,
      authorHeldPublisherCut: trace.authorHeldPublisherCut,
      sources: uniqueStrings([...trace.sourceMap.outstandingReceivables, ...trace.sourceMap.outstandingPayables]),
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'stores' || m.area === 'authors'),
    };
  }
  return { profitTrace, stripeByCurrency, taxByCurrency };
}

const DEFAULT_RECONCILE_FIELDS = [
  'grossSales',
  'discounts',
  'returns',
  'netSales',
  'printCosts',
  'fees',
  'postage',
  'otherExpenses',
  'royalties',
  'netProfit',
  'taxCollected',
  'taxPaid',
  'netTax',
  'outstandingReceivables',
  'outstandingPayables',
  'stripeGross',
  'stripeFees',
  'stripeRefunds',
  'stripePayouts',
  'stripeVariance',
];

/**
 * Compares per-currency month-end review totals against manual shop reports
 * and flags every numeric drift or unknown-vs-known mismatch.
 */
export function reconcileMonthEndToManual(review, manualReports = {}) {
  const actualByCur = review?.profitTrace || {};
  const expectedByCur = manualReports || {};
  const currencySet = [...new Set([...Object.keys(actualByCur), ...Object.keys(expectedByCur)])].sort();
  const drifts = [];
  const perCurrency = {};

  for (const cur of currencySet) {
    const actual = actualByCur[cur];
    const expected = expectedByCur[cur];
    if (!actual || !expected) {
      const item = {
        currency: cur,
        field: '*',
        actual: actual ? 'present' : 'missing',
        expected: expected ? 'present' : 'missing',
        drift: null,
        status: 'missing-currency',
      };
      drifts.push(item);
      perCurrency[cur] = { ok: false, drifts: [item] };
      continue;
    }

    const fields = [...new Set([...Object.keys(expected), ...DEFAULT_RECONCILE_FIELDS.filter((f) => f in expected)])];
    const curDrifts = [];

    for (const field of fields) {
      const actVal = actual[field];
      const expVal = expected[field];
      if (actVal === null && expVal === null) continue;
      if (actVal === null || expVal === null) {
        const item = {
          currency: cur,
          field,
          actual: actVal ?? null,
          expected: expVal ?? null,
          drift: null,
          status: 'unknown-mismatch',
        };
        curDrifts.push(item);
        drifts.push(item);
        continue;
      }
      if (!isKnownNumber(actVal) || !isKnownNumber(expVal)) {
        const item = {
          currency: cur,
          field,
          actual: actVal,
          expected: expVal,
          drift: null,
          status: 'invalid-value',
        };
        curDrifts.push(item);
        drifts.push(item);
        continue;
      }
      const drift = roundCents(Number(actVal) - Number(expVal));
      if (drift !== 0) {
        const item = {
          currency: cur,
          field,
          actual: roundCents(Number(actVal)),
          expected: roundCents(Number(expVal)),
          drift,
          status: 'mismatch',
        };
        curDrifts.push(item);
        drifts.push(item);
      }
    }

    perCurrency[cur] = { ok: curDrifts.length === 0, drifts: curDrifts };
  }

  return {
    ok: drifts.length === 0,
    currenciesChecked: currencySet,
    drifts,
    perCurrency,
    summary: drifts.length === 0
      ? `Reconciled cleanly across ${currencySet.join(', ')} with zero drift.`
      : `Found ${drifts.length} drift item(s) across ${currencySet.join(', ')}.`,
  };
}

/**
 * Operational metrics tracker for Phase Two Step 5 verification: records
 * completed work, corrections, duplicates prevented, unresolved tasks,
 * provider usage, and measured time saved.
 */
export function createMetricsTracker() {
  const completed = [];
  const completedIds = new Set();
  const corrections = [];
  const duplicatesPrevented = [];
  const duplicateIds = new Set();
  const unresolved = new Map();
  const providerCalls = [];
  const timeEntries = [];

  return {
    recordCompleted({ id = '', area = 'overview', label = '', sourceIds = [], at = new Date().toISOString() } = {}) {
      const key = String(id || '').trim();
      if (key && completedIds.has(key)) return false;
      if (key) completedIds.add(key);
      completed.push({ id: key, area: String(area), label: String(label), sourceIds: uniqueStrings(sourceIds), at });
      if (key && unresolved.has(key)) unresolved.delete(key);
      return true;
    },
    recordCorrection({ id = '', area = 'overview', field = '', reason = '', before = null, after = null, at = new Date().toISOString() } = {}) {
      corrections.push({ id: String(id), area: String(area), field: String(field), reason: String(reason), before, after, at });
    },
    recordDuplicatePrevented({ id = '', area = 'overview', kind = '', sourceId = '', at = new Date().toISOString() } = {}) {
      const key = String(id || '').trim();
      if (key && duplicateIds.has(key)) return false;
      if (key) duplicateIds.add(key);
      duplicatesPrevented.push({ id: key, area: String(area), kind: String(kind), sourceId: String(sourceId), at });
      return true;
    },
    recordUnresolved(/** @type {{ id?: any, area?: string, reason?: string, blocking?: boolean, at?: any }} */ { id, area = 'overview', reason = '', blocking = false, at = new Date().toISOString() } = {}) {
      const key = String(id || `task-${unresolved.size + 1}`);
      unresolved.set(key, { id: key, area: String(area), reason: String(reason), blocking: !!blocking, at });
      return key;
    },
    resolveTask(id, { area = 'overview', label = '', sourceIds = [] } = {}) {
      const key = String(id || '');
      if (!unresolved.has(key)) return false;
      unresolved.delete(key);
      if (key && !completedIds.has(key)) {
        completedIds.add(key);
        completed.push({ id: key, area: String(area), label: String(label), sourceIds: uniqueStrings(sourceIds), at: new Date().toISOString() });
      }
      return true;
    },
    recordProviderUsage({
      provider = 'local',
      model = '',
      mode = 'provider',
      inputTokens = 0,
      outputTokens = 0,
      costUsd = 0,
      fallback = false,
      at = new Date().toISOString(),
    } = {}) {
      providerCalls.push({
        provider: String(provider),
        model: String(model),
        mode: mode === 'local' ? 'local' : 'provider',
        inputTokens: Math.max(0, Number(inputTokens) || 0),
        outputTokens: Math.max(0, Number(outputTokens) || 0),
        costUsd: Math.max(0, roundCents(Number(costUsd) || 0)),
        fallback: !!fallback,
        at,
      });
    },
    recordTimeSaved({
      taskId = '',
      area = 'overview',
      baselineMinutes = 0,
      actualMinutes = 0,
      measurementSource = 'timed',
      at = new Date().toISOString(),
    } = {}) {
      const baseline = Math.max(0, roundCents(Number(baselineMinutes) || 0));
      const actual = Math.max(0, roundCents(Number(actualMinutes) || 0));
      const savedMinutes = roundCents(baseline - actual);
      timeEntries.push({
        taskId: String(taskId),
        area: String(area),
        baselineMinutes: baseline,
        actualMinutes: actual,
        savedMinutes,
        measurementSource: String(measurementSource),
        at,
      });
      return savedMinutes;
    },
    snapshot() {
      const byProvider = {};
      let localFallbackCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let estimatedCostUsd = 0;
      for (const c of providerCalls) {
        if (c.fallback || c.mode === 'local') localFallbackCalls += 1;
        inputTokens += c.inputTokens;
        outputTokens += c.outputTokens;
        estimatedCostUsd = roundCents(estimatedCostUsd + c.costUsd);
        if (!byProvider[c.provider]) {
          byProvider[c.provider] = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
        }
        byProvider[c.provider].calls += 1;
        byProvider[c.provider].inputTokens += c.inputTokens;
        byProvider[c.provider].outputTokens += c.outputTokens;
        byProvider[c.provider].costUsd = roundCents(byProvider[c.provider].costUsd + c.costUsd);
      }

      const totalBaselineMinutes = timeEntries.reduce((n, t) => roundCents(n + t.baselineMinutes), 0);
      const totalActualMinutes = timeEntries.reduce((n, t) => roundCents(n + t.actualMinutes), 0);
      const totalMinutesSaved = roundCents(totalBaselineMinutes - totalActualMinutes);

      return {
        completedCount: completed.length,
        completed: completed.map((x) => ({ ...x })),
        correctionCount: corrections.length,
        corrections: corrections.map((x) => ({ ...x })),
        duplicatesPreventedCount: duplicatesPrevented.length,
        duplicatesPrevented: duplicatesPrevented.map((x) => ({ ...x })),
        unresolvedCount: unresolved.size,
        unresolved: [...unresolved.values()].map((x) => ({ ...x })),
        providerUsage: {
          calls: providerCalls.length,
          localFallbackCalls,
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          byProvider,
        },
        timeSaved: {
          entries: timeEntries.map((x) => ({ ...x })),
          totalBaselineMinutes,
          totalActualMinutes,
          totalMinutesSaved,
        },
      };
    },
  };
}
