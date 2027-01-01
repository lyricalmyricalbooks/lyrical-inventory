/** Reading the receipts out of the ticked emails. */
import { fetchSheetsCapabilities } from './sheets-bridge.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { _friendlyScanError } from '../lib/gemini-quota.js';
import { needsReceiptAmount, receiptDraftRef } from '../lib/receipt-drafts.js';
import { receiptTextForAi } from '../lib/receipt-finder-client.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { on } from '../lib/actions.js';
import { mail } from './email-receipt-state.js';
import {
  inferReceiptCategory, normalizeReceiptDate, GEMINI_THINKING_SORT, _callAiForReceipts, RECEIPT_EXTRACTION_SCHEMA,
  RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES, _prepareReceiptUpload, _parseReceiptAmount, _parseReceiptJson,
} from './receipt-ai.js';
import { today } from '../lib/calendar-day.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { _gmailAction } from '../core/gmail-call.js';
import { _setManualDrafts } from './receipt-waiting.js';
import { parseEmlOrText, readReceiptFiles, _selectedFileParts } from './email-parts.js';
import { screens } from '../core/screens.js';

export function _buildReceiptPrompt() {
  const allowedCats = EXPENSE_CATEGORIES.join(' | ');
  return `You extract purchase receipts/invoices from a single email for bookkeeping.
Return JSON matching the provided schema: {"receipts":[…]}
Rules:
1. Include EVERY distinct purchase, payment, invoice, charge, or receipt — including subscriptions, ad spend, shipping labels, software, postage, services, and book printing. One row per receipt.
2. Skip pure shipping-tracking updates, marketing emails, password resets, statements/balances with no charge, payment requests, refunds (note refunds as negative amount).
3. Currency is the ISO 4217 code (e.g. USD, CAD, EUR, GBP, JPY). Default to CAD only if truly unknown.
4. Amount is the TOTAL paid including tax/shipping (number, no symbol). Use a dot decimal.
5. Date is when the charge was made (YYYY-MM-DD). If only month/day given, infer year from email context. If unsure, use today.
6. category must be one of: ${allowedCats}. Use "Other" only if nothing fits.
7. confidence is 0.0–1.0 reflecting how sure you are this is a real receipt.
8. If an attachment is a PDF/image of a receipt, extract from it directly.
9. Never omit a row because one field is unclear. If you cannot confidently determine the total amount, still return the row with your best reading of vendor, date and category, set amount to 0, and set confidence below 0.3. Only omit a row entirely when the email describes no purchase, payment or charge at all.
10. sourceSnippet is <= 240 chars of the original line(s) that justify the row.
If this email contains no purchase at all, return {"receipts":[]}.`;
}

// Run `worker` over `items` with at most `limit` in flight. Never rejects —
// each slot's outcome is captured so one bad email can't discard the rest.
export async function _runExtractionPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        try {
          out[i] = { ok: true, value: await worker(items[i], i) };
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          out[i] = { ok: false, error: e, item: items[i] };
        }
      }
    })
  );
  return out;
}

export async function _fetchEmailContent(msgId, signal) {
  if (mail.contents[msgId]) return mail.contents[msgId];
  const data = await _gmailAction(
    'getemailcontent',
    { id: msgId },
    'action=getEmailContent&id=' + encodeURIComponent(msgId),
    { signal },
  );
  if (!data || !data.ok) throw new Error(data.error || 'Failed to fetch content');
  mail.contents[msgId] = data.email;
  return data.email;
}

// Batch-fetch content for messages not already cached, chunked at 12 per
// Apps Script call (server-enforced cap). Collapses what used to be one
// Apps Script round-trip — with its own cold start — per selected email
// into a small handful of calls. Only used when the deployed Apps Script
// advertises `batchEmailContent`; older deployments fall through to
// _fetchEmailContent's one-at-a-time path inside the extraction pool.
export async function _batchFetchEmailContents(msgIds, signal) {
  const need = msgIds.filter(id => !mail.contents[id]);
  if (!need.length) return;
  const chunks = [];
  for (let i = 0; i < need.length; i += 12) chunks.push(need.slice(i, i + 12));
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const data = await _gmailAction(
        'getemailcontents',
        { ids: chunk },
        'action=getEmailContents&ids=' + encodeURIComponent(chunk.join(',')),
        { signal },
      );
      if (!data || !data.ok) return;
      (data.emails || []).forEach(email => { mail.contents[email.id] = email; });
    } catch (_) {
      // A chunk failure just means those messages fetch one-at-a-time later.
    }
  }));
}

// Turn base64 an attachment arrived as back into a File, so the shrink the
// scanner already has can be pointed at it. Returns null on anything that
// isn't decodable, and the caller then just uploads what it was given.
function _base64ToFile(base64, mime, name) {
  if (typeof atob !== 'function') return null;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name || 'attachment', { type: mime || 'application/octet-stream' });
  } catch (_) {
    return null;
  }
}

// A receipt photographed and emailed is still a phone photo, and it used to go
// up to the reader at full size. Shrink it once and hang the smaller copy off
// the attachment as `scanBase64`.
//
// Deliberately NOT written back over `base64`: those original bytes are what
// _saveDraftReceiptFiles archives into the receipts folder, and the copy the
// owner keeps for their taxes must stay the document the vendor actually sent —
// full resolution, original format, matching the filename it is saved under.
// Only the upload gets the shrunk version.
export async function _shrinkInlineAttachment(f) {
  if (!f || !f.base64 || f._shrunk) return;
  f._shrunk = true;
  if (!/^image\//.test(f.mime || '')) return;
  // Base64 runs about a third larger than the bytes it encodes, so this skips
  // decoding a small attachment only to find out it was not worth decoding.
  if (f.base64.length <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return;
  const file = _base64ToFile(f.base64, f.mime, f.name);
  if (!file || file.size <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return;
  try {
    const upload = await _prepareReceiptUpload(file);
    if (upload && upload.scaled && upload.base64) {
      f.scanBase64 = upload.base64;
      f.scanMime = upload.mime;
    }
  } catch (_) {
    // Leave scanBase64 unset — the upload falls back to the original bytes.
    // A slow scan beats a failed one.
  }
}

// The batch endpoint returns attachment metadata only (no base64) to keep the
// response small. Fetch bytes for just the attachments actually selected,
// in parallel, so a deselected multi-MB PDF never crosses the wire at all.
export async function _hydrateSelectedAttachmentBytes(msgId, files, signal) {
  const missing = files.filter(f => f && !f.base64);
  if (!missing.length) return;
  await Promise.all(missing.map(async (f) => {
    try {
      const data = await _gmailAction(
        'getattachment',
        { messageId: msgId, idx: f.idx != null ? f.idx : '', name: f.name || '' },
        'action=getAttachment&messageId=' + encodeURIComponent(msgId)
          + '&idx=' + encodeURIComponent(f.idx != null ? f.idx : '')
          + '&name=' + encodeURIComponent(f.name || ''),
        { signal },
      );
      if (data && data.ok && data.base64) f.base64 = data.base64;
    } catch (_) {
      // Leave f.base64 unset — the caller filters those out before uploading.
    }
  }));
}

// How much of one email body is worth sending. The old 80,000-character cap was
// a fifth of a novel per message: a newsletter-styled receipt carries pages of
// footer, unsubscribe boilerplate and legal text, and every one of those
// characters is paid for in reading time on a screen someone is waiting at.
const EMAIL_SCAN_BODY_HEAD = 18_000;
// The total is very often the last thing on the page, so the tail is kept
// rather than truncated away — cutting purely from the front would throw away
// the one figure the whole scan is for.
const EMAIL_SCAN_BODY_TAIL = 6_000;

export function _trimEmailBodyForScan(body) {
  const text = String(body || '');
  if (text.length <= EMAIL_SCAN_BODY_HEAD + EMAIL_SCAN_BODY_TAIL) return text;
  return text.slice(0, EMAIL_SCAN_BODY_HEAD)
    + '\n[… middle of this email omitted …]\n'
    + text.slice(-EMAIL_SCAN_BODY_TAIL);
}

// Map raw Gemini rows onto editable drafts. Nothing is discarded any more —
// a row Gemini couldn't price keeps its place, flagged and unchecked, the
// same "read confidently or leave it blank and flag it" rule postage-intake.js
// already enforces for shipping labels. A receipt that silently vanished
// because one field was unclear is indistinguishable from a receipt that was
// never scanned at all; this way the owner sees it and decides.
export function _draftsFromReceiptRows(rows, msgId) {
  const list = Array.isArray(rows) ? rows : [];
  const drafts = [];
  let flagged = 0;
  list.forEach((r, i) => {
    const parsedAmount = _parseReceiptAmount(r.amount);
    const amountUnknown = needsReceiptAmount({ amount: parsedAmount });
    const email = msgId ? mail.contents[msgId] : null;
    const draft = {
      vendor: String(r.vendor || '').trim(),
      description: String(r.description || r.vendor || 'Receipt').trim(),
      date: normalizeReceiptDate(r.date) || today(),
      amount: amountUnknown ? 0 : parsedAmount,
      amountUnknown,
      currency: String(r.currency || 'CAD').toUpperCase().slice(0, 3),
      reference: String(r.reference || '').trim(),
      category: EXPENSE_CATEGORIES.includes(r.category)
        ? r.category
        : inferReceiptCategory(r.vendor, r.description),
      sourceSnippet: String(r.sourceSnippet || '').slice(0, 240),
      emailSubject: email?.subject || '',
      emailFrom: email?.from || '',
      emailDate: email?.date || '',
      confidence: Number(r.confidence || 0.7),
      // An unpriced row must be a deliberate checkbox, never an automatic
      // import — the whole point of flagging it instead of dropping it.
      include: !amountUnknown,
      msgId: msgId || '',
      rowIndex: i,
      selectedAtts: (msgId && email) ? _selectedFileParts(msgId, email) : []
    };
    draft.ref = receiptDraftRef(draft, { totalForMsg: list.length });
    drafts.push(draft);
    if (amountUnknown) flagged++;
  });
  return { drafts, flagged };
}

// Live progress panel pinned above the drafts table, with a Cancel that works.
function _renderExtractProgress(state) {
  const wrap = $('email-receipt-results');
  if (!wrap) return;
  let panel = wrap.querySelector('[data-extract-progress]');
  if (!panel) {
    panel = document.createElement('div');
    panel.setAttribute('data-extract-progress', '1');
    panel.className = 'email-extract-progress';
    wrap.prepend(panel);
  }
  if (state.done) { panel.remove(); return; }
  const pct = state.total ? Math.round((state.completed / state.total) * 100) : 0;
  panel.innerHTML = `
    <div class="email-extract-progress-head">
      <span class="spinner" style="width:13px;height:13px;"></span>
      <span>Reading email ${Math.min(state.completed + 1, state.total)} of ${state.total}${state.found ? ` · ${state.found} receipt${state.found === 1 ? '' : 's'} found` : ''}</span>
      <button type="button" class="btn sm" ${on.click('cancelEmailReceiptExtraction')}>Cancel</button>
    </div>
    <div class="email-extract-progress-bar"><span style="width:${pct}%;"></span></div>`;
}

export function cancelEmailReceiptExtraction() {
  if (mail.readAbort) {
    mail.readAbort.abort();
    showToast('Extraction cancelled', 'warn');
  }
}

// One-line accounting of what happened, shown above the drafts table so a
// partial batch failure or a row that needs a figure is never invisible.
function _renderExtractSummary({ total, failures, alreadyImported, flaggedRows, truncated }) {
  const wrap = $('email-receipt-results');
  if (!wrap) return;
  const bits = [];
  if (alreadyImported) bits.push(`${alreadyImported} already imported, skipped`);
  if (failures && failures.length) bits.push(`${failures.length} of ${total} couldn't be read — <button type="button" class="btn sm" ${on.click('retryFailedEmailExtractions')}>Retry</button>`);
  if (flaggedRows) bits.push(`${flaggedRows} row${flaggedRows > 1 ? 's' : ''} need${flaggedRows > 1 ? '' : 's'} an amount before importing`);
  if (truncated) bits.push(`a response was truncated — some receipts on a busy email may be missing`);
  if (!bits.length) return;
  const banner = document.createElement('div');
  banner.className = 'email-extract-summary';
  banner.innerHTML = bits.join(' · ');
  wrap.prepend(banner);
  if (failures && failures.length) _lastFailedEmailIds = failures.map(f => f.item);
}

let _lastFailedEmailIds = [];
export function retryFailedEmailExtractions() {
  if (!_lastFailedEmailIds.length) return;
  mail.selectedIds = new Set(_lastFailedEmailIds);
  document.querySelectorAll('.gmail-email-cb').forEach(cb => {
    const id = cb.getAttribute('data-msg-id');
    cb.checked = mail.selectedIds.has(id);
    screens.toggleEmailRowSelection(id, cb.checked);
  });
  extractReceiptsFromEmailText();
}

export async function extractReceiptsFromEmailText() {
  const apiKey = TAX_CENTER.settings?.geminiKey;
  if (!anyAiReady(TAX_CENTER.settings)) { showToast('Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }
  if (!navigator.onLine) {
    showToast('Offline — reconnect to extract receipts', 'warn');
    return;
  }

  const btn = $('email-receipt-scan-btn');
  const prev = btn.textContent;
  const wrap = $('email-receipt-results');

  let parts = [];
  const prompt = _buildReceiptPrompt();

  if (await readPickedEmails({ apiKey, btn, prev, wrap, prompt })) return;

  parts.push({ text: prompt });

  if (await readPastedText({ btn, prev, wrap, parts })) return;

  if (wrap) draw(wrap, `<div style="font-size:13px;color:var(--os-muted);">Sending content to Gemini AI…</div>`);
  try {
    const out = await _callAiForReceipts(apiKey, parts, {
      schema: RECEIPT_EXTRACTION_SCHEMA,
      thinkingBudget: GEMINI_THINKING_SORT
    });
    const parsed = _parseReceiptJson(out?.text || '{}');
    const { drafts, flagged } = _draftsFromReceiptRows(parsed.receipts, '');

    _setManualDrafts(drafts);
    screens.renderEmailReceiptDrafts(mail.drafts);
    if (!drafts.length) {
      showToast('No receipts detected — check your pasted text or files.', 'warn');
    } else {
      showToast(`✓ Found ${drafts.length} receipt${drafts.length > 1 ? 's' : ''}${flagged ? ` (${flagged} need${flagged > 1 ? '' : 's'} an amount)` : ''}`);
    }
  } catch (e) {
    console.error('[email-receipt-import] Gemini failed', e);
    if (wrap) {
      console.error('[email-receipt-import] extraction failed', e);
      draw(wrap, `<div style="background:rgba(220,60,60,.08);border:1px solid rgba(220,60,60,.25);border-radius:var(--os-r-field);padding:10px 14px;font-size:13px;color:var(--os-text-bad);">Could not read these emails — ${escapeHtml(_friendlyScanError(e))}</div>`);
    }
    showToast('Could not extract receipts', 'err');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }
}

/** Reads the emails that were ticked in Gmail. */
async function readPickedEmails({ apiKey, btn, prev, wrap, prompt }) {
  if (mail.activeTab === 'gmail') {
    const msgIds = mail.selectedIds.size
      ? Array.from(mail.selectedIds)
      : Array.from(document.querySelectorAll('.gmail-email-cb:checked'))
        .map(cb => cb.getAttribute('data-msg-id'));
    if (!msgIds.length) {
      showToast('Select at least one email to extract drafts from', 'warn');
      return true;
    }

    // Emails already imported carry their message id on the expense, so this
    // is an exact skip — no tokens spent re-extracting last month's receipts.
    const importedMsgIds = new Set(
      (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
    );
    const todo = msgIds.filter(id => !importedMsgIds.has(id));
    const alreadyImported = msgIds.length - todo.length;
    if (!todo.length) {
      showToast(`All ${msgIds.length} selected email${msgIds.length === 1 ? ' is' : 's are'} already imported`, 'warn');
      return true;
    }

    mail.readAbort = new AbortController();
    const signal = mail.readAbort.signal;
    const timeoutId = setTimeout(() => mail.readAbort && mail.readAbort.abort(), 180000);

    if (btn) { btn.disabled = true; btn.textContent = 'Extracting…'; }
    if (wrap) wrap.innerHTML = '';

    const collected = [];
    const failures = [];
    let completed = 0;
    let flaggedRows = 0;
    let truncatedAny = false;
    _renderExtractProgress({ completed: 0, total: todo.length, found: 0 });

    // On a deployed Apps Script new enough to advertise it, fetch every
    // message's content in a handful of batched calls up front instead of
    // one call per message inside the pool below. Falls through silently on
    // an older deployment — _fetchEmailContent's per-message path still runs.
    try {
      const caps = await fetchSheetsCapabilities();
      if (caps && caps.batchEmailContent) {
        await _batchFetchEmailContents(todo, signal);
      }
    } catch (_) { /* fall back to per-message fetch below */ }

    try {
      await _runExtractionPool(todo, EMAIL_EXTRACT_CONCURRENCY, async (msgId) => {
        let rows;
        if (mail.readCache[msgId]) {
          rows = mail.readCache[msgId];
        } else {
          const email = await _fetchEmailContent(msgId, signal);
          const selected = _selectedFileParts(msgId, email);
          // The batch endpoint sends attachment metadata only — fetch bytes
          // for just the files actually selected, not everything on the
          // message.
          await _hydrateSelectedAttachmentBytes(msgId, selected, signal);
          // Shrink whatever arrived at full size. The older per-message
          // endpoint hands attachment bytes back inline, so hydration never
          // sees those — without this, only half the Gmail path got smaller.
          await Promise.all(selected.map(f => _shrinkInlineAttachment(f)));
          /** @type {import('../lib/vertex-chat.js').AiPart[]} */
          const emailParts = [
            { text: prompt },
            {
              text: `--- SUBJECT: "${email.subject}" FROM: ${email.from} DATE: ${email.date} ---\n`
                + _trimEmailBodyForScan(email.body)
            }
          ];
          for (const f of selected) {
            if (f && f.base64) {
              // The shrunk copy when there is one, the original otherwise.
              emailParts.push({
                inline_data: { mime_type: f.scanMime || f.mime, data: f.scanBase64 || f.base64 }
              });
            }
          }
          const out = await _callAiForReceipts(apiKey, emailParts, {
            signal,
            schema: RECEIPT_EXTRACTION_SCHEMA,
            thinkingBudget: GEMINI_THINKING_SORT
          });
          if (out.truncated) truncatedAny = true;
          rows = _parseReceiptJson(out.text || '{}').receipts || [];
          mail.readCache[msgId] = rows;
        }

        const { drafts, flagged } = _draftsFromReceiptRows(rows, msgId);
        flaggedRows += flagged;
        collected.push(...drafts);
        completed++;
        // Rows land as they arrive instead of after the whole batch.
        _setManualDrafts(collected);
        screens.renderEmailReceiptDrafts(mail.drafts);
        _renderExtractProgress({ completed, total: todo.length, found: collected.length });
        return drafts;
      }).then(results => {
        results.forEach(r => { if (r && !r.ok) failures.push(r); });
      });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        _renderExtractProgress({ done: true });
        if (btn) { btn.disabled = false; btn.textContent = prev; }
        mail.readAbort = null;
        clearTimeout(timeoutId);
        _setManualDrafts(collected);
        screens.renderEmailReceiptDrafts(mail.drafts);
        return true;
      }
      console.error('[email-receipt-import] extraction failed', e);
    } finally {
      clearTimeout(timeoutId);
      mail.readAbort = null;
    }

    _renderExtractProgress({ done: true });
    _setManualDrafts(collected);
    screens.renderEmailReceiptDrafts(mail.drafts);
    _renderExtractSummary({
      total: todo.length,
      failures,
      alreadyImported,
      flaggedRows,
      truncated: truncatedAny
    });

    if (btn) { btn.disabled = false; btn.textContent = prev; }
    if (collected.length) {
      showToast(`✓ Found ${collected.length} receipt${collected.length > 1 ? 's' : ''}`);
    } else if (!failures.length) {
      showToast('No receipts detected in the selected emails', 'warn');
    }
    return true;
  }
  return false;
}

/** Reads the text that was pasted. */
async function readPastedText({ btn, prev, wrap, parts }) {
  {
    const pasted = ($('email-receipt-source')?.value || '').trim();
    const fileInput = $('email-receipt-files');
    const files = Array.from(fileInput?.files || []);
    if (!pasted && !files.length) { showToast('Paste emails or attach files first', 'warn'); return true; }

    if (btn) btn.disabled = true;
    btn.textContent = 'Extracting…';
    if (wrap) draw(wrap, `<div style="font-size:13px;color:var(--os-muted);">Reading attachments and querying Gemini…</div>`);

    try {
      const fileParts = await readReceiptFiles(files);
      // Tracking links and legal footers are stripped from the AI's copy only —
      // they never hold an amount and were most of what a pasted email cost.
      const cleanedText = receiptTextForAi(parseEmlOrText(pasted));
      if (cleanedText) parts.push({ text: '--- PASTED EMAIL TEXT ---\n' + cleanedText.slice(0, 60000) });
      for (const fp of fileParts) {
        if (fp.kind === 'text' && fp.text) {
          parts.push({ text: `--- FILE: ${fp.name} ---\n` + receiptTextForAi(fp.text).slice(0, 40000) });
        } else if (fp.kind === 'inline' && fp.base64) {
          parts.push({ inline_data: { mime_type: fp.mime, data: fp.base64 } });
        }
      }
    } catch (e) {
      console.error('[email-receipt-import] file read failed', e);
      if (wrap) {
        draw(wrap, `<div style="background:rgba(220,60,60,.08);border:1px solid rgba(220,60,60,.25);border-radius:var(--os-r-field);padding:10px 14px;font-size:13px;color:var(--os-text-bad);">File read failed: ${escapeHtml(e.message || e)}</div>`);
      }
      showToast('Could not read files', 'err');
      if (btn) btn.disabled = false;
      btn.textContent = prev;
      return true;
    }
  }
  return false;
}

// Emails run slightly narrower than loose receipt photos: each one carries a
// body and up to several attachments, so the same number of workers is a good
// deal more in flight at once.
export const EMAIL_EXTRACT_CONCURRENCY = 4;
