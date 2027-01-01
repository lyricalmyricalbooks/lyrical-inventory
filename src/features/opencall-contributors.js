// Adding, changing, ticking off and removing contributors, and their photos.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageSet } from '../data/device.js';
import { askScript } from '../data/sheet-script.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { downloadBlob } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { newContributor, OC_STAGES } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { suggestEmailTypo } from './customers.js';
import { ocQueueNextStep_ } from './opencall-send.js';
import { _persistOpenCalls, call, ocBlockedForAuthor_, ocList, ocStamp_ } from './opencall-state.js';

export let _ocNewContributorPhotos = [];

export function handleOcPhotoKeydown(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    addOcPhotoChip();
  }
}

export function addOcPhotoChip() {
  const input = $('oc-photo');
  if (!input) return;
  const val = input.value.trim();
  if (!val) return;

  const items = val.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean);
  items.forEach(item => {
    if (!_ocNewContributorPhotos.includes(item)) {
      _ocNewContributorPhotos.push(item);
    }
  });

  input.value = '';
  renderOcPhotoChips();
}

export function removeOcPhotoChip(idx) {
  _ocNewContributorPhotos.splice(idx, 1);
  renderOcPhotoChips();
}

export function renderOcPhotoChips() {
  const container = $('oc-photo-chips');
  if (!container) return;
  draw(container, _ocNewContributorPhotos.map((p, idx) => `
    <span class="oc-photo-chip">
      📷 ${escapeHtml(p)}
      <span class="oc-photo-chip-remove" ${on.click('removeOcPhotoChip', idx)} title="Remove photo">✕</span>
    </span>
  `).join(''));
}

/** The field for a new photo's file name, in place of its Add button (or back). */
export function ocShowPhotoField(cId, show) {
  const field = $(`oc-add-photo-input-${cId}`);
  field.style.display = show ? 'inline-block' : 'none';
  $(`oc-add-photo-btn-${cId}`).style.display = show ? 'none' : 'inline-flex';
  if (show) field.focus();
}

export function ocPhotoFieldKey(event, cId) {
  if (event.key === 'Enter') ocAddPhotoToContributor(cId, event.target.value);
  else if (event.key === 'Escape') ocShowPhotoField(cId, false);
}

export function ocShowThreadField(show) {
  $('oc-preview-thread-input-container').style.display = show ? 'block' : 'none';
}

/** Keeps a small setting on this device. */
export function ocRemember(key, value) {
  storageSet(key, value);
}

export async function ocAddPhotoToContributor(cId, photoName) {
  if (!photoName || !photoName.trim()) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c) return;

  if (!c.photos) {
    c.photos = c.photo ? c.photo.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean) : [];
  }

  const items = photoName.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean);
  let added = false;
  items.forEach(item => {
    if (!c.photos.includes(item)) {
      c.photos.push(item);
      added = true;
    }
  });

  if (added) {
    c.photo = c.photos.join(', ');
    await _persistOpenCalls();
    screens.renderOpenCall();
    showToast('Photo added');
  }
}

export async function ocRemovePhotoFromContributor(cId, photoIdx) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c) return;

  if (!c.photos) {
    c.photos = c.photo ? c.photo.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean) : [];
  }

  c.photos.splice(photoIdx, 1);
  c.photo = c.photos.join(', ');
  // A removed photo can't stay a starred pick.
  // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
  const photosSet = new Set(c.photos);
  if (Array.isArray(c.selectedPhotos)) c.selectedPhotos = c.selectedPhotos.filter(p => photosSet.has(p));
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('Photo removed');
}

export async function ocAdd() {
  if (ocBlockedForAuthor_()) return;
  const name = ($('oc-name')?.value || '').trim();
  const email = ($('oc-email')?.value || '').trim();
  if (!name && !email) { showToast('Enter a name or email', 'warn'); return; }

  const leftoverPhoto = ($('oc-photo')?.value || '').trim();
  let photos = [..._ocNewContributorPhotos];
  if (leftoverPhoto) {
    const items = leftoverPhoto.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean);
    items.forEach(item => {
      if (!photos.includes(item)) photos.push(item);
    });
  }

  const photoString = photos.join(', ');

  ocList().push(newContributor({ name, email, photo: photoString, photos, createdAt: today() }));

  if ($('oc-name')) $('oc-name').value = '';
  if ($('oc-email')) $('oc-email').value = '';
  if ($('oc-photo')) $('oc-photo').value = '';

  _ocNewContributorPhotos = [];

  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('Contributor added');
}

export async function ocToggle(id, key) {
  if (ocBlockedForAuthor_()) return;
  const c = ocList().find(x => x.id === id);
  if (!c) return;
  c[key] = !c[key];
  ocStamp_(c);
  // A receive-stage ticked on means the next email is ready — queue it in the
  // "Ready to send" outbox so it can go out in one approved batch.
  let queued = 0;
  const proj = call.data.projects[call.data.activeProjectId];
  if (proj && c[key] && (key === 'creditReceived' || key === 'filesReceived')) {
    queued = ocQueueNextStep_(proj, c);
  }
  await _persistOpenCalls();
  screens.renderOpenCall();
  // Immediate, non-blocking confirmation so a stage tick is never silent.
  const stageLabel = OC_STAGES.find(st => st.key === key)?.label || 'Stage';
  const who = c.name || c.email || 'contributor';
  showToast(
    c[key]
      ? `${stageLabel} ✓ marked done for ${who}${queued ? ' · next email queued in “Ready to send”' : ''}`
      : `${stageLabel} cleared for ${who}`,
    c[key] ? 'ok' : 'warn'
  );
}

export async function ocDelete(id) {
  if (ocBlockedForAuthor_()) return;
  const c = ocList().find(x => x.id === id);
  if (!c) return;
  const ok = await confirmDialog(`Remove ${c.name || c.email || 'this contributor'} from the open call?`, { danger: true, okLabel: 'Remove' });
  if (!ok) return;
  const list = ocList();
  const i = list.findIndex(x => x.id === id);
  if (i !== -1) list.splice(i, 1);
  await _persistOpenCalls();
  screens.renderOpenCall();
}

// ── ORDER RECORDING

let _lastOcCorrection = '';

export function checkOcEmailTypo(val) {
  const suggestEl = $('oc-add-email-correction');
  if (!suggestEl) return;
  const correction = suggestEmailTypo(val);
  if (correction) {
    _lastOcCorrection = correction;
    suggestEl.style.display = 'inline-block';
    suggestEl.className = 'email-suggest-correction';
    draw(suggestEl, `Did you mean <strong style="text-decoration:underline;">${escapeHtml(correction)}</strong>?`);
  } else {
    _lastOcCorrection = '';
    suggestEl.style.display = 'none';
  }
}

export function applyOcEmailCorrection() {
  const emailEl = $('oc-email');
  if (emailEl && _lastOcCorrection) {
    emailEl.value = _lastOcCorrection;
    _lastOcCorrection = '';
    const suggestEl = $('oc-add-email-correction');
    if (suggestEl) suggestEl.style.display = 'none';
    showToast('Email corrected!');
  }
}

export function openOcEditModal(cId) {
  let modal = $('oc-edit-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'oc-edit-modal';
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
  renderOcEditModalContent(cId);
}

export function closeOcEditModal() {
  const modal = $('oc-edit-modal');
  if (modal) modal.style.display = 'none';
}

export function renderOcEditModalContent(cId) {
  const modal = $('oc-edit-modal');
  if (!modal) return;

  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c) return;

  draw(modal, `
    <div class="card" style="width:94%;max-width:500px;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-tile);padding:24px;box-shadow:var(--os-modal-shadow);position:relative;" ${on.click('$stop')}>
      <button type="button" class="modal-close-btn" ${on.click('closeOcEditModal')} style="position:absolute;top:15px;right:15px;" aria-label="Close dialog" title="Close (Esc)">✕</button>
      
      <div style="font-family:var(--os-font);font-size:20px;font-weight:700;color:var(--os-ink);margin-bottom:4px;">✎ Edit contributor</div>
      <div style="font-size:13px;color:var(--os-muted);margin-bottom:18px;">Update artist details and internal notes.</div>
      
      <div style="display:flex;flex-direction:column;gap:12px;margin-bottom:20px;">
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Artist name</label>
          <input id="oc-edit-name" type="text" value="${escapeHtml(c.name || '')}" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Email address</label>
          <input id="oc-edit-email" type="email" value="${escapeHtml(c.email || '')}" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Credit Name (For credits index)</label>
          <input id="oc-edit-creditname" type="text" value="${escapeHtml(c.creditName || '')}" placeholder="e.g. ${escapeHtml(c.name || '')}" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Photos (comma-separated list)</label>
          <input id="oc-edit-photos" type="text" value="${escapeHtml((c.photos || []).join(', '))}" placeholder="e.g. photo1.jpg, photo2.jpg" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;">
        </div>
        
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Internal notes</label>
          <textarea id="oc-edit-notes" rows="3" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;font-family:inherit;resize:vertical;">${escapeHtml(c.notes || '')}</textarea>
        </div>
        
        <div>
          <label style="font-size:12.5px;color:var(--os-muted);font-weight:600;display:block;margin-bottom:4px;">Gmail Thread ID (For replying/tracking)</label>
          <input id="oc-edit-threadid" type="text" value="${escapeHtml(c.gmailThreadId || '')}" placeholder="e.g. 18f8c4a9d7e3b2a1" style="width:100%;padding:8px 12px;font-size:14px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:var(--os-r-field);box-sizing:border-box;font-family:monospace;">
        </div>
      </div>
      
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button class="btn" ${on.click('closeOcEditModal')}>Cancel</button>
        <button class="btn gold" ${on.click('saveOcContributor', String(c.id))}>Save changes</button>
      </div>
    </div>`);
}

export async function ocClearUndeliverable(cId) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c) return;
  c.undeliverable = false;
  delete c.bounceThreadId;
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('✓ Bounce flag cleared');
}

export async function saveOcContributor(cId) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c) return;

  const name = ($('oc-edit-name')?.value || '').trim();
  const email = ($('oc-edit-email')?.value || '').trim();
  const creditName = ($('oc-edit-creditname')?.value || '').trim();
  const notes = ($('oc-edit-notes')?.value || '').trim();
  const gmailThreadId = ($('oc-edit-threadid')?.value || '').trim();
  const photosStr = ($('oc-edit-photos')?.value || '').trim();

  c.name = name;
  c.email = email;
  c.creditName = creditName;
  c.notes = notes;
  c.gmailThreadId = gmailThreadId;

  c.photos = photosStr ? photosStr.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean) : [];
  c.photo = c.photos.join(', ');
  // Starred picks must stay a subset of the (possibly renamed) photo list.
  // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
  const photosSet = new Set(c.photos);
  if (Array.isArray(c.selectedPhotos)) c.selectedPhotos = c.selectedPhotos.filter(p => photosSet.has(p));

  await _persistOpenCalls();
  closeOcEditModal();
  screens.renderOpenCall();
  showToast('✓ Contributor updated');
}

export async function downloadOcAttachment(messageId, name, btnEl) {
  if (!hasBackend('gmail', sheetsUrl)) {
    showToast('Connect Google Sheets first to download attachments', 'warn');
    return;
  }

  const prevHtml = btnEl.innerHTML;
  btnEl.disabled = true;
  btnEl.innerHTML = '<span class="spinner" style="width:10px;height:10px;margin-right:4px;"></span> Downloading...';

  try {
    let data;
    if (isCloudRoute('gmail')) {
      data = await callCloud('gmail', 'getattachment', { messageId, name });
    } else {
      data = await askScript(sheetsUrl, 'getAttachment', { messageId, name });
    }
    if (data.error) throw new Error(data.error);

    if (!data.base64) throw new Error('No file content received');

    // Convert base64 to Blob and trigger download
    const byteCharacters = atob(data.base64);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    const blob = new Blob([byteArray], { type: data.mime || 'application/octet-stream' });

    downloadBlob(blob, name);

    showToast(`✓ Downloaded: ${name}`);
  } catch (err) {
    console.error('Attachment download failed:', err);
    showToast(`⚠ Download failed: ${err.message}`, 'err');
  } finally {
    btnEl.disabled = false;
    btnEl.innerHTML = prevHtml;
  }
}
