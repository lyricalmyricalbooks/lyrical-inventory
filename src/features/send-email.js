// Sending one email through whichever mail service is connected.
import { parseMarkdownToHtml } from '../lib/markdown.js';
import { hasHtmlTag } from '../lib/html.js';
import { storageRead } from '../lib/safe-storage.js';
import { callCloud, isCloudRoute, makeIdempotencyKey } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { sheetsUrl } from '../core/sheet-address.js';

export async function sendSingleEmailViaBackend(to, subject, body, replyTo, htmlBody = null, threadId = null, captureThread = false, attachments = null) {
  const useResend = storageRead('lm-oc-use-resend') === 'true';
  const resendKey = storageRead('lm-resend-api-key') || '';
  const resendFrom = storageRead('lm-resend-from') || '';

  // Configured "send as" identity (a verified Gmail alias + display name) for
  // valid SPF/DKIM on a custom domain. Applied server-side only when the alias
  // is actually verified, so an empty/stale value is harmless.
  const fromAlias = storageRead('lm-oc-fromalias') || '';
  const fromName = storageRead('lm-oc-fromname') || '';

  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  // Replying into — or capturing — a Gmail thread only works through the Apps
  // Script Gmail webhook; a transactional provider (Resend) can't touch the
  // owner's Gmail threads. So when threading is involved, never route via Resend.
  const needsGmailThread = !!threadId || captureThread;
  const canUseLocalBackend = isLocal && (useResend || !sheetsUrl);
  const baseUrl = canUseLocalBackend ? 'http://localhost:8787' : '';

  let finalHtmlBody = htmlBody;
  let finalPlainBody = body;

  // Only a body with a real tag is HTML: a plain note saying "under <$20"
  // must keep its line breaks and every word after the '<'.
  if (hasHtmlTag(body) && !htmlBody) {
    finalHtmlBody = body;
    // Strip tags repeatedly: one pass can leave a tag behind when tags are
    // nested inside each other (e.g. "<scr<b>ipt>").
    let stripped = body, prev;
    do { prev = stripped; stripped = stripped.replace(/<[^>]*>/g, ''); } while (stripped !== prev);
    finalPlainBody = stripped.replace(/[<>]/g, '');
  } else if (!finalHtmlBody) {
    finalHtmlBody = parseMarkdownToHtml(body);
  }

  if (useResend && resendKey && resendFrom && !isLocal) {
    console.warn('Browser-stored Resend keys can only be used with the local backend. Falling back to the connected Google Apps Script sender.');
  }

  if (useResend && resendKey && resendFrom && isLocal && !needsGmailThread) {
    const res = await fetch(baseUrl + '/api/campaign/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (storageRead('lm-auth-token') || ''),
        'X-Resend-Api-Key': resendKey,
        'X-Resend-From': resendFrom
      },
      body: JSON.stringify({ to, subject, body: finalPlainBody, htmlBody: finalHtmlBody, replyTo, simulated: false, threadId })
    });
    if (!res.ok) {
      const errText = await res.text();
      let errMsg = 'Send failed';
      try {
        const errJson = JSON.parse(errText);
        errMsg = errJson.error || errMsg;
      } catch (_) {
        errMsg = errText || errMsg;
      }
      throw new Error(errMsg);
    }
    return await res.json();
  }

  const forceMock = $('c-force-mock')?.checked;
  if (forceMock || (canUseLocalBackend && !sheetsUrl)) {
    const res = await fetch(baseUrl + '/api/campaign/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (storageRead('lm-auth-token') || '')
      },
      body: JSON.stringify({ to, subject, body: finalPlainBody, htmlBody: finalHtmlBody, replyTo, simulated: true, threadId, captureThread })
    });
    if (!res.ok) throw new Error(await res.text());
    return await res.json();
  } else if (isCloudRoute('mail')) {
    const data = await callCloud(
      'mail',
      'sendcampaignemail',
      {
        to,
        subject,
        body: finalPlainBody,
        htmlBody: finalHtmlBody,
        replyTo,
        threadId,
        captureThread,
        fromAlias,
        fromName,
        attachments: attachments && attachments.length ? attachments : undefined,
      },
      { idempotencyKey: makeIdempotencyKey('mail') },
    );
    if (data?.error) throw new Error(data.error);
    return data;
  } else {
    if (!sheetsUrl) throw new Error('Google Sheets/Webhook not connected. Please connect your sheet first.');
    const payload = {
      version: 2,
      action: 'sendcampaignemail',
      payload: {
        to, subject, body: finalPlainBody, htmlBody: finalHtmlBody, replyTo, threadId, captureThread, fromAlias, fromName,
        // A file (currently just the invoice PDF on a payment reminder) to
        // attach — [{filename, mimeType, base64}]. Only the real Apps Script
        // path knows how to attach it (v43+); the local mock backend above
        // never sends real mail, so there's nothing worth wiring it into there.
        attachments: attachments && attachments.length ? attachments : undefined,
      }
    };
    const res = await fetch(sheetsUrl, {
      method: 'POST',
      mode: 'cors',
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Sheets connection failed');
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    return data;
  }
}
