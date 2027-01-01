// Bringing contributors in: pasted rows, a spreadsheet, or the emails they sent.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageRead, storageSet } from '../data/device.js';
import { tellScript } from '../data/sheet-script.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { legacyCopy } from '../lib/clipboard.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { toCsv } from '../lib/csv.js';
import { $ } from '../lib/dom.js';
import { downloadCsv } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { ensureXlsx } from '../lib/external-scripts.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { newContributor, parseContributorRows } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { ocSelectedContributors_ } from './opencall-list.js';
import { _persistOpenCalls, call, ocBlockedForAuthor_, ocList } from './opencall-state.js';

export function ocToggleImport() {
  if (ocBlockedForAuthor_()) return;
  call.importOpen = !call.importOpen;
  // The paste box lives in the Add panel — make sure it's showing.
  if (call.importOpen) call.addOpen = true;
  screens.renderOpenCall();
  if (call.importOpen) $('oc-import-text')?.focus();
}

export async function ocRunImport() {
  if (ocBlockedForAuthor_()) return;
  const raw = ($('oc-import-text')?.value || '').trim();
  if (!raw) { showToast('Paste some rows first', 'warn'); return; }
  const list = ocList();
  const { contributors, added, skipped } = parseContributorRows(raw, list.map(c => c.email));

  if (!added) { showToast(skipped ? 'All rows already imported' : 'Nothing to import', 'warn'); return; }
  contributors.forEach(c => { c.createdAt = today(); list.push(c); });

  await _persistOpenCalls();
  call.importOpen = false;
  screens.renderOpenCall();
  showToast(`Imported ${added}${skipped ? ` · ${skipped} duplicate${skipped > 1 ? 's' : ''} skipped` : ''}`);
}

// Copies every address in the project, or just the ticked ones.
export function ocCopyEmails(onlySelected = false) {
  if (ocBlockedForAuthor_()) return;
  const source = onlySelected === true ? ocSelectedContributors_() : ocList();
  const emails = source.map(c => c.email).filter(Boolean);
  if (!emails.length) { showToast('No emails to copy', 'warn'); return; }
  const text = emails.join(', ');
  const done = () => showToast(`Copied ${emails.length} email${emails.length > 1 ? 's' : ''}`);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => showToast('Copy failed', 'err'));
  else { legacyCopy(text); done(); }
}

export async function ocApplyParsedImport_(parsed, sourceLabel) {
  const { contributors, added, skipped } = parsed;
  if (!added) {
    showToast(skipped
      ? `All ${skipped} row${skipped === 1 ? ' is' : 's are'} already in this project — nothing to import`
      : `No importable rows found in ${sourceLabel}`, 'warn');
    return;
  }
  const names = contributors.slice(0, 8).map(c =>
    `• ${c.name || c.email}${c.creditName && c.creditName !== c.name ? ` — credit “${c.creditName}”` : ''}`);
  const more = added > 8 ? `\n…and ${added - 8} more` : '';
  const ok = await confirmDialog(
    `Import ${added} contributor${added === 1 ? '' : 's'} from ${sourceLabel}?` +
    `${skipped ? `\n${skipped} duplicate${skipped === 1 ? '' : 's'} will be skipped.` : ''}\n\n${names.join('\n')}${more}`,
    { title: 'Confirm import', okLabel: `Import ${added}`, cancelLabel: 'Cancel' }
  );
  if (!ok) return;
  const list = ocList();
  contributors.forEach(c => { c.createdAt = today(); list.push(c); });
  await _persistOpenCalls();
  call.importOpen = false;
  screens.renderOpenCall();
  showToast(`✓ Imported ${added}${skipped ? ` · ${skipped} duplicate${skipped === 1 ? '' : 's'} skipped` : ''}`);
}

export async function handleOcCsvFile(file) {
  if (!file || ocBlockedForAuthor_()) return;
  const fname = (file.name || '').toLowerCase();
  const isExcel = /\.(xlsx|xls)$/.test(fname);
  let xlsx;
  if (isExcel) {
    try {
      xlsx = await ensureXlsx();
    } catch {
      showToast('Excel support could not load. Check your connection or save the file as .csv.', 'err');
      return;
    }
  }
  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      let text;
      if (isExcel) {
        const wb = xlsx.read(new Uint8Array(/** @type {ArrayBuffer} */ (e.target.result)), { type: 'array' });
        text = xlsx.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
      } else {
        text = e.target.result;
      }
      const parsed = parseContributorRows(text, ocList().map(c => c.email));
      await ocApplyParsedImport_(parsed, file.name || 'the file');
    } catch (err) {
      console.error('Contributor file import failed:', err);
      showToast(`⚠ Could not read ${file.name || 'the file'}: ${err.message}`, 'err');
    }
  };
  if (isExcel) reader.readAsArrayBuffer(file);
  else reader.readAsText(file);
}

export function triggerOcCsvUpload() {
  $('oc-csv-file-input')?.click();
}

export function handleOcCsvUpload(input) {
  const file = input.files?.[0];
  if (file) handleOcCsvFile(file);
  input.value = ''; // allow re-selecting the same file after a cancel
}

export function handleOcCsvDragOver(e) {
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.style.borderColor = 'var(--os-ink)';
  e.currentTarget.style.background = 'rgba(232,  64,  42, 0.06)';
}

export function handleOcCsvDragLeave(e) {
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.style.borderColor = 'var(--os-hair)';
  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.01)';
}

export function handleOcCsvDrop(e) {
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.style.borderColor = 'var(--os-hair)';
  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.01)';

  const file = e.dataTransfer?.files?.[0];
  if (file && /\.(csv|xlsx|xls)$/.test(file.name.toLowerCase())) {
    handleOcCsvFile(file);
  } else {
    showToast('Please upload a .csv or Excel (.xlsx) file', 'warn');
  }
}

export async function ocGmailJob_(action, payload) {
  const data = await (isCloudRoute('gmail') ? callCloud('gmail', action, payload) : tellScript(sheetsUrl, action, payload));
  if (data.error) throw new Error(data.error);
  return data;
}

let _ocSubmissionResults = [];

export function openOcImportGmailModal() {
  if (!hasBackend('gmail', sheetsUrl)) { showToast('Connect your Google Sheet first to import from Gmail', 'warn'); return; }
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) { showToast('No active open call project', 'warn'); return; }

  _ocSubmissionResults = [];
  let modal = $('oc-import-gmail-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'oc-import-gmail-modal';
    modal.style.position = 'fixed';
    modal.style.inset = '0';
    modal.style.background = 'rgba(0,0,0,0.75)';
    modal.style.backdropFilter = 'blur(8px)';
    modal.style.display = 'none';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.zIndex = '10000';
    modal.onclick = closeOcImportGmailModal;
    document.body.appendChild(modal);
  }
  modal.style.display = 'flex';
  renderOcImportGmailModal();
}

export function closeOcImportGmailModal() {
  const modal = $('oc-import-gmail-modal');
  if (modal) modal.style.display = 'none';
}

export function renderOcImportGmailModal() {
  const modal = $('oc-import-gmail-modal');
  if (!modal) return;
  const lastQuery = storageRead('lm-oc-submission-query') || 'subject:(open call)';
  const lastDays = storageRead('lm-oc-submission-days') || '120';

  const resultsHtml = _ocSubmissionResults.length > 0
    ? `<div style="display:flex;gap:6px;margin:10px 0 6px;">
         <button type="button" class="btn sm" ${on.click('ocImportGmailSelectAll', true)}>Select all</button>
         <button type="button" class="btn sm" ${on.click('ocImportGmailSelectAll', false)}>Deselect all</button>
         <span style="font-size:12.5px;color:var(--os-muted);margin-left:auto;align-self:center;">${_ocSubmissionResults.length} found</span>
       </div>` +
    _ocSubmissionResults.map((s, idx) => {
      const n = (s.photos || []).length;
      const list = n ? ': ' + escapeHtml(s.photos.slice(0, 5).join(', ')) + (n > 5 ? ' …' : '') : '';
      return `
        <label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;color:var(--os-ink);cursor:pointer;padding:6px 4px;border-bottom:1px solid var(--os-hair);">
          <input type="checkbox" class="oc-sub-check" value="${idx}" checked style="margin-top:2px;cursor:pointer;">
          <span style="flex:1;">
            <strong>${escapeHtml(s.name || '—')}</strong> <span style="color:var(--os-muted);">&lt;${escapeHtml(s.email)}&gt;</span><br>
            <span style="color:var(--os-muted);font-size:12.5px;">${n} attachment${n === 1 ? '' : 's'}${list}</span>
          </span>
        </label>`;
    }).join('')
    : '<div style="font-size:13px;color:var(--os-muted);font-style:italic;padding:10px 0;">Run a search to find submission emails. New contributors are matched by sender; anyone already in this project is skipped.</div>';

  draw(modal, `
    <div class="card" style="width:94%;max-width:620px;max-height:90vh;overflow-y:auto;padding:24px;position:relative;" ${on.click('$stop')}>
      <button type="button" class="modal-close-btn" ${on.click('closeOcImportGmailModal')} style="position:absolute;top:15px;right:15px;" aria-label="Close dialog" title="Close (Esc)">✕</button>
      <div style="font-family:var(--os-font);font-size:20px;font-weight:700;color:var(--os-ink);margin-bottom:4px;">📨 Import Submissions from Gmail</div>
      <div style="font-size:13px;color:var(--os-muted);margin-bottom:16px;">Find the artists' original submission emails and add them as contributors — each one's thread is captured so every stage email replies into it.</div>

      <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Gmail search</label>
      <input id="oc-sub-query" value="${escapeHtml(lastQuery)}" placeholder='e.g. label:open-call  or  subject:"open call submission"' style="width:100%;box-sizing:border-box;font-family:monospace;font-size:13px;padding:9px 11px;">
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap;">
        <select id="oc-sub-days" style="font-size:13px;">
          <option value="30" ${lastDays === '30' ? 'selected' : ''}>Last 30 days</option>
          <option value="60" ${lastDays === '60' ? 'selected' : ''}>Last 60 days</option>
          <option value="120" ${lastDays === '120' ? 'selected' : ''}>Last 120 days</option>
          <option value="365" ${lastDays === '365' ? 'selected' : ''}>Last 12 months</option>
        </select>
        <button class="btn sm gold" id="oc-sub-search-btn" ${on.click('ocImportGmailSearch')}>🔍 Search Gmail</button>
      </div>

      <div id="oc-sub-results" style="margin-top:12px;max-height:38vh;overflow-y:auto;">${resultsHtml}</div>

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;border-top:1px solid var(--os-hair);padding-top:14px;">
        <button class="btn" ${on.click('closeOcImportGmailModal')}>Close</button>
        <button class="btn gold" id="oc-sub-import-btn" ${on.click('ocImportGmailConfirm')} ${_ocSubmissionResults.length ? '' : 'disabled'}>Import selected</button>
      </div>
    </div>`);
}

/** The emails a Gmail search finds, one for each sender who isn't in this project yet. */
export async function ocFindSubmissions_(proj, query, daysBack) {
  const data = await ocGmailJob_('scanopencallsubmissions', { query, daysBack, existingEmails: proj.contributors.map(c => c.email).filter(Boolean) });
  return data.submissions || [];
}

export async function ocImportGmailSearch() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const query = ($('oc-sub-query')?.value || '').trim();
  if (!query) { showToast('Enter a Gmail search first', 'warn'); return; }
  const daysBack = parseInt($('oc-sub-days')?.value || '120', 10);
  storageSet('lm-oc-submission-query', query);
  storageSet('lm-oc-submission-days', String(daysBack));

  const btn = $('oc-sub-search-btn');
  const prev = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Searching…'; }
  try {
    _ocSubmissionResults = await ocFindSubmissions_(proj, query, daysBack);
    renderOcImportGmailModal();
    if (_ocSubmissionResults.length === 0) showToast('No new submissions matched that search');
  } catch (e) {
    showToast(`⚠ Search failed: ${e.message}`, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = prev; }
  }
}

export function ocImportGmailSelectAll(checked) {
  document.querySelectorAll('.oc-sub-check').forEach(cb => { cb.checked = checked; });
}

/** Add these found emails' senders to the project, each once. The caller saves. */
export function ocTakeSubmissions_(proj, picked) {
  const existing = new Set(proj.contributors.map(c => (c.email || '').toLowerCase()).filter(Boolean));
  let added = 0;
  picked.forEach(s => {
    const key = (s.email || '').toLowerCase();
    if (!key || existing.has(key)) return;   // never duplicate an existing contributor
    existing.add(key);
    const c = newContributor({
      name: s.name || '',
      email: s.email || '',
      photos: Array.isArray(s.photos) ? s.photos : [],
      createdAt: today(),
      notes: s.subject ? ('Imported from Gmail — ' + s.subject) : 'Imported from Gmail'
    });
    if (s.threadId) c.gmailThreadId = s.threadId;   // canonical thread for every stage
    proj.contributors.push(c);
    added++;
  });
  return added;
}

export async function ocImportGmailConfirm() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const picked = Array.from(document.querySelectorAll('.oc-sub-check:checked'))
    .map(cb => _ocSubmissionResults[parseInt(cb.value, 10)])
    .filter(Boolean);
  if (picked.length === 0) { showToast('No submissions selected', 'warn'); return; }

  const added = ocTakeSubmissions_(proj, picked);

  await _persistOpenCalls();
  closeOcImportGmailModal();
  screens.renderOpenCall();
  if (added > 0) {
    await confirmDialog(`Imported ${added} submission${added === 1 ? '' : 's'} from Gmail.\n\nEach contributor's submission thread was captured, so every stage email will reply into that same conversation.`, { title: 'Import complete', okLabel: 'Great', cancelLabel: 'Close' });
  } else {
    showToast('Nothing imported — those contributors already exist');
  }
}

export function exportOpenCallCSV() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj || !proj.contributors.length) {
    showToast('Nothing to export in this project', 'warn');
    return;
  }
  const rows = [['Name', 'Email', 'Photo', 'Credit Name', 'Notes', 'Selection Sent', 'Credit Received', 'CMYK Sent', 'Files Received', 'Pre-order Sent', 'Created At']];
  proj.contributors.forEach(c => rows.push([
    c.name || '',
    c.email || '',
    c.photo || '',
    c.creditName || '',
    c.notes || '',
    c.selectionSent ? 'Yes' : 'No',
    c.creditReceived ? 'Yes' : 'No',
    c.cmykSent ? 'Yes' : 'No',
    c.filesReceived ? 'Yes' : 'No',
    c.preorderSent ? 'Yes' : 'No',
    c.createdAt || ''
  ]));
  downloadCsv(toCsv(rows), `opencall-${proj.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${today()}.csv`);
  showToast(`✓ Exported ${proj.contributors.length} contributor${proj.contributors.length === 1 ? '' : 's'}`);
}
