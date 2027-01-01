// Finding a bookshop and its sales in the open book, and marking a bookshop's sale paid.
import { getState } from './store.js';
import { histMirrorForLedger } from '../lib/consignment.js';
import { roundCents } from '../lib/money.js';

export function storeById(id) { return getState().stores.find(s => s.id === id); }

// Looks ledger rows up by id in one pass, so walking an invoice's lines costs
// one scan of the ledger instead of one scan per line. Keeps the first row for
// a repeated id, exactly like the `.find` it replaces.
export function ledgerById(s) {
  const map = new Map();
  for (const x of (s.ledger || [])) if (x && !map.has(x.id)) map.set(x.id, x);
  return map;
}

// Canonical "mark this sale paid": guards pending/non-voided, reduces the store's
// owed, flips ledger + hist mirror state. Returns true if it actually changed.
export function settleLedgerSalePaid(s, e) {
  if (!e || e.status !== 'pending' || e.voided) return false;
  const st = (s.stores || []).find(x => x.id === e.storeId);
  if (st) st.amountOwed = roundCents(Math.max(0, (st.amountOwed || 0) - (e.amountDue || 0)));
  e.status = 'paid'; e.paid = 'paid';
  const h = histMirrorForLedger(s, e);
  if (h) h.paidState = 'paid';
  return true;
}
