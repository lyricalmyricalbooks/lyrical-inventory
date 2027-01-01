// Open Call — the submissions pipeline for a call for contributors:
// intake, per-stage email templates and sends, reply scanning, the review
// inbox, and the bulk send/remove tools.
import { offerScreens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageGet, storageSet } from '../data/device.js';
import { now, on } from '../lib/actions.js';
import { hasBackend } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { findUnfilledMergeFields, ocFilterCounts, ocMergeTemplate } from '../lib/opencall.js';
import { _isCustomerSuppressed } from './customers.js';
import { _ocNewContributorPhotos } from './opencall-contributors.js';
import { renderOcList } from './opencall-list.js';
import { ocScanReplies } from './opencall-replies.js';
import { ocAutomationHtml_, ocRefreshScheduleStatus_ } from './opencall-schedule.js';
import {
  _ocScheduleCache, call, ocActiveProject_, ocBlockedForAuthor_, ocEnsureActiveProject_, ocEnsureQueues_,
  ocEnsureTemplates_, ocList, ocUiOpen_,
} from './opencall-state.js';
import { ocStashTmplDraft_, ocTemplatesEditorHtml_, ocUpdateTmplPreview } from './opencall-templates.js';
import { OC_INBOX_LABELS, OC_TAB_DEFS, ocAgo_ } from './opencall-words.js';

export {
  ocList, ocBlockedForAuthor_, ocEnsureQueues_, ocStamp_, ocUiOpen_, ocThreadForStage, ocMarkTmplDirty,
  _ocScheduleCache, _ocScheduleCacheSet, _ocScheduleRequest, ocSnapshotContributors_, ocPushSnapshot_,
  ocScheduleSnapshotPush_, loadOpenCalls, _persistOpenCalls, migrateLegacyOpenCalls, ocCreateProject, ocRenameProject,
  ocDeleteProject, ocSwitchProject, ocNow_, ocKeep_, ocEnsureTemplates_, updateOpenCallBadges,
} from './opencall-state.js';
export {
  ocQueueNextStep_, ocComposeNudge, ocOutboxRemove, ocOutboxSendAll, ocSendStage_, ocComposeStageEmail,
  openOcEmailPreviewModal, closeOcEmailPreviewModal, ocPreviewModalSend, ocPreviewModalEditInWizard,
} from './opencall-send.js';
export {
  ocTogglePhotoPick, ocRefreshLatestEmails, ocReplyDraft, ocSendQuickReply, ocHideInlineThread, ocToggleInlineThread,
} from './opencall-panel.js';
export {
  ocSetSort, renderOcList, ocSelectArtist, ocBackToRow, ocToggleSelect, ocSelectAllVisible, ocClearSelection,
  ocClearFilters, ocEmailSelected, ocRemoveSelected, ocSearch, ocFilterByStage,
} from './opencall-list.js';
export {
  ocSetTmplTab, ocUpdateTmplPreview, ocToggleColorPalette, ocApplyColor, ocSaveTemplates, insertFormattingTag,
  serializeEditorHtml, deserializeHtmlToEditor,
} from './opencall-templates.js';
export {
  openOcBulkModal, ocBulkModalEscHandler, closeOcBulkModal, renderOcBulkModalContent, ocBulkSelectAll,
  ocBulkUpdateCount, sendOcBulkTestEmail, onOcBulkStageChange, sendOcBulkEmails, cancelOcBulkSend,
  openOcBulkRemoveModal, closeOcBulkRemoveModal, renderOcBulkRemoveModalContent, ocBulkRemoveSelectAll,
  ocBulkRemoveUpdateCount, ocBulkRemoveFilter, executeOcBulkRemove, ocBulkEligible_, ocUpdateBulkPreview,
} from './opencall-bulk.js';
export { OC_INBOX_LABELS, ocAddedOn_, ocInitials, ocRowStatus_ } from './opencall-words.js';
export { ocActiveProject_ } from './opencall-state.js';
export {
  ocToggleResend, ocSaveResendConfig, ocSaveSenderConfig, ocFetchMailSenderInfo, ocSetServerSchedule,
  ocRefreshScheduleStatus_, ocLoadSenderAliases, ocSaveSchedule_,
} from './opencall-schedule.js';
export {
  handleOcPhotoKeydown, addOcPhotoChip, removeOcPhotoChip, renderOcPhotoChips, ocAddPhotoToContributor,
  ocShowPhotoField, ocPhotoFieldKey, ocShowThreadField, ocRemember, ocRemovePhotoFromContributor, ocAdd, ocToggle,
  ocDelete, checkOcEmailTypo, applyOcEmailCorrection, openOcEditModal, closeOcEditModal, renderOcEditModalContent,
  ocClearUndeliverable, saveOcContributor, downloadOcAttachment,
} from './opencall-contributors.js';
export {
  ocToggleImport, ocRunImport, ocCopyEmails, ocFindSubmissions_, ocTakeSubmissions_, ocApplyParsedImport_,
  handleOcCsvFile, triggerOcCsvUpload, handleOcCsvUpload, handleOcCsvDragOver, handleOcCsvDragLeave, handleOcCsvDrop,
  openOcImportGmailModal, closeOcImportGmailModal, renderOcImportGmailModal, ocImportGmailSearch,
  ocImportGmailSelectAll, ocImportGmailConfirm, exportOpenCallCSV,
} from './opencall-import.js';
export {
  ocReadProposalCreditEdit_, ocFlashCard_, ocApproveProposal, ocDismissProposal, ocApproveAllProposals, ocScanFor_,
  ocScanReplies, ocScanRepliesSingle,
} from './opencall-replies.js';

// The other files of this screen ask for these when something they changed has to show.
offerScreens({ renderOpenCall, renderOcList });

export function ocToggleSection(key, dflt = false) {
  storageSet('lm-oc-ui-' + key, ocUiOpen_(key, dflt) ? 'false' : 'true');
  renderOpenCall();
}

export function renderOpenCall() {
  dispatchEvent(new Event('open-call-changed')); // the phone's own screen of it
  const body = $('opencall-body');
  if (!body) return;

  if (ocBlockedForAuthor_()) { body.innerHTML = ''; return; }

  const bc = $('book-context-oc');
  if (bc) bc.style.display = 'none';

  ocStashTmplDraft_();
  ocEnsureActiveProject_();

  const activeProj = ocActiveProject_();
  ocEnsureQueues_(activeProj);
  ocEnsureTemplates_(activeProj);

  const listRaw = ocList();
  const total = listRaw.length;
  const counts = ocFilterCounts(listRaw, { isSuppressed: _isCustomerSuppressed });
  const done = counts.complete;
  const pct = total ? Math.round((done / total) * 100) : 0;

  const contributorsById = new Map(activeProj.contributors.map(c => [c.id, c]));
  const inboxItems = activeProj.inbox.filter(p => contributorsById.has(p.contributorId));
  const outboxItems = activeProj.outbox.filter(e => contributorsById.has(e.contributorId));
  const sched = _ocScheduleCache();
  const lastScannedVal = activeProj.lastScanned || null;

  draw(body, `
    <div class="oc-layout oc-shell">
      ${ocTopbarHtml_(activeProj, { total, done, pct, sched, lastScannedVal })}
      ${call.addOpen ? ocAddPanelHtml_() : ''}
      ${ocInboxHtml_(inboxItems, contributorsById)}
      ${ocOutboxHtml_(activeProj, outboxItems, contributorsById)}
      <section class="oc-ledger-wrap" aria-label="Contributors">
        <div id="oc-tabs" class="oc-views" role="group" aria-label="Show"></div>
        <div class="oc-ledger">
          <div class="card oc-list-card">
            <div class="oc-list-toolbar">
              <input type="search" id="oc-search" placeholder="Search contributors" value="${escapeHtml(call.search)}" ${on.input('ocSearch', now('value'))} aria-label="Search contributors">
              <select id="oc-stage-filter" class="oc-stage-select" ${on.change('ocFilterByStage', now('value'))} aria-label="Show one step">
                ${OC_TAB_DEFS.map(t => `<option value="${t.key}" ${call.filterStage === t.key ? 'selected' : ''}>${t.key ? `Next step: ${t.label}` : 'Any step'}</option>`).join('')}
              </select>
              <select id="oc-sort-by" ${on.change('ocSetSort', now('value'))} aria-label="Sort contributors">
                <option value="dateDesc" ${call.sortBy === 'dateDesc' ? 'selected' : ''}>Newest first</option>
                <option value="dateAsc" ${call.sortBy === 'dateAsc' ? 'selected' : ''}>Oldest first</option>
                <option value="waitingDesc" ${call.sortBy === 'waitingDesc' ? 'selected' : ''}>Waiting longest</option>
                <option value="nameAsc" ${call.sortBy === 'nameAsc' ? 'selected' : ''}>Name A–Z</option>
                <option value="nameDesc" ${call.sortBy === 'nameDesc' ? 'selected' : ''}>Name Z–A</option>
                <option value="progressDesc" ${call.sortBy === 'progressDesc' ? 'selected' : ''}>Furthest along</option>
                <option value="progressAsc" ${call.sortBy === 'progressAsc' ? 'selected' : ''}>Least along</option>
              </select>
            </div>
            <div id="oc-list-head" class="oc-list-head"></div>
            <div id="oc-list" class="oc-list"></div>
          </div>
          <aside id="oc-panel" class="card oc-panel" aria-label="Selected contributor" hidden></aside>
        </div>
      </section>
      <div class="oc-settings">
        <div class="oc-settings-label">Emails &amp; settings</div>
        ${ocTemplatesEditorHtml_(activeProj)}
        ${ocAutomationHtml_(sched, lastScannedVal)}
      </div>
    </div>`);

  renderOcList();

  // Initialize Template Preview
  setTimeout(ocUpdateTmplPreview, 100);

  // Auto-trigger background scan if lastScanned is stale (Next Move #5).
  // With the server-side schedule on, findings pile up while the app is
  // closed, so scan more eagerly (10 min) to surface them in the inbox.
  const scanStaleMs = sched.enabled ? 10 * 60 * 1000 : 60 * 60 * 1000;
  const lastScannedTime = lastScannedVal ? new Date(lastScannedVal).getTime() : 0;
  if (hasBackend('gmail', sheetsUrl) && total > 0 && (Date.now() - lastScannedTime > scanStaleMs)) {
    setTimeout(() => ocScanReplies({ background: true }), 1000);
  }

  // Once per session, ask the backend whether the scheduled scan is actually
  // armed (the trigger lives in Apps Script — another device may have changed
  // it) and refresh the control if our cached view was stale.
  if (hasBackend('gmail', sheetsUrl) && !window._ocSchedStatusFetched) {
    window._ocSchedStatusFetched = true;
    ocRefreshScheduleStatus_();
  }
}

function ocTopbarHtml_(activeProj, { total, done, pct, sched, lastScannedVal }) {
  const projectOptions = Object.keys(call.data.projects).map(id => {
    const proj = call.data.projects[id];
    return `<option value="${escapeHtml(id)}" ${id === call.data.activeProjectId ? 'selected' : ''}>${escapeHtml(proj.title)}</option>`;
  }).join('');

  const checked = lastScannedVal
    ? `Replies last checked ${ocAgo_(lastScannedVal)}${sched.enabled ? ` · auto-check every ${sched.minutes === 30 ? '30 min' : 'hour'}` : ''}`
    : (hasBackend('gmail', sheetsUrl) ? 'Replies not checked yet' : 'Connect your Google Sheet to send emails and check replies');

  return `
    <div class="card oc-topbar">
      <div class="oc-topbar-main">
        <div class="oc-topbar-titles">
          <div class="sec-kicker"><span class="sec-kicker-dot"></span>Open call</div>
          <div class="oc-project-picker">
            <select id="oc-project-select" class="oc-project-select" ${on.change('ocSwitchProject', now('value'))} aria-label="Open call project">
              ${projectOptions}
            </select>
            <button type="button" class="oc-icon-btn" popovertarget="oc-project-menu" aria-label="Project options" title="New, rename or delete project">⋯</button>
            <div id="oc-project-menu" class="oc-menu" popover ${on.toggle('ocPlaceMenu', now('event'))}>
              <button type="button" class="oc-menu-item" popovertarget="oc-project-menu" popovertargetaction="hide" ${on.click('ocCreateProject')}>＋ New project</button>
              <button type="button" class="oc-menu-item" popovertarget="oc-project-menu" popovertargetaction="hide" ${on.click('ocRenameProject')}>✎ Rename this project</button>
              <button type="button" class="oc-menu-item is-danger" popovertarget="oc-project-menu" popovertargetaction="hide" ${on.click('ocDeleteProject')}>✕ Delete this project</button>
            </div>
          </div>
          <div class="oc-topbar-meta">
            ${total
              ? `<span><strong>${total}</strong> contributor${total === 1 ? '' : 's'}</span><span aria-hidden="true">·</span><span><strong>${done}</strong> finished</span>
                 <span class="oc-meter" role="img" aria-label="${pct}% of contributors finished"><span style="width:${pct}%"></span></span><span class="oc-meter-pct">${pct}%</span>`
              : '<span>No contributors yet</span>'}
          </div>
        </div>
        <div class="oc-topbar-actions">
          ${total || call.addOpen ? `<button type="button" class="btn gold" ${on.click('ocToggleAddPanel')} aria-expanded="${call.addOpen}">${call.addOpen ? '✕ Close' : '＋ Add contributors'}</button>` : ''}
          ${total ? `<button type="button" class="btn" id="oc-import-gmail-btn" ${on.click('openOcImportGmailModal')} title="Find artists' submission emails in Gmail and import them as contributors — capturing their submission thread so every stage email replies into it">📨 Import from Gmail</button>` : ''}
          ${total
            ? `<button type="button" class="btn" id="oc-scan-btn" ${on.click('ocScanReplies')} title="Look through Gmail for credit-name replies, files and bounces. Findings wait for your approval.">📥 Check replies</button>`
            : '<span class="oc-topbar-hint">Add a contributor to check for replies.</span>'}
          <button type="button" class="btn" popovertarget="oc-more-menu" aria-label="More actions">More ▾</button>
          <div id="oc-more-menu" class="oc-menu" popover ${on.toggle('ocPlaceMenu', now('event'))}>
            <button type="button" class="oc-menu-item" popovertarget="oc-more-menu" popovertargetaction="hide" ${on.click('openOcBulkModal')} ${total ? '' : 'disabled'}>✉ Email a stage in bulk…</button>
            <button type="button" class="oc-menu-item" popovertarget="oc-more-menu" popovertargetaction="hide" ${on.click('ocCopyEmails')} ${total ? '' : 'disabled'}>⧉ Copy every email address</button>
            <button type="button" class="oc-menu-item" popovertarget="oc-more-menu" popovertargetaction="hide" ${on.click('exportOpenCallCSV')} ${total ? '' : 'disabled'}>⬇ Download as spreadsheet (CSV)</button>
            <button type="button" class="oc-menu-item is-danger" popovertarget="oc-more-menu" popovertargetaction="hide" ${on.click('openOcBulkRemoveModal')} ${total ? '' : 'disabled'}>✕ Remove several contributors…</button>
          </div>
        </div>
      </div>
      <div class="oc-topbar-foot">${escapeHtml(checked)}</div>
    </div>`;
}

// Place a popover menu under the button that opened it (popovers otherwise
// open centred on the screen). Phones get the centred sheet — it's easier to
// reach than a menu hanging off the right edge.
export function ocPlaceMenu(e) {
  const menu = e.target;
  if (!menu) return;
  if (e.newState !== 'open') { menu.classList.remove('is-placed'); return; }
  const trigger = document.querySelector(`[popovertarget="${menu.id}"]:not([popovertargetaction])`);
  if (!trigger || window.innerWidth < 560) {
    menu.classList.add('is-sheet');
    menu.style.left = menu.style.top = '';
  } else {
    menu.classList.remove('is-sheet');
    const r = trigger.getBoundingClientRect();
    const w = menu.offsetWidth || 272;
    const h = menu.offsetHeight || 0;
    menu.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - h - 8))}px`;
  }
  menu.classList.add('is-placed');
  menu.querySelector('.oc-menu-item:not(:disabled)')?.focus();
}

function ocAddPanelHtml_() {
  const chipsHtml = _ocNewContributorPhotos.map((p, idx) => `
    <span class="oc-photo-chip">
      📷 ${escapeHtml(p)}
      <span class="oc-photo-chip-remove" role="button" tabindex="0" ${on.click('removeOcPhotoChip', idx)} data-keys title="Remove photo" aria-label="Remove ${escapeHtml(p)}">✕</span>
    </span>
  `).join('');

  return `
    <div class="card oc-add-panel">
      <div class="oc-add-grid">
        <div class="oc-add-col">
          <div class="oc-panel-title">Add one artist</div>
          <label class="oc-field"><span>Name</span><input id="oc-name" type="text" placeholder="Artist name" autocomplete="off"></label>
          <label class="oc-field"><span>Email</span>
            <input id="oc-email" placeholder="name@example.com" type="email" ${on.input('checkOcEmailTypo', now('value'))} autocomplete="off">
          </label>
          <div id="oc-add-email-correction" class="email-suggest-correction" style="display:none;" role="button" tabindex="0" ${on.click('applyOcEmailCorrection')}></div>
          <label class="oc-field"><span>Photo files <em>(press Enter after each)</em></span>
            <span class="oc-inline-add">
              <input id="oc-photo" type="text" placeholder="e.g. river_at_dusk.jpg" ${on.keydown('handleOcPhotoKeydown', now('event'))}>
              <button type="button" class="btn sm" ${on.click('addOcPhotoChip')} aria-label="Add photo">＋</button>
            </span>
          </label>
          <div id="oc-photo-chips" class="oc-addform-chips">${chipsHtml}</div>
          <button type="button" class="btn gold" ${on.click('ocAdd')}>Add contributor</button>
        </div>
        <div class="oc-add-col">
          <div class="oc-panel-title">Or bring in a whole list</div>
          <div class="oc-upload-zone" role="button" tabindex="0" ${on.click('triggerOcCsvUpload')} data-keys ${on.dragover('handleOcCsvDragOver', now('event'))} ${on.dragleave('handleOcCsvDragLeave', now('event'))} ${on.drop('handleOcCsvDrop', now('event'))}>
            <p>Drop a <strong>spreadsheet</strong> here, or click to choose one</p>
            <span>Excel or CSV · columns: Name, Email, Photo (separate several with ;), Credit name, Notes · you'll see a preview first</span>
            <input type="file" id="oc-csv-file-input" accept=".csv,.xlsx,.xls" style="display:none;" ${on.change('handleOcCsvUpload', now('this'))}>
          </div>
          ${call.importOpen ? `
          <label class="oc-field"><span>Paste rows from a spreadsheet</span>
            <textarea id="oc-import-text" rows="4" placeholder="Jeremy Ackman, ackmanj@gmail.com, Jeremy_ackman_5.jpg, Jeremy Ackman, Selected" style="font-family:var(--os-font);"></textarea>
          </label>
          <div class="oc-inline-actions">
            <button type="button" class="btn gold sm" ${on.click('ocRunImport')}>Import pasted rows</button>
            <button type="button" class="btn sm" ${on.click('ocToggleImport')}>Cancel</button>
          </div>` : `
          <div class="oc-inline-actions">
            <button type="button" class="btn sm" ${on.click('ocToggleImport')}>⎘ Paste rows instead</button>
            <a class="oc-text-link" href="opencall-template.csv" download="opencall-template.csv">Download a blank template</a>
          </div>`}
          <div class="oc-add-hint">Already-listed email addresses are skipped, so importing the same list twice is safe.</div>
        </div>
      </div>
    </div>`;
}

function ocInboxHtml_(inboxItems, contributorsById) {
  if (!inboxItems.length) return '';
  const rows = inboxItems.map(p => {
    const c = contributorsById.get(p.contributorId);
    const threadLink = p.threadId
      ? `<a class="oc-queue-thread-link" href="https://mail.google.com/mail/u/0/#all/${encodeURIComponent(p.threadId)}" target="_blank" rel="noopener" title="Open the detected email in Gmail">✉ View email ↗</a>`
      : '';
    const creditInput = p.type === 'creditReceived'
      ? `<label class="oc-inbox-credit">Credit name to save: <input id="oc-inbox-credit-${p.id}" type="text" value="${escapeHtml(p.creditName || c.creditName || c.name || '')}" placeholder="Exact name for the credits"></label>`
      : '';
    return `
      <div class="oc-queue-row">
        <div class="oc-queue-row-main">
          <div><strong>${escapeHtml(c.name || c.email)}</strong> — ${OC_INBOX_LABELS[p.type] || escapeHtml(p.type)} ${threadLink}</div>
          ${creditInput}
        </div>
        <div class="oc-queue-row-actions">
          <button type="button" class="btn sm gold" ${on.click('ocApproveProposal', String(p.id))}>✓ Approve</button>
          <button type="button" class="btn sm" ${on.click('ocDismissProposal', String(p.id))}>✕ Dismiss</button>
        </div>
      </div>`;
  }).join('');
  return `
    <div class="card oc-queue-card oc-inbox-card">
      <div class="oc-queue-head">
        <div class="oc-panel-title">📥 Replies to confirm · ${inboxItems.length}</div>
        <button type="button" class="btn sm gold" ${on.click('ocApproveAllProposals')}>✓ Approve all</button>
      </div>
      <div class="oc-queue-note">Gmail found these — nothing changes on a contributor until you approve it.</div>
      ${rows}
    </div>`;
}

function ocOutboxHtml_(activeProj, outboxItems, contributorsById) {
  if (!outboxItems.length) return '';
  const outboxStageLabels = { cmykSent: 'Request files', preorderSent: 'Pre-order' };
  const outboxDl = storageGet('lm-oc-last-deadline');
  const rows = outboxItems.map(e => {
    const c = contributorsById.get(e.contributorId);
    const tmpl = activeProj.templates ? activeProj.templates[e.stageKey] : null;
    const subjectPreview = tmpl ? ocMergeTemplate(tmpl.subject, c, { project: activeProj.title, date: outboxDl }) : '(no template saved for this stage)';
    const missing = tmpl ? findUnfilledMergeFields((tmpl.subject || '') + '\n' + (tmpl.body || ''), c, { project: activeProj.title, date: outboxDl }) : [];
    const warn = (!tmpl || missing.length)
      ? `<span class="oc-queue-warn" title="${!tmpl ? 'Save a template for this stage first' : 'Blank template fields: ' + missing.join(', ')}">⚠ ${!tmpl ? 'no template' : 'blank: ' + missing.join(', ')}</span>`
      : '';
    return `
      <div class="oc-queue-row">
        <div class="oc-queue-row-main">
          <div><strong>${escapeHtml(c.name || c.email)}</strong> <span class="oc-queue-stage">${outboxStageLabels[e.stageKey] || escapeHtml(e.stageKey)}</span> ${warn}</div>
          <div class="oc-queue-subject">${escapeHtml(subjectPreview)}</div>
        </div>
        <div class="oc-queue-row-actions">
          <button type="button" class="btn sm gold" ${on.click('ocComposeStageEmail', String(c.id), String(e.stageKey))}>✎ Review &amp; send</button>
          <button type="button" class="btn sm" ${on.click('ocOutboxRemove', String(e.id))}>✕ Remove</button>
        </div>
      </div>`;
  }).join('');
  return `
    <div class="card oc-queue-card oc-outbox-card">
      <div class="oc-queue-head">
        <div class="oc-panel-title">📤 Emails ready to send · ${outboxItems.length}</div>
        <button type="button" class="btn sm gold" id="oc-outbox-sendall-btn" ${on.click('ocOutboxSendAll')}>▶ Send all (${outboxItems.length})</button>
      </div>
      <div class="oc-queue-note">Queued automatically when a reply comes in — each uses its stage template and replies into the artist's thread. Nothing sends until you confirm.<span id="oc-outbox-status" class="oc-queue-status"></span></div>
      ${rows}
    </div>`;
}

export function ocToggleAddPanel(force) {
  if (ocBlockedForAuthor_()) return;
  call.addOpen = typeof force === 'boolean' ? force : !call.addOpen;
  renderOpenCall();
  if (call.addOpen) {
    const nameEl = $('oc-name');
    nameEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    nameEl?.focus({ preventScroll: true });
  }
}

// Apply a parsed file import: preview what's about to happen (count, dupes,
// first few names) → confirm → add. Routes through the same parser and
// newContributor() the paste path uses, so file uploads get identical
// behavior: all 5 columns honored, stage flags initialized, photos split.

// Preset Compose Actions

// ── Open Call: import submissions from Gmail (intake) ─────────────────────
// Finds the artists' original "here are my photos" emails and turns each into a
// contributor — name, email, photo filenames, and the submission thread id, so
// every later stage email replies into that same thread.
