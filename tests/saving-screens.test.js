// What the app says while books save, and the choice it offers when two devices changed the same record: driven through the
// real save path (src/core) and the real page, with a pretend cloud.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { SYNC_CONFLICTS_KEY } from '../src/lib/sync-conflicts.js';

const BOOK = 'harbour';
const SALE = { uid: 'u-1', num: 'S-1', chan: 'Website', qty: 1, price: 40, date: '2026-03-01', cur: 'CAD', note: 'here' };
const $ = (id) => document.getElementById(id);
const keep = (id, json) => { app.cloud.books[id] = json; return { ok: true }; };
let app;
const sell = (extra = {}) => { app.main.states[BOOK].hist.unshift({ ...SALE, ...extra }); return app.main.saveState(BOOK); };

beforeAll(async () => { app = await loadApp({ books: [makeBook({ id: BOOK })] }); }, 30000);
beforeEach(() => app.resetBook(BOOK, {}));
afterEach(async () => {
  app.cloud.saveImpl = keep;
  app.setOnline(true);
  await app.settle(20);
});

describe('what the app says about saving', () => {
  it('says Offline the moment the connection drops, and Live when it is back', () => {
    app.setOnline(false);
    expect($('side-sync-text').textContent).toBe('Offline');
    expect($('sync-chip').hidden).toBe(false);
    app.setOnline(true);
    expect($('side-sync-text').textContent).toBe('Live');
    expect($('sync-chip').hidden).toBe(true);
  });

  it('counts what is waiting, and clears once it has uploaded', async () => {
    app.setOnline(false);
    await sell();
    expect($('sync-chip').textContent).toMatch(/1 change/);
    expect($('fm-sync').textContent).toMatch(/1/);
    app.setOnline(true);
    await vi.waitFor(() => expect(app.cloud.savesFor(BOOK)).toHaveLength(1));
    await app.settle(10);
    expect($('sync-chip').hidden).toBe(true);
    expect(app.toast()).toMatch(/All changes synced/);
  });

  it('remembers when the cloud last heard from this device, for a save sent straight away and for one that waited', async () => {
    const lastUpload = () => Number(localStorage.getItem('lm-last-cloud-sync'));
    localStorage.removeItem('lm-last-cloud-sync');
    await sell();
    expect(lastUpload()).toBeGreaterThan(0);
    localStorage.removeItem('lm-last-cloud-sync');
    app.setOnline(false);
    await sell({ uid: 'u-2', num: 'S-2' });
    expect(lastUpload()).toBe(0);
    app.setOnline(true);
    await vi.waitFor(() => expect(lastUpload()).toBeGreaterThan(0));
  });

  it('offers to try again when a save fails, and the button sends it at once', async () => {
    app.cloud.saveImpl = () => { throw new Error('no signal'); };
    await sell();
    await app.settle(10);
    expect($('sync-chip').classList.contains('is-failed')).toBe(true);
    expect(app.toast()).toMatch(/Save failed/);
    app.cloud.saveImpl = keep;
    $('sync-chip-action').click();
    await app.settle(20);
    expect($('sync-chip').hidden).toBe(true);
    expect(JSON.parse(app.cloud.books[BOOK]).hist.map((h) => h.num)).toEqual(['S-1']);
  });
});

describe('a record changed on two devices at once', () => {
  /** A save the cloud joins with another device's: this device's version of the sale is kept, the other one set aside. */
  async function clash() {
    app.cloud.saveImpl = (id, json) => {
      keep(id, json);
      const mine = JSON.parse(json).hist[0];
      return { ok: true, merged: true, state: JSON.parse(json), conflicts: [{ part: 'hist', key: 'uid:u-1', local: mine, remote: { ...mine, note: 'there', price: 55 } }] };
    };
    await sell();
    app.cloud.saveImpl = keep;
    $('sync-review-open').click();
  }
  const buttons = () => [...document.querySelectorAll('#sync-conflicts-body .sc-item button')];
  const press = async (words) => { buttons().find((b) => b.textContent.includes(words)).click(); await app.settle(20); };

  beforeEach(() => localStorage.removeItem(SYNC_CONFLICTS_KEY));

  it('flags it, and keeping this version changes nothing', async () => {
    await clash();
    expect(app.toast()).toMatch(/1 record was changed on two devices/);
    expect($('sync-review-kicker').textContent).toBe('Needs review');
    expect(buttons()).toHaveLength(2);
    await press("Keep this device's version");
    expect($('sync-review-kicker').textContent).toBe('All clear');
    expect(app.main.states[BOOK].hist[0].price).toBe(40);
  });

  it('puts the other version back with every total worked out again, and saves it', async () => {
    await clash();
    await press("Use the other device's version");
    expect(app.main.states[BOOK].hist[0]).toMatchObject({ price: 55, note: 'there' });
    expect(app.main.states[BOOK].revenue).toBe(55);
    expect(JSON.parse(app.cloud.books[BOOK]).revenue).toBe(55);
    expect($('sync-review-kicker').textContent).toBe('All clear');
  });
});
