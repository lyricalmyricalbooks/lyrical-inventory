// One contributor, opened: their details, photos, next email and latest emails.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageGet } from '../data/device.js';
import { askScript } from '../data/sheet-script.js';
import { now, on } from '../lib/actions.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { fmtDateTime } from '../lib/dates.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import {
  findUnfilledMergeFields, OC_NUDGE_AFTER_DAYS, OC_STAGES, ocFieldWords, ocMergeTemplate, ocNextEmailKey, ocNudgeDue,
  ocNudgeTemplateKey, ocStageStates, ocTrimQuotedReply,
} from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { _isCustomerSuppressed, mailingListHas } from './customers.js';
import { _persistOpenCalls, ocActiveProject_, ocBlockedForAuthor_, ocEnsureTemplates_, ocList } from './opencall-state.js';
import {
  OC_INBOX_LABELS, OC_PROBLEM_LABELS, ocAddedOn_, ocAgo_, ocInitials, ocPlural_, ocRowStatus_, ocTemplateBodyHtml_,
} from './opencall-words.js';
import { sendSingleEmailViaBackend } from './send-email.js';

export async function ocTogglePhotoPick(cId, idx) {
  if (ocBlockedForAuthor_()) return;
  const c = ocList().find(x => x.id === cId);
  if (!c) return;
  const photosArr = Array.isArray(c.photos) ? c.photos : [];
  const p = photosArr[idx];
  if (!p) return;
  if (!Array.isArray(c.selectedPhotos)) c.selectedPhotos = [];
  const at = c.selectedPhotos.indexOf(p);
  const picking = at === -1;
  if (picking) c.selectedPhotos.push(p);
  else c.selectedPhotos.splice(at, 1);
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast(picking
    ? `★ Picked “${p}” — {{photo}} in emails now uses ${c.selectedPhotos.length > 1 ? 'the starred files' : 'this file'}`
    : `Unpicked “${p}”${c.selectedPhotos.length ? '' : ' — {{photo}} falls back to all photos'}`,
    picking ? 'ok' : 'warn');
}
// Unsent quick replies, by contributor id — kept across redraws of the panel.
const _ocReplyDrafts = {};
// Gmail conversations already fetched for the panel: threadId -> { at, messages }.
const _ocThreadCache = new Map();
const _ocThreadInflight = new Map();
const OC_THREAD_FRESH_MS = 5 * 60 * 1000;

// The photo chips, with the star that curates which one {{photo}} names.
function ocPhotosHtml_(c) {
  const photosArr = c.photos || (c.photo ? c.photo.split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean) : []);
  const picks = Array.isArray(c.selectedPhotos) ? c.selectedPhotos : [];
  const pickStatus = photosArr.length > 1
    ? (picks.length
      ? `<span class="oc-pick-count" title="Emails reference only the starred photo(s)">★ ${picks.length}/${photosArr.length} picked</span>`
      : `<span class="oc-pick-hint" title="Click ☆ on the winning photo — {{photo}} in emails will use it instead of listing all ${photosArr.length}">☆ star the chosen photo</span>`)
    : '';
  return `
    <div class="oc-photo-row">
      ${photosArr.map((p, idx) => {
        const isPicked = picks.includes(p);
        return `
        <span class="oc-photo-chip ${isPicked ? 'picked' : ''}">
          <span class="oc-photo-pick ${isPicked ? 'on' : ''}" role="button" tabindex="0" aria-pressed="${isPicked}" ${on.click('ocTogglePhotoPick', String(c.id), idx)} data-keys title="${isPicked ? 'Unpick this photo' : 'Pick this photo — emails will reference it'}">${isPicked ? '★' : '☆'}</span>
          ${escapeHtml(p)}
          <span class="oc-photo-chip-remove" role="button" tabindex="0" ${on.click('ocRemovePhotoFromContributor', String(c.id), idx)} data-keys title="Remove photo" aria-label="Remove ${escapeHtml(p)}">✕</span>
        </span>`;
      }).join('')}
      ${photosArr.length ? '' : '<span class="oc-panel-meta">No photo files listed yet.</span>'}
      ${pickStatus}
      <button type="button" id="oc-add-photo-btn-${c.id}" class="oc-add-photo-trigger" ${on.click('ocShowPhotoField', c.id, true)}>＋ Add</button>
      <input id="oc-add-photo-input-${c.id}" class="oc-add-photo-input" type="text" placeholder="photo_file.jpg (Enter)" aria-label="New photo file name" ${on.keydown('ocPhotoFieldKey', now('event'), String(c.id))}>
    </div>`;
}

// The side panel: everything about one artist — what to do next, the
// clickable steps, photos, the Gmail conversation and the rarer actions.
export function ocPanelHtml_(c) {
  const proj = ocActiveProject_();
  const status = ocRowStatus_(c);
  const name = c.name || c.email || 'Unnamed';
  const proposals = (proj?.inbox || []).filter(p => p.contributorId === c.id);

  let mailStatusHtml = '';
  let mailActionsHtml = '';
  if (c.email) {
    const sup = _isCustomerSuppressed(c.email);
    if (sup) {
      mailStatusHtml = `<span class="oc-mail-badge sup">unsubscribed</span>`;
      mailActionsHtml = `<button type="button" class="btn sm" ${on.click('toggleCustomerSuppress', String(encodeURIComponent(c.email)))} title="Allow emailing this contributor again">Re-subscribe</button>`;
    } else {
      if (mailingListHas(c.email)) {
        mailStatusHtml = `<span class="oc-mail-badge on">✓ On newsletter list</span>`;
      } else {
        mailStatusHtml = `<span class="oc-mail-badge off">not on newsletter list</span>`;
        mailActionsHtml = `<button type="button" class="btn sm" ${on.click('addBuyerToMailingList', String(encodeURIComponent(c.email)))} title="Add to newsletter list">＋ Newsletter list</button>`;
      }
      mailActionsHtml += ` <button type="button" class="btn sm" ${on.click('toggleCustomerSuppress', String(encodeURIComponent(c.email)))} title="Stop all emails to this contributor">Unsubscribe</button>`;
    }
    if (c.undeliverable) {
      mailStatusHtml = `<span class="oc-mail-badge sup" title="${escapeHtml(OC_PROBLEM_LABELS.bounced.tip)}">⚠ Undeliverable</span> ` + mailStatusHtml;
      mailActionsHtml += ` <button type="button" class="btn sm" ${on.click('ocClearUndeliverable', String(c.id))} title="Clear the bounce flag (e.g. after correcting the address)">Clear bounce</button>`;
    }
  }

  const emailCell = c.email
    ? (_isCustomerSuppressed(c.email)
      ? `<span style="text-decoration:line-through;color:var(--os-muted);">${escapeHtml(c.email)}</span>`
      : `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>`)
    : '<span>no email</span>';

  let gmailLinksHtml = '';
  if (c.email && (c.gmailThreadId || c.creditThreadId || c.filesThreadId)) {
    const links = [];
    const link = (tid, label) => `<a href="https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(tid)}" target="_blank" rel="noopener" title="Open in Gmail">✉ ${label} ↗</a> <button type="button" class="oc-thread-preview" ${on.click('ocToggleInlineThread', String(c.id), String(tid), String(label))} title="Read the conversation here">👁 Read here</button>`;
    // Canonical thread: the conversation every stage email replies into.
    if (c.gmailThreadId) links.push(link(c.gmailThreadId, 'Conversation'));
    if (c.creditThreadId && c.creditThreadId !== c.gmailThreadId) links.push(link(c.creditThreadId, 'Credit reply'));
    if (c.filesThreadId && c.filesThreadId !== c.gmailThreadId) links.push(link(c.filesThreadId, 'Files reply'));
    gmailLinksHtml = `<span class="oc-gmail-links">${links.join('<span aria-hidden="true"> · </span>')}</span>`;
  } else if (c.email && c.selectionSent) {
    gmailLinksHtml = `<span class="oc-thread-warn" title="${escapeHtml(OC_PROBLEM_LABELS.noThread.tip)}">⚠ no linked conversation</span>`;
  }

  // What to do next. A reply Gmail found comes first: it's the freshest news
  // and approving it is what moves the artist on.
  let callout;
  if (proposals.length) {
    callout = `
      <div class="oc-panel-callout tone-found">
        <div class="oc-panel-headline">Gmail found ${proposals.length === 1 ? 'a reply' : `${proposals.length} replies`} — nothing changes until you approve</div>
        ${proposals.map(p => `
          <div class="oc-panel-found">
            <span>${OC_INBOX_LABELS[p.type] || escapeHtml(p.type)}${p.type === 'creditReceived' && p.creditName ? `: “${escapeHtml(p.creditName)}”` : ''}</span>
            <span class="oc-inline-actions">
              <button type="button" class="btn sm gold" ${on.click('ocApproveProposal', String(p.id))}>✓ Approve</button>
              <button type="button" class="btn sm" ${on.click('ocDismissProposal', String(p.id))}>Dismiss</button>
            </span>
          </div>`).join('')}
      </div>`;
  } else {
    const subs = {
      you: 'Nothing is sent until you review the email and press send.',
      warn: 'A reminder replies into the same conversation, so they see the original ask too.',
      artist: `Nothing to do yet. They move to “Reminders due” after ${OC_NUDGE_AFTER_DAYS} quiet days.`,
      alert: 'No emails can reach them until this is fixed.',
      done: 'Every step is done — nothing left to do.',
      muted: 'They asked not to be emailed. Re-subscribe them below if that changes.',
    };
    callout = `
      <div class="oc-panel-callout tone-${status.tone}">
        <div class="oc-panel-headline">${escapeHtml(status.text)}</div>
        <div class="oc-panel-sub">${subs[status.tone] || ''}</div>
        ${ocNextEmailPreviewHtml_(c, proj)}
        ${status.cta ? `<div>${status.cta.replace('btn sm', 'btn')}</div>` : ''}
      </div>`;
  }

  // Clickable steps — ticking one by hand is how the owner records something
  // that happened outside the app.
  const states = ocStageStates(c);
  const stateWord = { done: 'Done', you: 'Your move', artist: 'Waiting on them', todo: '' };
  const steps = OC_STAGES.map((st, i) => {
    const done = states[i] === 'done';
    return `
      <li><button type="button" class="oc-ladder-step is-${states[i]}" ${on.click('ocToggle', String(c.id), String(st.key))} aria-pressed="${done}" title="${done ? 'Mark “' + st.label + '” as not done' : 'Mark “' + st.label + '” as done'}">
        <span class="oc-ladder-dot" aria-hidden="true">${done ? '✓' : i + 1}</span>
        <span class="oc-ladder-label">${escapeHtml(st.label)}</span>
        <span class="oc-ladder-state">${stateWord[states[i]]}</span>
      </button></li>`;
  }).join('');

  const nudgeKey = ocNudgeTemplateKey(c);
  // Offered early here (before it's due); once due, the callout has it.
  const canNudge = nudgeKey && c.email && !c.undeliverable && !_isCustomerSuppressed(c.email) && !ocNudgeDue(c);
  const meta = [
    ocAddedOn_(c.createdAt),
    c.nudgeCount ? ocPlural_(c.nudgeCount, 'reminder') + ' sent' : '',
  ].filter(Boolean).join(' · ');

  return `
    <div class="oc-panel-head">
      <span class="oc-avatar" aria-hidden="true">${escapeHtml(ocInitials(c.name))}</span>
      <div class="oc-panel-who">
        <h3 class="oc-panel-name" id="oc-panel-title" tabindex="-1">${escapeHtml(name)}</h3>
        ${c.creditName ? `<div class="oc-credit-line">Credited as <strong>${escapeHtml(c.creditName)}</strong></div>` : ''}
        <div class="oc-email-row">${emailCell} ${mailStatusHtml}</div>
      </div>
      <button type="button" class="btn sm" ${on.click('openOcEditModal', String(c.id))} title="Edit contributor details">✎ Edit</button>
    </div>
    ${callout}
    <div class="oc-panel-sec">
      <div class="oc-panel-label">Steps · tap one to tick it by hand</div>
      <ol class="oc-ladder">${steps}</ol>
      ${meta ? `<div class="oc-panel-meta">${meta}</div>` : ''}
    </div>
    <div class="oc-panel-sec">
      <div class="oc-panel-label">Photos · the starred one goes in every email</div>
      ${ocPhotosHtml_(c)}
    </div>
    ${c.notes ? `<div class="oc-panel-sec"><div class="oc-panel-label">Note</div><div class="oc-note">${escapeHtml(c.notes)}</div></div>` : ''}
    <div class="oc-panel-sec">
      <div class="oc-panel-label">Conversation</div>
      ${c.gmailThreadId ? `<div id="oc-latest-${c.id}" class="oc-latest" aria-live="polite">${ocLatestEmailsHtml_(c, _ocThreadCache.get(c.gmailThreadId))}</div>` : ''}
      ${gmailLinksHtml || '<span class="oc-panel-meta">No Gmail conversation yet.</span>'}
      <div id="oc-inline-thread-${c.id}" class="oc-inline-thread-container" style="display:none;padding:12px;background:var(--os-inset);border-radius:var(--os-r-field);border:1px solid var(--os-hair);max-height:280px;overflow-y:auto;font-size:12px;text-align:left;"></div>
    </div>
    ${ocQuickReplyHtml_(c, proj)}
    <div class="oc-panel-foot">
      ${canNudge ? `<button type="button" class="btn sm" ${on.click('ocComposeNudge', String(c.id))} title="Send a friendly reminder, replying into their conversation">↻ Send a reminder now</button>` : ''}
      <button type="button" class="btn sm" id="oc-scan-single-${c.id}" ${on.click('ocScanRepliesSingle', String(c.id))} title="Check Gmail for replies from this artist only">📥 Check replies</button>
      ${mailActionsHtml}
      <button type="button" class="btn sm danger-btn" ${on.click('ocDelete', String(c.id))} title="Remove contributor">✕ Remove</button>
    </div>
    <button type="button" class="oc-text-link oc-panel-back" ${on.click('ocBackToRow', String(c.id))}>↑ Back to the list</button>`;
}

// ── Panel: the next email, the latest emails, and a quick reply ────────────

const OC_NEXT_EMAIL_LABELS = { selectionSent: 'Selection email', cmykSent: 'File request', preorderSent: 'Pre-order email', nudgeCredit: 'Reminder', nudgeFiles: 'Reminder' };

// A peek at the email the main button would send: its subject, its first
// lines with this artist's details filled in, and any blanks it would go
// out with — so a missing credit name shows up before the send screen.
function ocNextEmailPreviewHtml_(c, proj) {
  const key = ocNextEmailKey(c, { isSuppressed: _isCustomerSuppressed });
  if (!key || !proj) return '';
  ocEnsureTemplates_(proj);
  const tmpl = proj.templates?.[key];
  const label = OC_NEXT_EMAIL_LABELS[key] || 'Next email';
  if (!tmpl) {
    return `<div class="oc-next-email"><div class="oc-panel-label">Next email · ${label}</div><div class="oc-panel-meta">Uses the built-in wording — save your own under “Emails &amp; settings”.</div></div>`;
  }
  const savedDate = storageGet('lm-oc-last-deadline');
  const ctx = { project: proj.title, date: savedDate };
  const raw = (tmpl.subject || '') + '\n' + (tmpl.body || '');
  const asksForDate = key !== 'nudgeCredit' && key !== 'nudgeFiles' && raw.includes('{{date}}');
  // A step email asks for the deadline as it opens, so a blank date there
  // isn't a problem yet — say so instead of warning.
  const missing = findUnfilledMergeFields(raw, c, ctx).filter(f => !(f === 'date' && asksForDate));
  const subject = ocMergeTemplate(tmpl.subject || '', c, ctx);
  const html = ocMergeTemplate(ocTemplateBodyHtml_(tmpl.body), c, ctx);
  // Space out paragraphs and line breaks before flattening to one line, or
  // "Hi Ada,</p><p>Just…" reads as "Hi Ada,Just…".
  const spaced = html.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, ' $&');
  const text = (new DOMParser().parseFromString(spaced, 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
  const snippet = text.length > 170 ? text.slice(0, 170).replace(/\s\S*$/, '') + '…' : text;
  return `
    <div class="oc-next-email">
      <div class="oc-panel-label">Next email · ${label}</div>
      <div class="oc-next-subject">${escapeHtml(subject || '(no subject)')}</div>
      ${snippet ? `<div class="oc-next-body">${escapeHtml(snippet)}</div>` : ''}
      ${missing.length ? `<div class="oc-next-warn">⚠ Would go out with ${escapeHtml(ocFieldWords(missing).join(' and '))} blank — fill it in with ✎ Edit first.</div>` : ''}
      ${asksForDate && !savedDate ? '<div class="oc-panel-meta">You’ll be asked for a deadline date when you open it.</div>' : ''}
    </div>`;
}

// The last two emails in the artist's conversation, newest first, with any
// attachments ready to download.
function ocLatestEmailsHtml_(c, cached, note = '') {
  if (!hasBackend('gmail', sheetsUrl)) return '<span class="oc-panel-meta">Connect your Google Sheet to see their emails here.</span>';
  if (!cached) {
    return note
      ? `<span class="oc-panel-meta">${escapeHtml(note)}</span>`
      : '<span class="oc-panel-meta"><span class="spinner" aria-hidden="true"></span> Loading their latest emails…</span>';
  }
  const msgs = (cached.messages || []).slice(-2).reverse();
  if (!msgs.length) return '<span class="oc-panel-meta">No emails in this conversation yet.</span>';
  const artist = String(c.email || '').toLowerCase();
  return `
    ${msgs.map(msg => {
      const from = String(msg.from || '');
      const fromThem = artist && from.toLowerCase().includes(artist);
      const who = fromThem ? (c.name || c.email) : 'You';
      const body = ocTrimQuotedReply(msg.body);
      const short = body.length > 420 ? body.slice(0, 420).replace(/\s\S*$/, '') + '…' : body;
      return `
        <article class="oc-latest-msg ${fromThem ? 'is-them' : 'is-you'}">
          <div class="oc-latest-meta"><strong>${escapeHtml(who)}</strong><span>${escapeHtml(fmtDateTime(msg.date))}</span></div>
          <div class="oc-latest-body">${escapeHtml(short || '(no text)')}</div>
          ${(msg.attachments || []).length ? `<div class="oc-latest-files">${msg.attachments.map(att => `
            <button type="button" class="btn sm" ${on.click('downloadOcAttachment', String(msg.id), String(att.name), now('this'))} title="Download this attachment">📎 ${escapeHtml(att.name)} · ${Math.max(1, Math.round((att.size || 0) / 1024))} KB</button>`).join('')}</div>` : ''}
        </article>`;
    }).join('')}
    <div class="oc-latest-foot">
      <span class="oc-panel-meta">${cached.messages.length > 2 ? `Latest 2 of ${cached.messages.length} emails` : 'Whole conversation'} · checked ${escapeHtml(ocAgo_(new Date(cached.at).toISOString()))}</span>
      <button type="button" class="oc-text-link" ${on.click('ocRefreshLatestEmails', String(c.id))}>↻ Refresh</button>
    </div>`;
}

async function ocFetchThread_(threadId) {
  if (_ocThreadInflight.has(threadId)) return _ocThreadInflight.get(threadId);
  const job = (async () => {
    let data;
    if (isCloudRoute('gmail')) {
      data = await callCloud('gmail', 'getthreadcontent', { threadId });
    } else {
      data = await askScript(sheetsUrl, 'getThreadContent', { threadId });
    }
    if (data.error) throw new Error(data.error);
    const entry = { at: Date.now(), messages: Array.isArray(data.messages) ? data.messages : [] };
    _ocThreadCache.set(threadId, entry);
    return entry;
  })();
  _ocThreadInflight.set(threadId, job);
  try { return await job; } finally { _ocThreadInflight.delete(threadId); }
}

// Fill the panel's "latest emails" box. Fetched once and kept for a few
// minutes, so redrawing the panel (typing in search, ticking a box) never
// re-asks Gmail. Offline, it says so instead of spinning.
export async function ocLoadLatestEmails_(c, force = false) {
  const threadId = c?.gmailThreadId;
  if (!threadId || !hasBackend('gmail', sheetsUrl)) return;
  const paint = (cached, note) => {
    const box = $(`oc-latest-${c.id}`);
    if (box) draw(box, ocLatestEmailsHtml_(c, cached, note));
  };
  const cached = _ocThreadCache.get(threadId);
  if (cached && !force && Date.now() - cached.at < OC_THREAD_FRESH_MS) return;
  if (navigator.onLine === false) {
    if (!cached) paint(null, 'You’re offline — their emails will show here when you’re back online.');
    return;
  }
  if (force) paint(null);
  try {
    paint(await ocFetchThread_(threadId));
  } catch (err) {
    console.error('Failed to load latest emails:', err);
    paint(cached, cached ? '' : `Couldn’t load their emails (${err.message}). Try ↻ Refresh in a moment.`);
  }
}

export function ocRefreshLatestEmails(cId) {
  const c = ocList().find(x => x.id === cId);
  if (c) ocLoadLatestEmails_(c, true);
}

// A short free-text email to the artist — for anything the step emails don't
// cover. It replies into their conversation when there is one, so it reads
// as part of the same thread on their side.
function ocQuickReplyHtml_(c, proj) {
  const first = String(c.name || '').trim().split(/\s+/)[0] || 'them';
  if (!c.email) return '';
  if (_isCustomerSuppressed(c.email)) {
    return `<div class="oc-panel-sec"><div class="oc-panel-label">Write to ${escapeHtml(first)}</div><span class="oc-panel-meta">They unsubscribed, so the app won’t email them. Re-subscribe them first if they asked you to get in touch.</span></div>`;
  }
  const draft = _ocReplyDrafts[c.id] || '';
  const thread = c.gmailThreadId;
  return `
    <div class="oc-panel-sec oc-reply">
      <label class="oc-panel-label" for="oc-reply-${c.id}">Write to ${escapeHtml(first)}</label>
      ${thread ? '' : `<input id="oc-reply-subject-${c.id}" type="text" class="oc-reply-subject" placeholder="Subject" value="${escapeHtml(proj?.title || 'Open call')}" aria-label="Subject">`}
      <textarea id="oc-reply-${c.id}" class="oc-reply-box" rows="3" placeholder="A quick note — e.g. “Got your files, thank you!”" ${on.input('ocReplyDraft', String(c.id), now('value'))}>${escapeHtml(draft)}</textarea>
      ${c.undeliverable ? '<div class="oc-next-warn">⚠ Their last email bounced — fix the address with ✎ Edit or this may bounce too.</div>' : ''}
      <div class="oc-reply-foot">
        <span class="oc-panel-meta">${thread ? 'Replies into your conversation with them.' : 'Starts a new email; later step emails will reply into it.'}</span>
        <button type="button" class="btn sm gold" id="oc-reply-send-${c.id}" ${on.click('ocSendQuickReply', String(c.id))}>✉ Send</button>
      </div>
    </div>`;
}

export function ocReplyDraft(cId, text) {
  if (text) _ocReplyDrafts[cId] = text;
  else delete _ocReplyDrafts[cId];
}

export async function ocSendQuickReply(cId) {
  if (ocBlockedForAuthor_()) return;
  const proj = ocActiveProject_();
  const c = proj?.contributors.find(x => x.id === cId);
  if (!c || !c.email) return;
  const text = ($(`oc-reply-${cId}`)?.value || _ocReplyDrafts[cId] || '').trim();
  if (!text) { showToast('Write a message first', 'warn'); $(`oc-reply-${cId}`)?.focus(); return; }
  if (navigator.onLine === false) {
    showToast('⚠ You’re offline — your message is kept here. Send it when you’re back online.', 'warn');
    return;
  }
  if (!hasBackend('mail', sheetsUrl)) { showToast('⚠ Connect your Google Sheet or Cloud mail first to send emails', 'warn'); return; }
  const threadId = c.gmailThreadId || null;
  const subject = threadId ? `Re: ${proj.title}` : (($(`oc-reply-subject-${cId}`)?.value || '').trim() || proj.title);
  const ok = await confirmDialog(
    `Send this message to ${c.name || c.email} <${c.email}> now?\n\n“${text.length > 200 ? text.slice(0, 200) + '…' : text}”\n\nIt goes to a real inbox and can't be unsent.`,
    { title: 'Send message', okLabel: 'Send', cancelLabel: 'Cancel', danger: true });
  if (!ok) return;

  const btn = $(`oc-reply-send-${cId}`);
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  const html = escapeHtml(text).replace(/\n/g, '<br>');
  try {
    const resp = await sendSingleEmailViaBackend(c.email, subject, text, storageGet('lm-oc-replyto'), html, threadId, !threadId);
    delete _ocReplyDrafts[cId];
    // A brand-new email becomes their conversation, so step emails follow it.
    if (!threadId && resp?.threadId) {
      c.gmailThreadId = resp.threadId;
      await _persistOpenCalls();
    }
    if (c.gmailThreadId) _ocThreadCache.delete(c.gmailThreadId);
    screens.renderOcList();
    showToast(`✓ Message sent to ${c.name || c.email}`);
  } catch (err) {
    console.error('Quick reply failed:', err);
    showToast(`✕ Couldn’t send: ${err.message} — your message is still in the box`, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '✉ Send'; }
  }
}

export function ocHideInlineThread(cId) {
  $(`oc-inline-thread-${cId}`).style.display = 'none';
}

export async function ocToggleInlineThread(cId, threadId, title) {
  const container = $(`oc-inline-thread-${cId}`);
  if (!container) return;

  if (container.style.display === 'block' && container.dataset.currentThreadId === threadId) {
    container.style.display = 'none';
    return;
  }

  container.style.display = 'block';
  container.dataset.currentThreadId = threadId;
  draw(container, `
    <div style="display:flex;align-items:center;gap:6px;color:var(--os-muted);font-style:italic;padding:8px 0;">
      <span class="spinner"></span> Loading ${title}...
    </div>`);

  if (!hasBackend('gmail', sheetsUrl)) {
    draw(container, `<div style="color:var(--os-text-bad);padding:4px 0;">Connect Google Sheets first to preview Gmail threads.</div>`);
    return;
  }

  try {
    let data;
    if (isCloudRoute('gmail')) {
      data = await callCloud('gmail', 'getthreadcontent', { threadId });
    } else {
      data = await askScript(sheetsUrl, 'getThreadContent', { threadId });
    }
    if (data.error) throw new Error(data.error);

    if (!data.messages || data.messages.length === 0) {
      draw(container, `<div style="color:var(--os-muted);font-style:italic;padding:4px 0;">No messages found in this thread.</div>`);
      return;
    }

    const msgsHtml = data.messages.map((msg, idx) => {
      const isMe = msg.from.toLowerCase().includes('lyricalmyrical') || msg.from.toLowerCase().includes('me');
      const dateStr = fmtDateTime(msg.date);
      return `
        <div style="margin-bottom:12px;border-bottom:1px solid rgba(255,255,255,0.05);padding-bottom:8px;${idx === data.messages.length - 1 ? 'border-bottom:none;margin-bottom:0;padding-bottom:0;' : ''}">
          <div class="row-between" style="font-size:12.5px;color:var(--os-muted);margin-bottom:4px;">
            <strong style="${isMe ? 'color:var(--os-ink-hover);' : ''}">${escapeHtml(msg.from)}</strong>
            <span>${dateStr}</span>
          </div>
          <div style="white-space:pre-wrap;line-height:1.5;color:var(--os-second);font-family:inherit;background:rgba(255,255,255,0.01);padding:6px;border-radius:var(--os-r-field);border:1px solid rgba(255,255,255,0.02);">${escapeHtml(msg.body)}</div>
          ${msg.attachments && msg.attachments.length > 0 ? `
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
              ${msg.attachments.map(att => `
                <button type="button" class="pill gray" style="font-size:12.5px;padding:2px 6px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:var(--os-second);cursor:pointer;display:inline-flex;align-items:center;gap:4px;" ${on.click('downloadOcAttachment', String(msg.id), String(att.name), now('this'))} title="Click to download attachment">
                  📎 ${escapeHtml(att.name)} (${Math.round(att.size / 1024)} KB)
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>`;
    }).join('');

    draw(container, `
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--os-hair);padding-bottom:6px;margin-bottom:10px;">
        <strong style="color:var(--os-ink-hover);font-size:12.5px;">✉ ${title} Preview</strong>
        <button class="btn sm" ${on.click('ocHideInlineThread', String(cId))} style="padding:0 8px;height:20px;font-size:12.5px;margin:0;">Hide</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        ${msgsHtml}
      </div>`);
  } catch (err) {
    console.error('Failed to fetch Gmail thread:', err);
    draw(container, `<div style="color:var(--os-text-bad);padding:4px 0;">✕ Error: ${escapeHtml(err.message)}</div>`);
  }
}
