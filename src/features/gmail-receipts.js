/** Searching Gmail for receipts, ticking emails, previewing them, and saving their files without the assistant. */
import { hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { escapeHtml } from '../lib/html.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import { isShippoInvoiceReceipt, matchShippoReceiptDraftToExpenses } from '../lib/carriers/shippo-invoices.js';
import { RECEIPT_QUERY, RECEIPT_NOISE } from '../lib/receipt-finder.js';
import { now, on } from '../lib/actions.js';
import { _fetchEmailContent, extractReceiptsFromEmailText } from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import { _attachShippoEmailToMatchedExpenses, _saveDraftReceiptFiles } from './email-receipts.js';
import { normalizeReceiptDate } from './receipt-ai.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import { _gmailAction } from './receipt-review.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';

// toLocaleDateString with options builds a fresh Intl.DateTimeFormat on every
// call, and both Gmail lists run it once per email on every re-render (each
// search, and each "Select all" in the archive list), so build the two
// formatters once. format() throws on an invalid date where
// toLocaleDateString returned "Invalid Date", so keep that output for an
// unparseable email date.
const GMAIL_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
const DIRECT_GMAIL_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function formatEmailDate(formatter, value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : formatter.format(d);
}

// Single source of truth for the quick-preset chips — this used to be
// copy-pasted into both renderGmailChips and applyGmailPresetQuery, so
// editing one without the other made a chip's label lie about its query.
// Built on the finder's own receipt search: the old queries matched "order"
// and "payment" anywhere, so the list filled with delivery pings, promotions
// and the shop's own sale alerts before the real receipts.
const _RECEIPT_MAIL = `${RECEIPT_QUERY} ${RECEIPT_NOISE}`;
const GMAIL_RECEIPT_PRESETS = [
  { label: 'Past 7 days', query: `newer_than:7d ${_RECEIPT_MAIL}` },
  { label: 'Past 30 days', query: `newer_than:30d ${_RECEIPT_MAIL}` },
  { label: 'Has a PDF or photo', query: `newer_than:90d has:attachment (filename:pdf OR filename:jpg OR filename:jpeg OR filename:png) ${_RECEIPT_MAIL}` },
  { label: 'Invoices & bills', query: `newer_than:1y (invoice OR bill) ${_RECEIPT_MAIL}` },
  { label: 'Shipping costs', query: `newer_than:1y (shipping OR postage OR label OR shippo OR courier) ${RECEIPT_NOISE}` }
];

function renderGmailChips() {
  const chipsContainer = $('email-gmail-chips');
  if (!chipsContainer) return;
  chipsContainer.innerHTML = GMAIL_RECEIPT_PRESETS.map((p, idx) => {
    return `<button type="button" class="filter-chip${idx === mail.presetIdx ? ' active' : ''}" ${on.click('applyGmailPresetQuery', idx)}>${escapeHtml(p.label)}</button>`;
  }).join('');
}

function applyGmailPresetQuery(index) {
  const p = GMAIL_RECEIPT_PRESETS[index];
  if (!p) return;
  mail.presetIdx = index;
  const input = $('email-gmail-search-query');
  if (input) input.value = p.query;
  document.querySelectorAll('#email-gmail-chips .filter-chip').forEach((chip, idx) => {
    chip.classList.toggle('active', idx === index);
  });
  searchGmailEmails();
}

async function searchGmailEmails() {
  if (!hasBackend('gmail', sheetsUrl)) {
    showToast('Connect Google Sheets first to scan Gmail', 'warn');
    return;
  }
  if (!navigator.onLine) {
    showToast('Offline — reconnect to search Gmail. You can still use Paste & Upload.', 'warn');
    return;
  }
  const queryInput = $('email-gmail-search-query');
  const query = (queryInput?.value || '').trim();
  if (!query) {
    showToast('Please enter a search query', 'warn');
    return;
  }

  const btn = $('email-gmail-search-btn');
  const prevBtnText = btn ? btn.textContent : 'Search';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Searching…';
  }

  const listWrap = $('email-gmail-list-wrap');
  if (listWrap) {
    listWrap.innerHTML = `
      <div style="padding:40px 20px;text-align:center;">
        <div class="spinner" style="width:20px;height:20px;margin-bottom:12px;"></div>
        <div style="font-size:13px;color:var(--os-muted);">Searching Gmail inbox (Apps Script)…</div>
      </div>`;
  }

  // Apps Script reports its own errors as HTTP 200 + {error: ...} — that is a
  // deterministic failure (bad query, stale deployment) and retrying it three
  // times just burns ~3x the wait to show the exact same message. Only an
  // actual transport failure (network drop, 5xx) is worth retrying.
  const MAX_RETRIES = 2;
  let attempt = 0;
  let lastError = null;
  let data = null;

  while (attempt < MAX_RETRIES) {
    attempt++;
    try {
      data = await _gmailAction(
        'listreceiptemails',
        { q: query, limit: 50 },
        'action=listReceiptEmails&limit=50&q=' + encodeURIComponent(query),
      );
      if (!data || !data.ok) {
        const err = new Error(data?.error || 'Server returned failure');
        err.retryable = false;
        throw err;
      }
      break;
    } catch (err) {
      lastError = err;
      data = null;
      console.warn(`[searchGmailEmails] attempt ${attempt}/${MAX_RETRIES} failed:`, err);
      const isNetworkDrop = /failed to fetch|networkerror|load failed/i.test(err.message || '');
      if (attempt < MAX_RETRIES && (err.retryable || isNetworkDrop)) {
        if (listWrap) {
          listWrap.innerHTML = `
            <div style="padding:40px 20px;text-align:center;">
              <div class="spinner" style="width:20px;height:20px;margin-bottom:12px;"></div>
              <div style="font-size:13px;color:var(--os-muted);">Retrying… (${attempt}/${MAX_RETRIES})</div>
            </div>`;
        }
        await new Promise(r => setTimeout(r, 600));
      } else {
        break;
      }
    }
  }

  if (data && data.ok) {
    mail.found = data.emails || [];
    // Capture which mailbox answered and how much it matched, so the UI can
    // prove the search actually reached Gmail (and which account's Gmail).
    mail.searchMeta = {
      account: data.account || '',
      query: data.query || query,
      threadsFound: typeof data.threadsFound === 'number' ? data.threadsFound : null,
      count: typeof data.count === 'number' ? data.count : mail.found.length,
      skipped: typeof data.skipped === 'number' ? data.skipped : 0,
      skipError: data.skipError || ''
    };
    renderGmailEmailsList();
  } else {
    const msg = (lastError && lastError.message) ? lastError.message : String(lastError || 'Unknown error');
    // A raw "Failed to fetch" means the browser couldn't read a CORS response —
    // almost always an outdated or unauthorized Apps Script deployment rather
    // than a bad query. Point the user at the real fix instead of a vague hint.
    const isNetwork = /failed to fetch|networkerror|load failed|cors/i.test(msg);
    const hint = isCloudRoute('gmail')
      ? 'Check that your Google account is connected under <b>Settings › Cloud services</b> and try again.'
      : isNetwork
        ? 'The legacy script didn\'t return a readable response. Re-deploy the latest code from <b>Settings › Google Sheet</b> as a Web App (Execute as: <b>Me</b> · Who has access: <b>Anyone</b>) and authorize Gmail access when prompted, then try again.'
        : 'Check that the legacy Web App URL is correct and the latest code is deployed.';
    if (listWrap) {
      listWrap.innerHTML = `
        <div class="empty-state" style="padding:20px;color:var(--os-text-bad);">
          ❌ Search failed: ${escapeHtml(msg)}<br>
          <span style="font-size:12.5px;color:var(--os-muted);margin-top:6px;display:block;">${hint}</span>
        </div>`;
    }
    showToast(isCloudRoute('gmail') ? 'Gmail search failed — check Cloud services' : (isNetwork ? 'Gmail search failed: re-deploy legacy script' : 'Gmail search failed'), 'err');
  }

  if (btn) {
    btn.disabled = false;
    btn.textContent = prevBtnText;
  }
}

function renderGmailEmailsList() {
  const listWrap = $('email-gmail-list-wrap');
  if (!listWrap) return;
  if (!mail.found.length) {
    const meta = mail.searchMeta || {};
    const acct = meta.account ? escapeHtml(meta.account) : '';
    // Gmail matched threads but every one failed to read — an Apps Script
    // problem (usually a stale deployment), not an empty mailbox. Say so,
    // with the real error, instead of the misleading "no emails matched".
    const allSkipped = typeof meta.threadsFound === 'number' && meta.threadsFound > 0;
    const acctLine = allSkipped
      ? `Gmail matched <b>${meta.threadsFound}</b> conversation${meta.threadsFound > 1 ? 's' : ''}${acct ? ` in <b>${acct}</b>` : ''}, but none could be read.`
      : (acct
        ? `Searched the Gmail account <b>${acct}</b> — no emails matched.`
        : 'No matching emails found.');
    const hint = allSkipped
      ? (isCloudRoute('gmail')
        ? `Cloud Gmail hit an error on every email — check <b>Settings › Cloud services</b> and reconnect Google if needed.${meta.skipError ? `<br>Error: <code>${escapeHtml(meta.skipError)}</code>` : ''}`
        : `The legacy script hit an error on every email — copy the latest code from <b>Settings › Google Sheet › Legacy Apps Script setup &amp; code</b> and deploy a new version.${meta.skipError ? `<br>Error: <code>${escapeHtml(meta.skipError)}</code>` : ''}`)
      : (isCloudRoute('gmail')
        ? `If your receipts are in a different Google account, reconnect it in <b>Settings › Cloud services</b>.
          Otherwise widen the window (try the <b>Past 30 Days</b> chip) or simplify the query.`
        : `If your receipts are in a different Google account, re-deploy the legacy script from that account.
          Otherwise widen the window (try the <b>Past 30 Days</b> chip) or simplify the query.`);
    const q = meta.query ? escapeHtml(meta.query) : '';
    listWrap.innerHTML = `
      <div class="empty-state" style="padding:26px 20px;font-size:13px;color:var(--os-muted);text-align:center;line-height:1.6;">
        <span style="font-size:24px;display:block;margin-bottom:8px;">📭</span>
        ${acctLine}
        <span style="font-size:12.5px;display:block;margin-top:8px;">${hint}</span>
        ${q ? `<code style="font-size:12.5px;display:block;margin-top:8px;word-break:break-all;">${q}</code>` : ''}
      </div>`;
    return;
  }

  const importedMsgIds = new Set(
    (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
  );

  const esc = escapeHtml;
  // One card per email, not a fixed-column table row. The table put every
  // action into a 74px track and clipped anything wider — the Preview button
  // lost its last 14px on every row — and it forced subject and snippet onto
  // one truncated line each. A card lets the action size itself and gives the
  // text two lines to breathe.
  const rowsHtml = mail.found.map((email) => {
    const dateStr = formatEmailDate(GMAIL_DATE_FMT, email.date);
    const attNames = Array.isArray(email.attachmentNames) ? email.attachmentNames : [];
    const attachmentBadge = email.hasAttachments
      ? `<span class="pill gray email-card-att" title="${esc(attNames.join(', ')) || 'Attachments'}">📎 ${email.attachmentCount}</span>`
      : '';

    const fromParts = (email.from || '').match(/^(.*?)\s*<.*>$/);
    const cleanFrom = fromParts ? fromParts[1].replace(/['"]/g, '').trim() : (email.from || 'Unknown');
    const isChecked = mail.selectedIds.has(email.id);
    const isImported = importedMsgIds.has(email.id);
    const subject = email.subject || '(No subject)';

    return `
      <li class="email-card${isChecked ? ' selected' : ''}" id="email-row-${email.id}">
        <div class="email-card-main">
          <label class="email-card-check" title="Select this email">
            <input type="checkbox" class="gmail-email-cb" data-msg-id="${email.id}" ${isChecked ? 'checked' : ''}
              aria-label="Select email: ${esc(subject)}"
              ${on.change('toggleEmailRowSelection', String(email.id), now('checked'))}>
          </label>
          <div class="email-card-body">
            <div class="email-card-meta">
              <span class="email-sender" title="${esc(email.from || '')}">${esc(cleanFrom)}</span>
              <span class="email-card-date">${esc(dateStr)}</span>
              ${isImported ? '<span class="pill green email-card-imported">✓ imported</span>' : ''}
            </div>
            <div class="email-subject">${esc(subject)}</div>
            ${email.snippet ? `<div class="email-snippet">${esc(email.snippet)}</div>` : ''}
          </div>
          <div class="email-card-actions">
            ${attachmentBadge}
            <button type="button" class="btn sm email-preview-btn" id="email-preview-btn-${email.id}"
              ${on.click('toggleEmailPreview', String(email.id))}>Preview</button>
          </div>
        </div>
        <div class="email-card-preview" id="email-preview-row-${email.id}" style="display:none;">
          <div class="email-preview-drawer" id="email-preview-drawer-${email.id}">
            <!-- populated dynamically -->
          </div>
        </div>
      </li>
    `;
  }).join('');

  const meta = mail.searchMeta || {};
  const shown = mail.found.length;
  const moreNote = (typeof meta.threadsFound === 'number' && meta.threadsFound > shown) ? ` of ${meta.threadsFound} matched` : '';
  const skippedNote = meta.skipped ? ` · ${meta.skipped} unreadable` : '';
  const allSelected = shown > 0 && mail.found.every(e => mail.selectedIds.has(e.id));
  const metaHeader = `
    <div class="email-list-meta-header">
      <label class="email-select-all" title="Select every email in this list">
        <input type="checkbox" id="gmail-email-select-all" ${allSelected ? 'checked' : ''} ${on.change('toggleAllGmailSelections', now('checked'))}>
        <span>Select all</span>
      </label>
      <span class="email-list-meta-count">
        <span class="email-list-meta-account">✓ ${meta.account ? `<b>${escapeHtml(meta.account)}</b>` : 'Gmail'}</span>
        <span class="email-list-meta-tally">${shown} shown${moreNote}${skippedNote}</span>
      </span>
      <button type="button" class="btn sm" ${on.click('searchGmailEmails')} title="Re-run this search to catch anything new">↻ Refresh</button>
    </div>`;

  // Preserve scroll position across the rebuild — otherwise every checkbox
  // click that triggers a re-render (there are none today, but future ones)
  // and every re-search jumps back to row 1.
  const prevScroll = listWrap.scrollTop;

  listWrap.innerHTML = `
    ${metaHeader}
    <ul class="email-card-list" id="email-card-list">
      ${rowsHtml}
    </ul>
  `;

  // Fitts's law: the whole card is the selection target, not just a 14px
  // checkbox. Delegated so it survives every re-render, and it stands aside
  // for the controls inside the card (Preview, the checkbox itself, links in
  // an open drawer) and for anyone selecting text to copy an order number.
  const cardList = $('email-card-list');
  if (cardList) {
    cardList.addEventListener('click', (ev) => {
      if (ev.target.closest('button, a, input, label, .email-card-preview')) return;
      if (String(window.getSelection?.() || '').length) return;
      const card = ev.target.closest('.email-card');
      const cb = card?.querySelector('.gmail-email-cb');
      if (!cb) return;
      cb.checked = !cb.checked;
      toggleEmailRowSelection(cb.getAttribute('data-msg-id'), cb.checked);
    });
  }
  listWrap.scrollTop = prevScroll;
  _updateEmailExtractButtonLabel();
}

function toggleEmailRowSelection(msgId, isChecked) {
  _applyEmailRowSelection(msgId, isChecked);
  _syncGmailSelectAllBox();
  _updateEmailExtractButtonLabel();
}

// The per-row half of a selection change, without the two list-wide passes.
// Bulk callers do the whole list first and settle the header once.
function _applyEmailRowSelection(msgId, isChecked) {
  if (isChecked) mail.selectedIds.add(msgId);
  else mail.selectedIds.delete(msgId);
  const row = $('email-row-' + msgId);
  if (row) row.classList.toggle('selected', isChecked);
  // The row's own checkbox, found through the row rather than a document-wide
  // query: a Gmail message id is opaque, so an attribute selector built from
  // it would break on one stray quote, and scanning every checkbox to find one
  // row made a select-all quadratic.
  const cb = row ? row.querySelector('.gmail-email-cb') : null;
  if (cb) cb.checked = isChecked;
}

// Keeps the header's select-all box honest about the rows below it: ticked
// when every email is selected, indeterminate on a partial selection. Without
// it the box stays ticked after one row is unticked, and the next click on it
// clears the whole list instead of selecting it.
function _syncGmailSelectAllBox() {
  const all = $('gmail-email-select-all');
  if (!all) return;
  const total = mail.found.length;
  const picked = mail.found.filter(e => mail.selectedIds.has(e.id)).length;
  all.checked = total > 0 && picked === total;
  all.indeterminate = picked > 0 && picked < total;
}

function toggleAllGmailSelections(isChecked) {
  // One pass over the rows, then one header sync and one button update — not
  // a full re-scan of the list per row.
  document.querySelectorAll('.gmail-email-cb').forEach(cb => {
    cb.checked = isChecked;
    _applyEmailRowSelection(cb.getAttribute('data-msg-id'), isChecked);
  });
  _syncGmailSelectAllBox();
  _updateEmailExtractButtonLabel();
}

function renderDirectGmailChips() {
  const chips = $('email-direct-chips');
  if (!chips) return;
  chips.innerHTML = GMAIL_RECEIPT_PRESETS.map((preset, index) => `
    <button type="button" class="filter-chip${index === mail.archivePresetIdx ? ' active' : ''}" aria-pressed="${index === mail.archivePresetIdx}" ${on.click('applyDirectGmailPresetQuery', index)}>
      ${escapeHtml(preset.label)}
    </button>`).join('');
}

function applyDirectGmailPresetQuery(index) {
  const preset = GMAIL_RECEIPT_PRESETS[index];
  if (!preset) return;
  // A chip narrows whatever is typed in the box rather than overwriting it
  // with raw Gmail syntax; clicking the chosen one again turns it off.
  mail.archivePresetIdx = mail.archivePresetIdx === index ? -1 : index;
  renderDirectGmailChips();
  searchDirectGmailEmails();
}

// What is typed, narrowed by the chosen chip. With nothing at all, the past
// month of receipt-shaped mail — the same default a blank finder search uses.
function _directGmailQuery() {
  const typed = ($('email-direct-search-query')?.value || '').trim();
  const preset = GMAIL_RECEIPT_PRESETS[mail.archivePresetIdx];
  if (preset) return [typed, preset.query].filter(Boolean).join(' ');
  return typed ? `${typed} ${RECEIPT_NOISE}` : GMAIL_RECEIPT_PRESETS[1].query;
}

// Said in the list itself, where the owner is looking — a toast alone left the
// list showing its "pick the emails" invitation as though nothing went wrong.
function _directGmailNotice(icon, title, sub) {
  const list = $('email-direct-list-wrap');
  if (list) list.innerHTML = `<div class="email-zero-state"><div class="email-zero-state-icon" aria-hidden="true">${icon}</div><div class="email-zero-state-title">${escapeHtml(title)}</div><div class="email-zero-state-sub">${escapeHtml(sub)}</div></div>`;
}

async function searchDirectGmailEmails() {
  if (!hasBackend('gmail', sheetsUrl)) {
    _directGmailNotice('🔌', 'Connect your Google Sheet first', 'This tab reads Gmail through the same Google script that keeps your sheet in sync. Set it up once in the “Connect your Google Sheet” tab.');
    return;
  }
  if (!navigator.onLine) {
    _directGmailNotice('📴', 'You are offline', 'Gmail can only be searched with a connection. Anything already saved is still in your expenses.');
    return;
  }
  const query = _directGmailQuery();

  const btn = $('email-direct-search-btn');
  const list = $('email-direct-list-wrap');
  const label = btn?.textContent || 'Search Gmail';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Searching…'; }
  if (list) list.innerHTML = '<div class="email-zero-state"><div class="spinner"></div><div class="email-zero-state-sub">Reading your Gmail search…</div></div>';

  try {
    const data = await _gmailAction(
      'listreceiptemails',
      { q: query, limit: 50 },
      'action=listReceiptEmails&limit=50&q=' + encodeURIComponent(query),
    );
    if (!data?.ok) throw new Error(data?.error || 'Gmail search failed');
    mail.archiveFound = data.emails || [];
    mail.archiveSearchMeta = {
      account: data.account || '',
      threadsFound: typeof data.threadsFound === 'number' ? data.threadsFound : null,
      count: typeof data.count === 'number' ? data.count : mail.archiveFound.length
    };
    renderDirectGmailEmailsList();
  } catch (error) {
    console.error('[searchDirectGmailEmails]', error);
    _directGmailNotice('⚠️', 'Gmail could not be searched', `${error.message || String(error)} — try again in a moment.`);
    showToast('Gmail search failed', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

function _directGmailVendor(email) {
  const from = String(email?.from || '');
  const named = from.match(/^(.*?)\s*<.*>$/)?.[1]?.replace(/["']/g, '').trim();
  return named || from || 'Email receipt';
}

function renderDirectGmailEmailsList() {
  const list = $('email-direct-list-wrap');
  if (!list) return;
  if (!mail.archiveFound.length) {
    const account = mail.archiveSearchMeta?.account ? ` in ${escapeHtml(mail.archiveSearchMeta.account)}` : '';
    list.innerHTML = `<div class="email-zero-state"><div class="email-zero-state-icon">📭</div><div class="email-zero-state-title">No emails matched</div><div class="email-zero-state-sub">Try a wider search${account}, such as “receipt” or “invoice”.</div></div>`;
    return;
  }

  const imported = new Set((TAX_CENTER.businessExpenses || []).map(expense => expense.emailMsgId).filter(Boolean));
  const allSelected = mail.archiveFound.every(email => mail.archiveSelectedIds.has(email.id));
  const rows = mail.archiveFound.map(email => {
    const selected = mail.archiveSelectedIds.has(email.id);
    const date = email.date ? formatEmailDate(DIRECT_GMAIL_DATE_FMT, email.date) : 'Date unavailable';
    const subject = email.subject || '(No subject)';
    return `<li class="email-card${selected ? ' selected' : ''}" id="direct-email-row-${email.id}">
      <div class="email-card-main">
        <label class="email-card-check" title="Select this email to archive">
          <input type="checkbox" class="direct-gmail-email-cb" data-msg-id="${email.id}" ${selected ? 'checked' : ''} aria-label="Archive email: ${escapeHtml(subject)}" ${on.change('toggleDirectGmailSelection', String(email.id), now('checked'))}>
        </label>
        <div class="email-card-body">
          <div class="email-card-meta"><span class="email-sender" title="${escapeHtml(email.from || '')}">${escapeHtml(_directGmailVendor(email))}</span><span class="email-card-date">${escapeHtml(date)}</span>${imported.has(email.id) ? '<span class="pill green email-card-imported">✓ imported</span>' : ''}</div>
          <div class="email-subject">${escapeHtml(subject)}</div>
          ${email.snippet ? `<div class="email-snippet">${escapeHtml(email.snippet)}</div>` : ''}
        </div>
        <div class="email-card-actions">${email.hasAttachments ? `<span class="pill gray email-card-att">📎 ${Number(email.attachmentCount) || ''}</span>` : ''}<button type="button" class="btn sm email-preview-btn" id="direct-email-preview-btn-${email.id}" ${on.click('toggleDirectEmailPreview', String(email.id))}>Preview</button></div>
      </div>
      <div class="email-card-preview" id="direct-email-preview-row-${email.id}" style="display:none;"><div class="email-preview-drawer" id="direct-email-preview-drawer-${email.id}"></div></div>
    </li>`;
  }).join('');
  const account = mail.archiveSearchMeta?.account ? `<b>${escapeHtml(mail.archiveSearchMeta.account)}</b>` : 'Gmail';
  list.innerHTML = `<div class="email-list-meta-header"><label class="email-select-all"><input type="checkbox" id="direct-gmail-select-all" ${allSelected ? 'checked' : ''} ${on.change('toggleAllDirectGmailSelections', now('checked'))}><span>Select all</span></label><span class="email-list-meta-count"><span class="email-list-meta-account">✓ ${account}</span><span class="email-list-meta-tally">${mail.archiveFound.length} shown</span></span><button type="button" class="btn sm" ${on.click('searchDirectGmailEmails')}>↻ Refresh</button></div><ul class="email-card-list">${rows}</ul>`;
  _updateEmailExtractButtonLabel();
}

function toggleDirectGmailSelection(msgId, selected) {
  if (selected) mail.archiveSelectedIds.add(msgId);
  else mail.archiveSelectedIds.delete(msgId);
  const row = $('direct-email-row-' + msgId);
  if (row) row.classList.toggle('selected', selected);
  const all = $('direct-gmail-select-all');
  if (all) {
    const count = mail.archiveFound.filter(email => mail.archiveSelectedIds.has(email.id)).length;
    all.checked = count === mail.archiveFound.length;
    all.indeterminate = count > 0 && count < mail.archiveFound.length;
  }
  _updateEmailExtractButtonLabel();
}

function toggleAllDirectGmailSelections(selected) {
  mail.archiveFound.forEach(email => {
    if (selected) mail.archiveSelectedIds.add(email.id);
    else mail.archiveSelectedIds.delete(email.id);
  });
  renderDirectGmailEmailsList();
}

async function toggleDirectEmailPreview(msgId) {
  const row = $('direct-email-preview-row-' + msgId);
  const btn = $('direct-email-preview-btn-' + msgId);
  const drawer = $('direct-email-preview-drawer-' + msgId);
  if (!row || !btn || !drawer) return;
  if (row.style.display !== 'none') { row.style.display = 'none'; btn.textContent = 'Preview'; return; }
  row.style.display = '';
  btn.textContent = 'Close';
  drawer.innerHTML = '<div style="padding:16px;text-align:center;"><span class="spinner"></span></div>';
  try {
    const email = await _fetchEmailContent(msgId);
    const body = escapeHtml(String(email.body || '')).slice(0, 4000).replace(/\n/g, '<br>');
    const attachmentCount = (email.fileParts || []).length;
    drawer.innerHTML = `<div class="email-preview-body">${body || 'No email body available.'}</div><div style="margin-top:8px;font-size:12.5px;color:var(--os-muted);">${attachmentCount ? `📎 ${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'} will be archived with this email.` : 'This email will be archived as a receipt record.'}</div>`;
  } catch (error) {
    drawer.innerHTML = `<div style="padding:12px;color:var(--os-text-bad);">Could not load this email: ${escapeHtml(error.message || String(error))}</div>`;
  }
}

// Keeps the shared footer button honest about which tab's data it will act
// on and how many emails are selected, instead of a static "Extract drafts"
// that silently no-ops if the user is looking at the wrong tab.
function _updateEmailExtractButtonLabel() {
  const btn = $('email-receipt-scan-btn');
  if (!btn) return;
  if (mail.activeTab === 'gmail') {
    const n = mail.selectedIds.size;
    btn.textContent = n ? `✨ Extract from ${n} email${n > 1 ? 's' : ''}` : '✨ Select emails to extract';
    btn.disabled = !n;
  } else if (mail.activeTab === 'direct') {
    const n = mail.archiveSelectedIds.size;
    btn.textContent = n ? `Archive ${n} email${n === 1 ? '' : 's'} without AI` : 'Select emails to archive';
    btn.disabled = !n;
  } else {
    const pasted = ($('email-receipt-source')?.value || '').trim();
    const files = ($('email-receipt-files')?.files || []).length;
    const what = [files ? `${files} file${files === 1 ? '' : 's'}` : '', pasted ? 'the pasted text' : ''].filter(Boolean).join(' and ');
    btn.textContent = what ? `✨ Read ${what} with AI` : '✨ Paste text or add a file first';
    btn.disabled = !pasted && !files;
  }
}

function handleEmailImportPrimaryAction() {
  if (mail.activeTab === 'direct') return importDirectGmailEmails();
  return extractReceiptsFromEmailText();
}

async function toggleEmailPreview(msgId) {
  const row = $('email-preview-row-' + msgId);
  const btn = $('email-preview-btn-' + msgId);
  if (!row || !btn) return;

  const isVisible = row.style.display !== 'none';
  if (isVisible) {
    row.style.display = 'none';
    btn.textContent = 'Preview';
  } else {
    row.style.display = '';
    btn.textContent = 'Close';

    const drawer = $('email-preview-drawer-' + msgId);
    if (drawer && !mail.contents[msgId]) {
      drawer.innerHTML = `
        <div style="padding:16px;text-align:center;">
          <div class="spinner" style="width:14px;height:14px;margin-bottom:6px;"></div>
          <div style="font-size:12.5px;color:var(--os-muted);">Fetching email contents &amp; attachments…</div>
        </div>`;

      try {
        const data = await _gmailAction(
          'getemailcontent',
          { id: msgId },
          'action=getEmailContent&id=' + msgId,
        );
        if (!data || !data.ok) throw new Error(data.error || 'Failed to fetch content');

        mail.contents[msgId] = data.email;
        renderEmailPreviewContent(msgId, drawer);
      } catch (err) {
        console.error('[toggleEmailPreview]', err);
        drawer.innerHTML = `<div style="padding:12px;color:var(--os-text-bad);font-size:12.5px;">Error loading content: ${escapeHtml(err.message || err)}</div>`;
      }
    } else if (drawer) {
      renderEmailPreviewContent(msgId, drawer);
    }
  }
}

// Build a self-contained HTML receipt from an email that has no file
// attachment (e.g. an emailed HTML receipt like Anthropic/Stripe). Saving
// this means every imported expense gets a locally-viewable receipt in the
// ledger instead of showing "Missing".
function _emailBodyToReceiptFile(email, item) {
  const subject = email.subject || item.description || item.vendor || 'Email receipt';
  const meta = [
    email.from ? `From: ${email.from}` : '',
    email.date ? `Date: ${email.date}` : '',
    item.reference ? `Reference: ${item.reference}` : ''
  ].filter(Boolean).map(escapeHtml).join('<br>');
  const bodyHtml = escapeHtml(email.body || '').replace(/\n/g, '<br>');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 18px;color:#1a1a1a;line-height:1.5;}
h1{font-size:18px;margin:0 0 4px;}.meta{color:#666;font-size:12px;margin-bottom:18px;border-bottom:1px solid #ddd;padding-bottom:12px;}
.body{font-size:13px;white-space:normal;}</style></head>
<body><h1>${escapeHtml(subject)}</h1><div class="meta">${meta}</div><div class="body">${bodyHtml}</div></body></html>`;
  const nameBase = (item.vendor || subject || 'receipt')
    .replace(/[^a-zA-Z0-9.\-_ ]/g, '').trim().slice(0, 60) || 'receipt';
  return new File([html], `${nameBase}.html`, { type: 'text/html' });
}

// Which of an email's PDF/image attachments are selected for scanning/saving.
// The preview drawer's checkboxes only exist once the drawer has been opened
// — so no checkboxes in the DOM means "all attachments", not "none".
// Otherwise the common select → extract flow (which never opens a preview)
// would silently drop every file.
function _selectedFileParts(msgId, email) {
  const all = (email && email.fileParts) || [];
  const boxes = Array.from(document.querySelectorAll(`.email-att-cb-${msgId}`));
  if (boxes.length) {
    return boxes
      .filter(cb => cb.checked)
      .map(cb => all[parseInt(cb.getAttribute('data-idx'))])
      .filter(Boolean);
  }
  const excluded = mail.excludedAttachments[msgId];
  if (!excluded || !excluded.size) return all.slice();
  return all.filter((_, idx) => !excluded.has(idx));
}

function renderEmailPreviewContent(msgId, container) {
  const email = mail.contents[msgId];
  if (!email || !container) return;

  const esc = escapeHtml;
  const truncatedBody = email.body.length > 2500 ? email.body.substring(0, 2500) + '\n\n[TRUNCATED FOR PREVIEW]' : email.body;
  const excluded = mail.excludedAttachments[msgId];

  let attachmentsHtml = '';
  if (email.fileParts && email.fileParts.length) {
    const listItems = email.fileParts.map((f, idx) => {
      const isDoc = f.mime === 'application/pdf';
      const typeLabel = isDoc ? 'PDF Document' : 'Image';
      const icon = isDoc ? '📄' : '🖼️';
      const isChecked = !(excluded && excluded.has(idx));
      return `
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin:4px 0;padding:2px 0;">
          <input type="checkbox" class="email-att-cb-${msgId}" data-idx="${idx}" ${isChecked ? 'checked' : ''} ${on.change('_setEmailAttIncluded', String(msgId), idx, now('checked'))} style="width:14px;height:14px;">
          <span style="font-family:var(--os-font);font-size:12.5px;">${icon} ${esc(f.name)} <span style="opacity:.6;font-size:12.5px;">(${typeLabel})</span></span>
        </label>
      `;
    }).join('');

    attachmentsHtml = `
      <div style="margin-top:10px;border-top:1px solid var(--os-hair);padding-top:8px;">
        <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;color:var(--os-second);">Include attachments in AI Scan (${email.fileParts.length}):</div>
        <div style="background:var(--os-tile);padding:6px 12px;border:1px solid var(--os-hair);border-radius:var(--os-r-field);max-height:100px;overflow-y:auto;">
          ${listItems}
        </div>
      </div>
    `;
  } else {
    attachmentsHtml = `<div style="margin-top:6px;font-size:12.5px;color:var(--os-muted);font-style:italic;">No PDF or image attachments found.</div>`;
  }

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:4px;">
      <div style="font-weight:700;font-size:12.5px;color:var(--os-second);margin-bottom:4px;">Email Body Preview:</div>
      <div class="email-preview-body">${esc(truncatedBody)}</div>
      ${attachmentsHtml}
    </div>
  `;
}

function _setEmailAttIncluded(msgId, idx, included) {
  if (!mail.excludedAttachments[msgId]) mail.excludedAttachments[msgId] = new Set();
  if (included) mail.excludedAttachments[msgId].delete(idx);
  else mail.excludedAttachments[msgId].add(idx);
}

async function importDirectGmailEmails() {
  const msgIds = Array.from(mail.archiveSelectedIds);
  const selectedEmails = new Map(mail.archiveFound.map(email => [email.id, email]));
  const importedMsgIds = new Set((TAX_CENTER.businessExpenses || []).map(expense => expense.emailMsgId).filter(Boolean));
  const todo = msgIds.filter(msgId => !importedMsgIds.has(msgId));
  if (!todo.length) {
    showToast(msgIds.length ? 'Those emails are already imported' : 'Select at least one email to archive', 'warn');
    return;
  }

  await ensureReceiptFolderPermission().catch(() => false);
  const btn = $('email-receipt-scan-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Archiving originals…'; }
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];

  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const fallbackCategory = $('email-receipt-default-cat')?.value || 'Other';
  const gmailSavedByMsg = {};
  const failed = [];
  const shippoHeldMsgs = [];
  let shippoHeld = 0;
  let imported = 0;

  try {
    for (const msgId of todo) {
      try {
        const email = await _fetchEmailContent(msgId);
        const listed = selectedEmails.get(msgId) || email;
        const vendor = _directGmailVendor(listed);
        const date = normalizeReceiptDate(email.date || listed.date) || today();
        const item = {
          msgId,
          vendor,
          description: email.subject || listed.subject || `Email receipt from ${vendor}`,
          emailFrom: email.from || listed.from || '',
          emailSubject: email.subject || listed.subject || '',
          emailDate: email.date || listed.date || '',
          date,
          reference: `email-import:${msgId}`,
          selectedAtts: Array.isArray(email.fileParts) ? email.fileParts : []
        };
        if (typeof isShippoInvoiceReceipt === 'function' && isShippoInvoiceReceipt(item, email)) {
          const match = matchShippoReceiptDraftToExpenses(TAX_CENTER.businessExpenses || [], item, email);
          if (match.kind === 'already-attached') continue;
          if (match.kind === 'hold') {
            shippoHeld++;
            shippoHeldMsgs.push(msgId);
            continue;
          }
          const shippoReceiptFiles = await _saveDraftReceiptFiles(item, {
            gmailSavedByMsg,
            savedReceiptPaths: [],
            draftIdx: imported,
            meta: { date, vendor: 'Shippo', desc: item.description, cat: 'Shipping & Postage', amount: 0, currency: baseCurrency },
          });
          if (!shippoReceiptFiles.length) {
            failed.push(msgId);
            continue;
          }
          await _attachShippoEmailToMatchedExpenses(match.expenses, shippoReceiptFiles, match);
          imported++;
          continue;
        }
        const receiptFiles = await _saveDraftReceiptFiles(item, {
          gmailSavedByMsg,
          savedReceiptPaths: [],
          draftIdx: imported,
          meta: { date, vendor, desc: item.description, cat: fallbackCategory, amount: 0, currency: baseCurrency },
        });
        if (!receiptFiles.length) {
          failed.push(msgId);
          continue;
        }
        const receipt = receiptFiles[0] || '';
        const newExpense = {
          id: Date.now() + Math.floor(Math.random() * 100000),
          desc: item.description,
          vendor,
          cat: fallbackCategory,
          currency: baseCurrency,
          amount: 0,
          amountUnknown: true,
          origCurrency: baseCurrency,
          origAmount: 0,
          fxRate: 1,
          baseAmount: 0,
          date,
          ref: item.reference,
          receipt,
          receiptFiles,
          emailMsgId: msgId,
          sourceSnippet: String(email.body || listed.snippet || '').replace(/\s+/g, ' ').slice(0, 240),
          importedFromEmail: true,
          importedWithoutAi: true,
          importedAt: new Date().toISOString()
        };
        if (receiptFiles.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();
        TAX_CENTER.businessExpenses.unshift(newExpense);
        imported++;
      } catch (error) {
        console.error('[importDirectGmailEmails]', error);
        failed.push(msgId);
      }
    }

    let saved = true;
    if (imported) {
      saved = (await saveTaxCenter()) !== false;
      if (saved) {
        renderTaxCenter();
        todo.filter(msgId => !failed.includes(msgId) && !shippoHeldMsgs.includes(msgId)).forEach(msgId => mail.archiveSelectedIds.delete(msgId));
      }
    }
    if (imported || failed.length || shippoHeld) renderDirectGmailEmailsList();
    if (imported && !saved) {
      showToast('Could not save archived emails — please try again', 'err');
    } else {
      const shippoNote = shippoHeld
        ? ` ${shippoHeld} Shippo receipt${shippoHeld === 1 ? ' did' : 's did'} not match an existing label — sync Shippo labels or extract and file as a separate charge.`
        : '';
      showToast(
        imported
          ? `Archived ${imported} email${imported === 1 ? '' : 's'} — add the amount when you review the expense.${failed.length ? ` ${failed.length} could not save a receipt file.` : ''}${shippoNote}`
          : (shippoHeld && !failed.length
            ? `No matching Shippo shipping label found for ${shippoHeld} receipt${shippoHeld === 1 ? '' : 's'} — sync Shippo labels or extract and file as a separate charge.`
            : `Could not save the receipt files locally or to cloud storage${shippoNote}`),
        imported ? (failed.length || shippoHeld ? 'warn' : 'ok') : (shippoHeld && !failed.length ? 'warn' : 'err')
      );
    }
  } finally {
    if (btn) _updateEmailExtractButtonLabel();
  }
}

export {
  GMAIL_RECEIPT_PRESETS, _emailBodyToReceiptFile, _selectedFileParts, _setEmailAttIncluded,
  _updateEmailExtractButtonLabel, applyDirectGmailPresetQuery, applyGmailPresetQuery, handleEmailImportPrimaryAction,
  importDirectGmailEmails, renderDirectGmailChips, renderDirectGmailEmailsList, renderEmailPreviewContent,
  renderGmailChips, renderGmailEmailsList, searchDirectGmailEmails, searchGmailEmails,
  toggleAllDirectGmailSelections, toggleAllGmailSelections, toggleDirectEmailPreview, toggleDirectGmailSelection,
  toggleEmailPreview, toggleEmailRowSelection,
};
