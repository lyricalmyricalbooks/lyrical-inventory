// Emailing many contributors at once, and removing many at once.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageRead } from '../data/device.js';
import { now, on } from '../lib/actions.js';
import { hasBackend } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { findUnfilledMergeFields, ocMergeTemplate } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { ocFetchMailSenderInfo } from './opencall-schedule.js';
import { ocSendStage_ } from './opencall-send.js';
import { _persistOpenCalls, call, ocActiveProject_ } from './opencall-state.js';
import { sendSingleEmailViaBackend } from './send-email.js';

let _ocBulkSendingActive = false;
let _ocBulkFailedIds = []; // ids of contributors that failed in the last send

// Contributors who can get a stage's email (or, in re-send mode, already have).
export function ocBulkEligible_(proj, stage, resendMode) {
  const cs = proj.contributors.filter(c => c.email);
  if (stage === 'selectionSent') return cs.filter(c => resendMode ? c.selectionSent : !c.selectionSent);
  if (stage === 'cmykSent') return cs.filter(c => resendMode ? c.cmykSent : (c.creditReceived && !c.cmykSent));
  if (stage === 'preorderSent') return cs.filter(c => resendMode ? c.preorderSent : (c.cmykSent && c.filesReceived && !c.preorderSent));
  return [];
}

export function openOcBulkModal(preselectIds) {
  call.bulkPreselect = Array.isArray(preselectIds) && preselectIds.length ? new Set(preselectIds) : null;
  let modal = $('oc-bulk-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'oc-bulk-modal';
    modal.style.position = 'fixed';
    modal.style.inset = '0';
    modal.style.background = 'rgba(0, 0, 0, 0.75)';
    modal.style.backdropFilter = 'blur(8px)';
    modal.style.display = 'none';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.zIndex = '10000';
    // Click the dimmed backdrop (outside the card, which stops propagation) to
    // dismiss — the inner card's stopPropagation always intended this.
    modal.addEventListener('click', closeOcBulkModal);
    document.body.appendChild(modal);
  }

  modal.style.display = 'flex';
  document.addEventListener('keydown', ocBulkModalEscHandler);
  // Opened from ticked rows: start on the stage most of them are ready for.
  const proj = ocActiveProject_();
  const stageEl = $('oc-bulk-stage');
  if (call.bulkPreselect && proj && stageEl) {
    const best = ['selectionSent', 'cmykSent', 'preorderSent']
      .map(st => ({ st, n: ocBulkEligible_(proj, st, false).filter(c => call.bulkPreselect.has(c.id)).length }))
      .sort((a, b) => b.n - a.n)[0];
    if (best && best.n) stageEl.value = best.st;
    const resendEl = $('oc-bulk-resend-toggle');
    if (resendEl) resendEl.checked = false;
  }
  renderOcBulkModalContent();
}

export function ocBulkModalEscHandler(e) {
  if (e.key !== 'Escape') return;
  if ($('oc-bulk-progress-container')?.style.display === 'block') return;
  closeOcBulkModal();
}

export function closeOcBulkModal() {
  const modal = $('oc-bulk-modal');
  if (modal) {
    modal.style.display = 'none';
  }
  call.bulkPreselect = null;
  document.removeEventListener('keydown', ocBulkModalEscHandler);
}

export function renderOcBulkModalContent(retryMode = false) {
  const modal = $('oc-bulk-modal');
  if (!modal) return;

  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;

  const stage = $('oc-bulk-stage')?.value || 'selectionSent';
  const resendMode = $('oc-bulk-resend-toggle')?.checked || false;

  // Get eligible contributors — resend mode shows already-sent ones too
  let eligible = [];
  const whoAndWhatResult = whoAndWhat({ retryMode, proj, stage, resendMode, eligible });
  const { notReady, listHtml, tmpl, dl, previewSub, previewBody } = whoAndWhatResult;
  ({ eligible } = whoAndWhatResult);

  drawBulkWindow({ modal, stage, eligible, notReady, listHtml, tmpl, dl, previewSub, previewBody });
  // Ticked-rows mode starts with only some boxes checked — sync the count/button.
  if (call.bulkPreselect && eligible.length) ocBulkUpdateCount();
}

/** Who can be picked, and a look at the email. */
function whoAndWhat({ retryMode, proj, stage, resendMode, eligible }) {
  if (retryMode && _ocBulkFailedIds.length > 0) {
    // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
    const failedSet = new Set(_ocBulkFailedIds);
    eligible = proj.contributors.filter(c => c.email && failedSet.has(c.id));
  } else {
    eligible = ocBulkEligible_(proj, stage, resendMode);
  }
  const isChecked = (c) => retryMode || !call.bulkPreselect || call.bulkPreselect.has(c.id);
  // ⚡ Bolt Optimization: Replace chained .filter().some().length passes with O(1) Set lookups and a single imperative loop
  let notReady = 0;
  if (call.bulkPreselect && !retryMode) {
    const eligibleIds = new Set(eligible.map(c => c.id));
    for (const id of call.bulkPreselect) {
      if (!eligibleIds.has(id)) {
        notReady++;
      }
    }
  }

  const listHtml = eligible.length > 0
    ? `<div style="display:flex;gap:6px;margin-bottom:8px;">
        <button type="button" style="font-size:12.5px;padding:2px 8px;background:transparent;border:1px solid var(--os-hair);color:var(--os-muted);border-radius:var(--os-r-field);cursor:pointer;" ${on.click('ocBulkSelectAll', true)}>Select all</button>
        <button type="button" style="font-size:12.5px;padding:2px 8px;background:transparent;border:1px solid var(--os-hair);color:var(--os-muted);border-radius:var(--os-r-field);cursor:pointer;" ${on.click('ocBulkSelectAll', false)}>Deselect all</button>
        <span style="font-size:12.5px;color:var(--os-muted);margin-left:auto;align-self:center;" id="oc-bulk-recipient-count">${eligible.length} recipient${eligible.length !== 1 ? 's' : ''}</span>
      </div>` +
    eligible.map(c => `
        <label class="oc-pick-row" style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--os-ink);cursor:pointer;padding:4px 0;border-radius:var(--os-r-field);transition:background 0.15s;">
          <input type="checkbox" class="oc-bulk-recipient-check" value="${c.id}" ${isChecked(c) ? 'checked' : ''} style="margin:0;cursor:pointer;" ${on.change('ocBulkUpdateCount')}>
          <span><strong>${escapeHtml(c.name || 'Unnamed')}</strong> <span style="color:var(--os-muted);">(${escapeHtml(c.email)})</span></span>
        </label>
      `).join('')
    : '<div style="font-size:13px;color:var(--os-muted);font-style:italic;padding:10px 0;">No eligible contributors found for this stage.</div>';

  const tmpl = proj.templates ? proj.templates[stage] : null;
  const dl = storageRead('lm-oc-last-deadline') || 'July 15th';
  const previewSub = tmpl ? tmpl.subject
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl) : '(no template saved)';
  const previewBody = tmpl ? tmpl.body
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl) : '';
  return { notReady, listHtml, tmpl, dl, previewSub, previewBody, eligible };
}

/** Draws the window. */
function drawBulkWindow({ modal, stage, eligible, notReady, listHtml, tmpl, dl, previewSub, previewBody }) {
  draw(modal, `
    <div class="card" style="width:94%;max-width:660px;max-height:90vh;overflow-y:auto;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-tile);padding:24px;box-shadow:var(--os-modal-shadow);position:relative;" ${on.click('$stop')}>
      <button type="button" class="modal-close-btn" ${on.click('closeOcBulkModal')} style="position:absolute;top:15px;right:15px;" aria-label="Close dialog" title="Close (Esc)">✕</button>
      
      <div style="font-family:var(--os-font);font-size:20px;font-weight:700;color:var(--os-ink);margin-bottom:4px;">✉ Send Bulk Pipeline Emails</div>
      <div style="font-size:13px;color:var(--os-muted);margin-bottom:18px;">Personalize and send stage emails to selected contributors.</div>

      <!-- Stage + Re-send Row -->
      <div style="display:grid;grid-template-columns:1fr auto auto;gap:12px;align-items:end;margin-bottom:14px;">
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:5px;">Pipeline Stage</label>
          <select id="oc-bulk-stage" ${on.change('onOcBulkStageChange', now('value'))} style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);">
            <option value="selectionSent" ${stage === 'selectionSent' ? 'selected' : ''}>Stage 1 — Selection Notice</option>
            <option value="cmykSent" ${stage === 'cmykSent' ? 'selected' : ''}>Stage 2 — Request Files (CMYK)</option>
            <option value="preorderSent" ${stage === 'preorderSent' ? 'selected' : ''}>Stage 3 — Pre-order Launch Info</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--os-second);cursor:pointer;white-space:nowrap;padding-bottom:4px;" title="Also show contributors who already received this stage email">
          <input type="checkbox" id="oc-bulk-resend-toggle" ${on.change('renderOcBulkModalContent')} style="cursor:pointer;">
          Re-send mode
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--os-second);cursor:pointer;white-space:nowrap;padding-bottom:4px;" title="Simulate sending without actually delivering any emails">
          <input type="checkbox" id="oc-bulk-simulate-toggle" style="cursor:pointer;">
          Simulate (Dry Run)
        </label>
      </div>

      <!-- Recipients -->
      <div style="margin-bottom:14px;">
        <div style="font-size:12.5px;color:var(--os-muted);font-weight:600;margin-bottom:6px;">Recipients</div>
        ${notReady ? `<div style="font-size:12.5px;color:var(--os-muted);margin-bottom:6px;">${notReady} of your ticked contributor${notReady === 1 ? ' isn’t' : 's aren’t'} at this stage, so ${notReady === 1 ? 'it’s' : 'they’re'} not listed.</div>` : ''}
        <div id="oc-bulk-recipients" style="max-height:170px;overflow-y:auto;border:1px solid var(--os-hair);border-radius:var(--os-r-field);padding:10px;background:var(--os-inset);display:flex;flex-direction:column;gap:2px;">
          ${listHtml}
        </div>
      </div>

      <!-- Reply-To, Delay & Deadline Row -->
      <div style="display:grid;grid-template-columns:1fr 120px 140px;gap:12px;align-items:end;margin-bottom:14px;">
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:5px;">Reply-To (optional)</label>
          <input id="oc-bulk-replyto" type="email" placeholder="e.g. hello@lyricalmyricalbooks.com" style="width:100%;padding:8px 12px;font-size:13px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:5px;">Deadline ({{date}})</label>
          <input id="oc-bulk-deadline" type="text" placeholder="e.g. July 15th" value="${escapeHtml(dl)}" ${on.input(['ocRemember', 'lm-oc-last-deadline', now('value')], ['ocUpdateBulkPreview'])} style="width:100%;padding:8px 12px;font-size:13px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:5px;">Delay</label>
          <select id="oc-bulk-delay" style="width:100%;padding:8px 10px;font-size:13px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);">
            <option value="0">No delay</option>
            <option value="1000" selected>1s between sends</option>
            <option value="2000">2s between sends</option>
            <option value="5000">5s between sends</option>
          </select>
        </div>
      </div>

      <!-- Template Preview -->
      <div style="margin-bottom:14px;border:1px solid var(--os-hair);border-radius:var(--os-r-field);overflow:hidden;">
        <div style="font-size:12.5px;font-weight:700;color:var(--os-muted);padding:8px 12px;background:rgba(255,255,255,0.03);border-bottom:1px solid var(--os-hair);">Template Preview (sample data)</div>
        <div style="padding:12px;max-height:120px;overflow-y:auto;">
          <div id="oc-bulk-preview-sub-container" style="font-size:13px;font-weight:700;color:var(--os-ink);margin-bottom:6px;">Subject: ${escapeHtml(previewSub)}</div>
          <div id="oc-bulk-preview-body-container" style="font-size:12.5px;color:var(--os-second);line-height:1.6;white-space:pre-wrap;">${previewBody}</div>
        </div>
        <div style="padding:8px 12px;border-top:1px solid var(--os-hair);background:rgba(255,255,255,0.02);">
          <span style="font-size:12.5px;color:var(--os-muted);">Tokens: <code style="background:rgba(255,255,255,0.06);padding:1px 5px;border-radius:var(--os-r-field);font-size:12.5px;">{{name}}</code> <code style="background:rgba(255,255,255,0.06);padding:1px 5px;border-radius:var(--os-r-field);font-size:12.5px;">{{photo}}</code> <code style="background:rgba(255,255,255,0.06);padding:1px 5px;border-radius:var(--os-r-field);font-size:12.5px;">{{creditName}}</code> <code style="background:rgba(255,255,255,0.06);padding:1px 5px;border-radius:var(--os-r-field);font-size:12.5px;">{{project}}</code> <code style="background:rgba(255,255,255,0.06);padding:1px 5px;border-radius:var(--os-r-field);font-size:12.5px;">{{date}}</code> — replace with per-contributor data</span>
        </div>
      </div>

      <!-- Test Email -->
      <div style="margin-bottom:16px;padding:10px 12px;background:rgba(255,255,255,0.02);border:1px dashed var(--os-hair);border-radius:var(--os-r-field);display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <span style="font-size:12.5px;color:var(--os-muted);font-weight:600;">Test Send</span>
        <input id="oc-bulk-test-email" type="email" placeholder="your@email.com" style="flex:1;min-width:140px;padding:6px 10px;font-size:13px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);">
        <button class="btn sm" ${on.click('sendOcBulkTestEmail')} ${tmpl ? '' : 'disabled'} title="Send the template to yourself using sample data">📨 Send test</button>
      </div>

      <!-- Progress Bar (Initially Hidden) -->
      <div id="oc-bulk-progress-container" style="display:none;margin-bottom:16px;">
        <div class="row-between" style="font-size:13px;color:var(--os-second);margin-bottom:6px;">
          <span id="oc-bulk-progress-text">Sending emails...</span>
          <strong id="oc-bulk-progress-pct">0%</strong>
        </div>
        <div style="width:100%;background:rgba(255,255,255,0.06);height:8px;border-radius:var(--os-r-field);overflow:hidden;border:1px solid var(--os-hair);">
          <div id="oc-bulk-progress-fill" style="width:0%;background:linear-gradient(90deg, var(--os-ink), var(--os-ink-hover));height:100%;transition:width 0.3s ease;"></div>
        </div>
        <div id="oc-bulk-console" style="font-family:var(--os-font);font-size:12.5px;background:var(--os-rail);color:#a9ffaf;padding:10px;border-radius:var(--os-r-field);max-height:120px;overflow-y:auto;margin-top:10px;border:1px solid #2a2a2a;line-height:1.5;"></div>
      </div>
      
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;" id="oc-bulk-actions">
        <button class="btn" ${on.click('closeOcBulkModal')}>Cancel</button>
        <button class="btn gold" id="oc-bulk-send-btn" ${on.click('sendOcBulkEmails', false)} ${eligible.length > 0 ? '' : 'disabled'}>✉ Send ${eligible.length > 0 ? eligible.length + ' Email' + (eligible.length !== 1 ? 's' : '') : 'Emails'}</button>
      </div>
    </div>`);
}

export function ocBulkSelectAll(checked) {
  document.querySelectorAll('.oc-bulk-recipient-check').forEach(cb => { cb.checked = checked; });
  ocBulkUpdateCount();
}

export function ocBulkUpdateCount() {
  const total = document.querySelectorAll('.oc-bulk-recipient-check').length;
  const checked = document.querySelectorAll('.oc-bulk-recipient-check:checked').length;
  const el = $('oc-bulk-recipient-count');
  if (el) el.textContent = `${checked} of ${total} selected`;
  const sendBtn = $('oc-bulk-send-btn');
  if (sendBtn) {
    sendBtn.disabled = checked === 0;
    sendBtn.textContent = `✉ Send ${checked} Email${checked !== 1 ? 's' : ''}`;
  }
}

export async function sendOcBulkTestEmail() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const stage = $('oc-bulk-stage')?.value || 'selectionSent';
  const tmpl = proj.templates?.[stage];
  if (!tmpl) { showToast('No template found for this stage', 'warn'); return; }
  const testEmail = $('oc-bulk-test-email')?.value?.trim();
  if (!testEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testEmail)) {
    showToast('Enter a valid test email address', 'warn'); return;
  }
  const replyTo = $('oc-bulk-replyto')?.value?.trim() || '';
  const dl = $('oc-bulk-deadline')?.value || '';
  const subject = '[TEST] ' + tmpl.subject
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl);
  const body = tmpl.body
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl);
  try {
    showToast('Sending test email...');
    await sendSingleEmailViaBackend(testEmail, subject, body, replyTo);
    showToast('✓ Test email sent to ' + testEmail);
  } catch (e) {
    showToast('Test send failed: ' + e.message, 'err');
  }
}

export function onOcBulkStageChange(_val) {
  renderOcBulkModalContent();
}

export async function sendOcBulkEmails(_retryFailedOnly = false) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;

  const stage = $('oc-bulk-stage').value;
  const tmpl = proj.templates ? proj.templates[stage] : null;
  if (!tmpl) {
    showToast('Template not found for this stage. Save a template first.', 'err');
    return;
  }

  const replyTo = $('oc-bulk-replyto')?.value?.trim() || '';
  const delayMs = parseInt($('oc-bulk-delay')?.value || '1000', 10);
  const simulate = $('oc-bulk-simulate-toggle')?.checked || false;

  // Get checked recipients
  const checks = document.querySelectorAll('.oc-bulk-recipient-check:checked');
  const selectedIds = Array.from(checks).map(cb => cb.value);

  if (selectedIds.length === 0) {
    showToast('No recipients selected', 'warn');
    return;
  }

  // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
  const selectedIdsSet = new Set(selectedIds);
  const selectedRecs = proj.contributors.filter(c => selectedIdsSet.has(c.id));

  // Safety gate: a real (non-simulated) send goes to real inboxes and can't be
  // unsent, so always confirm first — recipient count + stage — and fold in any
  // blank merge-field warning so it's one decision, not a mid-send surprise.
  // The dialog is danger-styled so the safe (Cancel) button takes focus, and
  // the Simulate dry-run skips this entirely since it delivers nothing.
  if (await askToSend({ proj, stage, tmpl, simulate, selectedRecs })) return;

  // Show progress UI
  $('oc-bulk-progress-container').style.display = 'block';
  draw($('oc-bulk-actions'), `
    <button class="btn" id="oc-bulk-cancel-btn" ${on.click('cancelOcBulkSend')} style="background:rgba(239,68,68,0.1);color:var(--os-text-bad);border-color:rgba(239,68,68,0.3);">✕ Cancel</button>
  `);

  const consoleEl = $('oc-bulk-console');
  draw(consoleEl, simulate
    ? `<div style="color:#fbbf24;margin-bottom:4px;">[SIMULATION] Starting dry run · ${selectedRecs.length} recipient${selectedRecs.length !== 1 ? 's' : ''}</div>`
    : `<div style="color:#6b8cff;margin-bottom:4px;">Starting bulk send · ${selectedRecs.length} recipient${selectedRecs.length !== 1 ? 's' : ''} · ${delayMs > 0 ? delayMs / 1000 + 's delay' : 'no delay'}${replyTo ? ' · reply-to: ' + escapeHtml(replyTo) : ''}</div>`);

  // Append each line (insertAdjacentHTML) rather than `innerHTML +=`, which
  // re-read and rebuilt the whole log once per recipient.
  _ocBulkSendingActive = true;
  _ocBulkFailedIds = [];
  let successCount = 0;
  let failCount = 0;

  ({ successCount, failCount } = await sendEach({ proj, stage, tmpl, replyTo, delayMs, simulate, selectedRecs, consoleEl, successCount, failCount }));

  _ocBulkSendingActive = false;

  // Finish summary
  $('oc-bulk-progress-text').textContent = simulate
    ? `Simulation Done · ✓ ${successCount} simulated · 0 failed`
    : `Done · ✓ ${successCount} sent · ${failCount > 0 ? '✕ ' + failCount + ' failed' : '0 failed'}`;

  if (simulate) {
    consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#fbbf24;border-top:1px solid #2a2a2a;margin-top:6px;padding-top:6px;">Simulation Finished · ${successCount} emails simulated. No emails were sent.</div>`);
  } else {
    consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#6b8cff;border-top:1px solid #2a2a2a;margin-top:6px;padding-top:6px;">Finished · ${successCount} succeeded · ${failCount} failed</div>`);
  }
  consoleEl.scrollTop = consoleEl.scrollHeight;

  if (!simulate) {
    await _persistOpenCalls();
    screens.renderOpenCall();
  }

  // Show done actions — with retry button if there were failures (and not in simulation)
  const retryBtn = (_ocBulkFailedIds.length > 0 && !simulate)
    ? `<button class="btn" ${on.click('sendOcBulkEmails', true)} style="background:rgba(239,68,68,0.08);color:var(--os-text-bad);border-color:rgba(239,68,68,0.25);">↩ Retry ${_ocBulkFailedIds.length} Failed</button>`
    : '';
  draw($('oc-bulk-actions'), `
    ${retryBtn}
    <button class="btn gold" ${on.click('closeOcBulkModal')}>Done</button>
  `);
}

/** Asks before real emails go out. True when the answer was no. */
async function askToSend({ proj, stage, tmpl, simulate, selectedRecs }) {
  if (!simulate) {
    const dl = $('oc-bulk-deadline')?.value || '';
    const tmplText = (tmpl.subject || '') + '\n' + (tmpl.body || '');
    const issues = [];
    selectedRecs.forEach(c => {
      const missing = findUnfilledMergeFields(tmplText, c, { project: proj.title, date: dl });
      if (missing.length) issues.push({ who: c.name || c.email, missing });
    });

    const stageLabel = $('oc-bulk-stage')?.selectedOptions?.[0]?.text || stage;
    const n = selectedRecs.length;
    let msg = `Send ${n} real email${n === 1 ? '' : 's'} now for “${stageLabel}”?\n\nThey go to real inboxes and can't be unsent. Turn on “Simulate (Dry Run)” first if you only want to preview.`;
    if (issues.length) {
      const lines = issues.slice(0, 10).map(x => `• ${x.who} — ${x.missing.join(', ')}`).join('\n');
      const more = issues.length > 10 ? `\n…and ${issues.length - 10} more` : '';
      msg += `\n\n⚠ ${issues.length} recipient${issues.length === 1 ? '' : 's'} ${issues.length === 1 ? 'has' : 'have'} blank template fields — those spots will be empty:\n${lines}${more}`;
    }

    // Gmail enforces a daily send cap; if this batch exceeds what's left, the
    // overflow would silently fail mid-run. Warn up front. Best-effort — if the
    // quota can't be fetched (offline), don't block the send.
    if (hasBackend('mail', sheetsUrl)) {
      try {
        const info = await ocFetchMailSenderInfo();
        const remaining = info.remainingQuota;
        if (typeof remaining === 'number' && n > remaining) {
          msg += `\n\n⚠ Gmail can send only ${remaining} more email${remaining === 1 ? '' : 's'} today — the last ${n - remaining} would fail. Send the rest tomorrow.`;
        }
      } catch (_) { /* quota unavailable — proceed without the guard */ }
    }
    const proceed = await confirmDialog(msg, {
      title: issues.length ? 'Confirm send — blank fields' : 'Confirm send',
      okLabel: `Send ${n} email${n === 1 ? '' : 's'}`,
      cancelLabel: 'Cancel',
      danger: true
    });
    if (!proceed) return true;
  }
  return false;
}

/** Sends the email to each person in turn. */
async function sendEach({ proj, stage, tmpl, replyTo, delayMs, simulate, selectedRecs, consoleEl, successCount, failCount }) {
  for (let i = 0; i < selectedRecs.length; i++) {
    if (!_ocBulkSendingActive) {
      consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#fbbf24;">[CANCELLED] Stopped after ${i} of ${selectedRecs.length}.</div>`);
      break;
    }

    const c = selectedRecs[i];
    $('oc-bulk-progress-text').textContent = simulate
      ? `Simulating ${i + 1}/${selectedRecs.length} — ${c.name || c.email}...`
      : `Sending ${i + 1}/${selectedRecs.length} — ${c.name || c.email}...`;

    const dl = $('oc-bulk-deadline')?.value || '';
    const subject = ocMergeTemplate(tmpl.subject, c, { project: proj.title, date: dl });
    const body = ocMergeTemplate(tmpl.body, c, { project: proj.title, date: dl });

    try {
      if (simulate) {
        consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#a9ffaf;border-left:2px solid #a9ffaf;padding-left:8px;margin:8px 0 12px 0;text-align:left;line-height:1.5;background:rgba(255,255,255,0.02);padding:8px;border-radius:4px;">
          <strong>[SIMULATION] To:</strong> ${escapeHtml(c.email)} (${escapeHtml(c.name || 'Artist')})<br>
          <strong>Subject:</strong> ${escapeHtml(subject)}<br>
          <div style="color:var(--os-muted);margin-top:4px;white-space:pre-wrap;font-family:monospace;font-size:11px;background:rgba(0,0,0,0.2);padding:6px;border-radius:3px;">${escapeHtml(body.substring(0, 150))}${body.length > 150 ? '...' : ''}</div>
        </div>`);
        successCount++;
      } else {
        await ocSendStage_(c, stage, { subject, body, replyTo });
        successCount++;
        consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#a9ffaf;">✓ [${i + 1}/${selectedRecs.length}] ${escapeHtml(c.email)} (${escapeHtml(c.name || 'Artist')})</div>`);
      }
    } catch (err) {
      failCount++;
      _ocBulkFailedIds.push(c.id);
      consoleEl.insertAdjacentHTML('beforeend', `<div style="color:#f87171;">✕ [${i + 1}/${selectedRecs.length}] ${escapeHtml(c.email)}: ${escapeHtml(err.message)}</div>`);
    }

    // Update progress bar
    const pct = Math.round((i + 1) / selectedRecs.length * 100);
    $('oc-bulk-progress-pct').textContent = pct + '%';
    $('oc-bulk-progress-fill').style.width = pct + '%';
    consoleEl.scrollTop = consoleEl.scrollHeight;

    // Delay between sends (except after the last one)
    const actualDelay = simulate ? 100 : delayMs;
    if (actualDelay > 0 && i < selectedRecs.length - 1 && _ocBulkSendingActive) {
      await new Promise(res => setTimeout(res, actualDelay));
    }
  }
  return { successCount, failCount };
}

export function cancelOcBulkSend() {
  _ocBulkSendingActive = false;
  const cancelBtn = $('oc-bulk-cancel-btn');
  if (cancelBtn) { cancelBtn.disabled = true; cancelBtn.textContent = 'Cancelling...'; }
}

export function openOcBulkRemoveModal() {
  let modal = $('oc-bulk-remove-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'oc-bulk-remove-modal';
    modal.style.position = 'fixed';
    modal.style.inset = '0';
    modal.style.background = 'rgba(0, 0, 0, 0.75)';
    modal.style.backdropFilter = 'blur(8px)';
    modal.style.display = 'none';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.zIndex = '10000';
    document.body.appendChild(modal);
  }

  modal.style.display = 'flex';
  renderOcBulkRemoveModalContent();
}

export function closeOcBulkRemoveModal() {
  const modal = $('oc-bulk-remove-modal');
  if (modal) {
    modal.style.display = 'none';
  }
}

export function renderOcBulkRemoveModalContent() {
  const modal = $('oc-bulk-remove-modal');
  if (!modal) return;

  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;

  const eligible = proj.contributors || [];

  const listHtml = eligible.length > 0
    ? `<div style="display:flex;gap:6px;margin-bottom:8px;">
        <button type="button" style="font-size:12.5px;padding:2px 8px;background:transparent;border:1px solid var(--os-hair);color:var(--os-muted);border-radius:var(--os-r-field);cursor:pointer;" ${on.click('ocBulkRemoveSelectAll', true)}>Select all</button>
        <button type="button" style="font-size:12.5px;padding:2px 8px;background:transparent;border:1px solid var(--os-hair);color:var(--os-muted);border-radius:var(--os-r-field);cursor:pointer;" ${on.click('ocBulkRemoveSelectAll', false)}>Deselect all</button>
        <span style="font-size:12.5px;color:var(--os-muted);margin-left:auto;align-self:center;" id="oc-bulk-remove-count">0 selected</span>
      </div>
      <div id="oc-bulk-remove-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--os-hair);border-radius:var(--os-r-field);padding:10px;background:var(--os-inset);display:flex;flex-direction:column;gap:2px;">
      ` +
    eligible.map(c => `
        <label class="oc-pick-row oc-bulk-remove-item" data-name="${escapeHtml((c.name || '').toLowerCase())}" data-email="${escapeHtml((c.email || '').toLowerCase())}" style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--os-ink);cursor:pointer;padding:4px 0;border-radius:var(--os-r-field);transition:background 0.15s;">
          <input type="checkbox" class="oc-bulk-remove-check" value="${c.id}" style="margin:0;cursor:pointer;" ${on.change('ocBulkRemoveUpdateCount')}>
          <span><strong>${escapeHtml(c.name || 'Unnamed')}</strong> <span style="color:var(--os-muted);">(${escapeHtml(c.email || 'no email')})</span></span>
        </label>
      `).join('') + `</div>`
    : '<div style="font-size:13px;color:var(--os-muted);font-style:italic;padding:10px 0;">No contributors found in this project.</div>';

  draw(modal, `
    <div class="card" style="width:94%;max-width:500px;max-height:90vh;overflow-y:auto;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-tile);padding:24px;box-shadow:var(--os-modal-shadow);position:relative;" ${on.click('$stop')}>
      <button type="button" class="modal-close-btn" ${on.click('closeOcBulkRemoveModal')} style="position:absolute;top:15px;right:15px;" aria-label="Close dialog" title="Close (Esc)">✕</button>
      
      <div style="font-family:var(--os-font);font-size:20px;font-weight:700;color:var(--os-text-bad);margin-bottom:4px;">✕ Remove contributors</div>
      <div style="font-size:13px;color:var(--os-muted);margin-bottom:18px;">Select contributors to remove from the "${escapeHtml(proj.title)}" open call.</div>

      <!-- Search Box inside Modal -->
      ${eligible.length > 0 ? `
      <div style="margin-bottom:12px;">
        <input type="search" id="oc-bulk-remove-search" placeholder="Filter list by name or email..." ${on.input('ocBulkRemoveFilter', now('value'))} style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
      </div>
      ` : ''}

      <!-- Recipients/Contributors List -->
      <div style="margin-bottom:20px;">
        ${listHtml}
      </div>
      
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button class="btn" ${on.click('closeOcBulkRemoveModal')}>Cancel</button>
        <button class="btn danger-btn" id="oc-bulk-remove-btn-submit" ${on.click('executeOcBulkRemove')} disabled>✕ Remove selected</button>
      </div>
    </div>`);

  if (eligible.length > 0) {
    ocBulkRemoveUpdateCount();
  }
}

export function ocBulkRemoveSelectAll(checked) {
  document.querySelectorAll('.oc-bulk-remove-item').forEach(item => {
    if (item.style.display !== 'none') {
      const cb = item.querySelector('.oc-bulk-remove-check');
      if (cb) cb.checked = checked;
    }
  });
  ocBulkRemoveUpdateCount();
}

export function ocBulkRemoveUpdateCount() {
  const total = document.querySelectorAll('.oc-bulk-remove-check').length;
  const checked = document.querySelectorAll('.oc-bulk-remove-check:checked').length;
  const el = $('oc-bulk-remove-count');
  if (el) el.textContent = `${checked} of ${total} selected`;
  const removeBtn = $('oc-bulk-remove-btn-submit');
  if (removeBtn) {
    removeBtn.disabled = checked === 0;
    removeBtn.textContent = `✕ Remove Selected (${checked})`;
  }
}

export function ocBulkRemoveFilter(query) {
  const q = query.toLowerCase().trim();
  document.querySelectorAll('.oc-bulk-remove-item').forEach(item => {
    const name = item.getAttribute('data-name') || '';
    const email = item.getAttribute('data-email') || '';
    if (name.includes(q) || email.includes(q)) {
      item.style.display = 'flex';
    } else {
      item.style.display = 'none';
    }
  });
}

export async function executeOcBulkRemove() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;

  const checks = document.querySelectorAll('.oc-bulk-remove-check:checked');
  const selectedIds = Array.from(checks).map(cb => cb.value);

  if (selectedIds.length === 0) {
    showToast('No contributors selected', 'warn');
    return;
  }

  const ok = await confirmDialog(`They leave this open call for good. This can't be undone.`, { title: `Remove ${selectedIds.length} ${selectedIds.length === 1 ? 'contributor' : 'contributors'}?`, danger: true, okLabel: 'Remove' });
  if (!ok) return;

  // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
  const selectedIdsSet = new Set(selectedIds);
  proj.contributors = proj.contributors.filter(c => !selectedIdsSet.has(c.id));

  await _persistOpenCalls();
  closeOcBulkRemoveModal();
  screens.renderOpenCall();
  showToast(`Successfully removed ${selectedIds.length} contributor${selectedIds.length !== 1 ? 's' : ''}`);
}

export function ocUpdateBulkPreview() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const stage = $('oc-bulk-stage')?.value || 'selectionSent';
  const tmpl = proj.templates?.[stage];
  if (!tmpl) return;

  const dl = $('oc-bulk-deadline')?.value || '';
  const sub = tmpl.subject
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl);
  const body = tmpl.body
    .replace(/\{\{name\}\}/g, 'Alex Mercer')
    .replace(/\{\{photo\}\}/g, 'alex_artwork.jpg')
    .replace(/\{\{creditName\}\}/g, 'Alex Mercer')
    .replace(/\{\{project\}\}/g, proj.title)
    .replace(/\{\{date\}\}/g, dl);

  const subEl = $('oc-bulk-preview-sub-container');
  const bodyEl = $('oc-bulk-preview-body-container');
  if (subEl) subEl.textContent = 'Subject: ' + sub;
  if (bodyEl) bodyEl.textContent = body;
}
