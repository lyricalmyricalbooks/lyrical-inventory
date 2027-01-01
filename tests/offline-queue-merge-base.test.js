// A change made offline must be merged against the cloud copy it was made on,
// not the newest one. When the merge base moved under a queued change, another
// device's sale looked like our own starting point and the flush erased it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cloudSource } from './helpers/cloud-source.js';

describe('queueSync keeps the base a queued change was made on', () => {
  let waiting;
  let baseNow;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    const { cloud } = await import('../src/data/cloud.js');
    cloud.baseFor = () => ({ ...baseNow });
    waiting = await import('../src/core/waiting-changes.js');
  });

  it('records the current base on a first queued change', () => {
    baseNow = { hist: 'v1' };
    waiting.queueSync('b1', { n: 1 });
    expect(waiting.syncQueue[0].base).toEqual({ hist: 'v1' });
  });

  it('keeps the older base when a newer edit supersedes the queued one', () => {
    baseNow = { hist: 'v1' };
    waiting.queueSync('b1', { n: 1 });
    baseNow = { hist: 'v2-from-other-device' };
    waiting.queueSync('b1', { n: 2 });
    expect(waiting.syncQueue).toHaveLength(1);
    expect(waiting.syncQueue[0]).toMatchObject({ state: { n: 2 }, base: { hist: 'v1' } });
  });

  it('still asks for the upload when the device refuses to keep the change', () => {
    const send = vi.fn();
    waiting.whenChangesWait(send);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    waiting.queueSync('b1', { n: 1 });
    full.mockRestore();
    expect(send).toHaveBeenCalledOnce();
    expect(waiting.syncQueue).toHaveLength(1);
  });
});

describe('saveBook fixes its merge base before reading the server', () => {
  const start = cloudSource.indexOf('export const saveBook = async (');
  const body = cloudSource.slice(start, cloudSource.indexOf('\n};', start));

  it('takes the caller\'s base, or a copy of the current one, before the await', () => {
    const baseAt = body.indexOf('const base = opts.base || { ...hashes }');
    expect(baseAt).toBeGreaterThan(-1);
    expect(baseAt).toBeLessThan(body.indexOf('await Promise.all'));
  });

  it('compares the server against that base, not the live one', () => {
    expect(body).toContain('mergerFor({ bookId, parts, hashes, dirty, base,');
    expect(cloudSource.slice(cloudSource.indexOf('function mergerFor('))).toContain('hasOwnProperty.call(base, p) ? base[p] : null');
  });
});
