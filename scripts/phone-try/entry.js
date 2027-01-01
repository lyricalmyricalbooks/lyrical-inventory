// The practice copy of the phone app: the real app, signed in as the publisher, on a made-up shop (data.js), in a page that
// can send nothing and keep nothing. build.mjs makes it; docs/phone-app.md says how.
import { NOTHING_SENT, notice, showWith } from './guards.js';
import { answerFrom, practiceFetch } from './answers.js';
import { tryBooks, tryKept, tryPayments, trySettings, tryStates, tryWebsite } from './data.js';
import { createFakeCloud, installFakeFirebase, signInAsPublisher } from '../../tests/helpers/fake-cloud.js';
import { installFakeWebsite } from '../phone-shots/fake-website.js';

window.fetch = practiceFetch;
for (const [k, v] of Object.entries(tryKept)) localStorage.setItem(k, v);

/** What only a server can do: never done here, and it says so. */
const SERVER_ONLY = ['callServer', 'connectReceiptGmail'];

async function start() {
  await import('../../src/main.js');
  const { cloud: door } = await import('../../src/data/cloud.js');
  const { BOOKS, states } = await import('../../src/core/store.js');
  const { showToast } = await import('../../src/lib/toast.js');
  showWith((text) => showToast(text, 'ok', 4200));
  answerFrom(() => ({ BOOKS, states }));
  const cloud = createFakeCloud(tryBooks, tryStates);
  Object.assign(cloud.settings, trySettings);
  installFakeFirebase(door, cloud);
  for (const name of SERVER_ONLY) door[name] = async () => { notice(NOTHING_SENT); throw new Error(NOTHING_SENT); };
  door.signOutOfCloud = () => { notice('Practice page: there is nobody to sign out'); return new Promise(() => {}); };
  const records = new Map();
  Object.assign(door, {
    auth: { currentUser: { uid: 'publisher' } }, getIdToken: async () => 'practice',
    desk: {
      async pull() { return [...records.values()]; },
      async push(_uid, r) { const now = records.get(r.id); if ((now?.revision || 0) !== r.revision) return now; const next = { id: r.id, revision: r.revision + 1, payload: r.payload }; records.set(r.id, next); return next; },
    },
  });
  const web = installFakeWebsite(window, door, cloud);
  web.status = tryWebsite((id) => new URL(`covers/${id}.jpg`, document.baseURI).href);
  // Every order is in already: the app asks, and hears that nothing is waiting.
  door.watchWebsiteOrders = (/** @type {any} */ cb) => { web.ordersCb = cb; setTimeout(web.deliver, 0); return () => {}; };
  await signInAsPublisher();
  window._reconPayments = tryPayments;
  for (let left = 400; left && tryBooks.some((b) => !states[b.id]); left--) await new Promise((r) => setTimeout(r, 25));
  window.__tryStock = (/** @type {string} */ id) => states[id]?.stock; // for the checks that open this page
  window.__tryReady = true;
}
void start().catch((e) => { console.error('The practice page could not start', e); });
