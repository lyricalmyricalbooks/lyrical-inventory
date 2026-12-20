// Pure recovery & duplicate-prevention helpers for interrupted Shippo label
// purchases. Never touches the network or DOM.

import { normalizeShippingOrderNumber } from '../shipping-reconciliation.js';

const AMBIGUOUS_HTTP_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504]);

/**
 * Returns the blocking pending Shippo purchase if one must be checked before
 * attempting another purchase for `orderNumber`.
 *
 * Blocks when:
 *   - The pending purchase matches the same normalized order number; or
 *   - Either the pending purchase or the new attempt has no identifiable order
 *     number (cannot prove they are different parcels); or
 *   - The pending purchase has no `objectId` yet (the POST timed out before
 *     Shippo returned a transaction ID, so the outcome is unknown).
 */
export function pendingShippoBlock(pendingTx, orderNumber = '') {
  if (!pendingTx || typeof pendingTx !== 'object') return null;
  if (pendingTx.status === 'resolved' || pendingTx.status === 'failed' || pendingTx.status === 'cleared') {
    return null;
  }
  const pendingOrder = normalizeShippingOrderNumber(pendingTx.orderNumber || '');
  const nextOrder = normalizeShippingOrderNumber(orderNumber || '');
  if (!pendingTx.objectId || !pendingOrder || !nextOrder || pendingOrder === nextOrder) {
    return pendingTx;
  }
  return null;
}

/**
 * True when an error from a Shippo purchase request leaves it unknown whether
 * Shippo charged the account and created a label (timeout, abort, dropped
 * connection, or gateway/server error). Definite 4xx rejections return false.
 */
export function isAmbiguousShippoError(err) {
  if (!err) return true;
  if (err.definite === true) return false;
  const status = Number(err.status ?? err.httpStatus);
  if (Number.isFinite(status) && status >= 400 && status < 500 && !AMBIGUOUS_HTTP_STATUS.has(status)) {
    return false;
  }
  if (Number.isFinite(status) && AMBIGUOUS_HTTP_STATUS.has(status)) {
    return true;
  }
  const name = String(err.name || '');
  const msg = String(err.message || err || '');
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'TypeError') return true;
  return /timed?\s*out|timeout|network|failed to fetch|load failed|connection|aborted|ECONNRESET|socket|still processing/i.test(msg);
}

/**
 * Finds the Shippo transaction corresponding to a pending purchase record.
 * Matches by exact `object_id` first, then by `rate` (when the original POST
 * timed out before returning `object_id`).
 */
export function findMatchingShippoTransaction(transactions, pendingTx) {
  if (!Array.isArray(transactions) || !pendingTx || typeof pendingTx !== 'object') return null;
  const wantedId = String(pendingTx.objectId || '').trim();
  if (wantedId) {
    const byId = transactions.find(tx => tx && String(tx.object_id || '').trim() === wantedId);
    if (byId) return byId;
  }
  const wantedRate = String(pendingTx.rateId || '').trim();
  if (wantedRate) {
    const byRate = transactions.find(tx => {
      if (!tx) return false;
      const rateRef = typeof tx.rate === 'string' ? tx.rate : tx.rate?.object_id;
      return String(rateRef || '').trim() === wantedRate;
    });
    if (byRate) return byRate;
  }
  return null;
}

/** Plain-language summary explaining what needs checking for a blocked Shippo purchase. */
export function describePendingShippoTx(pendingTx) {
  if (!pendingTx) return '';
  const parts = [];
  if (pendingTx.orderNumber) parts.push(`order ${pendingTx.orderNumber}`);
  if (pendingTx.objectId) parts.push(`transaction ${pendingTx.objectId}`);
  else if (pendingTx.rateId) parts.push(`rate ${pendingTx.rateId}`);
  const target = parts.length ? ` (${parts.join(' · ')})` : '';
  return `Previous Shippo label purchase${target} has an unconfirmed outcome. Check the existing shipment before buying another label.`;
}
