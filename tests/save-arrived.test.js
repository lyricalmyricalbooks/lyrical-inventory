// The app was closed while a save was on its way. On reopening, the cloud's copy is asked whether it got there
// (src/lib/save-arrived.js), and the change is joined from there: nothing lost, nothing counted twice, nothing undone.
import { describe, expect, it } from 'vitest';
import { mergePart, splitState } from '../src/lib/merge-state.js';
import { saveArrived } from '../src/lib/save-arrived.js';

const book = (parts) => splitState(parts);
/** What the cloud ends with for one part. */
function sentAgain(part, { before, sent, cloud, screen = sent }) {
  const [b, s, c, l] = [before, sent, cloud, screen].map((v) => book({ [part]: v }));
  const only = { [part]: s[part] };
  const base = saveArrived(b, only, c) ? s : b;
  return mergePart(part, base[part], c[part], l[part]).value;
}
const sale = { num: 'S-1', qty: 1, price: 10, sheetsId: 'e-1', after: 9 };
const other = { num: 'B-2', qty: 1, price: 30, sheetsId: 'e-2', after: 8 };

describe('a sale whose save was cut off', () => {
  it('is added when the cloud never got it, and only once when it did', () => {
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [] })).toEqual([sale]);
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [other] })).toHaveLength(2);
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [other, sale] })).toHaveLength(2);
  });
  it('keeps a correction or a void made after it was sent', () => {
    const fixed = { ...sale, price: 12 }, voided = { ...sale, voided: true };
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [sale], screen: [fixed] })).toEqual([fixed]);
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [sale], screen: [voided] })).toEqual([voided]);
  });
  it('keeps a void made on another device after it had arrived, with a correction made here', () => {
    const voided = { ...sale, voided: true };
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [voided] })).toEqual([voided]);
    expect(sentAgain('hist', { before: [], sent: [sale], cloud: [voided], screen: [{ ...sale, price: 12 }] })).toEqual([{ ...voided, price: 12 }]);
  });
  it('keeps a payment made on another device, in the ledger and on an invoice', () => {
    const row = { id: 7, amountDue: 10, status: 'pending' };
    expect(sentAgain('ledger', { before: [], sent: [row], cloud: [{ ...row, status: 'paid' }] })).toEqual([{ ...row, status: 'paid' }]);
    expect(sentAgain('ledger', { before: [row], sent: [{ ...row, amountDue: 12 }], cloud: [{ ...row, amountDue: 12, status: 'paid' }] })).toEqual([{ id: 7, amountDue: 12, status: 'paid' }]);
    const invoices = (status) => splitState({ invoices: [{ id: 'i-1', status }] });
    expect(saveArrived(book({}), { metadata: invoices('sent').metadata }, invoices('paid'))).toBe(true);
  });
  it('is not taken for arrived when only part of it is there', () => {
    const before = book({}), sent = book({ hist: [sale, other] });
    expect(saveArrived(before, sent, book({ hist: [sale] }))).toBe(false);
    expect(saveArrived(book({ hist: [sale] }), { hist: [{ ...sale, voided: true }] }, book({ hist: [sale] }))).toBe(false);
  });
});

describe('an old sale with no number of its own', () => {
  const old = { num: '', chan: 'Cash', qty: 1, price: 10, date: '2024-05-01' }, fixed = { ...old, price: 12 };
  it('is corrected once, and an identical sale stays', () => {
    expect(sentAgain('hist', { before: [old], sent: [fixed], cloud: [fixed] })).toEqual([fixed]);
    expect(sentAgain('hist', { before: [old], sent: [fixed], cloud: [old] })).toEqual([fixed]);
    expect(sentAgain('hist', { before: [old, old], sent: [fixed, old], cloud: [fixed, old, other] })).toHaveLength(3);
  });
});

it('tells a shop’s sale that arrived and was then paid from one that never did', () => {
  const store = (amountOwed, sold) => ({ id: 3, name: 'Driftwood', amountOwed, sold });
  const row = { id: 9, type: 'Sale', storeId: 3, amountDue: 14, status: 'pending' };
  const before = book({ stores: [store(0, 0)] }), sent = book({ stores: [store(14, 1)], ledger: [row] });
  expect(saveArrived(before, sent, before)).toBe(false);
  expect(saveArrived(before, sent, book({ stores: [store(0, 1)], ledger: [{ ...row, status: 'paid' }] }))).toBe(true);
});

it('is right in a thousand random days on two devices', () => {
  let seed = 7;
  const rand = (/** @type {number} */ n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  let made = 0;
  const day = (/** @type {any[]} */ rows, /** @type {string} */ who) => {
    const list = rows.map((r) => ({ ...r }));
    for (let i = rand(3) + 1; i; i--) {
      const at = list[rand(list.length || 1)];
      if (!at || rand(2)) list.unshift({ num: 'x', qty: 1, price: 5 + rand(9), sheetsId: `${who}-${++made}`, voided: false, notes: '' });
      else if (rand(2)) at.voided = true;
      else at.notes += who;
    }
    return list;
  };
  for (let i = 0; i < 1000; i++) {
    const before = day([], 'start'), sent = day(before, 'here'), arrived = !!rand(2);
    const changed = JSON.stringify(sent) !== JSON.stringify(before);
    const cloud = rand(2) ? day(arrived ? sent : before, 'there') : arrived ? sent : before;
    const said = saveArrived(book({ hist: before }), { hist: sent }, book({ hist: cloud }));
    // A note rewritten on both is shown to the owner to pick from, as ever. Every sale and every void must be right.
    const money = (/** @type {any[]} */ rows) => rows.map((r) => `${r.sheetsId} ${r.price} ${r.voided}`).sort();
    if (said !== arrived && changed) expect(money(sentAgain('hist', { before, sent, cloud }))).toEqual(money(mergePart('hist', (arrived ? sent : before), cloud, sent).value));
  }
});
