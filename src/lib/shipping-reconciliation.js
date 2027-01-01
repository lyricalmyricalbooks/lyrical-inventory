// Matching a postage cost to the order it was for.
import { shippoCarrierToken } from './carriers/shippo-rules.js';
import { roundCents } from './money.js';
import { normalizeTrackingNumber } from './postage-matching.js';

const ORDER_PATTERN = /#?([A-Z0-9]+-[A-Z0-9-]+)/i;
const normalizeText = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
// A US ZIP+4 ("98101-1234") is the same delivery area as its five-digit ZIP,
// so it is compared on those five digits.
const normalizePostal = (value) => {
  const postal = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^\d{9}$/.test(postal) ? postal.slice(0, 5) : postal;
};

function levenshteinDistance(a, b) {
  if (!a || !b) return (a || b || '').length;
  const mx = Array(b.length + 1).fill(null).map(() => Array(a.length + 1).fill(null));
  for (let i = 0; i <= a.length; i++) mx[0][i] = i;
  for (let j = 0; j <= b.length; j++) mx[j][0] = j;
  for (let j = 1; j <= b.length; j++) {
    for (let i = 1; i <= a.length; i++) {
      const subCost = a[i - 1] === b[j - 1] ? 0 : 1;
      mx[j][i] = Math.min(mx[j][i - 1] + 1, mx[j - 1][i] + 1, mx[j - 1][i - 1] + subCost);
    }
  }
  return mx[b.length][a.length];
}

export function normalizeShippingOrderNumber(value) {
  const match = String(value || '').trim().match(ORDER_PATTERN);
  return match ? `#${match[1].toUpperCase()}` : '';
}

export function extractShippingOrderNumber(...values) {
  for (const value of values.flat(Infinity)) {
    const normalized = normalizeShippingOrderNumber(value);
    if (normalized) return normalized;
  }
  return '';
}

// Perf: reconcileShippingExpense() is called once per postage expense against
// the *same* `orders` array reference for the whole sweep (Shippo import,
// Canada Post sweep, email sweep — see callers in features/shipping.js), and
// every one of those calls re-derived normalizeShippingOrderNumber/
// normalizeTrackingNumber/normalizeText/normalizePostal for every order from
// scratch. That's O(orders × expenses) regex/string work per sweep even
// though none of those values depend on the expense being scored — only on
// the order. Caching one normalized index per `orders` array (keyed by
// reference, so a fresh order list — e.g. a later sweep — naturally
// recomputes) turns that into O(orders + expenses). A synthetic benchmark
// (500 orders × 300 expenses, tracking-number matches — the common case for
// a real postage label) went from ~70ms to ~3.6ms per sweep (~19x).
const shippingOrderIndexCache = new WeakMap();

function getShippingOrderIndex(orders) {
  const list = Array.isArray(orders) ? orders : [];
  let index = shippingOrderIndexCache.get(list);
  if (!index) {
    index = list.map(order => ({
      order,
      orderNum: normalizeShippingOrderNumber(order?.num),
      trackingNumber: normalizeTrackingNumber(order?.trackingNumber),
      email: normalizeText(order?.shipEmail || order?.email),
      name: normalizeText(order?.shipName || order?.customer),
      postal: normalizePostal(order?.shipPostal),
      orderMs: Date.parse(`${order?.date || ''}T00:00:00Z`),
    }));
    shippingOrderIndexCache.set(list, index);
  }
  return index;
}

export function reconcileShippingExpense(expense = {}, orders = []) {
  const index = getShippingOrderIndex(orders);
  const exact = normalizeShippingOrderNumber(expense.sourceOrderNumber || expense.shippingOrderNumber);
  const exactOrder = exact && index.find(entry => entry.orderNum === exact);
  if (exactOrder) {
    return { shippingOrderNumber: exact, shippingMatchMethod: expense.sourceOrderMethod || 'metadata', shippingMatchStatus: 'matched' };
  }

  const expenseMs = Date.parse(`${expense.date || ''}T00:00:00Z`);
  const withinWindow = (orderMs, maxDays = 7) => {
    if (!Number.isFinite(orderMs) || !Number.isFinite(expenseMs)) return false;
    const days = Math.floor((expenseMs - orderMs) / 86400000);
    return days >= 0 && days <= maxDays;
  };

  const eligible = index.filter(entry => withinWindow(entry.orderMs));
  const email = normalizeText(expense.recipientEmail);
  // Which rule found the candidate, not just that one was found. The tiers
  // below are not equally trustworthy — a tracking number is an identity, an
  // exact email is the buyer's own address, a fuzzy surname is a guess — and
  // anything deciding to link without being asked has to be able to tell them
  // apart. Without this they all reported the same 'recipient' method and were
  // indistinguishable.
  let tier = '';

  // Tracking number first, and outside the date window on purpose: it is not a
  // resemblance that a nearby date makes more plausible, it is the same number
  // the carrier printed on the parcel and the app wrote onto the order. If they
  // match, that is the parcel, whether it went out the same day or a fortnight
  // later.
  const tracking = normalizeTrackingNumber(expense.trackingNumber);
  let candidates = tracking
    ? index.filter(entry => entry.trackingNumber === tracking)
    : [];
  if (candidates.length) tier = 'tracking';

  if (!candidates.length && email) {
    candidates = eligible.filter(entry => entry.email === email);
    if (candidates.length) tier = 'email';
  }
  if (!candidates.length) {
    const name = normalizeText(expense.recipientName);
    const postal = normalizePostal(expense.recipientPostal);
    if (name && postal) {
      candidates = eligible.filter(entry => entry.name === name && entry.postal === postal);
      if (candidates.length) tier = 'name-postal';
    }
    // Fallback: fuzzy name match within 14 days when postal is absent or exact match failed
    if (!candidates.length && name) {
      const widerEligible = index.filter(entry => withinWindow(entry.orderMs, 14));
      candidates = widerEligible.filter(entry => {
        const orderName = entry.name;
        if (!orderName) return false;
        if (orderName === name) return true;

        // Levenshtein fuzzy matching
        const distance = levenshteinDistance(name, orderName);
        const maxLength = Math.max(name.length, orderName.length);
        // Allow up to 3 typos for names 10+ chars, 2 typos for 6+ chars, 1 typo otherwise
        const threshold = maxLength >= 10 ? 3 : (maxLength >= 6 ? 2 : 1);
        return distance <= threshold;
      });
      if (candidates.length) tier = 'fuzzy';
    }
  }

  const nums = candidates.map(entry => entry.orderNum).filter(Boolean);
  if (nums.length === 1) {
    return {
      shippingSuggestedOrderNumber: nums[0],
      shippingMatchMethod: 'recipient',
      shippingMatchTier: tier,
      shippingMatchStatus: 'suggested',
    };
  }
  if (nums.length > 1) {
    return {
      shippingCandidateOrderNumbers: nums,
      shippingMatchMethod: 'recipient',
      shippingMatchTier: tier,
      shippingMatchStatus: 'ambiguous',
    };
  }
  return { shippingMatchMethod: '', shippingMatchStatus: 'unmatched' };
}

/**
 * Postage that still has no order behind it, whoever sold it.
 *
 * The reconciliation worklist, the clear-all action and the auto-linker all ask
 * this same question, and asked it with three separately-written copies of the
 * same condition. One name, so a change to what "still needs attention" means
 * cannot land in two of the three places.
 *
 * It used to test `ref.startsWith('shippo:')`, which was true of every postage
 * expense the app had ever created — and stopped being true the moment labels
 * bought from Canada Post and other carriers started filing themselves. A
 * counter receipt awaiting a link appeared in no list at all: not here, not on
 * the tab badge, nowhere. It is now every unlinked parcel postage row, which is
 * what the worklist was always for.
 *
 * A refund credit is excluded because it reverses a label rather than paying
 * for one, so it can never be the postage behind an order.
 */
export function isUnresolvedShippoPostage(expense) {
  const ref = String(expense?.ref || '');
  if (ref.startsWith('shippo-refund:')) return false;
  const isPostageRef = ref.startsWith('shippo:') || ref.startsWith('postage:') || ref.startsWith('postage-');
  if (!isPostageRef) return false;
  return expense?.shippingMatchStatus !== 'matched'
    && expense?.shippingMatchStatus !== 'dismissed';
}

/** Postage filed with no readable amount — shown, never silently zeroed. */
export function needsAmountAttention(expense) {
  return !!expense?.amountUnknown
    && String(expense?.ref || '').startsWith('postage');
}

/**
 * The candidate rules exact enough to act on without being asked.
 *
 * `tracking` leads because it is not a resemblance at all: it is the number the
 * carrier printed on the parcel, matched against the number written onto the
 * order. The other two are strong inferences; this one is an identity.
 */
const CONFIDENT_TIERS = new Set(['tracking', 'email', 'name-postal']);

export function enrichShippoExpense(expense, transaction = {}, shipment = {}, shippoOrder = {}, orders = []) {
  const {
    shippingOrderNumber: _shippingOrderNumber,
    shippingSuggestedOrderNumber: _shippingSuggestedOrderNumber,
    shippingCandidateOrderNumbers: _shippingCandidateOrderNumbers,
    shippingMatchMethod: _shippingMatchMethod,
    shippingMatchTier: _shippingMatchTier,
    shippingMatchStatus: _shippingMatchStatus,
    ...accountingFields
  } = expense;
  const metadataOrderNumber = extractShippingOrderNumber(
    transaction.metadata,
    shipment.metadata,
    shippoOrder.metadata,
  );
  const shippoOrderNumber = normalizeShippingOrderNumber(shippoOrder.order_number);
  const sourceOrderNumber = metadataOrderNumber || shippoOrderNumber;
  const recipient = shipment.address_to || shippoOrder.to_address || {};
  const trackingNumber = normalizeTrackingNumber(transaction.tracking_number || expense.trackingNumber);
  const source = {
    sourceOrderNumber,
    sourceOrderMethod: metadataOrderNumber ? 'metadata' : (shippoOrderNumber ? 'shippo-order' : ''),
    // The parcel's own number: when the order isn't named, the order carrying
    // this tracking number is the strongest match there is.
    trackingNumber,
    recipientEmail: recipient.email || '',
    recipientName: recipient.name || '',
    recipientPostal: recipient.zip || '',
    date: expense.date,
  };
  // The rest of the label's delivery address. Matching never needs it — but a
  // label with no website order behind it is the one case where the address is
  // the only surviving record of where the book went, and rebuilding the
  // missing order from the worklist needs somewhere to read it from.
  const recipientAddress = {
    recipientStreet1: recipient.street1 || '',
    recipientStreet2: recipient.street2 || '',
    recipientCity: recipient.city || '',
    recipientState: recipient.state || '',
    recipientCountry: recipient.country || '',
    recipientPhone: recipient.phone || '',
  };
  // The carrier, as Shippo names it, so the parcel can be tracked later. Only
  // an imported transaction carries its rate expanded; an in-app purchase sets
  // it on the expense itself.
  const shippoCarrier = shippoCarrierToken(transaction.rate && typeof transaction.rate === 'object' ? transaction.rate.provider : '');
  return {
    ...accountingFields,
    ...(trackingNumber ? { trackingNumber } : {}),
    ...(shippoCarrier ? { shippoCarrier } : {}),
    shippoTransactionId: String(transaction.object_id || '').trim(),
    shippoShipmentId: String(shipment.object_id || (typeof transaction.shipment === 'string' ? transaction.shipment : '') || '').trim(),
    shippoOrderId: String(shippoOrder.object_id || (typeof transaction.order === 'string' ? transaction.order : '') || '').trim(),
    recipientEmail: source.recipientEmail,
    recipientName: source.recipientName,
    recipientPostal: source.recipientPostal,
    ...recipientAddress,
    ...reconcileShippingExpense(source, orders),
  };
}

export function stageShippoExpenseEnrichment(
  expense,
  transaction = {},
  shipment = {},
  shippoOrder = {},
  orders = [],
  contextLoaded = true,
) {
  if (!expense || !contextLoaded) return null;
  return { target: expense, enriched: enrichShippoExpense(expense, transaction, shipment, shippoOrder, orders) };
}

export function applyShippoExpenseEnrichments(staged = []) {
  staged.forEach(entry => {
    if (!entry?.target || !entry?.enriched) return;
    [
      'shippingOrderNumber',
      'shippingSuggestedOrderNumber',
      'shippingCandidateOrderNumbers',
      'shippingMatchMethod',
      'shippingMatchTier',
      'shippingMatchStatus',
    ].forEach(key => delete entry.target[key]);
    Object.assign(entry.target, entry.enriched);
  });
}

const SHIPPING_LINK_KEYS = [
  'shippingOrderNumber',
  'shippingSuggestedOrderNumber',
  'shippingCandidateOrderNumbers',
  'shippingMatchMethod',
  'shippingMatchTier',
  'shippingMatchStatus',
];

/**
 * Write a link and persist it, rolling every field back if the save fails.
 *
 * `method` defaults to 'manual' because that is what every existing caller
 * means. The automatic path passes 'recipient-auto' instead, so a link the app
 * made on its own stays distinguishable from one a person made — worth knowing
 * later when a payout looks wrong and the question is who decided this.
 */
/**
 * Point one postage expense at one order, in memory.
 *
 * Split out so the two callers cannot drift: the worklist's Link button saves
 * each link on its own and needs the rollback below, while the importer applies
 * a batch of them and is followed by a single saveTaxCenter() covering
 * everything it wrote. Same five fields either way — a link that set them
 * slightly differently depending on who made it would be a bug nobody found
 * until the shipping P&L disagreed with the worklist.
 */
export function writeShippingLink(expense, orderNumber, method = 'manual') {
  expense.shippingOrderNumber = normalizeShippingOrderNumber(orderNumber);
  expense.shippingMatchMethod = method;
  expense.shippingMatchStatus = 'matched';
  delete expense.shippingSuggestedOrderNumber;
  delete expense.shippingCandidateOrderNumbers;
  return expense;
}

export async function persistManualShippingLink(expense, orderNumber, persist, { method = 'manual' } = {}) {
  const prior = new Map(SHIPPING_LINK_KEYS.map(key => [
    key,
    { present: Object.prototype.hasOwnProperty.call(expense, key), value: expense[key] },
  ]));
  writeShippingLink(expense, orderNumber, method);
  try {
    return await persist();
  } catch (error) {
    SHIPPING_LINK_KEYS.forEach(key => {
      const snapshot = prior.get(key);
      if (snapshot.present) expense[key] = snapshot.value;
      else delete expense[key];
    });
    throw error;
  }
}

/**
 * The postage that can be linked to its order without asking.
 *
 * Deliberately a batch function rather than a per-expense one, because the
 * safety rule that matters cannot be seen from inside a single expense: if two
 * labels both point at the same order, one of them is wrong, and there is no
 * way to tell which. Whichever way you guess, a real parcel ends up costed
 * against a sale it was not for. So neither is linked and both go to the
 * publisher — the same rule autoMatchPostage() enforces in postage-matching.js
 * for counter receipts, arrived at there for the same reason.
 *
 * The other guard is the tier. Only an exact recipient email, or an exact name
 * AND postal code together, are acted on. A fuzzy surname within a fortnight is
 * a good prompt for a human and a bad basis for moving money on its own; it
 * stays a suggestion.
 *
 * Returns the intended links rather than performing them, so the caller decides
 * how to persist and this stays testable without a ledger.
 */
export function autoLinkConfidentShippingMatches(expenses = [], orders = []) {
  const known = new Set(
    (Array.isArray(orders) ? orders : [])
      .map(order => normalizeShippingOrderNumber(order?.num))
      .filter(Boolean),
  );

  const proposals = [];
  (Array.isArray(expenses) ? expenses : []).forEach(expense => {
    if (!expense || expense.shippingMatchStatus !== 'suggested') return;
    if (!CONFIDENT_TIERS.has(expense.shippingMatchTier)) return;
    const orderNumber = normalizeShippingOrderNumber(expense.shippingSuggestedOrderNumber);
    // An order that is no longer in the ledger — deleted, voided, renumbered —
    // is not something to link to just because a stale suggestion names it.
    if (!orderNumber || !known.has(orderNumber)) return;
    proposals.push({ expense, orderNumber, tier: expense.shippingMatchTier });
  });

  const wanted = new Map();
  proposals.forEach(({ orderNumber }) => {
    wanted.set(orderNumber, (wanted.get(orderNumber) || 0) + 1);
  });

  return proposals.filter(({ orderNumber }) => wanted.get(orderNumber) === 1);
}

export function linkedShippingSummary(order = {}, expenses = [], orderRateToBase = 1) {
  const orderNumber = normalizeShippingOrderNumber(order.num || order.orderNum);

  let linkedCount = 0;
  let hasMissingFx = false;
  let postageBaseAccumulator = 0;

  if (orderNumber) {
    for (const expense of expenses) {
      if (!expense || expense.voided || expense.deleted) continue;
      if (expense.shippingMatchStatus === 'matched' && normalizeShippingOrderNumber(expense.shippingOrderNumber) === orderNumber) {
        linkedCount++;
        if (expense.baseAmount == null || expense.fxMissing) {
          hasMissingFx = true;
        } else if (!hasMissingFx) {
          postageBaseAccumulator = roundCents(postageBaseAccumulator + roundCents(Number(expense.baseAmount) || 0));
        }
      }
    }
  }

  const customerPaid = roundCents(Number(order.shippingPaid) || 0);
  const rate = Number(orderRateToBase);
  const customerBase = Number.isFinite(rate) && rate > 0 ? roundCents(customerPaid * rate) : null;

  if (linkedCount === 0) return { customerPaid, customerBase, postageBase: null, marginBase: null, linkedCount: 0 };
  if (hasMissingFx) {
    return { customerPaid, customerBase, postageBase: null, marginBase: null, linkedCount };
  }

  const postageBase = postageBaseAccumulator;
  return {
    customerPaid,
    customerBase,
    postageBase,
    marginBase: customerBase == null ? null : roundCents(customerBase - postageBase),
    linkedCount,
  };
}
