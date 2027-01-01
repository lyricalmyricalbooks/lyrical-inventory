// The Tax Centre (and the catalogue) are saved by merging with the cloud copy.
// Offline, that copy can't be read: the save used to write this device's whole
// copy anyway, which Firestore queued and sent on reconnect unmerged — wiping
// the expenses another device logged meanwhile — and it hung until then.
//
// Runs the real loadSettings / saveSettings against an
// in-memory Firestore (tests/helpers/fake-firestore.js).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createFakeFirestore } from './helpers/fake-firestore.js';

const store = createFakeFirestore();
const PATH = 'settings/taxCenter';
let online = true;
let door; // the cloud's door, with the real thing behind it
async function openTheDoor() {
  ({ cloud: door } = await import('../src/data/cloud.js'));
  await import('../src/firebase.js');
  door.moveApp();
}

const cloud = () => store.read(PATH);
// The kept copy is stored per signed-in account (anon in this harness).
const kept = () => Object.keys(localStorage).find(k => k.startsWith('lm-pending-setting:') && k.endsWith(':taxCenter')) || null;
const ids = tc => (tc.businessExpenses || []).map(e => e.id).sort();
const putCloud = tc => store.docs.set(PATH, { data: JSON.stringify(tc), ts: 1 });
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };

function goOffline() { online = false; store.setOffline(true); window.dispatchEvent(new Event('offline')); }
function goOnline() { online = true; store.setOffline(false); window.dispatchEvent(new Event('online')); }

beforeAll(async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
  store.install();
  await openTheDoor();
  document.body.innerHTML = '<div id="toast"></div>';
});

afterAll(() => store.uninstall());

beforeEach(async () => {
  goOnline();
  await settle();
  store.docs.clear();
  localStorage.clear();
});

const T0 = { businessExpenses: [{ id: 1, amount: 5 }], recurring: [], settings: {} };

describe('saving the Tax Centre with no connection', () => {
  it('does not write over another device\'s new expense when it reconnects', async () => {
    putCloud(T0);
    const phone = await door.loadSettings('taxCenter');

    goOffline();
    phone.businessExpenses.push({ id: 3, amount: 9, desc: 'phone receipt' });
    // Returns at once, rather than waiting for the connection.
    expect(await door.saveSettings('taxCenter', phone)).toBe(true);
    expect(ids(cloud())).toEqual([1]);

    // Meanwhile the desktop logs its own expense.
    putCloud({ ...T0, businessExpenses: [...T0.businessExpenses, { id: 2, amount: 40, desc: 'desktop receipt' }] });

    goOnline();
    await settle(20);
    expect(ids(cloud())).toEqual([1, 2, 3]);
  });

  it('keeps an offline change across a reload and merges it in on the next load', async () => {
    putCloud(T0);
    const phone = await door.loadSettings('taxCenter');
    goOffline();
    phone.businessExpenses.push({ id: 3, amount: 9 });
    await door.saveSettings('taxCenter', phone);
    expect(kept()).toBeTruthy();

    // The desktop adds one; the app reloads (a fresh copy of everything, so
    // nothing kept in memory) and loads again, back online.
    putCloud({ ...T0, businessExpenses: [...T0.businessExpenses, { id: 2, amount: 40 }] });
    online = true; store.setOffline(false); // no 'online' event: the old page is gone
    vi.resetModules();
    await openTheDoor();
    const loaded = await door.loadSettings('taxCenter');
    expect(ids(loaded)).toEqual([1, 2, 3]);
    await settle(20);
    expect(ids(cloud())).toEqual([1, 2, 3]);
    expect(kept()).toBeNull();
  });

  it('saves straight through when the cloud copy can be read', async () => {
    putCloud(T0);
    const tc = await door.loadSettings('taxCenter');
    tc.businessExpenses.push({ id: 4, amount: 1 });
    expect(await door.saveSettings('taxCenter', tc)).toBe(true);
    expect(ids(cloud())).toEqual([1, 4]);
    expect(kept()).toBeNull();
  });

  it('stops retrying, and says so, when the cloud refuses the kept change for good', async () => {
    putCloud(T0);
    const tc = await door.loadSettings('taxCenter');
    goOffline();
    tc.businessExpenses.push({ id: 5, amount: 2 });
    await door.saveSettings('taxCenter', tc);
    expect(kept()).toBeTruthy();

    const realSetDoc = store.api.setDoc;
    let attempts = 0;
    store.api.setDoc = () => { attempts++; return Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' })); };
    document.getElementById('toast').textContent = '';
    try {
      goOnline();
      await settle(20);
    } finally {
      store.api.setDoc = realSetDoc;
    }
    expect(attempts).toBe(1);
    expect(kept()).toBeNull();
    const said = document.getElementById('toast');
    expect(said.textContent).toMatch(/Could not save the Tax Centre/);
    expect(said.className).toContain('err');
  });

  it('sends the newest copy when a save and a reconnect retry overlap', async () => {
    putCloud(T0);
    const tc = await door.loadSettings('taxCenter');
    goOffline();
    tc.businessExpenses.push({ id: 6, amount: 3 });
    await door.saveSettings('taxCenter', tc);

    // Back online: the retry of the kept copy and a fresh save start together.
    goOnline();
    const newer = { ...tc, businessExpenses: [...tc.businessExpenses, { id: 7, amount: 4 }] };
    await door.saveSettings('taxCenter', newer);
    await settle(20);
    expect(ids(cloud())).toEqual([1, 6, 7]);
    expect(kept()).toBeNull();
  });
});
