// Reliability round 5: saying when a device is running out of room for the app.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QUICK_SAVE_LIMIT_BYTES, checkDeviceSpace, describeDeviceSpace, quickSaveBytes, sizeWords } from '../src/lib/device-space.js';
import { logNotification, readNotificationLog } from '../src/lib/notification-log.js';
import { appAlertEntries, clearAppAlerts } from '../src/lib/app-alert.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function store(entries = {}) {
  const keys = Object.keys(entries);
  return { length: keys.length, key: i => keys[i], getItem: k => entries[k] ?? null, setItem: (k, v) => { entries[k] = v; } };
}

describe('room for the app', () => {
  it('says nothing while there is plenty of room', () => {
    expect(describeDeviceSpace({ usage: 1 * GB, quota: 10 * GB, quickSave: MB })).toBeNull();
    expect(describeDeviceSpace({})).toBeNull();
  });

  it('warns calmly past four-fifths, and firmly when nearly full', () => {
    const tight = describeDeviceSpace({ usage: 8.5 * GB, quota: 10 * GB });
    expect(tight).toMatchObject({ id: 'device-space', tone: 'offline', title: 'This device is running low on room for the app' });
    expect(tight.detail).toMatch(/8\.5 GB of the 10 GB .* \(85%\)/);
    const full = describeDeviceSpace({ usage: 9.8 * GB, quota: 10 * GB });
    expect(full).toMatchObject({ tone: 'failed', title: 'This device is out of room for the app' });
    expect(full.detail).toMatch(/Connect to the internet so they upload/);
  });

  it('checks actual headroom and cleans up only its own probe', async () => {
    const data = { pending: 'x'.repeat(QUICK_SAVE_LIMIT_BYTES / 2) };
    const storage = store(data);
    storage.removeItem = key => { delete data[key]; };
    let limit = Infinity;
    storage.setItem = (key, value) => {
      if (value.length > limit) throw Object.assign(new Error(), { name: 'QuotaExceededError' });
      data[key] = value;
    };
    const check = () => checkDeviceSpace({ nav: null, store: storage });
    limit = 0;
    expect(await check()).toMatchObject({ tone: 'failed' });
    limit = 10000;
    expect(await check()).toMatchObject({ tone: 'offline' });
    limit = Infinity;
    expect(await check()).toBeNull();
    expect(Object.keys(data)).toEqual(['pending']);
    expect(data.pending.length).toBe(QUICK_SAVE_LIMIT_BYTES / 2);
  });

  it('retires stale storage notices without clearing other news', async () => {
    const items = {};
    vi.stubGlobal('localStorage', store(items));
    try {
      logNotification({ id: 'orders', title: 'An order' });
      logNotification({ id: 'device-space', title: 'Old warning' });
      await checkDeviceSpace({ nav: null, store: store() });
      expect(readNotificationLog().map(item => item.kind)).toEqual(['orders']);
    } finally { vi.unstubAllGlobals(); }
  });

  it('measures the quick-save space as the browser counts it', () => {
    expect(quickSaveBytes(store({ ab: 'cdef' }))).toBe(12);
    expect(quickSaveBytes(null)).toBe(0);
    expect(quickSaveBytes({ get length() { throw new Error('blocked'); } })).toBe(0);
  });

  it('writes sizes in words', () => {
    expect(sizeWords(640 * MB)).toBe('640 MB');
    expect(sizeWords(1.25 * GB)).toBe('1.3 GB');
    expect(sizeWords(12 * GB)).toBe('12 GB');
    expect(sizeWords(10)).toBe('1 KB');
  });
});

describe('the twice-a-day look', () => {
  beforeEach(() => clearAppAlerts());

  it('raises the card, asks the browser to keep the app’s data, and takes the card down once there is room', async () => {
    const persist = vi.fn(async () => true);
    const nav = { storage: { estimate: async () => ({ usage: 9 * GB, quota: 10 * GB }), persist } };
    await checkDeviceSpace({ nav, store: store() });
    expect(appAlertEntries().some(e => e.id === 'device-space')).toBe(true);
    expect(persist).toHaveBeenCalled();
    nav.storage.estimate = async () => ({ usage: GB, quota: 10 * GB });
    await checkDeviceSpace({ nav, store: store() });
    expect(appAlertEntries().some(e => e.id === 'device-space')).toBe(false);
  });

  it('copes with a browser that can’t say', async () => {
    const nav = { storage: { estimate: async () => { throw new Error('nope'); } } };
    await expect(checkDeviceSpace({ nav, store: store() })).resolves.toBeNull();
    await expect(checkDeviceSpace({ nav: null, store: null })).resolves.toBeNull();
  });
});
