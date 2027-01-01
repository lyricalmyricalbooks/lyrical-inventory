// The way in to receipts before the file has arrived (src/features/receipts-door.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RECEIPT_WINDOW_NAMES } from '../src/lib/lazy-screen-names.js';

vi.mock('../src/lib/toast.js', () => ({ showToast: vi.fn() }));
beforeEach(() => vi.resetModules());

describe('the way in to receipts', () => {
  it('without a connection: says a receipt was not kept, counts none as waiting, and tries again when it is back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.doMock('../src/features/receipts.js', () => { throw new Error('Failed to fetch'); });
    const { whenReceiptsLoad, waitingReceipts, saveReceiptBestEffort } = await import('../src/features/receipts-door.js');
    const listen = vi.spyOn(window, 'addEventListener');
    const run = vi.fn();
    whenReceiptsLoad(run);
    expect(await saveReceiptBestEffort({}, 'General')).toMatchObject({ ref: '', storage: 'none', error: expect.stringContaining('connection') });
    expect(waitingReceipts().drafts).toEqual([]);
    await vi.waitFor(() => expect(listen).toHaveBeenCalledWith('online', expect.any(Function), { once: true }));
    expect(run).not.toHaveBeenCalled();
  });

  it('once it is here: runs what was waiting and passes everything on', async () => {
    const kept = { ref: 'local://a.pdf', storage: 'local' };
    vi.doMock('../src/features/receipts.js', () => ({
      ...Object.fromEntries(RECEIPT_WINDOW_NAMES.map(name => [name, () => {}])),
      saveReceiptBestEffort: async () => kept,
      reviewableReceiptDrafts: () => ({ drafts: ['waiting'] }),
    }));
    const { whenReceiptsLoad, waitingReceipts, saveReceiptBestEffort } = await import('../src/features/receipts-door.js');
    const run = vi.fn();
    whenReceiptsLoad(run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(waitingReceipts().drafts).toEqual(['waiting']);
    expect(await saveReceiptBestEffort({}, 'General')).toBe(kept);
  });
});
