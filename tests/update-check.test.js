// Reliability round 3: an app left open for days still hears about new versions.
import { describe, it, expect, vi } from 'vitest';
import { UPDATE_CHECK_EVERY_MS, UPDATE_CHECK_GAP_MS, startUpdateChecks, updateCheckDue } from '../src/lib/update-check.js';

function world({ online = true, visible = true } = {}) {
  const listeners = { win: {}, doc: {} };
  let intervalFn = null;
  let t = 1_000_000;
  const win = {
    setInterval: (fn, ms) => { intervalFn = fn; win.everyMs = ms; return 7; },
    clearInterval: vi.fn(),
    addEventListener: (k, fn) => { listeners.win[k] = fn; },
    removeEventListener: (k) => { delete listeners.win[k]; },
  };
  const doc = {
    visibilityState: visible ? 'visible' : 'hidden',
    addEventListener: (k, fn) => { listeners.doc[k] = fn; },
    removeEventListener: (k) => { delete listeners.doc[k]; },
  };
  const nav = { onLine: online };
  return {
    win, doc, nav, listeners,
    clock: () => t,
    advance: ms => { t += ms; },
    tick: () => intervalFn(),
  };
}

describe('when to look for a new version', () => {
  it('waits a quarter hour between looks, and never offline or off screen', () => {
    expect(updateCheckDue({ lastAt: 0, now: UPDATE_CHECK_GAP_MS })).toBe(true);
    expect(updateCheckDue({ lastAt: 0, now: UPDATE_CHECK_GAP_MS - 1 })).toBe(false);
    expect(updateCheckDue({ lastAt: 0, now: 1e12, online: false })).toBe(false);
    expect(updateCheckDue({ lastAt: 0, now: 1e12, visible: false })).toBe(false);
  });
});

describe('looking while the app stays open', () => {
  it('looks every hour', async () => {
    const w = world();
    const registration = { update: vi.fn(async () => {}) };
    startUpdateChecks(registration, w);
    expect(w.win.everyMs).toBe(UPDATE_CHECK_EVERY_MS);
    w.advance(UPDATE_CHECK_EVERY_MS);
    w.tick();
    await Promise.resolve();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('looks when the app comes back to the screen, but not straight after loading', async () => {
    const w = world();
    const registration = { update: vi.fn(async () => {}) };
    startUpdateChecks(registration, w);
    w.listeners.doc.visibilitychange();
    await Promise.resolve();
    expect(registration.update).not.toHaveBeenCalled();
    w.advance(UPDATE_CHECK_GAP_MS);
    w.listeners.doc.visibilitychange();
    w.listeners.win.focus(); // same moment: one look, not two
    await Promise.resolve();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('does not look while offline, and looks once the connection is back', async () => {
    const w = world({ online: false });
    const registration = { update: vi.fn(async () => {}) };
    startUpdateChecks(registration, w);
    w.advance(UPDATE_CHECK_EVERY_MS);
    w.tick();
    w.nav.onLine = true;
    w.listeners.win.online();
    await Promise.resolve();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('shrugs off a failed look', async () => {
    const w = world();
    const registration = { update: vi.fn(async () => { throw new Error('offline'); }) };
    startUpdateChecks(registration, w);
    w.advance(UPDATE_CHECK_EVERY_MS);
    expect(() => w.tick()).not.toThrow();
    await new Promise(r => setTimeout(r, 0));
  });

  it('offers a version set aside earlier again', () => {
    const w = world();
    const onStillWaiting = vi.fn();
    startUpdateChecks({ update: async () => {}, waiting: {} }, { ...w, onStillWaiting });
    w.advance(UPDATE_CHECK_EVERY_MS);
    w.tick();
    expect(onStillWaiting).toHaveBeenCalledWith(w.clock());
  });

  it('does nothing without a registration, and stops cleanly', () => {
    expect(startUpdateChecks(null)()).toBeUndefined();
    const w = world();
    const stop = startUpdateChecks({ update: async () => {} }, w);
    stop();
    expect(w.win.clearInterval).toHaveBeenCalledWith(7);
    expect(w.listeners.doc.visibilitychange).toBeUndefined();
  });
});
