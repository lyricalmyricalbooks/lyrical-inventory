// Filing a found receipt as a cost, now or once back online, and its files.
import { likelyReceipts } from '../lib/bank-found-receipts.js';
import { decodeGmailBase64 } from '../lib/receipt-finder-client.js';
import { flushReceiptOutbox } from '../lib/receipt-finder-outbox.js';
import { announce, report } from './receipt-finder-connection.js';
import { active, finder, gmailLink, persist, setJoined } from './receipt-finder-state.js';
import { render } from './receipt-finder-view.js';

/** Saves an email's attachments and its text, once each. {bodyRef, attachmentRefs, hasCloud} */
async function saveEmailFiles(email, draft, owner) {
  const meta = draft ? {
    date: draft.date,
    vendor: draft.vendor || '',
    desc: draft.description || draft.vendor || 'Email receipt',
    cat: draft.category || 'Other',
    amount: draft.amount,
    currency: draft.currency,
  } : null;
  const plainBody = new File(
    [`From: ${email.from}\nSubject: ${email.subject}\nDate: ${email.date}\n\n${email.body}`],
    'email.txt',
    { type: 'text/plain' }
  );
  const htmlBody = finder.deps.formatEmailHtml ? finder.deps.formatEmailHtml(email, draft || {}) : plainBody;
  const isPdf = p => /pdf/i.test(p?.mime || '') || /\.pdf$/i.test(p?.name || '');
  const parts = Array.isArray(email.fileParts) ? email.fileParts : [];
  // An attachment the reader had to skip (over 12 MB, or it would not
  // download) has no bytes to file. It keeps its slot, empty, so the other
  // files still line up with their attachments — and it must not block the
  // receipt: the email body and the other files are filed, and the Gmail
  // link on the expense still leads to the original.
  const attachmentEntries = parts.map((part, index) => {
    if (!part.base64 || !/^(text\/plain|image\/|application\/pdf)$/i.test(String(part.mime || '').split(';')[0].trim())) {
      return { kind: 'att', attIndex: index, skipped: true, name: '', isPdf: isPdf(part) };
    }
    const file = new File([decodeGmailBase64(part.base64)], part.name, { type: part.mime });
    return {
      kind: 'att',
      attIndex: index,
      localFile: file,
      cloudFile: file,
      name: `${index}-${part.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      isPdf: isPdf(part),
    };
  });
  // Save PDFs first, then images, then the email body so the primary
  // file index (index 0) goes to the strongest receipt document.
  const orderedEntries = [
    ...attachmentEntries.filter(e => !e.skipped && e.isPdf),
    ...attachmentEntries.filter(e => !e.skipped && !e.isPdf),
    ...attachmentEntries.filter(e => e.skipped),
    { kind: 'body', localFile: htmlBody, cloudFile: plainBody, name: 'email.txt' },
  ];
  const output = [];
  const attachmentRefs = parts.map(() => '');
  let bodyRef = '';
  let hasCloud = false;
  let savedIdx = 0;
  if (!email.savedFiles) email.savedFiles = {};
  for (const entry of orderedEntries) {
    if (!active() || finder.uid !== owner) throw new Error('Sign in as the same publisher to finish importing');
    if (entry.skipped) { output.push(''); continue; }
    if (!email.savedFiles[entry.name]) {
      let saved = finder.deps.saveLocal
        ? await finder.deps.saveLocal(entry.localFile, meta ? { ...meta, index: savedIdx } : null)
        : '';
      if (!saved) {
        let timer;
        try {
          const path = `email-imports/${encodeURIComponent(email.account)}/${email.id}/${entry.name}`;
          saved = await Promise.race([
            finder.deps.upload(entry.cloudFile, path),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Receipt upload timed out. Retry pending imports.')), 45000); }),
          ]);
          if (!saved) throw new Error('Receipt upload did not return a file link');
        } finally { clearTimeout(timer); }
      }
      email.savedFiles[entry.name] = saved;
      await persist();
    }
    const ref = email.savedFiles[entry.name];
    if (typeof ref === 'string' && /^https?:\/\//i.test(ref) && /firebasestorage/i.test(ref)) hasCloud = true;
    if (entry.kind === 'att') attachmentRefs[entry.attIndex] = ref;
    else bodyRef = ref;
    savedIdx++;
  }
  return { bodyRef, attachmentRefs, hasCloud };
}

// ── RECEIPTS FOR THE BANK CHECK ──────────────────────────────────────────────

/** For costs with no receipt: the receipt already read here that looks like each one. line id → what to show. */
export function foundReceiptsFor(rows, turnedDown) {
  const out = new Map();
  if (!active() || !rows.length) return out;
  for (const [id, draft] of likelyReceipts(rows, finder.state.drafts, { expenses: finder.deps.expenses(), turnedDown })) {
    const email = finder.state.emails[`${draft.account}:${draft.messageId}`];
    if (!email) continue;
    out.set(id, { id: draft.id, vendor: draft.vendor, date: draft.date, amount: draft.amount, currency: draft.currency, subject: email.subject || '', url: gmailLink(`${draft.account}:${draft.messageId}`) });
  }
  return out;
}

const emailFields = draft => ({ emailMsgId: draft.messageId, emailAccount: draft.account, emailUrl: gmailLink(`${draft.account}:${draft.messageId}`), receiptImportId: draft.id });

/** Adds a found receipt to a cost already in the books, instead of filing it as a second one. Returns what was added, or null. */
export async function addFoundReceipt(draftId, where) {
  const draft = finder.state.drafts.find(d => d.id === draftId);
  const email = draft && finder.state.emails[`${draft.account}:${draft.messageId}`];
  if (!active() || !email || ['imported', 'ignored', 'queued'].includes(draft.status)) return null;
  await finder.deps.prepareFolder?.().catch(() => false);
  const { bodyRef, attachmentRefs } = await saveEmailFiles(email, draft, finder.uid);
  const refs = [...attachmentRefs, bodyRef].filter(Boolean);
  if (!refs.length || !(await finder.deps.keepEmailReceipt(where, refs, emailFields(draft)))) return null;
  setJoined(draft, 'imported', String(where.expenseId || ''));
  await persist(); render();
  return refs;
}

/** What ties a cost to the email its receipt came from, for an Undo on another device. */
export const foundReceiptEmail = draftId => { const draft = finder.state.drafts.find(d => d.id === draftId); return draft ? emailFields(draft) : null; };

/**
 * Undo: takes the receipt off the cost again and puts it back with the ones waiting. What was read from email stays on the
 * device that read it, so another device passes `email` and only changes the cost.
 */
export async function dropFoundReceipt(draftId, where, refs, email = null) {
  const draft = finder.state.drafts.find(d => d.id === draftId);
  const fields = draft ? emailFields(draft) : email;
  if (!active() || !fields || !(await finder.deps.releaseEmailReceipt(where, refs, fields))) return false;
  if (!draft) return true;
  setJoined(draft, 'draft', '');
  await persist(); render();
  return true;
}

export async function resumeReceiptImports() {
  if (!active() || !navigator.onLine) return;
  if (finder.flushing) { finder.flushAgain = true; return; }
  finder.flushing = true;
  const owner = finder.uid;
  let totalImported = 0;
  let totalFailed = 0;
  let firstError = '';
  try {
    do {
      finder.flushAgain = false;
      const queuedBefore = new Set(finder.state.drafts.filter(row => row.status === 'queued').map(row => row.id));
      await flushReceiptOutbox(finder.state, {
        canSync: () => active() && finder.uid === owner && navigator.onLine,
        expenses: finder.deps.expenses, rate: finder.deps.rate, commit: finder.deps.commit, accept: finder.deps.accept,
        subscription: finder.deps.subscription,
        save: persist, render,
        files: (email, draft) => saveEmailFiles(email, draft, owner),
      });
      for (const draft of finder.state.drafts) {
        if (!queuedBefore.has(draft.id)) continue;
        if (draft.status === 'imported') totalImported++;
        else if (draft.status === 'queued' && draft.error) {
          totalFailed++;
          if (!firstError) firstError = draft.error;
        }
      }
    } while (finder.flushAgain && active() && navigator.onLine);

    if (totalImported) {
      const msg = totalImported === 1 ? '✓ Receipt filed to your expenses' : `✓ ${totalImported} receipts filed to your expenses`;
      finder.deps.toast(msg, 'ok');
      announce(msg);
    }
    if (totalFailed) {
      finder.deps.toast(firstError || 'Some receipts could not be filed', 'err');
    }
  } catch (error) { report(error); }
  finally { finder.flushing = false; finder.flushAgain = false; render(); }
}
