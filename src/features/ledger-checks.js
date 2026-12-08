// ── LEDGER CHECKS (screen) ───────────────────────────────────────────────
//
// Tax Centre › Checks › "Mistakes and double charges": the findings from
// src/lib/ledger-checks.js as cards the owner can act on, put off or wave
// away. The finding logic is all in the lib; this file only reads the books,
// paints, and carries out the owner's answer through the app's normal saves.
//
// Put-off and dismissed findings share TAX_CENTER.deductionNotes with the
// Missing Costs cards (ids start "ledger-", so they never collide), which is
// why "Show them again" on either list restores both.

import { $, TAX_CENTER, isAuthor, showToast, today } from '../main.js';
import { BOOKS, states } from '../core/store.js';
import { runLedgerChecks, foldFields } from '../lib/ledger-checks.js';
import { gapNoteState, snoozeUntil, DEFAULT_SNOOZE_DAYS } from '../lib/deduction-gaps.js';
import { priceChangeFrom } from '../lib/subscription-receipts.js';
import { registerActions } from '../lib/actions.js';
import { confirmDialog } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { roundCents } from '../lib/money.js';
import { moneyLinkHtml, bankSnapshot } from './money-links.js';
import { saveTaxCenter, renderTaxCenter, switchTaxCenterSubTab } from './taxcentre.js';
import { changeExpenseCategory, openEditExpense } from './tax-entries.js';
import { _setExpenseAmount } from './receipts.js';
import '../styles/ledger-checks.css';

/** Groups the filter row offers, and the kinds in each. */
const FILTERS = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'doubles', label: 'Doubles', kinds: ['double', 'bank-double', 'sale-double'] },
  { id: 'typos', label: 'Typos', kinds: ['amount', 'sale-price', 'currency', 'date'] },
  { id: 'prices', label: 'Price changes', kinds: ['price'] },
  { id: 'suggest', label: 'Suggestions', kinds: ['category'] },
];
const PAGE = 8;

let _filter = 'all';
let _shown = PAGE;

function notes() {
  if (!TAX_CENTER.deductionNotes || typeof TAX_CENTER.deductionNotes !== 'object' || Array.isArray(TAX_CENTER.deductionNotes)) {
    TAX_CENTER.deductionNotes = {};
  }
  return TAX_CENTER.deductionNotes;
}

/** The bank charges this device last synced, or none. */
function bankLines() {
  try { return bankSnapshot()?.lines || []; } catch { return []; }
}

/** Every finding, split into what is open and how many are put off or waved away. */
function currentChecks() {
  const out = runLedgerChecks({ taxCenter: TAX_CENTER, states, books: BOOKS, today: today(), bankLines: bankLines() });
  const n = notes();
  const todayStr = today();
  let hidden = 0;
  const open = out.findings.filter(f => {
    if (gapNoteState(n[f.id], todayStr) === 'open') return true;
    hidden += 1;
    return false;
  });
  return { open, hidden };
}

function setTabCount(n) {
  const el = $('tc-checks-tab-count');
  if (!el) return;
  el.textContent = n ? String(n) : '';
  el.hidden = !n;
}

/** The count on the Checks tab, kept current whenever the Tax Centre repaints. */
function updateLedgerChecksBadge() {
  if (isAuthor() || !$('tc-checks-tab-count')) return;
  try { setTabCount(currentChecks().open.length); } catch (e) { console.warn('Ledger checks count failed', e); }
}

/** For the To-do list: how many findings are open, and how many are near certain. */
function ledgerCheckSummary() {
  if (isAuthor()) return { total: 0, high: 0 };
  const { open } = currentChecks();
  return { total: open.length, high: open.filter(f => f.level === 'high').length };
}

const fmtMoney = (amount, currency) => `${escapeHtml(currency || '')} ${Number(amount || 0).toFixed(2)}`;

const SOURCE_LABEL = {
  subscription: 'Subscription', bank: 'Bank', email: 'Email receipt', label: 'Shipping label',
  'stripe-fees': 'Stripe fees', typed: 'Typed in',
};

function shortDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  if (!m) return escapeHtml(ymd || 'No date');
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** The money ref that opens a row where it lives. */
function refFor(row) {
  if (row.scope === 'business') return { to: 'ledger', src: 'businessExpense', id: String(row.id) };
  if (row.scope === 'book') return { to: 'bookExpense', book: String(row.bookId), id: String(row.id) };
  if (row.scope === 'sale' && row.id) return { to: 'sale', book: String(row.bookId), id: String(row.id) };
  return null;
}

/** A sale as the owner would tell two apart: its number, else its channel and the time it was typed. */
function saleWhere(r) {
  if (r.num) return `Order ${r.num}`;
  const t = Date.parse(r.recordedAt || '');
  const time = Number.isFinite(t) ? new Date(t).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
  return [r.chan || 'Sale', time && `entered ${time}`].filter(Boolean).join(' · ');
}

function rowsHtml(f) {
  if (!f.rows?.length) return '';
  const items = f.rows.map(r => {
    const where = r.scope === 'book' ? (BOOKS[r.bookId]?.title || 'A book') : r.scope === 'sale' ? saleWhere(r) : (SOURCE_LABEL[r.source] || 'Business cost');
    const keep = f.kind === 'double' && f.keep && String(f.keep.id) === String(r.id) && f.keep.scope === r.scope;
    const ref = refFor(r);
    return `<li class="lc-row${keep ? ' is-keep' : ''}">
        <span class="lc-row-date">${shortDate(r.date)}</span>
        <span class="lc-row-desc">${escapeHtml(r.desc || where)}<span class="lc-row-where">${escapeHtml(r.desc ? where : '')}${keep ? ' · kept' : ''}</span></span>
        <span class="lc-row-amt intel-fig">${fmtMoney(r.amount, r.currency)}</span>
        ${ref ? moneyLinkHtml(ref, 'Open', 'lc-row-open') : ''}
      </li>`;
  }).join('');
  return `<ul class="lc-rows" aria-label="The entries this is about">${items}</ul>`;
}

/** The main button for a finding, or '' when opening the rows is the fix. */
function primaryAction(f) {
  const id = escapeHtml(f.id);
  const r = f.rows?.[0];
  const editBtn = (label) => r && (r.scope === 'business' || r.scope === 'book')
    ? `<button type="button" class="btn gold sm sys-target" data-action="lc.edit" data-scope="${escapeHtml(r.scope)}" data-book="${escapeHtml(r.bookId || '')}" data-id="${escapeHtml(String(r.id))}">${escapeHtml(label)}</button>`
    : '';
  switch (f.kind) {
    case 'double':
      return f.canFold ? `<button type="button" class="btn gold sm sys-target" data-action="lc.fold" data-id="${id}">Keep one</button>` : '';
    case 'amount':
      if (f.suggested != null && r?.scope === 'business') {
        return `<button type="button" class="btn gold sm sys-target" data-action="lc.amount" data-id="${id}">Change to ${fmtMoney(f.suggested, f.currency)}</button>`;
      }
      return editBtn(f.amount === 0 ? 'Add the amount' : 'Fix the amount');
    case 'date': return editBtn('Fix the date');
    case 'currency': return editBtn('Fix the currency');
    case 'category':
      return r?.scope === 'business'
        ? `<button type="button" class="btn gold sm sys-target" data-action="lc.category" data-id="${id}">Move to ${escapeHtml(f.suggestedCategory)}</button>`
        : editBtn(`Review: move to ${f.suggestedCategory}`);
    case 'price':
      if (f.subId) return `<button type="button" class="btn gold sm sys-target" data-action="lc.price" data-id="${id}">Update to ${fmtMoney(f.suggested, f.currency)}</button>`;
      return f.bankIds?.[0] ? moneyLinkHtml({ to: 'bank', id: f.bankIds[0] }, 'Show in Bank check', 'btn gold sm sys-target lc-link-btn') : '';
    case 'bank-double':
      return f.bankIds?.[0] ? moneyLinkHtml({ to: 'bank', id: f.bankIds[0] }, 'Show in Bank check', 'btn gold sm sys-target lc-link-btn') : '';
    default: return '';
  }
}

const NOT_A_MISTAKE = { double: 'Not a double', 'bank-double': 'Not a double', 'sale-double': 'Not a double', category: 'Leave it as Other', price: 'Leave the price' };

function cardHtml(f) {
  const level = f.level === 'high'
    ? '<span class="pill amber lc-level">● Very likely</span>'
    : '<span class="pill gray lc-level">○ Worth a look</span>';
  const id = escapeHtml(f.id);
  return `<article class="ded-gap card lc-card" data-lc-id="${id}" data-level="${escapeHtml(f.level)}">
      <div class="ded-gap-top">
        <div class="ded-gap-head">
          ${level}
          <strong class="ded-gap-title">${escapeHtml(f.title)}</strong>
        </div>
        ${f.amount ? `<span class="ded-amount intel-fig">${fmtMoney(f.amount, f.currency)}</span>` : ''}
      </div>
      <p class="ded-gap-detail">${escapeHtml(f.detail)}</p>
      ${rowsHtml(f)}
      <p class="ded-gap-prompt">${escapeHtml(f.prompt)}</p>
      <div class="ded-gap-actions">
        ${primaryAction(f)}
        <button type="button" class="btn ghost sm sys-target" data-action="lc.snooze" data-id="${id}">Remind me later</button>
        <button type="button" class="btn ghost sm sys-target" data-action="lc.dismiss" data-id="${id}">${escapeHtml(NOT_A_MISTAKE[f.kind] || 'Not a mistake')}</button>
      </div>
    </article>`;
}

function filterHtml(open) {
  const count = (fl) => (fl.kinds ? open.filter(f => fl.kinds.includes(f.kind)).length : open.length);
  const buttons = FILTERS.map(fl => ({ fl, n: count(fl) }))
    .filter(({ fl, n }) => fl.id === 'all' || n > 0)
    .map(({ fl, n }) => `<button type="button" class="lc-filter${_filter === fl.id ? ' is-active' : ''}" data-action="lc.filter" data-filter="${fl.id}" aria-pressed="${_filter === fl.id}">${fl.label} <span class="lc-count">${n}</span></button>`);
  return buttons.length > 2 ? `<div class="lc-filters" role="group" aria-label="Show only">${buttons.join('')}</div>` : '';
}

function renderLedgerChecks() {
  const host = $('tc-ledgerchecks-body');
  if (!host || isAuthor()) return;
  initLedgerChecks();
  const { open, hidden } = currentChecks();
  const fl = FILTERS.find(x => x.id === _filter) || FILTERS[0];
  if (fl.kinds && !open.some(f => fl.kinds.includes(f.kind))) _filter = 'all';
  const active = FILTERS.find(x => x.id === _filter) || FILTERS[0];
  const list = active.kinds ? open.filter(f => active.kinds.includes(f.kind)) : open;

  const high = open.filter(f => f.level === 'high').length;
  const total = $('tc-ledgerchecks-total');
  if (total) {
    total.textContent = open.length ? String(open.length) : '—';
    total.className = `pill ${high ? 'amber' : 'gray'} intel-fig`;
  }
  const status = $('tc-ledgerchecks-status');
  if (status) {
    status.textContent = open.length
      ? `${open.length} ${open.length === 1 ? 'thing' : 'things'} to check, ${high} very likely.`
      : 'Nothing looks wrong in your books.';
  }
  setTabCount(open.length);

  const hiddenNote = hidden
    ? `<p class="ded-hidden">${hidden} ${hidden === 1 ? 'check is' : 'checks are'} put off or waved away.
         <button type="button" class="btn ghost sm sys-target" data-action="lc.restore">Show them again</button></p>`
    : '';

  if (!open.length) {
    host.innerHTML = `<div class="empty-state sys-empty">
        <div class="e-icon" aria-hidden="true">✓</div>
        <strong>Nothing looks wrong</strong>
        <span>No costs or sales entered twice, no amounts or dates that look like typing slips, and no price changes the books missed.
          This checks again every time you open it.</span>
      </div>${hiddenNote}`;
    return;
  }

  const shown = list.slice(0, _shown);
  const more = list.length - shown.length;
  host.innerHTML = filterHtml(open)
    + shown.map(cardHtml).join('')
    + (more > 0 ? `<button type="button" class="btn ghost sys-target lc-more" data-action="lc.more">${more > PAGE ? `Show ${PAGE} more (${more} left)` : `Show ${more} more`}</button>` : '')
    + hiddenNote;
}

/** Re-find a finding by id, from the books as they are now, so a stale card can't act on something that changed. */
function findingById(id) {
  return currentChecks().open.find(f => f.id === id) || null;
}

async function saveNote(id, note, message) {
  if (note === undefined) TAX_CENTER.deductionNotes = {};
  else notes()[String(id)] = note;
  try {
    await saveTaxCenter({ rethrow: true });
    showToast(message, 'ok', 2800);
  } catch (e) {
    console.error('Could not save that', e);
    showToast('Could not save that — it is queued and will retry', 'warn', 4200);
  }
  rerender();
}

function rerender() {
  renderLedgerChecks();
  // The Missing Costs cards share the put-off list.
  try { window.renderDeductionGaps?.(); } catch { /* not drawn yet */ }
}

/** Fold one copy of a cost into the other: receipts and bank link move across, the copy goes. */
async function foldDouble(id) {
  const f = findingById(id);
  if (!f || f.kind !== 'double' || !f.canFold) { showToast('That has changed since. Have another look.', 'warn'); rerender(); return; }
  const list = TAX_CENTER.businessExpenses || [];
  const keep = list.find(e => e && String(e.id) === String(f.keep.id));
  const drop = list.find(e => e && String(e.id) === String(f.drop.id));
  if (!keep || !drop) return;
  const ok = await confirmDialog(
    `Keep "${keep.desc || 'this cost'}" (${f.keep.currency} ${Number(f.keep.amount).toFixed(2)}) and remove "${drop.desc || 'the copy'}"? Any receipt or bank link on the copy moves onto the one you keep.`,
    { title: 'Keep one copy', okLabel: 'Keep one' },
  );
  if (!ok) return;
  const before = list.slice();
  const keepBefore = { ...keep };
  Object.assign(keep, foldFields(keep, drop));
  TAX_CENTER.businessExpenses = list.filter(e => e !== drop);
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (e) {
    console.error('Could not fold the double', e);
    TAX_CENTER.businessExpenses = before;
    Object.keys(keep).forEach(k => { if (!(k in keepBefore)) delete keep[k]; });
    Object.assign(keep, keepBefore);
    showToast('Could not save that. Nothing was changed.', 'err');
    rerender();
    return;
  }
  showToast('✓ Kept one copy', 'ok');
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  rerender();
}

async function applyAmount(id) {
  const f = findingById(id);
  const row = f && f.rows?.[0]?.scope === 'business' ? (TAX_CENTER.businessExpenses || []).find(e => e && String(e.id) === String(f.rows[0].id)) : null;
  if (!row || f.suggested == null) { rerender(); return; }
  const was = Number(row.amount);
  if (row.origAmount != null) { openEditExpense('businessExpense', '', row.id); return; }
  _setExpenseAmount(row, roundCents(f.suggested));
  try {
    await saveTaxCenter({ rethrow: true });
    showToast(`✓ Changed to ${f.currency} ${Number(f.suggested).toFixed(2)}`, 'ok');
  } catch (e) {
    console.error('Could not change the amount', e);
    _setExpenseAmount(row, was);
    showToast('Could not save that. Nothing was changed.', 'err');
  }
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  rerender();
}

async function applyPrice(id) {
  const f = findingById(id);
  const sub = f?.subId ? (TAX_CENTER.recurring || []).find(s => s && s.id === f.subId) : null;
  if (!sub) { rerender(); return; }
  const before = JSON.parse(JSON.stringify(sub));
  Object.assign(sub, priceChangeFrom(sub, f.from, f.suggested) || {});
  const change = (sub.rateChanges || []).find(c => c && c.effectiveFrom === f.from);
  if (change) change.note = 'New price, from your bank';
  try {
    await saveTaxCenter({ rethrow: true });
    showToast(`✓ ${sub.desc || 'Subscription'} now ${f.currency} ${Number(f.suggested).toFixed(2)}`, 'ok');
  } catch (e) {
    console.error('Could not update the subscription', e);
    Object.keys(sub).forEach(k => delete sub[k]);
    Object.assign(sub, before);
    showToast('Could not save that. Nothing was changed.', 'err');
  }
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  rerender();
}

/** Open Tax Centre › Checks at this list (the To-do item's button). */
async function openLedgerChecks() {
  if (isAuthor()) return false;
  if (typeof window.switchTab === 'function') window.switchTab('taxcenter');
  switchTaxCenterSubTab('deductions');
  _filter = 'all';
  renderLedgerChecks();
  $('tc-ledgerchecks-head')?.scrollIntoView({ block: 'start' });
  return true;
}

let wired = false;
function initLedgerChecks() {
  if (wired) return;
  wired = true;
  registerActions({
    'lc.filter': (el) => { _filter = el.dataset.filter || 'all'; _shown = PAGE; renderLedgerChecks(); },
    'lc.more': () => { _shown += PAGE; renderLedgerChecks(); },
    'lc.snooze': (el) => saveNote(el.dataset.id, { status: 'snoozed', until: snoozeUntil(DEFAULT_SNOOZE_DAYS), at: new Date().toISOString() }, `Put off for ${DEFAULT_SNOOZE_DAYS} days`),
    'lc.dismiss': (el) => saveNote(el.dataset.id, { status: 'dismissed', at: new Date().toISOString() }, 'Left alone from now on'),
    'lc.restore': () => saveNote('', undefined, 'Showing everything again'),
    'lc.fold': (el) => foldDouble(el.dataset.id),
    'lc.amount': (el) => applyAmount(el.dataset.id),
    'lc.price': (el) => applyPrice(el.dataset.id),
    'lc.category': (el) => {
      const f = findingById(el.dataset.id);
      if (f?.rows?.[0]) changeExpenseCategory(f.rows[0].id, f.suggestedCategory);
      rerender();
    },
    'lc.edit': (el) => openEditExpense(el.dataset.scope === 'book' ? 'bookExpense' : 'businessExpense', el.dataset.book || '', el.dataset.id),
  });
}

export { initLedgerChecks, renderLedgerChecks, ledgerCheckSummary, openLedgerChecks, updateLedgerChecksBadge };
