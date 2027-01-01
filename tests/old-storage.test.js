import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { findOldOnly, OLD_SETTING_KEYS } from '../src/lib/old-storage.js';
import { BANK_KEY, BANK_LINES_KEY } from '../src/lib/bank-store.js';

function stores({ old = {}, now = {}, list = [] }) {
  const has = (from, kind, id) => (from[kind] || []).includes(id);
  return {
    bookIds: ['b1'],
    oldHas: async (kind, id) => has(old, kind, id),
    newHas: async (kind, id) => has(now, kind, id),
    backupIds: async () => list,
    oldEntries: async (bookId, type) => (old.entries || {})[type] || null,
    newEntryIds: async (bookId, type) => (now.entries || {})[type] || [],
  };
}

describe('what only the old storage has', () => {
  it('names the settings, listed backups and entries the new storage lacks', async () => {
    const left = await findOldOnly(stores({
      old: { settings: ['catalog', 'mailingList'], backups: ['sb-1', 'sb-2'], entries: { sales: { s1: { data: 'a' }, s2: { data: 'b' } } } },
      now: { settings: ['catalog', 'openCalls'], backups: ['sb-2'], entries: { sales: ['s2'] } },
      list: ['sb-1', 'sb-2', 'sb-3'],
    }));
    expect(left).toEqual({ settings: ['mailingList'], backups: ['sb-1'], entries: [{ bookId: 'b1', type: 'sales', id: 's1', data: 'a' }] });
  });

  it('fails when a read fails, instead of saying nothing is left', async () => {
    const offline = { ...stores({}), oldHas: async () => { throw new Error('offline'); } };
    await expect(findOldOnly(offline)).rejects.toThrow('offline');
  });

  it('looks for every setting the app reads', () => {
    const files = dir => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap(f => (f.isDirectory() ? files(path.join(dir, f.name)) : f.name.endsWith('.js') ? [path.join(dir, f.name)] : []));
    const used = new Set([BANK_KEY, `${BANK_LINES_KEY}1`]);
    for (const file of files(path.resolve(import.meta.dirname, '../src'))) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/_fb(?:Load|Save)Settings(?:\?\.)?\('(\w+)'/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter(key => !OLD_SETTING_KEYS.includes(key))).toEqual([]);
  });
});
