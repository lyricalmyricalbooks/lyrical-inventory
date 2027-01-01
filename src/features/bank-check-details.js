// The side panel of one line, and the answers to money coming in.
import { DEPOSIT_ANSWERS, isMoneyInLine, matchedIds } from '../lib/bank-deposits.js';
import { fromCents, toCents } from '../lib/cents.js';
import { checkPeriodLock, commit, recordUndoSnapshot } from './bank-check-answers.js';
import { categoryFor, computeDeposits, depositPool, refundedBy, releaseRefund, sorted } from './bank-check-sorting.js';
import { audit, bank, lineById, money, save, setLink, setMemoValue } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export const DEPOSIT_CHANGES = [
  // Deposits Other Income category change
  [(t) => t.matches?.('[data-bank-dep-cat]'), async (t) => {
    const id = t.dataset.bankDepCat;
    if (!checkPeriodLock(id)) {
      bank.data.depositCats[id] = { value: t.value, at: Date.now() };
      await save();
    }
  }],
];

export const DETAIL_CHANGES = [
  // Inspector Multi-split & Find Match changes
  [(t) => t.matches?.('[data-bank-ms-cat]'), (t) => {
    const idx = Number(t.dataset.bankMsCat);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].cat = t.value;
  }],
  [(t) => t.matches?.('[data-bank-ms-book]'), (t) => {
    const idx = Number(t.dataset.bankMsBook);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].bookId = t.value;
  }],
  [(t) => t.matches?.('[data-bank-ms-amt]'), (t) => {
    const idx = Number(t.dataset.bankMsAmt);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].amount = t.value;
    render();
  }],
  [(t) => t.matches?.('[data-bank-match-pick]'), (t) => {
    const cid = String(t.dataset.bankMatchPick);
    if (t.checked) bank.selectedMatchIds.add(cid); else bank.selectedMatchIds.delete(cid);
    render();
  }],
  // Inline Receipt Attachment
  [(t) => t.matches?.('[data-bank-attach-receipt]') && t.files?.length, async (t) => {
    const lineId = t.dataset.bankAttachReceipt;
    const file = t.files[0];
    if (!bank.deps?.attachBankReceiptFile) {
      bank.message = 'Receipt storage is not available yet.';
      render();
      return;
    }
    const link = bank.data.links[lineId];
    const cost = sorted().done.find(item => item.line.id === lineId)?.expense;
    const expenseId = cost ? String(cost.rawId ?? cost.id) : link && link !== 'none' && link !== 'nomatch' ? String(link).split(',')[0] : '';
    const ref = await bank.deps.attachBankReceiptFile({ expenseId, bookId: cost?.bookId || '', bankLine: lineId }, file);
    if (ref) {
      audit('receipt_attach', `Attached receipt to ${lineById(lineId)?.description || lineId}`, { lineId });
      await save();
      bank.message = `Attached ${file.name} to this expense.`;
    } else {
      bank.message = 'File this charge as Business or match it to an expense first so the receipt has a row to attach to.';
    }
    render();
  }],
];

export function openInspector(id, initialTab = 'details') {
  const line = lineById(id);
  if (!line) return;
  bank.inspectLineId = id;
  bank.inspectTab = isMoneyInLine(line) && initialTab === 'split' ? 'details' : initialTab;
  bank.matchQuery = '';
  bank.selectedMatchIds = new Set();
  const existing = bank.data.splits?.[id]?.rows;
  if (Array.isArray(existing) && existing.length >= 2) {
    bank.splitDraft = existing.map(r => ({ ...r, amount: Number(r.amount).toFixed(2) }));
  } else {
    const cents = Math.abs(toCents(line.amount));
    const half = Math.floor(cents / 2);
    const rem = cents - half;
    const cat = bank.data.answers?.[id]?.cat || categoryFor(line) || 'Other';
    bank.splitDraft = [
      { cat, bookId: '', tripId: '', memo: '', amount: (half / 100).toFixed(2) },
      { cat: 'Personal', bookId: '', tripId: '', memo: '', amount: (rem / 100).toFixed(2) },
    ];
  }
  render();
}

export const DEPOSIT_CLICKS = [
  // Money-In / Deposits actions
  [(ds) => ds.bankDepAccept, async (ds) => {
    const id = ds.bankDepAccept;
    if (checkPeriodLock(id)) return;
    recordUndoSnapshot([id], `deposit match (${lineById(id)?.description || id})`);
    const now = Date.now();
    const depAns = ds.matchAnswer || 'payout';
    bank.data.depositAnswers[id] = { value: depAns, at: now };
    const label = computeDeposits().ready.find(r => r.line.id === id && r.bestMatch?.id === ds.matchId)?.bestMatch.label || '';
    bank.data.depositLinks[id] = { id: ds.matchId || '', ids: matchedIds(ds.matchId), label, pay: true, inv: true, at: now };
    audit('deposit_match', `Accepted deposit match (${depAns}) for ${lineById(id)?.description || id}`, { lineId: id });
    bank.message = 'Deposit matched.';
    await commit();
  }],
  [(ds) => ds.bankDepYes, async (ds) => {
    const id = ds.bankDepYes;
    if (checkPeriodLock(id)) return;
    const hint = computeDeposits().ready.find(r => r.line.id === id)?.hint;
    if (!hint) { render(); return; }
    if (hint.chargeId && checkPeriodLock(hint.chargeId)) return;
    recordUndoSnapshot([id, hint.chargeId].filter(Boolean), hint.label);
    const now = Date.now();
    bank.data.depositAnswers[id] = { value: hint.answer, at: now };
    if (hint.answer === 'other_income') bank.data.depositCats[id] = { value: hint.cat || bank.data.depositCats?.[id]?.value || 'Other Business Income', at: now };
    if (hint.chargeId) bank.data.refunds[hint.chargeId] = { by: id, at: now };
    audit('deposit_classify', `Agreed that ${lineById(id)?.description || id} is: ${hint.label}`, { lineId: id });
    bank.message = hint.chargeId ? 'The refund and the charge it pays back are both sorted.'
      : hint.answer === 'other_income' ? `Filed in your Tax Centre as ${bank.data.depositCats[id].value}.`
        : `Sorted: ${hint.label}.`;
    bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankDepAnswer, async (ds) => {
    const id = ds.line;
    if (checkPeriodLock(id)) return;
    const val = ds.bankDepAnswer;
    if (!DEPOSIT_ANSWERS.has(val)) return;
    recordUndoSnapshot([id], `deposit ${val}`);
    const now = Date.now();
    bank.data.depositAnswers[id] = { value: val, at: now };
    if (val === 'other_income') {
      const catEl = [...bank.host.querySelectorAll('[data-bank-dep-cat]')].find(el => el.dataset.bankDepCat === id);
      const catVal = catEl?.value || bank.data.depositCats?.[id]?.value || 'Other Business Income';
      bank.data.depositCats[id] = { value: catVal, at: now };
    }
    audit('deposit_classify', `Classified deposit as ${val} (${lineById(id)?.description || id})`, { lineId: id });
    bank.message = val === 'other_income' ? 'Recorded as Other Business Income (filed to Tax Centre).'
      : val === 'skip' ? 'Deposit marked as personal (ignored).'
        : `Deposit marked as ${val.replace('_', ' ')}.`;
    bank.offer = null;
    await commit();
  }],
  [(ds) => ds.bankDepBack, async (ds) => {
    const id = ds.bankDepBack;
    if (checkPeriodLock(id)) return;
    recordUndoSnapshot([id, refundedBy(id)].filter(Boolean), 'Move back');
    const now = Date.now();
    bank.data.depositAnswers[id] = { value: '', at: now };
    bank.data.depositLinks[id] = { id: '', at: now };
    releaseRefund(id, now);
    audit('deposit_back', `Moved deposit back to review (${id})`, { lineId: id });
    bank.message = 'Deposit moved back to review.';
    await commit();
  }],
];

export const DETAIL_CLICKS = [
  // Transaction Inspector Drawer (Details / Multi-Split / Find Match)
  [(ds) => ds.bankInspect, (ds) => {
    openInspector(ds.bankInspect, ds.bankOpenSplit ? 'split' : 'details');
  }],
  [(ds) => 'bankInspectClose' in ds, () => { bank.inspectLineId = ''; render(); }],
  [(ds) => ds.bankInspectTab, (ds) => { bank.inspectTab = ds.bankInspectTab; render(); }],
  [(ds) => ds.bankDetailsSave, async (ds) => {
    const id = ds.bankDetailsSave;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line) return;
    const memoVal = bank.host.querySelector('[data-bank-memo-input]')?.value || '';
    const catVal = bank.host.querySelector('[data-bank-details-cat]')?.value || '';
    const bookVal = bank.host.querySelector('[data-bank-details-book]')?.value || '';
    const tripVal = String(bank.host.querySelector('[data-bank-details-trip]')?.value || '').trim();
    const now = Date.now();
    setMemoValue(id, memoVal);

    if (isMoneyInLine(line)) {
      if (catVal) bank.data.depositCats[id] = { value: catVal, at: now };
      if (!bank.data.depositAnswers?.[id]?.value) bank.data.depositAnswers[id] = { value: 'other_income', at: now };
    } else {
      const prev = bank.data.answers?.[id] || {};
      if (bookVal || tripVal || catVal || prev.as === 'business') {
        bank.data.answers[id] = {
          ...prev,
          as: prev.as && prev.as !== 'review' ? prev.as : 'business',
          cat: catVal || prev.cat || '',
          bookId: bookVal,
          trip: tripVal,
          at: now,
        };
      }
    }
    audit('details_save', `Updated details/memo for ${line.description || id}`, { lineId: id });
    bank.message = 'Saved transaction details.';
    await commit();
  }],
  // Multi-Split editor buttons
  [(ds) => 'bankMsAdd' in ds, () => {
    bank.splitDraft.push({ cat: 'Other', bookId: '', tripId: '', memo: '', amount: '0.00' });
    render();
  }],
  [(ds) => 'bankMsDel' in ds, (ds) => {
    const idx = Number(ds.bankMsDel);
    if (bank.splitDraft.length > 2) bank.splitDraft.splice(idx, 1);
    render();
  }],
  [(ds) => 'bankMsEven' in ds, () => {
    const line = lineById(bank.inspectLineId);
    if (line) {
      const totalCents = Math.abs(toCents(line.amount));
      const n = Math.max(2, bank.splitDraft.length);
      const each = Math.floor(totalCents / n);
      let rem = totalCents - each * n;
      bank.splitDraft = bank.splitDraft.map((r, i) => {
        const c = each + (i === n - 1 ? rem : 0);
        return { ...r, amount: (c / 100).toFixed(2) };
      });
      render();
    }
  }],
  [(ds) => ds.bankMsSave, async (ds) => {
    const id = ds.bankMsSave;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line) return;
    const targetCents = Math.abs(toCents(line.amount));
    const parsedRows = bank.splitDraft.map(r => ({
      cat: String(r.cat || 'Other').trim(),
      bookId: String(r.bookId || '').trim(),
      tripId: String(r.tripId || '').trim(),
      memo: String(r.memo || '').trim(),
      amount: fromCents(Math.max(0, toCents(r.amount))),
    })).filter(r => toCents(r.amount) > 0);
    const sumCents = parsedRows.reduce((s, r) => s + toCents(r.amount), 0);
    if (parsedRows.length < 2 || sumCents !== targetCents) {
      bank.message = `Split lines must add up to ${money(fromCents(targetCents), line.currency)} before saving.`;
      render();
      return;
    }
    const now = Date.now();
    bank.data.splits[id] = { rows: parsedRows, at: now };
    bank.data.answers[id] = { as: 'business', multiSplit: true, at: now };
    if (bank.data.links[id]) setLink(id, undefined);
    // Clear existing ledger rows for this line first so split rows write cleanly
    if (bank.deps.removeBankSplitExpenses) await bank.deps.removeBankSplitExpenses(id);
    audit('multi_split', `Split ${line.description || id} across ${parsedRows.length} lines`, { lineId: id });
    bank.message = `Saved ${parsedRows.length}-way split.`;
    await commit();
  }],
  // Manual Find Match drawer apply
  [(ds) => ds.bankMatchApply, async (ds) => {
    const id = ds.bankMatchApply;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line || !bank.selectedMatchIds.size) return;
    const ids = [...bank.selectedMatchIds];
    const now = Date.now();
    if (isMoneyInLine(line)) {
      const picked = depositPool().filter(x => ids.includes(String(x.id)));
      bank.data.depositAnswers[id] = { value: picked[0]?.answer || 'payout', at: now };
      bank.data.depositLinks[id] = { ids, id: ids[0], label: picked.length === 1 ? picked[0].label : `${ids.length} matched records`, ...(picked.length === ids.length && picked.reduce((sum, x) => sum + x.cents, 0) === Math.abs(toCents(line.amount)) ? { pay: true, inv: true } : {}), at: now };
    } else if (ids.length === 1) {
      setLink(id, ids[0]);
      bank.data.combos[id] = { at: now };
    } else {
      bank.data.combos[id] = { ids, at: now };
    }
    audit('manual_match', `Manually matched ${line.description || id} to ${ids.length} record(s)`, { lineId: id });
    bank.inspectLineId = '';
    bank.message = `Matched ${ids.length} record${ids.length === 1 ? '' : 's'} to this bank transaction.`;
    await commit();
  }],
];
