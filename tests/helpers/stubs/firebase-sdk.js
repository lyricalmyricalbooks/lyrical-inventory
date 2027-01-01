// Inert stand-in for every https://www.gstatic.com/firebasejs/<version>/*.js
// module the app imports. vite.config.js's `test.alias` points all of them
// here with a version-agnostic regex, so a Firebase SDK bump never breaks it.
//
// Nothing in here talks to a network. src/firebase.js runs against these at
// import time (initializeApp, getAuth, initializeFirestore, ...) and defines
// its window._fb* functions on top of them; tests/helpers/load-app.js then
// replaces the ones a test cares about (_fbSave, _fbLoad, _fbLoadCatalog...)
// with in-memory fakes.
//
// Named exports are listed out rather than generated because ESM needs static
// names. A name the app imports that is missing here reads as `undefined`
// under vitest's module transform instead of failing to link, so add it when
// a newly imported SDK function is actually called during a test.

globalThis.__firebaseStub = globalThis.__firebaseStub || { authCallbacks: [] };

const noop = () => {};
const handle = (kind) => ({ __stub: kind });
const emptySnap = () => ({
  exists: () => false, data: () => undefined, val: () => null,
  docs: [], forEach: noop, size: 0, empty: true,
});

// firebase-app
export const initializeApp = () => handle('app');

// firebase-auth
// One shared object, so a suite can sign someone in by setting currentUser.
export const getAuth = () => (globalThis.__firebaseStub.auth ||= { __stub: 'auth', currentUser: null });
export class GoogleAuthProvider { addScope() {} setCustomParameters() {} }
export const signInWithPopup = async () => ({ user: null });
export const reauthenticateWithPopup = async () => ({ user: null });
export const signOut = async () => {};
// The app's startup waits on this. The harness decides who (if anyone) is
// signed in by calling the captured callback itself — see load-app.js.
export const onAuthStateChanged = (_auth, cb) => {
  globalThis.__firebaseStub.authCallbacks.push(cb);
  return noop;
};

// firebase-database (Realtime Database)
export const getDatabase = () => handle('rtdb');
export const ref = (_db, path) => handle('ref:' + (path || ''));
export const set = async () => {};
export const get = async () => emptySnap();
export const push = () => handle('push');
export const remove = async () => {};
export const onValue = () => noop;

// firebase-storage
export const getStorage = () => handle('storage');
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const deleteObject = async () => {};

// firebase-functions
export const getFunctions = () => handle('functions');
export const httpsCallable = () => async () => ({ data: null });
export const connectFunctionsEmulator = noop;

// firebase-firestore
export const initializeFirestore = () => handle('firestore');
export const getFirestore = () => handle('firestore');
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const doc = (...parts) => handle('doc:' + parts.slice(1).join('/'));
export const collection = (...parts) => handle('col:' + parts.slice(1).join('/'));
export const query = (ref) => ref;
export const where = () => handle('where');
export const limit = () => handle('limit');
export const documentId = () => handle('documentId');
// A suite that needs the real src/firebase.js read/write paths can set
// globalThis.__firebaseStub.firestore = { getDocs, getDocFromServer, ... } to
// answer them from its own in-memory store (see tests/helpers/fake-firestore.js).
const fsHook = (name, fallback) => (...args) => {
  const impl = globalThis.__firebaseStub.firestore && globalThis.__firebaseStub.firestore[name];
  return impl ? impl(...args) : fallback(...args);
};
export const setDoc = fsHook('setDoc', async () => {});
export const getDoc = fsHook('getDoc', async () => emptySnap());
export const getDocs = fsHook('getDocs', async () => emptySnap());
export const getDocFromServer = fsHook('getDocFromServer', async () => emptySnap());
export const getDocsFromServer = async () => emptySnap();
export const getDocFromCache = async () => emptySnap();
export const getDocsFromCache = async () => emptySnap();
export const deleteDoc = fsHook('deleteDoc', async () => {});
export const onSnapshot = fsHook('onSnapshot', () => noop);
export const writeBatch = fsHook('writeBatch', () => ({ set: noop, update: noop, delete: noop, commit: async () => {} }));
// Without a store-specific transaction, a transaction reads through the hooked
// getDocFromServer and commits its writes through the hooked writeBatch, so a
// suite that fakes those two still sees the code that now runs inside one.
export const runTransaction = fsHook('runTransaction', async (_fs, fn) => {
  const sets = [];
  const tx = {
    get: (ref) => getDocFromServer(ref),
    set: (ref, data) => { sets.push([ref, data]); return tx; },
    update: () => tx,
    delete: () => tx,
  };
  const out = await fn(tx);
  if (sets.length) {
    const batch = writeBatch(null);
    sets.forEach(([ref, data]) => batch.set(ref, data));
    await batch.commit();
  }
  return out;
});
export const getCountFromServer = fsHook('getCountFromServer', async () => ({ data: () => ({ count: 0 }) }));
export const deleteField = () => ({ __deleteField: true });
