// What an author sends the publisher to approve: sales and expenses.
import { reportWatchError } from './reports.js';
import { collection, db, deleteDoc, doc, fs, onSnapshot, onValue, push, ref, remove, set, setDoc } from './sdk.js';
import { bookIsMoved } from './which-storage.js';

// Throws on failure — deliberately, and this is the whole point.
//
// This used to swallow the error and return normally. Both callers in main.js
// wrap it in a try/catch that inspects the error and shows "⚠ Failed to submit
// order" or a permission-denied message, and none of that could ever run: the
// author saw "✓ Order submitted for approval", the log recorded a success, an
// email went to the publisher announcing the submission, and the sale did not
// exist anywhere. Author submissions do not go through the offline sync queue,
// so nothing else was going to notice either.
export const submitActivity = async (bookId, type, data) => {
  try {
    if (bookIsMoved(bookId)) {
      const collRef = collection(fs, 'submissions', bookId, type);
      await setDoc(doc(collRef), { data: JSON.stringify(data), ts: Date.now() });
      return;
    }
    const newRef = push(ref(db, `lyrical/submissions/${bookId}/${type}`));
    await set(newRef, { data: JSON.stringify(data), ts: Date.now() });
  } catch (e) {
    console.error("fbSubmit failed", e);
    throw e;
  }
};

let _fsSubUnsubs = {};
export const watchSubmissions = (bookId, cb) => {
  try {
    if (bookIsMoved(bookId)) {
      if (_fsSubUnsubs[bookId]) _fsSubUnsubs[bookId].forEach(unsub => unsub());
      _fsSubUnsubs[bookId] = [];
      let combinedData = {};
      // Track which sub-collections have delivered at least one snapshot so we
      // don't call notify() with half-populated data on slow mobile connections.
      const initializedTypes = new Set();
      const TYPES = ['expenses', 'sales'];
      const notify = () => cb((combinedData.expenses || combinedData.sales) ? combinedData : null);
      TYPES.forEach(type => {
        const collRef = collection(fs, 'submissions', bookId, type);
        const unsub = onSnapshot(collRef, (snapshot) => {
          if (!combinedData[type]) combinedData[type] = {};
          snapshot.docChanges().forEach(change => {
            if (change.type === 'removed') delete combinedData[type][change.doc.id];
            else combinedData[type][change.doc.id] = change.doc.data();
          });
          if (Object.keys(combinedData[type]).length === 0) delete combinedData[type];
          initializedTypes.add(type);
          // Only notify once both sub-collections have had their first snapshot
          if (initializedTypes.size === TYPES.length) notify();
        }, (err) => reportWatchError('Sub watch', err));
        _fsSubUnsubs[bookId].push(unsub);
      });
      return;
    }
    onValue(ref(db, `lyrical/submissions/${bookId}`), s => cb(s.exists() ? s.val() : null),
      err => reportWatchError('RTDB sub watch', err));
  } catch (e) { console.error("fbWatchSub failed", e); }
};

export const deleteSubmission = async (bookId, type, subId) => {
  try {
    if (bookIsMoved(bookId)) {
      await deleteDoc(doc(fs, 'submissions', bookId, type, subId));
      return true;
    }
    await remove(ref(db, `lyrical/submissions/${bookId}/${type}/${subId}`));
    return true;
  } catch (e) { console.error("fbDeleteSub failed", e); return false; }
};

/** Stop listening for a book's submissions (it is being deleted). */
export function stopWatchingSubmissions(bookId) {
  (_fsSubUnsubs[bookId] || []).forEach(u => { try { u(); } catch (_) { /* already stopped */ } });
  delete _fsSubUnsubs[bookId];
}
