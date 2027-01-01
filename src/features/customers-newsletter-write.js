// Customers: writing a newsletter: the form, its preview, and keeping it as a draft.
import { sheetsUrl } from '../core/sheet-address.js';
import { campaignFooterHtml } from '../lib/campaign-footer.js';
import { isCloudRoute } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';
import { CAMPAIGN_REPLY_TO, campaignsNow, keepCampaignDraft } from './customers-newsletters.js';

export function openCampaignWizard(presets = null) {
  if (presets) {
    $('c-draft-id').value = presets.draftId || '';
    $('c-subject').value = presets.subject || '';
    if (presets.email) {
      const segmentSel = $('c-segment');
      if (segmentSel) {
        const prevTemp = segmentSel.querySelector('option[data-temp="true"]');
        if (prevTemp) prevTemp.remove();

        const tempOpt = document.createElement('option');
        tempOpt.value = 'single-target:' + presets.email;
        tempOpt.textContent = `Single Recipient (${presets.email})`;
        tempOpt.setAttribute('data-temp', 'true');
        segmentSel.appendChild(tempOpt);
        segmentSel.value = tempOpt.value;
      }
    } else {
      $('c-segment').value = presets.segment || 'all-curated';
    }
    $('c-replyto').value = presets.replyTo || CAMPAIGN_REPLY_TO;
    $('c-body').value = presets.body || '';
    $('campaign-wizard-title').textContent = presets.title || 'New newsletter';
  } else {
    $('c-draft-id').value = '';
    $('c-subject').value = '';
    const segmentSel = $('c-segment');
    if (segmentSel) {
      const prevTemp = segmentSel.querySelector('option[data-temp="true"]');
      if (prevTemp) prevTemp.remove();
      segmentSel.value = 'all-curated';
    }
    $('c-replyto').value = CAMPAIGN_REPLY_TO;
    $('c-body').value = '';
    $('campaign-wizard-title').textContent = 'New newsletter';
  }
  $('campaign-wizard-card').style.display = 'block';
  updateCampaignPreview();
  updateCampaignModeStatus();
  window.scrollTo({ top: $('campaign-wizard-card').offsetTop - 20, behavior: 'smooth' });
}

export function closeCampaignWizard() {
  $('campaign-wizard-card').style.display = 'none';
}

export function updateCampaignModeStatus() {
  const isDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const forceMock = $('c-force-mock')?.checked;
  const dot = $('c-mode-indicator-dot');
  const text = $('c-mode-indicator-text');
  const row = document.querySelector('.campaign-mode-row');

  if (!dot || !text) return;

  if (row) {
    row.classList.remove('is-mock', 'is-warn', 'is-live');
  }

  if (forceMock) {
    dot.style.backgroundColor = 'var(--os-text-warn)';
    text.innerHTML = 'Practice run: nothing is sent';
    if (row) {
      row.classList.add('is-mock');
      row.style.background = 'var(--os-inset)';
      row.style.borderColor = 'var(--os-hair)';
    }
  } else if (isCloudRoute('mail')) {
    dot.style.backgroundColor = 'var(--os-text-good)';
    text.innerHTML = 'Ready: this goes out to real readers';
    if (row) {
      row.classList.add('is-live');
      row.style.background = 'var(--os-mint)';
      row.style.borderColor = 'var(--os-text-good)';
    }
  } else if (isDev && !sheetsUrl) {
    dot.style.backgroundColor = 'var(--os-text-warn)';
    text.innerHTML = 'Practice run: email is not connected, so nothing is sent';
    if (row) {
      row.classList.add('is-mock');
      row.style.background = 'var(--os-inset)';
      row.style.borderColor = 'var(--os-hair)';
    }
  } else if (!sheetsUrl) {
    dot.style.backgroundColor = 'var(--os-text-bad)';
    text.innerHTML = 'Email is not connected yet, so this cannot be sent';
    if (row) {
      row.classList.add('is-warn');
      row.style.background = 'var(--os-red)';
      row.style.borderColor = 'var(--os-text-bad)';
    }
  } else {
    dot.style.backgroundColor = 'var(--os-text-good)';
    text.innerHTML = `Ready: this goes out to real readers through your Google Sheet`;
    if (row) {
      row.classList.add('is-live');
      row.style.background = 'var(--os-mint)';
      row.style.borderColor = 'var(--os-text-good)';
    }
  }
}

export function onForceMockChange() {
  updateCampaignModeStatus();
}

export function insertTemplateTag(tag) {
  const textarea = $('c-body');
  if (!textarea) return;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = textarea.value;
  textarea.value = text.substring(0, start) + tag + text.substring(end);
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = start + tag.length;
  updateCampaignPreview();
}

export function updateCampaignPreview() {
  const subject = $('c-subject').value || 'No subject yet';
  const bodyVal = $('c-body').value || '';
  const previewPane = $('c-preview-pane');
  if (!previewPane) return;

  const formattedBody = escapeHtml(bodyVal)
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>')
    .replace(/\{\{name\}\}/g, '<strong>John Doe</strong>')
    .replace(/\{\{email\}\}/g, '<strong>john.doe@example.com</strong>');

  previewPane.innerHTML = `
    <div style="font-family: 'Outfit', 'Plus Jakarta Sans', 'Inter', sans-serif; background: #faf9f6; padding: 20px; border-radius: 8px;">
      <div style="background: white; border: 1px solid var(--os-hair); border-radius: 8px; padding: 24px; box-shadow: 0 4px 12px rgba(0,0,0,0.03);">
        <div style="font-size: 13px; color: #63605c; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-bottom: 16px;">
          <strong>Subject:</strong> ${escapeHtml(subject)}
        </div>
        <div style="font-size: 15px; color: #333; line-height: 1.6; min-height: 150px; white-space: pre-line;">
          ${formattedBody}
        </div>
        ${campaignFooterHtml(($('c-replyto')?.value || '').trim())}
      </div>
    </div>
  `;
}

export function onCampaignSegmentChange() {
  // Option to trigger recount of matching subscribers
}

export async function saveCampaignDraft() {
  const subject = $('c-subject').value.trim();
  const body = $('c-body').value.trim();
  const segment = $('c-segment').value;
  const replyTo = $('c-replyto').value.trim();
  const id = $('c-draft-id').value || undefined;

  if (!subject) { showToast('Subject line is required to save draft', 'warn'); return; }

  await keepCampaignDraft({ id, subject, body, segment, replyTo });
  closeCampaignWizard();
  showToast('✓ Campaign draft saved');
}

export async function editCampaignDraft(id) {
  const camp = campaignsNow().find(c => c.id === id);
  if (!camp) return;

  $('c-draft-id').value = camp.id;
  $('c-subject').value = camp.subject;
  $('c-segment').value = camp.segment;
  $('c-replyto').value = camp.replyTo || CAMPAIGN_REPLY_TO;
  $('c-body').value = camp.body;

  $('campaign-wizard-title').textContent = 'Edit Campaign Draft';
  $('campaign-wizard-card').style.display = 'block';
  updateCampaignPreview();
  window.scrollTo({ top: $('campaign-wizard-card').offsetTop - 20, behavior: 'smooth' });
}
