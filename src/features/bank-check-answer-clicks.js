// The buttons that answer a charge, or take its answer back.
import { reconciledLineMap } from '../lib/bank-reconcile.js';
import {
  answer, answerBill, answerGroup, checkPeriodLock, commit, findReceipt, makeSubscription, moveBack, recordUndoSnapshot,
  saveSplit,
} from './bank-check-answers.js';
import { askAiForLeftovers } from './bank-check-by-itself.js';
import { billFor, ledgerCosts, readyItems, sorted } from './bank-check-sorting.js';
import { audit, bank, categories, lineById, money, pendingCat, save, setLink, splitInput } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export const ANSWER_CHANGES = [
  [(t) => t.matches?.('[data-bank-file-cat-select]'), async (t) => {
    const id = t.dataset.bankFileCatSelect;
    if (t.value) { pendingCat.set(id, t.value); bank.catFor = ''; answer(id, 'business'); await commit(); }
  }],
  [(t) => t.matches?.('[data-bank-cat]'), (t) => { if (t.value) pendingCat.set(t.dataset.bankCat, t.value); else pendingCat.delete(t.dataset.bankCat); }],
  [(t) => t.matches?.('[data-bank-cat-group]'), (t) => { if (t.value) pendingCat.set(t.dataset.bankCatGroup, t.value); else pendingCat.delete(t.dataset.bankCatGroup); }],
  [(t) => t.matches?.('[data-bank-ask-above]'), async (t) => {
    const n = Math.round(Number(t.value));
    if (Number.isFinite(n) && n >= 0) { bank.data.prefs.main = { askAbove: n, at: Date.now() }; bank.message = `Charges over ${money(n)} are always asked about.`; await save(); render(); }
  }],
];

export const ANSWER_CLICKS = [
  // Legacy Bank Check actions (preserved 100%)
  [(ds) => ds.bankConfirm, async (ds) => { if (checkPeriodLock(ds.bankConfirm)) return; recordUndoSnapshot([ds.bankConfirm], lineById(ds.bankConfirm)?.description || 'charge'); setLink(ds.bankConfirm, ds.expense); bank.message = 'Matched, so it is counted once.'; bank.offer = null; await commit(); }],
  [(ds) => ds.bankReject, async (ds, target) => {
    if (checkPeriodLock(ds.bankReject)) return;
    const wasBill = !!target.closest('.bank-bill');
    recordUndoSnapshot([ds.bankReject], lineById(ds.bankReject)?.description || 'charge');
    setLink(ds.bankReject, 'nomatch');
    bank.message = wasBill ? 'That subscription is no longer offered for this charge. It is back in Needs an answer.' : 'That receipt is no longer offered for this charge. It is back in Needs an answer.';
    bank.offer = null; await commit();
  }],
  [(ds) => ds.bankBill, async (ds) => {
    recordUndoSnapshot([ds.bankBill], lineById(ds.bankBill)?.description || 'charge');
    if (answerBill(ds.bankBill, ds.sub)) await commit();
    else bank.undoEntry = null;
  }],
  [(ds) => ds.bankMakeSub, async (ds) => { await makeSubscription(ds.bankMakeSub); }],
  [(ds) => ds.bankOpenSub, (ds) => { bank.deps.openSubscription?.(ds.bankOpenSub); }],
  [(ds) => ds.bankUndo, async (ds) => { setLink(ds.bankUndo, undefined); bank.message = ''; bank.offer = null; await commit(); }],
  [(ds) => ds.bankFileCat !== undefined, async (ds) => { pendingCat.set(ds.bankFileCat, ds.cat || ''); if (!ds.cat) pendingCat.delete(ds.bankFileCat); bank.catFor = ''; answer(ds.bankFileCat, 'business'); await commit(); }],
  [(ds) => ds.bankDiffCat, (ds) => { bank.catFor = bank.catFor === ds.bankDiffCat ? '' : ds.bankDiffCat; render(); }],
  [(ds) => ds.bankAnswer, async (ds) => {
    if (ds.bankAnswer === 'business' && categories().length && !billFor(ds.line)) {
      const item = sorted().review.find(it => it.line.id === ds.line);
      if (item && !item.cash && !item.suggest?.category && !pendingCat.get(ds.line)) { bank.catFor = ds.line; render(); return; }
    }
    bank.catFor = '';
    answer(ds.line, ds.bankAnswer); await commit();
  }],
  [(ds) => ds.bankGroupAnswer, async (ds) => { answerGroup(ds.group, ds.bankGroupAnswer); await commit(); }],
  [(ds) => ds.bankSplit, (ds) => {
    if (checkPeriodLock(ds.bankSplit)) return;
    bank.splitOpen = bank.splitOpen === ds.bankSplit ? '' : ds.bankSplit; render();
    splitInput(ds.bankSplit)?.focus();
  }],
  [(ds) => 'bankSplitCancel' in ds, () => { bank.splitOpen = ''; render(); }],
  [(ds) => ds.bankSplitSave, async (ds) => { if (saveSplit(ds.bankSplitSave)) await commit(); }],
  [(ds) => ds.bankFind, async (ds) => { await findReceipt(ds.bankFind); }],
  [(ds) => ds.bankBack, async (ds) => { moveBack(ds.bankBack); await commit(); }],
  [(ds) => 'bankReadyAll' in ds, async () => {
    const now = Date.now();
    const items = readyItems();
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    recordUndoSnapshot(items.map(item => item.line.id), `File all ${items.length}`);
    let filedCnt = 0;
    for (const item of items) {
      if (reconMap.has(String(item.line.id))) continue;
      const { as, category } = item.suggest;
      bank.data.answers[item.line.id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
      filedCnt++;
    }
    audit('ready_all', `Filed ${filedCnt} ready charges at once`);
    bank.message = `${filedCnt} charge${filedCnt === 1 ? '' : 's'} filed.`; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankReadyNo, async (ds) => {
    if (checkPeriodLock(ds.bankReadyNo)) return;
    bank.data.answers[ds.bankReadyNo] = { as: 'review', at: Date.now() };
    bank.message = 'Moved to Needs an answer.'; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankWaitFile, async (ds) => {
    const item = sorted().review.find(x => x.line.id === ds.bankWaitFile);
    answer(ds.bankWaitFile, 'business', null, item?.suggest?.as === 'business' ? item.suggest.category : '');
    await commit();
  }],
  [(ds) => ds.bankCombo, async (ds) => {
    if (checkPeriodLock(ds.bankCombo)) return;
    const ids = String(ds.ids || '').split(',').filter(Boolean);
    bank.data.combos[ds.bankCombo] = { ids, at: Date.now() };
    bank.message = `Matched to ${ids.length} receipts, so the charge is counted once.`; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankComboNo, async (ds) => { bank.data.combos[ds.bankComboNo] = { no: true, at: Date.now() }; bank.message = 'Those receipts are no longer offered for this charge.'; bank.offer = null; await commit(); }],
  [(ds) => ds.bankUndoCombo, async (ds) => { if (checkPeriodLock(ds.bankUndoCombo)) return; bank.data.combos[ds.bankUndoCombo] = { at: Date.now() }; bank.message = 'Back in To review.'; bank.offer = null; await commit(); }],
  [(ds) => ds.bankPart, async (ds) => {
    const now = Date.now();
    const ids = String(ds.lines || '').split(',').filter(Boolean);
    for (const id of ids) if (!reconciledLineMap(bank.data.reconciliations).has(id)) bank.data.parts[id] = { of: ds.bankPart, at: now };
    bank.message = `The ${ids.length} charges are matched to one receipt, so it is counted once.`; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankPartNo, async (ds) => {
    const now = Date.now();
    for (const id of String(ds.lines || '').split(',').filter(Boolean)) bank.data.parts[id] = { no: ds.bankPartNo, at: now };
    bank.message = 'That receipt is no longer offered for these charges.'; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankUndoPart, async (ds) => {
    if (checkPeriodLock(ds.bankUndoPart)) return;
    const of = bank.data.parts[ds.bankUndoPart]?.of;
    const now = Date.now();
    for (const [id, entry] of Object.entries(bank.data.parts)) if (id === ds.bankUndoPart || (of && entry?.of === of)) bank.data.parts[id] = { at: now };
    bank.message = 'Back in To review.'; bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankRefund, async (ds) => {
    if (checkPeriodLock(ds.bankRefund)) return;
    const charge = lineById(ds.bankRefund);
    bank.data.refunds[ds.bankRefund] = { by: ds.refund, at: Date.now() };
    const link = bank.data.links[ds.bankRefund];
    const row = link && link !== 'none' && link !== 'nomatch' ? ledgerCosts().find(e => String(e.id) === String(link)) : null;
    bank.message = row && row.bankLine !== ds.bankRefund
      ? `${charge?.description || 'The charge'} is marked refunded. Your receipt for it is still in your expense ledger: open it there to remove it.`
      : `${charge?.description || 'The charge'} is marked refunded and taken out of your expenses.`;
    bank.offer = null; await commit();
  }],
  [(ds) => ds.bankRefundNo, async (ds) => { bank.data.refunds[ds.bankRefundNo] = { no: ds.refund, at: Date.now() }; bank.message = 'Not offered as a refund again.'; bank.offer = null; await commit(); }],
  [(ds) => 'bankAskAi' in ds, async () => { bank.aiNote = ''; await askAiForLeftovers(true); }],
];
