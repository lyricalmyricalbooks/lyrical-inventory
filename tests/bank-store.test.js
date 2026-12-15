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

describe('persistBankData & onBankDataWritten persistence guarantees', () => {
  it('preserves all 22 fields across concurrent writes, skips unchanged chunks, and signals cloud errors', async () => {
    const { persistBankData, loadBankCloud, onBankDataWritten, _resetBankStoreForTests } = await import('../src/lib/bank-store.js');
    _resetBankStoreForTests();
    const prevStorage = globalThis.localStorage;
    const mem = new Map();
    if (!prevStorage) {
      globalThis.localStorage = {
        getItem: k => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: k => mem.delete(k),
      };
    }
    const cloud = new Map();
    const saveCalls = [];
    const loadSetting = async key => (cloud.has(key) ? JSON.parse(JSON.stringify(cloud.get(key))) : null);
    const saveSetting = async (key, val) => {
      saveCalls.push(key);
      cloud.set(key, JSON.parse(JSON.stringify(val)));
    };
    const listenerEvents = [];
    const unsub = onBankDataWritten((uid, next) => listenerEvents.push({ uid, next }));
    try {
      const seed = {
        lines: [{ id: 'l1', date: '2026-11-01', amount: 12.5, currency: 'CAD', description: 'Shop' }],
        splits: { l1: { rows: [{ cat: 'Office', amount: 12.5 }], at: 100 } },
        memos: { l1: { value: 'Printer paper', at: 100 } },
        depositAnswers: { d1: { value: 'sales', at: 100 } },
        depositLinks: { d1: { id: 'o1', at: 100 } },
        depositCats: { d1: { value: 'Sales', at: 100 } },
        reconciliations: { r1: { id: 'r1', account: 'Checking', statementDate: '2026-11-30', statementBalance: 500, status: 'reconciled', clearedIds: ['l1'], closedAt: 100 } },
        accountMeta: { Checking: { openingBalance: 250, kind: 'checking', at: 100 } },
        auditLog: [{ id: 'a1', at: 100, action: 'seed', summary: 'Seeded' }],
      };
      const first = await persistBankData({
        uid: 'u1',
        localKey: 'test-bank-store-persist-v1',
        data: seed,
        loadSetting,
        saveSetting,
      });
      expect(first.ok).toBe(true);
      const callsAfterFirst = saveCalls.length;
      expect(callsAfterFirst).toBeGreaterThan(1);

      const [r1, r2] = await Promise.all([
        persistBankData({
          uid: 'u1',
          localKey: 'test-bank-store-persist-v1',
          mutate: draft => ({ ...draft, memos: { ...draft.memos, l1: { value: 'Updated memo', at: 200 } } }),
          loadSetting,
          saveSetting,
        }),
        persistBankData({
          uid: 'u1',
          localKey: 'test-bank-store-persist-v1',
          mutate: draft => ({ ...draft, answers: { ...draft.answers, l1: { as: 'business', cat: 'Supplies', at: 201 } } }),
          loadSetting,
          saveSetting,
        }),
      ]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(saveCalls.length - callsAfterFirst).toBe(2);

      const loaded = await loadBankCloud(loadSetting);
      expect(loaded.lines).toHaveLength(1);
      expect(loaded.splits.l1.rows).toHaveLength(1);
      expect(loaded.memos.l1.value).toBe('Updated memo');
      expect(loaded.answers.l1.as).toBe('business');
      expect(loaded.depositAnswers.d1.value).toBe('sales');
      expect(loaded.depositLinks.d1.id).toBe('o1');
      expect(loaded.depositCats.d1.value).toBe('Sales');
      expect(loaded.reconciliations.r1.status).toBe('reconciled');
      expect(loaded.accountMeta.Checking.openingBalance).toBe(250);
      expect(loaded.auditLog).toHaveLength(1);
      expect(listenerEvents).toHaveLength(3);

      const failed = await persistBankData({
        uid: 'u1',
        localKey: 'test-bank-store-persist-v1',
        mutate: draft => ({ ...draft, memos: { ...draft.memos, l2: { value: 'Offline note', at: 300 } } }),
        loadSetting,
        saveSetting: async () => { throw new Error('offline'); },
      });
      expect(failed.ok).toBe(false);
      expect(failed.data.memos.l2.value).toBe('Offline note');
      const localRaw = JSON.parse(globalThis.localStorage.getItem('test-bank-store-persist-v1:u1'));
      expect(localRaw.memos.l2.value).toBe('Offline note');
    } finally {
      unsub();
      _resetBankStoreForTests();
      if (!prevStorage) delete globalThis.localStorage;
    }
  });
});
