import { describe, it, expect } from 'vitest';
import { linePieces, saveBankCloud, loadBankCloud, PIECE_BYTES } from '../src/lib/bank-store.js';
import { settingLabel } from '../src/lib/book-size.js';

const line = i => ({ id: `plaid:${String(i).padStart(37, '0')}`, date: '2026-11-01', description: 'AMAZON.CA MARKETPLACE ORDER', amount: 43.21, currency: 'CAD', source: 'bank:RBC Royal Bank', accountId: 'y'.repeat(37), account: 'RBC Visa ••1234', shopId: 'z'.repeat(36), wasPending: `plaid:${'w'.repeat(37)}`, kind: 'GENERAL_MERCHANDISE', kindDetail: 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES' });
const store = () => { const docs = new Map(); return { docs, save: async (k, v) => { docs.set(k, JSON.stringify(v)); return true; }, load: async k => (docs.has(k) ? JSON.parse(docs.get(k)) : null) }; };

describe('bank check cloud pieces', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => line(i));

  it('splits a year of lines into pieces that each fit one cloud record', () => {
    const pieces = linePieces(lines);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(new TextEncoder().encode(JSON.stringify({ lines: p })).length).toBeLessThan(PIECE_BYTES + 100);
    expect(pieces.flat()).toHaveLength(3000);
  });

  it('saves and loads every line and answer back, with a small main record', async () => {
    const s = store();
    const data = { lines, answers: { a: { as: 'business', at: 1 } }, rules: [] };
    expect(await saveBankCloud(data, s.save)).toBe(true);
    expect(s.docs.get('bankCheck').length).toBeLessThan(10000);
    const back = await loadBankCloud(s.load);
    expect(back.lines).toHaveLength(3000);
    expect(back.answers).toEqual(data.answers);
    expect(back).not.toHaveProperty('linePieces');
  });

  it('still reads an older copy with every line in one record', async () => {
    const s = store();
    await s.save('bankCheck', { lines: lines.slice(0, 5), answers: {} });
    expect((await loadBankCloud(s.load)).lines).toHaveLength(5);
  });

  it('ignores leftover pieces from a bigger earlier save', async () => {
    const s = store();
    await saveBankCloud({ lines }, s.save);
    await saveBankCloud({ lines: lines.slice(0, 2) }, s.save);
    expect((await loadBankCloud(s.load)).lines).toHaveLength(2);
  });

  it('stops at the first refused write and does not write the main record', async () => {
    const s = store();
    const save = async (k, v) => (k === 'bankCheckLines1' ? false : s.save(k, v));
    expect(await saveBankCloud({ lines }, save)).toBe(false);
    expect(s.docs.has('bankCheck')).toBe(false);
  });

  it('names records in plain words', () => {
    expect(settingLabel('bankCheck')).toBe('bank check');
    expect(settingLabel('bankCheckLines3')).toBe('bank check');
    expect(settingLabel('taxCenter')).toBe('Tax Centre');
    expect(settingLabel('someNewThing')).toBe('some new thing');
  });
});
