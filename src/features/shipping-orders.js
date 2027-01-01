// The few questions about shipping that other screens ask while they draw: which orders exist, which labels are waiting, what
// an order's postage line says. Kept apart from ./shipping.js so those screens don't pull the whole Shipping tab in.
import { states } from '../core/store.js';
import { orders } from './website-orders.js';
import {
  normalizeShippingOrderNumber, linkedShippingSummary, isUnresolvedShippoPostage, needsAmountAttention,
} from '../lib/shipping-reconciliation.js';
import { escapeHtml } from '../lib/html.js';
import { fmtD, fmt, cadEquivalentForSale } from '../lib/money.js';
import { isWebsiteFulfilled } from '../lib/website-link.js';
import { websiteShipmentNote } from './website-link.js';
import { isPostageExpense } from '../lib/postage-matching.js';
import { today } from '../lib/calendar-day.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { saveState } from '../core/book-saves.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { renderHist } from './history-page.js';

function getShippingReconciliationOrders() {
  const byNumber = new Map();
  Object.values(states).forEach(state => (state?.hist || []).forEach(history => {
    const number = normalizeShippingOrderNumber(history.num);
    if (!number || history.chan !== 'Website' || history.voided) return;
    // An order filed under several books keeps its address (and its shipping
    // money) on one row; never let a bare sibling row stand for the order.
    const held = byNumber.get(number);
    if (held && String(held.shipAddr1 || held.shipName || '').trim() && !String(history.shipAddr1 || history.shipName || '').trim()) return;
    byNumber.set(number, history);
  }));
  (orders || []).forEach(order => {
    const number = normalizeShippingOrderNumber(order.orderNum || order.num);
    if (number && !byNumber.has(number)) byNumber.set(number, { ...order, num: number });
  });
  return Array.from(byNumber.values());
}

function deliveryPhrase(order) {
  if (order?.deliveredDate) return `Delivered ${escapeHtml(fmtD(order.deliveredDate) || order.deliveredDate)}`;
  if (order?.deliveryState === 'pickup') return '<strong>Waiting at a post office</strong>';
  if (order?.deliveryState === 'returning') return '<strong>Coming back to you</strong>';
  if (order?.deliveryState === 'stuck') return '<strong>No tracking update for a week</strong>';
  return '';
}

// Every kind of postage that can be linked to an order — Shippo, Canada Post,
// counter receipts / carrier emails ('postage:'), and Chit Chats — matches
// what the shipping worklist and monthly report count.
function linkablePostageExpenses() {
  return (TAX_CENTER.businessExpenses || []).filter(expense => /^(shippo:|canadapost:|postage[:-]|chitchats:)/.test(String(expense?.ref || '')));
}

// A table passes the list it built once for all its rows: filtering every
// business expense again for each website sale made a long Order History
// cost (rows × expenses) regex tests per render.
function renderOrderShippingSummary(order, expenses = linkablePostageExpenses()) {
  const summary = linkedShippingSummary(order, expenses, 1);
  const customerPaidVal = summary.customerPaid ?? Number(order.shippingPaid || order.shipping_total || 0);
  const parts = [];
  if (customerPaidVal > 0) {
    parts.push(`Shipping paid ${fmt(customerPaidVal, 'CAD')}`);
  }
  // A website order is packed on the website unless postage was bought here.
  const packedOnWebsite = isWebsiteFulfilled(order) && !summary.linkedCount;
  if (summary.postageBase == null && !order.shipped && !packedOnWebsite) {
    parts.push(summary.linkedCount ? 'Postage linked' : 'Postage not linked');
  }
  const web = websiteShipmentNote(order);
  if (web) {
    const glyph = { positive: '✓', critical: '✕', active: '●', neutral: '◌' }[web.tone] || '●';
    parts.push(`<span class="wl-ship"><span aria-hidden="true">${glyph}</span> ${escapeHtml(web.text)}</span>${web.next ? `<span class="wl-ship-next">${escapeHtml(web.next)}</span>` : ''}`);
  }
  // What the parcel-following watch last heard, in words, so a waiting or
  // returning parcel is visible on the order itself, not only in a passing card.
  const delivery = deliveryPhrase(order);
  if (delivery) parts.push(delivery);
  if (order.returnTrackingNumber) parts.push(`Return label ${escapeHtml(order.returnTrackingNumber)}`);
  const declId = order.declarationId || order.zonosDeclarationId || '';
  if (declId) {
    parts.push(`<span class="zonos-decl-tag" style="font-family:var(--os-font);font-size:12.5px;color:var(--os-text-good);background:rgba(46,125,50,0.08);padding:2px 6px;border-radius:var(--os-r-field);border:1px solid rgba(46,125,50,0.2);display:inline-flex;align-items:center;gap:4px;">Decl ID: <strong>${escapeHtml(declId)}</strong> <button type="button" data-action="ship.copyDeclaration" data-declaration="${escapeHtml(declId)}" style="background:none;border:none;cursor:pointer;padding:0 2px;font-size:12.5px;" title="Copy Declaration ID">📋</button></span>`);
  }
  return parts.length ? `<span class="subtext-mute">${parts.join(' · ')}</span>` : '';
}

function setOrderShipped(bookId, h, on) {
  if (on) {
    h.shipped = true;
    h.shippedDate = today();
  } else {
    delete h.shipped;
    delete h.shippedDate;
  }
  const saved = saveState(bookId);
  renderHist();
  return saved;
}

function shippingPurchaseRowPayload(book, nativeCur, h) {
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

/**
 * The Tax Centre's line about labels waiting for review. The review itself
 * happens in the Review inbox; this only says how many are waiting there.
 */
function renderShippingReconciliationWorklist() {
  const summary = $('shipping-review-summary');
  if (!summary || isAuthor()) return;
  const entries = labelReviewEntries();
  if (!entries.length) {
    summary.textContent = 'No labels are waiting for review.';
    return;
  }
  const amounts = entries.filter(e => e.needsAmount).length;
  const orders = entries.filter(e => e.needsOrder).length;
  const parts = [];
  if (amounts) parts.push(`${amounts} need${amounts === 1 ? 's' : ''} an amount`);
  if (orders) parts.push(`${orders} need${orders === 1 ? 's' : ''} an order link`);
  summary.textContent = `${entries.length} label${entries.length === 1 ? '' : 's'} waiting for review: ${parts.join(', ')}.`;
}

/**
 * Every label that still needs a person, and what it needs — for the review
 * inbox. Uses the same two tests as the Tax Centre worklist (needs an order,
 * needs an amount), so the inbox and the worklist always list the same labels.
 */
function labelReviewEntries() {
  const entries = [];
  (TAX_CENTER.businessExpenses || []).forEach(expense => {
    const needsAmount = needsAmountAttention(expense);
    const needsOrder = isUnresolvedShippoPostage(expense);
    if (!needsAmount && !needsOrder) return;
    entries.push({
      expense,
      needsAmount,
      needsOrder,
      suggestedOrder: normalizeShippingOrderNumber(expense.shippingSuggestedOrderNumber),
    });
  });
  return entries;
}

/** The orders a label can be linked to, as `{ number, name }`. */
function postageOrderChoices() {
  return getShippingReconciliationOrders()
    .map(order => ({
      number: normalizeShippingOrderNumber(order.num || order.orderNum),
      name: `${order.shipName || order.customer || 'Customer'}${order.webOrderId ? ' · Website order' : ''}`,
    }))
    .filter(choice => choice.number);
}

/** Of these order numbers, the ones with a shipping label matched to them. */
function ordersWithLabels(nums = []) {
  const wanted = new Set(nums.filter(Boolean));
  if (!wanted.size) return [];
  const expenses = postageExpenses();
  return [...wanted].filter(num => linkedShippingSummary({ num }, expenses, 1).linkedCount > 0);
}

/**
 * Whether an expense is parcel postage that can be linked to an order. The
 * old Shippo / Canada Post prefixes are kept, and labels filed from counter
 * receipts, carrier emails and Chit Chats count too — the same rule the
 * shipping analysis uses — so a linked label always shows in its order's margin.
 */
function isLinkablePostageExpense(expense) {
  const ref = String(expense?.ref || '');
  return /^(shippo:|canadapost:|postage[:-]|chitchats:)/.test(ref) || isPostageExpense(expense || {});
}

function postageExpenses() {
  return (TAX_CENTER.businessExpenses || []).filter(isLinkablePostageExpense);
}

function getFallbackShippingPhone(preferredPhone) {
  return (preferredPhone || '').toString().trim();
}

// Shipping-ledger rows identify an order by its id, or by its order number
// for older sales saved before ids existed. Returns null when the book or
// order is not loaded.
function findShippingLedgerOrder(bookId, orderIdentifier) {
  const hist = states[bookId]?.hist;
  if (!hist) return null;
  return hist.find(x => x.id === orderIdentifier || x.num === orderIdentifier) || null;
}

export {
  getShippingReconciliationOrders,
  linkablePostageExpenses,
  renderOrderShippingSummary,
  setOrderShipped,
  shippingPurchaseRowPayload,
  renderShippingReconciliationWorklist,
  labelReviewEntries,
  postageOrderChoices,
  ordersWithLabels,
  postageExpenses,
  getFallbackShippingPhone,
  findShippingLedgerOrder,
};
