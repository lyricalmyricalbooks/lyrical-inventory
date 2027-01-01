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

export function renderEmailReceiptDrafts(receipts) {
  const wrap = $('email-receipt-results');
  const bulkCatBar = $('email-bulk-category-bar');
  if (typeof screens._updateReviewTabBadge === 'function') screens._updateReviewTabBadge(Array.isArray(receipts) ? receipts.length : 0);
  if (!wrap) return;
  if (!Array.isArray(receipts) || !receipts.length) {
    wrap.innerHTML = '<div class="empty-state" style="padding:14px;font-size:13px;color:var(--os-muted);">No receipts waiting for review.</div>';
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
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
      <div style="font-size:13px;color:var(--os-second);">${receipts.length} draft${receipts.length > 1 ? 's' : ''} extracted${dupCount ? ` · <span style="color:var(--os-text-warn);font-weight:600;">${dupCount} possible duplicate${dupCount > 1 ? 's' : ''}</span>` : ''}. Edit any field, deselect rows you don't want.</div>
      <div style="display:flex;gap:6px;">
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', true)}>Select all</button>
        <button class="btn sm" type="button" ${on.click('toggleAllEmailDrafts', false)}>Select none</button>
        ${dupCount ? `<button class="btn sm" type="button" ${on.click('deselectDuplicateEmailDrafts')}>Deselect duplicates</button>` : ''}
      </div>
    </div>
    <div class="tbl-wrap erd-table-wrap">
      <table class="tbl erd-table">
        <thead><tr>
          <th></th><th>Date</th><th>Vendor / Description</th><th>Category</th><th>Ref</th>
          <th class="r" style="min-width:130px;">Amount</th><th></th>
        </tr></thead>
        <tbody>
        ${receipts.map((r, i) => {
    const dup = dupByRow[i];
    const shippo = shippoByRow[i];
    const lowConf = (r.confidence ?? 1) < 0.5;
    return `<tr data-erd-row="${i}" style="${dup ? 'background:rgba(220,170,40,.06);' : ''}">
            <td><input type="checkbox" data-erd-include="${i}" ${r.include !== false ? 'checked' : ''}></td>
            <td><input type="date" data-erd-field="date" data-erd-i="${i}" value="${esc(r.date)}" style="font-size:13px;font-family:var(--os-font);font-feature-settings:'tnum' 1;"></td>
            <td>
              <input type="text" data-erd-field="vendor" data-erd-i="${i}" value="${esc(r.vendor)}" placeholder="Vendor" style="font-size:13px;width:100%;margin-bottom:2px;">
              <input type="text" data-erd-field="description" data-erd-i="${i}" value="${esc(r.description)}" placeholder="Description" style="font-size:12.5px;width:100%;color:var(--os-second);">
              ${dup ? `<div style="font-size:12.5px;color:var(--os-text-warn);margin-top:2px;font-weight:600;">⚠ matches an existing expense</div>` : ''}
              ${subByRow[i] ? `<div style="font-size:12.5px;color:var(${subByRow[i].tone === 'warn' ? '--amber' : '--blue'});margin-top:2px;font-weight:600;">🔁 ${esc(subByRow[i].text)}</div>` : ''}
              ${_subscriptionPickHtml(r, i)}
              ${!subByRow[i] && shippo ? `<div style="font-size:12.5px;color:var(${shippo.status === 'matched' || shippo.status === 'already-attached' || shippo.status === 'separate' ? '--blue' : '--amber'});margin-top:2px;font-weight:600;">${shippo.status === 'matched' ? `📦 Matches Shippo label (${esc(shippo.expenses.map(e => e.label).join(', '))})` : shippo.status === 'already-attached' ? '📦 Already kept on Shippo label' : shippo.status === 'separate' ? '📦 Marked as a separate Shippo charge — will file on its own' : '⚠ Shippo label not matched — pick a label or mark separate'}</div>` : ''}
              ${!subByRow[i] ? _shippoPickHtml(r, i) : ''}
              ${r._attachError ? `<div style="font-size:12.5px;color:var(--os-text-bad);margin-top:2px;font-weight:600;">⚠ ${esc(r._attachError)}</div>` : ''}
              ${r.amountUnknown ? `<div style="font-size:12.5px;color:var(--os-text-warn);margin-top:2px;font-weight:600;">⚠ no confident amount — check before importing</div>` : ''}
              ${lowConf ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">low confidence (${(r.confidence * 100 | 0)}%)</div>` : ''}
              ${r.msgId
        ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">${(r.selectedAtts && r.selectedAtts.length) ? `📎 ${r.selectedAtts.length} file${r.selectedAtts.length > 1 ? 's' : ''} + email` : `📄 email`} → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>`
        : (!r._inboxId ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">📄 receipt copy → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>` : '')}
              ${(r.sourceSnippet || r.emailSubject || r.emailFrom || r.emailDate || r.selectedAtts?.length || r.receiptUrls?.length || r.receipt)
        ? `<details class="email-receipt-source"><summary>View source details</summary>
                    ${r.emailSubject ? `<div><strong>Subject:</strong> ${esc(r.emailSubject)}</div>` : ''}
                    ${r.emailFrom ? `<div><strong>From:</strong> ${esc(r.emailFrom)}</div>` : ''}
                    ${r.emailDate ? `<div><strong>Email date:</strong> ${esc(r.emailDate)}</div>` : ''}
                    ${r.sourceSnippet ? `<div><strong>Receipt text:</strong> ${esc(r.sourceSnippet)}</div>` : ''}
                    ${(r.selectedAtts || []).map(att => `<div><strong>Attachment:</strong> ${esc(att.name || 'Receipt file')}</div>`).join('')}
                    ${(Array.isArray(r.receiptUrls) && r.receiptUrls.length ? r.receiptUrls : [r.receipt]).filter(url => /^https?:/i.test(String(url || ''))).map((url, fileIndex) => `<div><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open original receipt${fileIndex ? ` ${fileIndex + 1}` : ''}</a></div>`).join('')}
                  </details>` : ''}
            </td>
            <td><select data-erd-field="category" data-erd-i="${i}" style="font-size:13px;">${catOptionsHtml}</select></td>
            <td><input type="text" data-erd-field="reference" data-erd-i="${i}" value="${esc(r.reference)}" placeholder="—" style="font-size:13px;"></td>
            <td class="r">
              <div style="display:flex;gap:4px;align-items:center;justify-content:flex-end;">
                <select data-erd-field="currency" data-erd-i="${i}" style="font-size:13px;font-family:var(--os-font);">${curOptionsHtml}</select>
                <input type="number" step="0.01" data-erd-field="amount" data-erd-i="${i}" value="${r.amountUnknown ? '' : Number(r.amount).toFixed(2)}" placeholder="${r.amountUnknown ? 'amount?' : ''}" style="font-size:13px;text-align:right;font-family:var(--os-font);font-feature-settings:'tnum' 1;${r.amountUnknown ? 'border-color:var(--os-text-warn);' : ''}">
              </div>
            </td>
            <td>
              ${(r._fromSweep || r._inboxId) ? `<button class="btn sm" type="button" title="Discard this receipt" aria-label="Discard this receipt" ${on.click('dismissEmailReceiptDraft', i)}>Discard</button>` : ''}
            </td>
          </tr>`;
  }).join('')}
        </tbody>
      </table>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center;justify-content:flex-end;">
      <span style="font-size:12.5px;color:var(--os-muted);font-family:var(--os-font);">FX rates auto-fetched at import</span>
      <button class="btn gold" type="button" ${on.click('importEmailReceiptDrafts')}>File selected receipts</button>
    </div>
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
