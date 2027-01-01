// Checking for replies by itself: the timer on the Google Sheet script, and who the emails are sent from.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { readJson, storageGet, storageRead, storageSet, writeJson } from '../data/device.js';
import { tellScript } from '../data/sheet-script.js';
import { now, on } from '../lib/actions.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { fmtDateTime } from '../lib/dates.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';
import { _ocScheduleCache, _ocScheduleCacheSet, _ocScheduleRequest, ocBlockedForAuthor_, ocPushSnapshot_, ocUiOpen_ } from './opencall-state.js';

export function ocAutomationHtml_(sched, lastScannedVal) {
  const open = ocUiOpen_('sender', false);
  const useResend = storageRead('lm-oc-use-resend') === 'true';
  const ocFromAlias = storageGet('lm-oc-fromalias');
  const ocFromName = storageGet('lm-oc-fromname');
  const scanDays = storageRead('lm-oc-scan-days') || '120';
  let ocAliasCache = [];
  ocAliasCache = readJson('lm-oc-alias-cache', []);
  const summary = [
    `from ${ocFromAlias || 'your Gmail'}`,
    sched.enabled ? `auto-check ${sched.minutes === 30 ? 'every 30 min' : 'hourly'}` : 'auto-check off',
  ].join(' · ');

  return `
    <div class="card oc-collapse-card oc-settings-card ${open ? 'open' : ''}">
      <div class="oc-collapse-head" role="button" tabindex="0" aria-expanded="${open}" ${on.click('ocToggleSection', 'sender')} data-keys>
        <div>
          <div class="oc-panel-title">⚙ Sending &amp; reply checking</div>
          <div class="oc-settings-sub">${escapeHtml(summary)}</div>
        </div>
        <span class="oc-collapse-chevron" aria-hidden="true">▾</span>
      </div>
      <div class="oc-collapse-body oc-auto-grid" style="display:${open ? 'grid' : 'none'};">
        <fieldset class="oc-fieldset">
          <legend>Checking for replies</legend>
          <label class="oc-field"><span>Look back</span>
            <select id="oc-scan-days" ${on.change('ocRemember', 'lm-oc-scan-days', now('value'))}>
              <option value="30" ${scanDays === '30' ? 'selected' : ''}>Last 30 days</option>
              <option value="60" ${scanDays === '60' ? 'selected' : ''}>Last 60 days</option>
              <option value="120" ${scanDays === '120' ? 'selected' : ''}>Last 120 days</option>
            </select>
          </label>
          <label class="oc-field" title="Runs the Gmail reply check on Google's servers on a timer — findings wait in “Replies to confirm”, and the digest emails you a summary. Works even when this app is closed.">
            <span>Check automatically (even with the app closed)</span>
            <select id="oc-sched-interval" ${on.change('ocSetServerSchedule')} ${hasBackend('gmail', sheetsUrl) ? '' : 'disabled'}>
              <option value="0" ${!sched.enabled ? 'selected' : ''}>Off</option>
              <option value="30" ${sched.enabled && sched.minutes === 30 ? 'selected' : ''}>Every 30 minutes</option>
              <option value="60" ${sched.enabled && sched.minutes === 60 ? 'selected' : ''}>Every hour</option>
            </select>
          </label>
          <label class="oc-check-line"><input type="checkbox" id="oc-sched-digest" ${sched.digest ? 'checked' : ''} ${hasBackend('gmail', sheetsUrl) ? '' : 'disabled'} ${on.change('ocSetServerSchedule')}> Email me a summary when something is found <span id="oc-sched-status" class="oc-sched-status">${sched.enabled ? '● on' : ''}</span></label>
          ${lastScannedVal ? `<div class="oc-last-scanned">Last checked: ${fmtDateTime(lastScannedVal)}</div>` : ''}
        </fieldset>
        <fieldset class="oc-fieldset">
          <legend>Who emails come from</legend>
          <label class="oc-field"><span>Send as</span>
            <input id="oc-from-alias" type="text" list="oc-alias-options" placeholder="default: your Gmail" value="${escapeHtml(ocFromAlias)}" ${on.input('ocSaveSenderConfig')}>
            <datalist id="oc-alias-options">${ocAliasCache.map(a => `<option value="${escapeHtml(a)}"></option>`).join('')}</datalist>
          </label>
          <label class="oc-field"><span>Display name (optional)</span>
            <input id="oc-from-name" type="text" placeholder="e.g. Lyricalmyrical Books" value="${escapeHtml(ocFromName)}" ${on.input('ocSaveSenderConfig')}>
          </label>
          <button type="button" class="btn sm" ${on.click('ocLoadSenderAliases')} ${hasBackend('mail', sheetsUrl) ? '' : 'disabled'}>↻ Load my Gmail aliases</button>
          <div class="oc-add-hint">Must be a verified Gmail “Send mail as” address (Gmail → Settings → Accounts). Sending from your own domain means fewer emails bounce or land in spam, and replies still thread. Leave blank to send from your Gmail.</div>
        </fieldset>
        <fieldset class="oc-fieldset">
          <legend>Developer sending (local only)</legend>
          <label class="oc-check-line"><input type="checkbox" id="oc-use-resend" ${on.change('ocToggleResend', now('checked'))} ${useResend ? 'checked' : ''}> Send through Resend on this computer</label>
          <div id="oc-resend-fields" style="display:${useResend ? 'flex' : 'none'};flex-direction:column;gap:8px;">
            <label class="oc-field"><span>Resend API key</span>
              <input id="oc-resend-key" type="password" placeholder="re_..." value="${escapeHtml(storageGet('lm-resend-api-key'))}" ${on.input('ocSaveResendConfig')}>
            </label>
            <label class="oc-field"><span>Sender email (verified)</span>
              <input id="oc-resend-from" type="email" placeholder="e.g. hello@yourdomain.com" value="${escapeHtml(storageGet('lm-resend-from'))}" ${on.input('ocSaveResendConfig')}>
            </label>
          </div>
          <div class="oc-add-hint">Only for testing on a developer machine. On the live site, sending goes through your connected Google account.</div>
        </fieldset>
      </div>
    </div>`;
}

export function ocToggleResend(checked) {
  storageSet('lm-oc-use-resend', checked ? 'true' : 'false');
  // The key/sender fields show and hide with the checkbox, in place.
  const fields = $('oc-resend-fields');
  if (fields) fields.style.display = checked ? 'flex' : 'none';
}

export function ocSaveResendConfig() {
  storageSet('lm-resend-api-key', $('oc-resend-key')?.value?.trim() || '');
  storageSet('lm-resend-from', $('oc-resend-from')?.value?.trim() || '');
}

export function ocSaveSenderConfig() {
  storageSet('lm-oc-fromalias', $('oc-from-alias')?.value?.trim() || '');
  storageSet('lm-oc-fromname', $('oc-from-name')?.value?.trim() || '');
}

export async function ocFetchMailSenderInfo() {
  if (isCloudRoute('mail')) {
    const data = await callCloud('mail', 'getmailsenderinfo');
    if (data?.error) throw new Error(data.error);
    return data;
  }
  if (!sheetsUrl) throw new Error('Google Sheet not connected');
  const data = await tellScript(sheetsUrl, 'getmailsenderinfo', {});
  if (data.error) throw new Error(data.error);
  return data;
}

/** Look for replies every so many minutes by itself (0 stops it). Answers how it now stands. */
export async function ocSaveSchedule_(minutes, digest) {
  // Fresh snapshot first, so the very first server run scans the right people.
  if (minutes > 0) await ocPushSnapshot_();
  return _ocScheduleCacheSet(await _ocScheduleRequest('set', { enabled: minutes > 0, minutes: minutes || 30, digest }));
}

export async function ocSetServerSchedule() {
  if (ocBlockedForAuthor_()) return;
  if (!hasBackend('gmail', sheetsUrl)) { showToast('Connect your Google Sheet first', 'warn'); return; }
  const minutes = parseInt($('oc-sched-interval')?.value || '0', 10);
  const digest = $('oc-sched-digest')?.checked || false;
  const statusEl = $('oc-sched-status');
  if (statusEl) statusEl.textContent = '…';
  try {
    const cfg = await ocSaveSchedule_(minutes, digest);
    if (statusEl) statusEl.textContent = cfg.enabled ? '● on' : '';
    showToast(cfg.enabled
      ? `✓ Server auto-scan every ${cfg.minutes} min${cfg.digest ? ' + email digest' : ''} — findings will wait in “Review scan results”`
      : 'Server auto-scan turned off');
  } catch (e) {
    console.error('Failed to update the scheduled scan:', e);
    if (statusEl) statusEl.textContent = '';
    showToast(isCloudRoute('gmail')
      ? `⚠ Could not update the schedule: ${e.message}. Check Settings › Cloud services.`
      : `⚠ Could not update the schedule: ${e.message}. Update your legacy Google Sheet script and try again.`, 'err');
    screens.renderOpenCall(); // snap the control back to the real cached state
  }
}

export async function ocRefreshScheduleStatus_() {
  try {
    const before = JSON.stringify(_ocScheduleCache());
    const data = await _ocScheduleRequest('status');
    const after = JSON.stringify(_ocScheduleCacheSet(data));
    // Only re-render when the server disagreed with the cache (e.g. the
    // schedule was changed from another device or the trigger was removed).
    if (before !== after && $('oc-sched-interval')) screens.renderOpenCall();
  } catch (_) { /* old script deployed or offline — control just shows the cache */ }
}

export async function ocLoadSenderAliases() {
  if (!hasBackend('mail', sheetsUrl)) { showToast('Connect your Google Sheet or Cloud mail first', 'warn'); return; }
  const btn = $('oc-from-alias') ? document.querySelector('[data-action*="ocLoadSenderAliases"]') : null;
  const prev = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Loading…'; }
  try {
    const info = await ocFetchMailSenderInfo();
    const aliases = Array.isArray(info.aliases) ? info.aliases : [];
    writeJson('lm-oc-alias-cache', aliases);
    const dl = $('oc-alias-options');
    if (dl) draw(dl, aliases.map(a => `<option value="${escapeHtml(a)}"></option>`).join(''));
    if (aliases.length) {
      showToast(`✓ Loaded ${aliases.length} alias${aliases.length === 1 ? '' : 'es'}. Default sender: ${info.primary || 'your Gmail'}`);
    } else {
      showToast(`No verified "Send as" aliases found — emails send from ${info.primary || 'your Gmail'}`);
    }
  } catch (e) {
    showToast(`Could not load aliases: ${e.message}`, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = prev; }
  }
}
