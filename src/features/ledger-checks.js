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

import { BOOKS, states } from '../core/store.js';
import { draw } from '../lib/draw.js';
import { runLedgerChecks, foldFields, quietKey } from '../lib/ledger-checks.js';
import { gapNoteState, snoozeUntil, DEFAULT_SNOOZE_DAYS } from '../lib/deduction-gaps.js';
import { registerActions } from '../lib/actions.js';
import { confirmDialog } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { roundCents } from '../lib/money.js';
import { moneyLinkHtml, bankSnapshot } from './money-links.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';
import { _setExpenseAmount } from './tax-records.js';
import { receipts } from './receipts-door.js';
import { changeBook } from '../actions/change-book.js';
import { unvoidSale, voidSale } from '../actions/sales-ledger.js';
import { expensesRepaidBySettlement } from '../lib/receipt-storage.js';
import '../styles/pages/ledger-checks.css';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { healExpenseRates } from '../core/missing-rates.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

/** Groups the filter row offers, and the kinds in each. */
const FILTERS = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'doubles', label: 'Doubles', kinds: ['double', 'bank-double', 'sale-double'] },
  { id: 'typos', label: 'Typos', kinds: ['amount', 'sale-price', 'currency', 'date', 'rate'] },
  { id: 'receipts', label: 'Receipts and tax', kinds: ['receipt', 'tax'] },
  { id: 'prices', label: 'Price changes', kinds: ['price'] },
  { id: 'unusual', label: 'Unusual', kinds: ['unusual', 'newshop'] },
  { id: 'suggest', label: 'Categories', kinds: ['category', 'mixedcat'] },
];
/** How many of each group show before "Show more": the sure ones open, the rest as one-line rows. */
const GROUP_PAGE = { high: 4, check: 6, note: 6 };
const GROUPS = [
  { level: 'high', label: 'Very likely mistakes' },
  { level: 'check', label: 'Worth a look' },
  { level: 'note', label: 'Just so you know', hint: 'usually fine' },
];

let _filter = 'all';
let _shown = { ...GROUP_PAGE };
/** Worth-a-look rows the owner opened into full cards. */
const _open = new Set();
/** The card whose "Not a mistake" is asking "just this one, or never for this shop?". */
let _asking = '';
let _quietOpen = false;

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

/** Shops the owner said never to flag for one kind of check: { "receipt|canva": { name, kind, at } }. */
function quietList() {
  if (!TAX_CENTER.checkQuiet || typeof TAX_CENTER.checkQuiet !== 'object' || Array.isArray(TAX_CENTER.checkQuiet)) {
    TAX_CENTER.checkQuiet = {};
  }
  return TAX_CENTER.checkQuiet;
}

// The checks read every expense, sale and bank line, which takes most of a
// second on a phone with a busy year. They ran on every visit to the Tax
// Centre, on each Checks card lookup and after every sale (for the To-do
// badge). Now they run again only when something they read has changed:
// the key is the inputs written out, about a twentieth of the work.
let _memo = { key: '', out: null };
function checksKey(lines, todayStr) {
  const parts = [todayStr, JSON.stringify(TAX_CENTER), String(lines.length), JSON.stringify(lines)];
  for (const [id, s] of Object.entries(states || {})) {
    parts.push(id, String(BOOKS?.[id]?.currency || ''), String(BOOKS?.[id]?.listPrice ?? ''), String(BOOKS?.[id]?.price ?? ''), JSON.stringify(s?.expenses || []), JSON.stringify(s?.hist || []));
  }
  return parts.join('\u0001');
}
function runChecksCached() {
  const lines = bankLines();
  const todayStr = today();
  quietList();
  const key = checksKey(lines, todayStr);
  if (_memo.out && _memo.key === key) return _memo.out;
  const out = runLedgerChecks({ taxCenter: TAX_CENTER, states, books: BOOKS, today: todayStr, bankLines: lines, quiet: quietList() });
  _memo = { key, out };
  return out;
}

/** Every finding, split into what is open and how many are put off or waved away. */
function currentChecks() {
  const out = runChecksCached();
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
  const more = f.more ? `<li class="lc-row lc-row-more">and ${f.more} more</li>` : '';
  return `<ul class="lc-rows" aria-label="The entries this is about">${items}${more}</ul>`;
}

/**
 * The main answer to a finding: a step of this page, a row to change, or a link to where it can be put right. Null when
 * opening the rows is the fix. @returns {{ label: string, step?: string, row?: any, ref?: any } | null}
 */
function mainAnswer(f) {
  const r = f.rows?.[0], business = r?.scope === 'business';
  const edit = (label) => (r && (business || r.scope === 'book') ? { label, row: r } : null);
  const bank = () => (f.bankIds?.[0] ? { label: 'Show in Bank check', ref: { to: 'bank', id: f.bankIds[0] } } : null);
  switch (f.kind) {
    case 'double':
      if (f.canFold) return { label: 'Keep one', step: 'lc.fold' };
      return f.canRemove ? { label: 'Remove the copy', step: 'lc.remove' } : null;
    case 'sale-double':
      return saleFor(f.rows?.[1]).locked ? null : { label: 'Void the extra sale', step: 'lc.void' };
    case 'sale-price': {
      const ref = r && refFor(r);
      return ref ? { label: 'Open the sale to fix it', ref } : null;
    }
    case 'rate':
      return { label: 'Look up the rates', step: 'lc.rates' };
    case 'receipt':
      return f.rows.length === 1 ? edit('Add the receipt') : null;
    case 'unusual':
    case 'newshop':
      return edit('Check it');
    case 'mixedcat': {
      const n = f.rows.filter(x => x.scope === 'business').length;
      return n ? { label: `Move ${n === 1 ? 'it' : `all ${n}`} to ${f.suggestedCategory}`, step: 'lc.mixedcat' } : null;
    }
    case 'tax':
    case 'amount':
      return f.suggested != null && business ? { label: `Change to ${plainMoney(f.suggested, f.currency)}`, step: 'lc.amount' } : edit(f.amount === 0 ? 'Add the amount' : 'Fix the amount');
    case 'date':
      return f.suggestedDate && business ? { label: `Change to ${shortDate(f.suggestedDate)}`, step: 'lc.date' } : edit('Fix the date');
    case 'currency':
      return f.suggestedCurrency && business ? { label: `Change to ${f.suggestedCurrency}`, step: 'lc.currency' } : edit('Fix the currency');
    case 'category':
      return business ? { label: `Move to ${f.suggestedCategory}`, step: 'lc.category' } : edit(`Review: move to ${f.suggestedCategory}`);
    case 'price':
      return f.subId ? { label: `Update to ${plainMoney(f.suggested, f.currency)}`, step: 'lc.price' } : bank();
    case 'bank-double':
      return bank();
    default: return null;
  }
}
const plainMoney = (amount, currency) => `${currency || ''} ${Number(amount || 0).toFixed(2)}`;

/** What each step's button carries on this page. @type {Record<string, string>} */
const STEP_BUTTON = {
  'lc.fold': 'data-action="lc.fold"', 'lc.remove': 'data-action="lc.remove"', 'lc.void': 'data-action="lc.void"', 'lc.rates': 'data-action="lc.rates"', 'lc.mixedcat': 'data-action="lc.mixedcat"',
  'lc.amount': 'data-action="lc.amount"', 'lc.date': 'data-action="lc.date"', 'lc.currency': 'data-action="lc.currency"', 'lc.category': 'data-action="lc.category"', 'lc.price': 'data-action="lc.price"',
};

/** The main button for a finding, or '' when opening the rows is the fix. */
function primaryAction(f) {
  const a = mainAnswer(f);
  if (!a) return '';
  if (a.ref) return moneyLinkHtml(a.ref, a.label, 'btn gold sm sys-target lc-link-btn');
  if (a.row) return `<button type="button" class="btn gold sm sys-target" data-action="lc.edit" data-scope="${escapeHtml(a.row.scope)}" data-book="${escapeHtml(a.row.bookId || '')}" data-id="${escapeHtml(String(a.row.id))}">${escapeHtml(a.label)}</button>`;
  return `<button type="button" class="btn gold sm sys-target" ${STEP_BUTTON[a.step]} data-id="${escapeHtml(f.id)}">${escapeHtml(a.label)}</button>`;
}

/** A second, quieter way to act, when a card has one. */
function secondaryAction(f) {
  if (f.kind === 'receipt' && f.search && f.rows.length === 1) {
    return `<button type="button" class="btn ghost sm sys-target" data-action="lc.gmail" data-id="${escapeHtml(f.id)}">Search my email</button>`;
  }
  return '';
}

const NOT_A_MISTAKE = {
  double: 'Not a double', 'bank-double': 'Not a double', 'sale-double': 'Not a double',
  category: 'Leave it as Other', price: 'Leave the price', rate: 'Leave them',
  receipt: 'No receipt needed', tax: 'No tax on this one', unusual: 'Looks right',
  newshop: 'I know this shop', mixedcat: 'Leave as is',
};

/** What each kind of check is called when the owner turns it off for one shop. */
const KIND_WORDS = {
  double: 'possible doubles', amount: 'amounts that look off', tax: 'missing tax', currency: 'currency slips',
  category: 'category suggestions', receipt: 'missing receipts', unusual: 'unusual amounts',
  newshop: 'first payments', mixedcat: 'mixed categories',
};

/** The evidence as one calm sentence, so the reason reads before the buttons do. */
function whyHtml(f) {
  const reasons = (f.reasons || []).filter(Boolean).slice(0, 4);
  if (!reasons.length) return '';
  return `<p class="lc-why" aria-label="Why this was flagged">${escapeHtml(reasons.map((r, i) => (i ? r : r.charAt(0).toUpperCase() + r.slice(1))).join(' · '))}</p>`;
}

/** "Just this one, or never for this shop?" in place of the buttons, after Not a mistake. */
function askHtml(f) {
  const id = escapeHtml(f.id);
  const shop = escapeHtml(f.shop.name);
  return `<div class="lc-ask" role="group" aria-label="How far should this go?">
      <p class="lc-ask-q">Got it. Should I stop checking <strong>${shop}</strong> for ${escapeHtml(KIND_WORDS[f.kind] || 'this')}?</p>
      <div class="lc-ask-actions">
        <button type="button" class="btn ghost sm sys-target" data-action="lc.dismiss" data-id="${id}">Just this one</button>
        <button type="button" class="btn ghost sm sys-target" data-action="lc.quiet" data-id="${id}">Never for ${shop}</button>
        <button type="button" class="btn ghost sm sys-target lc-ask-cancel" data-action="lc.ask" data-id="">Cancel</button>
      </div>
    </div>`;
}

function cardHtml(f, { closable = false } = {}) {
  const id = escapeHtml(f.id);
  const asking = _asking === f.id && f.shop;
  const dismissAction = f.shop ? 'lc.ask' : 'lc.dismiss';
  const dismiss = `<button type="button" class="lc-quiet-btn" data-action="${dismissAction}" data-id="${id}">${escapeHtml(NOT_A_MISTAKE[f.kind] || 'Not a mistake')}</button>`;
  const primary = primaryAction(f);
  return `<article class="ded-gap card lc-card" data-lc-id="${id}" data-level="${escapeHtml(f.level)}">
      <div class="ded-gap-top">
        <h5 class="ded-gap-title">${escapeHtml(f.title)}</h5>
        ${f.amount ? `<span class="ded-amount intel-fig">${fmtMoney(f.amount, f.currency)}</span>` : ''}
      </div>
      ${whyHtml(f)}
      <p class="ded-gap-detail">${escapeHtml(f.reasons?.length && f.lead ? f.lead : f.detail)}</p>
      ${rowsHtml(f)}
      <p class="ded-gap-prompt">${escapeHtml(f.prompt)}</p>
      ${asking ? askHtml(f) : `<div class="lc-actions">
        ${primary}${secondaryAction(f)}
        <span class="lc-actions-quiet">
          <button type="button" class="lc-quiet-btn" data-action="lc.snooze" data-id="${id}">Later</button>
          ${dismiss}
          ${closable ? `<button type="button" class="lc-quiet-btn" data-action="lc.open" data-id="${id}">Close</button>` : ''}
        </span>
      </div>`}
    </article>`;
}

/** A less urgent check as one line: what, why in a few words, the amount. Tap to open the full card. */
function rowCardHtml(f) {
  const id = escapeHtml(f.id);
  const sub = f.reasons?.length ? f.reasons.slice(0, 2).join(' · ') : (f.lead || f.detail || '');
  return `<button type="button" class="lc-line" data-level="${escapeHtml(f.level)}" data-action="lc.open" data-id="${id}" aria-expanded="false">
      <span class="lc-line-title">${escapeHtml(f.title)}</span>
      ${f.amount ? `<span class="lc-line-amt intel-fig">${fmtMoney(f.amount, f.currency)}</span>` : '<span></span>'}
      <span class="lc-line-sub">${escapeHtml(sub)}</span>
      <svg class="lc-line-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
    </button>`;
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

  const hiddenNote = (hidden
    ? `<p class="ded-hidden">${hidden} ${hidden === 1 ? 'check is' : 'checks are'} put off or waved away.
         <button type="button" class="btn ghost sm sys-target" data-action="lc.restore">Show them again</button></p>`
    : '') + quietHtml();

  const undoBar = _undo
    ? `<div class="lc-undo" role="status"><span>✓ ${escapeHtml(_undo.message)}</span>
         <button type="button" class="btn ghost sm sys-target" data-action="lc.undo">Undo</button></div>`
    : '';

  if (!open.length) {
    draw(host, undoBar + `<div class="empty-state sys-empty">
        <div class="e-icon" aria-hidden="true">✓</div>
        <strong>Nothing looks wrong</strong>
        <span>No costs or sales entered twice, no amounts or dates that look like typing slips, and no price changes the books missed.
          This checks again every time you open it.</span>
      </div>${hiddenNote}`);
    return;
  }

  draw(host, undoBar + summaryHtml(open) + filterHtml(open) + GROUPS.map(g => groupHtml(g, list)).join('') + hiddenNote);
}

/** How many things, and how sure, before any card: the page's answer to "is something wrong?". */
function summaryHtml(open) {
  const n = lv => open.filter(f => f.level === lv).length;
  const counts = { high: n('high'), check: n('check'), note: n('note') };
  const seg = (lv) => (counts[lv] ? `<i class="lc-meter-${lv}" style="flex:${counts[lv]}"></i>` : '');
  const legend = [['high', 'very likely'], ['check', 'worth a look'], ['note', 'just so you know']]
    .filter(([lv]) => counts[lv]).map(([lv, word]) => `<span class="lc-legend-${lv}">${counts[lv]} ${word}</span>`).join('');
  return `<section class="lc-summary" aria-label="Summary">
      <h3 class="lc-summary-title">${open.length} ${open.length === 1 ? 'thing' : 'things'} to check</h3>
      <p class="lc-summary-text">Your costs, sales and bank charges, read for slips. Nothing changes until you say so, and every fix has an Undo.</p>
      <div class="lc-meter" aria-hidden="true">${seg('high')}${seg('check')}${seg('note')}</div>
      <div class="lc-legend">${legend}</div>
    </section>`;
}

/** One group of the list: very likely first, each as a full card; the rest as lines that open on a tap. */
function groupHtml(group, list) {
  const items = list.filter(f => f.level === group.level);
  if (!items.length) return '';
  const limit = _shown[group.level] || GROUP_PAGE[group.level];
  const shown = items.slice(0, limit);
  const more = items.length - shown.length;
  const full = group.level === 'high';
  const body = shown.map(f => (full ? cardHtml(f) : _open.has(f.id) ? cardHtml(f, { closable: true }) : rowCardHtml(f))).join('');
  const step = GROUP_PAGE[group.level];
  return `<section class="lc-group" data-group="${group.level}" aria-label="${escapeHtml(group.label)}">
      <header class="lc-group-head"><h4><i class="lc-dot lc-dot-${group.level}" aria-hidden="true"></i>${escapeHtml(group.label)}</h4><small>${items.length}${group.hint ? ` · ${escapeHtml(group.hint)}` : ''}</small></header>
      ${body}
      ${more > 0 ? `<button type="button" class="btn ghost sys-target lc-more" data-action="lc.more" data-group="${group.level}">${more > step ? `Show ${step} more (${more} left)` : `Show ${more} more`}</button>` : ''}
    </section>`;
}

/** The shops the owner turned a check off for, each with a way to turn it back on. */
function quietHtml() {
  const entries = Object.entries(quietList()).sort((a, b) => String(a[1]?.name || a[0]).localeCompare(String(b[1]?.name || b[0])));
  if (!entries.length) return '';
  const items = entries.map(([key, q]) => {
    const kind = key.split('|')[0];
    return `<li class="lc-quiet-item">
        <span><strong>${escapeHtml(q?.name || key.split('|')[1] || 'A shop')}</strong> · ${escapeHtml(KIND_WORDS[kind] || 'this check')}</span>
        <button type="button" class="btn ghost sm sys-target" data-action="lc.unquiet" data-key="${escapeHtml(key)}">Check again</button>
      </li>`;
  }).join('');
  return `<details class="lc-quiet"${_quietOpen ? ' open' : ''}>
      <summary data-action="lc.quietopen">Not checked for ${entries.length} ${entries.length === 1 ? 'shop' : 'shops'}, as you asked</summary>
      <ul class="lc-quiet-list">${items}</ul>
    </details>`;
}

/** Re-find a finding by id, from the books as they are now, so a stale card can't act on something that changed. */
function findingById(id) {
  return currentChecks().open.find(f => f.id === id) || null;
}

/**
 * Carry out one answer: change the books, take the card away at once, then
 * save. The save runs after the screen moves on, because a big Tax Centre can
 * take a few seconds to upload and the card must not sit there meanwhile.
 * `undo` puts everything back, offered on a bar above the list.
 */
let _undo = null;
async function commit({ message, undo = null, inBook = false }) {
  _undo = undo ? { message, undo, inBook } : null;
  rerender();
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  if (!undo) showToast(message, 'ok', 2800);
  // saveSettings shows its own warning when the upload fails; the change
  // stays on this device either way, as everywhere else in the Tax Centre.
  if (!inBook) {
    try { await saveTaxCenter(); } catch (e) { console.error('Could not save that', e); }
  }
  return true;
}

async function undoLast() {
  const u = _undo;
  _undo = null;
  if (!u) { rerender(); return; }
  u.undo();
  rerender();
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  showToast('Put back as it was', 'ok', 2400);
  if (!u.inBook) {
    try { await saveTaxCenter(); } catch (e) { console.error('Could not save the undo', e); }
  }
}

function saveNote(id, note, message) {
  const n = notes();
  if (note === undefined) {
    const before = { ...n };
    TAX_CENTER.deductionNotes = {};
    return commit({ message, undo: () => { TAX_CENTER.deductionNotes = before; } });
  }
  const key = String(id);
  const had = Object.prototype.hasOwnProperty.call(n, key);
  const was = n[key];
  n[key] = note;
  return commit({ message, undo: () => { if (had) notes()[key] = was; else delete notes()[key]; } });
}

function rerender() {
  renderLedgerChecks();
  // The Missing Costs cards share the put-off list.
  try { window.renderDeductionGaps?.(); } catch { /* not drawn yet */ }
}

/** A business row by id, or null. */
const businessRow = (id) => (TAX_CENTER.businessExpenses || []).find(e => e && String(e.id) === String(id)) || null;

/** Restore an object's own fields to a saved copy, dropping any added since. */
function restore(target, copy) {
  Object.keys(target).forEach(k => { if (!(k in copy)) delete target[k]; });
  Object.assign(target, copy);
}

/** Fold one copy of a cost into the other: receipts and bank link move across, the copy goes. */
async function foldDouble(id, { asked = false } = {}) {
  const f = findingById(id);
  if (!f || f.kind !== 'double' || !f.canFold) { showToast('That has changed since. Have another look.', 'warn'); rerender(); return; }
  const keep = businessRow(f.keep.id);
  const drop = businessRow(f.drop.id);
  if (!keep || !drop) { rerender(); return; }
  const ok = asked || await confirmDialog(
    `Keep "${keep.desc || 'this cost'}" (${f.keep.currency} ${Number(f.keep.amount).toFixed(2)}) and remove "${drop.desc || 'the copy'}"? Any receipt or bank link on the copy moves onto the one you keep.`,
    { title: 'Keep one copy', okLabel: 'Keep one' },
  );
  if (!ok) return;
  const list = TAX_CENTER.businessExpenses || [], at = list.indexOf(drop);
  const keepBefore = { ...keep };
  Object.assign(keep, foldFields(keep, drop));
  TAX_CENTER.businessExpenses = list.filter(e => e !== drop);
  return commit({
    message: `Kept one copy of ${keep.desc || 'that cost'}.`,
    // Only these two go back: a cost filed since stays in the books.
    undo: () => {
      restore(businessRow(keepBefore.id) || keep, keepBefore);
      const now = TAX_CENTER.businessExpenses || (TAX_CENTER.businessExpenses = []);
      if (!businessRow(drop.id)) now.splice(Math.min(at, now.length), 0, drop);
    },
  });
}

async function applyAmount(id) {
  const f = findingById(id);
  const row = f && f.rows?.[0]?.scope === 'business' ? businessRow(f.rows[0].id) : null;
  if (!row || f.suggested == null) { rerender(); return; }
  if (row.origAmount != null) { screens.openEditExpense('businessExpense', '', row.id); return; }
  const before = { ...row };
  _setExpenseAmount(row, roundCents(f.suggested));
  await commit({
    message: `Changed ${row.desc || 'that cost'} to ${f.currency} ${Number(f.suggested).toFixed(2)}.`,
    undo: () => restore(row, before),
  });
}

/** Move the subscription to the price the bank charges, and the charges already posted with it. */
async function applyPrice(id) {
  const f = findingById(id);
  const sub = f?.subId ? (TAX_CENTER.recurring || []).find(s => s && s.id === f.subId) : null;
  const change = sub && f.pricePatch;
  if (!change) { showToast('That has changed since. Have another look.', 'warn'); rerender(); return; }
  const subBefore = JSON.parse(JSON.stringify(sub));
  Object.assign(sub, change);
  const lines = (f.rows || []).map(r => businessRow(r.id)).filter(row => row && row.origAmount == null);
  const linesBefore = lines.map(row => ({ ...row }));
  lines.forEach(row => _setExpenseAmount(row, roundCents(f.suggested)));
  const fixed = lines.length ? ` and ${lines.length === 1 ? 'its charge' : `${lines.length} charges`}` : '';
  await commit({
    message: `Updated ${sub.desc || 'the subscription'}${fixed} to ${f.currency} ${Number(f.suggested).toFixed(2)}.`,
    undo: () => { restore(sub, subBefore); lines.forEach((row, i) => restore(row, linesBefore[i])); },
  });
}

/** A book's expense list, and where one row sits in it. */
function bookExpenseAt(bookId, id) {
  const list = states[bookId]?.expenses || [];
  return { list, at: list.findIndex(e => e && String(e.id) === String(id)) };
}

/** Delete the copy of a double: a business cost, or a book's own. */
async function removeCopy(id, { asked = false } = {}) {
  const f = findingById(id);
  const drop = f?.kind === 'double' && f.canRemove ? f.drop : null;
  if (!drop) { showToast('That has changed since. Have another look.', 'warn'); rerender(); return; }
  if (drop.scope === 'book' && expensesRepaidBySettlement(states[drop.bookId]?.artistPayouts).has(String(drop.id))) {
    showToast('An author settlement paid this cost back. Undo that settlement first, then remove the copy.', 'warn', 5000);
    return;
  }
  const ok = asked || await confirmDialog(
    `Remove "${drop.desc || 'this cost'}" (${drop.currency} ${Number(drop.amount).toFixed(2)}, ${shortDate(drop.date)})? The other one stays.`,
    { title: 'Remove the copy', okLabel: 'Remove the copy', danger: true },
  );
  if (!ok) return;
  if (drop.scope === 'business') {
    const list = TAX_CENTER.businessExpenses || [];
    const at = list.findIndex(e => e && String(e.id) === String(drop.id));
    if (at === -1) { rerender(); return; }
    const [row] = list.splice(at, 1);
    return commit({
      message: `Removed the copy of ${row.desc || 'that cost'}.`,
      undo: () => { const l = TAX_CENTER.businessExpenses || (TAX_CENTER.businessExpenses = []); l.splice(Math.min(at, l.length), 0, row); },
    });
  }
  const { list, at } = bookExpenseAt(drop.bookId, drop.id);
  if (at === -1) { rerender(); return; }
  const row = list[at];
  changeBook(drop.bookId, 'Copy of an expense removed', () => { list.splice(at, 1); });
  return commit({
    message: `Removed the copy of ${row.desc || 'that cost'} from ${BOOKS[drop.bookId]?.title || 'the book'}.`,
    undo: () => changeBook(drop.bookId, 'Copy of an expense put back', (s) => { const l = (s.expenses ||= []); l.splice(Math.min(at, l.length), 0, row); }),
    inBook: true,
  });
}

/** The sale a sale row points at, with the reasons it can't simply be voided here. */
function saleFor(r) {
  const h = (states[r?.bookId]?.hist || []).find(x => x && String(x.id || x.num) === String(r.id) && !x.voided) || null;
  const locked = !h || !BOOKS[r.bookId] || h.webOrderId || h.consignmentLink || h.artistSettlementId;
  return { h, locked: !!locked };
}

/** Void the second of two copies of a sale: stock and money come back, exactly as the Void button does. */
async function voidExtraSale(id) {
  const f = findingById(id);
  const r = f?.kind === 'sale-double' ? f.rows[1] : null;
  const { h, locked } = saleFor(r);
  if (!h || locked) { showToast('That has changed since. Have another look.', 'warn'); rerender(); return; }
  const book = BOOKS[r.bookId];
  const ok = await confirmDialog(
    `Void the second sale (${saleWhere(r)}) of ${book.title || 'this book'}? Its ${h.qty} ${Number(h.qty) === 1 ? 'copy goes' : 'copies go'} back into stock and its money comes off your totals. The first sale stays.`,
    { title: 'Void the extra sale', okLabel: 'Void it', danger: true },
  );
  if (!ok) return;
  voidSale(r.bookId, h, { voidedReason: 'A copy, voided from Checks' });
  await commit({
    message: `Voided the extra ${book.title || ''} sale.`.replace('  ', ' '),
    undo: () => unvoidSale(r.bookId, h),
    inBook: true,
  });
}

/** A changed date or currency moves the cost's exchange rate: flag it and fetch the right one. */
function needsNewRate(row) {
  const base = String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  if (String(row.currency || base).toUpperCase() === base) {
    row.fxRate = null;
    row.baseAmount = Number(row.amount) || 0;
    delete row.fxMissing;
    return false;
  }
  row.fxRate = null;
  row.baseAmount = null;
  row.fxMissing = true;
  return true;
}

function lookUpRatesQuietly() {
  healExpenseRates().then(n => { if (n) { rerender(); try { renderTaxCenter(); } catch { /* not drawn */ } } })
    .catch(e => console.warn('Could not look up the rate yet', e));
}

async function applyDate(id) {
  const f = findingById(id);
  const row = f?.kind === 'date' && f.suggestedDate && f.rows?.[0]?.scope === 'business' ? businessRow(f.rows[0].id) : null;
  if (!row) { rerender(); return; }
  const before = { ...row };
  row.date = f.suggestedDate;
  const rate = needsNewRate(row);
  await commit({ message: `Moved ${row.desc || 'that cost'} to ${shortDate(f.suggestedDate)}.`, undo: () => restore(row, before) });
  if (rate) lookUpRatesQuietly();
}

async function applyCurrency(id) {
  const f = findingById(id);
  const row = f?.kind === 'currency' && f.suggestedCurrency && f.rows?.[0]?.scope === 'business' ? businessRow(f.rows[0].id) : null;
  if (!row || row.origAmount != null) { rerender(); return; }
  const before = { ...row };
  row.currency = f.suggestedCurrency;
  const rate = needsNewRate(row);
  await commit({ message: `Changed ${row.desc || 'that cost'} to ${f.suggestedCurrency}.`, undo: () => restore(row, before) });
  if (rate) lookUpRatesQuietly();
}

async function lookUpRates(btn) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showToast('You are offline. The rates are looked up by themselves once you are back online.', 'warn', 4200);
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Looking up…'; }
  let n = 0;
  try { n = await healExpenseRates(); } catch (e) { console.error('Rate lookup failed', e); }
  _undo = null;
  rerender();
  try { renderTaxCenter(); } catch { /* screen not drawn */ }
  showToast(n ? `✓ Filled in ${n} exchange rate${n === 1 ? '' : 's'}` : 'No rate could be found yet. It tries again by itself later.', n ? 'ok' : 'warn', 4200);
  return n;
}

/** "Never for this shop": remember it, so the same kind of card never comes back for that shop. */
function quietShop(id) {
  const f = findingById(id);
  if (!f?.shop) { rerender(); return; }
  _asking = '';
  const key = quietKey(f.kind, f.shop.key);
  const q = quietList();
  q[key] = { name: f.shop.name, kind: f.kind, at: new Date().toISOString() };
  return commit({
    message: `Won't check ${f.shop.name} for ${KIND_WORDS[f.kind] || 'this'} again.`,
    undo: () => { delete quietList()[key]; },
  });
}

function unquietShop(key) {
  const q = quietList();
  const was = q[key];
  if (!was) { rerender(); return; }
  delete q[key];
  return commit({
    message: `Checking ${was.name || 'that shop'} again.`,
    undo: () => { quietList()[key] = was; },
  });
}

/** Move a shop's odd-one-out costs to the category it nearly always has. */
function applyMixedCategory(id) {
  const f = findingById(id);
  const rows = f?.kind === 'mixedcat' ? f.rows.filter(r => r.scope === 'business').map(r => businessRow(r.id)).filter(Boolean) : [];
  if (!rows.length) { rerender(); return; }
  const before = rows.map(r => r.cat);
  rows.forEach(r => { r.cat = f.suggestedCategory; });
  return commit({
    message: `Moved ${rows.length === 1 ? (rows[0].desc || 'it') : `${rows.length} costs`} to ${f.suggestedCategory}.`,
    undo: () => rows.forEach((r, i) => { r.cat = before[i]; }),
  });
}

/** Search Gmail for a cost's receipt: the shop's name, a few days either side. */
async function searchEmail(id) {
  const f = findingById(id);
  if (!f?.search) return;
  const at = Date.parse(`${f.search.date}T12:00:00Z`);
  const day = (offset) => (Number.isFinite(at) ? new Date(at + offset * 86400000).toISOString().slice(0, 10) : '');
  if (typeof window.switchTab === 'function') window.switchTab('receipts');
  const opened = await receipts.call('openGmailFinder', { query: f.search.query, from: day(-7), to: day(3) });
  if (!opened) showToast('Could not open the Gmail finder. Open Receipts › Email receipts and search for the shop there.', 'warn', 5000);
}

function applyCategory(id) {
  const f = findingById(id);
  const row = f?.rows?.[0]?.scope === 'business' ? businessRow(f.rows[0].id) : null;
  if (!row || !f.suggestedCategory) { rerender(); return; }
  const was = row.cat;
  row.cat = f.suggestedCategory;
  return commit({ message: `Moved ${row.desc || 'that cost'} to ${f.suggestedCategory}.`, undo: () => { row.cat = was; } });
}

/** Open Tax Centre › Checks at this list (the To-do item's button). */
async function openLedgerChecks() {
  if (isAuthor()) return false;
  if (typeof window.switchTab === 'function') window.switchTab('taxcenter');
  taxCentre.call('switchTaxCenterSubTab', 'deductions');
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
    'lc.filter': (el) => { _filter = el.dataset.filter || 'all'; _shown = { ...GROUP_PAGE }; renderLedgerChecks(); },
    'lc.more': (el) => { const g = el.dataset.group; _shown[g] = (_shown[g] || 0) + (GROUP_PAGE[g] || 6); renderLedgerChecks(); },
    'lc.open': (el) => { const id = el.dataset.id; if (_open.has(id)) _open.delete(id); else _open.add(id); renderLedgerChecks(); },
    'lc.snooze': (el) => saveNote(el.dataset.id, { status: 'snoozed', until: snoozeUntil(DEFAULT_SNOOZE_DAYS), at: new Date().toISOString() }, `Put off for ${DEFAULT_SNOOZE_DAYS} days`),
    'lc.dismiss': (el) => { _asking = ''; return saveNote(el.dataset.id, { status: 'dismissed', at: new Date().toISOString() }, 'Left alone from now on'); },
    'lc.ask': (el) => { _asking = el.dataset.id || ''; renderLedgerChecks(); },
    'lc.quiet': (el) => quietShop(el.dataset.id),
    'lc.unquiet': (el) => unquietShop(el.dataset.key),
    'lc.quietopen': () => { _quietOpen = !_quietOpen; },
    'lc.mixedcat': (el) => applyMixedCategory(el.dataset.id),
    'lc.gmail': (el) => searchEmail(el.dataset.id),
    'lc.restore': () => saveNote('', undefined, 'Showing everything again'),
    'lc.fold': (el) => foldDouble(el.dataset.id),
    'lc.amount': (el) => applyAmount(el.dataset.id),
    'lc.price': (el) => applyPrice(el.dataset.id),
    'lc.category': (el) => applyCategory(el.dataset.id),
    'lc.undo': () => undoLast(),
    'lc.remove': (el) => removeCopy(el.dataset.id),
    'lc.void': (el) => voidExtraSale(el.dataset.id),
    'lc.date': (el) => applyDate(el.dataset.id),
    'lc.currency': (el) => applyCurrency(el.dataset.id),
    'lc.rates': (el) => lookUpRates(el),
    'lc.edit': (el) => screens.openEditExpense(el.dataset.scope === 'book' ? 'bookExpense' : 'businessExpense', el.dataset.book || '', el.dataset.id),
  });
}

/** The answers on this list, for the helper: each does what its button does and is true once done. */
const checkSteps = {
  open: () => currentChecks().open,
  quiet: () => Object.entries(quietList()).map(([key, q]) => ({ key, ...q, what: KIND_WORDS[q.kind] || 'this' })),
  words: (kind) => KIND_WORDS[kind] || 'this',
  lastUndo: () => _undo?.message || '',
  /** Which change Undo would take back now: two with the same words are still two. */
  undoMark: () => _undo,
  later: (id) => saveNote(id, { status: 'snoozed', until: snoozeUntil(DEFAULT_SNOOZE_DAYS), at: new Date().toISOString() }, `Put off for ${DEFAULT_SNOOZE_DAYS} days`),
  leave: (id) => saveNote(id, { status: 'dismissed', at: new Date().toISOString() }, 'Left alone from now on'),
  showAll: () => saveNote('', undefined, 'Showing everything again'),
  quietShop, unquietShop, applyMixedCategory, removeCopy, foldDouble, lookUpRates, undoLast,
  /** What the phone's Checks screen shows and presses (src/app/phone/tax.js): the same answers as the card's own buttons. */
  main: mainAnswer, no: (f) => NOT_A_MISTAKE[f.kind] || 'Not a mistake', hidden: () => currentChecks().hidden,
  press: (step, id) => ({
    'lc.fold': foldDouble, 'lc.remove': removeCopy, 'lc.void': voidExtraSale, 'lc.rates': () => lookUpRates(), 'lc.mixedcat': applyMixedCategory,
    'lc.amount': applyAmount, 'lc.date': applyDate, 'lc.currency': applyCurrency, 'lc.category': applyCategory, 'lc.price': applyPrice,
  })[step]?.(id),
};

export { checkSteps, initLedgerChecks, renderLedgerChecks, ledgerCheckSummary, openLedgerChecks, updateLedgerChecksBadge };
