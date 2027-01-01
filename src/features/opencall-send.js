// Sending one contributor an email, looking at it first, and the queue of emails waiting to go.
import { switchTab } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageGet, storageRead, storageSet } from '../data/device.js';
import { now, on } from '../lib/actions.js';
import { hasBackend } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog, promptDialog } from '../lib/modal.js';
import { findUnfilledMergeFields, ocMergeTemplate, ocNudgeTemplateKey, ocOutboxAdditions, ocOutboxKey } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { _isCustomerSuppressed, openCampaignWizard, switchCustomersSubTab } from './customers.js';
import { ocFetchMailSenderInfo } from './opencall-schedule.js';
import {
  _persistOpenCalls, call, ocActiveProject_, ocBlockedForAuthor_, ocEnsureQueues_, ocEnsureTemplates_, ocStamp_,
  ocThreadForStage,
} from './opencall-state.js';
import { ocTemplateBodyHtml_ } from './opencall-words.js';
import { sendSingleEmailViaBackend } from './send-email.js';

export function ocQueueNextStep_(proj, c) {
  ocEnsureQueues_(proj);
  const additions = ocOutboxAdditions(c, proj.outbox, proj.outboxDismissed);
  if (additions.length) proj.outbox.push(...additions);
  return additions.length;
}

/**
 * Send one contributor one written email and tick its stage. A reminder moves no
 * stage: it only pauses the "needs a reminder" prompt for a few days. The thread
 * it used (a new one is captured for the first email) is remembered, so the next
 * email replies into the same conversation. Throws when it did not go.
 */
export async function ocSendStage_(c, stageKey, { subject, body, replyTo = '' }) {
  const threadId = ocThreadForStage(c, stageKey);
  const resp = await sendSingleEmailViaBackend(c.email, subject, body, replyTo, null, threadId, !threadId);
  if (stageKey.startsWith('nudge')) {
    c.lastNudgedAt = new Date().toISOString();
    c.nudgeCount = (c.nudgeCount || 0) + 1;
  } else {
    c[stageKey] = true;
    ocStamp_(c);
  }
  const usedThreadId = resp?.threadId || threadId;
  if (usedThreadId) c.gmailThreadId = usedThreadId;
}

// A friendly "still waiting on…" reply into the artist's conversation. It
// doesn't tick any stage — it just records that a reminder went out, so the
// app stops suggesting another one for a few days.
export function ocComposeNudge(cId) {
  if (ocBlockedForAuthor_()) return;
  const proj = ocActiveProject_();
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c || !c.email) return;
  const key = ocNudgeTemplateKey(c);
  if (!key) { showToast('Nothing to remind this artist about right now', 'warn'); return; }
  ocEnsureTemplates_(proj);
  const tmpl = proj.templates[key];
  const ctx = { project: proj.title, date: storageGet('lm-oc-last-deadline') };
  const subject = ocMergeTemplate(tmpl.subject, c, ctx);
  const body = ocMergeTemplate(ocTemplateBodyHtml_(tmpl.body), c, ctx);
  openOcEmailPreviewModal(cId, 'nudge', subject, body, c);
}

export async function ocOutboxRemove(eid) {
  if (ocBlockedForAuthor_()) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  ocEnsureQueues_(proj);
  const e = proj.outbox.find(x => x.id === eid);
  if (!e) return;
  proj.outboxDismissed[ocOutboxKey(e)] = new Date().toISOString();
  proj.outbox = proj.outbox.filter(x => x.id !== eid);
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('Removed — this stage won’t re-queue for that contributor', 'warn');
}

let _ocOutboxSendingActive = false;

export async function ocOutboxSendAll() {
  if (ocBlockedForAuthor_()) return;
  if (_ocOutboxSendingActive) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  ocEnsureQueues_(proj);
  const entries = [...proj.outbox];
  if (!entries.length) return;

  // Resolve every entry up front; rows with blank merge fields or no saved
  // template are held back rather than sent half-filled.
  const dl = storageGet('lm-oc-last-deadline');
  const ctx = { project: proj.title, date: dl };
  const jobs = [];
  const held = [];
  entries.forEach(e => {
    const c = proj.contributors.find(x => x.id === e.contributorId);
    const tmpl = proj.templates ? proj.templates[e.stageKey] : null;
    if (!c || !c.email) return;
    if (_isCustomerSuppressed(c.email)) { held.push({ c, why: 'unsubscribed, so it will not be emailed' }); return; }
    if (!tmpl) { held.push({ c, why: 'no template saved for this stage' }); return; }
    const missing = findUnfilledMergeFields((tmpl.subject || '') + '\n' + (tmpl.body || ''), c, ctx);
    if (missing.length) { held.push({ c, why: 'blank fields: ' + missing.join(', ') }); return; }
    jobs.push({ e, c, tmpl });
  });

  if (!jobs.length) {
    showToast(held.length ? `Nothing sendable — ${held[0].c.name || held[0].c.email}: ${held[0].why}` : 'Outbox is empty', 'warn');
    return;
  }

  // Same safety gate as the bulk sender: explicit confirm, blank-field
  // hold-backs called out, and the Gmail daily-quota guard.
  let msg = `Send ${jobs.length} queued email${jobs.length === 1 ? '' : 's'} now?\n\nEach uses its stage template and replies into the contributor's existing thread. They go to real inboxes and can't be unsent.`;
  if (held.length) {
    const lines = held.slice(0, 5).map(h => `• ${h.c.name || h.c.email} — ${h.why}`).join('\n');
    msg += `\n\n⚠ ${held.length} will be held back:\n${lines}${held.length > 5 ? '\n…' : ''}\nUse each row's “Review & send” to fix and send those individually.`;
  }
  if (hasBackend('mail', sheetsUrl)) {
    try {
      const info = await ocFetchMailSenderInfo();
      const remaining = info.remainingQuota;
      if (typeof remaining === 'number' && jobs.length > remaining) {
        msg += `\n\n⚠ Gmail can send only ${remaining} more email${remaining === 1 ? '' : 's'} today — the last ${jobs.length - remaining} would fail. Send the rest tomorrow.`;
      }
    } catch (_) { /* quota unavailable — proceed without the guard */ }
  }
  const proceed = await confirmDialog(msg, {
    title: 'Confirm send — outbox',
    okLabel: `Send ${jobs.length} email${jobs.length === 1 ? '' : 's'}`,
    cancelLabel: 'Cancel',
    danger: true
  });
  if (!proceed) return;

  _ocOutboxSendingActive = true;
  const btn = $('oc-outbox-sendall-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Sending…'; }
  const statusEl = $('oc-outbox-status');
  const replyTo = storageGet('lm-oc-replyto');
  let sent = 0;
  let failed = 0;
  try {
    for (let i = 0; i < jobs.length; i++) {
      const { e, c, tmpl } = jobs[i];
      if (statusEl) statusEl.textContent = `Sending ${i + 1}/${jobs.length} — ${c.name || c.email}…`;
      const subject = ocMergeTemplate(tmpl.subject, c, ctx);
      const body = ocMergeTemplate(tmpl.body, c, ctx);
      try {
        await ocSendStage_(c, e.stageKey, { subject, body, replyTo });
        proj.outbox = proj.outbox.filter(x => x.id !== e.id);
        sent++;
      } catch (err) {
        console.error('Outbox send failed:', err);
        failed++; // entry stays queued for retry
      }
      if (i < jobs.length - 1) await new Promise(r => setTimeout(r, 1000));
    }
  } finally {
    _ocOutboxSendingActive = false;
  }
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast(
    failed
      ? `Outbox: ✓ ${sent} sent · ✕ ${failed} failed (kept in the queue — retry with “Send all”)`
      : `✓ Outbox: all ${sent} email${sent === 1 ? '' : 's'} sent`,
    failed ? 'warn' : 'ok'
  );
}

export async function ocComposeStageEmail(cId, stageKey) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c || !c.email) return;

  let subject = '';
  let body = '';

  const tmpl = (proj.templates && proj.templates[stageKey]) || null;
  if (tmpl) {
    let dl = '';
    if (tmpl.subject.includes('{{date}}') || tmpl.body.includes('{{date}}')) {
      dl = await promptDialog('Which date should this email ask them to reply by? For example, July 15th.', storageRead('lm-oc-last-deadline') || 'July 15th', { title: 'Reply-by date', okLabel: 'Write the email' });
      if (dl === null) return; // Cancelled
      if (dl) storageSet('lm-oc-last-deadline', dl);
    }

    subject = ocMergeTemplate(tmpl.subject, c, { project: proj.title, date: dl || 'July 15th' });
    body = ocMergeTemplate(ocTemplateBodyHtml_(tmpl.body), c, { project: proj.title, date: dl || 'July 15th' });
  } else {
    if (stageKey === 'selectionSent') {
      subject = `[Selected] Lyricalmyrical Collective Open Call`;
      body = ocTemplateBodyHtml_(`Hi ${c.name || 'Artist'},\n\nCongratulations! Your work has been selected from our open call to be featured in our upcoming project. We're thrilled to include you!\n\nWe are now entering the layout phase and require one initial piece of info:\n1. The exact name you want to use in the credit index.\n\nPlease reply to this email to let us know.\n\nWarm regards,\nLyricalmyrical Books`);
    } else if (stageKey === 'cmykSent') {
      subject = `[Files Requested] Lyricalmyrical Open Call - ${proj.title}`;
      body = ocTemplateBodyHtml_(`Hi ${c.name || 'Artist'},\n\nWe are now preparing the print-ready files and require your high-resolution artwork.\n\nPlease send us your files (CMYK profile, 300 DPI, with 3mm bleed) as soon as possible.\n\nThank you again!\n\nWarm regards,\nLyricalmyrical Books`);
    } else if (stageKey === 'preorderSent') {
      subject = `[Pre-orders Open] Lyricalmyrical Collective Project - ${proj.title}`;
      body = ocTemplateBodyHtml_(`Hi ${c.name || 'Artist'},\n\nWe are thrilled to announce that pre-orders for the collective project are now officially open!\n\nAs selected contributor, you receive a special 50% discount on any number of copies. Use code LMBCOLLECTIVE at checkout:\nhttps://www.lyricalmyricalbooks.com/product/collective-photobook\n\nThank you for being part of this project!\n\nWarm regards,\nLyricalmyrical Books`);
    } else {
      subject = `Regarding Open Call - ${proj.title}`;
      body = ocTemplateBodyHtml_(`Hi ${c.name || 'Artist'},\n\n...`);
    }
  }

  openOcEmailPreviewModal(cId, stageKey, subject, body, c);
}

export function openOcEmailPreviewModal(cId, stageKey, subject, body, c) {
  window._ocPreviewSubject = subject;
  window._ocPreviewBody = body;

  $('oc-email-preview-modal')?.remove();

  const availableThreadId = c.gmailThreadId
    || (stageKey === 'cmykSent' ? c.creditThreadId
      : stageKey === 'preorderSent' ? c.filesThreadId
        : stageKey === 'nudge' ? (c.creditThreadId || c.filesThreadId)
          : null);

  const modal = document.createElement('div');
  modal.id = 'oc-email-preview-modal';
  modal.className = 'modal-backdrop';
  modal.style.display = 'flex';
  modal.style.alignItems = 'center';
  modal.style.justifyContent = 'center';
  modal.style.position = 'fixed';
  modal.style.inset = '0';
  modal.style.background = 'rgba(0,0,0,0.6)';
  modal.style.backdropFilter = 'blur(4px)';
  modal.style.zIndex = '1000';

  modal.innerHTML = `
    <div class="card" style="max-width:650px;width:90%;margin:0 auto;display:flex;flex-direction:column;box-shadow:var(--os-menu-shadow);border:1px solid var(--os-hair);">
      <div class="row-between" style="border-bottom:1px solid var(--os-hair);padding:14px 20px;background:var(--os-inset);">
        <div style="font-family:var(--os-font);font-size:16px;font-weight:700;color:var(--os-ink);">✉ Review Email to ${escapeHtml(c.name)}</div>
        <button type="button" class="btn sm" ${on.click('closeOcEmailPreviewModal')} style="padding:4px 8px;font-size:12px;" aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      
      <div style="padding:20px;display:flex;flex-direction:column;gap:12px;max-height:60vh;overflow-y:auto;">
        <div style="background:var(--os-inset);border:1px solid var(--os-hair);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:6px;font-size:13px;text-align:left;">
          <div><strong>To:</strong> ${escapeHtml(c.name)} &lt;${escapeHtml(c.email)}&gt;</div>
          <div style="border-top:1px solid var(--os-hair);padding-top:6px;word-break:break-all;"><strong>Subject:</strong> ${escapeHtml(subject)}</div>
        </div>
        
        <div style="font-size:11px;color:var(--os-muted);font-weight:600;text-align:left;">Email Body Preview</div>
        <div style="background:#ffffff;color:#000000;border:1px solid var(--os-hair);border-radius:6px;padding:20px;min-height:180px;overflow-y:auto;font-family:'Inter',sans-serif;font-size:14px;line-height:1.6;text-align:left;box-shadow:inset 0 1px 3px rgba(0,0,0,0.05);">
          <iframe sandbox="" referrerpolicy="no-referrer" title="Email body preview" srcdoc="${escapeHtml(body)}" style="width:100%;min-height:180px;border:0;background:#ffffff;"></iframe>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;text-align:left;border-top:1px solid var(--os-hair);padding-top:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="checkbox" id="oc-preview-reply-thread" ${availableThreadId ? 'checked' : ''} ${on.change('ocShowThreadField', now('checked'))} style="cursor:pointer;margin:0;">
            <label for="oc-preview-reply-thread" style="font-size:13px;color:var(--os-second);cursor:pointer;user-select:none;font-weight:600;">
              Reply to an email thread instead of starting a new email
            </label>
          </div>
          <div id="oc-preview-thread-input-container" style="display:${availableThreadId ? 'block' : 'none'};margin-left:22px;">
            <input id="oc-preview-thread-id" type="text" placeholder="Gmail Thread ID (e.g. 18f8c4a9d7e3b2a1)" value="${availableThreadId || ''}" style="width:100%;max-width:300px;padding:6px 10px;font-size:12px;background:var(--os-inset);color:var(--os-ink);border:1px solid var(--os-hair);border-radius:4px;box-sizing:border-box;font-family:monospace;">
            <span style="font-size:10px;color:var(--os-muted);display:block;margin-top:2px;">
              Replies to this thread via GmailApp (requires Google Sheets/Webhook connection).
            </span>
          </div>
        </div>
      </div>
      
      <div class="row-between" style="border-top:1px solid var(--os-hair);padding:14px 20px;background:var(--os-inset);justify-content:flex-end;gap:8px;">
        <button class="btn" ${on.click('closeOcEmailPreviewModal')}>Cancel</button>
        <button class="btn" ${on.click('ocPreviewModalEditInWizard', String(cId), String(stageKey))}>Edit in Wizard</button>
        <button id="oc-preview-send-btn" class="btn gold" ${on.click('ocPreviewModalSend', String(cId), String(stageKey))} style="font-weight:700;">Send Email</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
}

export function closeOcEmailPreviewModal() {
  $('oc-email-preview-modal')?.remove();
}

export async function ocPreviewModalSend(cId, stageKey) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c || !c.email) return;

  // Safety gate: confirm the real send so a stray click on "Send Email" can't
  // fire a live message. Danger-styled so Cancel is focused.
  const stageLabelMap = { selectionSent: 'Selection Notice', cmykSent: 'Request Files', preorderSent: 'Pre-order Info', nudge: 'reminder' };
  const okToSend = await confirmDialog(
    `Send this ${stageLabelMap[stageKey] || 'pipeline'} email to ${c.name || c.email} <${c.email}> now?\n\nIt goes to a real inbox and can't be unsent.`,
    { title: 'Confirm send', okLabel: 'Send email', cancelLabel: 'Cancel', danger: true }
  );
  if (!okToSend) return;

  const subject = window._ocPreviewSubject;
  const htmlBody = window._ocPreviewBody;
  // Let the browser's parser produce the text version; a tag-stripping regex
  // can leave half-tags behind in the plain-text copy.
  const plainBody = new DOMParser().parseFromString(htmlBody, 'text/html').body.textContent || '';
  const replyTo = storageGet('lm-oc-replyto');

  const replyThread = $('oc-preview-reply-thread')?.checked || false;
  const threadId = replyThread ? ($('oc-preview-thread-id')?.value || '').trim() : null;
  // Not replying into an existing thread = we're starting a new one; ask the
  // backend to remember it so every later stage replies into the same thread.
  const captureThread = !threadId;

  const sendBtn = $('oc-preview-send-btn');
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.innerHTML = '<span class="spinner" style="width:10px;height:10px;margin-right:4px;"></span>Sending...';
  }

  try {
    const resp = await sendSingleEmailViaBackend(c.email, subject, plainBody, replyTo, htmlBody, threadId, captureThread);
    if (stageKey === 'nudge') {
      // A reminder moves no stage — it just pauses the "needs a reminder"
      // prompt for this artist for a few days.
      c.lastNudgedAt = new Date().toISOString();
      c.nudgeCount = (c.nudgeCount || 0) + 1;
    } else {
      c[stageKey] = true;
      ocStamp_(c);
    }
    // Promote whichever thread this email used to the contributor's canonical
    // thread, so every subsequent stage email lands in the same conversation.
    const usedThreadId = (resp && resp.threadId) ? resp.threadId : threadId;
    if (usedThreadId) c.gmailThreadId = usedThreadId;
    await _persistOpenCalls();
    closeOcEmailPreviewModal();
    screens.renderOpenCall();
    showToast(stageKey === 'nudge' ? `✓ Reminder sent to ${c.name || c.email}` : `✓ Email sent successfully to ${c.name || c.email}!`);
  } catch (err) {
    console.error('Failed to send stage email:', err);
    showToast(`✕ Failed to send email: ${err.message}`, 'err');
  } finally {
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send Email';
    }
  }
}

export function ocPreviewModalEditInWizard(cId, _stageKey) {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c || !c.email) return;

  const subject = window._ocPreviewSubject;
  const htmlBody = window._ocPreviewBody;

  closeOcEmailPreviewModal();

  switchTab('customers');
  switchCustomersSubTab('campaign');

  openCampaignWizard({
    email: c.email,
    subject: subject,
    body: htmlBody,
    title: `Compose Pipeline Email (${c.email})`
  });
}
