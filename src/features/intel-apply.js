// Changing records the AI suggested, after the owner says yes, and taking it back.
import { changeBook } from '../actions/change-book.js';
import { currentBankData } from '../agent/record-entries.js';
import { saveCatalogWithDeletions } from '../core/catalogue.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { BOOKS, states } from '../core/store.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import { confirmDialog } from '../lib/modal.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';
import { showToast } from '../lib/toast.js';
import { pressButton, recordEntriesCard } from './intel-cards.js';
import { intel, INTEL_PROPOSALS, saveIntelThread } from './intel-state.js';
import { renderIntel, setIntelStatus } from './intel-view.js';

// ── APPROVING CHANGES ────────────────────────────────────────────────────────

/** Untick one row without touching the rest of the batch. */
export function toggleIntelEdit(batchId, ref) {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open' || isAuthor()) return;
  const at = b.skipped.indexOf(ref);
  if (at === -1) b.skipped.push(ref); else b.skipped.splice(at, 1);
  saveIntelThread();
  renderIntel();
}

/** Where a record family's changes get saved, and under which key. */
function saveGroupFor(item) {
  const t = item.target;
  if (t === 'book') return { kind: 'catalog', key: 'catalog' };
  if (t === 'businessExpense' || t === 'tripBudget') return { kind: 'taxCenter', key: 'taxCenter' };
  return { kind: 'bookState', key: `book:${item.bookId}`, bookId: item.bookId };
}

/**
 * Find the live record an item names, right now.
 *
 * Deliberately re-resolved at apply time rather than held from when the batch
 * was staged: the thread survives a reload, so a change can outlive the record
 * it describes, and the publisher may have edited the same row on another
 * screen in between. Anything that has gone is reported and skipped rather than
 * recreated.
 */
function liveRecordFor(item) {
  if (item.target === 'book') return BOOKS[item.id] || null;
  if (item.target === 'businessExpense') {
    return (TAX_CENTER.businessExpenses || []).find(e => e && String(e.id) === String(item.id)) || null;
  }
  if (item.target === 'tripBudget') {
    if (!TAX_CENTER.tripBudgets || typeof TAX_CENTER.tripBudgets !== 'object') TAX_CENTER.tripBudgets = {};
    return TAX_CENTER.tripBudgets;
  }
  const list = item.target === 'store'
    ? (states[item.bookId]?.stores || [])
    : (states[item.bookId]?.expenses || []);
  return list.find(e => e && String(e.id) === String(item.id)) || null;
}

/** Change one key, remembering what it held so a failed save can put it back. */
function setKey(restore, rec, key, val, remove = false) {
  restore.push([rec, key, Object.prototype.hasOwnProperty.call(rec, key), rec[key]]);
  if (remove) delete rec[key]; else rec[key] = val;
}

/** Write and save each record family once (`g.write` does the writing). A family that fails goes back to how it was. */
async function saveGroups(groups, restores) {
  const failed = [];
  for (const g of groups.values()) {
    try {
      if (g.kind === 'bookState') { await changeBook(g.bookId, 'Changed with the assistant', g.write).saved; continue; }
      g.write();
      if (g.kind === 'catalog') {
        if (await saveCatalogWithDeletions() === false) throw new Error('Catalogue save refused');
      } else if (g.kind === 'taxCenter') {
        if (await saveTaxCenter({ rethrow: true }) === false) throw new Error('Expense save refused');
      }
    } catch (e) {
      console.error('Could not save changes for', g.key, e);
      for (const [rec, key, had, prev] of (restores.get(g) || []).reverse()) {
        if (had) rec[key] = prev; else delete rec[key];
      }
      failed.push(g);
    }
  }
  return failed;
}

/**
 * What undoing these applied changes would write. Throws, in words the
 * publisher can act on, unless every record still holds what was written.
 */
function planEditUndo(items) {
  if (!items?.length || items.some(it => !it.restore?.length)) {
    throw new Error('This change was made before Undo existed. Use Preview undo instead.');
  }
  const bankData = currentBankData();
  const keys = new Map();
  for (const it of items) {
    const rec = liveRecordFor(it);
    if (!rec) throw new Error(`${it.record} is no longer there, so nothing was undone.`);
    const repaid = it.target === 'bookExpense'
      && expensesRepaidBySettlement(states[it.bookId]?.artistPayouts).has(String(it.id));
    if (rec.voided || rec.webOrderId || rec.artistSettlementId || rec.bankLine || repaid) {
      throw new Error(`${it.record} is now protected. Change it on its own screen.`);
    }
    const locked = lockedBankPeriodFor(rec, bankData);
    if (locked) throw new Error(locked.reason);
    const family = `${it.target}|${it.bookId || ''}|${it.target === 'tripBudget' ? '' : it.id}`;
    for (const [key, had, prev, next] of it.restore) {
      const slot = `${family}|${key}`;
      if (keys.has(slot)) keys.get(slot).next = next;
      else keys.set(slot, { item: it, rec, key, had, prev, next });
    }
  }
  for (const k of keys.values()) {
    if (JSON.stringify(k.rec[k.key] ?? null) !== JSON.stringify(k.next ?? null)) {
      throw new Error(`${k.item.record} has changed since, so nothing was undone.`);
    }
  }
  return [...keys.values()];
}

/**
 * Put back exactly what an approved batch changed, and nothing else.
 * Returns null if the publisher backs out, otherwise the items put back.
 */
export async function undoAppliedEdits(items) {
  if (!isPublisherSession() || isAuthor() || window.isAuthor?.()) return null;
  planEditUndo(items);
  const ok = await confirmDialog('Only the values this change wrote are put back.', {
    title: items.length === 1 ? 'Undo this change?' : `Undo these ${items.length} changes?`,
    okLabel: 'Undo',
    cancelLabel: 'Keep',
    danger: true,
    details: items.slice(0, 12).map(it => [`${it.record} · ${it.fieldLabel}`, `${it.afterText} → ${it.beforeText}`])
      .concat(items.length > 12 ? [['…and more', `${items.length - 12} further changes`]] : []),
  });
  if (!ok || !isPublisherSession() || isAuthor()) return null;
  const groups = new Map();
  const restores = new Map();
  const undoes = planEditUndo(items);
  // Checked again: records can change while the question is on screen.
  for (const k of undoes) {
    const g = saveGroupFor(k.item);
    const bucket = groups.get(g.key) || { ...g, items: [] };
    if (!bucket.items.includes(k.item)) bucket.items.push(k.item);
    groups.set(g.key, bucket);
    (bucket.keys ||= []).push(k);
  }
  for (const g of groups.values()) {
    const restore = [];
    restores.set(g, restore);
    g.write = () => { for (const k of g.keys) setKey(restore, k.rec, k.key, k.prev, !k.had); };
  }
  const failed = await saveGroups(groups, restores);
  try {
    if (typeof window.updateDash === 'function') window.updateDash();
  } catch (_) { /* a refresh that fails must not undo a save that worked */ }
  return items.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)));
}

/**
 * Apply every ticked change in a batch.
 *
 * Two things this does that a naive loop would not. It saves ONCE per record
 * family rather than once per change — twenty ISBNs are one catalogue write,
 * not twenty — because each save is a network round trip and a merge, and doing
 * it twenty times is both slow and twenty chances to half-finish. And it applies
 * every change in memory first, then saves: if a save fails, the whole family's
 * changes fail together and are reported together, rather than leaving the
 * publisher guessing which half of a batch landed.
 */
export async function applyIntelProposal(batchId, mark = '') {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open' || isAuthor()) return;
  if (b.kind === 'press') return pressButton(b, mark);
  if (b.kind === 'entries') return recordEntriesCard(b);

  // ⚡ Bolt Optimization: Use O(1) Set lookup and Loop Fusion
  // to avoid O(N*M) complexity with .includes() and multiple array passes
  const skippedSet = new Set(b.skipped || []);
  const live = [];
  const money = [];
  for (let i = 0; i < b.items.length; i++) {
    const it = b.items[i];
    if (!skippedSet.has(it.ref)) {
      live.push(it);
      if (it.risk === 'money') money.push(it);
    }
  }

  if (!live.length) return;

  const ok = await confirmDialog(
    `This edits ${live.length === 1 ? 'a record' : 'records'} in your books. `
    + (window.shopAgent ? 'You can undo this afterwards in Activity.' : `You can change ${live.length === 1 ? 'it' : 'them'} back any time from the screen ${live.length === 1 ? 'it lives' : 'they live'} on.`)
    + (money.length ? `\n\n${money.length === 1 ? 'One change affects' : `${money.length} changes affect`} money — prices, shares, amounts or a shop's commission.` : ''),
    {
      title: live.length === 1 ? 'Make this change?' : `Make these ${live.length} changes?`,
      okLabel: live.length === 1 ? 'Make the change' : 'Make them all',
      danger: money.length > 0,
      // The facts go in aligned rows rather than a sentence, so what actually
      // changes is the easiest thing on the dialog to read. Capped, because a
      // dialog nobody can scroll to the bottom of is not a confirmation.
      details: live.slice(0, 12).map(it => [
        `${it.record} · ${it.fieldLabel}`,
        `${it.beforeText} → ${it.afterText}`,
      ]).concat(live.length > 12 ? [['…and more', `${live.length - 12} further changes`]] : []),
    }
  );
  if (!ok || !isPublisherSession() || isAuthor() || window.isAuthor?.() || b.status !== 'open' || INTEL_PROPOSALS.get(batchId) !== b) return;
  if (b.agentId && !window.shopAgent) {
    showToast('Open the Agent workspace to review this saved batch.', 'warn'); return;
  }
  if (window.shopAgent && !window.shopAgent.ready()) {
    showToast('Wait until your current records have loaded.', 'warn'); return;
  }
  if (live.some(it => b.skipped.includes(it.ref)) || live.length !== b.items.filter(it=>!b.skipped.includes(it.ref)).length) return;

  const bankData = currentBankData();
  const groups = new Map();
  for (const it of live) {
    const rec = liveRecordFor(it);
    if (rec && ((Object.hasOwn(it, 'before') && (rec[it.mapKey || it.field] ?? null) !== it.before) || rec.voided || rec.webOrderId ||
        rec.artistSettlementId || rec.expensesRepaidBySettlement || rec.bankLine)) {
      showToast('A record changed or is protected. Review it in its original screen.', 'warn', 6000);
      return;
    }
    const locked = rec && lockedBankPeriodFor(rec, bankData);
    if (locked) {
      showToast(locked.reason, 'warn', 6500);
      return;
    }
    if (it.snapshot) {
      const current = !rec ? null : it.target === 'book'
        ? [rec.title, rec.author, rec.currency]
        : [rec.desc, rec.date, rec.amount, rec.currency, rec.voided];
      if (!rec || (rec[it.field] ?? null) !== it.before || JSON.stringify(current) !== JSON.stringify(it.snapshot)) {
        showToast('Records changed since this preview. Nothing saved. Create a fresh preview.', 'warn', 6000);
        return;
      }
    }
    if (!rec) { showToast('A record is no longer there. Create a fresh preview.', 'warn', 5000); return; }
    const g = saveGroupFor(it);
    const bucket = groups.get(g.key) || { ...g, items: [] };
    bucket.items.push({ item: it, rec });
    groups.set(g.key, bucket);
  }

  const operation = window.shopAgent;
  const observed = live.map(it => liveRecordFor(it));
  if (operation && !(await operation.claim(b, live))) return;
  if (operation && (!operation.ready() || b.status !== 'open' || INTEL_PROPOSALS.get(batchId) !== b ||
      live.some((it,i) => b.skipped.includes(it.ref) || observed[i] !== liveRecordFor(it) ||
        (observed[i]?.[it.mapKey || it.field] ?? null) !== it.before))) {
    await operation.result(b, 'Changed', []); return;
  }
  // A whole family is written, then saved, so a failed save fails all of it together.
  // Each touched key's prior value is remembered so a failed family can be put
  // back rather than left live in memory but unsaved.
  const undo = new Map();
  for (const g of groups.values()) {
    const restore = [];
    undo.set(g, restore);
    g.write = () => {
      for (const { item, rec } of g.items) {
        // What each key held before, kept on the item so Activity can undo it later.
        item.restore = [];
        const set = (key, val) => {
          const had = Object.prototype.hasOwnProperty.call(rec, key);
          item.restore.push([key, had, had ? rec[key] : null, val]);
          setKey(restore, rec, key, val);
        };
        if (item.target === 'tripBudget') set(item.mapKey || item.id, item.after);
        else set(item.field, item.after);
        if (item.sidePatch) for (const [k, v] of Object.entries(item.sidePatch)) set(k, v);
      }
    };
  }

  const failed = await saveGroups(groups, undo);
  const saved = [...groups.values()].filter(g => !failed.includes(g)).reduce((t, g) => t + g.items.length, 0);

  if (operation) await operation.result(b, failed.length ? 'Check saved records' : 'Saved locally',
    live.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)) && liveRecordFor(it)?.[it.mapKey || it.field] === it.after));
  if (failed.length) {
    const n = failed.reduce((t, g) => t + g.items.length, 0);
    showToast(`${n} ${n === 1 ? 'change' : 'changes'} could not be saved. Review the remaining rows before retrying.`, 'warn', 5200);
  }
  if (saved && !failed.length) {
    showToast(`${saved} ${saved === 1 ? 'change' : 'changes'} saved`, 'ok', 3200);
  }

  if (failed.length) {
    // Not "Done": preserve successful rows and require a fresh review for failed writes.
    const complete = live.filter(it => !failed.includes(groups.get(saveGroupFor(it).key)));
    b.skipped = [...new Set([...b.skipped,...complete.map(it=>it.ref)])];
    if (operation) {
      b.status='dismissed';
      saveIntelThread();
      setIntelStatus('Check Activity and create a fresh proposal for unsaved rows.');
      renderIntel();
      return;
    }
    setIntelStatus(`${saved} of ${live.length} ${live.length === 1 ? 'change' : 'changes'} saved — the rest can be retried.`);
    renderIntel();
    return;
  }

  b.status = 'applied';
  setIntelStatus(`${saved} of ${live.length} ${live.length === 1 ? 'change' : 'changes'} saved.`);
  saveIntelThread();
  renderIntel();

  // Every other screen rebuilds when it is navigated to, so the only one that
  // can be left showing a stale figure is the dashboard, which is also the one
  // most likely to be behind this panel.
  try {
    if (typeof window.updateDash === 'function') window.updateDash();
  } catch (_) { /* a refresh that fails must not undo a save that worked */ }
}

export function dismissIntelProposal(batchId) {
  const b = INTEL_PROPOSALS.get(batchId);
  if (!b || b.status !== 'open') return;
  b.status = 'dismissed';
  saveIntelThread();
  setIntelStatus('Left as they are.');
  renderIntel();
}

export function stageAgentBatch(batch, agentId) {
  if (!isPublisherSession() || isAuthor() || window.isAuthor?.()) return;
  const id = 'b' + (++intel.proposalSeq);
  INTEL_PROPOSALS.set(id, { ...batch, id, agentId, status:'open', skipped:[] });
  intel.messages.push({role:'app',text:batch.summary,at:Date.now(),proposals:[id]});
  saveIntelThread();
  renderIntel();
}
