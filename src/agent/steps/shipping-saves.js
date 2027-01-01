// Shipping's steps (shipping.js), through the same functions as its own page.
import { BOOKS, states } from '../../core/store.js';
import { getShippingReconciliationOrders, setOrderShipped } from '../../features/shipping-orders.js';
import {
  applyLedgerAddressCorrections, applySmartShippingRates, autoMatchPostageReceipts, bookShippingRates,
  calculateCanadaPostRatesHandler, dismissPostageExpense, dismissShippingAnalysisOrder, findShippoReceipts,
  hideQueuedOrder, importChitChatsShippingHandler, importShippoShippingFromApi, ledgerOrderAddress,
  markShippingOrderLocalPickup, onInlinePostageChange, onInlineShippingPaidChange, openOrderInShippingForm,
  postageNameMatches, recordRecoveredOrder, recoveredOrderProblem, resolveBookPresetSpecs,
  restoreShippingAnalysisOrder, saveBookParcel, savePostageLink, savePostageTracking, scanAllPostageReceipts,
  setShippoAutoQuote, autoQuoteEnabled, unhideQueuedOrder, unlinkManualPostage, unlinkManualShippingPaid,
  unlinkShippoExpense, unlinkedPostageExpenses, unmarkShippingOrderLocalPickup, verifyOrderAddressRecord,
  verifyShippedTrackingPinsHandler
} from '../../features/shipping.js';
import { isDeliverable, storedVerificationIsCurrent } from '../../lib/address-verification.js';
import { resolveCanadaPostCredentials } from '../../lib/carriers/canadapost.js';
import { findExistingLabel } from '../../lib/carriers/label-duplicate-guard.js';
import { anyAiReady } from '../../lib/claude-chat.js';
import { withAutoLocalPickup } from '../../lib/local-pickup.js';
import { recoveredOrderPrefill } from '../../lib/manual-website-order.js';
import { findPostageByKey, isPostageExpense, isPostageLinked, postageExpenseKey, postageRecipientName, postageScanCandidates, suggestPostageMatches } from '../../lib/postage-matching.js';
import { normalizeShippingOrderNumber } from '../../lib/shipping-reconciliation.js';
import { roundCents } from '../../lib/money.js';
import { keyOf, plural } from './frame.js';
import { TAX_CENTER } from '../../core/tax-book.js';
import { switchTab } from '../../core/navigation.js';

const costs = () => TAX_CENTER.businessExpenses || [];
const shippoKey = () => String(TAX_CENTER.settings?.shippoKey || '').trim();
const receiptOf = (press) => findPostageByKey(costs(), keyOf(press.id));
const carrierOf = (e) => (/^(shippo|canadapost|chitchats)/.exec(String(e.ref || ''))?.[1] || '').replace('shippo', 'Shippo').replace('canadapost', 'Canada Post').replace('chitchats', 'Chit Chats') || e.trackingCarrier || 'Postage';
const orderKey = (h) => String(h.id || h.num);
const orderOf = (id) => { const bookId = String(id).split(':')[1]; return { bookId, key: keyOf(id), h: states[bookId]?.hist?.find((x) => orderKey(x) === keyOf(id)) }; };

/** The order a postage receipt shows was sent, as the form for a missing order would have it. */
function missingOrder(press) {
  const expense = receiptOf(press);
  if (!expense) return { problem: 'That receipt is not there any more.' };
  const known = recoveredOrderPrefill(expense);
  const form = { ...known, orderNumber: press.order || known.orderNumber, bookId: press.bookId, date: press.date || known.date, qty: press.copies, price: press.price, shippingPaid: press.shipping || 0, customer: known.customer || postageRecipientName(expense) };
  return { ...form, problem: recoveredOrderProblem(form) };
}

function facts() {
  const hidden = TAX_CENTER.settings?.shipQueueHidden || {};
  const linked = new Map();
  for (const e of costs()) if (isPostageExpense(e) && isPostageLinked(e)) { const n = normalizeShippingOrderNumber(e.shippingOrderNumber); linked.set(n, roundCents((linked.get(n) || 0) + (Number(e.baseAmount) || Number(e.amount) || 0))); }
  const once = (read) => { let kept; return () => (kept ||= read()); };
  const parcels = once(() => Object.entries(states).flatMap(([bookId, s]) => (BOOKS[bookId] ? s?.hist || [] : []).filter((h) => h && !h.voided && h.num && (h.chan === 'Website' || h.shipAddr1 || h.shipName)).map((h) => {
    const number = normalizeShippingOrderNumber(h.num);
    const check = storedVerificationIsCurrent(h.addrVerify, ledgerOrderAddress(h)) ? h.addrVerify : null;
    return {
      id: `parcel:${bookId}:${orderKey(h)}`, bookId,
      rec: {
        ...h, pickup: !!withAutoLocalPickup(h, linked.has(number))?.localPickup, waitingHidden: !!number && Object.hasOwn(hidden, number), addressCheck: check?.status || '', fixes: check?.corrections || [],
        postage: h.manualPostagePaid ? h.postagePaid : linked.get(number), hidden: [h.shipName, h.customer, h.shipEmail, h.shipCity].filter(Boolean).join(' '),
        get labelled() { return !!findExistingLabel(h.num, { hist: Object.values(states).flatMap((x) => x?.hist || []), expenses: costs() }); },
      },
    };
  })));
  const orders = once(getShippingReconciliationOrders);
  const postage = once(() => costs().filter(isPostageExpense).map((e) => {
    const isLinked = isPostageLinked(e);
    return { id: `postage::${postageExpenseKey(e)}`, bookId: '', rec: { ...e, carrier: carrierOf(e), linked: isLinked, recipientName: postageRecipientName(e), hidden: postageRecipientName(e), get suggested() { return isLinked || e.shippingMatchStatus === 'dismissed' ? [] : suggestPostageMatches(e, orders()).slice(0, 3).map((m) => m.orderNumber); } } };
  }));
  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  return {
    get parcels() { return parcels(); }, get postage() { return postage(); }, get orderNumbers() { return orders().map((o) => normalizeShippingOrderNumber(o.num || o.orderNum)).filter(Boolean); },
    taken: [...linked.keys()], number: normalizeShippingOrderNumber, missingOrder,
    shippo: !!shippoKey(), canadaPost: !!(apiKey && apiSecret) && TAX_CENTER.settings?.cpEnabled !== false, chitChats: !!TAX_CENTER.settings?.ccClientId && TAX_CENTER.settings?.ccEnabled !== false,
    canRead: anyAiReady(TAX_CENTER.settings), autoQuote: autoQuoteEnabled(),
    get toRead() { return postageScanCandidates(unlinkedPostageExpenses()).map(postageExpenseKey); },
    matches: () => postageNameMatches().map(({ expense: e, match }) => ({ key: postageExpenseKey(e), order: match.orderNumber, name: match.orderName || postageRecipientName(e), amount: e.amount, currency: e.currency || 'CAD' })),
    prices: (bookId) => bookShippingRates(states[bookId]),
    parcelOf: (bookId) => resolveBookPresetSpecs(BOOKS[bookId]).specs,
  };
}

const done = (said = '') => ({ ok: true, said });
const NO = (problem = 'It could not be saved. Nothing was changed.') => ({ ok: false, unsure: false, problem });
const kept = (ok) => (ok ? done() : NO());
/** The same switch for each order on the card. */
const each = (on, off) => async (p, _w, { plan }) => {
  for (const id of plan.on) { const o = orderOf(id); await (p.on ? on : off)(o.bookId, o.key, o.h); }
  return done();
};
/** What the field on the shipping page hands over when an amount is typed in it. */
const typedIn = (id, value) => { const { bookId, key } = orderOf(id); return { value: String(value), dataset: { bookId, orderId: key } }; };

const does = {
  mark_shipped: each((b, _k, h) => setOrderShipped(b, h, true), (b, _k, h) => setOrderShipped(b, h, false)),
  local_pickup: each(markShippingOrderLocalPickup, unmarkShippingOrderLocalPickup),
  leave_out_of_figures: each((b, k) => dismissShippingAnalysisOrder(b, k, { asked: true }), restoreShippingAnalysisOrder),
  take_off_ready_list: each((_b, _k, h) => hideQueuedOrder(h.num), (_b, _k, h) => unhideQueuedOrder(h.num)),
  async postage_cost(p) { const { bookId, key } = orderOf(p.id); await (p.clear ? unlinkManualPostage(bookId, key) : onInlinePostageChange(typedIn(p.id, p.amount))); return done(); },
  async customer_paid_shipping(p) { const { bookId, key } = orderOf(p.id); await (p.clear ? unlinkManualShippingPaid(bookId, key) : onInlineShippingPaidChange(typedIn(p.id, p.amount))); return done(); },
  async check_addresses(p, _w, { onStep }) {
    const lines = []; let n = 0; let failed = 0;
    for (const id of p.ids) {
      const { bookId, h } = orderOf(id);
      try {
        const { skipped, result } = await verifyOrderAddressRecord(shippoKey(), h, { save: true, bookId });
        if (skipped) lines.push(`${h.num}: part of the address is missing.`);
        else if (!isDeliverable(result)) lines.push(`${h.num}: Shippo can not find this address.`);
        else if (h.addrVerify?.corrections?.length) lines.push(`${h.num}: right, with a small correction to make.`);
      } catch (e) { console.error('Assistant: an address was not checked', e); failed++; lines.push(`${h.num}: it could not be checked just now.`); }
      onStep?.(`${++n} of ${p.ids.length} checked`);
    }
    if (failed === p.ids.length) return NO('Shippo did not answer. Try again in a moment.');
    return done(lines.join(' ') || (p.ids.length === 1 ? 'The address is right.' : 'Every address is right.'));
  },
  async correct_address(p) { const { bookId, key } = orderOf(p.id); return kept(await applyLedgerAddressCorrections(bookId, key, { asked: true })); },
  async shipping_prices(p) { await applySmartShippingRates(p.region, p.first, p.more, p.bookId); return done(); },
  async parcel_size(p) { await saveBookParcel(p.bookId, p.size); return done(); },
  async prices_by_themselves(p) { setShippoAutoQuote(p.on); return done(); },
  async link_postage(p) { const e = receiptOf(p); return kept(await savePostageLink(e, p.order, { recipientName: postageRecipientName(e), tracking: e.trackingNumber || '' })); },
  async match_postage() { return kept(await autoMatchPostageReceipts({ asked: true })); },
  async unlink_postage(p) { return kept(await unlinkShippoExpense(keyOf(p.id))); },
  async set_postage_aside(p) { return kept(await dismissPostageExpense(keyOf(p.id))); },
  async postage_tracking(p) { return kept(await savePostageTracking(receiptOf(p), p.tracking)); },
  async read_postage_receipts(_p, _w, { plan }) {
    const out = await scanAllPostageReceipts({ asked: true, only: plan.keys });
    if (!out?.read) return NO(out?.failed ? 'The receipts could not be opened.' : 'No name or tracking number could be read on them.');
    return done([`${plural(out.read, 'receipt')} read.`, out.blank && `${out.blank} had nothing readable.`, out.failed && `${out.failed} could not be opened.`].filter(Boolean).join(' '));
  },
  async check_tracking() {
    const out = await verifyShippedTrackingPinsHandler();
    if (!out) return done('No shipped order has a Canada Post tracking number yet.');
    if (out.unchecked === out.total) return NO('Canada Post did not answer. Try again in a moment.');
    return done([`${plural(out.verified, 'parcel')} known to Canada Post.`, out.missing && `Not known: ${out.missingOrders.join(', ')}. That label was probably never bought.`, out.unchecked && `${out.unchecked} could not be checked.`].filter(Boolean).join(' '));
  },
  async fetch_postage(p) {
    if (p.from === 'chitchats') { const out = await importChitChatsShippingHandler(); return !out || out.problem ? NO(out?.problem || 'Chit Chats is being read already.') : done(`${plural(out.count, 'parcel')} checked.${out.practice ? ' Chit Chats is in practice mode, so no cost was added.' : ''}`); }
    if (p.from === 'shippo_receipts') { const out = await findShippoReceipts(); return !out || out.problem ? NO(out?.problem || 'Shippo’s receipts could not be read. Try again in a moment.') : done(out.attached ? `${plural(out.attached, 'receipt')} attached.` : out.waiting ? `${plural(out.waiting, 'label')} still without a receipt from Shippo.` : 'Every label has its receipt.'); }
    const out = await importShippoShippingFromApi({ silent: true });
    return done(out.imported ? `${plural(out.imported, 'label')} added to your costs.` : 'No new labels.');
  },
  async add_missing_order(p) { return done((await recordRecoveredOrder(receiptOf(p), missingOrder(p))) ? '' : 'The order is in. Its postage is not tied to it yet: ask for that next.'); },
  async canada_post_prices(p) {
    switchTab('shipping');
    await openOrderInShippingForm(normalizeShippingOrderNumber(orderOf(p.id).h.num));
    await calculateCanadaPostRatesHandler();
    return done('The prices are in Shipping. Buying is the button beside each one.');
  },
};

export const shippingSaves = { facts, does };
