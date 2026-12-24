// A label that was bought, or an email that was sent, stays a success even when the note about it can't be saved.
import { describe, expect, it, vi } from 'vitest';
import { runIdempotent } from '../src/idempotency.js';

function makeDb({ failSave = false } = {}) {
  let doc = null;
  const ref = {
    set: async (v) => { if (failSave) throw new Error('unavailable'); doc = v; },
    delete: async () => { doc = null; },
  };
  return {
    collection: () => ({ doc: () => ref }),
    runTransaction: (fn) => fn({ get: async () => ({ exists: !!doc, data: () => doc }), set: (_ref, v) => { doc = v; } }),
    peek: () => doc,
  };
}

describe('runIdempotent when its own note fails', () => {
  it('hands back the bought label and keeps the key claimed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = makeDb({ failSave: true });
    const buy = vi.fn(async () => ({ ok: true, trackingPin: '1' }));
    await expect(runIdempotent('shipping', 'k1', buy, { db })).resolves.toEqual({ replayed: false, value: { ok: true, trackingPin: '1' } });
    expect(db.peek().state).toBe('in_progress');
    await expect(runIdempotent('shipping', 'k1', buy, { db })).rejects.toThrow(/already being processed/);
    expect(buy).toHaveBeenCalledTimes(1);
  });

  it('a purchase that failed can be tried again', async () => {
    const db = makeDb();
    await expect(runIdempotent('shipping', 'k2', async () => { throw new Error('no'); }, { db })).rejects.toThrow('no');
    await expect(runIdempotent('shipping', 'k2', async () => 7, { db })).resolves.toEqual({ replayed: false, value: 7 });
    await expect(runIdempotent('shipping', 'k2', async () => 8, { db })).resolves.toEqual({ replayed: true, value: 7 });
  });
});
