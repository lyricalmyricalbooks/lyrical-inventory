// Browser entry for the phone screenshot rig: boots the real app against the
// shared fake cloud (tests/helpers/fake-cloud.js) with demo books, signed in
// as the publisher, and offline. Sets window.__shotsReady when the books have
// loaded; capture.mjs waits on it.
import { createFakeCloud, installFakeFirebase, signInAsPublisher } from '../../tests/helpers/fake-cloud.js';
import { installFakeWebsite } from './fake-website.js';
import { demoBooks, demoStates, demoSettings, demoLocalStorage, demoLocalStorageExtra, demoReconPayments } from './seed.js';

// ?shared=1: several browsers on one shop (scripts/e2e/two-devices.mjs). Opening it again is the same device, with what it kept.
const shared = new URLSearchParams(location.search).has('shared');
const openedBefore = shared && localStorage.getItem('shots-opened') === '1';

if (!openedBefore) try {
  localStorage.clear();
  // The walks and pictures made before the phone app look at the old layout. ?ls=lm:phone-view=new opens the phone app.
  localStorage.setItem('lm:phone-view', 'old');
  if (shared) localStorage.setItem('shots-opened', '1');
  // Opening the app once a day downloads a JSON backup; mark today's as done.
  localStorage.setItem('lm-last-backup-ts', String(Date.now()));
  for (const [k, v] of Object.entries({ ...demoLocalStorage, ...demoLocalStorageExtra })) localStorage.setItem(k, v);
  // capture.mjs --storage=key=value,… : extra device settings for one run
  // (e.g. allConGrouped=1 to shoot All books grouped by book).
  for (const pair of new URLSearchParams(location.search).getAll('ls')) {
    const at = pair.indexOf('=');
    if (at > 0) localStorage.setItem(pair.slice(0, at), pair.slice(at + 1));
  }
  // --session=key=value,… : per-visit choices kept in sessionStorage
  // (e.g. lm-con-section=ledger for the Consignment Ledger tab on a phone).
  for (const pair of new URLSearchParams(location.search).getAll('ss')) {
    const at = pair.indexOf('=');
    if (at > 0) sessionStorage.setItem(pair.slice(0, at), pair.slice(at + 1));
  }
} catch { /* storage unavailable */ }

// A device with no network: the app's own fetches fail the way they do offline.
window.fetch = () => Promise.reject(new Error('network disabled in phone-shots'));
window.open = () => null;

// ?big=1: a busy shop's volume of rows for speed checks (npm run perf). &years=10: that busy for ten years.
const big = new URLSearchParams(location.search).has('big') ? await import('../perf/big-seed.js') : null;
if (big) {
  const years = Number(new URLSearchParams(location.search).get('years'));
  big.inflateStates(demoStates, { years: years || 2 });
  // Ten years of sales need as many books printed, or there is nothing left to sell.
  if (years) for (const b of demoBooks) b.maxPrint += demoStates[b.id].hist.reduce((n, h) => n + h.qty, 0) + 20 * demoStates[b.id].ledger.length;
  demoSettings.taxCenter = big.inflateTaxCenter(demoSettings.taxCenter);
  try { localStorage.setItem('lyrical-bank-check-v1:publisher', JSON.stringify({ lines: big.bankLines() })); } catch { /* storage full */ }
}

// ?empty=1: a shop with its books typed in and nothing else yet, to judge the empty screens.
const bare = new URLSearchParams(location.search).has('empty');
if (bare) {
  for (const st of Object.values(demoStates)) Object.assign(st, { stores: [], ledger: [], hist: [], invoices: [], expenses: [] });
  demoSettings.taxCenter = { settings: demoSettings.taxCenter.settings };
}

const cloud = createFakeCloud(demoBooks, demoStates);
// Tax Centre settings, read at sign-in by loadTaxCenter (src/main.js:4206).
for (const [key, value] of Object.entries(demoSettings)) cloud.settings[key] = value;
window.__shotsCloud = cloud;

// main.js first: it is what installs the Test Profile's own storage and the fault reporter.
const started = await import('../../src/main.js');
const main = (await import('../../tests/helpers/app-names.js')).appNames(started);
window.__shotsMain = main;
// The app's one door to the cloud, with the made-up records behind it. The walk-throughs (scripts/e2e) change what it answers.
const { cloud: door } = await import('../../src/data/cloud.js');
window.__shotsDoor = door;
const real = { ...door };
installFakeFirebase(door, cloud);
if (shared) {
  const { joinSharedCloud, stockSharedCloud } = await import('./shared-cloud.js');
  await stockSharedCloud(window.__sharedCloudServer, demoStates);
  joinSharedCloud(window.__sharedCloudServer);
  for (const name of ['saveBook', 'loadBook', 'watchBook', 'baseFor', 'deleteBook']) door[name] = real[name];
  for (const b of demoBooks) real.setBookMoved(b.id, true);
}
// The shop's website, quiet until a script pushes an order (scripts/e2e/website-order.mjs).
installFakeWebsite(window, door, cloud);
door.auth.currentUser = { uid: 'publisher' };
await signInAsPublisher();

const deadline = Date.now() + 15000;
while (demoBooks.some(b => !main.states[b.id])) {
  if (Date.now() > deadline) throw new Error('phone-shots: demo books never loaded');
  await new Promise(r => setTimeout(r, 25));
}
// Payments only exist after a live Stripe sync; stand in for one.
window._reconPayments = bare ? [] : demoReconPayments;
// An artist's sale waiting for approval only arrives through the live
// submissions watch (window.authorSubmissions, filled by Firebase), so stand in
// for one, then repaint History with it.
window.authorSubmissions = bare ? {} : { harbour: { sales: { demoArt8: { data: JSON.stringify({ num: 'ART-0008', chan: 'Direct', qty: 1, price: 24, date: '2026-10-08', notes: 'Sold at the Saturday market' }) } } } };
main.renderHist?.();
window.__shotsReady = true;
