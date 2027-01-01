import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  openDatabase, readJson, readStoredList, storageGet, storageKeys, storageRead, storageRemove, storageSet, visitRead, visitRemove, visitSet, writeJson,
} from '../src/data/device.js';

const KEY = 'lm-test-stored-list';

describe('readStoredList', () => {
  beforeEach(() => localStorage.removeItem(KEY));

  it('returns the saved list', () => {
    localStorage.setItem(KEY, JSON.stringify([{ sheetsId: 'a' }, 2]));
    expect(readStoredList(KEY)).toEqual([{ sheetsId: 'a' }, 2]);
  });

  it('reads nothing saved as an empty list', () => {
    expect(readStoredList(KEY)).toEqual([]);
  });

  it('reads a corrupt or truncated value as an empty list', () => {
    localStorage.setItem(KEY, '[{"sheetsId":');
    expect(readStoredList(KEY)).toEqual([]);
  });

  it('reads a value that is not a list as an empty list', () => {
    for (const saved of ['null', '{}', '"text"', '3']) {
      localStorage.setItem(KEY, saved);
      expect(readStoredList(KEY)).toEqual([]);
    }
  });

  it('reads blocked storage as an empty list', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      expect(readStoredList(KEY)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('keeping things on this device', () => {
  const blocked = (method, run) => {
    const spy = vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('full'); });
    try { run(); } finally { spy.mockRestore(); }
  };
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('says whether it was kept, and never throws', () => {
    expect(storageSet(KEY, 'a')).toBe(true);
    expect(storageRead(KEY)).toBe('a');
    blocked('setItem', () => {
      expect(storageSet(KEY, 'b')).toBe(false);
      expect(writeJson(KEY, [1])).toBe(false);
      expect(visitSet(KEY, 'b')).toBe(false);
    });
    expect(storageGet(KEY, 'none')).toBe('a');
    expect(storageRemove(KEY)).toBe(true);
    expect(storageRead(KEY)).toBeNull();
    expect(storageGet(KEY, 'none')).toBe('none');
  });

  it('reads a record back, or the fallback when it is missing or damaged', () => {
    writeJson(KEY, { a: 1 });
    expect(readJson(KEY, null)).toEqual({ a: 1 });
    for (const saved of ['', '{"a":', '3', 'null']) {
      localStorage.setItem(KEY, saved);
      expect(readJson(KEY, 'fallback')).toBe('fallback');
    }
  });

  it('keeps a visit apart from the device', () => {
    visitSet(KEY, 'here');
    expect(storageRead(KEY)).toBeNull();
    expect(visitRead(KEY)).toBe('here');
    visitRemove(KEY);
    expect(visitRead(KEY)).toBeNull();
  });

  it('finds keys by how they start', () => {
    storageSet('fs_mode_a', 'true'); storageSet('fs_mode_b', 'false'); storageSet('other', '1');
    expect(storageKeys('fs_mode_').sort()).toEqual(['fs_mode_a', 'fs_mode_b']);
  });

  it('answers as empty when even looking at the storage is refused', () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    try {
      expect([storageRead(KEY), storageSet(KEY, 'a'), storageRemove(KEY), storageKeys('')]).toEqual([null, false, false, []]);
      expect(readJson(KEY, 'fallback')).toBe('fallback');
    } finally { Object.defineProperty(globalThis, 'localStorage', own); }
  });
});

describe('opening a database', () => {
  const browser = (have = []) => {
    const made = [];
    const result = { objectStoreNames: { contains: (n) => have.includes(n) }, createObjectStore: (n, o) => made.push([n, o]) };
    return { made, result, open: () => { const req = { result }; queueMicrotask(() => { req.onupgradeneeded(); req.onsuccess(); }); return req; } };
  };

  it('makes only the stores it does not have yet', async () => {
    const idb = browser(['old']);
    expect(await openDatabase('db', 2, { old: null, rows: 'id', files: null }, /** @type {any} */ (idb))).toBe(idb.result);
    expect(idb.made).toEqual([['rows', { keyPath: 'id' }], ['files', undefined]]);
  });

  it('rejects when the browser has none, or refuses', async () => {
    await expect(openDatabase('db', 1, {}, /** @type {any} */ (null))).rejects.toThrow();
    await expect(openDatabase('db', 1, {}, /** @type {any} */ ({ open() { throw new Error('blocked'); } }))).rejects.toThrow('blocked');
  });
});
