import { cloud } from '../data/cloud.js';

// A write is durable locally before it can be offered to the server.
// A stale revision never wins by clock order or by automatically retrying.
// The one exception is the practice's own progress: nothing there is anyone's work, so the newest shared copy is simply
// taken. Kept as a clash it stopped every later practice on that device with a message about a copy nobody can review.
const isPractice = (payload) => JSON.parse(payload).kind === 'practice';

export function journal(uid, authorized, desk = cloud.desk) {
  const ready = new Promise((resolve, reject) => {
    const req = indexedDB.open('lm-agent-v1:' + uid, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('records', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const check = () => {
    if (!authorized()) throw Error('Publisher session changed');
  };
  const records = new Map();
  async function write(record, expected) {
    const db = await ready;
    check();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      const get = store.get(record.id);
      get.onsuccess = () => {
        if (get.result?.version !== expected || !authorized()) {
          tx.abort();
          return;
        }
        store.put(record);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(Error('Work changed in another tab. Reload before continuing.'));
    });
    records.set(record.id, record);
  }
  async function load() {
    const db = await ready;
    const rows = await new Promise((resolve, reject) => {
      const req = db.transaction('records').objectStore('records').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    check();
    for (const r of rows) records.set(r.id, r);
  }
  async function save(data) {
    const old = records.get(data.id);
    if (old?.conflict && !isPractice(old.payload)) throw Error('Review the newer copy before editing.');
    const payload = JSON.stringify({ ...data, dirty: undefined, conflict: undefined, updated: Date.now() });
    if (new Blob([payload]).size > 290000) throw Error('This review is too large. Choose one title.');
    await write(
      { id: data.id, revision: old?.revision || 0, payload, dirty: true, version: crypto.randomUUID() },
      old?.version,
    );
  }
  // A claim must reach the server before the approval handler can run.
  // No network request or business side effect occurs inside the transaction.
  async function claim(receipt, proposalId) {
    if (!desk || !navigator.onLine) throw Error('Reconnect to approve this shared change. Your draft is saved.');
    check();
    const payload = JSON.stringify({ ...receipt, updated: Date.now() });
    const proposal = records.get(proposalId);
    if (!proposal || proposal.dirty || proposal.conflict || JSON.parse(proposal.payload).status !== 'open')
      throw Error('Wait for the proposal to sync and review its latest version.');
    const row = await desk.push(uid, { id: receipt.id, revision: 0, payload }, proposal);
    check();
    if (row.payload !== payload || row.revision !== 1 || records.has(row.id))
      throw Error('Already under review on another device. Check Activity.');
    await write({ ...row, version: crypto.randomUUID() });
  }
  async function sync(pull = true) {
    if (!desk || !navigator.onLine) return;
    check();
    for (const r of [...records.values()]) {
      if (!r.dirty || r.conflict) continue;
      const remote = await desk.push(uid, r);
      await write(
        {
          ...remote,
          version: crypto.randomUUID(),
          ...(remote.payload !== r.payload && !isPractice(r.payload) ? { conflict: r.payload } : {}),
        },
        r.version,
      );
    }
    if (!pull) return;
    for (const r of await desk.pull(uid)) {
      const old = records.get(r.id);
      if (!old?.dirty && !old?.conflict && (!old || old.revision < r.revision))
        await write({ ...r, version: crypto.randomUUID() }, old?.version);
    }
  }
  // Never let a cloud acknowledgement race the next local draft of that row.
  let writes = Promise.resolve();
  const queue = fn => (...args) => {
    const pending = writes.then(() => fn(...args));
    writes = pending.catch(() => {});
    return pending;
  };
  return {
    load,
    save: queue(save),
    sync: queue(sync),
    claim: queue(claim),
    list: () =>
      [...records.values()].map((r) => ({ ...JSON.parse(r.payload), conflict: r.conflict, dirty: r.dirty })),
    async acceptRemote(id) {
      const old = records.get(id);
      if (old?.conflict) await write({ ...old, conflict: null, version: crypto.randomUUID() }, old.version);
    },
  };
}
