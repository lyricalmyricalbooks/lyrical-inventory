// The tools above the lists: filters, sorting, choosing many at once, and the files they download.
import { planReview, splitPersonalFirst } from '../lib/bank-brain.js';
import { isMoneyInLine, OTHER_INCOME_CATEGORIES } from '../lib/bank-deposits.js';
import { buildReconciliationCsv, buildReconciliationPrintHtml, buildRegisterCsv } from '../lib/bank-export.js';
import { bankCopies } from '../lib/bank-ledger.js';
import {
  accountKindOf, autoSelectStatementLines, computeReconciliation, lockReconciliation, reconcilableLines,
  reconciledLineMap, reopenReconciliation, summarizeAccounts,
} from '../lib/bank-reconcile.js';
import { groupReview } from '../lib/bank-sort.js';
import { downloadBlob } from '../lib/download.js';
import { answer, commit, moveBack, recordUndoSnapshot } from './bank-check-answers.js';
import {
  askAbove, brain, buildRegisterRows, computeDeposits, ensureReconDraft, extraMatches, filterChargesResult,
  filterDepositsResult, releaseRefund, sorted, visibleRowIdsForCurrentTab,
} from './bank-check-sorting.js';
import { audit, bank, baseCurrency, lineById, money, save, setLink, shortDay } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export const TABLE_CHANGES = [
  // Row selection checkbox
  [(t) => t.matches?.('[data-bank-select]'), (t) => {
    const id = t.dataset.bankSelect;
    if (t.checked) bank.selectedIds.add(id);
    else bank.selectedIds.delete(id);
    render();
  }],
  [(t) => t.matches?.('[data-bank-select-group]'), (t) => {
    const key = t.dataset.bankSelectGroup;
    const grp = groupReview(sorted().review).find(g => g.key === key);
    if (grp) {
      for (const item of grp.items) {
        if (t.checked) bank.selectedIds.add(item.line.id);
        else bank.selectedIds.delete(item.line.id);
      }
      render();
    }
  }],
  [(t) => t.matches?.('[data-bank-select-all]'), (t) => {
    const ids = visibleRowIdsForCurrentTab(
      filterChargesResult(sorted(), reconciledLineMap(bank.data.reconciliations)),
      filterDepositsResult(computeDeposits(), reconciledLineMap(bank.data.reconciliations)),
      buildRegisterRows(sorted(), computeDeposits(), reconciledLineMap(bank.data.reconciliations)),
    );
    if (t.checked) ids.forEach(id => bank.selectedIds.add(id));
    else ids.forEach(id => bank.selectedIds.delete(id));
    render();
  }],
  // Enterprise toolbar filters & sort
  [(t) => t.matches?.('[data-bank-filter-dir]'), (t) => { bank.filters.dir = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-filter-status]'), (t) => { bank.filters.status = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-hide-personal]'), (t) => { bank.hidePersonal = Boolean(t.checked); render(); }],
  [(t) => t.matches?.('[data-bank-sort]'), (t) => {
    const [col, dir] = String(t.value || 'date-desc').split('-');
    bank.sortState = { col: col || 'date', dir: dir || 'desc' };
    render();
  }],
];

export const RECON_CHANGES = [
  // Reconciliation check-off & setup changes
  [(t) => t.matches?.('[data-bank-recon-toggle]'), (t) => {
    if (!bank.reconDraft) return;
    const id = String(t.dataset.bankReconToggle);
    const set = new Set((bank.reconDraft.clearedIds || []).map(String));
    if (t.checked) set.add(id); else set.delete(id);
    bank.reconDraft.clearedIds = [...set];
    render();
  }],
  [(t) => t.matches?.('[data-bank-recon-account]'), (t) => {
    bank.reconDraft = null;
    bank.selectedAccount = t.value;
    ensureReconDraft(summarizeAccounts(bank.data.lines, bank.data.reconciliations, bank.data.accountMeta));
    render();
  }],
  [(t) => t.matches?.('[data-bank-recon-kind]') && bank.reconDraft, (t) => { bank.reconDraft.accountKind = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-recon-date]') && bank.reconDraft, (t) => { bank.reconDraft.statementDate = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-recon-opening]') && bank.reconDraft, (t) => { bank.reconDraft.openingBalance = Number(t.value || 0); render(); }],
  [(t) => t.matches?.('[data-bank-recon-ending]') && bank.reconDraft, (t) => { bank.reconDraft.endingBalance = Number(t.value || 0); render(); }],
];

function triggerCsvDownload(csvText, filename) {
  downloadBlob(new Blob(['\uFEFF' + csvText], { type: 'text/csv;charset=utf-8' }), filename);
}

function openPrintReport(html) {
  try {
    const win = typeof window.open === 'function' ? window.open('', '_blank', 'noopener,noreferrer') : null;
    if (win?.document) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus?.();
      win.print?.();
      return true;
    }
  } catch { /* fallback below */ }
  downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `reconciliation-${bank.reconDraft?.statementDate || 'report'}.html`);
  return true;
}

export const TABLE_CLICKS = [
  // Account cards & Opening Balance editor
  [(ds) => 'bankAccountCard' in ds, (ds) => {
    bank.selectedAccount = ds.bankAccountCard || '';
    bank.reconDraft = null;
    bank.selectedIds.clear();
    render();
  }],
  [(ds) => ds.bankOpeningOpen, (ds) => {
    bank.openingEditFor = bank.openingEditFor === ds.bankOpeningOpen ? '' : ds.bankOpeningOpen;
    render();
  }],
  [(ds) => 'bankOpeningCancel' in ds, () => { bank.openingEditFor = ''; render(); }],
  [(ds) => ds.bankOpeningSave, async (ds) => {
    const acc = ds.bankOpeningSave;
    const bal = Number(bank.host.querySelector('[data-bank-opening-balance]')?.value || 0);
    const dt = String(bank.host.querySelector('[data-bank-opening-date]')?.value || '').trim();
    const kind = String(bank.host.querySelector('[data-bank-opening-kind]')?.value || 'checking');
    if (!Number.isFinite(bal)) { bank.message = 'Enter a valid opening balance.'; render(); return; }
    bank.data.accountMeta[acc] = {
      openingBalance: Math.round(bal * 100) / 100,
      openingDate: dt,
      kind: kind === 'credit' ? 'credit' : 'checking',
      at: Date.now(),
    };
    bank.openingEditFor = '';
    bank.reconDraft = null;
    audit('opening_balance', `Updated opening balance for ${acc} to ${money(bal, baseCurrency())}`, { account: acc });
    if (await save()) bank.message = `Saved opening balance for ${acc}.`;
    render();
  }],
  [(ds) => ds.bankReconJump, (ds) => {
    bank.selectedAccount = ds.bankReconJump;
    bank.reconDraft = null;
    bank.pile = 'reconcile';
    render();
  }],
  // Enterprise Toolbar actions
  [(ds) => 'bankFilterClear' in ds, () => {
    bank.filters = { search: '', dir: 'all', status: 'all', minAmt: '', maxAmt: '' };
    bank.sortState = { col: 'date', dir: 'desc' };
    bank.selectedAccount = '';
    bank.hidePersonal = false;
    render();
  }],
  [(ds) => 'bankSweepPersonal' in ds, async () => {
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    const filteredOut = filterChargesResult(sorted(), reconMap);
    const rest0 = filteredOut.review.filter(item => !item.bill);
    const extra = extraMatches(filteredOut, rest0);
    const plan = planReview(rest0.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() });
    const { likelyPersonal } = splitPersonalFirst(plan.ask);
    const ids = likelyPersonal.map(item => item.line.id);
    if (!ids.length) return;
    recordUndoSnapshot(ids, `Mark ${ids.length} as Personal`);
    const now = Date.now();
    let count = 0;
    for (const id of ids) {
      if (reconMap.has(String(id))) continue;
      bank.data.answers[id] = { as: 'personal', at: now };
      if (bank.data.links[id] === 'none') setLink(id, undefined);
      count++;
    }
    bank.offer = null;
    bank.madeSub = '';
    audit('sweep_personal', `Marked ${count} charge(s) as personal`);
    bank.message = `Marked ${count} charge${count === 1 ? '' : 's'} as personal.`;
    await commit();
  }],
  [(ds) => 'bankDepSweepPersonal' in ds, async () => {
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    const filteredDep = filterDepositsResult(computeDeposits(), reconMap);
    const ids = filteredDep.review.map(r => r.line.id);
    if (!ids.length) return;
    recordUndoSnapshot(ids, `Mark ${ids.length} deposits as Personal`);
    const now = Date.now();
    let count = 0;
    for (const id of ids) {
      if (reconMap.has(String(id))) continue;
      bank.data.depositAnswers[id] = { value: 'skip', at: now };
      count++;
    }
    bank.offer = null;
    audit('dep_sweep_personal', `Marked ${count} deposit(s) as personal`);
    bank.message = `Marked ${count} deposit${count === 1 ? '' : 's'} as personal.`;
    await commit();
  }],
  [(ds) => 'bankAuditToggle' in ds, () => { bank.showAudit = !bank.showAudit; render(); }],
  [(ds) => ds.bankSortCol, (ds) => {
    const col = ds.bankSortCol;
    bank.sortState = bank.sortState.col === col
      ? { col, dir: bank.sortState.dir === 'asc' ? 'desc' : 'asc' }
      : { col, dir: col === 'payee' ? 'asc' : 'desc' };
    render();
  }],
  [(ds) => 'bankExportCsv' in ds || 'bankExportSelected' in ds, (ds) => {
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    const rows = buildRegisterRows(sorted(), computeDeposits(), reconMap)
      .filter(r => !('bankExportSelected' in ds) || bank.selectedIds.has(r.line.id));
    const csv = buildRegisterCsv(rows.map(r => ({
      date: r.line.date,
      account: r.account,
      direction: r.direction === 'in' ? 'In' : 'Out',
      payee: r.payee,
      description: r.rawBankText,
      amount: r.line.amount,
      status: r.status,
      category: r.category,
      bookTitle: r.bookTitle,
      memo: r.memo,
      receiptStatus: r.receiptStatus,
      reconciled: r.reconciled,
      id: r.line.id,
    })));
    triggerCsvDownload(csv, 'bank-check-register.csv');
    bank.message = `Exported ${rows.length} row${rows.length === 1 ? '' : 's'} to bank-check-register.csv.`;
    render();
  }],
  // Batch Selection & Sticky Bulk Actions
  [(ds) => 'bankSelectAll' in ds, () => {
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    const ids = visibleRowIdsForCurrentTab(
      filterChargesResult(sorted(), reconMap),
      filterDepositsResult(computeDeposits(), reconMap),
      buildRegisterRows(sorted(), computeDeposits(), reconMap),
    );
    ids.forEach(id => bank.selectedIds.add(id));
    render();
  }],
  [(ds) => 'bankSelectClear' in ds, () => { bank.selectedIds.clear(); render(); }],
  [(ds) => ds.bankBulk, async (ds) => {
    const action = ds.bankBulk;
    const bulkCat = bank.host.querySelector('[data-bank-bulk-cat]')?.value || '';
    const reconMap = reconciledLineMap(bank.data.reconciliations);
    const ids = [...bank.selectedIds];
    recordUndoSnapshot(ids, `bulk ${action} (${ids.length})`);
    let updated = 0, skippedLocked = 0;
    const now = Date.now();
    bank.inBatchAnswer = true;
    try {
      for (const id of ids) {
        if (reconMap.has(String(id))) { skippedLocked++; continue; }
        const line = lineById(id);
        if (!line) continue;
        if (isMoneyInLine(line)) {
          if (action === 'back') {
            bank.data.depositAnswers[id] = { value: '', at: now };
            bank.data.depositLinks[id] = { id: '', at: now };
            releaseRefund(id, now);
          } else if (action === 'transfer') {
            bank.data.depositAnswers[id] = { value: 'transfer_in', at: now };
          } else if (action === 'personal') {
            bank.data.depositAnswers[id] = { value: 'skip', at: now };
          } else if (action === 'business') {
            bank.data.depositAnswers[id] = { value: 'other_income', at: now };
            // The list also holds kinds of cost, which money in can't be.
            if (OTHER_INCOME_CATEGORIES.includes(bulkCat)) bank.data.depositCats[id] = { value: bulkCat, at: now };
          }
          updated++;
        } else {
          if (action === 'back') moveBack(id);
          else answer(id, action, null, bulkCat);
          updated++;
        }
      }
    } finally {
      bank.inBatchAnswer = false;
    }
    bank.selectedIds.clear();
    audit('bulk_action', `Bulk "${action}" applied to ${updated} transaction(s)`, { detail: skippedLocked ? `${skippedLocked} locked skipped` : '' });
    bank.message = `Updated ${updated} transaction${updated === 1 ? '' : 's'}${skippedLocked ? ` (${skippedLocked} locked skipped)` : ''}.`;
    await commit();
  }],
];

export const RECON_CLICKS = [
  // Reconciliation Tab actions
  [(ds) => 'bankReconSelectAll' in ds && bank.reconDraft, () => {
    const copiesSet = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
    const rows = reconcilableLines(bank.data.lines, bank.reconDraft.account, bank.reconDraft.statementDate, bank.data.reconciliations, {
      activeReconId: bank.reconDraft.id,
      copyIds: copiesSet,
    });
    bank.reconDraft.clearedIds = autoSelectStatementLines(rows);
    render();
  }],
  [(ds) => 'bankReconClearAll' in ds && bank.reconDraft, () => { bank.reconDraft.clearedIds = []; render(); }],
  [(ds) => ds.bankReconFilter, (ds) => { bank.reconFilters.mode = ds.bankReconFilter; render(); }],
  [(ds) => 'bankReconLock' in ds && bank.reconDraft, async () => {
    const copiesSet = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
    const rows = reconcilableLines(bank.data.lines, bank.reconDraft.account, bank.reconDraft.statementDate, bank.data.reconciliations, {
      activeReconId: bank.reconDraft.id,
      copyIds: copiesSet,
    });
    const summary = computeReconciliation({
      rows,
      clearedIds: bank.reconDraft.clearedIds || [],
      openingBalance: bank.reconDraft.openingBalance,
      endingBalance: bank.reconDraft.endingBalance,
      accountKind: bank.reconDraft.accountKind || accountKindOf(bank.reconDraft.account, bank.data.accountMeta),
    });
    const res = lockReconciliation(bank.reconDraft, summary);
    if (res.error) { bank.message = res.error; render(); return; }
    bank.data.reconciliations[res.recon.id] = res.recon;
    audit('recon_lock', `Locked ${res.recon.account} reconciliation through ${res.recon.statementDate} (${money(res.recon.endingBalance, baseCurrency())})`, {
      account: res.recon.account,
      reconId: res.recon.id,
    });
    bank.reconDraft = null;
    await save();
    bank.message = `Reconciliation locked for ${res.recon.account} (${shortDay(res.recon.statementDate)}).`;
    render();
  }],
  [(ds) => ds.bankReconReopen, async (ds) => {
    const rec = bank.data.reconciliations?.[ds.bankReconReopen];
    if (!rec) return;
    const reopened = reopenReconciliation(rec, 'Owner reopened');
    bank.data.reconciliations[rec.id] = reopened;
    bank.reconDraft = { ...reopened };
    bank.selectedAccount = rec.account;
    audit('recon_reopen', `Reopened reconciliation ${rec.account} (${rec.statementDate})`, { account: rec.account, reconId: rec.id });
    await save();
    bank.message = `Reopened reconciliation for ${rec.account} (${shortDay(rec.statementDate)}).`;
    render();
  }],
  [(ds) => 'bankReconCsv' in ds || ds.bankReconHistCsv || 'bankReconPrint' in ds || ds.bankReconHistPrint, (ds) => {
    const histId = ds.bankReconHistCsv || ds.bankReconHistPrint;
    const targetRecon = histId ? bank.data.reconciliations?.[histId] : bank.reconDraft;
    if (!targetRecon) return;
    const copiesSet = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
    const rows = reconcilableLines(bank.data.lines, targetRecon.account, targetRecon.statementDate, bank.data.reconciliations, {
      activeReconId: targetRecon.id,
      includeLockedOther: Boolean(histId),
      copyIds: copiesSet,
    });
    const summary = computeReconciliation({
      rows: histId ? rows.filter(r => (targetRecon.clearedIds || []).includes(r.line.id) || r.lockedRecon?.id === targetRecon.id) : rows,
      clearedIds: targetRecon.clearedIds || [],
      openingBalance: targetRecon.openingBalance,
      endingBalance: targetRecon.endingBalance,
      accountKind: targetRecon.accountKind || accountKindOf(targetRecon.account, bank.data.accountMeta),
    });
    if ('bankReconCsv' in ds || ds.bankReconHistCsv) {
      triggerCsvDownload(buildReconciliationCsv(targetRecon, summary), `reconciliation-${targetRecon.statementDate || 'draft'}.csv`);
      bank.message = 'Exported reconciliation CSV.';
      render();
    } else {
      openPrintReport(buildReconciliationPrintHtml(targetRecon, summary, { currency: baseCurrency() }));
    }
  }],
];
