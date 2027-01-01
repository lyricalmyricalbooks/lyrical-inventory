// The assistant's own records: its tasks, and the expenses it files together with the note of having done so.
import { bookPartRef, readRecordTx, safeParse, stageRecord } from './records.js';
import { auth, collection, doc, fs, getDocFromServer, getDocsFromServer, runTransaction } from './sdk.js';
import { bookIsMoved } from './which-storage.js';
import { chunkCount, joinStored, pieceId } from '../../lib/stored-chunks.js';

// Keep task records independent of the book and settings merge queues.
export const desk = {
  async pull(uid) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const result = await getDocsFromServer(collection(fs, 'agentDesks', uid, 'records'));
    return result.docs.map(d => d.data());
  },
  async push(uid, record, proposal) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const ref = doc(fs, 'agentDesks', uid, 'records', record.id);
    return runTransaction(fs, async tx => {
      const current = (await tx.get(ref)).data();
      if ((current?.revision || 0) !== record.revision) return current;
      if (proposal) {
        const target = doc(fs, 'agentDesks', uid, 'records', proposal.id);
        const live = (await tx.get(target)).data();
        if (!live || live.revision !== proposal.revision || live.payload !== proposal.payload)
          throw Error('Another device changed this proposal. Review the latest version.');
      }
      const next = { id: record.id, revision: record.revision + 1, payload: record.payload };
      tx.set(ref, next);
      return next;
    });
  },
  async commitBookExpense({ uid, bookId, record, expense }) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Object.assign(Error('Publisher required'), { definite: true });
    if (!bookIsMoved(bookId)) throw Object.assign(Error('Atomic save requires a Firestore-backed book.'), { definite: true });
    if (!record?.id || !expense?.operationId || typeof record.payload !== 'string') {
      throw Object.assign(Error('Missing expense operation identity.'), { definite: true });
    }
    if (new Blob([record.payload]).size > 290000) {
      throw Object.assign(Error('Expense operation record is too large.'), { definite: true });
    }
    const execRef = doc(fs, 'agentDesks', uid, 'records', record.id);
    const refFor = id => bookPartRef(bookId, id);
    return runTransaction(fs, async tx => {
      const execSnap = await tx.get(execRef);
      const expSnap = await readRecordTx(tx, refFor('expenses'), i => refFor(pieceId('expenses', i)));
      const existingList = expSnap.exists ? (safeParse(expSnap.text) ?? []) : [];
      if (!Array.isArray(existingList)) {
        throw Object.assign(Error('Book expenses record could not be read cleanly.'), { definite: true });
      }
      const existingExp = existingList.find(e => e && e.operationId === expense.operationId) || null;
      if (execSnap.exists()) {
        return { alreadyCommitted: true, record: execSnap.data(), expense: existingExp };
      }
      const nextRecord = { id: record.id, revision: 1, payload: record.payload };
      if (existingExp) {
        tx.set(execRef, nextRecord);
        return { alreadyCommitted: true, record: nextRecord, expense: existingExp };
      }
      const nextList = [expense, ...existingList];
      stageRecord(tx, refFor, 'expenses', JSON.stringify(nextList), expSnap.chunks);
      tx.set(execRef, nextRecord);
      return { alreadyCommitted: false, record: nextRecord, expense };
    });
  },
  async verifyBookExpense(uid, bookId, operationId) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const execSnap = await getDocFromServer(doc(fs, 'agentDesks', uid, 'records', 'execution-' + operationId));
    const head = await getDocFromServer(bookPartRef(bookId, 'expenses'));
    let expText = null;
    if (head.exists()) {
      const fields = head.data() || {};
      const n = chunkCount(fields);
      const pieces = n
        ? await Promise.all(Array.from({ length: n }, (_, i) => getDocFromServer(bookPartRef(bookId, pieceId('expenses', i + 1)))))
        : [];
      expText = joinStored(fields, i => {
        const p = pieces[i - 1];
        return p && p.exists() ? (p.data() || {}).data : undefined;
      });
    }
    const list = expText != null ? (safeParse(expText) ?? []) : [];
    const expense = Array.isArray(list) ? (list.find(e => e && e.operationId === operationId) || null) : null;
    const record = execSnap.exists() ? execSnap.data() : null;
    return { found: !!(record && expense), record, expense };
  },
};
