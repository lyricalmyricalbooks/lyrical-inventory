// A book's own expenses: the list with its totals and receipt pictures, the form's currency and category, removing one, and an
// author's request to be paid back. Drawn whenever a book is open, so it loads with the app; reading and filing receipts is in
// ./receipts.js, which does not.
import { cacheKeyFor } from '../lib/receipt-cache.js';
import { getBook, activeBook, getState, BOOKS, states } from '../core/store.js';
import { getBookCurrencyCode, putCurrencyFirst, setSelectCurrency, fmt, fmtD, normalizeCurrencyCode } from '../lib/money.js';
import { storageRead } from '../lib/safe-storage.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { syncToSheets } from '../core/sheet-queue.js';
import { notifyPublisherSubmission } from './sheets-bridge.js';
import { expenseTotalsCopy, expenseLedgerTotals, totalsByCurrency } from '../lib/expense-totals.js';
import { followableUrl } from '../lib/receipt-links.js';
import { receiptLinkLabel, MAX_RECEIPT_PICKS } from '../lib/receipt-picks.js';
import { receiptLooksLikeImage, receiptRefName, isReceiptAddition } from '../lib/expense-receipts.js';
import {
  isLocalReceipt, localRefPath, isGratuityExpense, receiptRefsOf, expenseMissingReceipt, expensesWithSettlements,
  isRentExpense
} from '../lib/receipt-storage.js';
import { now, on, registerActions, registeredActions } from '../lib/actions.js';
import { costIconHtml, renderExpenseTiles } from './bento.js';
import { authorExpensesOwed, moneyTotalText } from '../lib/money-totals.js';
import { showGstFields } from './tax-entries.js';
import { _warmGeminiModelCache } from '../lib/gemini-quota.js';
import { expensesInSettleUp } from '../lib/artist-settlement.js';
import { bookExpenseTrail } from '../lib/money-trail.js';
import { trailHtml, whenDrawn, spotlight, findByData } from './money-links.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache, fetchLiveRate } from '../core/exchange-rates.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { changeBook } from '../actions/change-book.js';
import { isAuthor } from '../core/session.js';
import { screens } from '../core/screens.js';

const RECEIPT_CACHE_DB = 'lm-receipt-cache-db';

const RECEIPT_CACHE_STORE = 'blobs';

const RECEIPT_CACHE_META_STORE = 'meta';

// ── RECEIPT CACHE
// The standby copy of every filed receipt, held in IndexedDB and reachable with
// no folder handle involved. See src/lib/receipt-cache.js for why this exists:
// a moved folder invalidates the stored handle, and every lookup strategy runs
// through that handle, so they all fail together and the whole ledger stops
// rendering at once.
async function openReceiptCacheDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(RECEIPT_CACHE_DB, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(RECEIPT_CACHE_STORE)) {
        req.result.createObjectStore(RECEIPT_CACHE_STORE, { keyPath: 'key' });
      }
      if (!req.result.objectStoreNames.contains(RECEIPT_CACHE_META_STORE)) {
        req.result.createObjectStore(RECEIPT_CACHE_META_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function _cacheTx(db, mode, storeName = RECEIPT_CACHE_STORE) {
  return db.transaction(storeName, mode).objectStore(storeName);
}

function _reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function _txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function _cacheMetaFrom(entry) {
  if (!entry || !entry.key) return null;
  const { key, kind, name, type, size, cachedAt, lastSeenAt } = entry;
  return { key, kind, name, type, size, cachedAt, lastSeenAt };
}

/** The standby copy, if there is one. Bumps recency so eviction spares it. */
async function readCachedReceipt(ref) {
  const key = cacheKeyFor(ref);
  if (!key) return null;
  let db = null;
  try {
    db = await openReceiptCacheDb();
    const entry = await _reqPromise(_cacheTx(db, 'readonly').get(key));
    if (entry && entry.blob) {
      entry.lastSeenAt = new Date().toISOString();
      try {
        const hasMeta = db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE);
        const stores = hasMeta ? [RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE] : [RECEIPT_CACHE_STORE];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(RECEIPT_CACHE_STORE).put(entry);
        if (hasMeta) tx.objectStore(RECEIPT_CACHE_META_STORE).put(_cacheMetaFrom(entry));
        await _txPromise(tx);
      } catch (_) { /* recency is best-effort */ }
    }
    return entry && entry.blob ? entry : null;
  } catch (e) {
    console.warn('Receipt cache read failed', e);
    return null;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

const EXPENSE_CATEGORIES = [
  'Software & Subscriptions', 'Marketing & Advertising', 'Printing & Production',
  'Editorial & Proofreading', 'Illustration & Photography', 'Rights & Permissions',
  'ISBN, Barcodes & Cataloging', 'Shipping & Postage', 'Warehousing & Fulfillment',
  'Packaging Materials', 'Office Supplies', 'Home Office', 'Travel', 'Meals & Entertainment', 'Professional Services',
  'Sales Processing Fees',
  'Books, Research & Reference', 'Events & Exhibitions', 'Other'
];

let _expenseFxRate = null;

// Which currency _expenseFxRate belongs to, and a counter that lets a slow
// lookup for a currency the owner has since left be ignored when it lands.
let _expenseFxRateCur = '';

let _expenseFxReq = 0;

function updateExpenseForm() {
  const book = getBook();
  $('exp-date').value = today();
  populateExpenseCategoryDropdown();

  const native = getBookCurrencyCode(book);
  const curField = $('exp-cur');
  if (curField) {
    putCurrencyFirst(curField, native);
    setSelectCurrency(curField, storageRead('lastExpenseCurrency') || native);
  }
  if ($('exp-fx-inline-result')) $('exp-fx-inline-result').style.display = 'none';
  _expenseFxRate = null;
  _expenseFxRateCur = '';

  if (window.IS_PUBLISHER) {
    if ($('exp-ai-btn')) $('exp-ai-btn').style.display = '';
  } else {
    if ($('exp-ai-btn')) $('exp-ai-btn').style.display = 'none';
  }
}

// Fills #exp-cat from the canonical EXPENSE_CATEGORIES list (shared with
// email-receipt import & tax center) instead of the old hardcoded 8-option
// list, so manually-logged and AI-imported expenses land in the same
// categories. Defaults to whichever category was last used.
function populateExpenseCategoryDropdown() {
  const sel = $('exp-cat');
  if (!sel || sel.options.length) return;
  sel.innerHTML = EXPENSE_CATEGORIES.map(c => `<option>${escapeHtml(c)}</option>`).join('');
  const last = storageRead('lastExpenseCategory');
  if (last && EXPENSE_CATEGORIES.includes(last)) sel.value = last;
}

// The ✕ on an expense is small and one stray tap used to delete it outright —
// a receipt needed at tax time simply vanished. Ask first, naming it.
async function voidExpense(id) {
  const s = getState();
  const target = (s.expenses || []).find(e => e.id === id);
  if (!target) return;
  const ok = await confirmDialog(
    `Remove “${target.desc || 'this expense'}” (${fmt(target.amount, target.currency)})? It comes off this book's expenses and totals.`,
    { title: 'Remove expense', okLabel: 'Remove', cancelLabel: 'Keep it', danger: true },
  );
  if (!ok) return;
  removeBookExpense(activeBook, id);
  showToast('Expense removed', 'warn');
}

/**
 * Take one expense off a book and save. The caller has already asked.
 * `sheetsId` also removes a Google Sheet row this device has not tracked yet.
 */
async function removeBookExpense(bookId, id, { sheetsId } = {}) {
  if (!states[bookId]) return;
  const { saved } = changeBook(bookId, 'Expense removed', (s) => { s.expenses = (s.expenses || []).filter(e => e.id !== id); });
  if (bookId === activeBook) renderExpenses();
  screens.updateDash();
  await saved;
  if (sheetsId) await syncToSheets({ action: 'delete', type: 'expense', book: BOOKS[bookId]?.title, sheetsId });
}

// Rows the author can select for a bulk reimbursement request (unreceived,
// approved, non-gratuity expenses). Persists selection across re-renders.
// Plain module state rather than a window property: nothing outside this file
// reads it, and a column-0 `window.x = …` runs at import time, which a feature
// module may not do (see tests/features-boundary.test.js).
const _expReimburseSelection = new Set();

// "Show me only the expenses with nothing backing them up." Off by default, and
// reset automatically the moment the last gap is filled, so the filter can never
// leave the ledger looking emptier than it is.
let _expMissingReceiptOnly = false;

/**
 * The expense ledger's footer: one row per currency the ledger holds.
 *
 * Reuses the consignment ledger's `.ledger-total-row` furniture rather than the
 * one-off inline styling this footer used to carry, so the two money tables in
 * the app total themselves the same way. The amount carries its own currency.
 *
 * Renders nothing when there is nothing to total (a ledger of gratuity copies
 * only): a "CA$0.00 outstanding" line under rows that all say "Publisher
 * expense" states a total nobody asked for.
 */
function expenseTotalsFootHtml(totals, showSelectCol) {
  if (!totals || !totals.length) return '';
  // The missing-receipt filter hides rows but must never shrink the total — the
  // money is still owed whether or not its receipt has been filed. Saying which
  // set the figure covers is the difference between "I owe CA$40" and "I owe
  // CA$40 on the ones I haven't filed yet".
  const scopeTag = _expMissingReceiptOnly
    ? ' <span class="ledger-total-scope">whole ledger</span>'
    : '';
  const labelSpan = showSelectCol ? 6 : 5;
  const tailSpan = window.IS_PUBLISHER ? 3 : 2;
  return totals.map((t) => {
    const copy = expenseTotalsCopy(t);
    const valueClass = copy.status === 'outstanding' ? 'is-owed' : 'is-clear';
    return `<tr class="ledger-total-row">
      <td colspan="${labelSpan}" class="ledger-total-label is-end">${escapeHtml(copy.label)}${scopeTag}<span class="ledger-total-sub">${escapeHtml(copy.sub)}</span></td>
      <td colspan="${tailSpan + 1}" class="r mono-num ledger-total-val ${valueClass}">${fmt(copy.amount, copy.code)}</td>
    </tr>`;
  }).join('');
}

// Every receipt on a ledger row, each openable on its own: "View" for one,
// "View 1 · View 2" once an expense carries several. Each link carries a small
// picture of the receipt where one can be shown (filled in after the row
// renders, see _hydrateReceiptThumbs) and its file name on hover, so an
// invoice and its packing slip can be told apart without opening both.
function _expenseReceiptLinks(refs) {
  return refs.map((r, i) => {
    const label = receiptLinkLabel(i, refs.length);
    const name = receiptRefName(r);
    const thumb = `<span class="exp-receipt-thumb" data-thumb-key="${_receiptThumbKey(r)}" aria-hidden="true">${receiptLooksLikeImage(r) || isLocalReceipt(r) ? '🧾' : '📄'}</span>`;
    if (isLocalReceipt(r)) {
      return `<a href="#" class="exp-receipt-link" title="${escapeHtml(name)}" ${on.click(['$prevent'], ['viewLocalReceipt', localRefPath(r)])}>${thumb}${refs.length > 1 ? label : 'View Local'}</a>`;
    }
    const href = followableUrl(r);
    return href
      ? `<a href="${escapeHtml(href)}" class="exp-receipt-link" title="${escapeHtml(name)}" target="_blank" rel="noopener">${thumb}${label}</a>`
      // Not local and not a followable address — a link here would look
      // ordinary and do nothing, which is how the shipping ledger's dead
      // reference link went unnoticed for so long.
      : `<span class="pill gray" style="font-size:12.5px;" title="This receipt reference cannot be opened">Unopenable ref</span>`;
  }).join(' · ');
}

// Pictures for receipts, kept for the session so a re-render never fetches or
// decodes the same one twice. A web image is used directly; a receipt in the
// folder only shows when this device already holds a copy (never prompting for
// folder access just to draw a list). PDFs keep their icon.
const _receiptThumbUrls = new Map();

// The page holds a number, not the reference: the reference comes back from
// this list, so nothing read out of the page ever becomes a picture source.
const _receiptThumbRefs = [];

function _receiptThumbKey(ref) {
  let i = _receiptThumbRefs.indexOf(ref);
  if (i < 0) { _receiptThumbRefs.push(ref); i = _receiptThumbRefs.length - 1; }
  return i;
}

async function _receiptThumbUrl(ref) {
  if (_receiptThumbUrls.has(ref)) return _receiptThumbUrls.get(ref);
  let url = '';
  if (isLocalReceipt(ref)) {
    const cached = await readCachedReceipt(localRefPath(ref)).catch(() => null);
    if (cached && cached.blob && /^image\//i.test(cached.type || cached.blob.type || '')) {
      try { url = URL.createObjectURL(cached.blob); } catch (_) { url = ''; }
    }
  } else if (followableUrl(ref) && (receiptLooksLikeImage(ref) || /^blob:/i.test(ref))) {
    url = followableUrl(ref);
  }
  _receiptThumbUrls.set(ref, url);
  return url;
}

function _hydrateReceiptThumbs(root) {
  if (!root) return;
  root.querySelectorAll('[data-thumb-key]').forEach(async (slot) => {
    const ref = _receiptThumbRefs[Number(slot.getAttribute('data-thumb-key'))];
    if (!ref) return;
    const url = await _receiptThumbUrl(ref);
    // Only a web address or this page's own object URL becomes a picture
    // source; anything else read back from the page keeps its icon.
    if (!url || !slot.isConnected || !/^(https?:\/\/|blob:)/i.test(url)) return;
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    // A blob link from an earlier session, or a file the browser can't draw:
    // the icon stays.
    img.onerror = () => { img.remove(); };
    img.onload = () => { slot.textContent = ''; slot.appendChild(img); };
    img.src = url;
  });
}

// Who may attach receipts to an expense already in the ledger. The publisher
// writes it straight in; an artist's request goes to the publisher to approve,
// since the ledger is the publisher's record.
function _canAddExpenseReceipt(e) {
  if (!e || e.pendingAuth || isGratuityExpense(e)) return false;
  if (receiptRefsOf(e).length >= MAX_RECEIPT_PICKS) return false;
  return (window.IS_PUBLISHER && !isAuthor()) || isAuthor();
}

function _canManageExpenseReceipts(e) {
  return !!(e && !e.pendingAuth && window.IS_PUBLISHER && !isAuthor() && receiptRefsOf(e).length);
}

function _addExpenseReceiptButton(id, missing = false) {
  return `<button type="button" class="btn sm outline exp-add-receipt${missing ? ' is-missing' : ''}" ${on.click('addReceiptsToExpense', Number(id))} title="${isAuthor() ? 'Send another receipt for this expense to the publisher' : 'Attach another receipt to this expense'}" aria-label="Add a receipt to this expense">${missing ? '＋ Add receipt' : '＋ Receipt'}</button>`;
}

function _manageExpenseReceiptsButton(id) {
  return `<button type="button" class="btn sm outline exp-add-receipt" ${on.click('openExpenseReceipts', Number(id))} title="See, add or remove this expense's receipts" aria-label="Manage this expense's receipts">Manage</button>`;
}

// A busy book has hundreds of expenses, and drawing every row made opening
// the tab take seconds on a phone. Fifty at a time, like History; the totals
// underneath still count every row.
const EXP_PAGE = 50;

let _expLimit = EXP_PAGE;

let _expPageSig = null;

function wireExpenseActions() {
  if (registeredActions().includes('exp.more')) return;
  registerActions({
    'exp.more': () => { _expLimit += EXP_PAGE; renderExpenses(); },
    'exp.all': () => { _expLimit = Infinity; renderExpenses(); },
  });
}

function renderExpenses() {
  showGstFields(TAX_CENTER);
  // The expense screen is where the single "AI Scan" button lives. Opening it
  // is the idle moment to find out whether a newer reader has appeared —
  // deliberately here rather than inside the scan itself, so nobody ever waits
  // on a housekeeping call to have a receipt read.
  if (TAX_CENTER?.settings?.geminiKey) _warmGeminiModelCache(TAX_CENTER.settings.geminiKey);
  const s = getState(), book = getBook(), cur = book.currency;
  const expenses = expensesWithSettlements(s);
  const body = $('exp-body');
  if (!body) return;
  const pbExp = window.authorSubmissions[activeBook]?.expenses || {};
  const pendingAuthExpenses = Object.keys(pbExp).map(k => {
    const raw = JSON.parse(pbExp[k].data);
    return { ...raw, _subKey: k, pendingAuth: true };
  });
  const combined = [...pendingAuthExpenses, ...expenses];
  const showSelectCol = isAuthor() && !window.IS_PUBLISHER;

  // Selection can only ever contain currently-eligible ids; drop anything
  // that got received/voided elsewhere since the last render.
  // Ones in an open Settle up come off that one net payment, so asking for
  // them on their own as well would get them paid back twice.
  const inSettle = expensesInSettleUp(book, s).ids;
  const eligibleIds = new Set(combined.filter(e => !e.received && !e.pendingAuth && !isGratuityExpense(e) && !inSettle.has(String(e.id))).map(e => e.id));
  for (const id of _expReimburseSelection) if (!eligibleIds.has(id)) _expReimburseSelection.delete(id);

  // The gap an accountant asks about: money out, nothing filed against it.
  // Author submissions awaiting approval are excluded — the publisher cannot
  // attach a receipt to a row that is not in the ledger yet.
  const missingReceipt = combined.filter(e => !e.pendingAuth && expenseMissingReceipt(e));
  if (!missingReceipt.length) _expMissingReceiptOnly = false;
  updateExpenseMissingReceiptButton(missingReceipt.length);
  const owedBack = authorExpensesOwed(s, cur);
  renderExpenseTiles({ expenses: expenses.filter(e => !e.voided), currency: cur, codeOf: c => normalizeCurrencyCode(c, 'CAD'), owed: moneyTotalText(owedBack.byCurrency), owedCount: owedBack.rows.length, money: fmt });

  if (!combined.length) {
    body.innerHTML = `
      <tr class="sys-empty-row">
        <td colspan="${window.IS_PUBLISHER ? 9 : (showSelectCol ? 9 : 8)}">
          <div class="empty-state exp-empty-state">
            <div class="e-icon" aria-hidden="true">🧾</div>
            <strong>No expenses yet</strong>
            <p>Printing, postage, ISBNs, fair tables: log what this book costs and its real profit shows up on the dashboard.</p>
            <button type="button" class="btn sm gold" ${on.click('openBatchExpenseModal', 'book')} title="Log several receipts and expenses at once">
              <span aria-hidden="true">📄</span>
              <span>Log several at once</span>
            </button>
          </div>
        </td>
      </tr>
    `;
    updateBulkReimburseButton();
    return;
  }

  const filtered = _expMissingReceiptOnly ? missingReceipt : combined;
  const pageSig = `${activeBook}|${_expMissingReceiptOnly}`;
  if (_expPageSig !== pageSig) { _expLimit = EXP_PAGE; _expPageSig = pageSig; }
  const visible = filtered.slice(0, _expLimit);
  const moreCount = filtered.length - visible.length;
  if (moreCount > 0) wireExpenseActions();
  const colCount = (showSelectCol ? 1 : 0) + 8 + (window.IS_PUBLISHER ? 1 : 0);
  const moreRow = moreCount > 0
    ? `<tr class="hist-more-row exp-more-row"><td colspan="${colCount}"><button type="button" class="btn sm" data-action="exp.more">Show ${Math.min(EXP_PAGE, moreCount)} more</button> <button type="button" class="btn sm quiet" data-action="exp.all">Show all ${filtered.length}</button> <span class="exp-more-count">Showing ${visible.length} of ${filtered.length}</span></td></tr>`
    : '';

  // One running total per currency the ledger actually holds, rather than one
  // raw sum printed in the book's currency. The form offers six currencies and
  // defaults to CAD whatever the book is priced in, so the old single figure
  // could carry a euro sign over dollars, or add the two together.
  // A queued request to add receipts carries an amount of zero, so it never
  // moves these totals.
  const expTotals = expenseLedgerTotals(combined, getBookCurrencyCode(book));

  $('exp-head-row').innerHTML = `<tr>${showSelectCol ? '<th class="exp-h-select"></th>' : ''}<th class="exp-h-date">Date</th><th class="exp-h-desc">Description</th><th class="exp-h-cat">Category</th><th class="exp-h-ref">Ref</th><th class="exp-h-receipt">Receipt</th><th class="r exp-h-amount">Amount</th>${window.IS_PUBLISHER ? '<th class="r exp-h-cad">Amount (CAD)</th>' : ''}<th class="exp-h-paid">Reimbursement</th><th></th></tr>`;

  body.innerHTML = visible.map(e => {
    if (e.pendingAuth) {
      const actionCell = window.IS_PUBLISHER
        ? `<div class="approval-actions"><button class="appr-btn approve" ${on.click('approveSubmission', 'expenses', String(e._subKey))} aria-label="Approve submission"><span class="ico">✓</span>Approve</button><button class="appr-btn reject" ${on.click('rejectSubmission', 'expenses', String(e._subKey))} title="Reject submission" aria-label="Reject submission">✕</button></div>`
        : `<span style="font-size:12.5px;color:var(--os-text-warn);">Awaiting Publisher</span>`;
      return `<tr class="is-awaiting">
        ${showSelectCol ? '<td></td>' : ''}
        <td class="date-cell">${costIconHtml(e.cat)}${fmtD(e.date) ?? '—'}</td>
        <td class="lead-cell exp-desc">${escapeHtml(e.desc)}${isReceiptAddition(e) ? ' <span class="pill amber" style="font-size:12.5px;" title="Approving adds these receipts to the existing expense — no new expense is logged">Adds receipts</span>' : ''}</td>
        <td><span class="pill gray" style="font-size:12.5px;">${escapeHtml(e.cat)}</span></td>
        <td class="exp-ref">${escapeHtml(e.ref) || '—'}</td>
        <td>${receiptRefsOf(e).length ? _expenseReceiptLinks(receiptRefsOf(e)) : '—'}</td>
        <td class="r money-cell">${isReceiptAddition(e) ? '—' : fmt(e.amount, e.currency)}</td>
        ${window.IS_PUBLISHER ? '<td class="r">—</td>' : ''}
        <td></td>
        <td class="r">${actionCell}</td>
      </tr>`;
    }

    const isGratuity = isGratuityExpense(e);
    const statusCell = isGratuity
      ? '<span class="pill gray" style="font-size:12.5px;" title="Gifted-copy cost — publisher absorbed, not reimbursed to author">Publisher expense</span>'
      : e.received
        ? `<span class="pill green" style="font-size:12.5px;"${e.settlementId ? ` title="Paid back in the author settlement of ${escapeHtml(fmtD(e.receivedDate))}"` : ''}>✓ Received</span>`
        : '<span style="font-size:12.5px;color:var(--os-muted);">Pending</span>';
    const actionCell = (!e.received && !isAuthor() && !isGratuity)
      ? `<button class="edit-btn" ${on.click('voidExpense', e.id)} title="Remove" aria-label="Remove" style="opacity:1;color:var(--os-text-bad);">✕</button>` : '';
    const receiptRefs = receiptRefsOf(e);
    const baseReceiptLink = receiptRefs.length ? (
      _expenseReceiptLinks(receiptRefs)
        + (_canManageExpenseReceipts(e) ? ` ${_manageExpenseReceiptsButton(e.id)}`
          : (_canAddExpenseReceipt(e) ? ` ${_addExpenseReceiptButton(e.id)}` : ''))
    ) : isGratuity
      ? `<span class="pill gray" style="font-size:12.5px;" title="Gifted / promotional author copy (receipt exempt)">Gratuity copy</span>`
      : isRentExpense(e)
        ? `<span class="pill gray" style="font-size:12.5px;" title="Rent / lease payment (receipt exempt — verified via lease agreement & bank record)">Lease record</span>`
        // A gap in the paper trail is the one thing on this row that costs money
        // later, so its Add button is amber (or an amber pill when
        // this person can't add one).
        : (expenseMissingReceipt(e)
          ? _canAddExpenseReceipt(e) ? '' : `<span class="pill amber" style="font-size:12.5px;" title="No receipt attached — this is the expense an accountant will ask you to produce at tax time">⚠ No receipt</span>`
          : `<span class="pill gray" style="font-size:12.5px;" title="Backed by the reference in the Ref column">Ref on file</span>`)
          + (_canAddExpenseReceipt(e) ? ` ${_addExpenseReceiptButton(e.id, expenseMissingReceipt(e))}` : '');
    // A tracking URL can arrive straight from a carrier API response, so it is
    // external text reaching an href — allow-listed and escaped like any other.
    const trackHref = followableUrl(e.trackingUrl);
    const trackLink = trackHref
      ? ` <a href="${escapeHtml(trackHref)}" target="_blank" rel="noopener" style="font-size:12.5px;color:var(--os-muted);" title="Track shipment">· Track</a>`
      : '';
    const receiptCell = baseReceiptLink + trackLink;

    // Calculate multi-currency stuff
    const eCur = e.currency || cur;
    const isBase = !eCur || eCur === 'CAD' || eCur === 'CA$' || normalizeCurrencyCode(eCur) === 'CAD';
    let baseAmountText = '';
    let baseAmountTitle = '';

    if (window.IS_PUBLISHER) {
      if (isBase) {
        baseAmountText = '<span class="exp-same-currency">-</span>';
      } else if (e.baseAmount) {
        baseAmountText = fmt(e.baseAmount, 'CAD');
      } else if (Number(e.fxRate) > 0) {
        baseAmountText = fmt(e.amount * Number(e.fxRate), 'CAD');
      } else if (_fxRateCache[`${eCur}_CAD`]) {
        baseAmountText = fmt(e.amount * _fxRateCache[`${eCur}_CAD`], 'CAD');
      } else {
        baseAmountText = '<span style="color:var(--os-text-warn);" title="Missing exchange rate">⚠️</span>';
      }
      // Audit trail: show the exact rate used and on which date.
      const usedRate = (Number(e.fxRate) > 0) ? Number(e.fxRate) : _fxRateCache[`${eCur}_CAD`];
      if (!isBase && usedRate > 0) {
        baseAmountTitle = `1 ${eCur} = ${usedRate.toFixed(4)} CAD${e.date ? ` on ${e.date}` : ''}`;
      }
    }

    const selectCell = showSelectCol
      ? (eligibleIds.has(e.id)
        ? `<td><input type="checkbox" ${on.change('toggleExpenseReimburseSelect', e.id, now('checked'))} ${_expReimburseSelection.has(e.id) ? 'checked' : ''}></td>`
        : '<td></td>')
      : '';

    const isSettledReimbursable = e.received && !isGratuity;
    const trail = trailHtml(bookExpenseTrail(e, { bookId: activeBook, publisher: !!window.IS_PUBLISHER && !isAuthor(), inLedger: true }));
    return `<tr data-exp-id="${escapeHtml(String(e.id))}"${e.ref ? '' : ' data-no-ref'} style="${isSettledReimbursable ? 'opacity:.5;' : ''}">
      ${selectCell}
      <td class="date-cell">${costIconHtml(e.cat)}${fmtD(e.date) ?? '—'}</td>
      <td class="lead-cell exp-desc">${escapeHtml(e.desc)}${trail}</td>
      <td><span class="pill gray" style="font-size:12.5px;">${escapeHtml(e.cat)}</span></td>
      <td class="exp-ref">${escapeHtml(e.ref) || '—'}</td>
      <td>${receiptCell}</td>
      <td class="r money-cell" style="color:${isSettledReimbursable ? 'var(--os-muted)' : 'var(--os-text-bad)'};">${fmt(e.amount, eCur)}</td>
      ${window.IS_PUBLISHER ? `<td class="r" style="font-family:var(--os-font);color:var(--os-muted);"${baseAmountTitle ? ` title="${baseAmountTitle}"` : ''}>${baseAmountText}</td>` : ''}
      <td>${statusCell}</td>
      <td>${actionCell}</td>
    </tr>`;
  }).join('')
    + moreRow
    + expenseTotalsFootHtml(expTotals, showSelectCol);

  _hydrateReceiptThumbs(body);
  updateBulkReimburseButton();
}

/**
 * Pick out one expense on the Expenses tab (main.js has already opened its
 * book and the tab): the "no receipt" filter lifted, scrolled to, highlighted.
 * @returns {Promise<boolean>} false when it is not there
 */
async function focusExpenseRow(id) {
  _expMissingReceiptOnly = false;
  _expLimit = Infinity; _expPageSig = `${activeBook}|false`;
  renderExpenses();
  const el = await whenDrawn(() => findByData($('exp-body'), 'tr[data-exp-id]', 'expId', String(id)));
  if (!el) return false;
  spotlight(el);
  return true;
}

function toggleExpenseReimburseSelect(id, checked) {
  if (checked) _expReimburseSelection.add(id);
  else _expReimburseSelection.delete(id);
  updateBulkReimburseButton();
}

// Narrows the ledger to the expenses with no proof filed against them, so the
// list of things to chase is the list on screen. Purely a view toggle — nothing
// is written, so it works the same offline.
function toggleExpenseReceiptFilter() {
  _expMissingReceiptOnly = !_expMissingReceiptOnly;
  renderExpenses();
}

// Keeps the "no receipt" chip above the ledger honest: hidden when the paper
// trail is complete, otherwise labelled with the live count and carrying its
// own pressed state for screen readers.
function updateExpenseMissingReceiptButton(count) {
  const btn = $('exp-missing-receipt-btn');
  if (!btn) return;
  const labelEl = $('exp-missing-receipt-label');
  const n = Number(count) || 0;
  btn.style.display = n > 0 ? '' : 'none';
  if (labelEl) labelEl.textContent = `${n} without a receipt`;
  btn.classList.toggle('is-on', _expMissingReceiptOnly);
  btn.setAttribute('aria-pressed', _expMissingReceiptOnly ? 'true' : 'false');
  btn.title = _expMissingReceiptOnly
    ? 'Showing only expenses with no receipt — click to show every expense again'
    : `${n} expense${n === 1 ? ' has' : 's have'} no receipt attached. Click to show only those.`;
}

function updateBulkReimburseButton() {
  const btn = $('exp-bulk-reimburse-btn');
  const countEl = $('exp-bulk-reimburse-count');
  if (!btn) return;
  const n = _expReimburseSelection.size;
  if (countEl) countEl.textContent = n;
  btn.style.display = n > 0 ? '' : 'none';
}

// Sends one consolidated "please reimburse these" notification to the
// publisher for every expense the author checked, instead of chasing each
// one down individually.
async function requestBulkReimbursement() {
  const ids = Array.from(_expReimburseSelection);
  if (!ids.length) return;
  const s = getState(), book = getBook(), cur = book.currency;
  const idSet = new Set(ids);
  const items = (s.expenses || []).filter(e => idSet.has(e.id));
  if (!items.length) { _expReimburseSelection.clear(); updateBulkReimburseButton(); return; }

  // Expenses are kept in the currency they were paid in, so each currency is
  // totalled on its own rather than summed into one misleading figure.
  const total = totalsByCurrency(items, cur).map(t => fmt(t.total, t.code)).join(' + ');
  const summary = `Reimbursement requested for ${items.length} expense${items.length !== 1 ? 's' : ''} — ${total}`;
  const btn = $('exp-bulk-reimburse-btn');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    await notifyPublisherSubmission('Reimbursement request', items, summary);
    showToast(`✓ Requested reimbursement for ${items.length} expense${items.length !== 1 ? 's' : ''}`);
    _expReimburseSelection.clear();
    renderExpenses();
  } catch (e) {
    console.error(e);
    showToast('⚠ Could not send reimbursement request', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = oldText; }
  }
}

async function onExpenseCurrencyChange() {
  const resultSpan = $('exp-fx-inline-result');
  const cur = $('exp-cur').value;
  const book = getBook();
  const native = getBookCurrencyCode(book);

  // Whatever rate was held belongs to the previous currency. Drop it before any
  // await so a Submit pressed mid-lookup can't convert with it.
  _expenseFxRate = null;
  _expenseFxRateCur = '';
  const req = ++_expenseFxReq;

  if (cur === native) {
    if (resultSpan) resultSpan.style.display = 'none';
    return;
  }

  if (resultSpan) {
    resultSpan.style.display = 'inline';
    resultSpan.textContent = '(fetching rate...)';
    resultSpan.style.color = 'var(--os-muted)';
  }

  const key = `${cur}_${native}`;
  let rate = _fxRateCache[key];

  if (!rate) {
    try {
      const res = await fetchLiveRate(cur, native);
      if (res.rate) {
        rate = res.rate;
      }
    } catch (e) { }
  }

  // The owner has since picked another currency: that choice owns the display.
  if (req !== _expenseFxReq) return;
  if (rate) {
    _expenseFxRate = rate;
    _expenseFxRateCur = cur;
    calcExpenseFx();
  } else {
    if (resultSpan) {
      resultSpan.textContent = '(rate unavailable)';
      resultSpan.style.color = 'var(--os-text-bad)';
    }
    _expenseFxRate = null;
    _expenseFxRateCur = '';
  }
}

function calcExpenseFx() {
  const resultSpan = $('exp-fx-inline-result');
  if (!resultSpan || !_expenseFxRate) return;

  const amt = parseFloat($('exp-amount').value) || 0;
  const book = getBook();
  const converted = amt * _expenseFxRate;

  resultSpan.textContent = `≈ ${fmt(converted, book.currency)}`;
  resultSpan.style.color = 'var(--os-ink)';
}

export {
  RECEIPT_CACHE_STORE,
  RECEIPT_CACHE_META_STORE,
  openReceiptCacheDb,
  _cacheTx,
  _reqPromise,
  _txPromise,
  _cacheMetaFrom,
  readCachedReceipt,
  EXPENSE_CATEGORIES,
  _expenseFxRate,
  _expenseFxRateCur,
  updateExpenseForm,
  voidExpense,
  removeBookExpense,
  _receiptThumbKey,
  _hydrateReceiptThumbs,
  renderExpenses,
  focusExpenseRow,
  toggleExpenseReimburseSelect,
  toggleExpenseReceiptFilter,
  requestBulkReimbursement,
  onExpenseCurrencyChange,
  calcExpenseFx,
};
