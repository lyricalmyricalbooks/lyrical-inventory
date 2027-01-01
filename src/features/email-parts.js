// The parts of an email a receipt can be read from: its words, its attachments, or the email itself kept as a page.
// Decode quoted-printable + strip MIME headers + collapse HTML to text
import { _prepareReceiptUpload } from './receipt-ai.js';
import { escapeHtml } from '../lib/html.js';
import { mail } from './email-receipt-state.js';

export function parseEmlOrText(raw) {
  if (!raw) return '';
  let body = String(raw);
  // If it looks like a raw .eml (RFC 5322), drop headers up to first blank line
  if (/^[A-Za-z-]+:\s.+\r?\n/.test(body) && /\n\r?\n/.test(body)) {
    const idx = body.search(/\r?\n\r?\n/);
    if (idx > 0 && idx < body.length / 2) body = body.slice(idx).trim();
  }
  // Naive quoted-printable decode for =XX hex pairs and soft line breaks
  if (/=[0-9A-F]{2}/.test(body)) {
    try {
      body = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) =>
        String.fromCharCode(parseInt(h, 16))
      );
    } catch (_) { /* ignore */ }
  }
  // Collapse HTML to text if present
  if (/<\w+[^>]*>/.test(body)) {
    const doc = new DOMParser().parseFromString(body, 'text/html');
    body = doc.body?.textContent || body;
  }
  return body.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
}

export async function readReceiptFiles(files) {
  const out = []; // [{kind:'text'|'inline', text?, mime?, base64?, name}]
  for (const file of files) {
    const name = file.name || 'attachment';
    const isText = /^(text\/|message\/)/.test(file.type) ||
      /\.(eml|txt|html?|md)$/i.test(name);
    if (isText) {
      const txt = await file.text();
      out.push({ kind: 'text', text: parseEmlOrText(txt), name });
    } else {
      // Same shrink the single-receipt scan does. Attaching four phone photos
      // here used to send four full-size captures — tens of megabytes, minutes
      // of upload on a phone — and anything over GEMINI_SINGLE_ATTEMPT_BYTES
      // silently gave up the model fallback chain on top of that.
      const upload = await _prepareReceiptUpload(file);
      out.push({
        kind: 'inline',
        mime: upload.mime,
        base64: upload.base64,
        name
      });
    }
  }
  return out;
}

// Build a self-contained HTML receipt from an email that has no file
// attachment (e.g. an emailed HTML receipt like Anthropic/Stripe). Saving
// this means every imported expense gets a locally-viewable receipt in the
// ledger instead of showing "Missing".
export function _emailBodyToReceiptFile(email, item) {
  const subject = email.subject || item.description || item.vendor || 'Email receipt';
  const meta = [
    email.from ? `From: ${email.from}` : '',
    email.date ? `Date: ${email.date}` : '',
    item.reference ? `Reference: ${item.reference}` : ''
  ].filter(Boolean).map(escapeHtml).join('<br>');
  const bodyHtml = escapeHtml(email.body || '').replace(/\n/g, '<br>');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 18px;color:#1a1a1a;line-height:1.5;}
h1{font-size:18px;margin:0 0 4px;}.meta{color:#666;font-size:12px;margin-bottom:18px;border-bottom:1px solid #ddd;padding-bottom:12px;}
.body{font-size:13px;white-space:normal;}</style></head>
<body><h1>${escapeHtml(subject)}</h1><div class="meta">${meta}</div><div class="body">${bodyHtml}</div></body></html>`;
  const nameBase = (item.vendor || subject || 'receipt')
    .replace(/[^a-zA-Z0-9.\-_ ]/g, '').trim().slice(0, 60) || 'receipt';
  return new File([html], `${nameBase}.html`, { type: 'text/html' });
}

// Which of an email's PDF/image attachments are selected for scanning/saving.
// The preview drawer's checkboxes only exist once the drawer has been opened
// — so no checkboxes in the DOM means "all attachments", not "none".
// Otherwise the common select → extract flow (which never opens a preview)
// would silently drop every file.
export function _selectedFileParts(msgId, email) {
  const all = (email && email.fileParts) || [];
  const boxes = Array.from(document.querySelectorAll(`.email-att-cb-${msgId}`));
  if (boxes.length) {
    return boxes
      .filter(cb => cb.checked)
      .map(cb => all[parseInt(cb.getAttribute('data-idx'))])
      .filter(Boolean);
  }
  const excluded = mail.excludedAttachments[msgId];
  if (!excluded || !excluded.size) return all.slice();
  return all.filter((_, idx) => !excluded.has(idx));
}
