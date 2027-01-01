// Customers: the newsletters kept here, drafts and sent, and the two lists that show them.
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { fmtD } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { unionById } from '../lib/unread-settings.js';
import { dayLeafHtml } from './bento.js';
import { _cloudRead, _readCloudList } from './customers-unsubscribed.js';

const CAMPAIGNS_KEY = 'lm-campaigns';
let CAMPAIGNS = [];
export const CAMPAIGN_REPLY_TO = 'lyricalmyricalbooks@gmail.com';

/** The newsletters kept here, drafts and sent. */
export const campaignsNow = () => CAMPAIGNS;

export async function loadCampaigns() {
  let data = null;
  try { data = await _readCloudList('campaigns'); } catch (_) { _cloudRead.campaigns = false; }
  data ||= readJson(CAMPAIGNS_KEY, []);
  if (Array.isArray(data)) {
    CAMPAIGNS = data;
  } else {
    CAMPAIGNS = [];
  }
}

// As the mailing list: until the saved newsletters have been read from the
// cloud, a save reads them first and keeps the ones only the cloud has.
export async function _persistCampaigns() {
  if (!_cloudRead.campaigns) {
    try {
      const saved = await _readCloudList('campaigns');
      if (Array.isArray(saved)) CAMPAIGNS = unionById(saved, CAMPAIGNS);
    } catch (_) {
      writeJson(CAMPAIGNS_KEY, CAMPAIGNS);
      showToast('Saved on this device only. Your saved newsletters could not be reached; try again when online.', 'warn', 6000);
      return;
    }
  }
  await cloud.saveSettings('campaigns', CAMPAIGNS);
  writeJson(CAMPAIGNS_KEY, CAMPAIGNS);
}

/** Keep one newsletter as a draft: a new one, or the one with this id. */
export async function keepCampaignDraft({ id = 'c-' + Date.now(), subject, body, segment, replyTo = CAMPAIGN_REPLY_TO }) {
  const camp = { id, subject, body, segment, replyTo, status: 'draft', createdAt: today(), stats: null };
  const idx = CAMPAIGNS.findIndex(c => c.id === id);
  if (idx >= 0) CAMPAIGNS[idx] = camp;
  else CAMPAIGNS.unshift(camp);
  await _persistCampaigns();
  renderCampaigns();
}

/** A newsletter that went out joins the list, in the place of its draft. */
export async function keepSentCampaign({ subject, body, segment, replyTo, draftId, total, success, failed }) {
  CAMPAIGNS = CAMPAIGNS.filter(c => c.id !== draftId);
  CAMPAIGNS.unshift({
    id: 'c-sent-' + Date.now(), subject, body, segment, replyTo, status: 'sent', createdAt: today(),
    sentAt: today() + ' ' + new Date().toTimeString().slice(0, 5), stats: { total, success, failed },
  });
  await _persistCampaigns();
  renderCampaigns();
}

/** `asked`: the owner has already said yes, on the assistant's own button. */
export async function deleteCampaign(id, { asked = false } = {}) {
  const ok = asked || await confirmDialog('It goes for good. Nobody is emailed.', { title: 'Delete this newsletter?', okLabel: 'Delete newsletter', danger: true });
  if (!ok) return;

  CAMPAIGNS = CAMPAIGNS.filter(c => c.id !== id);
  await _persistCampaigns();
  renderCampaigns();
  showToast('Campaign deleted');
}

export async function renderCampaigns() {
  const draftsList = $('campaign-drafts-list');
  const sentList = $('campaign-sent-list');
  if (!draftsList || !sentList) return;

  const drafts = CAMPAIGNS.filter(c => c.status === 'draft');
  const sent = CAMPAIGNS.filter(c => c.status === 'sent');

  draftsList.innerHTML = drafts.length
    ? drafts.map(c => `
      <div class="campaign-row">
        ${dayLeafHtml(c.createdAt)}
        <div class="campaign-info">
          <div class="campaign-title-row">
            <span class="campaign-subject">${escapeHtml(c.subject)}</span>
            <span class="pill amber" style="font-size:12.5px;">Draft</span>
          </div>
          <div class="campaign-meta-info">To: ${escapeHtml(c.segment)} · started ${escapeHtml(fmtD(c.createdAt))}</div>
        </div>
        <div class="campaign-row-tools">
          <button class="btn sm cust-action-btn" ${on.click('editCampaignDraft', String(c.id))}>Edit</button>
          <button class="btn sm cust-action-btn" ${on.click('deleteCampaign', String(c.id))}>Delete</button>
        </div>
      </div>
    `).join('')
    : `<div class="empty-state sys-empty" style="padding:2rem 1.5rem;">
        <div class="e-icon" aria-hidden="true">📝</div>
        <strong>No saved drafts</strong>
        <span>Newsletters you start but don’t send wait here.</span>
      </div>`;

  sentList.innerHTML = sent.length
    ? sent.map(c => `
      <div class="campaign-row is-sent">
        ${dayLeafHtml(c.sentAt || c.createdAt)}
        <div class="campaign-info">
          <div class="campaign-title-row">
            <span class="campaign-subject">${escapeHtml(c.subject)}</span>
            <span class="pill green" style="font-size:12.5px;">Sent</span>
          </div>
          <div class="campaign-meta-info">To: ${escapeHtml(c.segment)}${/ \d/.test(c.sentAt || '') ? ` · ${escapeHtml(String(c.sentAt).slice(11, 16))}` : ''}</div>
        </div>
        <div class="campaign-kpis">
          <div class="campaign-kpi-item">
            <span>Sent</span>
            <strong>${Number(c.stats ? c.stats.success : 0) || 0}</strong>
          </div>
          ${c.stats && c.stats.failed ? `
          <div class="campaign-kpi-item">
            <span style="color:var(--os-text-bad);">Failed</span>
            <strong style="color:var(--os-text-bad);">${Number(c.stats.failed) || 0}</strong>
          </div>` : ''}
          <button class="btn sm cust-action-btn" ${on.click('deleteCampaign', String(c.id))} title="Delete from history" aria-label="Delete campaign ${escapeHtml(c.subject || '')} from history" style="margin-left:8px;">✕</button>
        </div>
      </div>
    `).join('')
    : `<div class="empty-state sys-empty" style="padding:2rem 1.5rem;">
        <div class="e-icon" aria-hidden="true">📣</div>
        <strong>Nothing sent yet</strong>
        <span>Newsletters you send are listed here.</span>
      </div>`;
}
