// A shop's payment matched on the Bank check also marks the consignment sales it
// pays for as paid, and taking the match back makes them owed again. Only a sale
// the bank check marked itself is ever put back. Loaded on demand, it is the bank
// check's one way to main.js: that, and the Stripe key payouts are read with.
import { getReconStripeKey, maybeAutoPayInvoiceForLedger, renderHist, renderLedger, renderStores, saveState, settleLedgerSalePaid, sheetsUrl } from '../main.js';
import { BOOKS, states } from '../core/store.js';
import { hasBackend } from '../lib/cloud-api.js';
import { consignmentSyncPayload, histMirrorForLedger } from '../lib/consignment.js';
import { roundCents } from '../lib/money.js';
import { updateDash } from './dashboard.js';
import { syncToSheets } from './sheets-bridge.js';

function saleOf(id) {
  const [, bookId = '', ...rest] = String(id).split(':');
  const ref = rest.join(':');
  const s = states[bookId];
  const sale = (s?.ledger || []).find(l => l && l.type === 'Sale' && String(l.sheetsId || l.id) === ref);
  return sale ? { bookId, s, sale, store: (s.stores || []).find(x => x.id === sale.storeId) } : null;
}

async function keep(found) {
  for (const { bookId, sale } of found) {
    if (!sale.sheetsId || !hasBackend('sheets', sheetsUrl)) continue;
    try { syncToSheets(consignmentSyncPayload(BOOKS[bookId], sale)); } catch (error) { console.error(error); }
  }
  await Promise.all([...new Set(found.map(f => f.bookId))].map(bookId => saveState(bookId)));
  for (const draw of [renderStores, renderLedger, renderHist, updateDash]) {
    try { draw(); } catch (error) { console.warn('[bank-check] redraw', error); }
  }
}

/**
 * Marks these sales paid. Hands back the ones that were still owed, with what the
 * shop's balance dropped by, or null when one isn't on this device yet.
 */
async function payShopSales(ids) {
  const found = ids.map(saleOf);
  if (found.some(f => !f)) return null;
  const flipped = [];
  const rows = [];
  found.forEach((f, i) => {
    const before = Number(f.store?.amountOwed) || 0;
    if (!settleLedgerSalePaid(f.s, f.sale)) return;
    maybeAutoPayInvoiceForLedger(f.s, f.sale);
    flipped.push(f);
    rows.push({ id: ids[i], owed: roundCents(before - (Number(f.store?.amountOwed) || 0)) });
  });
  if (flipped.length) await keep(flipped);
  return rows;
}

/** Makes sales owed again. One cancelled or changed since is left as it is. */
async function oweShopSales(rows) {
  const back = [];
  for (const row of rows) {
    const f = saleOf(row.id);
    if (!f || f.sale.voided || f.sale.status !== 'paid') continue;
    f.sale.status = 'pending';
    f.sale.paid = 'pending';
    if (f.store) f.store.amountOwed = roundCents((Number(f.store.amountOwed) || 0) + row.owed);
    const twin = histMirrorForLedger(f.s, f.sale);
    if (twin) twin.paidState = 'pending';
    back.push(f);
  }
  if (back.length) await keep(back);
  return back.length;
}

export { payShopSales, oweShopSales, getReconStripeKey as stripeKey };
