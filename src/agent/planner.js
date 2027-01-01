// What the assistant can look up about the shop, area by area, and the stock forecast.
import { deriveStockBreakdown, deriveOnHandRaw } from '../lib/inventory.js';
import { calcArtistEarnings } from '../lib/earnings.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { runLedgerChecks } from '../lib/ledger-checks.js';
import { findSubscriptionDoubles } from '../lib/subscription-receipts.js';
import { consignmentLedgerTotals } from '../lib/consignment.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { summariseMarketDay } from '../lib/market-day.js';
import { postageReport } from '../lib/order-followups.js';
import { linkedShippingSummary, normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { isPostageExpense } from '../lib/postage-matching.js';
import { expenseMissingReceipt, gmailMessageIdOf, receiptRefsOf, isOurCloudReceipt, isLocalReceipt } from '../lib/receipt-storage.js';
import { reminderBlockReason } from '../lib/payment-reminders.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';

const days = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000;
const count = (n) => Math.max(0, Math.floor(Number(n) || 0));
const datePlus = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

export function forecast(book, state, today, plan = {}) {
  if (!state) return { unavailable: true };
  const { publisherOnHand, authorHeld } = deriveStockBreakdown(state, book);
  const sales = (state.hist || []).filter(
    (h) =>
      h &&
      !h.voided &&
      !h.gratuity &&
      h.chan !== 'Gratuity' &&
      !h.consignmentLink &&
      !h.artistPending &&
      days(today, h.date) >= 0 &&
      days(today, h.date) < 90,
  );
  const fair = (h) => /fair|market|festival/i.test(h.chan || '') || !!h.event;
  const sum = (rows) => rows.reduce((n, h) => n + (Number(h.qty) || 0), 0);
  const ordinary = sales.filter((h) => !fair(h));
  const volume = [30, 60, 90].map((n) => sum(ordinary.filter((h) => days(today, h.date) < n)));
  const rate =
    ordinary.length >= 3 && ordinary.some((h) => days(today, h.date) >= 30)
      ? Math.max(0, volume[0] / 30, volume[1] / 60, volume[2] / 90) * (Number(plan.season) || 1)
      : null;
  const available = Math.max(0, publisherOnHand - count(plan.reserved) - count(plan.buffer));
  const horizon = plan.deadline ? Math.max(0, days(plan.deadline, today)) : count(plan.lead) || 30;
  const incoming =
    plan.arrival && plan.arrival >= today && plan.arrival <= datePlus(today, horizon) ? count(plan.incoming) : 0;
  const demand = Math.ceil((rate || 0) * horizon);
  const target = count(plan.target);
  // A delivery on the last day cannot cover orders due before it arrives.
  const beforeArrival = incoming ? Math.ceil((rate || 0) * days(plan.arrival, today)) : 0;
  const commitments = count(plan.reserved) + count(plan.buffer);
  const shortage = Math.max(
    0,
    commitments + Math.max(beforeArrival, target + demand - incoming) - publisherOnHand,
  );
  const reorder = shortage ? Math.max(shortage, count(plan.minimum)) : 0;
  const unit = Number(plan.unit);
  const runway = rate ? Math.floor(available / rate) : null;
  return {
    publisherOnHand,
    authorHeld,
    available,
    packed: Math.min(target, available),
    target,
    conflict: deriveOnHandRaw(state, book) < 0 || count(plan.reserved) > publisherOnHand,
    volume,
    fairCopies: sum(sales.filter(fair)),
    incoming,
    demand,
    shortage,
    reorder,
    estimate: unit > 0 ? roundCents(unit * reorder) : null,
    currency: getBookCurrencyCode(book),
    depletionWithoutDelivery: runway !== null && runway < 3650 ? datePlus(today, runway) : null,
    orderBy: plan.deadline && plan.lead ? datePlus(plan.deadline, -count(plan.lead)) : null,
    uncertain: rate === null,
    evidence: sales.map((h) => h.sheetsId || h.id || h.num || h.date),
  };
}

export const areas = {
  overview: 'Shop review',
  inventory: 'Inventory and fairs',
  consignment: 'Stores and invoices',
  authors: 'Authors and Open Call',
  customers: 'Customers',
  money: 'Expenses and payments',
  orders: 'Orders and shipping',
  setup: 'Sync and connections',
};

function postage(rows, expenses, month) {
  const parcels = new Map();
  const labels = expenses.filter(
    (e) => !e.voided && (/^(shippo:|canadapost:|postage[:-]|chitchats:)/.test(e.ref) || isPostageExpense(e)),
  );
  for (const { entry } of rows) {
    if (entry.chan !== 'Website' || entry.voided || entry.excludeFromShipping || entry.date?.slice(0, 7) !== month)
      continue;
    const key = normalizeShippingOrderNumber(entry.num);
    if (!key) continue;
    const prior = parcels.get(key);
    parcels.set(key, {
      ...entry,
      shippingPaid: Math.max(Number(entry.shippingPaid) || 0, prior?.shippingPaid || 0),
    });
  }
  const items = [];
  for (const h of parcels.values()) {
    const linked = linkedShippingSummary(h, labels, 1);
    if (linked.postageBase == null || linked.customerBase == null) continue;
    items.push({ date: h.date, num: h.num, postage: linked.postageBase, paid: linked.customerBase });
  }
  const { orders, net, losing } = postageReport(items, month);
  return {
    month,
    orders,
    netCAD: roundCents(net),
    losing,
    unmatched: parcels.size - orders,
    source: items.map((i) => i.num),
  };
}

function storeEvidence(stores, ledger, today) {
  const byStore = new Map(
    stores.map((st) => [
      st.id,
      {
        id: st.id,
        name: st.name,
        shelf: count(st.sent) - count(st.sold) - count(st.returned),
        ledgerShelf: 0,
        lastActivity: null,
        unbilled: [],
        soldNotInvoiced: 0,
      },
    ]),
  );
  for (const e of ledger || []) {
    const store = byStore.get(e.storeId);
    if (!store || e.voided || !['Shipment', 'Return', 'Sale'].includes(e.type)) continue;
    store.ledgerShelf += (e.type === 'Shipment' ? 1 : -1) * count(e.qty);
    if (e.type === 'Sale' && e.status === 'pending' && !e.invoiceId && e.id != null) {
      store.unbilled.push(e.id);
      store.soldNotInvoiced += count(e.qty);
    }
    if (days(today, e.date) >= 0 && (!store.lastActivity || e.date > store.lastActivity))
      store.lastActivity = e.date;
  }
  return [...byStore.values()].map((store) => {
    const daysSinceActivity = store.lastActivity ? days(today, store.lastActivity) : null;
    const discrepancy = store.shelf !== store.ledgerShelf;
    return {
      ...store,
      daysSinceActivity,
      discrepancy,
      quiet: !discrepancy && store.shelf > 0 && daysSinceActivity >= 60,
    };
  });
}

// A shared receipt can also be a legitimate split. Surface the rows together
// without changing totals or sending mailbox IDs and file locations to a model.
function sharedReceiptGroups(books, states, expenses) {
  const sources = new Map();
  function index(row, bookId) {
    if (!row || row.voided || row.deleted || row.id == null) return;
    const keys = new Set(receiptRefsOf(row).filter(ref => isLocalReceipt(ref) || isOurCloudReceipt(ref)));
    const message = gmailMessageIdOf(row);
    if (message) keys.add('mail:' + message);
    const record = { id: row.id, bookId, scope: bookId ? 'book' : 'business' };
    const identity = JSON.stringify([bookId, row.id]);
    for (const key of keys) {
      if (!sources.has(key)) sources.set(key, new Map());
      sources.get(key).set(identity, record);
    }
  }
  for (const row of expenses) index(row, '');
  for (const id of Object.keys(books)) {
    for (const row of states[id]?.expenses || []) index(row, id);
  }
  const groups = new Map();
  for (const rows of sources.values()) {
    if (rows.size > 1) groups.set(JSON.stringify([...rows.keys()]), [...rows.values()]);
  }
  return [...groups.values()];
}

function financialEvidence(ctx, expenses) {
  const { books, states, today, input } = ctx;
  const taxCenter = { ...input.taxCenter, businessExpenses: expenses };
  const { findings, counts } = runLedgerChecks({ books, states, today, taxCenter });
  const doubles = findSubscriptionDoubles(taxCenter.recurring, expenses);
  const shared = sharedReceiptGroups(books, states, expenses);
  return {
    sharedReceiptEvidence: shared.slice(0, 40).map(rows => rows.slice(0, 40)),
    checks: {
      ...Object.fromEntries(Object.entries(input.automation || {}).filter(([, v]) => typeof v === 'number')),
      duplicateExpenses: counts.double || 0,
      duplicateSubscriptions: doubles.length,
      sharedReceiptGroups: shared.length,
      missingRates: counts.rate || 0,
    },
    // References only. Neither receipt text nor bank memos belong in a provider request.
    expenseEvidence: findings
      .filter((f) => ['double', 'rate'].includes(f.kind))
      .slice(0, 40)
      .map((f) => ({
        kind: f.kind,
        rows: f.rows.map(({ id, scope, bookId }) => ({ id, scope, bookId })),
      })),
    subscriptionEvidence: doubles
      .slice(0, 40)
      .map(({ expense, sub }) => ({ expenseId: expense.id, subscriptionId: sub.id })),
  };
}

export function inspect(ctx, area = 'overview', bookId = '', plan = {}) {
  const { books, states, today } = ctx;
  const input = ctx.input;
  const signals = buildAttentionSignals(input).signals.filter(
    (s) =>
      (!bookId || !s.bookId || s.bookId === bookId) &&
      (area === 'overview' ||
        s.group === area ||
        (area === 'inventory' && ['stock', 'catalogue'].includes(s.group)) ||
        (area === 'orders' && s.group === 'website') ||
        (area === 'consignment' && /^money-(store|invoice)/.test(s.id))),
  );
  const rows = [];
  const history = [];
  const customers = new Map();
  for (const [id, b] of Object.entries(books)) {
    if (bookId && id !== bookId) continue;
    const s = states[id];
    const row = { id, title: b.title, currency: getBookCurrencyCode(b) };
    if (!s) {
      rows.push({ ...row, unavailable: true });
      continue;
    }
    if (['inventory', 'overview', 'orders'].includes(area))
      for (const entry of s.hist || []) history.push({ bookId: id, entry });
    if (area === 'inventory' || area === 'overview') row.stock = forecast(b, s, today, plan);
    if (area === 'consignment' || area === 'overview') {
      const stores = (s.stores || []).filter(
        (st) => !plan.store || String(st.name).toLowerCase().includes(plan.store.toLowerCase()),
      );
      row.stores = storeEvidence(stores, s.ledger, today);
      const selected = new Set(stores.map((st) => st.id));
      row.balances = consignmentLedgerTotals(
        plan.store ? (s.ledger || []).filter((e) => selected.has(e.storeId)) : s.ledger,
        row.currency,
      );
      row.invoices = (s.invoices || [])
        .filter((i) => !['paid', 'cancelled'].includes(i.status))
        .map((i) => ({
          id: i.id,
          num: i.num,
          due: i.dueDate,
          status: i.status,
          owed: invoiceAmountOwed(i),
          currency: i.currencyCode || i.currency || i.cur || b.currency,
          blocked: reminderBlockReason(i, { today, days: 1 }) || null,
        }));
    }
    if (area === 'authors' || area === 'overview') {
      const { owedToArtist, owedByArtist, netPayable, publisherCutHeldByArtist } = calcArtistEarnings(b, s) || {
        netPayable: null,
      };
      row.author = {
        owedToArtist,
        owedByArtist,
        netPayable,
        publisherCutHeldByArtist,
        submissions: input.submissions?.find((x) => x.bookId === id),
        waiting: input.openCall?.find((x) => x.bookId === id)?.waiting || 0,
      };
    }
    if (area === 'customers' || area === 'overview')
      for (const h of s.hist || []) {
        const email = String(h.shipEmail || h.email || h.customerEmail || h.customer?.email || '')
          .trim()
          .toLowerCase();
        if (!email || h.voided || h.consignmentLink || h.gratuity || h.chan === 'Gratuity' || !(h.qty > 0))
          continue;
        if (!customers.has(email)) customers.set(email, new Set());
        // Same rule as Customers. One checkout can span several books.
        customers.get(email).add(h.num ? (h.chan || '') + '|' + h.num : h);
      }
    rows.push(row);
  }
  const expenses = (input.taxCenter?.businessExpenses || []).filter((e) => e && !e.voided && !e.deleted);
  const market = ['inventory', 'overview'].includes(area) ? summariseMarketDay(history, today, { books }) : null;
  return {
    today,
    area,
    rows,
    market,
    quietStores: rows.reduce((n, r) => n + (r.stores || []).filter((st) => st.quiet).length, 0),
    postage: ['overview', 'orders'].includes(area) ? postage(history, expenses, today.slice(0, 7)) : null,
    missingReceipts: ['money', 'overview'].includes(area)
      ? expenses.filter(expenseMissingReceipt).map((e) => e.id)
      : [],
    signals: signals.map(({ id, label, detail, group, bookId, status }) => ({
      id,
      label,
      detail,
      group,
      bookId,
      status,
    })),
    repeatBuyers: [...customers.values()].filter((v) => v.size > 1).length,
    ...(area === 'setup' || area === 'overview' ? { sync: input.sync, sheets: input.sheets } : {}),
    ...(area === 'money' || area === 'overview' ? financialEvidence(ctx, expenses) : {}),
  };
}

export const shopTool = {
  name: 'inspectShop',
  description:
    'Review stock, publisher availability, ordinary 30/60/90 day sales, invoices, royalties, repeat buyers and operational issues. Read only. Monetary amounts are per currency. Missing data is unknown.',
  parameters: {
    type: 'OBJECT',
    properties: {
      area: { type: 'STRING', enum: Object.keys(areas) },
      bookId: { type: 'STRING' },
      target: { type: 'NUMBER', description: 'Desired fair quantity for a single book' },
      deadline: { type: 'STRING', description: 'YYYY-MM-DD' },
    },
  },
};
export function executeTool(name, args, ctx) {
  if (name !== 'inspectShop') return runIntelTool(name, args, ctx);
  const plan = args?.bookId
    ? {
        target: args.target,
        deadline:
          /^\d{4}-\d\d-\d\d$/.test(args.deadline) && Number.isFinite(Date.parse(args.deadline))
            ? args.deadline
            : '',
      }
    : {};
  const report = inspect(ctx.agentContext(), args?.area, args?.bookId, plan);
  return {
    ...report,
    rows: report.rows
      .slice(0, 40)
      .map((row) => ({
        ...row,
        stock: row.stock && { ...row.stock, evidence: undefined },
        // Ledger ids are for the app's own buttons. The AI once read one as a number of copies.
        ...(row.stores ? { stores: row.stores.map((st) => ({ ...st, unbilled: undefined })) } : {}),
      })),
    signals: report.signals.slice(0, 60),
    totalBooks: report.rows.length,
    totalSignals: report.signals.length,
  };
}

export function due(goal, today) {
  if (goal.status !== 'active') return false;
  if (!goal.checked) return true;
  if (goal.deadline && goal.checked < goal.deadline && today >= goal.deadline) return true;
  return goal.cadence === 'monthly'
    ? goal.checked.slice(0, 7) !== today.slice(0, 7)
    : days(today, goal.checked) >= (goal.cadence === 'weekly' ? 7 : 1);
}
