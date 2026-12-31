// What the assistant does with invoices, as plain rules over one book's records:
// which shop sales have not been billed, the line a sale becomes on an invoice,
// and how "Undo" puts a payment back. No DOM, no saving.
import { fmtPaperD, roundCents } from './money.js';
import { histMirrorForLedger } from './consignment.js';

/** The line a consignment sale becomes on an invoice. */
export function consignmentSaleLine(e, book, bookId) {
  return {
    description: `${book.title} — consignment sale${e.date ? ' · ' + fmtPaperD(e.date) : ''} (qty ${e.qty} @ ${(100 - e.rate).toFixed(0)}% net of ${book.currency}${book.listPrice} retail)`,
    qty: e.qty,
    unitPrice: e.qty ? e.amountDue / e.qty : 0,
    _ledgerId: e.id,
    // Stamp the title outright so the invoice's reach never depends on the
    // description text still spelling the title the same way.
    bookId,
  };
}

/** Shop sales in one book that are still owed and are on no invoice, shop by shop. */
export function unbilledSales(s) {
  const live = new Set((s?.invoices || []).filter((i) => i && i.status !== 'cancelled').map((i) => i.id));
  const shops = new Map((s?.stores || []).map((st) => [st.id, st]));
  const out = new Map();
  for (const e of s?.ledger || []) {
    if (!e || e.voided || e.type !== 'Sale' || e.status !== 'pending') continue;
    if (e.invoiceId && live.has(e.invoiceId)) continue;
    const store = shops.get(e.storeId);
    if (!store) continue;
    const row = out.get(e.storeId) || { storeId: e.storeId, store, rows: [], qty: 0, amount: 0, oldest: '' };
    row.rows.push(e);
    row.qty += Number(e.qty) || 0;
    row.amount = roundCents(row.amount + (Number(e.amountDue) || 0));
    if (e.date && (!row.oldest || e.date < row.oldest)) row.oldest = e.date;
    out.set(e.storeId, row);
  }
  return [...out.values()].filter((r) => r.amount > 0);
}

/**
 * Everything a payment is about to change, taken before it is applied, so it can
 * be put back exactly.
 */
export function paymentSnapshot(s, inv, rows) {
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    invoiceId: inv.id,
    num: inv.num,
    before: { status: inv.status, paidAt: inv.paidAt ?? null, paidMethod: inv.paidMethod ?? null, payment: copy(inv.payment) },
    rows: (rows || []).map((e) => ({ id: e.id, paid: e.paid, payment: copy(e.payment) })),
    owed: (s.stores || []).map((st) => ({ id: st.id, amount: Number(st.amountOwed) || 0 })),
  };
}

/** After applying it: keep only what moved, and stamp when. */
export function finishSnapshot(s, inv, snap) {
  const owed = [];
  for (const { id, amount } of snap.owed) {
    const st = (s.stores || []).find((x) => x.id === id);
    const taken = st ? roundCents(amount - (Number(st.amountOwed) || 0)) : 0;
    if (taken) owed.push({ id, amount: taken });
  }
  return { ...snap, owed, paidAt: inv.paidAt };
}

/** Why a payment can't be taken back as it stands, in plain words; '' when it can. */
export function paymentUndoBlock(s, snap) {
  const inv = (s?.invoices || []).find((i) => i.id === snap.invoiceId);
  if (!inv) return 'That invoice is not on this device. Let the app sync, then try again.';
  if (inv.status !== 'paid' || inv.paidAt !== snap.paidAt) return `${snap.num} has changed since, so nothing was undone.`;
  for (const r of snap.rows) {
    const e = (s.ledger || []).find((x) => x.id === r.id);
    if (!e) return 'Not all of this is on this device, so nothing was undone. Let the app sync, then try again.';
    if (e.voided || e.status !== 'paid') return 'One of its sales has changed since, so nothing was undone.';
  }
  return '';
}

/** Put the invoice, its sales and the shop's owed figure back. Returns the ledger rows changed. */
export function reversePayment(s, snap) {
  const block = paymentUndoBlock(s, snap);
  if (block) throw Error(block);
  const inv = s.invoices.find((i) => i.id === snap.invoiceId);
  const put = (target, key, value) => {
    if (value === undefined || value === null) delete target[key];
    else target[key] = value;
  };
  inv.status = snap.before.status;
  for (const key of ['paidAt', 'paidMethod', 'payment']) put(inv, key, snap.before[key]);
  const changed = [];
  for (const r of snap.rows) {
    const e = s.ledger.find((x) => x.id === r.id);
    e.status = 'pending';
    put(e, 'paid', r.paid);
    put(e, 'payment', r.payment);
    const h = histMirrorForLedger(s, e);
    if (h) h.paidState = 'pending';
    changed.push(e);
  }
  for (const { id, amount } of snap.owed) {
    const st = (s.stores || []).find((x) => x.id === id);
    if (st) st.amountOwed = roundCents((Number(st.amountOwed) || 0) + amount);
  }
  return changed;
}
