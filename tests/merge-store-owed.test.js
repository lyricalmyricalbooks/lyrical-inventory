// What a store owes when two devices change it before either has synced: both sales and both payments count, and the
// same invoice settled twice comes off once.
import { describe, expect, it } from 'vitest';
import { mergePart, mergeStoresOwed, partsToCompare } from '../src/lib/merge-state.js';

const clone = (v) => JSON.parse(JSON.stringify(v));
const store = (o) => ({ id: 7, name: 'Paper Moon', rate: 40, sent: 20, sold: 1, returned: 0, outstanding: 19, amountOwed: 12, ...o });
const sale = (id, due, o) => ({ id, storeId: 7, storeName: 'Paper Moon', type: 'Sale', qty: 1, rate: 40, amountDue: due, paid: 'pending', status: 'pending', ...o });
const start = () => ({ stores: [store()], ledger: [sale(1, 12)], hist: [] });
const sell = (s, id, due) => { s.ledger.push(sale(id, due)); s.stores[0].amountOwed = Math.round((s.stores[0].amountOwed + due) * 100) / 100; s.stores[0].sold++; return s; };
// What marking a sale paid does to the row and to what the shop owes (settleLedgerSalePaid).
const pay = (s, id) => {
  const e = s.ledger.find((x) => x.id === id);
  s.stores[0].amountOwed = Math.round((s.stores[0].amountOwed - e.amountDue) * 100) / 100;
  e.status = 'paid'; e.paid = 'paid';
  return s;
};

function merge(base, remote, local) {
  const merged = {}; const conflicts = [];
  for (const p of ['ledger', 'stores']) {
    const res = mergePart(p, base[p], remote[p], local[p]);
    merged[p] = res.value; conflicts.push(...res.conflicts);
  }
  mergeStoresOwed({ base, remote, local, merged, conflicts });
  return { store: merged.stores[0], conflicts };
}

describe('what a store owes after two devices sync', () => {
  it('counts a sale from each device, without a clash', () => {
    const { store: st, conflicts } = merge(start(), sell(start(), 2, 12), sell(start(), 3, 12));
    expect(st.amountOwed).toBe(36);
    expect(conflicts).toEqual([]);
  });

  it('takes a payment on one device off a sale on the other', () => {
    expect(merge(start(), pay(start(), 1), sell(start(), 2, 5.1)).store.amountOwed).toBe(5.1);
    expect(merge(start(), sell(start(), 2, 5.1), pay(start(), 1)).store.amountOwed).toBe(5.1);
  });

  it('two different payments both come off; the same one comes off once', () => {
    const base = sell(start(), 2, 20);
    expect(merge(base, pay(clone(base), 1), pay(clone(base), 2)).store.amountOwed).toBe(0);
    expect(merge(base, pay(clone(base), 1), pay(clone(base), 1)).store.amountOwed).toBe(20);
  });

  it('keeps an amount the ledger does not explain, and adds in cents', () => {
    const base = start(); base.stores[0].amountOwed = 62; // 50 carried over from before the ledger
    expect(merge(base, sell(clone(base), 2, 0.1), sell(clone(base), 3, 0.2)).store.amountOwed).toBe(62.3);
  });

  it('merges store details field by field; a real clash shows only what was typed', () => {
    const l = sell(start(), 2, 12); l.stores[0].phone = '555-0100';
    const r = sell(start(), 3, 12); r.stores[0].name = 'Paper Moon Books';
    const both = merge(start(), r, l);
    expect(both.store).toMatchObject({ phone: '555-0100', name: 'Paper Moon Books', amountOwed: 36 });
    expect(both.conflicts).toEqual([]);

    l.stores[0].name = 'Paper Moon Ltd';
    const { store: st, conflicts } = merge(start(), r, l);
    expect(st).toMatchObject({ name: 'Paper Moon Ltd', amountOwed: 36 });
    expect(conflicts).toHaveLength(1);
    // Putting the other version back later must not bring its old figure with it.
    expect(conflicts[0].remote.amountOwed).toBe(36);
    expect(conflicts[0].local.amountOwed).toBe(36);
  });

  it('a ledger change also reads the stores, and the other way round', () => {
    expect(partsToCompare(['ledger'])).toEqual(['ledger', 'stores']);
    expect(partsToCompare(['stores', 'hist'])).toEqual(['stores', 'hist', 'ledger']);
    expect(partsToCompare(['hist'])).toEqual(['hist']);
    // A note corrected here, a sale recorded there: the sale's money stays owed.
    const l = start(); l.ledger[0].notes = 'signed';
    expect(merge(start(), sell(start(), 2, 12), l).store.amountOwed).toBe(24);
  });
});
