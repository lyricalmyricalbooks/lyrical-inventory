// What the page a practice copy runs in can't do, answered before the app asks. The page is a sandboxed frame with no network:
// its storage may be missing, a download or a new window would be refused, and Back belongs to the page around it. Each of
// these says so in plain words instead. Loaded first, by entry.js.

/** @type {(text: string) => void} */
let tell = () => {};
/** How a message is shown, once the app is there to show it. @param {(text: string) => void} show */
export const showWith = (show) => { tell = show; };
/** Said a moment later, so it is what stays when the app says something of its own. @param {string} text */
export const notice = (text) => { setTimeout(() => tell(text), 60); };
export const NOTHING_SENT = 'Practice page: nothing was sent';

const set = (on, name, value) => { try { Object.defineProperty(on, name, { configurable: true, writable: true, value }); } catch { /* this browser won't let it go: the app copes, as it does on an old phone */ } };

// ── Storage: in memory, gone on reload ─────────────────
function memory() {
  const kept = new Map();
  return {
    getItem: (k) => (kept.has(String(k)) ? kept.get(String(k)) : null), setItem: (k, v) => { kept.set(String(k), String(v)); }, removeItem: (k) => { kept.delete(String(k)); },
    clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
  };
}
const device = memory(), keep = device.setItem;
// The practice copy is the phone app, so it stays in it.
device.setItem = (k, v) => { if (k === 'lm:phone-view') notice('Practice page: the old layout is only in the real app'); else keep(k, v); };
set(window, 'localStorage', device);
set(window, 'sessionStorage', memory());

/** As much of IndexedDB as src/data/device.js and the files that use it ask for. */
function memoryDb() {
  const dbs = new Map(), later = (fn) => setTimeout(fn, 0);
  const keyOf = (path, v, k) => JSON.stringify(path ? v[path] : k), realKey = (k) => JSON.parse(k);
  const names = (stores) => Object.assign([...stores.keys()], { contains: (n) => stores.has(n) });
  const handle = (stores) => ({
    get objectStoreNames() { return names(stores); }, close() {},
    createObjectStore(name, { keyPath = null } = {}) { stores.set(name, { path: keyPath, rows: new Map() }); return { createIndex() {} }; },
    transaction(_which, _mode) {
      const before = new Map([...stores].map(([n, s]) => [n, new Map(s.rows)])), tx = { oncomplete: null, onabort: null, onerror: null, error: null, objectStore: (name) => table(stores.get(name)), abort() { for (const [n, rows] of before) stores.get(n).rows = rows; done = true; later(() => tx.onabort?.({ target: tx })); } };
      let open = 0, done = false;
      const settle = () => later(() => { if (!open && !done) { done = true; tx.oncomplete?.({ target: tx }); } });
      const ask = (work) => { const r = { result: undefined, error: null, onsuccess: null, onerror: null }; open++; later(() => { r.result = work(); r.onsuccess?.({ target: r }); open--; settle(); }); return r; };
      const table = (s) => ({
        get: (k) => ask(() => structuredClone(s.rows.get(JSON.stringify(k)))), getAll: () => ask(() => [...s.rows.values()].map((v) => structuredClone(v))), getAllKeys: () => ask(() => [...s.rows.keys()].map(realKey)), count: () => ask(() => s.rows.size),
        put: (v, k) => ask(() => { s.rows.set(keyOf(s.path, v, k), v); return k; }), delete: (k) => ask(() => { s.rows.delete(JSON.stringify(k)); }), clear: () => ask(() => { s.rows.clear(); }), openCursor: () => ask(() => null),
      });
      settle();
      return tx;
    },
  });
  return {
    open(name) {
      const fresh = !dbs.has(name), stores = dbs.get(name) || new Map(), req = { result: handle(stores), error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      dbs.set(name, stores);
      later(() => { if (fresh) req.onupgradeneeded?.({ target: req }); req.onsuccess?.({ target: req }); });
      return req;
    },
    deleteDatabase(name) { dbs.delete(name); const r = { onsuccess: null }; later(() => r.onsuccess?.()); return r; },
  };
}
set(window, 'indexedDB', memoryDb());

// ── The phone app, whatever the frame's width ──────────
const ask = window.matchMedia?.bind(window);
set(window, 'matchMedia', (query) => {
  const real = ask?.(query);
  if (query !== '(max-width: 768px)' && real) return real;
  return { matches: query === '(max-width: 768px)', media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
});

// ── Back: the frame's own history, or one kept here when the frame has none ──
try { history.replaceState(history.state, '', location.href); } catch {
  const steps = [{ state: null, hash: '' }];
  let at = 0;
  const hashOf = (url) => { const s = String(url ?? ''), i = s.indexOf('#'); return i < 0 ? '' : s.slice(i); };
  const go = (by) => { const to = Math.max(0, Math.min(steps.length - 1, at + by)); if (to === at) return; at = to; setTimeout(() => dispatchEvent(new PopStateEvent('popstate', { state: steps[at].state })), 0); };
  set(window, 'history', {
    get state() { return steps[at].state; }, get length() { return steps.length; },
    pushState(state, _t, url) { steps.splice(at + 1, steps.length, { state, hash: hashOf(url) }); at++; }, replaceState(state, _t, url) { steps[at] = { state, hash: url === undefined ? steps[at].hash : hashOf(url) }; },
    back: () => go(-1), forward: () => go(1), go,
  });
}

// ── What would leave the page ──────────────────────────
set(window, 'open', () => { notice('Practice page: that would open in a new window'); return null; });
Object.defineProperty(window, '__tryGo', { set(url) { notice(/^mailto:/.test(url) ? 'Practice page: that would open your email' : 'Practice page: that would open another app or site'); } });
set(window, 'print', () => notice('Practice page: that would go to your printer'));
set(window, 'alert', (text) => notice(String(text)));
set(window, 'confirm', () => false);
set(window, 'prompt', () => null);
set(navigator, 'share', undefined);
set(navigator, 'serviceWorker', undefined);
set(navigator, 'mediaDevices', { getUserMedia: async () => { throw new DOMException('Practice page: the camera stays off', 'NotAllowedError'); }, enumerateDevices: async () => [] });
if ('Notification' in window) set(window, 'Notification', Object.assign(function Notification() {}, { permission: 'denied', requestPermission: async () => 'denied' }));

const outside = (/** @type {HTMLAnchorElement} */ a) => { try { const u = new URL(a.href, document.baseURI); return !['http:', 'https:', 'blob:', 'data:', 'about:'].includes(u.protocol) || (/^http/.test(u.protocol) && u.origin !== new URL(document.baseURI).origin); } catch { return false; } };
const stays = (/** @type {HTMLAnchorElement} */ a) => { notice(a.hasAttribute('download') ? 'Practice page: that file would be saved to your phone' : a.href.startsWith('mailto:') ? 'Practice page: that would open your email' : 'Practice page: that would open another site'); };
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? /** @type {HTMLAnchorElement | null} */ (e.target.closest('a[href]')) : null;
  if (!a || (!a.hasAttribute('download') && !outside(a))) return;
  e.preventDefault(); e.stopImmediatePropagation(); stays(a);
}, true);
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download') || outside(this)) stays(this); else click.call(this); };

// A frame the app makes to print from, and a script or style it would fetch from elsewhere.
document.addEventListener('load', (e) => { if (e.target instanceof HTMLIFrameElement) try { set(e.target.contentWindow, 'print', window.print); } catch { /* not ours */ } }, true);
const away = (node) => { const url = node instanceof HTMLScriptElement ? node.getAttribute('src') : node instanceof HTMLLinkElement ? node.getAttribute('href') : ''; return !!url && /^(https?:)?\/\//.test(url); };
for (const name of ['appendChild', 'insertBefore']) {
  const real = Node.prototype[name];
  Node.prototype[name] = function (node, ...rest) { if (!away(node)) return real.call(this, node, ...rest); setTimeout(() => node.dispatchEvent(new Event('error')), 0); return node; };
}
for (const name of ['append', 'prepend']) {
  const real = Element.prototype[name];
  Element.prototype[name] = function (...nodes) { const here = nodes.filter((n) => !away(n)); for (const n of nodes) if (away(n)) setTimeout(() => n.dispatchEvent(new Event('error')), 0); return real.apply(this, here); };
}
