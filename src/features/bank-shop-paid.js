// A shop's payment matched on the Bank check also marks the consignment sales it
// pays for as paid, and taking the match back makes them owed again. Only a sale
// the bank check marked itself is ever put back. An invoice the money pays and an
// e-transfer to an author go the same way. Loaded on demand, it is the bank
// check's one way to main.js: that, and the Stripe key payouts are read with.
import { BOOKS, states } from '../core/store.js';
import { hasBackend } from '../lib/cloud-api.js';
import { consignmentSyncPayload, histMirrorForLedger } from '../lib/consignment.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { fromCents, toCents } from '../lib/cents.js';
import { renderLedger } from './bookshop-ledger.js';
import { getReconStripeKey } from './stripe-payments.js';
import { maybeAutoPayInvoiceForLedger, settleLedgerSalePaid } from './bookshop-sales.js';
import { renderStores } from './bookshops.js';
import { settlePayoutRequests, updateDash } from './dashboard.js';
import { invoicePaymentTarget } from './invoices.js';
import { makeEventId, syncToSheets } from './sheets-bridge.js';
import { saveState } from '../core/book-saves.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { renderHist } from './history-page.js';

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
  redraw();
}

function redraw() {
  for (const draw of [renderStores, renderLedger, renderHist, updateDash]) {
    try { draw(); } catch (error) { console.warn('[bank-check] redraw', error); }
  }
}

/**
 * Marks these sales paid. Hands back the ones that were still owed, with what the
 * shop's balance dropped by, or null when one isn't on this device yet.
 */
async function payShopSales(ids, line = null) {
  if (ids.some(id => id.startsWith('inv:'))) return payInvoices(ids, line);
  if (ids.some(id => id.startsWith('author:'))) return payAuthor(ids, line);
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

/** Marks the invoices paid when the money is their exact total. One already paid is left alone. */
async function payInvoices(ids, line) {
  const { payInvoice } = await import('../agent/invoice-actions.js');
  if (ids.some(id => !id.startsWith('inv:'))) return [];
  const all = ids.map(id => invoicePaymentTarget(id.split(':').slice(2).join(':')));
  if (all.some(t => !t)) return null;
  const cents = all.reduce((sum, t) => sum + toCents(t.expected.amount), 0);
  if (!line || cents !== Math.abs(toCents(line.amount)) || all.some(t => t.inv.status === 'paid' || t.expected.currency !== (line.currency || 'CAD') || t.bookCode !== t.expected.currency)) return [];
  return all.map((t, i) => ({ id: ids[i], paid: payInvoice(t.inv.id, { amount: t.expected.amount, currency: t.expected.currency, date: line.date, rate: 1, method: /transfer/i.test(line.description || '') ? 'E-transfer' : 'Bank deposit' }) }));
}

/** Records an e-transfer as what the author was owed: "author:<book>:<cents>", one a book. */
async function payAuthor(ids, line) {
  const parts = ids.map(id => ({ id, bookId: id.split(':').slice(1, -1).join(':'), cents: Number(id.split(':').at(-1)) }));
  if (parts.some(p => !states[p.bookId] || !BOOKS[p.bookId])) return null;
  const rows = [];
  for (const { id, bookId, cents } of parts) {
    const s = states[bookId];
    s.artistPayouts ||= [];
    // One already there for this bank line was recorded on another device.
    if (s.artistPayouts.some(p => p && !p.voided && p.bankLine === line.id)) continue;
    const payout = { id: makeEventId(), date: line.date, amount: fromCents(cents), method: 'E-transfer', notes: 'From the bank check', cur: getBookCurrencyCode(BOOKS[bookId]), bankLine: line.id };
    s.artistPayouts.push(payout);
    settlePayoutRequests(bookId);
    await saveState(bookId);
    rows.push({ id, payout: payout.id, bookId });
  }
  if (rows.length) redraw();
  return rows;
}

/** Takes one of those back. False when something later counts on it, so it stays. */
async function takeBack(row) {
  if (row.paid) {
    const { undoPayment } = await import('../agent/invoice-actions.js');
    try { undoPayment(row.paid); return true; } catch (error) { console.warn('[bank-check] invoice', error); return false; }
  }
  const s = states[row.bookId];
  if (!(s?.artistPayouts || []).some(p => p && p.id === row.payout)) return false;
  if (s.artistPayouts.some(p => !p.voided && p.settlement?.priorPayoutIds?.includes(row.payout))) return false;
  s.artistPayouts = s.artistPayouts.filter(p => p.id !== row.payout);
  settlePayoutRequests(row.bookId);
  await saveState(row.bookId);
  redraw();
  return true;
}

/** Makes sales, invoices and author payments owed again. One cancelled or changed since is left as it is. */
async function oweShopSales(rows) {
  const back = [];
  let taken = 0;
  for (const row of rows) {
    if (row.paid || row.payout) { if (await takeBack(row)) taken++; continue; }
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
  return back.length + taken;
}

export { payShopSales, oweShopSales, getReconStripeKey as stripeKey };
