// Receipt files, and the receipts that arrive by email.
import { safeParse } from './records.js';
import { collection, deleteDoc, deleteObject, doc, fs, getDownloadURL, mustBePublisher, onSnapshot, runTransaction, sRef, storage, uploadBytesResumable } from './sdk.js';
import { appIsMoved } from './which-storage.js';
import { receiptDuplicate } from '../../lib/receipt-finder.js';
import { showToast } from '../../lib/toast.js';

export const uploadReceipt = async (file, path, opts = {}) => {
  const storageRef = sRef(storage, `receipts/${path}`);
  const metadata = opts && opts.contentType ? { contentType: opts.contentType } : undefined;
  return new Promise((resolve, reject) => {
    const signal = opts && opts.signal;
    if (signal && signal.aborted) {
      reject(signal.reason || new Error('Upload cancelled'));
      return;
    }
    const uploadTask = metadata
      ? uploadBytesResumable(storageRef, file, metadata)
      : uploadBytesResumable(storageRef, file);
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(val);
    };
    const onAbort = () => {
      try { uploadTask.cancel(); } catch (_) { /* ignore */ }
      finish(reject, signal.reason || new Error('Upload cancelled'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    uploadTask.on('state_changed',
      (snap) => {
        if (typeof opts?.onProgress === 'function' && snap) {
          try { opts.onProgress(snap); } catch (_) { /* ignore */ }
        }
      },
      (err) => finish(reject, err),
      async () => {
        try {
          const url = await getDownloadURL(uploadTask.snapshot.ref);
          finish(resolve, url);
        } catch (err) {
          finish(reject, err);
        }
      }
    );
  });
};

export const deleteReceipt = async (url) => {
  if (!url || !url.includes('firebasestorage')) return;
  try {
    await deleteObject(sRef(storage, url));
  } catch (e) {
    console.error("Firebase deletion failed", e);
    showToast('⚠ Could not delete cloud file — it may still exist in storage', 'warn', 4000);
  }
};

// Append against the latest global ledger, atomically. The finder outbox
// handles offline retry; an imported receipt is acknowledged only after commit.
export const commitFoundReceipt = async (expense, draft) => {
  mustBePublisher();
  if (!appIsMoved()) throw new Error('Enable global Firestore storage before importing receipts');
  return runTransaction(fs, async transaction => {
    const target = doc(fs, 'settings', 'taxCenter');
    const snapshot = await transaction.get(target);
    if (!snapshot.exists()) throw new Error('Save Tax Centre settings to Firestore before importing receipts');
    const current = JSON.parse(snapshot.data().data);
    const expenses = current.businessExpenses || [];
    const duplicate = receiptDuplicate(draft, expenses);
    if (!duplicate) {
      current.businessExpenses = [expense, ...expenses];
      transaction.set(target, { data: JSON.stringify(current), ts: Date.now() });
    }
    return { expense: duplicate || expense, duplicate: !!duplicate };
  });
};

// EMAIL RECEIPT INBOX  (Gmail add-on → app)
// The Gmail add-on writes draft expenses here as { data: JSON, ts, source }.
// The app watches the collection live and surfaces them in the existing
// "Import Receipts from Email" review screen.
let _inboxUnsub = null;
export const watchEmailInbox = (cb) => {
  try {
    if (_inboxUnsub) { try { _inboxUnsub(); } catch (_) {} _inboxUnsub = null; }
    const collRef = collection(fs, 'emailReceiptInbox');
    _inboxUnsub = onSnapshot(collRef, (snap) => {
      const items = [];
      snap.forEach(d => {
        const raw = d.data() || {};
        const draft = safeParse(raw.data) || {};
        items.push({ ...draft, _inboxId: d.id, _ts: raw.ts || 0 });
      });
      items.sort((a, b) => (b._ts || 0) - (a._ts || 0));
      cb(items);
    }, (err) => console.error('inbox watch failed', err));
  } catch (e) { console.error('fbWatchEmailInbox failed', e); }
};

export const deleteInboxItem = async (id) => {
  try { await deleteDoc(doc(fs, 'emailReceiptInbox', id)); }
  catch (e) { console.error('fbDeleteInboxItem failed', e); }
};

export const uploadReceiptImport = async (file, messageId = 'upload') => {
  mustBePublisher();
  const safeMsg = String(messageId).replace(/[^A-Za-z0-9_-]/g, '_');
  const safeName = String(file.name || 'receipt.pdf').replace(/[\\/]/g, '_');
  const path = `receipts/email-imports/${safeMsg}/${Date.now()}_${safeName}`;
  const refObj = sRef(storage, path);
  await uploadBytesResumable(refObj, file, { contentType: file.type || 'application/pdf' });
  return path;
};
