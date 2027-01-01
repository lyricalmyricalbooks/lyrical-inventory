// Customers: sending a newsletter: who gets it, a test copy, the paced sending, and trying one again.
import { calls, on } from '../lib/actions.js';
import { withCampaignFooter } from '../lib/campaign-footer.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { parseMarkdownToHtml } from '../lib/markdown.js';
import { confirmDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { buildCustomerList } from './customers-buyers.js';
import { mailingSubsArray } from './customers-mailing.js';
import { closeCampaignWizard } from './customers-newsletter-write.js';
import { CAMPAIGN_REPLY_TO, keepSentCampaign } from './customers-newsletters.js';
import { _isCustomerSuppressed } from './customers-unsubscribed.js';
import { sendSingleEmailViaBackend } from './send-email.js';

export function getSegmentRecipients(segmentName) {
  const allDiscovered = buildCustomerList();
  const curated = mailingSubsArray().filter(s => !_isCustomerSuppressed(s.email));

  if (segmentName.startsWith('single-target:')) {
    const email = segmentName.split(':')[1];
    if (_isCustomerSuppressed(email)) { showToast(`${email} has unsubscribed — not sending`, 'warn'); return []; }
    const existing = curated.find(s => s.email === email) || allDiscovered.find(c => c.email === email);
    return [{ name: existing?.name || '', email: email }];
  }

  if (segmentName === 'all-curated') {
    return curated;
  }
  if (segmentName === 'repeat') {
    return allDiscovered.filter(r => r.orders >= 2 && !_isCustomerSuppressed(r.email));
  }
  if (segmentName === 'high-spend') {
    return allDiscovered.filter(r => {
      let sum = 0;
      Object.keys(r.spend || {}).forEach(c => {
        const amt = r.spend[c] || 0;
        if (c === 'USD') sum += amt * 1.35;
        else if (c === 'EUR') sum += amt * 1.48;
        else if (c === 'GBP') sum += amt * 1.75;
        else sum += amt;
      });
      return sum >= 50 && !_isCustomerSuppressed(r.email);
    });
  }
  if (segmentName === 'all-discovered') {
    return allDiscovered.filter(r => !_isCustomerSuppressed(r.email));
  }
  return [];
}

export async function sendTestEmailCampaign() {
  const subject = $('c-subject').value.trim();
  const body = $('c-body').value.trim();
  const replyTo = $('c-replyto').value.trim();
  const testEmail = $('c-test-email').value.trim();

  if (!subject) { showToast('Subject line is required', 'warn'); return; }
  if (!testEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testEmail)) { showToast('Enter a valid test email address', 'warn'); return; }

  showToast('Sending test email...');
  try {
    const personalizedBody = body
      .replace(/\{\{name\}\}/g, 'Test Recipient')
      .replace(/\{\{email\}\}/g, testEmail);

    const out = withCampaignFooter(personalizedBody, replyTo, parseMarkdownToHtml);
    await sendSingleEmailViaBackend(testEmail, '[TEST] ' + subject, out.body, replyTo, out.htmlBody);
    showToast('✓ Test email sent successfully!');
  } catch (e) {
    showToast('Send failed: ' + e.message, 'err');
  }
}

// The send log grows one line per recipient. `innerHTML +=` re-read and rebuilt
// the whole log on every line (slower with each email sent), and swapped out the
// Retry line a retry in progress was about to update; insertAdjacentHTML appends.
let _campaignSendingActive = false;
let _campaignSendingIndex = 0;
let _campaignSendingRecipients = [];
let _campaignSuccessCount = 0;
let _campaignFailCount = 0;

export function cancelCampaignSending() {
  _campaignSendingActive = false;
  $('c-send-log-console').insertAdjacentHTML('beforeend', '<div style="color:var(--os-text-bad);">[CANCELLED] Sending process aborted by user.</div>');
  $('c-send-cancel-btn').disabled = true;
}

/** The same button once everything is sent: put it back to stopping the next send, and leave. */
export function closeCampaignSending() {
  const btn = $('c-send-cancel-btn');
  btn.dataset.action = calls('cancelCampaignSending');
  btn.textContent = '✕ Stop sending';
  $('c-send-overlay').classList.remove('active');
}

export async function sendCampaignLaunch() {
  const subject = $('c-subject').value.trim();
  const body = $('c-body').value.trim();
  const segment = $('c-segment').value;
  const replyTo = $('c-replyto').value.trim();
  const draftId = $('c-draft-id').value;

  if (!subject) { showToast('Subject line is required', 'warn'); return; }

  const recs = getSegmentRecipients(segment);
  if (!recs.length) { showToast('Selected segment has no recipients', 'warn'); return; }

  const invalidRecs = recs.filter(r => !r.email || !CAMPAIGN_EMAIL.test(r.email.trim()));

  if (invalidRecs.length > 0) {
    const invalidList = invalidRecs.map(r => `${r.name || 'Unnamed'} (${r.email || 'no email'})`).join(', ');
    const proceed = await confirmDialog(
      `These addresses don't work, so they won't get it:\n\n${invalidList.substring(0, 300)}${invalidList.length > 300 ? '...' : ''}\n\nEveryone else still will.`,
      { title: `${invalidRecs.length} ${invalidRecs.length === 1 ? 'address doesn\'t' : 'addresses don\'t'} work`, okLabel: 'Carry on without them', danger: true }
    );
    if (!proceed) return;
  }

  const ok = await confirmDialog('It goes out straight away, and a sent email can\'t be taken back.', { title: `Send this newsletter to ${recs.length} ${recs.length === 1 ? 'person' : 'people'}?`, okLabel: 'Send newsletter' });
  if (!ok) return;

  $('c-send-overlay').classList.add('active');
  $('c-send-progress-fill').style.width = '0%';
  $('c-send-progress-text').textContent = `Sending 0 of ${recs.length} emails...`;
  $('c-send-log-console').innerHTML = `<div>[START] Launching campaign to ${recs.length} recipients.</div>`;
  $('c-send-cancel-btn').disabled = false;

  _campaignSendingActive = true;
  _campaignSendingIndex = 0;
  _campaignSendingRecipients = recs;
  _campaignSuccessCount = 0;
  _campaignFailCount = 0;

  closeCampaignWizard();

  setTimeout(() => sendNextCampaignEmail(subject, body, replyTo, draftId), 100);
}

const CAMPAIGN_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** One reader's copy of a newsletter: their name in it, and the way to unsubscribe under it. */
async function sendCampaignEmail(rec, { subject, body, replyTo }) {
  const to = String(rec.email || '').trim();
  if (!CAMPAIGN_EMAIL.test(to)) throw new Error('Invalid email address format');
  const own = body.replace(/\{\{name\}\}/g, () => rec.name || 'Customer').replace(/\{\{email\}\}/g, () => to);
  const out = withCampaignFooter(own, replyTo, parseMarkdownToHtml);
  await sendSingleEmailViaBackend(to, subject, out.body, replyTo, out.htmlBody);
}

/**
 * The same newsletter sent from the assistant's own button. `recipients` is the list the owner saw counted.
 * `onStep(sent)` follows along. One address that fails never stops the rest; five in a row do, as then it is the
 * sending that is broken.
 */
export async function sendCampaignNow({ subject, body, segment, replyTo = CAMPAIGN_REPLY_TO, draftId = '', recipients, onStep }) {
  let success = 0, failed = 0, inARow = 0, problem = '';
  for (const rec of recipients) {
    try {
      await sendCampaignEmail(rec, { subject, body, replyTo });
      success++;
      inARow = 0;
    } catch (e) {
      console.error('Newsletter: one email was not sent', e);
      failed++;
      problem = e?.message || 'Send failed';
      if (++inARow === 5) break;
    }
    onStep?.(success);
  }
  if (success) await keepSentCampaign({ subject, body, segment, replyTo, draftId, total: recipients.length, success, failed: recipients.length - success });
  return { success, failed: recipients.length - success, tried: success + failed, problem };
}

export async function sendNextCampaignEmail(subject, body, replyTo, draftId) {
  if (!_campaignSendingActive) {
    finishCampaignSend(subject, body, replyTo, draftId, true);
    return;
  }

  if (_campaignSendingIndex >= _campaignSendingRecipients.length) {
    finishCampaignSend(subject, body, replyTo, draftId, false);
    return;
  }

  const rec = _campaignSendingRecipients[_campaignSendingIndex];
  const to = String(rec.email || '');
  const name = rec.name || 'Customer';

  $('c-send-progress-text').textContent = `Sending ${_campaignSendingIndex + 1} of ${_campaignSendingRecipients.length} emails...`;
  const pct = Math.round((_campaignSendingIndex / _campaignSendingRecipients.length) * 100);
  $('c-send-progress-fill').style.width = pct + '%';

  try {
    await sendCampaignEmail(rec, { subject, body, replyTo });
    _campaignSuccessCount++;
    $('c-send-log-console').insertAdjacentHTML('beforeend', `<div style="color:#a9ffaf;">✓ Sent to ${escapeHtml(to)} (${escapeHtml(name)})</div>`);
  } catch (e) {
    _campaignFailCount++;
    $('c-send-log-console').insertAdjacentHTML('beforeend', `<div style="color:#f87171;" class="campaign-log-fail" data-index="${_campaignSendingIndex}">✕ Failed for ${escapeHtml(to)}: ${escapeHtml(e.message)} <button class="btn sm" ${on.click('retryCampaignEmail', _campaignSendingIndex)} style="padding:2px 6px;font-size:10px;margin-left:8px;line-height:1.2;height:auto;width:auto;display:inline-block;background:rgba(255,255,255,0.15);border:1px solid rgba(255,255,255,0.3);color:white;cursor:pointer;">Retry</button></div>`);
  }

  const consoleEl = $('c-send-log-console');
  if (consoleEl) consoleEl.scrollTop = consoleEl.scrollHeight;

  _campaignSendingIndex++;
  setTimeout(() => sendNextCampaignEmail(subject, body, replyTo, draftId), 150);
}

export async function finishCampaignSend(subject, body, replyTo, draftId, wasAborted) {
  _campaignSendingActive = false;
  $('c-send-progress-fill').style.width = '100%';
  $('c-send-progress-text').textContent = wasAborted ? 'Sending stopped' : 'Campaign Completed!';

  $('c-send-log-console').insertAdjacentHTML('beforeend', `
    <div style="font-weight:bold;margin-top:8px;" id="c-send-finished-summary">[FINISHED] Success: ${_campaignSuccessCount} · Failed: ${_campaignFailCount}</div>
  `);

  const btn = $('c-send-cancel-btn');
  btn.textContent = '✕ Close';
  btn.disabled = false;
  btn.dataset.action = calls('closeCampaignSending');

  await keepSentCampaign({
    subject, body, segment: $('c-segment').value, replyTo, draftId,
    total: _campaignSendingRecipients.length, success: _campaignSuccessCount, failed: _campaignFailCount,
  });
  showToast(wasAborted ? 'Campaign send aborted' : '✓ Campaign sent successfully!');
}

export async function retryCampaignEmail(idx) {
  const rec = _campaignSendingRecipients[idx];
  if (!rec) return;

  const to = rec.email;
  const name = rec.name || 'Customer';
  const subject = $('c-subject').value.trim();
  const body = $('c-body').value.trim();
  const replyTo = $('c-replyto').value.trim();

  const consoleEl = $('c-send-log-console');
  if (!consoleEl) return;
  const failLines = consoleEl.querySelectorAll('.campaign-log-fail');
  let targetLine = null;
  for (const line of failLines) {
    if (parseInt(line.getAttribute('data-index')) === idx) {
      targetLine = line;
      break;
    }
  }

  if (targetLine) {
    targetLine.style.color = 'var(--os-muted)';
    targetLine.innerHTML = `⏳ Retrying for ${escapeHtml(to)}...`;
  }

  try {
    await sendCampaignEmail(rec, { subject, body, replyTo });

    _campaignSuccessCount++;
    _campaignFailCount--;

    if (targetLine) {
      targetLine.style.color = '#a9ffaf';
      targetLine.className = '';
      targetLine.innerHTML = `✓ Sent to ${escapeHtml(to)} (${escapeHtml(name)}) (Retried)`;
    }

    updateCampaignSendFinishedSummary();
  } catch (e) {
    if (targetLine) {
      targetLine.style.color = '#f87171';
      targetLine.innerHTML = `✕ Failed for ${escapeHtml(to)}: ${escapeHtml(e.message)} <button class="btn sm" ${on.click('retryCampaignEmail', idx)} style="padding:2px 6px;font-size:12.5px;margin-left:8px;line-height:1.2;height:auto;width:auto;display:inline-block;background:rgba(255,255,255,0.15);border:1px solid rgba(255,255,255,0.3);color:white;cursor:pointer;">Retry</button>`;
    }
  }
}

export function updateCampaignSendFinishedSummary() {
  const summaryEl = $('c-send-finished-summary');
  if (summaryEl) {
    summaryEl.innerHTML = `[FINISHED] Success: ${_campaignSuccessCount} · Failed: ${_campaignFailCount}`;
  }
}
