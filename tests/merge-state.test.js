import { describe, it, expect } from 'vitest';
import {
  ALL_PARTS,
  LIST_PARTS,
  assembleParts,
  emptyPart,
  stableStringify,
  keyRows,
  rowsByKey,
  mergeRows,
  mergeMetadata,
  mergePart,
  mergeSettingDoc,
  splitState,
  stitchState,
} from '../src/lib/merge-state.js';

const sale = (num, over = {}) => ({
  num, chan: 'Direct', qty: 1, price: 20, after: 0, notes: '', date: '2026-07-20', ...over,
});

describe('stableStringify', () => {
  it('ignores key order', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });
  it('is order-sensitive for arrays', () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
  });
  it('handles null and nested objects', () => {
    expect(stableStringify({ a: null, b: { d: 1, c: 2 } }))
      .toBe('{"a":null,"b":{"c":2,"d":1}}');
  });
});

describe('rowsByKey', () => {
  it('resolves every keyRows key to the same row keys.indexOf would', () => {
    const rows = [sale(null), sale(null), sale(1, { uid: 'x' })];
    const keys = keyRows('hist', rows);
    const byKey = rowsByKey('hist', rows);
    for (const k of keys) expect(byKey.get(k)).toBe(rows[keys.indexOf(k)]);
    expect(byKey.get(keys[1])).toBe(rows[1]);
    expect(byKey.get('uid:missing')).toBeUndefined();
  });
});

describe('keyRows multiset identity', () => {
  it('gives two content-identical hist rows distinct keys', () => {
    const rows = [sale(null), sale(null)];
    const keys = keyRows('hist', rows);
    expect(keys[0]).not.toBe(keys[1]);
    expect(new Set(keys).size).toBe(2);
  });

  it('prefers uid when present', () => {
    const keys = keyRows('hist', [sale(1, { uid: 'x' }), sale(2, { uid: 'y' })]);
    expect(keys).toEqual(['uid:x', 'uid:y']);
  });

  it('keys id-bearing parts by id', () => {
    expect(keyRows('ledger', [{ id: 7 }, { id: 8 }])).toEqual(['id:7', 'id:8']);
  });

  it('ignores the recomputed `after` column when identifying hist rows', () => {
    const a = keyRows('hist', [sale(1, { after: 10 })]);
    const b = keyRows('hist', [sale(1, { after: 99 })]);
    expect(a).toEqual(b);
  });
});

describe('mergeRows — the offline data-loss case', () => {
  it('keeps sales recorded independently on two devices', () => {
    const base = [sale(1)];
    const local = [sale(3), sale(1)];   // phone at the fair (hist is newest-first)
    const remote = [sale(2), sale(1)];  // laptop at home, synced first

    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    const nums = rows.map(r => r.num).sort();

    expect(nums).toEqual([1, 2, 3]);
    expect(conflicts).toEqual([]);
  });

  it('does not resurrect a row deleted on the other device', () => {
    const base = [sale(1), sale(2)];
    const local = [sale(1), sale(2)];
    const remote = [sale(1)];           // 2 deleted remotely
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows.map(r => r.num)).toEqual([1]);
  });

  it('does not resurrect a row deleted locally', () => {
    const base = [sale(1), sale(2)];
    const local = [sale(1)];            // 2 deleted here
    const remote = [sale(1), sale(2)];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows.map(r => r.num)).toEqual([1]);
  });

  it('preserves duplicate identical sales rather than collapsing them', () => {
    const base = [];
    const local = [sale(null), sale(null)];  // two walk-up cash sales, no order no.
    const remote = [];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows).toHaveLength(2);
  });

  it('adds a remote duplicate on top of local duplicates', () => {
    const base = [sale(null)];
    const local = [sale(null), sale(null)];  // one more here
    const remote = [sale(null), sale(null)]; // one more there
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows).toHaveLength(3);
  });

  it('takes the remote edit when only remote changed', () => {
    const base = [sale(1, { uid: 'a', notes: '' })];
    const local = [sale(1, { uid: 'a', notes: '' })];
    const remote = [sale(1, { uid: 'a', notes: 'refunded' })];
    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    expect(rows[0].notes).toBe('refunded');
    expect(conflicts).toEqual([]);
  });

  it('keeps the local edit when only local changed', () => {
    const base = [sale(1, { uid: 'a', notes: '' })];
    const local = [sale(1, { uid: 'a', notes: 'signed copy' })];
    const remote = [sale(1, { uid: 'a', notes: '' })];
    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    expect(rows[0].notes).toBe('signed copy');
    expect(conflicts).toEqual([]);
  });

  it('reports a conflict when both devices edited the same row', () => {
    const base = [sale(1, { uid: 'a', price: 20 })];
    const local = [sale(1, { uid: 'a', price: 25 })];
    const remote = [sale(1, { uid: 'a', price: 30 })];
    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    expect(rows[0].price).toBe(25);     // local wins, deliberately
    expect(conflicts).toHaveLength(1);  // but it is surfaced, not silent
    expect(conflicts[0].remote.price).toBe(30);
  });

  it('inserts a remote hist row at its date position, newest first', () => {
    const base = [sale(1, { date: '2026-07-10' })];
    const local = [sale(3, { date: '2026-07-20' }), sale(1, { date: '2026-07-10' })];
    const remote = [sale(2, { date: '2026-07-15' }), sale(1, { date: '2026-07-10' })];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows.map(r => r.date)).toEqual(['2026-07-20', '2026-07-15', '2026-07-10']);
  });
});

describe('mergeRows — a save sent again after the app was closed', () => {
  // An old sale has neither a uid nor a sheetsId, so a correction looks like one row gone and another added.
  const old = { num: '', chan: 'Cash', qty: 1, price: 10, date: '2024-05-01' };
  const fixed = { ...old, price: 12 };

  it('keeps one corrected sale when the cloud already had it', () => {
    expect(mergeRows('hist', [old], [fixed], [fixed], { mayBeSaved: true }).rows).toEqual([fixed]);
  });

  it('keeps a void made on another device after the sale had arrived', () => {
    const sale = { num: 'S-1', qty: 1, price: 40, sheetsId: 'e-1', after: 9 };
    const voided = { ...sale, voided: true };
    expect(mergeRows('hist', [], [voided], [sale], { mayBeSaved: true }).rows).toEqual([voided]);
    expect(mergeRows('ledger', [], [{ id: 7, status: 'paid' }], [{ id: 7, status: 'pending' }], { mayBeSaved: true }).rows).toEqual([{ id: 7, status: 'paid' }]);
    const invoices = (status) => ({ invoices: [{ id: 'i-1', status }] });
    expect(mergeMetadata({ invoices: [] }, invoices('paid'), invoices('sent'), { mayBeSaved: true }).value).toEqual(invoices('paid'));
  });

  it('keeps both a correction sent again and what was changed on top of it', () => {
    const row = { id: 7, amountDue: 10, status: 'pending' };
    const { rows, conflicts } = mergeRows('ledger', [row], [{ ...row, amountDue: 12, status: 'paid' }], [{ ...row, amountDue: 12 }], { mayBeSaved: true });
    expect(rows).toEqual([{ id: 7, amountDue: 12, status: 'paid' }]);
    expect(conflicts).toEqual([]);
  });

  it('leaves an identical sale alone when one of the two was corrected', () => {
    const other = { ...old, num: 'B-2', price: 30 };
    const { rows } = mergeRows('hist', [old, old], [fixed, old, other], [fixed, old], { mayBeSaved: true });
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([fixed, old, other]));
  });

  it('still adds it when the cloud never got it, and keeps what another device added', () => {
    const other = { ...old, num: 'B-2', price: 30 };
    expect(mergeRows('hist', [old], [old], [fixed], { mayBeSaved: true }).rows).toEqual([fixed]);
    expect(mergeRows('hist', [old], [old, other], [fixed], { mayBeSaved: true }).rows).toHaveLength(2);
  });
});

describe('mergeRows — id-keyed parts', () => {
  it('merges ledger rows added on both sides', () => {
    const base = [{ id: 1, type: 'Shipment' }];
    const local = [{ id: 1, type: 'Shipment' }, { id: 2, type: 'Sale' }];
    const remote = [{ id: 1, type: 'Shipment' }, { id: 3, type: 'Return' }];
    const { rows } = mergeRows('ledger', base, remote, local);
    expect(rows.map(r => r.id).sort()).toEqual([1, 2, 3]);
  });

  it('matches ledger rows by id even when other fields differ', () => {
    const base = [{ id: 1, paid: 'n' }];
    const local = [{ id: 1, paid: 'n' }];
    const remote = [{ id: 1, paid: 'y' }];
    const { rows } = mergeRows('ledger', base, remote, local);
    expect(rows).toHaveLength(1);
    expect(rows[0].paid).toBe('y');
  });
});

describe('mergeRows — doneIds', () => {
  it('unions ids applied on both devices', () => {
    const { rows } = mergeRows('doneIds', ['a'], ['a', 'b'], ['a', 'c']);
    expect(rows.sort()).toEqual(['a', 'b', 'c']);
  });

  it('honours an id un-applied on the other device', () => {
    // doneIds is filtered when an order is un-applied (main.js:6049), so a
    // plain union would silently re-apply it.
    const { rows } = mergeRows('doneIds', ['a', 'b'], ['a'], ['a', 'b']);
    expect(rows).toEqual(['a']);
  });
});

describe('mergeMetadata', () => {
  it('takes the highest invoiceSeq so neither device reuses a number', () => {
    const { value } = mergeMetadata({ invoiceSeq: 4 }, { invoiceSeq: 6 }, { invoiceSeq: 5 });
    expect(value.invoiceSeq).toBe(6);
  });

  it('carries local derived fields through for recomputation', () => {
    const { value } = mergeMetadata({ stock: 10 }, { stock: 8 }, { stock: 9 });
    expect(value.stock).toBe(9);
  });

  it('merges invoices by id instead of replacing the array', () => {
    const base = { invoices: [{ id: 1 }] };
    const local = { invoices: [{ id: 1 }, { id: 2 }] };
    const remote = { invoices: [{ id: 1 }, { id: 3 }] };
    const { value } = mergeMetadata(base, remote, local);
    expect(value.invoices.map(i => i.id).sort()).toEqual([1, 2, 3]);
  });

  it('keeps a field added on only one side', () => {
    const { value } = mergeMetadata({}, {}, { artistPaymentLink: 'https://x' });
    expect(value.artistPaymentLink).toBe('https://x');
  });

  it('drops a field deleted on one side when the other left it at base', () => {
    const { value } = mergeMetadata({ note: 'x' }, {}, { note: 'x' });
    expect(Object.prototype.hasOwnProperty.call(value, 'note')).toBe(false);
  });

  it('reports a conflict when both sides set a scalar differently', () => {
    const { value, conflicts } = mergeMetadata(
      { artistPaymentLink: '' },
      { artistPaymentLink: 'https://remote' },
      { artistPaymentLink: 'https://local' },
    );
    expect(value.artistPaymentLink).toBe('https://local');
    expect(conflicts).toHaveLength(1);
  });
});

describe('splitState / stitchState', () => {
  const state = {
    stock: 5, sold: 2, revenue: 40, chStats: {}, invoiceSeq: 3,
    hist: [sale(1)], ledger: [{ id: 1 }], expenses: [], stores: [],
    artistTransfers: [], artistPayouts: [], artistReceivables: [], doneIds: ['a'],
    invoices: [], artistPaymentLink: '',
  };

  it('round-trips a state object unchanged', () => {
    expect(stitchState(splitState(state))).toEqual(state);
  });

  it('round-trips byte-identically, so part hashes stay comparable', () => {
    const once = JSON.stringify(stitchState(splitState(state)));
    const twice = JSON.stringify(stitchState(splitState(JSON.parse(once))));
    expect(once).toBe(twice);
  });

  it('puts every list part in its own slot and the rest in metadata', () => {
    const parts = splitState(state);
    expect(Object.keys(parts).sort()).toEqual([...LIST_PARTS, 'metadata'].sort());
    expect(parts.metadata.hist).toBeUndefined();
    expect(parts.metadata.stock).toBe(5);
  });

  it('defaults missing list parts to empty arrays rather than dropping them', () => {
    const parts = splitState({ stock: 1 });
    LIST_PARTS.forEach(p => expect(parts[p]).toEqual([]));
    expect(stitchState(parts).stock).toBe(1);
  });

  it('tolerates null/garbage input', () => {
    expect(() => splitState(null)).not.toThrow();
    expect(() => stitchState(null)).not.toThrow();
    expect(stitchState(splitState(null)).hist).toEqual([]);
  });
});

describe('mergePart dispatch', () => {
  it('routes metadata to the object merge', () => {
    const { value } = mergePart('metadata', { a: 1 }, { a: 1 }, { a: 1, b: 2 });
    expect(value).toEqual({ a: 1, b: 2 });
  });

  it('routes list parts to the row merge and tolerates non-arrays', () => {
    const { value } = mergePart('hist', null, undefined, [sale(1)]);
    expect(value.map(r => r.num)).toEqual([1]);
  });

  it('is a no-op when all three sides agree', () => {
    const rows = [sale(1), sale(2)];
    const { value, conflicts } = mergePart('hist', rows, rows, rows);
    expect(value).toEqual(rows);
    expect(conflicts).toEqual([]);
  });
});

// ── assembleParts ───────────────────────────────────────────────────────────
//
// loadBook and watchBook now read the whole books/{id}/data collection in one
// call instead of eight per-document reads, so neither of them gets a snapshot
// per expected part any more — they get whichever documents exist. This is the
// piece that turns that sparse set back into a full state, and it is the only
// part of that change that can be tested without a live Firestore: data/firebase/
// imports from gstatic and connects on load, so the suite cannot import it.
describe('assembleParts', () => {
  it('covers metadata plus every list part, in stitch order', () => {
    expect(ALL_PARTS).toEqual(['metadata', ...LIST_PARTS]);
  });

  it('parses the parts that have a stored document', () => {
    const { parts, present } = assembleParts({
      metadata: JSON.stringify({ stock: 5 }),
      hist: JSON.stringify([{ num: 'A1', qty: 2 }]),
    });
    expect(parts.metadata).toEqual({ stock: 5 });
    expect(parts.hist).toEqual([{ num: 'A1', qty: 2 }]);
    expect(present.sort()).toEqual(['hist', 'metadata']);
  });

  it('fills every absent part with its empty default', () => {
    const { parts } = assembleParts({ metadata: JSON.stringify({ stock: 1 }) });
    LIST_PARTS.forEach(p => expect(parts[p]).toEqual([]));
    expect(parts.metadata).toEqual({ stock: 1 });
  });

  it('reports nothing present for a book with no documents at all', () => {
    // This is what tells loadBook to fall back to the RTDB copy rather than
    // treating an unmigrated book as empty and overwriting it.
    const { parts, present } = assembleParts({});
    expect(present).toEqual([]);
    expect(stitchState(parts)).toEqual(stitchState(splitState({})));
  });

  it('ignores documents that are not known parts', () => {
    const { parts, present } = assembleParts({
      metadata: JSON.stringify({ stock: 1 }),
      somethingElse: JSON.stringify({ nope: true }),
    });
    expect(Object.keys(parts).sort()).toEqual([...ALL_PARTS].sort());
    expect(present).toEqual(['metadata']);
  });

  it('throws on a present-but-corrupt part instead of reading it as empty', () => {
    // Deliberate: silently substituting [] for an unreadable ledger would let
    // the next save treat every real row as deleted. A thrown error fails the
    // load, which the caller already handles.
    expect(() => assembleParts({ ledger: '{not json' })).toThrow();
  });

  it('round-trips a split state back to itself', () => {
    const state = { stock: 5, hist: [{ num: 'A1' }], ledger: [{ id: 1 }] };
    const raw = {};
    const split = splitState(state);
    Object.keys(split).forEach(k => { raw[k] = JSON.stringify(split[k]); });
    expect(stitchState(assembleParts(raw).parts)).toEqual(stitchState(split));
  });

  it('gives metadata an object default and list parts an array default', () => {
    expect(emptyPart('metadata')).toEqual({});
    LIST_PARTS.forEach(p => expect(emptyPart(p)).toEqual([]));
  });
});

describe('mergeRows never counts one sale twice', () => {
  const cash = { num: 'C-1', chan: 'Market', qty: 1, price: 20, date: '2026-05-02' };
  const stripe = { num: 'ST-9', chan: 'Stripe', qty: 1, price: 30, date: '2026-05-03', sheetsId: 'stripe-ch_9' };

  it('still keeps two identical cash sales recorded on two devices (known base)', () => {
    const { rows } = mergeRows('hist', [], [cash], [cash]);
    expect(rows).toHaveLength(2);
  });

  it('keeps one row when both devices recorded the same imported charge', () => {
    const { rows } = mergeRows('hist', [], [stripe], [stripe]);
    expect(rows).toHaveLength(1);
  });

  it('keeps both rows when one import really holds two identical lines', () => {
    const { rows } = mergeRows('hist', [], [stripe], [stripe, stripe]);
    expect(rows).toHaveLength(2);
  });

  it('with no base at all, takes the union instead of doubling the history', () => {
    const history = [cash, { ...cash, num: 'C-2' }, { ...cash, num: 'C-3' }];
    const { rows } = mergeRows('hist', [], history, [{ ...cash, num: 'C-4' }, ...history], { baseKnown: false });
    expect(rows.map(r => r.num).sort()).toEqual(['C-1', 'C-2', 'C-3', 'C-4']);
  });

  it('mergePart passes the unknown-base flag through', () => {
    const { value } = mergePart('hist', [], [cash], [cash], { baseKnown: false });
    expect(value).toHaveLength(1);
  });
});

describe('mergeSettingDoc (catalog, Tax Centre)', () => {
  const J = JSON.stringify;
  const base = { bk1: { title: 'One', listPrice: 20 }, _deletedDefaults: [] };

  it('writes local unchanged when the cloud still matches what was loaded', () => {
    const local = { ...base, bk1: { title: 'One', listPrice: 25 } };
    expect(mergeSettingDoc(J(base), J(base), local)).toMatchObject({ value: local, merged: false });
  });

  it('keeps a book added on another device when this one changes a price', () => {
    const remote = { ...base, bk2: { title: 'Two', listPrice: 30 } };
    const local = { ...base, bk1: { title: 'One', listPrice: 25 } };
    const { value, merged } = mergeSettingDoc(J(base), J(remote), local);
    expect(merged).toBe(true);
    expect(value.bk1.listPrice).toBe(25);
    expect(value.bk2.title).toBe('Two');
  });

  it('keeps an expense imported on another device', () => {
    const tcBase = { expenses: [{ id: 'e1', amount: 10 }] };
    const remote = { expenses: [{ id: 'e1', amount: 10 }, { id: 'e2', amount: 5 }] };
    const local = { expenses: [{ id: 'e1', amount: 10 }, { id: 'e3', amount: 7 }] };
    const { value } = mergeSettingDoc(J(tcBase), J(remote), local);
    expect(value.expenses.map(e => e.id).sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('still lets this device delete a book', () => {
    const local = { _deletedDefaults: [] };
    const { value } = mergeSettingDoc(J(base), J({ ...base, bk2: { title: 'Two' } }), local);
    expect(value.bk1).toBeUndefined();
    expect(value.bk2).toBeDefined();
  });

  it('writes local when there is no base to merge against', () => {
    const local = { bk1: {} };
    expect(mergeSettingDoc(null, J(base), local)).toMatchObject({ value: local, merged: false });
  });
});

// Website orders (src/lib/website-link.js) carry the deterministic uid
// web-<orderId>-<bookId>. These pin that the merge turns every device's copy of
// one website sale into one row — never two — including a hand-entered sale
// the link adopted (tagged with that uid) on one device while another device,
// not yet synced, wrote the website's row fresh.
describe('mergeRows — website order rows', () => {
  const uid = 'web-ABCD-123456-WXYZ-hound';
  const webRow = (over = {}) => sale('#ABCD-123456-WXYZ', { chan: 'Website', qty: 2, price: 40, date: '2026-10-11', uid, sheetsId: uid, webOrderId: 'ABCD-123456-WXYZ', ...over });

  it('the same uid written on two devices is one row', () => {
    const base = [sale(1)];
    const local = [webRow({ after: 7 }), sale(1)];
    const remote = [webRow({ after: 9 }), sale(1)];
    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    expect(rows.filter(r => r.uid === uid)).toHaveLength(1);
    expect(rows).toHaveLength(2);
    expect(conflicts.filter(c => c.key === `uid:${uid}`)).toHaveLength(1); // `after` differed: reported, local kept
  });

  it('an adopted hand row and a fresh website row on another device do not duplicate', () => {
    const hand = sale('#ABCD-123456-WXYZ', { chan: 'Website', qty: 2, price: 40, date: '2026-10-11', sheetsId: 'stripe-ch_9' });
    const base = [hand];
    // Device A adopted the hand row: same row, now tagged with the uid.
    const adopted = { ...hand, uid, webOrderId: 'ABCD-123456-WXYZ', fulfilledOnWebsite: true };
    // Device B never saw the adoption and wrote the website's row next to the
    // hand row it still holds.
    const remote = [adopted];
    const local = [webRow(), hand];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows.filter(r => r.uid === uid)).toHaveLength(1);
    // The hand row's untagged copy is gone: A replaced it, B did not edit it.
    expect(rows.filter(r => !r.uid)).toHaveLength(0);
    expect(rows).toHaveLength(1);
  });

  it('two devices adopting the same hand row give one row', () => {
    const hand = sale('#ABCD-123456-WXYZ', { chan: 'Website', qty: 2, price: 40, date: '2026-10-11', sheetsId: 'bc-ABCD-123456-WXYZ' });
    const tagged = { ...hand, uid, webOrderId: 'ABCD-123456-WXYZ' };
    const { rows } = mergeRows('hist', [hand], [tagged], [{ ...tagged }]);
    expect(rows).toEqual([tagged]);
  });

  it('a website row added offline on one device survives the other device’s sales', () => {
    const base = [sale(1)];
    const local = [webRow(), sale(1)];
    const remote = [sale(2), sale(1)];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows.map(r => String(r.uid || r.num)).sort()).toEqual(['1', '2', uid].sort());
  });
});

describe('mergeRows — a website row changed on both devices', () => {
  const uid = 'web-A-1-hound';
  const row = (over = {}) => ({ uid, webOrderId: 'A-1', num: '#A-1', chan: 'Website', qty: 2, price: 40, date: '2026-10-11', notes: 'Website', webSourceUpdatedAt: '2026-10-11T10:00:00Z', ...over });

  it('takes the newer copy of the order, not "local wins", keeping local notes', () => {
    const base = [row()];
    const local = [row({ notes: 'signed copy', webSourceUpdatedAt: '2026-10-11T10:00:00Z', price: 41 })];
    const remote = [row({ voided: true, webSourceUpdatedAt: '2026-10-12T09:00:00Z' })];
    const { rows, conflicts } = mergeRows('hist', base, remote, local);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ voided: true, notes: 'signed copy', webSourceUpdatedAt: '2026-10-12T09:00:00Z' });
    expect(conflicts).toEqual([]);
  });

  it('keeps a label bought on this device when the other side only has the website’s copy', () => {
    const base = [row()];
    const local = [row({ trackingNumber: 'APP1', shipped: true, shippedDate: '2026-10-12' })];
    const remote = [row({ webSourceUpdatedAt: '2026-10-12T09:00:00Z', webFulfillmentStatus: 'processing' })];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows[0]).toMatchObject({ trackingNumber: 'APP1', shipped: true, webFulfillmentStatus: 'processing' });
  });

  it('keeps local when local holds the newer copy', () => {
    const base = [row()];
    const local = [row({ voided: true, webSourceUpdatedAt: '2026-10-12T09:00:00Z' })];
    const remote = [row({ notes: 'other', webSourceUpdatedAt: '2026-10-11T10:00:00Z' })];
    const { rows } = mergeRows('hist', base, remote, local);
    expect(rows[0].voided).toBe(true);
  });
});
