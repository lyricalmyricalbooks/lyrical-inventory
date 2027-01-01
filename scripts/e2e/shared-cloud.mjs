// The cloud two browsers share in a walk-through: a handful of records in memory, told apart by version, and a way to drop
// the line at the worst moment. The page's side is scripts/phone-shots/shared-cloud.js.
import { joinStored } from '../../src/lib/stored-chunks.js';

export function createSharedCloud() {
  /** @type {Map<string, { version: number, data: any }>} */
  const docs = new Map();
  const pages = new Set();
  let version = 0;
  let stocked = false;
  /** The next save from a device: 'before' never arrives, 'after' arrives but its answer doesn't. */
  const dropNext = new Map();
  /** Devices whose line is so slow that nothing they send gets there. */
  const stuck = new Set();

  const answers = {
    get: (path) => docs.get(path) || null,
    list: (col) => [...docs].filter(([p]) => p.startsWith(col + '/') && !p.slice(col.length + 1).includes('/')),
    stock(sets) {
      if (stocked) return;
      stocked = true;
      sets.forEach(([path, data]) => docs.set(path, { version: ++version, data }));
    },
    commit({ seen, sets }, name) {
      const drop = dropNext.get(name);
      const aboutABook = sets.some(([p]) => p.startsWith('books/'));
      if (aboutABook && drop) dropNext.delete(name);
      if (aboutABook && drop === 'before') return { lost: true };
      if (Object.entries(seen).some(([p, v]) => (docs.get(p)?.version ?? 0) !== v)) return { changedSince: true };
      for (const [path, data] of sets) {
        if (data === null) docs.delete(path);
        else docs.set(path, { version: ++version, data });
      }
      const cols = [...new Set(sets.map(([p]) => p.slice(0, p.lastIndexOf('/'))))];
      for (const page of pages) page.evaluate((c) => window.__sharedCloudMoved?.(c), cols).catch(() => { /* that page has closed */ });
      return aboutABook && drop === 'after' ? { lost: true } : { ok: true };
    },
  };

  return {
    /** Before a device opens the app. `name` is how the walk-through speaks of it. */
    async connect(context, page, name) {
      pages.add(page);
      page.on('close', () => pages.delete(page));
      if (!context.__hasSharedCloud) await context.exposeFunction('__sharedCloudServer', (ask, what) => (stuck.has(name) ? new Promise(() => {}) : answers[ask](what, name)));
      context.__hasSharedCloud = true;
    },
    slowLine(name, slow) { if (slow) stuck.add(name); else stuck.delete(name); },
    dropNextSave(name, when) { dropNext.set(name, when); },
    /** Still waiting to drop a save: nothing was sent since. */
    stillToDrop: (name) => dropNext.has(name),
    /** One part of a book as the cloud holds it. */
    part(bookId, name) {
      const at = `books/${bookId}/data/${name}`;
      const d = docs.get(at);
      return d ? JSON.parse(joinStored(d.data, (i) => docs.get(`${at}@${i}`)?.data.data)) : null;
    },
  };
}
