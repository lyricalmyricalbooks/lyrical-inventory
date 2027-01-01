// Drawing the page: the top, the piles, the side panel and the banks.
import { autoMode } from '../lib/auto-done.js';
import { isMoneyInLine } from '../lib/bank-deposits.js';
import {
  renderAccountCards, renderAccountChips, renderAuditDrawer, renderBulkBar, renderDepositsView,
  renderEnterpriseRulesView, renderEnterpriseToolbar, renderInspectorDrawer, renderReconcileView, renderRegisterView,
} from '../lib/bank-enterprise-view.js';
import { bankNeedText, banksNeedingYou } from '../lib/bank-health.js';
import { artistPayoutsForBank, bankCopies, manualMatchCandidates } from '../lib/bank-ledger.js';
import { accountLabel } from '../lib/bank-match.js';
import { monthActions, monthSteps, renderAutoRules } from '../lib/bank-month-view.js';
import { monthsOfLines, monthTitle, monthWords } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import {
  accountKindOf, computeReconciliation, diagnoseReconDifference, reconcilableLines, reconciledLineMap,
  summarizeAccounts,
} from '../lib/bank-reconcile.js';
import { orderedBankRules } from '../lib/bank-rules.js';
import { cleanBankData, mergeBankData } from '../lib/bank-sort.js';
import { fromCents, toCents } from '../lib/cents.js';
import { escapeHtml as esc } from '../lib/html.js';
import { monthLocks } from '../lib/month-close.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { autoNow, monthPlan, openMonth, renderMonth, renderMonthView } from './bank-check-month.js';
import { renderAside, renderDone, renderReview } from './bank-check-piles.js';
import {
  askAbove, buildRegisterRows, categoryFor, computeDeposits, depositPool, ensureReconDraft, filterChargesResult,
  filterDepositsResult, ledgerCosts, sorted,
} from './bank-check-sorting.js';
import {
  ANSWER_WORD, bank, baseCurrency, categories, enterpriseContext, lineById, MAX_LINES, memoTextOf, PERIODS, PILE_ICON,
  PILE_NOTE, PILES, shortDay, uidOf,
} from './bank-check-state.js';
import { ringHtml } from './bento.js';

export function onExternalBankData(uid, next) {
  if (!bank.deps || bank.savingSelf || uid !== uidOf()) return;
  bank.data = cleanBankData(mergeBankData(cleanBankData(next, { maxLines: MAX_LINES }), bank.data), { maxLines: MAX_LINES });
  bank.judged = null;
  if (bank.host && !bank.filing) render();
}

export function render() {
  if (!bank.host) return;
  const activeEl = document.activeElement;
  const restoreAttr = activeEl?.dataset?.bankSearch !== undefined ? '[data-bank-search]'
    : activeEl?.dataset?.bankReconSearch !== undefined ? '[data-bank-recon-search]'
      : activeEl?.dataset?.bankMatchQuery !== undefined ? '[data-bank-match-query]'
        : '';
  const selStart = restoreAttr ? activeEl.selectionStart : null;

  const banks = bank.plaid?.items || [];
  if (!bank.data.lines.length) {
    bank.host.innerHTML = `<div class="bank-check">
      <section class="bank-hello">
        <span class="bank-hello-pic" aria-hidden="true"><i>${moreIconHtml('payments')}</i><i>${moreIconHtml('receipt-doc')}</i><i>${moreIconHtml('tax')}</i></span>
        <h3 class="bank-hello-title">Sort your bank charges and deposits</h3>
        <p>Business costs go into your books, and receipts match themselves.</p>
      </section>
      ${renderMessage()}
      ${renderSources(banks)}
    </div>`;
    return;
  }

  if (bank.pile === 'month') openMonth();
  const outRaw = sorted();
  const depRaw = computeDeposits();
  const reconMap = reconciledLineMap(bank.data.reconciliations);
  const copiesSet = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());

  const unreviewedOutIds = new Set([...outRaw.review, ...outRaw.confirm].map(x => x.line.id));
  const unreviewedInIds = new Set([...depRaw.ready, ...depRaw.review].map(x => x.line.id));
  const accounts = summarizeAccounts(bank.data.lines, bank.data.reconciliations, bank.data.accountMeta, {
    unreviewedOutIds,
    unreviewedInIds,
    copyIds: copiesSet,
  });

  const filteredOut = filterChargesResult(outRaw, reconMap);
  const filteredDep = filterDepositsResult(depRaw, reconMap);
  const registerRows = buildRegisterRows(outRaw, depRaw, reconMap);

  const counts = {
    review: filteredOut.review.length + filteredOut.confirm.length,
    done: filteredOut.done.length,
    aside: filteredOut.aside.length,
    deposits: filteredDep.ready.length + filteredDep.review.length,
    register: registerRows.length,
    reconcile: Object.values(bank.data.reconciliations || {}).filter(r => r && r.status === 'locked').length,
    rules: orderedBankRules(bank.data.rules).length,
  };

  const totalOut = outRaw.review.length + outRaw.confirm.length + outRaw.done.length + outRaw.aside.length;
  const sortedOutCount = outRaw.done.length + outRaw.aside.length;
  const wanting = bank.plaid?.configured ? banksNeedingYou(banks) : [];
  const pct = totalOut ? Math.round((sortedOutCount / totalOut) * 100) : 100;
  const waitingCount = outRaw.review.length + outRaw.confirm.length;
  const waitingIn = unreviewedInIds.size;
  const cur = baseCurrency();

  const activeSelTotalCents = [...bank.selectedIds].reduce((s, id) => {
    const l = lineById(id);
    return s + (l ? Math.abs(toCents(l.amount)) : 0);
  }, 0);

  const { workspaceHtml, view } = workspaceHtmlFor({ outRaw, depRaw, reconMap, copiesSet, accounts, filteredOut, filteredDep, registerRows, cur });

  const inspectLine = bank.inspectLineId ? lineById(bank.inspectLineId) : null;
  const drawerHtml = drawerHtmlFor(reconMap, cur, inspectLine);

  const words = view ? monthWords(view) : null;
  const top = view ? `<section class="bank-head bm-top${words.clear ? ' is-clear' : ''}${view.closed ? ' is-closed' : ''}" aria-label="${esc(monthTitle(bank.shownMonth))}">
        <div class="bm-ring">${ringHtml(view.total ? view.answered / view.total * 100 : 100, `${view.answered} of ${view.total} lines have an answer`)}<b aria-hidden="true">${view.answered} of ${view.total}</b></div>
        <div class="bank-tally"><p class="bank-tally-title">${esc(words.title)}</p><p class="bank-tally-sub">${esc(words.sub)}</p></div>
        <div class="bank-head-actions">${monthActions({ months: monthsOfLines(bank.data.lines), month: bank.shownMonth, name: monthTitle, canSync: banks.length > 0, busy: bank.busy, piles: PILES.map(([value, label]) => [value, label, PILE_NOTE[value]]), reopen: monthLocks(view, bank.data.reconciliations).length > 0 })}</div>
        ${view.closed && !bank.step ? '' : monthSteps(view, bank.doneAt.step, cur, autoNow())}
      </section>
      ${renderMessage()}` : '';
  bank.host.innerHTML = `
    <div class="bank-check${view ? ' is-month' : ''}">
      ${view ? top : `<section class="bank-head${waitingCount || waitingIn ? '' : ' is-clear'}" aria-label="Bank charges">
        ${ringHtml(pct, `${sortedOutCount} of ${totalOut} charges sorted`)}
        <div class="bank-tally">
          <p class="bank-tally-title">${waitingCount ? `${waitingCount} charge${waitingCount === 1 ? ' needs' : 's need'} an answer` : waitingIn ? `${waitingIn} deposit${waitingIn === 1 ? ' needs' : 's need'} an answer` : 'Everything has an answer'}</p>
          <p class="bank-tally-sub">${sortedOutCount} of ${totalOut} charges sorted in these dates${waitingCount && waitingIn ? ` · ${waitingIn} deposit${waitingIn === 1 ? '' : 's'} waiting in Money in` : ''}</p>
        </div>
        <div class="bank-head-actions">
          <button type="button" class="btn quiet" data-bank-pile="month">‹ Back to the month</button>
          ${banks.length ? `<button type="button" class="btn gold" data-bank-sync ${bank.busy ? 'disabled' : ''}>${bank.busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
          <label class="btn ${banks.length ? 'quiet' : 'gold'} bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${bank.busy ? 'disabled' : ''}>Add a statement file</label>
        </div>
      </section>
      ${renderMessage()}
      <div class="bank-tiles" role="group" aria-label="Which charges to show">
        ${PILES.filter(([value]) => PILE_ICON[value]).map(([value, label]) => `<button type="button" class="bank-tile" data-bank-pile="${value}" aria-pressed="${bank.pile === value}"><span class="bank-tile-ic" aria-hidden="true">${moreIconHtml(PILE_ICON[value])}</span><strong>${counts[value]}</strong><span>${label}</span></button>`).join('')}
      </div>
      <div class="bank-toolbar">
        <div class="bank-tools" role="group" aria-label="More bank views">
          ${PILES.filter(([value]) => !PILE_ICON[value]).map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-pile="${value}" aria-pressed="${bank.pile === value}">${label}</button>`).join('')}
        </div>
        <div class="finder-period bank-periods" role="group" aria-label="Which dates to show">
          ${PERIODS.map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-period="${value}" aria-pressed="${bank.period === value}">${label}</button>`).join('')}
        </div>
      </div>
      ${bank.pile !== 'reconcile' && bank.pile !== 'rules' ? renderEnterpriseToolbar({ accountChips: renderAccountChips({ accounts, selectedAccount: bank.selectedAccount }), filters: bank.filters, sort: bank.sortState, auditCount: (bank.data.auditLog || []).length, showAudit: bank.showAudit, filtersOpen: bank.filtersOpen, groupShops: bank.groupShops, showGroupToggle: bank.pile === 'review', hidePersonal: bank.hidePersonal, showHidePersonal: bank.pile === 'register' }) : ''}`}
      ${renderAuditDrawer({ auditLog: bank.data.auditLog, open: bank.showAudit })}
      ${renderBulkBar({ selectedIds: bank.selectedIds, selectedTotal: fromCents(activeSelTotalCents), categories: categories(), currency: cur })}
      ${workspaceHtml}
      ${drawerHtml}
      <details class="finder-failures bank-list bank-more" ${wanting.length ? 'open' : ''}>
        <summary><span class="finder-failures-sum">Banks and statement files</span><span class="finder-failures-hint">${wanting.length ? `<span class="bank-more-need">${esc(wanting.length === 1 ? `${wanting[0].institution} needs you` : `${wanting.length} banks need you`)}</span> · ` : ''}${banks.length ? `${banks.length} bank${banks.length === 1 ? '' : 's'} connected` : 'Connect a bank so charges come in by themselves'} · ${bank.data.lines.length} line${bank.data.lines.length === 1 ? '' : 's'} kept</span></summary>
        <div class="bank-more-body">
          ${renderSources(banks)}
          <p class="bank-foot"><button type="button" class="btn sm quiet" data-bank-clear ${bank.busy ? 'disabled' : ''}>Remove statement lines</button> <span class="finder-note">Connected banks stay connected. Charges still pending at the bank arrive once they post.</span></p>
        </div>
      </details>
    </div>`;

  afterDrawing(restoreAttr, selStart);
}

/** What fills the middle of the page: the month, the deposits, the statement check, the rules or the list of charges. */
function workspaceHtmlFor({ outRaw, depRaw, reconMap, copiesSet, accounts, filteredOut, filteredDep, registerRows, cur }) {
  let workspaceHtml = '';
  let view = null;
  if (bank.pile === 'month') {
    view = monthPlan(outRaw, depRaw, reconMap, copiesSet);
    workspaceHtml = renderMonthView(view, { charges: outRaw, deposits: depRaw, reconMap });
  } else if (bank.pile === 'review') workspaceHtml = renderReview(filteredOut);
  else if (bank.pile === 'done') workspaceHtml = renderDone(filteredOut);
  else if (bank.pile === 'aside') workspaceHtml = renderAside(filteredOut);
  else if (bank.pile === 'deposits') {
    workspaceHtml = renderDepositsView({
      deposits: filteredDep,
      currency: cur,
      memos: bank.data.memos,
      depositCats: bank.data.depositCats,
      reconciledMap: reconMap,
      selectedIds: bank.selectedIds,
      openMenuId: bank.openMenuId,
      activeLineId: bank.activeLineId,
    });
  } else if (bank.pile === 'register') {
    workspaceHtml = renderRegisterView({
      rows: registerRows,
      sort: bank.sortState,
      selectedIds: bank.selectedIds,
      currency: cur,
    });
  } else if (bank.pile === 'reconcile') {
    const active = ensureReconDraft(accounts);
    const rRows = reconcilableLines(bank.data.lines, active.account, active.statementDate, bank.data.reconciliations, {
      activeReconId: active.id,
      copyIds: copiesSet,
    });
    const rSummary = computeReconciliation({
      rows: rRows,
      clearedIds: active.clearedIds || [],
      openingBalance: active.openingBalance,
      endingBalance: active.endingBalance,
      accountKind: active.accountKind || accountKindOf(active.account, bank.data.accountMeta),
    });
    const diags = diagnoseReconDifference(rSummary.differenceCents, rRows, active.clearedIds || []);
    const history = Object.values(bank.data.reconciliations || {})
      .filter(r => r && r.account)
      .sort((a, b) => String(b.statementDate || '').localeCompare(String(a.statementDate || '')));
    const accountsPanel = accounts.length
      ? `<details class="finder-failures bank-list bank-accounts-panel" ${bank.openingEditFor ? 'open' : ''}>
          <summary><span class="finder-failures-sum">Account balances &amp; opening balance <span class="bank-count">${accounts.length}</span></span><span class="finder-failures-hint">Edit starting balances or jump to an account</span></summary>
          <div class="bank-more-body">${renderAccountCards({ accounts, selectedAccount: bank.selectedAccount, openingEditFor: bank.openingEditFor, accountMeta: bank.data.accountMeta, currency: cur })}</div>
        </details>`
      : '';
    workspaceHtml = `${accountsPanel}${renderReconcileView({
      accounts,
      activeRecon: active,
      reconRows: rRows,
      reconSummary: rSummary,
      diagnostics: diags,
      history,
      reconFilters: bank.reconFilters,
      currency: cur,
    })}${renderMonth()}`;
  } else if (bank.pile === 'rules') {
    const ent = enterpriseContext();
    workspaceHtml = renderAutoRules({ ...autoMode(bank.data.prefs?.auto), limit: askAbove() }) + renderEnterpriseRulesView({
      rules: bank.data.rules,
      draft: bank.ruleDraft,
      preview: bank.rulePreview,
      categories: categories(),
      books: ent.books,
      currency: cur,
    });
  }
  return { workspaceHtml, view };
}

/** The side panel with one line's details. */
function drawerHtmlFor(reconMap, cur, inspectLine) {
  let drawerHtml = '';
  if (inspectLine) {
    const ent = enterpriseContext();
    const lockRecon = reconMap.get(String(inspectLine.id)) || null;
    const isMoneyIn = isMoneyInLine(inspectLine);
    const ansObj = isMoneyIn ? bank.data.depositAnswers?.[inspectLine.id] : bank.data.answers?.[inspectLine.id];
    const pool = isMoneyIn
      ? depositPool()
      : [...ledgerCosts(), ...artistPayoutsForBank(ent.states, ent.books)];
    const candidates = manualMatchCandidates(inspectLine, pool, { query: bank.matchQuery });

    drawerHtml = renderInspectorDrawer({
      line: inspectLine,
      tab: isMoneyIn && bank.inspectTab === 'split' ? 'details' : bank.inspectTab,
      isLocked: Boolean(lockRecon),
      lockRecon,
      details: {
        payee: prettyShop(inspectLine.description) || inspectLine.description,
        memo: memoTextOf(inspectLine.id),
        cat: (isMoneyIn ? bank.data.depositCats?.[inspectLine.id]?.value : ansObj?.cat) || categoryFor(inspectLine) || '',
        bookId: ansObj?.bookId || '',
        trip: ansObj?.trip || '',
      },
      splitDraft: bank.splitDraft,
      matchQuery: bank.matchQuery,
      matchCandidates: candidates,
      selectedMatchIds: bank.selectedMatchIds,
      categories: categories(),
      books: ent.books,
      currency: cur,
      isMoneyIn,
    });
  }
  return drawerHtml;
}

/** Opens the side panel if there is one, and puts the cursor back in the search box. */
function afterDrawing(restoreAttr, selStart) {
  const dlg = bank.host.querySelector('dialog.bank-drawer-backdrop');
  if (dlg) {
    if (typeof dlg.showModal === 'function' && !dlg.open) {
      try { dlg.showModal(); } catch { dlg.setAttribute('open', ''); }
    } else if (!dlg.hasAttribute('open')) {
      dlg.setAttribute('open', '');
    }
    dlg.addEventListener('cancel', e => {
      e.preventDefault();
      bank.inspectLineId = '';
      render();
    }, { once: true });
  }

  if (restoreAttr) {
    const restored = bank.host.querySelector(restoreAttr);
    if (restored) {
      restored.focus();
      if (selStart != null && typeof restored.setSelectionRange === 'function') {
        try { restored.setSelectionRange(selStart, selStart); } catch { /* ignore */ }
      }
    }
  }
}

function renderMessage() {
  if (!bank.message && !bank.offer && !bank.undoEntry) return '<p class="sr-only" role="status"></p>';
  const see = bank.madeSub && bank.deps.openSubscription ? `<button type="button" class="btn sm" data-bank-open-sub="${esc(bank.madeSub)}">Check it in the Tax Centre</button>` : '';
  const as = bank.offer ? (bank.offer.as === 'business' && bank.offer.cat ? `business · ${bank.offer.cat}` : (ANSWER_WORD[bank.offer.as] || bank.offer.as).toLowerCase()) : '';
  const undoBtn = bank.undoEntry ? '<button type="button" class="btn sm" data-bank-undo-last>Undo</button>' : '';
  return `<div class="bank-message" role="status"><span>${esc(bank.message)}</span>${undoBtn}${bank.offer ? `<button type="button" class="btn sm" data-bank-rule>Always file “${esc(bank.offer.match)}” as ${esc(as)}</button>` : ''}${see}</div>`;
}

function renderSources(banks) {
  return `<div class="bank-sources">
    <section class="bank-source" aria-labelledby="bank-plaid-title">
      <h4 id="bank-plaid-title">Connected banks and cards</h4>
      ${renderPlaid(banks)}
    </section>
    <section class="bank-source" aria-labelledby="bank-file-title">
      <h4 id="bank-file-title">Statement file</h4>
      <p class="finder-note">Download your account or card activity as a CSV file from your bank’s website. Works with any bank.</p>
      ${bank.data.lines.length ? '' : `<label class="btn gold bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${bank.busy ? 'disabled' : ''}>Add a statement file</label>`}
    </section>
  </div>`;
}

function renderPlaid(banks) {
  if (!bank.deps.service?.()) return '<p class="finder-note">Connect Firebase Cloud in Settings › Cloud services (or your legacy Google Sheet script) first.</p>';
  if (bank.plaid === null) return '<p class="finder-note">Checking bank connection service…</p>';
  if (!bank.plaid.configured) {
    return `<p class="finder-note">Links your bank through Plaid so new charges come in by themselves. Plaid’s Trial plan is free for up to 10 bank connections.</p>
      <details class="bank-setup"><summary>How to set it up</summary><ol>
        <li>Sign up at plaid.com and choose the free Trial plan.</li>
        <li>In Plaid’s dashboard, request Production access for Transactions, then copy your client ID and Production secret.</li>
        <li>Save <code>PLAID_CLIENT_ID</code> and <code>PLAID_SECRET</code> in Google Cloud Secret Manager (or in your legacy script properties if rolled back).</li>
        <li>Come back here and press Connect a bank or card.</li></ol>
        <p class="finder-note">The keys stay on the backend, never in the browser.</p></details>`;
  }
  const needs = new Map(banksNeedingYou(banks).map(need => [need.itemId, need]));
  return `${banks.length ? `<ul class="bank-banks">${banks.map(item => bankRow(item, needs.get(item.itemId))).join('')}</ul>` : '<p class="finder-note">No bank or card connected yet.</p>'}
    <div class="bank-plaid-actions">
      <button type="button" class="btn ${banks.length ? '' : 'gold'}" data-bank-connect ${bank.busy || banks.length >= 10 ? 'disabled' : ''}>Connect a bank or card</button>
      ${banks.length && !bank.data.lines.length ? `<button type="button" class="btn gold" data-bank-sync ${bank.busy ? 'disabled' : ''}>${bank.busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
    </div>
    ${bank.plaid.env === 'sandbox' ? '<p class="finder-note">Test mode: these are Plaid’s sample banks, not real ones.</p>' : ''}`;
}

function bankRow(item, need) {
  const name = esc(item.institution || 'Your bank');
  const accountsText = Array.isArray(item.accounts) && item.accounts.length
    ? item.accounts.map(accountLabel).filter(Boolean).join(' · ')
    : '';
  const note = need
    ? `<span class="bank-bank-need bank-bank-need--${need.kind}" role="status">${esc(bankNeedText(need))}</span>`
    : item.added ? `<span class="finder-note">Connected ${esc(shortDay(item.added))}</span>` : '';
  const fix = need && need.kind !== 'problem' ? (need.kind === 'expiring' ? 'Renew' : 'Log in again') : need ? 'Reconnect' : '';
  return `<li class="${need ? 'bank-bank-wants' : ''}"><span class="bank-bank-text"><strong>${name}</strong>${accountsText ? `<span class="bank-bank-accounts">${esc(accountsText)}</span>` : ''}${note}</span>
      <span class="bank-bank-actions">
        ${fix ? `<button type="button" class="btn sm gold" data-bank-reconnect="${esc(item.itemId)}" ${bank.busy ? 'disabled' : ''}>${bank.busy === `reconnect:${item.itemId}` ? 'Opening…' : fix}</button>` : ''}
        <button type="button" class="btn sm" data-bank-accounts="${esc(item.itemId)}" ${bank.busy ? 'disabled' : ''}>${bank.busy === `accounts:${item.itemId}` ? 'Opening…' : 'Add or change accounts'}</button>
        <button type="button" class="btn sm quiet" data-bank-disconnect="${esc(item.itemId)}" ${bank.busy ? 'disabled' : ''}>Disconnect</button>
      </span></li>`;
}
