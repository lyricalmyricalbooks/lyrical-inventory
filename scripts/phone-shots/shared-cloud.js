// One cloud for several browsers, so two phones can be tried on the same shop (scripts/e2e/two-devices.mjs). The records
// live in the walk-through's own process (scripts/e2e/shared-cloud.mjs); this is the page's side: the few Firestore calls
// the app makes to read, save and watch a book, answering the way Firestore does. The app's own saving and joining code
// (src/data/firebase/books.js) runs for real on top of it.
import { splitState } from '../../src/lib/merge-state.js';

const pathOf = (ref) => String(ref?.__stub || '').replace(/^(doc|col):/, '');
const noSignal = () => Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });

/** @param {(ask: string, what?: any) => Promise<any>} server what the walk-through's process answers */
export function joinSharedCloud(server) {
  const ask = async (name, what) => {
    if (!navigator.onLine) throw noSignal();
    const answer = await server(name, what);
    if (answer?.lost) throw noSignal();
    return answer;
  };
  const docSnap = (path, found) => ({
    id: path.split('/').pop(), ref: { __stub: 'doc:' + path }, exists: () => !!found, data: () => found?.data,
  });
  const colSnap = (col, rows) => {
    const docs = rows.map(([path, found]) => docSnap(path, found));
    return { docs, size: docs.length, empty: !docs.length, forEach: (f) => docs.forEach(f) };
  };
  const readCol = async (col) => colSnap(col, await ask('list', col));
  const watching = new Set();
  const tell = (one) => readCol(one.col).then((snap) => { if (watching.has(one)) one.cb(snap); }).catch(() => { /* no signal: told when it is back */ });
  window.__sharedCloudMoved = (cols) => watching.forEach((one) => { if (cols.includes(one.col)) tell(one); });
  window.addEventListener('online', () => watching.forEach(tell));

  const writer = (sets) => ({
    set(ref, data) { sets.push([pathOf(ref), data]); return this; },
    update() { return this; },
    delete(ref) { sets.push([pathOf(ref), null]); return this; },
  });
  globalThis.__firebaseStub.firestore = {
    getDocs: (ref) => readCol(pathOf(ref)),
    getDoc: async (ref) => docSnap(pathOf(ref), await ask('get', pathOf(ref))),
    getDocFromServer: async (ref) => docSnap(pathOf(ref), await ask('get', pathOf(ref))),
    setDoc: (ref, data) => ask('commit', { seen: {}, sets: [[pathOf(ref), data]] }),
    deleteDoc: (ref) => ask('commit', { seen: {}, sets: [[pathOf(ref), null]] }),
    writeBatch: () => {
      const sets = [];
      return { ...writer(sets), commit: () => ask('commit', { seen: {}, sets }) };
    },
    // Refused, and run again on the newer copy, when a record it read has changed since.
    runTransaction: async (_fs, fn) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const seen = {};
        const sets = [];
        const out = await fn({
          ...writer(sets),
          get: async (ref) => {
            const path = pathOf(ref);
            const found = await ask('get', path);
            seen[path] = found?.version ?? 0;
            return docSnap(path, found);
          },
        });
        if (!(await ask('commit', { seen, sets })).changedSince) return out;
      }
      throw Object.assign(new Error('Transaction failed: too much contention'), { code: 'aborted' });
    },
    onSnapshot: (ref, ...rest) => {
      const one = { col: pathOf(ref), cb: rest.find((a) => typeof a === 'function') };
      watching.add(one);
      tell(one);
      return () => watching.delete(one);
    },
  };
}

/** The demo books, put in the shared cloud by the first browser that opens the shop. */
export async function stockSharedCloud(server, states) {
  const sets = Object.entries(states).flatMap(([id, state]) => Object.entries(splitState(JSON.parse(JSON.stringify(state))))
    .map(([part, value]) => [`books/${id}/data/${part}`, { data: JSON.stringify(value) }]));
  await server('stock', sets);
}
