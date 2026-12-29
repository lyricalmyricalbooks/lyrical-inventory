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

/** One purchase attempt: the same rate bought at another moment is another attempt. */
const attemptKey = (tx) => `${tx.rateId || ''}|${tx.at || ''}`;

/**
 * Every purchase whose outcome is still unknown, oldest first. One order's
 * unfinished label must outlive the next order's purchase, so this is a list;
 * `pendingShippoTx` is the single note older versions of the app saved.
 */
export function pendingShippoPurchases(settings) {
  const notes = [settings?.pendingShippoTx, ...(Array.isArray(settings?.pendingShippoTxs) ? settings.pendingShippoTxs : [])];
  return notes.filter(tx => tx && typeof tx === 'object');
}

function writePendingShippo(settings, list) {
  delete settings.pendingShippoTx;
  if (list.length) settings.pendingShippoTxs = list;
  else delete settings.pendingShippoTxs;
}

/** Adds a purchase to the unfinished list, or updates it there. */
export function notePendingShippo(settings, tx) {
  const list = pendingShippoPurchases(settings);
  const at = list.findIndex(other => attemptKey(other) === attemptKey(tx));
  if (at < 0) list.push(tx);
  else list[at] = tx;
  writePendingShippo(settings, list);
}

/** Forgets one purchase, once Shippo has said what became of it. The others stay. */
export function clearPendingShippo(settings, tx) {
  writePendingShippo(settings, pendingShippoPurchases(settings).filter(other => attemptKey(other) !== attemptKey(tx)));
}

/** The unfinished purchase to check before buying for `orderNumber`, that order's own first. */
export function findPendingShippoBlock(settings, orderNumber = '') {
  const blocking = pendingShippoPurchases(settings).filter(tx => pendingShippoBlock(tx, orderNumber));
  const wanted = normalizeShippingOrderNumber(orderNumber || '');
  return blocking.find(tx => wanted && normalizeShippingOrderNumber(tx.orderNumber || '') === wanted) || blocking[0] || null;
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
