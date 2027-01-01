// What the website has been told about an order's parcel.
import { appShipmentFor, describeWebShipment, linkedPostageFor } from '../lib/website-link.js';
import { states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { readJson } from '../lib/stored-json.js';

export const SENT_KEY = 'lm-website-shipments-sent';
let _sent = null;               // orderId → shipment hash this device sent

export function sentMap() {
  if (!_sent) _sent = readJson(SENT_KEY, {});
  return _sent;
}

/** The rows of one website order, across every book. */
function rowsOfOrder(orderId) {
  const out = [];
  Object.values(states).forEach(s => (s && s.hist || []).forEach(h => { if (h && h.webOrderId === orderId) out.push(h); }));
  return out;
}

/**
 * Where a website order's parcel stands, for the order's shipping line:
 * `{ tone, text, next }` or null for an ordinary order.
 */
export function websiteShipmentNote(row) {
  if (!row || !row.webOrderId) return null;
  const found = rowsOfOrder(row.webOrderId);
  const rows = found.length ? found : [row];
  const expenses = (TAX_CENTER && TAX_CENTER.businessExpenses) || [];
  const shipment = appShipmentFor(rows, linkedPostageFor(row.num, expenses), null);
  // The website's answer is kept on the order's first row only.
  const replyRow = rows.find(r => r && r.webShipment);
  const view = replyRow && !row.webShipment ? { ...row, webShipment: replyRow.webShipment } : row;
  return describeWebShipment(view, shipment, { sentHash: sentMap()[row.webOrderId] || '' });
}
