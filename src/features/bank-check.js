// Bank check: every charge and deposit from the bank, sorted, matched to the books and closed a month at a time.
// This file opens the page and passes each press to the file that owns it; each part is in a bank-check-*.js file.
import { isMoneyInLine } from '../lib/bank-deposits.js';
import { bankCopies } from '../lib/bank-ledger.js';
import { mergeLines, parseStatement } from '../lib/bank-match.js';
import { monthsOfLines } from '../lib/bank-month.js';
import { onBankDataWritten } from '../lib/bank-store.js';
import '../styles/pages/bank-check.css';
import { ANSWER_CHANGES, ANSWER_CLICKS } from './bank-check-answer-clicks.js';
import { answer, commit, run, saveSplit, undoLast } from './bank-check-answers.js';
import { BANK_CLICKS, loadPlaid } from './bank-check-banks.js';
import { askAiForLeftovers, keepUp } from './bank-check-by-itself.js';
import { DEPOSIT_CHANGES, DEPOSIT_CLICKS, DETAIL_CHANGES, DETAIL_CLICKS, openInspector } from './bank-check-details.js';
import { explainPayouts, healedText, labelsText, noteOpenDeposits, readPayouts, syncLedger } from './bank-check-ledger.js';
import { CHECK_CLICKS, checkMonthBalance, MONTH_CHANGES, MONTH_CLICKS, showMonth, YES_CHANGES } from './bank-check-month-clicks.js';
import { RULE_CHANGES, RULE_CLICKS } from './bank-check-rules.js';
import { pileOf, readyItems, sorted } from './bank-check-sorting.js';
import { bankDesk } from './bank-check-helper.js';
import { audit, bank, lineById, load, save, withEveryDate } from './bank-check-state.js';
import { RECON_CHANGES, RECON_CLICKS, TABLE_CHANGES, TABLE_CLICKS } from './bank-check-table.js';
import { onExternalBankData, render } from './bank-check-view.js';
import { findByData, spotlight } from './money-links.js';

export { bankDesk };
export { doForYouQuietly } from './bank-check-by-itself.js';

const NOWHERE = { closest: () => null };
/** For the phone's Bank screen (src/app/phone/bank.js): this page's own answers, pressed without the page being open. */
export const bankHand = {
  lines: () => bankDesk.lines(),
  /** The charges the app is sure of, which one press files. */
  ready: () => withEveryDate(() => readyItems()).length,
  /** One of the page's own buttons, by what it carries. @param {Record<string, string>} ds @returns {Promise<string>} what the page says about it */
  async press(ds) {
    const act = ANSWER_CLICKS.find(([when]) => when(/** @type {any} */ (ds)));
    if (act) await withEveryDate(() => act[1](/** @type {any} */ (ds), /** @type {any} */ (NOWHERE)));
    return bank.message;
  },
  /** What the last answer can be taken back as, or nothing. */
  undoName: () => bank.undoEntry?.label || '',
  /** The last thing that can be undone, to tell whether a press just made it. */
  undoMark: () => bank.undoEntry,
  undo: undoLast,
};

export async function mountBankCheck(element, dependencies) {
  bank.deps = dependencies;
  onBankDataWritten(onExternalBankData);
  if (!bank.deps.publisher?.()) { element.innerHTML = '<p class="finder-note">Only the publisher can check the bank.</p>'; return; }
  if (bank.host !== element) {
    bank.host = element;
    bank.host.addEventListener('click', onClick);
    bank.host.addEventListener('change', onChange);
    bank.host.addEventListener('input', onInput);
    bank.host.addEventListener('keydown', onKeydown);
  }
  await load();
  bank.payouts = readPayouts();
  render();
  const explained = explainPayouts();
  syncLedger().then(done => {
    const parts = [];
    if (done?.healed) parts.push(healedText(done.healed));
    if (done?.labels) parts.push(labelsText(done.labels));
    if (done?.swapped) parts.push(`${done.swapped} receipt${done.swapped === 1 ? '' : 's'} you filed replaced the bank’s row in your expense ledger, so each cost is counted once.`);
    if (!parts.length) return;
    bank.message = parts.join(' ');
    render();
  }).catch(error => console.warn('[bank-check] ledger filing', error)).then(() => explained).then(keepUp).catch(error => console.warn('[bank-check] by itself', error));
  loadPlaid().then(render);
  bank.deps.restoreFoundReceipts?.().then(render, () => {});
  noteOpenDeposits();
  askAiForLeftovers();
}

function onInput(event) {
  const el = event.target;
  if (!el?.matches) return;
  if (el.matches('[data-bank-balance]')) {
    bank.typing[el.dataset.account] = { ...bank.typing[el.dataset.account], [el.dataset.bankBalance]: el.value };
    el.removeAttribute('aria-invalid');
    return;
  }
  if (bank.month) {
    if (el.matches('[data-bank-month-start]')) { bank.month.start = el.value; return; }
    if (el.matches('[data-bank-month-end]')) { bank.month.end = el.value; return; }
  }
  if (el.matches('[data-bank-search]')) { bank.filters.search = el.value; render(); return; }
  if (el.matches('[data-bank-filter-min]')) { bank.filters.minAmt = el.value; render(); return; }
  if (el.matches('[data-bank-filter-max]')) { bank.filters.maxAmt = el.value; render(); return; }
  if (el.matches('[data-bank-match-query]')) { bank.matchQuery = el.value; render(); return; }
  if (el.matches('[data-bank-recon-search]')) { bank.reconFilters.search = el.value; render(); return; }
  if (bank.reconDraft) {
    if (el.matches('[data-bank-recon-opening]')) { bank.reconDraft.openingBalance = Number(el.value || 0); return; }
    if (el.matches('[data-bank-recon-ending]')) { bank.reconDraft.endingBalance = Number(el.value || 0); return; }
  }
  if (el.matches('[data-bank-erule-name]')) { bank.ruleDraft.name = el.value; return; }
  if (el.matches('[data-bank-erule-payee]')) { bank.ruleDraft.payee = el.value; return; }
  if (el.matches('[data-bank-erule-memo]')) { bank.ruleDraft.memo = el.value; return; }
  if (el.matches('[data-bank-erule-cval]')) {
    const idx = Number(el.dataset.bankEruleCval);
    if (bank.ruleDraft.conditions[idx]) bank.ruleDraft.conditions[idx].value = el.value;
    return;
  }
  if (el.matches('[data-bank-erule-cval2]')) {
    const idx = Number(el.dataset.bankEruleCval2);
    if (bank.ruleDraft.conditions[idx]) bank.ruleDraft.conditions[idx].value2 = el.value;
    return;
  }
  if (el.matches('[data-bank-erule-spct]')) {
    const idx = Number(el.dataset.bankEruleSpct);
    if (bank.ruleDraft.splitTemplate[idx]) bank.ruleDraft.splitTemplate[idx].pct = Number(el.value || 0);
    return;
  }
  if (el.matches('[data-bank-ms-amt]')) {
    const idx = Number(el.dataset.bankMsAmt);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].amount = el.value;
    return;
  }
  if (el.matches('[data-bank-ms-memo]')) {
    const idx = Number(el.dataset.bankMsMemo);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].memo = el.value;
    return;
  }
  if (el.matches('[data-bank-ms-trip]')) {
    const idx = Number(el.dataset.bankMsTrip);
    if (bank.splitDraft[idx]) bank.splitDraft[idx].tripId = el.value;
  }
}

function visibleKeyboardLineIds() {
  if (!bank.host) return [];
  if (bank.pile === 'review' || bank.pile === 'deposits' || bank.pile === 'month') {
    return [...bank.host.querySelectorAll('.bank-row-review[data-bank-line]')].map(el => el.dataset.bankLine).filter(Boolean);
  }
  return [];
}

function onKeydown(event) {
  const input = event.target.closest?.('[data-bank-split-amount]');
  if (event.key === 'Enter' && input) {
    event.preventDefault();
    if (saveSplit(input.dataset.bankSplitAmount)) commit();
    return;
  }
  const balance = event.target.closest?.('[data-bank-balance]');
  if (event.key === 'Enter' && balance) {
    event.preventDefault();
    checkMonthBalance(balance.dataset.account);
    return;
  }
  if (event.key === 'Escape') {
    if (bank.openMenuId) { bank.openMenuId = ''; render(); return; }
    if (bank.inspectLineId) { bank.inspectLineId = ''; render(); return; }
    if (bank.filtersOpen) { bank.filtersOpen = false; render(); return; }
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (bank.inspectLineId || !['review', 'deposits', 'month'].includes(bank.pile)) return;

  const key = event.key.toLowerCase();
  if (key === 'u' && bank.undoEntry) {
    event.preventDefault();
    undoLast();
    return;
  }
  const ids = visibleKeyboardLineIds();
  if (!ids.length) return;

  if (key === 'j' || key === 'k' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !bank.activeLineId) return;
    event.preventDefault();
    const step = (key === 'j' || event.key === 'ArrowDown') ? 1 : -1;
    const curIdx = ids.indexOf(bank.activeLineId);
    const nextIdx = curIdx === -1 ? 0 : Math.max(0, Math.min(ids.length - 1, curIdx + step));
    bank.activeLineId = ids[nextIdx];
    render();
    const el = findByData(bank.host, '[data-bank-line]', 'bankLine', bank.activeLineId);
    el?.scrollIntoView?.({ block: 'nearest' });
    return;
  }

  if (!bank.activeLineId || !ids.includes(bank.activeLineId)) return;
  if (event.key === 'Enter' && !event.target.closest?.('button, a, summary')) {
    event.preventDefault();
    openInspector(bank.activeLineId);
    return;
  }
  if (bank.pile !== 'deposits' && (key === 'b' || key === 'p' || key === 't')) {
    const map = { b: 'business', p: 'personal', t: 'transfer' };
    const line = lineById(bank.activeLineId);
    if (!line) return;
    const item = sorted().review.find(it => it.line.id === bank.activeLineId);
    if (!item && isMoneyInLine(line)) return;
    if (item?.cash && key === 'b') return;
    event.preventDefault();
    const as = item?.cash && key === 't' ? 'cash' : map[key];
    const nextIds = ids.filter(id => id !== bank.activeLineId);
    const oldIdx = ids.indexOf(bank.activeLineId);
    answer(bank.activeLineId, as);
    bank.activeLineId = nextIds[Math.min(oldIdx, Math.max(0, nextIds.length - 1))] || '';
    commit();
  }
}

const CHANGES = [...YES_CHANGES, ...TABLE_CHANGES, ...DEPOSIT_CHANGES, ...RECON_CHANGES, ...RULE_CHANGES, ...DETAIL_CHANGES, ...ANSWER_CHANGES, ...MONTH_CHANGES];

async function onChange(event) {
  const t = event.target;

  for (const [pressed, run] of CHANGES) if (pressed(t, event)) return run(t, event);
  const input = event.target.closest('[data-bank-file]');
  if (!input?.files?.length) return;
  const file = input.files[0];
  await run('file', async () => {
    if (file.size > 8 * 1024 * 1024) return 'That file is too large for a statement. Download a shorter period from your bank.';
    const { lines, problem } = parseStatement(await file.text(), { fileName: file.name, currency: 'CAD' });
    if (problem) return problem;
    const before = bank.data.lines.length;
    bank.data.lines = mergeLines(bank.data.lines, lines);
    audit('statement_import', `Imported ${file.name} (${bank.data.lines.length - before} new lines)`);
    await save();
    const added = bank.data.lines.length - before;
    bank.period = 'all';
    bank.shownMonth = '';
    if (!added) return `Every line in ${file.name} was already here.`;
    bank.deps.onBankUpdated?.();
    const fresh = new Set(lines.map(l => l.id));
    const copies = [...bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys()].filter(id => fresh.has(id)).length;
    const note = copies ? ` ${copies} of them ${copies === 1 ? 'was' : 'were'} already here from your connected bank, so ${copies === 1 ? 'it is' : 'they are'} set aside as copies and counted once.` : '';
    return `Added ${added} charge${added === 1 ? '' : 's'} from ${file.name}.${note}`;
  });
}

const CLICKS = [...MONTH_CLICKS, ...TABLE_CLICKS, ...DEPOSIT_CLICKS, ...DETAIL_CLICKS, ...RECON_CLICKS, ...RULE_CLICKS, ...ANSWER_CLICKS, ...CHECK_CLICKS, ...BANK_CLICKS];

async function onClick(event) {
  if (event.target.closest('.bank-month > summary')) { bank.monthOpen = !bank.monthOpen; return; }
  if (event.target.matches?.('[data-bank-drawer-backdrop]')) {
    bank.inspectLineId = '';
    render();
    return;
  }
  const clickedMenuTrigger = event.target.closest('[data-bank-menu-toggle]');
  const insideMenu = event.target.closest('.bank-more-menu');
  if (bank.openMenuId && !clickedMenuTrigger && !insideMenu) {
    bank.openMenuId = '';
    render();
  }
  const target = event.target.closest('button');
  if (!target) {
    const rowEl = event.target.closest('.bank-row[data-bank-line], .bm-rows [data-bank-line]');
    if (rowEl && !event.target.closest('input, select, label, a, summary, details, .bank-more-menu, .bank-catstrip, .bank-split')) {
      const id = rowEl.dataset.bankLine;
      if (id && lineById(id) && ['month', 'review', 'done', 'aside', 'deposits'].includes(bank.pile)) {
        bank.activeLineId = id;
        openInspector(id);
      }
    }
    return;
  }
  if (target.disabled) return;
  const ds = target.dataset;

  if (ds.bankMenuToggle) {
    bank.openMenuId = bank.openMenuId === ds.bankMenuToggle ? '' : ds.bankMenuToggle;
    render();
    return;
  }
  if (insideMenu) bank.openMenuId = '';
  for (const [pressed, run] of CLICKS) if (pressed(ds, target, event)) return run(ds, target, event);
}

/** Opens one month, for the To-do list. */
export function focusBankMonth(month) {
  if (!bank.host || !monthsOfLines(bank.data.lines).includes(month)) return false;
  bank.pile = 'month';
  showMonth(month);
  return true;
}

export function focusBankLine(id) {
  if (!bank.host || !lineById(id)) return false;
  if (bank.pile === 'month') bank.pile = 'review';
  let wherePile = pileOf(sorted(), id);
  if (!wherePile && bank.period !== 'all') { bank.period = 'all'; wherePile = pileOf(sorted(), id); }
  if (!wherePile) return false;
  bank.pile = wherePile; bank.message = ''; bank.offer = null;
  render();
  const el = findByData(bank.host, '[data-bank-line]', 'bankLine', id);
  if (!el) return false;
  spotlight(el);
  return true;
}
