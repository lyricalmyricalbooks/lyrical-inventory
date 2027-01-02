// The list of receipts to check before they are filed: its fields and its ticks.
import { screens } from '../core/screens.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { isShippoInvoiceReceipt } from '../lib/carriers/shippo-invoices.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { PICKER_CURRENCIES } from '../lib/money.js';
import { needsReceiptAmount } from '../lib/receipt-drafts.js';
import { describeDestination } from '../lib/receipt-naming.js';
import { subscriptionMatchLine } from '../lib/subscription-receipts.js';
import { showToast } from '../lib/toast.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { mail } from './email-receipt-state.js';
import { normalizeReceiptDate } from './receipt-ai.js';
import { _buildDuplicateExpenseIndex, _isLikelyDuplicateExpense } from './receipt-duplicates.js';
import { _shippoMatchForReview, _shippoPickHtml, _subscriptionMatch, _subscriptionPickHtml } from './receipt-review.js';
import { writePersistedEmailReceiptDrafts } from './receipt-waiting.js';

// ── Paste or upload panel ─────────────────────────────────────────────
// Files live on the hidden file input so the extraction path keeps reading
// them from one place. Dropping or pasting ADDS to what is already there —
// replacing it silently lost the first batch when a second file was dropped —
// and each file can be taken back out again from its chip.
export function _setEmailReceiptFiles(files) {
  const input = $('email-receipt-files');
  if (!input || typeof DataTransfer === 'undefined') return;
  const seen = new Set();
  const transfer = new DataTransfer();
  for (const file of files) {
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transfer.items.add(file);
  }
  input.files = transfer.files;
  _renderEmailReceiptFiles();
}

export function _renderEmailReceiptFiles() {
  const input = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  if (!input || !list) return;
  const files = Array.from(input.files || []);
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const icon = file => /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? '📄' : /^image\//.test(file.type) ? '🖼️' : '✉️';
  draw(list, files.map((file, index) => `<li class="email-file-chip">
      <span class="email-file-chip-icon" aria-hidden="true">${icon(file)}</span>
      <span class="email-file-chip-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
      <span class="email-file-chip-size">${size(file.size)}</span>
      <button type="button" class="email-file-chip-x" data-remove-file="${index}" aria-label="Remove ${escapeHtml(file.name)}">✕</button>
    </li>`).join(''));
  screens._updateEmailExtractButtonLabel();
}

export function _renderEmailPasteMeta() {
  const source = $('email-receipt-source');
  const count = $('email-receipt-source-count');
  const clear = $('email-receipt-source-clear');
  const text = source?.value || '';
  if (clear) clear.hidden = !text;
  if (count) count.textContent = text.trim() ? `${text.trim().length.toLocaleString()} characters pasted` : '';
}

/** What the app noticed about a draft, in one line each: [words, tone]. */
function draftNotes(r, { dup, sub, shippo }) {
  const notes = [];
  if (dup) notes.push(['Looks like a cost you already have', 'warn']);
  if (sub) notes.push([sub.text, sub.tone === 'warn' ? 'warn' : '']);
  else if (shippo) notes.push({
    matched: [`Goes with the Shippo label for ${(shippo.expenses || []).map(e => e.label).join(', ')}`, ''],
    'already-attached': ['Already kept with its Shippo label', ''],
    separate: ['A Shippo charge of its own, filed by itself', ''],
  }[shippo.status] || ['No Shippo label fits. Pick one, or say it stands alone.', 'warn']);
  if (r._attachError) notes.push([r._attachError, 'bad']);
  if (r.amountUnknown) notes.push(['The amount wasn’t clear. Type it in before filing.', 'warn']);
  if ((r.confidence ?? 1) < 0.5) notes.push(['Hard to read, so check each part', 'warn']);
  return notes;
}

/** Where the draft came from, folded away. */
function draftSource(r) {
  const files = r.selectedAtts || [];
  const links = (Array.isArray(r.receiptUrls) && r.receiptUrls.length ? r.receiptUrls : [r.receipt]).filter(url => /^https?:/i.test(String(url || '')));
  if (!(r.sourceSnippet || r.emailSubject || r.emailFrom || r.emailDate || files.length || r.receiptUrls?.length || r.receipt)) return '';
  const line = (name, text) => (text ? `<div><strong>${name}:</strong> ${escapeHtml(text)}</div>` : '');
  return `<details class="email-receipt-source"><summary>See the email</summary>${line('Subject', r.emailSubject)}${line('From', r.emailFrom)}${line('Email date', r.emailDate)}${line('Receipt text', r.sourceSnippet)}${files.map(att => line('Attachment', att.name || 'Receipt file')).join('')}${links.map((url, n) => `<div><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open the receipt${n ? ` ${n + 1}` : ''}</a></div>`).join('')}</details>`;
}

/** One receipt to check: what it is, when, for what and how much, each open to change. */
function draftCard(r, i, { dup, sub, shippo, catOptionsHtml, curOptionsHtml }) {
  const esc = escapeHtml, at = `data-erd-i="${i}"`;
  const files = r.selectedAtts?.length || 0;
  const goesTo = (r.msgId || !r._inboxId) ? `Kept as ${files ? `${files === 1 ? 'a file' : `${files} files`} and the email` : r.msgId ? 'the email' : 'a copy'} in ${describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' })}` : '';
  return `<li class="mp-tile erd-card${dup ? ' is-dup' : ''}" data-erd-row="${i}">
      <input type="checkbox" data-erd-include="${i}" aria-label="File the receipt from ${esc(r.vendor || 'this shop')}" ${r.include !== false ? 'checked' : ''}>
      <div class="erd-what"><input type="text" data-erd-field="vendor" ${at} value="${esc(r.vendor)}" placeholder="Shop" aria-label="Shop">
        <input type="text" data-erd-field="description" ${at} value="${esc(r.description)}" placeholder="What it was for" aria-label="What it was for"></div>
      <div class="erd-sum"><input type="number" step="0.01" data-erd-field="amount" ${at} value="${r.amountUnknown ? '' : Number(r.amount).toFixed(2)}" placeholder="${r.amountUnknown ? 'How much?' : ''}" aria-label="Amount"${r.amountUnknown ? ' aria-invalid="true"' : ''}><select data-erd-field="currency" ${at} aria-label="Currency">${curOptionsHtml}</select></div>
      <div class="erd-more"><input type="date" data-erd-field="date" ${at} value="${esc(r.date)}" aria-label="Date"><select data-erd-field="category" ${at} aria-label="Kind of cost">${catOptionsHtml}</select><input type="text" data-erd-field="reference" ${at} value="${esc(r.reference)}" placeholder="Receipt number" aria-label="Receipt number"></div>
      <div class="erd-says">${draftNotes(r, { dup, sub, shippo }).map(([text, tone]) => `<p class="${tone ? `is-${tone}` : ''}">${esc(text)}</p>`).join('')}${_subscriptionPickHtml(r, i)}${!sub ? _shippoPickHtml(r, i) : ''}${goesTo ? `<p>${esc(goesTo)}</p>` : ''}${draftSource(r)}</div>
      ${(r._fromSweep || r._inboxId) ? `<button class="mp-link erd-drop" type="button" ${on.click('dismissEmailReceiptDraft', i)} aria-label="Discard the receipt from ${esc(r.vendor || 'this shop')}">Discard</button>` : ''}
    </li>`;
}

export function renderEmailReceiptDrafts(receipts) {
  const wrap = $('email-receipt-results');
  const bulkCatBar = $('email-bulk-category-bar');
  if (typeof screens._updateReviewTabBadge === 'function') screens._updateReviewTabBadge(Array.isArray(receipts) ? receipts.length : 0);
  if (!wrap) return;
  if (!Array.isArray(receipts) || !receipts.length) {
    wrap.innerHTML = '<div class="mp-tile mp-empty"><h3>No receipts to check</h3><p>The ones found in your email wait here for your yes.</p></div>';
    if (bulkCatBar) bulkCatBar.style.display = 'none';
    return;
  }
  if (bulkCatBar) bulkCatBar.style.display = 'flex';
  const esc = escapeHtml;
  // The two option lists are identical on every row — build each once and set
  // the chosen value on the element afterwards, instead of re-serialising 28
  // <option>s per draft. Twelve drafts used to mean 336 option strings.
  const catOptionsHtml = EXPENSE_CATEGORIES.map(c => `<option>${esc(c)}</option>`).join('');
  const curOptionsHtml = PICKER_CURRENCIES.map(c => `<option>${esc(c)}</option>`).join('');

  // One index over the ledger for the whole render. Duplicate state used to be
  // recomputed by a full scan of every expense, twice per draft — once for the
  // header count and once for the row.
  const dupIndex = _buildDuplicateExpenseIndex();
  const subByRow = receipts.map(r => subscriptionMatchLine(_subscriptionMatch(r)));
  const shippoByRow = receipts.map((r, i) => {
    if (subByRow[i]) return null;
    if (r?.shippoMode === 'separate' && isShippoInvoiceReceipt(r, mail.contents[r.msgId || r.messageId])) {
      return { status: 'separate', expenses: [] };
    }
    return _shippoMatchForReview(r);
  });
  // A receipt kept with its subscription charge or Shippo label is not a duplicate to untick:
  // filing it adds nothing, so it isn't counted or flagged as one.
  const dupByRow = receipts.map((r, i) => !subByRow[i] && (!shippoByRow[i] || shippoByRow[i].status === 'separate') && _isLikelyDuplicateExpense(r, dupIndex));
  const dupCount = dupByRow.filter(Boolean).length;

  wrap.innerHTML = `
    <div class="erd-head">
      <p><b>${receipts.length === 1 ? 'One receipt' : `${receipts.length} receipts`} to check.</b>${dupCount ? ` <span class="is-warn">${dupCount === 1 ? 'One looks' : `${dupCount} look`} like a cost you already have.</span>` : ''}</p>
      <div class="erd-picks">
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', true)}>Select all</button>
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', false)}>Select none</button>
        ${dupCount ? `<button class="btn sm" type="button" ${on.click('deselectDuplicateEmailDrafts')}>Untick the ones you have</button>` : ''}
      </div>
    </div>
    <ul class="erd-list">${receipts.map((r, i) => draftCard(r, i, { dup: dupByRow[i], sub: subByRow[i], shippo: shippoByRow[i], catOptionsHtml, curOptionsHtml })).join('')}</ul>
    <div class="erd-foot"><p>Another currency is changed to dollars at that day’s rate.</p><button class="btn gold" type="button" ${on.click('importEmailReceiptDrafts')}>File selected receipts</button></div>
  `;

  // Selects carry the shared option markup, so their current value is applied
  // here rather than baked into the string.
  wrap.querySelectorAll('select[data-erd-field="category"], select[data-erd-field="currency"]').forEach(sel => {
    const i = Number(sel.getAttribute('data-erd-i'));
    const r = receipts[i];
    if (!r) return;
    sel.value = sel.getAttribute('data-erd-field') === 'category' ? r.category : r.currency;
    // An unrecognised value leaves selectedIndex at -1, which paints an empty
    // control; fall back to the first option, as the old markup did.
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  });

  // One delegated listener for the whole table instead of two per field. A
  // twelve-draft table was wiring up ~84 listeners on every re-render. Guarded
  // because `wrap` itself survives the innerHTML replacement — an unguarded
  // addEventListener here would stack a fresh copy on every render.
  if (wrap.dataset.erdWired === '1') return;
  wrap.dataset.erdWired = '1';
  watchDraftFields(wrap);
}

/** Keeps each draft in step with what is typed. */
function watchDraftFields(wrap) {
  wrap.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el || !el.getAttribute) return;
    const includeAttr = el.getAttribute('data-erd-include');
    if (includeAttr !== null) {
      const i = Number(includeAttr);
      if (mail.drafts[i]) mail.drafts[i].include = !!el.checked;
      writePersistedEmailReceiptDrafts(mail.drafts);
      return;
    }
    const f = el.getAttribute('data-erd-field');
    if (!f) return;
    const i = Number(el.getAttribute('data-erd-i'));
    if (!mail.drafts[i]) return;
    let v = el.value;
    if (f === 'subscriptionPick') {
      // Stored as the same answers the Review inbox stores, then redrawn: the
      // row's note and choices depend on them.
      const d = mail.drafts[i];
      delete d._attachError;
      d.notSubscription = v === 'separate';
      const [, subId, answer] = /^sub:(.+):(keep|receipt)$/.exec(v) || [];
      if (subId) { d.subscriptionId = subId; d.subscriptionAmount = answer; }
      else delete d.subscriptionAmount;
      writePersistedEmailReceiptDrafts(mail.drafts);
      renderEmailReceiptDrafts(mail.drafts);
      return;
    }
    if (f === 'shippoPick') {
      const d = mail.drafts[i];
      delete d._attachError;
      if (v === 'separate') {
        d.shippoMode = 'separate';
        delete d.shippoTargetRefs;
      } else if (v && v.startsWith('ref:')) {
        d.shippoMode = 'attach';
        d.shippoTargetRefs = [v.slice(4)];
      } else if (v !== 'manual-multi') {
        delete d.shippoMode;
        delete d.shippoTargetRefs;
      }
      writePersistedEmailReceiptDrafts(mail.drafts);
      renderEmailReceiptDrafts(mail.drafts);
      return;
    }
    delete mail.drafts[i]._attachError;
    if (f === 'amount') v = Number(v) || 0;
    if (f === 'currency') v = String(v).toUpperCase();
    if (f === 'date') v = normalizeReceiptDate(v) || v;
    mail.drafts[i][f] = v;
    if (f === 'amount') {
      // A hand-typed figure resolves the flag the same way a confident Gemini
      // read would have — re-derived from the live value rather than just
      // cleared, so blanking the field back out puts the warning back too.
      mail.drafts[i].amountUnknown = needsReceiptAmount(mail.drafts[i]);
    }
    writePersistedEmailReceiptDrafts(mail.drafts);
  });
}

export function toggleAllEmailDrafts(on) {
  mail.drafts.forEach(d => { d.include = !!on; });
  writePersistedEmailReceiptDrafts(mail.drafts);
  document.querySelectorAll('[data-erd-include]').forEach(cb => { cb.checked = !!on; });
}

// The one bulk action a re-import overlap actually calls for: untick every
// row that already matches an existing expense, in one click instead of
// hunting each ⚠ row individually.
export function deselectDuplicateEmailDrafts() {
  let n = 0;
  const dupIndex = _buildDuplicateExpenseIndex();
  mail.drafts.forEach((d, i) => {
    if (!_subscriptionMatch(d) && !_shippoMatchForReview(d) && _isLikelyDuplicateExpense(d, dupIndex)) {
      d.include = false;
      n++;
      const cb = document.querySelector(`[data-erd-include="${i}"]`);
      if (cb) cb.checked = false;
    }
  });
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (n) showToast(`Deselected ${n} duplicate${n > 1 ? 's' : ''}`);
}

// Repurposes the (previously dead — every draft's category was already
// guaranteed valid, so its "fallback" branch was unreachable) category
// dropdown into a bulk-apply: fixing 10 miscategorised rows was previously
// 10 separate dropdown interactions.
export function applyBulkCategoryToEmailDrafts() {
  const cat = $('email-receipt-default-cat')?.value;
  if (!cat) return;
  let n = 0;
  mail.drafts.forEach((d, i) => {
    if (d.include === false) return;
    d.category = cat;
    n++;
    const sel = document.querySelector(`[data-erd-field="category"][data-erd-i="${i}"]`);
    if (sel) sel.value = cat;
  });
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (n) showToast(`Set category on ${n} selected draft${n > 1 ? 's' : ''}`);
  else showToast('No drafts selected', 'warn');
}
