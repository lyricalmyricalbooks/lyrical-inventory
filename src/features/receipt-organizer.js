/** Loose scans in the receipt folder: reading them and filing each one with its expense. */
import { TAX_CATEGORIES, TC_CATEGORIES } from './tax-entries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { toCsv } from '../lib/csv.js';
import { planFile } from '../lib/receipt-match.js';
import { uniqueFileName } from '../lib/receipt-storage.js';
import { receiptFileName, receiptFolderPath } from '../lib/receipt-naming.js';
import { now, on } from '../lib/actions.js';
import {
  _callAiForReceipts, _prepareReceiptUpload, RECEIPT_SCAN_SCHEMA, _buildReceiptScanPrompt, _parseReceiptJson,
} from './receipt-ai.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { cloudReceiptOwners } from './receipt-files.js';
import { noneHtml } from '../lib/parts.js';

// ── RECEIPT ORGANIZER
// A one-time tidy-up for a folder that already exists: fifty-odd PDFs named by
// whatever produced them, sitting flat in "General receipts".
//
// Non-destructive by construction. Files are *copied* into a new destination
// folder, and the originals are never renamed, moved or deleted. These are tax
// records — the cost of a wrong guess is losing a deduction, so nothing here
// touches the only copy, and nothing is written until the owner has seen the
// plan and pressed the button.

let _organizerFiles = [];   // { handle, name, size }
let _organizerPlans = [];   // planFile() output, one per file, editable
let _organizerSource = null;
let _organizerDest = null;

/** Every file in a directory tree, depth-limited so a stray huge folder can't hang. */
async function listFilesRecursive(dirHandle, prefix = '', depth = 0) {
  const out = [];
  if (depth > 3) return out;
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      // Only things that can plausibly be a receipt.
      if (!/\.(pdf|jpe?g|png|webp|heic|heif|gif)$/i.test(entry.name)) continue;
      out.push({ handle: entry, name: entry.name, path: prefix ? `${prefix}/${entry.name}` : entry.name });
    } else if (entry.kind === 'directory') {
      out.push(...await listFilesRecursive(entry, prefix ? `${prefix}/${entry.name}` : entry.name, depth + 1));
    }
  }
  return out;
}

/** Every expense the organizer can match against, across the Tax Centre and books. */
function organizerCandidateExpenses() {
  return cloudReceiptOwners().map(o => ({
    ...o.exp,
    _book: o.scope === 'book' ? o.subfolder : '',
  }));
}

async function openReceiptOrganizer() {
  if (!('showDirectoryPicker' in window)) {
    showToast('⚠ Tidying a folder needs Chrome or Edge on a computer', 'warn', 5000);
    return;
  }
  _organizerFiles = [];
  _organizerPlans = [];
  _organizerSource = null;
  _organizerDest = null;
  const body = $('organizer-body');
  if (body) draw(body, noneHtml({ title: 'Choose the folder your receipts are in', line: 'Nothing is changed until you say so.' }));
  const status = $('organizer-status');
  if (status) status.textContent = '';
  const runBtn = $('organizer-run-btn');
  if (runBtn) runBtn.style.display = 'none';
  openM('receipt-organizer');
}

function closeReceiptOrganizer() { closeM('receipt-organizer'); }

/** Pick the messy folder and build the plan. */
async function chooseOrganizerSource() {
  try {
    _organizerSource = await window.showDirectoryPicker({ mode: 'read' });
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not open that folder', 'err');
    return;
  }

  const status = $('organizer-status');
  if (status) status.textContent = 'Reading the folder…';

  _organizerFiles = await listFilesRecursive(_organizerSource);
  if (!_organizerFiles.length) {
    if (status) status.textContent = '';
    showToast('No receipt files found in that folder', 'warn');
    return;
  }

  const expenses = organizerCandidateExpenses();
  _organizerPlans = _organizerFiles.map(f => ({
    ...planFile({ name: f.name }, expenses, TAX_CATEGORIES),
    source: f,
  }));

  renderOrganizerTable();
  if (status) {
    const needing = _organizerPlans.filter(p => p.needsOcr).length;
    status.textContent = `${_organizerFiles.length} file${_organizerFiles.length === 1 ? '' : 's'} found in "${_organizerSource.name}".`
      + (needing ? ` ${needing} need${needing === 1 ? 's' : ''} a closer look — use Read the unclear ones to have them read automatically.` : '');
  }
  const runBtn = $('organizer-run-btn');
  if (runBtn) runBtn.style.display = '';
}

/**
 * Read the files the filename couldn't explain, using the receipt OCR that
 * already exists for the expense form. Bounded and sequential — this costs real
 * API calls, so it runs only on the files that need it.
 */
async function organizerReadUnclear() {
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts first', 'err', 5000); return; }

  const todo = _organizerPlans.filter(p => p.needsOcr);
  if (!todo.length) { showToast('✓ Nothing needs reading — every file was understood from its name', 'ok'); return; }

  const btn = $('organizer-ocr-btn');
  const status = $('organizer-status');
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; }

  const expenses = organizerCandidateExpenses();
  let read = 0;
  for (let i = 0; i < todo.length; i++) {
    const plan = todo[i];
    if (btn) btn.textContent = `Reading ${i + 1}/${todo.length}…`;
    if (status) status.textContent = `Reading ${plan.source.name}…`;
    try {
      const file = await plan.source.handle.getFile();
      const upload = await _prepareReceiptUpload(file);
      const out = await _callAiForReceipts(apiKey, [
        { text: _buildReceiptScanPrompt() },
        { inline_data: { mime_type: upload.mime, data: upload.base64 } },
      ], { schema: RECEIPT_SCAN_SCHEMA, maxOutputTokens: 2048 });
      const parsed = _parseReceiptJson(out?.text || '') || {};

      // Re-plan with what the file itself says, which usually turns an
      // unmatched file into a confident one.
      const enriched = {
        name: plan.source.name,
        date: parsed.date || '',
        vendor: parsed.vendor || parsed.merchant || parsed.desc || '',
        amount: Number(parsed.amount) || undefined,
        currency: parsed.currency || '',
        cat: parsed.category && TC_CATEGORIES.includes(parsed.category) ? parsed.category : '',
      };
      Object.assign(plan, planFile(enriched, expenses, TAX_CATEGORIES), { source: plan.source, ocr: true });
      read++;
    } catch (e) {
      console.warn('Could not read receipt', plan.source.name, e);
      plan.ocrFailed = true;
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = oldText; }
  if (status) status.textContent = `Read ${read} of ${todo.length}.`;
  renderOrganizerTable();
}

function renderOrganizerTable() {
  const body = $('organizer-body');
  if (!body) return;
  if (!_organizerPlans.length) {
    draw(body, noneHtml({ title: 'Nothing to show yet' }));
    return;
  }

  draw(body, `<table class="organizer-table"><thead><tr>
      <th>File</th><th>Goes to</th><th>Matched expense</th><th></th>
    </tr></thead><tbody>${_organizerPlans.map((p, i) => {
    const dest = p.meta.date && p.meta.cat
      ? `${escapeHtml(receiptFolderPath(p.meta).join(' › '))}<br><span class="organizer-name">${escapeHtml(receiptFileName({ ...p.meta, originalName: p.source.name }))}</span>`
      : '<span class="organizer-warn">Not enough information yet</span>';
    const matched = p.matched
      ? `${escapeHtml(p.match.desc || '')}<br><span class="organizer-why">${escapeHtml(p.reasons.join(', '))}</span>`
      : (p.ambiguous
        ? '<span class="organizer-warn">Matches more than one expense</span>'
        : '<span class="organizer-why">None. Filed by its own details.</span>');
    return `<tr class="${p.needsReview ? 'needs-review' : ''}">
        <td data-label="File"><span class="organizer-src">${escapeHtml(p.source.name)}</span></td>
        <td data-label="Goes to">${dest}</td>
        <td data-label="Matched expense">${matched}</td>
        <td><label class="organizer-skip"><input type="checkbox" ${p.skip ? 'checked' : ''} ${on.change('toggleOrganizerSkip', i, now('checked'))}> Skip</label></td>
      </tr>`;
  }).join('')}</tbody></table>`);
}

function toggleOrganizerSkip(index, skip) {
  if (_organizerPlans[index]) _organizerPlans[index].skip = !!skip;
}

/**
 * Copy every planned file into a fresh destination folder.
 *
 * Copies — never moves. The source folder is left exactly as it was, so if the
 * result is wrong the owner still has everything, and can simply delete the new
 * folder and try again.
 */
async function runReceiptOrganizer() {
  const usable = _organizerPlans.filter(p => !p.skip && p.meta.date && p.meta.cat);
  if (!usable.length) {
    showToast('⚠ Nothing is ready to file yet — read the unclear ones first', 'warn', 5000);
    return;
  }

  const proceed = await confirmDialog(
    `Copy ${usable.length} receipt${usable.length === 1 ? '' : 's'} into a new, organized folder?\n\n`
    + 'Your existing folder is left exactly as it is — nothing is renamed, moved or deleted there. '
    + 'Choose an empty folder for the tidy copy.',
    { title: 'Tidy receipts into a new folder', okLabel: 'Choose destination…', cancelLabel: 'Cancel' }
  );
  if (!proceed) return;

  try {
    _organizerDest = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not open that folder', 'err');
    return;
  }
  // Two picker calls hand back different handle objects even for the same
  // folder, so compare with isSameEntry rather than ===.
  let sameFolder = _organizerDest === _organizerSource;
  if (!sameFolder && _organizerSource && typeof _organizerDest?.isSameEntry === 'function') {
    try { sameFolder = await _organizerDest.isSameEntry(_organizerSource); } catch (_) { /* treat as different */ }
  }
  if (sameFolder) {
    showToast('⚠ Pick a different folder from the original', 'warn', 5000);
    return;
  }

  const btn = $('organizer-run-btn');
  const status = $('organizer-status');
  if (btn) { btn.disabled = true; btn.textContent = 'Copying…'; }

  const manifest = [['Original file', 'New location', 'Date', 'Vendor', 'Category', 'Amount', 'Currency', 'Matched expense']];
  let copied = 0;
  let failed = 0;

  for (let i = 0; i < usable.length; i++) {
    const plan = usable[i];
    if (status) status.textContent = `Copying ${i + 1} of ${usable.length}…`;
    try {
      const file = await plan.source.handle.getFile();
      const segments = receiptFolderPath(plan.meta);
      let dir = _organizerDest;
      for (const seg of segments) dir = await dir.getDirectoryHandle(seg, { create: true });

      const desired = receiptFileName({ ...plan.meta, originalName: plan.source.name, mimeType: file.type });
      const filename = await uniqueFileName(desired, async (n) => {
        try { await dir.getFileHandle(n, { create: false }); return true; } catch (_) { return false; }
      });

      const handle = await dir.getFileHandle(filename, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file);
      await writable.close();

      manifest.push([
        plan.source.name, [...segments, filename].join('/'), plan.meta.date,
        plan.meta.vendor || '', plan.meta.cat, String(plan.meta.amount ?? ''), plan.meta.currency || '',
        plan.matched ? (plan.match.desc || '') : '',
      ]);
      copied++;
    } catch (e) {
      console.error('Could not copy', plan.source.name, e);
      failed++;
    }
  }

  // A summary sheet next to the copies, so the result is auditable without
  // opening every file.
  try {
    const mHandle = await _organizerDest.getFileHandle('receipts-index.csv', { create: true });
    const w = await mHandle.createWritable();
    await w.write(new Blob([toCsv(manifest)], { type: 'text/csv' }));
    await w.close();
  } catch (e) {
    console.warn('Could not write the index', e);
  }

  if (btn) { btn.disabled = false; btn.textContent = '🗃 Copy into a tidy folder'; }
  if (status) status.textContent = '';
  closeReceiptOrganizer();
  showToast(
    failed
      ? `✓ Copied ${copied} receipt${copied === 1 ? '' : 's'} · ${failed} could not be copied · originals untouched`
      : `✓ Copied ${copied} receipt${copied === 1 ? '' : 's'} into "${_organizerDest.name}", sorted by year and category. Your original folder is unchanged.`,
    failed ? 'warn' : 'ok',
    7000
  );
}

export {
  chooseOrganizerSource, closeReceiptOrganizer, listFilesRecursive, openReceiptOrganizer, organizerCandidateExpenses,
  organizerReadUnclear, renderOrganizerTable, runReceiptOrganizer, toggleOrganizerSkip,
};
