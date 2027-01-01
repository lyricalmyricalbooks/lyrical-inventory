// The connection to Firebase, and the only file that loads its code. Everything else in this folder takes what it needs
// from here, so a new version of Firebase is a change to these lines alone.
import { storageRead } from '../device.js';
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { getAuth, GoogleAuthProvider } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { getFunctions, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js";

export { ref, set, onValue, get, push, remove } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
export { signInWithPopup, reauthenticateWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
export { ref as sRef, uploadBytesResumable, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js";
export { doc, setDoc, getDoc, getDocs, getDocFromServer, getDocsFromServer, getDocFromCache, getDocsFromCache, collection, onSnapshot, deleteDoc, writeBatch, runTransaction, query, where, limit, deleteField, documentId, getCountFromServer } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
export { httpsCallable } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js";

const firebaseConfig = {
  apiKey:"AIzaSyB0BTOjfUFZKCVth9eR8iN0mvfkpRIFKSI",
  authDomain:"lyricalmyrical-37c46.firebaseapp.com",
  databaseURL:"https://lyricalmyrical-37c46-default-rtdb.firebaseio.com",
  projectId:"lyricalmyrical-37c46",
  storageBucket:"lyricalmyrical-37c46.firebasestorage.app",
  messagingSenderId:"448719824639",
  appId:"1:448719824639:web:2aa79291b13bf6716ececa"
};
const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const fns = getFunctions(app, 'us-central1');
if (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1') && storageRead('lm-use-fn-emulator') === '1') {
  try { connectFunctionsEmulator(fns, '127.0.0.1', 5001); } catch (_) { /* already connected */ }
}
// Enable IndexedDB-backed offline persistence so Firestore reads/writes keep
// working without a connection and sync when it returns — essential for the POS
// at markets on flaky signal. Multi-tab manager keeps several open tabs in sync
// and avoids the single-tab persistence lock error. Falls back to the default
// in-memory cache if IndexedDB is unavailable (e.g. private browsing).
export let fs;
try {
  fs = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (e) {
  console.warn('[FB] Firestore persistent cache unavailable, using memory cache', e);
  fs = initializeFirestore(app, {});
}
export const googleProvider = new GoogleAuthProvider();

/** Signed in, and as the publisher. An author's session may not do what this guards. */
export const isPublisher = () => !!(auth.currentUser && window.IS_PUBLISHER);

export function mustBePublisher() {
  if (!isPublisher()) throw new Error('Publisher access required');
}
