// One receipt that was found: its fields, its checks and the charge it was paid with.
import { bankSourceName } from '../lib/bank-match.js';
import { escapeHtml as esc } from '../lib/html.js';
import { emailDay, receiptDuplicate, receiptProblems, receiptReviewReasons, receiptWaitReason } from '../lib/receipt-finder.js';
import { craRecordGaps, sameOrderElsewhere, senderDomain, senderRule } from '../lib/receipt-signals.js';
import { moneyLinkHtml } from './money-links.js';
import { finder, LABELS, senderRules, statusOf } from './receipt-finder-state.js';

const shortDay = iso => {
  const day = iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`) : null;
  return day && Number.isFinite(day.getTime()) ? day.toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
};

export function money(amount, currency) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
  try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency: currency || 'CAD' }).format(amount); } catch { return `${currency || '?'} ${amount.toFixed(2)}`; }
}

// Everything the receipt's panel asks the publisher to check, in one list.
function checkList(draft, status, locked, source) {
  const items = [...receiptProblems(draft)];
  if (!locked && !draft.reviewed && status !== 'duplicate') items.push(...receiptReviewReasons(draft));
  if (draft.filledFromEmail?.length && !draft.reviewed && !locked) items.push(filledNote(draft.filledFromEmail));
  if (draft.error) items.push(draft.error);
  (source?.fileParts || []).forEach(file => { if (file.skipped) items.push(file.skipped); });
  // Held only because the reader was unsure: say so, or the panel would ask
  // for a check without saying what to check.
  if (!items.length && status === 'review' && !draft.reviewed) items.push('The reader wasn’t sure about this one. Compare the total, date and shop with the receipt.');
  return [...new Set(items)];
}

function bankLine(draft) {
  const hit = finder.bankMatches?.byDraft.get(draft.id);
  if (!hit) {
    return finder.bankMatches?.lines ? `<p class="rf-bank is-none"><span class="finder-dot is-off" aria-hidden="true"></span>No bank charge for this amount yet</p>` : '';
  }
  const where = bankSourceName(hit.line.source);
  return `<p class="rf-bank ${hit.sure ? 'is-sure' : 'is-maybe'}">${hit.sure
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"></path></svg>'
    : '<span class="finder-dot is-warn" aria-hidden="true"></span>'}
    <span>${hit.sure ? 'Paid' : 'Maybe paid'} ${esc(shortDay(hit.line.date))} on ${esc(where)}${hit.sure ? ', same amount' : ` (${esc(hit.why.toLowerCase())})`}</span>${hit.line.id ? ` ${moneyLinkHtml({ to: 'bank', id: hit.line.id }, 'Open the charge', 'rf-bank-link')}` : ''}</p>`;
}

export function shippoInfoFor(draft, source) {
  return finder.deps.shippoInfo?.(draft, source || finder.state.emails[`${draft?.account}:${draft?.messageId}`]) || null;
}

export function shippoNeedsChoice(draft, shippo) {
  return !!shippo && !['matched', 'already-attached', 'separate'].includes(shippo.status);
}

function shippoBlock(draft, shippo) {
  if (!shippo) return '';
  if (shippo.status === 'separate') {
    return `<div class="rf-shippo is-separate"><p>Marked as a separate Shippo charge — will file as its own expense.</p><div class="rf-shippo-actions"><button type="button" class="btn sm" data-shippo-unsplit>Match to a Shippo label instead</button></div></div>`;
  }
  if (shippo.status === 'matched') {
    const names = (shippo.expenses || []).map(e => e.label).join(', ');
    return `<div class="rf-shippo is-matched"><p>Matches Shippo shipping label (${esc(names)}) — filing keeps this email as proof without counting postage twice.</p><div class="rf-shippo-actions"><button type="button" class="btn sm" data-shippo-separate>It’s a separate Shippo charge</button></div></div>`;
  }
  if (shippo.status === 'already-attached') {
    return `<div class="rf-shippo is-matched"><p>Already attached to a Shippo shipping label in your books.</p><div class="rf-shippo-actions"><button type="button" class="btn sm" data-shippo-separate>It’s a separate Shippo charge</button></div></div>`;
  }
  const why = shippo.status === 'ambiguous'
    ? 'Could match more than one Shippo label from around this day. Pick which label it pays for, or file it as a separate charge.'
    : shippo.status === 'amount-mismatch'
      ? 'This amount does not match the Shippo label from around this day. Pick a label if it belongs to one, or file it as a separate charge.'
      : 'No matching Shippo shipping label was found yet. Sync Shippo labels, pick one below, or file it as a separate charge.';
  const selectedRef = (shippo.selectedRefs && shippo.selectedRefs[0]) || '';
  const picker = shippo.candidates?.length
    ? `<select data-shippo-target aria-label="Shippo label this receipt is for"><option value="">Choose a Shippo label…</option>${shippo.candidates.map(c => `<option value="${esc(c.ref)}"${c.ref === selectedRef ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}</select>`
    : '';
  const syncBtn = shippo.canSyncShippo && shippo.status === 'unmatched'
    ? '<button type="button" class="btn sm" data-shippo-sync>Sync Shippo labels</button>'
    : '';
  return `<div class="rf-shippo is-hold" role="note"><strong>Shippo receipt</strong><p>${why}</p><div class="rf-shippo-actions">${picker}${syncBtn}<button type="button" class="btn sm" data-shippo-separate>File as a separate Shippo charge</button></div></div>`;
}

export function renderDraft(draft, open) {
  const status = statusOf(draft), locked = ['imported', 'queued', 'ignored'].includes(status);
  const source = finder.state.emails[`${draft.account}:${draft.messageId}`];
  const shippo = shippoInfoFor(draft, source);
  const needsShippoPick = !locked && shippoNeedsChoice(draft, shippo);
  const field = (key, label, type = 'text', wide = false) => {
    const warn = !locked && ((key === 'supplierTaxNumber' && craRecordGaps(draft).some(gap => gap.review && /GST/.test(gap.text)))
      || (key === 'amount' && (draft.amount === null || draft.amount === 0)) || (key === 'vendor' && !draft.vendor?.trim()));
    return `<label class="${wide ? 'rf-wide' : ''}${type === 'number' ? ' rf-numfield' : ''}">${label}<input data-field="${key}" type="${type}" ${type === 'number' ? 'step="0.01" inputmode="decimal"' : ''} ${warn ? 'class="is-warn" aria-invalid="true"' : ''} value="${esc(String(draft[key] ?? ''))}" ${locked ? 'disabled' : ''}></label>`;
  };
  const checks = checkList(draft, status, locked, source);
  const why = receiptWaitReason(draft, status);
  const domain = senderDomain(draft.from);
  const canNever = domain && senderRule(draft.from, senderRules()) !== 'never';
  const files = (source?.fileParts || []).filter(file => file.base64);
  const total = money(draft.amount, draft.currency);
  const fileable = !locked && status !== 'duplicate' && !receiptProblems(draft).length && !needsShippoPick;
  const vendor = draft.vendor || 'Shop needs a name';
  return `<details class="finder-draft is-${status}" name="rf-receipt" data-draft="${esc(draft.id)}" ${open ? 'open' : ''}>
    <summary class="rf-row"><span class="rf-ini" aria-hidden="true">${esc((draft.vendor || '?').trim().charAt(0).toUpperCase() || '?')}</span>
      <span class="finder-vendor">${esc(vendor)}<small>${esc(draft.reference || draft.description || 'Receipt details')}${draft.attachments?.length ? `<span class="finder-att" title="Attachments kept with this receipt"> · ${draft.attachments.length} file${draft.attachments.length === 1 ? '' : 's'}</span>` : ''}</small></span>
      <span class="finder-date">${esc(shortDay(draft.date) || 'No date')}</span>
      <span class="finder-money">${esc(total)}</span>
      <span class="rf-why"><span class="pill ${why.tone}" title="${esc(why.text)}">${esc(why.text)}</span>${status !== 'review' && status !== 'duplicate' ? '' : `<span class="sr-only">${LABELS[status]}</span>`}</span>
      ${!locked ? '<button type="button" class="btn sm sys-target finder-draft-x" data-dismiss title="Not a receipt — dismiss it" aria-label="Dismiss this receipt">✕</button>' : '<span></span>'}</summary>
    <div class="finder-review" popover="manual">
      <div class="rf-detail-head">
        <button type="button" class="rf-back" data-rf-close aria-label="Back to receipts"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg></button>
        <div class="rf-detail-title"><h4>${esc(vendor)}</h4><p>${esc([shortDay(draft.date), draft.reference, LABELS[status]].filter(Boolean).join(' · '))}</p></div>
        <strong class="rf-detail-total">${esc(total)}</strong>
      </div>
      <div class="rf-detail-body">
        <div class="rf-doc">
          <span class="rf-doc-thumb" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><path d="M14 3v6h6"></path></svg></span>
          <span class="rf-doc-text"><strong>${esc(files[0]?.name || draft.attachments?.[0]?.name || 'The email itself')}</strong><span>${esc([draft.receiptLink ? 'From the receipt link' : source?.subject ? 'From the email' : '', shortDay(source?.date ? emailDay(source.date) : '')].filter(Boolean).join(' · ') || draft.account)}</span></span>
          <span class="rf-doc-actions">${files.map(file => `<button type="button" class="btn sm" data-download="${(source.fileParts || []).indexOf(file)}">Download${files.length > 1 ? ` ${esc(file.name)}` : ''}</button>`).join('')}
            <a class="btn sm" href="https://mail.google.com/mail/u/?authuser=${encodeURIComponent(draft.account)}#all/${encodeURIComponent(draft.messageId)}" target="_blank" rel="noopener noreferrer">Open in Gmail</a></span>
        </div>
        ${checks.length ? `<div class="rf-check finder-reasons" role="note"><strong>Check ${checks.length === 1 ? '1 thing' : `${checks.length} things`}</strong><ul>${checks.map(text => `<li>${esc(text)}</li>`).join('')}</ul></div>` : ''}
        ${!locked ? shippoBlock(draft, shippo) : ''}
        ${status === 'duplicate' ? duplicateNote(draft) : ''}
        <div class="finder-edit-grid rf-fields">${field('vendor', 'Shop or supplier', 'text', true)}
          ${field('supplierTaxNumber', 'Seller’s GST/HST number', 'text', true)}
          ${field('amount', 'Total', 'number')}${field('currency', 'Currency')}
          ${field('subtotal', 'Subtotal', 'number')}${field('tax', 'Tax', 'number')}
          ${field('date', 'Invoice date', 'date')}
          <label>Category<select data-field="category" ${locked ? 'disabled' : ''}>${finder.deps.categories.map(category => `<option ${category === draft.category ? 'selected' : ''}>${esc(category)}</option>`).join('')}</select></label>
          ${field('reference', 'Invoice or receipt number')}${field('shipping', 'Shipping', 'number')}
          ${field('description', 'What was bought', 'text', true)}
          ${field('dueDate', 'Due date', 'date')}
          <label>Payment<select data-field="paymentStatus" ${locked ? 'disabled' : ''}>${['unknown', 'paid', 'unpaid', 'refunded'].map(value => `<option ${value === draft.paymentStatus ? 'selected' : ''}>${value}</option>`).join('')}</select></label></div>
        ${bankLine(draft)}
        ${craReminders(draft)}
        <details class="rf-more"><summary>Line items (${draft.lineItems.length})</summary>
          <div class="finder-items">${draft.lineItems.map((item, index) => `<div class="finder-item" data-line="${index}">
            <label>Description<input data-line-field="description" value="${esc(item.description)}" ${locked ? 'disabled' : ''}></label>
            ${[['quantity', 'Quantity'], ['unitPrice', 'Unit price'], ['amount', 'Line total']].map(([key, label]) => `<label>${label}<input type="number" step="any" inputmode="decimal" data-line-field="${key}" value="${esc(String(item[key] ?? ''))}" ${locked ? 'disabled' : ''}></label>`).join('')}
            ${!locked ? '<button type="button" class="btn sm" data-remove-line>Remove line</button>' : ''}</div>`).join('')}</div>
          ${!locked ? '<button type="button" class="btn sm" data-add-line>Add line item</button>' : ''}</details>
        <details class="rf-more"><summary>Original email</summary><p class="rf-muted">${esc(source?.from || draft.account)} · ${esc(source?.subject || '')}</p>
          <pre class="finder-email">${esc(source?.body || draft.sourceSnippet || 'Email not saved')}</pre></details>
        ${draft.taxLines?.length ? `<p class="finder-note">Tax charged: ${esc(draft.taxLines.map(line => `${line.name || 'Tax'}${line.rate != null ? ` ${line.rate}%` : ''} ${line.amount != null ? line.amount.toFixed(2) : '?'}`).join(' · '))}</p>` : ''}
        ${draft.history?.length ? `<p class="finder-note">Changed by you: ${esc([...new Set(draft.history.map(h => FIELD_WORDS[h.field] || h.field))].join(', '))}</p>` : ''}
        <div class="finder-toolbar rf-meta">
          ${!locked ? `<label class="finder-select"><input type="checkbox" data-reviewed ${draft.reviewed ? 'checked' : ''}> I checked it against the receipt</label>` : ''}
          <label class="finder-select"><input type="checkbox" data-select ${draft.selected ? 'checked' : ''} ${status !== 'ready' || needsShippoPick ? 'disabled' : ''}> Include in “File selected”</label>
          <span class="finder-meta">Read with ${Math.round(draft.confidence * 100)}% confidence · ${esc(draft.paymentStatus)} · ${esc(draft.documentType)}</span>
        </div>
      </div>
      ${!locked ? `<div class="rf-detail-foot">
        <button type="button" class="btn" data-dismiss>Not a receipt</button>
        ${canNever ? `<button type="button" class="btn quiet rf-never" data-never="${esc(domain)}" title="Never read emails from ${esc(domain)}">Never read this shop</button>` : ''}
        <button type="button" class="btn gold rf-file" data-file-one ${fileable && !finder.busy ? '' : 'disabled'} title="${fileable ? 'File this receipt as an expense' : needsShippoPick ? 'Choose a Shippo label or File as a separate Shippo charge first' : 'Fix what is listed above first'}">Looks right, file it</button>
      </div>` : status === 'queued' && draft.error ? `<div class="rf-detail-foot">
        <button type="button" class="btn" data-unqueue>Edit again</button>
        ${shippo && shippo.status !== 'separate' ? '<button type="button" class="btn" data-shippo-separate-retry>File as a separate Shippo charge</button>' : ''}
        <button type="button" class="btn gold" data-action="retry" ${finder.busy || finder.flushing ? 'disabled' : ''}>Try filing again</button>
      </div>` : status === 'ignored' ? `<div class="rf-detail-foot"><button type="button" class="btn" data-restore>Restore receipt</button>
        ${canNever ? `<button type="button" class="btn" data-never="${esc(domain)}">Never read emails from ${esc(domain)}</button>` : ''}</div>` : ''}
    </div></details>`;
}

const FIELD_WORDS = { vendor: 'vendor', reference: 'invoice number', description: 'description', date: 'date', dueDate: 'due date',
  currency: 'currency', amount: 'total', subtotal: 'subtotal', tax: 'tax', shipping: 'shipping', category: 'category',
  paymentStatus: 'payment status', supplierTaxNumber: 'GST/HST number', lineItems: 'line items' };

function duplicateNote(draft) {
  const other = sameOrderElsewhere(draft, finder.state.drafts);
  const why = other
    ? `Same order number as the receipt from ${esc(other.vendor || 'this store')}${other.date ? ` dated ${esc(other.date)}` : ''} in another email. Only one is filed.`
    : 'Matches a saved expense. This receipt will not be imported again.';
  // The saved expense has no email of its own: offer to join this one to it,
  // so the ledger row opens the email and the receipt leaves this list.
  const saved = other ? null : receiptDuplicate(draft, finder.deps.expenses());
  const canJoin = !!(saved && !saved.emailMsgId && draft.messageId && finder.deps.linkEmail);
  const join = canJoin
    ? `<button type="button" class="btn sm gold" data-join-email="${esc(String(saved.id))}">Add this email to that expense</button>`
    : '';
  const open = saved ? moneyLinkHtml({ to: 'ledger', src: 'businessExpense', id: String(saved.id) }, 'See that expense') : '';
  return `<div class="finder-warning finder-dup"><p>${why}${open ? ` ${open}` : ''}</p><div class="finder-dup-actions">${join}<button type="button" class="btn sm" data-not-duplicate>It’s a different purchase</button></div></div>`;
}

function craReminders(draft) {
  const notes = craRecordGaps(draft).filter(gap => !gap.review);
  return notes.length ? `<p class="finder-note">${esc(notes.map(gap => gap.text).join(' '))}</p>` : '';
}

function filledNote(fields) {
  const names = fields.map(field => ({ vendor: 'vendor', date: 'invoice date' }[field] || field));
  return `The AI couldn’t find the ${names.join(' or ')}, so ${names.length === 1 ? 'it was' : 'they were'} taken from the email’s ${fields.map(field => field === 'date' ? 'send date' : 'sender').join(' and ')}.`;
}
