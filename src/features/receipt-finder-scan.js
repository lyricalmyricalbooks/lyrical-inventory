// Reading the emails: the search, a few at a time, and reading some again.
import { localDayPlus } from '../lib/calendar-day.js';
import { isCloudRoute } from '../lib/cloud-api.js';
import { extractFoundReceipts, fetchReceiptLink, systemicReceiptFailure } from '../lib/receipt-finder-client.js';
import { emailSenderName as senderName, normalizeFoundReceipt, receiptQuery, receiptSkipReason } from '../lib/receipt-finder.js';
import { senderRule } from '../lib/receipt-signals.js';
import { withTimeLimit } from '../lib/time-limit.js';
import { SET_ASIDE_WHY } from './receipt-finder-aside.js';
import { announce, client } from './receipt-finder-connection.js';
import { paintReading, stage, startReadingTicker, stopReadingTicker } from './receipt-finder-progress.js';
import { ensureServiceReady } from './receipt-finder-setup.js';
import {
  active, AI_LIMIT_MS, dropEmail, emailLabel, finder, GMAIL_LIMIT_MS, note, persist, READER_VERSION, reading, runPool,
  SCAN_CONCURRENCY, senderRules, tokenLive, TOO_SLOW_AI, TOO_SLOW_GMAIL,
} from './receipt-finder-state.js';
import { markPeriod, render, scheduleRender } from './receipt-finder-view.js';

async function readCandidate(id, signal, endpoint, force = false) {
  const owner = finder.uid, account = finder.state.account, key = `${account}:${id}`;
  // A halt raised by another reader must stop this one before it spends
  // anything, not after its own request comes back.
  if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
  // An email read by an earlier scan is skipped rather than paid for twice —
  // but it still counts towards this scan's progress, or the bar stalls.
  const prior = finder.state.scans[key];
  if (!force && prior?.done && (prior.count > 0 || prior.reader === READER_VERSION)) {
    note(key, prior.count > 0 ? 'found-before' : 'aside-before', prior.subject, prior.count > 0 ? '' : SET_ASIDE_WHY[prior.skipped] || 'read, but no receipt found in it');
    finder.scanDone++; finder.scanCached++; scheduleRender(); return;
  }
  // Deliberately not recorded as scanned: if that expense is later deleted,
  // the next scan should find the receipt again.
  const known = finder.knownMessages?.get(key);
  if (known) { note(key, known.kind, known.label); finder.scanDone++; finder.scanFiled++; scheduleRender(); return; }
  let email = finder.state.emails[key];
  try {
    if (!email) {
      stage(key, 'opening the email', prior?.subject || '');
      email = await withTimeLimit(GMAIL_LIMIT_MS, signal, TOO_SLOW_GMAIL, child => client.message(id, account, child));
    }
    if (signal.aborted || !active() || owner !== finder.uid) throw new DOMException('Stopped', 'AbortError');
    const label = email.subject || senderName(email.from) || '';
    // No amount in the text and nothing attached: it cannot be a receipt, so it
    // is not worth an AI read. Most of a broad search is mail like this.
    // A publisher who asked for this email to be read again has already judged
    // it worth the read, so the quick set-aside rules do not apply.
    const rule = senderRule(email.from, senderRules());
    const skipReason = force ? '' : rule === 'never' ? 'sender' : rule === 'always' ? '' : receiptSkipReason(email);
    if (skipReason) {
      dropEmail(key);
      finder.state.scans[key] = { done: true, ...emailLabel(email), count: 0, skipped: skipReason, reader: READER_VERSION };
      note(key, 'aside', label, SET_ASIDE_WHY[skipReason]);
      finder.scanSkipped++;
      await persist();
      finder.scanDone++; scheduleRender();
      return;
    }
    // Attachments are fetched together rather than one after another; a receipt
    // email routinely carries several and they are independent downloads.
    if (email.fileParts.length) {
      stage(key, `downloading ${email.fileParts.length === 1 ? 'the attachment' : `${email.fileParts.length} attachments`}`, label);
      await withTimeLimit(GMAIL_LIMIT_MS * 2, signal, TOO_SLOW_GMAIL, child => Promise.all(email.fileParts.map(file => client.attachment(id, file, child))));
    }
    if (signal.aborted || !active() || owner !== finder.uid) throw new DOMException('Stopped', 'AbortError');
    finder.state.emails[key] = email;
    await persist(); // Source bytes must survive before the AI result does.
    const useAppAi = finder.deps.hasAppAi?.();
    stage(key, useAppAi ? 'the AI is reading it' : isCloudRoute('receiptAi') ? 'Cloud AI is reading it' : 'your Sheet script’s AI is reading it', label);
    const idToken = (useAppAi || isCloudRoute('receiptAi')) ? undefined : await finder.deps.user().getIdToken();
    let result = await withTimeLimit(AI_LIMIT_MS, signal, TOO_SLOW_AI, child => extractFoundReceipts({ endpoint,
      idToken, email, signal: child, readAi: useAppAi ? finder.deps.readAi : undefined }));
    if (signal.aborted || !active() || owner !== finder.uid) throw new DOMException('Stopped', 'AbortError');
    // Nothing in the email but a "view your receipt" link: download what the
    // link points at through the Sheet script and read that. Only a link that
    // cannot be had (a sign-in page) is left on the list to open by hand.
    let linkMiss = '';
    if (!result.receipts.length && !email.fileParts.length && email.receiptLink && (endpoint || isCloudRoute('shipping'))) {
      stage(key, 'downloading the receipt from its link', label);
      const linked = await withTimeLimit(GMAIL_LIMIT_MS * 2, signal, TOO_SLOW_GMAIL, async child => fetchReceiptLink({ endpoint,
        idToken: idToken || await finder.deps.user().getIdToken(), link: email.receiptLink, signal: child }));
      if (signal.aborted || !active() || owner !== finder.uid) throw new DOMException('Stopped', 'AbortError');
      if (linked.reason) linkMiss = linked.reason;
      else {
        const withLink = linked.file
          ? { ...email, fileParts: [linked.file] }
          : { ...email, body: `${String(email.body || '').slice(0, 8000)}\n\nReceipt page linked from this email:\n${linked.text}` };
        stage(key, 'the AI is reading the linked receipt', label);
        const again = await withTimeLimit(AI_LIMIT_MS, signal, TOO_SLOW_AI, child => extractFoundReceipts({ endpoint,
          idToken, email: withLink, signal: child, readAi: useAppAi ? finder.deps.readAi : undefined }));
        if (signal.aborted || !active() || owner !== finder.uid) throw new DOMException('Stopped', 'AbortError');
        if (again.receipts.length) {
          result = { ...again, receipts: again.receipts.map(raw => ({ ...raw, fromLink: email.receiptLink })) };
          // The file is kept with the email so it is filed with the receipt.
          if (linked.file) email.fileParts = [{ ...linked.file, fromLink: true }];
        } else linkMiss = 'the downloaded page had no receipt on it';
      }
    }
    result.receipts.forEach((raw, index) => {
      const draft = normalizeFoundReceipt(raw, email, index);
      // The owner's sorting rules win, then how this shop has been filed
      // before, as on the scan forms.
      const learned = finder.deps.ruleCategory?.(draft.vendor, draft.description) || finder.deps.habitCategory?.(draft.vendor) || '';
      if (learned) draft.category = learned;
      else if (!finder.deps.categories.includes(draft.category)) draft.category = finder.deps.inferCategory(draft.vendor, draft.description);
      if (!finder.state.drafts.some(row => row.id === draft.id)) finder.state.drafts.push(draft);
    });
    // An email with no receipt in it will never be looked at again, so its
    // saved body and attachment bytes are dead weight. Dropping them keeps the
    // saved mailbox — and therefore every later save — from growing with every
    // scan of a mostly-ordinary inbox.
    if (!result.receipts.length) dropEmail(key);
    // No receipt in the email itself, but a "view your receipt" link: the
    // receipt exists, just not here. Listed to download rather than dropped.
    const linkOnly = !result.receipts.length && !email.fileParts.length && email.receiptLink ? email.receiptLink : '';
    finder.state.scans[key] = { done: true, ...emailLabel(email), count: result.receipts.length, reader: READER_VERSION, ...(linkOnly ? { receiptLink: linkOnly } : {}) };
    note(key, result.receipts.length ? 'found' : linkOnly ? 'link-only' : 'aside', label, result.receipts.length
      ? result.receipts.map(raw => [raw.vendor, raw.amount != null && raw.currency ? `${raw.currency} ${raw.amount}` : ''].filter(Boolean).join(' ')).join('; ')
      : linkOnly ? `the receipt is behind a link that could not be downloaded (${linkMiss || 'no Sheet script'}); it is listed above to open` : 'the AI read it and found no receipt');
    await persist();
  } catch (error) {
    if (error.name === 'AbortError' || !active() || finder.uid !== owner) throw error;
    // Every remaining email would fail the same way and spend another request
    // doing it. One exhausted allowance used to become 77 failed emails, and a
    // lapsed Gmail connection 86. Neither is the email's fault, so neither is
    // recorded against it: the next scan simply reads it again.
    const systemic = systemicReceiptFailure(error);
    note(key, 'failed', email?.subject || senderName(email?.from) || '', systemic || error.message);
    if (systemic) {
      if (!finder.haltReason) finder.haltReason = systemic;
      finder.controller?.abort();
    } else {
      finder.state.scans[key] = { error: error.message, ...(email ? emailLabel(email) : {}), subject: email?.subject || id, endpoint };
      await persist();
    }
  } finally {
    reading.delete(key); paintReading();
  }
  finder.scanDone++;
  scheduleRender();
}

// An expense already filed from an email, or a receipt the finder already
// holds, is not read again. The report says which, by name: "already in your
// expenses" for a receipt that is merely waiting in a pile was wrong.
function buildKnownMessages() {
  const account = finder.state.account, known = new Map();
  for (const expense of finder.deps.expenses() || []) {
    if (expense?.emailMsgId && (!expense.emailAccount || expense.emailAccount === account)) {
      known.set(`${account}:${expense.emailMsgId}`, { kind: 'filed', label: expense.vendor || expense.desc || '' });
    }
  }
  for (const draft of finder.state.drafts) {
    const key = `${account}:${draft.messageId}`;
    if (draft.account === account && !known.has(key)) {
      known.set(key, { kind: draft.status === 'ignored' ? 'dismissed' : draft.status === 'imported' ? 'filed' : 'waiting', label: draft.vendor || '' });
    }
  }
  return known;
}

// The one-day scan: yesterday by default, the day most receipts are waiting
// from. Sets the exact dates so the status line and a "next 25" page describe
// the same search.
export async function scanOneDay(offset) {
  if (finder.busy) return;
  markPeriod('');
  finder.host.querySelector('#finder-from').value = localDayPlus(offset);
  finder.host.querySelector('#finder-to').value = localDayPlus(offset);
  await scan(false);
}

export async function scan(nextPage) {
  if (finder.busy) return;
  if (!tokenLive()) throw new Error(finder.state.account ? 'Reconnect Gmail to scan — it only takes a click.' : 'Connect Gmail first');
  if (!isCloudRoute('receiptAi') && !finder.state.endpoint && !finder.deps.hasAppAi?.() && !finder.deps.service?.()) throw new Error('Save an AI key or connect your Google Sheet script before scanning');
  if (!navigator.onLine) throw new Error('Reconnect to scan Gmail. Saved receipts are available offline.');
  const value = id => finder.host.querySelector('#' + id).value;
  if (value('finder-from') && value('finder-to') && value('finder-from') > value('finder-to')) throw new Error('From date must be before the end date');
  const pressed = key => finder.host.querySelector(`[data-toggle="${key}"]`).getAttribute('aria-pressed') === 'true';
  const query = nextPage ? finder.state.lastQuery : receiptQuery({ query: value('finder-query'), after: value('finder-from'), before: value('finder-to'),
    sender: value('finder-sender'), attachments: pressed('attachments'), categories: ['invoices', 'shipping'].filter(pressed) });
  // Claimed before the capability check, which is a network round trip: a
  // second click during it would otherwise start a second scan.
  finder.busy = true; finder.controller = new AbortController(); const signal = finder.controller.signal;
  finder.scanTotal = 0; finder.scanDone = 0; finder.scanSkipped = 0; finder.scanCached = 0; finder.scanFiled = 0; finder.haltReason = '';
  finder.knownMessages = buildKnownMessages();
  finder.scanReport = { at: new Date().toISOString(), rows: [] };
  startReadingTicker();
  const before = finder.state.drafts.length;
  const failedBefore = Object.values(finder.state.scans).filter(item => item.error).length;
  render();
  try {
    const endpoint = await ensureServiceReady();
    announce('Finding candidate emails…');
    const page = await client.list(query, nextPage ? finder.state.pageToken : '', signal);
    const messages = page.messages || [];
    finder.scanTotal = messages.length;
    announce(messages.length ? `Found ${messages.length} email${messages.length === 1 ? '' : 's'} that could be receipts. Reading them now…` : '');
    render();
    if (!messages.length) {
      finder.state.pageToken = page.nextPageToken || ''; finder.state.lastQuery = query; finder.state.lastScan = new Date().toISOString();
      await persist();
      announce('No emails matched that search. Try a longer period, a different keyword, or turn off the filter chips.');
      return;
    }
    await runPool(messages, SCAN_CONCURRENCY, message => readCandidate(message.id, signal, endpoint));
    // Commit the next cursor only after this page finishes, so Stop never skips emails.
    finder.state.pageToken = page.nextPageToken || ''; finder.state.lastQuery = query; finder.state.lastScan = new Date().toISOString();
    finder.state.lastHalt = '';
    await persist();
    const found = finder.state.drafts.length - before;
    const failed = Object.values(finder.state.scans).filter(item => item.error).length - failedBefore;
    announce([
      found ? `Found ${found} receipt${found === 1 ? '' : 's'} in ${messages.length} emails.` : `Checked ${messages.length} emails — none of them held a new receipt.`,
      finder.scanFiled ? `${finder.scanFiled} ${finder.scanFiled === 1 ? 'was' : 'were'} already found or filed.` : '',
      finder.scanSkipped ? `${finder.scanSkipped} ${finder.scanSkipped === 1 ? 'was a delivery note or had' : 'were delivery notes or had'} no amount, so no AI was spent on ${finder.scanSkipped === 1 ? 'it' : 'them'}.` : '',
      finder.scanCached ? `${finder.scanCached} ${finder.scanCached === 1 ? 'was' : 'were'} already checked in an earlier scan.` : '',
      failed > 0 ? `${failed} could not be read — see “Needs you”.` : '',
      'Each email is listed under “What this scan did”.',
      finder.state.pageToken ? 'There are more emails to check — use “Check the next 25 emails”.' : '',
    ].filter(Boolean).join(' '));
  } catch (error) {
    if (error.name === 'AbortError') {
      if (finder.haltReason) { finder.state.lastHalt = finder.haltReason; await persist().catch(() => {}); }
      announce(finder.haltReason
        ? `Scan stopped after the first failure, so nothing more was spent on it. ${finder.haltReason}`
        : 'Scan stopped. Everything already read has been saved; scan again to carry on.');
    } else throw error;
  } finally {
    stopReadingTicker();
    if (finder.scanReport) { finder.state.lastReport = finder.scanReport; finder.scanReport = null; persist().catch(() => {}); }
    finder.busy = false; finder.controller = null; finder.knownMessages = null; finder.scanTotal = 0; finder.scanDone = 0; render();
  }
}

// All the failures in one pass, a few at a time like a scan — not one scan per
// email, which re-checked the service and repainted the screen 86 times and,
// while Gmail was disconnected, answered one click with 86 error toasts.
export async function retryFailedEmails(reason = '') {
  if (finder.busy) return;
  if (!tokenLive()) throw new Error('Reconnect Gmail first, then try these again.');
  const prefix = finder.state.account + ':';
  const keys = Object.entries(finder.state.scans)
    .filter(([key, scan]) => scan.error && (!reason || scan.error === reason) && key.startsWith(prefix))
    .map(([key]) => key);
  if (!keys.length) throw new Error('These emails belong to a different Gmail account. Connect that account to try them again.');
  await rereadEmails(keys, { force: false });
}

export async function rereadSetAside(key) {
  if (finder.busy) return;
  if (!tokenLive()) throw new Error('Reconnect Gmail first, then read this again.');
  if (!finder.state.scans[key] || !key.startsWith(finder.state.account + ':')) throw new Error('That email belongs to a different Gmail account. Connect that account to read it again.');
  await rereadEmails([key], { force: true });
}

// The emails again, a few at a time like a scan — not one scan per email, which
// re-checked the service and repainted the screen 86 times and, while Gmail was
// disconnected, answered one click with 86 error toasts.
async function rereadEmails(keys, { force }) {
  const prefix = finder.state.account + ':';
  // Claimed before the service check, a network round trip, so a second click
  // during it cannot start a second pass.
  finder.busy = true; finder.controller = new AbortController(); const signal = finder.controller.signal;
  finder.scanTotal = keys.length; finder.scanDone = 0; finder.scanSkipped = 0; finder.scanCached = 0; finder.haltReason = '';
  const total = keys.length;
  startReadingTicker();
  render();
  try {
    const endpoint = await ensureServiceReady();
    await runPool(keys, SCAN_CONCURRENCY, async key => {
      // A retry cut short (Stop, or a problem that halts the batch) leaves the
      // email exactly as listed before, rather than silently dropping it.
      const previous = finder.state.scans[key];
      delete finder.state.scans[key];
      try { await readCandidate(key.slice(prefix.length), signal, endpoint, force); }
      finally { if (!finder.state.scans[key]) finder.state.scans[key] = previous; }
    });
    finder.state.lastHalt = '';
    await persist();
    const failing = keys.filter(key => finder.state.scans[key]?.error).length;
    const found = keys.filter(key => finder.state.scans[key]?.count > 0).length;
    announce(force
      ? (failing ? 'That email could not be read this time — the reason is listed above.'
        : found ? `Found ${found === 1 ? 'a receipt' : `${found} receipts`} in it — see the list above.` : 'Read again, and it still does not look like a receipt.')
      : failing
        ? `${total - failing} of ${total} read this time. ${failing} still could not be read.`
        : `All ${total} read this time.`);
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
    if (finder.haltReason) { finder.state.lastHalt = finder.haltReason; await persist().catch(() => {}); }
    announce(finder.haltReason ? `Stopped retrying at the first failure, so nothing more was spent on it. ${finder.haltReason}` : 'Stopped. Everything already read has been saved.');
  } finally { stopReadingTicker(); finder.busy = false; finder.controller = null; finder.scanTotal = 0; finder.scanDone = 0; render(); }
}
