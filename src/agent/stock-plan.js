// Phase Two · Step 4: Location-and-date stock projections, scenario & option
// comparisons, packing-list invalidation, dated historical fair replays, and
// persistent stock discrepancy/shortage cases.
//
// Pure and DOM-/Firebase-free: reuses inventory.js and money.js directly.
// An unexplained store shelf discrepancy is NEVER inferred to be a sale.

import { deriveOnHandRaw, deriveStockBreakdown } from '../lib/inventory.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';

const MS_DAY = 86400000;
const daysBetween = (a, b) => (Date.parse(a) - Date.parse(b)) / MS_DAY;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * MS_DAY).toISOString().slice(0, 10);
const posInt = (n) => Math.max(0, Math.floor(Number(n) || 0));
const isIsoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(String(v)));
const isFairSale = (h) => /fair|market|festival/i.test(h?.chan || '') || !!h?.event;

function storePositions(stores = [], ledger = [], today) {
  const byId = new Map();
  for (const st of stores) {
    if (!st || st.id == null) continue;
    const shelf = posInt(st.sent) - posInt(st.sold) - posInt(st.returned);
    byId.set(String(st.id), {
      id: st.id,
      name: String(st.name || st.id),
      shelf,
      ledgerShelf: 0,
      lastActivity: null,
      discrepancy: 0,
      quiet: false,
      inferredSale: false,
      sources: [],
    });
  }
  for (const e of ledger || []) {
    if (!e || e.voided) continue;
    if (isIsoDay(today) && isIsoDay(e.date) && e.date > today) continue;
    const st = byId.get(String(e.storeId));
    if (!st || !['Shipment', 'Return', 'Sale'].includes(e.type)) continue;
    st.ledgerShelf += (e.type === 'Shipment' ? 1 : -1) * posInt(e.qty);
    st.sources.push({ kind: 'ledger', id: e.id ?? e.sheetsId ?? e.date, type: e.type, qty: posInt(e.qty), date: e.date || '' });
    if (isIsoDay(e.date) && (!st.lastActivity || e.date > st.lastActivity)) st.lastActivity = e.date;
  }
  return [...byId.values()].map((st) => {
    const discrepancy = st.shelf - st.ledgerShelf;
    const quiet = discrepancy === 0 && st.shelf > 0 && !!st.lastActivity && daysBetween(today, st.lastActivity) >= 60;
    return {
      ...st,
      discrepancy,
      // Hard invariant: an unexplained shelf shortage never becomes a sale.
      inferredSale: false,
      quiet,
      retrievable: discrepancy === 0 && quiet ? st.shelf : 0,
    };
  });
}

function dedupeCommitments({ orders = [], allocations = [], fairs = [], hist = [], today }) {
  // Orders already recorded in non-voided history have already reduced stock;
  // counting them again would double-count the commitment.
  const recordedKeys = new Set();
  for (const h of hist || []) {
    if (!h || h.voided) continue;
    if (h.num) recordedKeys.add(String(h.num).trim().toLowerCase());
    if (h.sheetsId) recordedKeys.add(String(h.sheetsId).trim().toLowerCase());
  }
  const seen = new Set();
  const sources = [];
  let total = 0;

  const take = (kind, row, qty, date = '') => {
    const n = posInt(qty);
    if (!n) return;
    const key = `${kind}:${String(row.id ?? row.num ?? date).trim().toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    total += n;
    sources.push({ kind, id: row.id ?? row.num ?? key, qty: n, date });
  };

  for (const o of orders || []) {
    if (!o || o.voided || o.shipped || o.alreadyDeducted) continue;
    const numKey = String(o.num || '').trim().toLowerCase();
    const sidKey = String(o.sheetsId || '').trim().toLowerCase();
    if ((numKey && recordedKeys.has(numKey)) || (sidKey && recordedKeys.has(sidKey))) continue;
    take('order', o, o.qty, o.date || today);
  }
  for (const a of allocations || []) {
    if (!a || a.alreadyDeducted || a.released) continue;
    take('allocation', a, a.qty, a.date || today);
  }
  for (const f of fairs || []) {
    if (!f || f.cancelled) continue;
    if (isIsoDay(f.date) && f.date < today) continue;
    take('fair', f, f.target ?? f.qty, f.date || '');
  }
  return { total, sources };
}

function landedCostByCurrency(qty, { unitCost = 0, unitCurrency = 'CAD', freightCost = 0, freightCurrency = '', dutyCost = 0, dutyCurrency = '' } = {}) {
  const out = {};
  const add = (cur, amt) => {
    const n = roundCents(Number(amt) || 0);
    if (n <= 0) return;
    const code = normalizeCurrencyCode(cur, 'CAD');
    out[code] = roundCents((out[code] || 0) + n);
  };
  if (qty > 0) {
    add(unitCurrency, qty * (Number(unitCost) || 0));
    add(freightCurrency || unitCurrency, freightCost);
    add(dutyCurrency || unitCurrency, dutyCost);
  }
  return out;
}

/**
 * Computes a complete, source-linked stock and reprint projection for one title
 * as of `today` (ignoring any records dated after `today`, so historical fair
 * replays never leak future knowledge).
 */
export function buildStockProjection(book, state, today, plan = {}) {
  if (!state) return { unavailable: true };
  const bookCur = getBookCurrencyCode(book);

  // Filter strictly to records available on or before `today`
  const visibleHist = (state.hist || []).filter((h) => h && (!isIsoDay(h.date) || h.date <= today));
  const datedState = { ...state, hist: visibleHist };
  const { publisherOnHand, authorHeld } = deriveStockBreakdown(datedState, book);
  const rawNegative = deriveOnHandRaw(datedState, book) < 0;

  const { ordinarySales, fairSales } = recentSales(today, visibleHist);
  const sumQty = (rows) => rows.reduce((n, h) => n + posInt(h.qty), 0);
  const volume = [30, 60, 90].map((w) => sumQty(ordinarySales.filter((h) => daysBetween(today, h.date) < w)));
  const fairCopies = sumQty(fairSales);

  const sparse = ordinarySales.length < 3 || !ordinarySales.some((h) => daysBetween(today, h.date) >= 30);
  const baselineRate = sparse ? null : Math.max(0, volume[0] / 30, volume[1] / 60, volume[2] / 90);
  const lowRate = sparse ? (volume[2] / 90) * 0.5 : Math.min(volume[0] / 30, volume[1] / 60, volume[2] / 90);
  const highRate = sparse ? Math.max(0.1, (volume[2] / 90) * 2) : Math.max(volume[0] / 30, volume[1] / 60, volume[2] / 90) * 1.25;

  const buffer = posInt(plan.buffer);
  const leadDays = posInt(plan.leadDays ?? plan.lead) || 30;
  const minimumRun = posInt(plan.minimumRun ?? plan.minimum);
  const horizon = isIsoDay(plan.deadline) ? Math.max(0, daysBetween(plan.deadline, today)) : leadDays;

  const fairs = Array.isArray(plan.fairs) && plan.fairs.length
    ? plan.fairs
    : (posInt(plan.target) ? [{ id: 'fair-plan', qty: posInt(plan.target), date: plan.deadline || today }] : []);
  const commitments = dedupeCommitments({
    orders: plan.orders || [],
    allocations: plan.allocations || [],
    fairs,
    hist: visibleHist,
    today,
  });
  // Unrecorded ad-hoc reserved copies passed directly by the planner form.
  const reserved = posInt(plan.reserved);
  const totalCommitments = commitments.total + reserved;

  // Incoming copies MUST be confirmed with an arrival date; never available to pack today.
  const confirmedArrivals = (Array.isArray(plan.incomingList) ? plan.incomingList : (posInt(plan.incoming) && isIsoDay(plan.arrival) ? [{ id: 'incoming-1', qty: posInt(plan.incoming), arrivalDate: plan.arrival, confirmed: true }] : []))
    .filter((a) => a && a.confirmed !== false && isIsoDay(a.arrivalDate) && a.arrivalDate >= today);
  const arrivingInHorizon = confirmedArrivals
    .filter((a) => a.arrivalDate <= addDays(today, horizon))
    .reduce((n, a) => n + posInt(a.qty), 0);
  const nextArrival = confirmedArrivals.slice().sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate))[0] || null;

  const stores = storePositions(state.stores || [], state.ledger || [], today);
  const retrievableCopies = stores.reduce((n, st) => n + st.retrievable, 0);
  const hasShelfDiscrepancy = stores.some((st) => st.discrepancy !== 0);

  // Copies physically available to pack TODAY (excludes author held & future arrivals).
  const availableToPackToday = Math.max(0, publisherOnHand - buffer - reserved - dedupeCommitments({ orders: plan.orders || [], allocations: plan.allocations || [], fairs: [], hist: visibleHist, today }).total);
  const fairTarget = fairs.reduce((n, f) => n + (f && !f.cancelled ? posInt(f.target ?? f.qty) : 0), 0);
  const packedNow = Math.min(fairTarget || totalCommitments, availableToPackToday);

  const seasonMult = Number(plan.season) > 0 ? Number(plan.season) : 1.25;
  const eventExtra = posInt(plan.eventExtraDemand);
  const makeScenario = (name, dailyRate, extraDemand = 0) => {
    const demand = dailyRate == null ? null : Math.ceil(dailyRate * horizon) + extraDemand;
    const beforeArrival = nextArrival && dailyRate != null ? Math.ceil(dailyRate * Math.max(0, daysBetween(nextArrival.arrivalDate, today))) : 0;
    const needed = totalCommitments + buffer + Math.max(beforeArrival, (demand ?? 0) - arrivingInHorizon);
    const shortage = Math.max(0, needed - publisherOnHand);
    const suggestedQty = shortage > 0 ? Math.max(shortage, minimumRun) : 0;
    const runway = dailyRate && dailyRate > 0 ? Math.floor(Math.max(0, publisherOnHand - buffer) / dailyRate) : null;
    return {
      name,
      dailyRate: dailyRate == null ? null : Math.round(dailyRate * 1000) / 1000,
      projectedDemand: demand,
      shortage,
      suggestedQty,
      likelyDepletionDate: runway !== null && runway < 3650 ? addDays(today, runway) : null,
      landedCostByCurrency: landedCostByCurrency(suggestedQty, {
        unitCost: plan.unitCost ?? plan.unit,
        unitCurrency: plan.unitCurrency || bookCur,
        freightCost: plan.freightCost || 0,
        freightCurrency: plan.freightCurrency || bookCur,
        dutyCost: plan.dutyCost || 0,
        dutyCurrency: plan.dutyCurrency || bookCur,
      }),
    };
  };

  const typical = makeScenario('typical', baselineRate, 0);
  const seasonal = makeScenario('seasonal', baselineRate == null ? null : baselineRate * seasonMult, 0);
  const event = makeScenario('event', baselineRate == null ? null : baselineRate * seasonMult, eventExtra);

  const demandRange = sparse
    ? {
        low: Math.floor(lowRate * horizon),
        high: Math.ceil(highRate * horizon),
      }
    : {
        low: Math.floor(lowRate * horizon),
        high: Math.ceil(highRate * horizon),
      };

  const uncertaintyQuestions = [];
  if (sparse) {
    uncertaintyQuestions.push('Fewer than 3 ordinary sales across 30+ days — confirm expected monthly demand or comparable title sales.');
  }
  if (hasShelfDiscrepancy) {
    uncertaintyQuestions.push('At least one store shelf count differs from the ledger — complete a physical count before treating missing copies as sold.');
  }
  if (!plan.unitCost && !plan.unit && typical.suggestedQty > 0) {
    uncertaintyQuestions.push('Add a unit print cost (and freight/duty if applicable) to estimate landed reprint cost.');
  }

  const lastOrderDate = isIsoDay(plan.deadline) && leadDays > 0 ? addDays(plan.deadline, -leadDays) : null;
  const optionShortage = Math.max(typical.shortage, Math.max(0, fairTarget - availableToPackToday));
  const { options, sources } = optionsAndSources({ book, today, publisherOnHand, authorHeld, ordinarySales, fairSales, minimumRun, commitments, confirmedArrivals, stores, retrievableCopies, fairTarget, packedNow, typical, lastOrderDate, optionShortage });

  const projection = {
    bookId: book?.id || '',
    currency: bookCur,
    asOf: today,
    locations: {
      publisher: { onHand: publisherOnHand, availableToPackToday, buffer, authorHeld },
      stores,
      incoming: {
        confirmedArrivingInHorizon: arrivingInHorizon,
        nextArrivalDate: nextArrival?.arrivalDate || null,
        items: confirmedArrivals,
      },
    },
    volume,
    fairCopies,
    commitmentsTotal: totalCommitments,
    availableToPackToday,
    packedNow,
    fairTarget,
    conflict: rawNegative || totalCommitments > publisherOnHand || hasShelfDiscrepancy,
    uncertain: sparse,
    demandRange,
    uncertaintyQuestions,
    lastOrderDate,
    minimumRun,
    scenarios: { typical, seasonal, event },
    options,
    sources,
  };
  projection.packingFingerprint = packingFingerprint(projection);
  return projection;
}

/** The last 90 days' sales, at fairs and everywhere else. */
function recentSales(today, visibleHist) {
  const ordinarySales = visibleHist.filter(
    (h) =>
      !h.voided &&
      !h.gratuity &&
      h.chan !== 'Gratuity' &&
      !h.consignmentLink &&
      !h.artistPending &&
      !isFairSale(h) &&
      isIsoDay(h.date) &&
      daysBetween(today, h.date) >= 0 &&
      daysBetween(today, h.date) < 90,
  );
  const fairSales = visibleHist.filter(
    (h) =>
      !h.voided &&
      !h.gratuity &&
      h.chan !== 'Gratuity' &&
      !h.consignmentLink &&
      !h.artistPending &&
      isFairSale(h) &&
      isIsoDay(h.date) &&
      daysBetween(today, h.date) >= 0 &&
      daysBetween(today, h.date) < 90,
  );
  return { ordinarySales, fairSales };
}

/** What could be done, and where each figure came from. */
function optionsAndSources({ book, today, publisherOnHand, authorHeld, ordinarySales, fairSales, minimumRun, commitments, confirmedArrivals, stores, retrievableCopies, fairTarget, packedNow, typical, lastOrderDate, optionShortage }) {
  const options = {
    reducePack: {
      packQty: packedNow,
      shortfall: Math.max(0, fairTarget - packedNow),
      note: 'Packs only copies verified available today without touching author copies or buffers.',
    },
    retrieveCopies: {
      retrievableCopies,
      stores: stores.filter((s) => s.retrievable > 0).map((s) => ({ id: s.id, name: s.name, qty: s.retrievable })),
      remainingShortfall: Math.max(0, optionShortage - retrievableCopies),
      note: 'Quiet stores whose shelf count matches the ledger. Discrepant stores are excluded.',
    },
    orderReprint: {
      suggestedQty: typical.suggestedQty,
      minimumRun,
      landedCostByCurrency: typical.landedCostByCurrency,
      lastOrderDate,
      note: lastOrderDate && lastOrderDate < today ? 'Past the last practical order date for this deadline.' : 'Covers projected demand, commitments, and buffer.',
    },
  };

  const sources = {
    publisherOnHand: [{ kind: 'inventory', id: book?.id || '', qty: publisherOnHand, date: today }],
    authorHeld: [{ kind: 'authorStock', id: book?.id || '', qty: authorHeld, date: today }],
    ordinarySales: ordinarySales.map((h) => ({ kind: 'sale', id: h.sheetsId || h.id || h.num || h.date, qty: posInt(h.qty), date: h.date })),
    fairSales: fairSales.map((h) => ({ kind: 'fair-sale', id: h.sheetsId || h.id || h.num || h.date, qty: posInt(h.qty), date: h.date })),
    commitments: commitments.sources,
    incoming: confirmedArrivals.map((a) => ({ kind: 'incoming', id: a.id, qty: posInt(a.qty), date: a.arrivalDate })),
    stores: stores.flatMap((s) => s.sources),
  };
  return { options, sources };
}

/** Deterministic fingerprint used to detect stale packing lists after any sale or commitment change. */
export function packingFingerprint(projection) {
  if (!projection || projection.unavailable) return '';
  return JSON.stringify({
    bookId: projection.bookId,
    onHand: projection.locations?.publisher?.onHand,
    available: projection.availableToPackToday,
    packed: projection.packedNow,
    target: projection.fairTarget,
    commitments: projection.commitmentsTotal,
    conflict: projection.conflict,
  });
}

/** True only if a saved packing list still matches the live stock projection. */
export function isPackingListValid(savedPackingList, liveProjection) {
  if (!savedPackingList?.fingerprint || !liveProjection || liveProjection.unavailable) {
    return { valid: false, reason: 'Live stock projection is unavailable. Refresh before packing.' };
  }
  if (savedPackingList.fingerprint !== liveProjection.packingFingerprint) {
    return { valid: false, reason: 'Stock or commitments changed since this packing list was built. Rebuild before packing.' };
  }
  if (savedPackingList.qty > liveProjection.availableToPackToday) {
    return { valid: false, reason: `Only ${liveProjection.availableToPackToday} copies are available to pack today.` };
  }
  return { valid: true, reason: '' };
}

/**
 * Replays earlier fairs using ONLY records available on each fair's `decisionDate`,
 * comparing the new projection's shortage warnings against the legacy `book.threshold`.
 */
export function replayPastFairs(book, state, fairs = []) {
  const results = [];
  let projMissed = 0;
  let projFalse = 0;
  let legacyMissed = 0;
  let legacyFalse = 0;
  const projLeadDays = [];
  const legacyLeadDays = [];

  for (const fair of fairs) {
    const decisionDate = fair.decisionDate;
    const eventDate = fair.eventDate;
    const actualShortage = posInt(fair.actualSold) > posInt(fair.stockOnHandForFair);
    const leadDays = isIsoDay(eventDate) && isIsoDay(decisionDate) ? Math.max(0, daysBetween(eventDate, decisionDate)) : 0;

    const proj = buildStockProjection(book, state, decisionDate, {
      target: fair.target ?? fair.actualSold,
      deadline: eventDate,
      buffer: fair.buffer || 0,
      leadDays: fair.leadDays || leadDays,
      incoming: fair.incoming || 0,
      arrival: fair.arrival || '',
    });
    const projWarned = !!(proj.scenarios?.typical?.shortage > 0 || proj.availableToPackToday < posInt(fair.target));
    const legacyWarned = (proj.locations?.publisher?.onHand ?? 0) <= posInt(book?.threshold ?? 10);

    if (actualShortage && !projWarned) projMissed++;
    if (!actualShortage && projWarned) projFalse++;
    if (actualShortage && projWarned) projLeadDays.push(leadDays);

    if (actualShortage && !legacyWarned) legacyMissed++;
    if (!actualShortage && legacyWarned) legacyFalse++;
    if (actualShortage && legacyWarned) legacyLeadDays.push(leadDays);

    results.push({
      fairId: fair.id || fair.name,
      decisionDate,
      eventDate,
      actualShortage,
      projWarned,
      legacyWarned,
    });
  }
  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
  return {
    results,
    projection: { missedShortages: projMissed, falseWarnings: projFalse, avgAdvanceWarningDays: avg(projLeadDays) },
    legacyThreshold: { missedShortages: legacyMissed, falseWarnings: legacyFalse, avgAdvanceWarningDays: avg(legacyLeadDays) },
  };
}

/**
 * Maintains one persistent open stock case per book/issue:
 *   - Keeps the SAME `caseId` open when a pickup is promised or delivery slips.
 *   - Closes only once physical shelf counts match the ledger AND current
 *     commitments fit inside verified stock.
 */
export function updateStockCase(existingCase, projection, event = {}) {
  const nowIso = event.at || new Date().toISOString();
  const base = existingCase && existingCase.caseId
    ? { ...existingCase, history: [...(existingCase.history || [])] }
    : {
        caseId: `case-${projection.bookId}-${nowIso.slice(0, 10)}`,
        bookId: projection.bookId,
        status: 'open',
        openedAt: nowIso,
        closedAt: null,
        history: [],
      };

  const hasDiscrepancy = (projection.locations?.stores || []).some((s) => s.discrepancy !== 0);
  const shortage = projection.scenarios?.typical?.shortage || 0;
  const agreed = !hasDiscrepancy && shortage === 0 && !projection.conflict;

  if (event.type === 'pickup_promised') {
    base.status = 'pickup_promised';
    base.history.push({ type: 'pickup_promised', note: event.note || 'Store pickup promised', at: nowIso });
    return base;
  }
  if (event.type === 'delivery_slipped') {
    base.status = 'delivery_slipped';
    base.history.push({ type: 'delivery_slipped', note: event.note || 'Printer delivery slipped', newArrival: event.newArrival || '', at: nowIso });
    return base;
  }
  if (agreed && event.physicalCountVerified === true) {
    base.status = 'closed';
    base.closedAt = nowIso;
    base.history.push({ type: 'closed', note: 'Physical count and current commitments agree.', at: nowIso });
    return base;
  }
  if (base.status === 'closed' && !agreed) {
    base.status = 'open';
    base.closedAt = null;
    base.history.push({ type: 'reopened', note: 'New discrepancy or shortage detected.', at: nowIso });
  }
  return base;
}
