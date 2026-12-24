import { formatLocalDay, formatLocalMonth, TIME_ZONE } from './config.js';
import { readDocJson, writeDoc, writeEmailReceiptInbox, readSenderRules, withLease, getDb, readCloudConfig } from './store.js';
import { listThreadsPaged, parseGmailPayload, getAttachmentBase64, scanOpenCallReplies } from './gmail.js';
import { runReceiptAiRead } from './receipt-ai.js';
import { fetchReceiptLink } from './proxies/link-fetch.js';
import { sendViaProvider, sendViaGmailApi } from './mail/providers.js';
import { RECEIPT_QUERY, RECEIPT_NOISE, receiptSkipReason } from './shared/receipt-finder.js';
import { receiptMarkup, receiptLinkOnly, senderDomain } from './shared/receipt-signals.js';

const HOURLY_QUERY = `${RECEIPT_QUERY} ${RECEIPT_NOISE} -in:trash -in:spam`;
const DAILY_QUERY = '(receipt OR invoice OR bill OR purchase OR payment OR shipping OR order) -in:trash -in:spam -from:me';
const HOURLY_MAX_READS = 25;
const HOURLY_OVERLAP_S = 3600;
const HOURLY_FIRST_LOOKBACK_S = 2 * 86400;
const HOURLY_MAX_LOOKBACK_S = 14 * 86400;
const HOURLY_SEEN_MAX = 350;
const HOURLY_GIVE_UP_S = 3 * 86400;
const SWEEP_OFF = 'Waiting: the AI is switched off. New receipt emails are kept for up to two weeks.';
const MAX_LINK_ONLY = 15;
const THREADS_PER_RUN = 100;
const THREADS_LISTED = 500;
const DAILY_MAX_READS = 20;
const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;
const ALLOWED_ATT_MIME_RE = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/;

function senderRule(from, rules) {
  const dom = senderDomain(from);
  if (!dom || !rules) return '';
  if ((rules.never || []).includes(dom)) return 'never';
  if ((rules.always || []).includes(dom)) return 'always';
  return '';
}

function dayBefore(dayStr) {
  const d = new Date(`${dayStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function dayAfter(dayStr) {
  const d = new Date(`${dayStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The threads to open this run. Gmail lists the newest first, so when more match than one run opens, the oldest go
 * first and `more` says the rest are still waiting: after a pause (the AI switched off for days) none are passed over.
 */
async function oldestThreads(query, deps) {
  const ids = await listThreadsPaged(query, THREADS_LISTED, deps);
  return { ids: ids.slice(-THREADS_PER_RUN), more: ids.length > THREADS_PER_RUN };
}

/**
 * The messages of the threads a search found. `failed` counts threads Gmail would not hand over (busy, or a fault on
 * its side): a run that has any must not move on as if it had read them. One deleted since the search is just gone.
 */
async function readThreadMessages(threadIds, deps) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const messages = [];
  let failed = 0;
  for (const tid of threadIds) {
    try {
      const res = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(tid)}?format=full`, {
        headers: { Authorization: `Bearer ${deps.accessToken}` },
      });
      if (res.status === 404) continue;
      if (!res.ok) { failed++; continue; }
      const t = await res.json();
      for (const rm of t.messages || []) messages.push(parseGmailPayload(rm));
    } catch { failed++; }
  }
  return { messages, failed };
}

async function readMessageAttachmentsForAi(parsed, deps) {
  const media = parsed.attachments.filter((a) => ALLOWED_ATT_MIME_RE.test(a.mime)).slice(0, 10);
  const files = [];
  for (const att of media) {
    if (att.size > MAX_ATTACHMENT_BYTES) continue;
    const base64 = await getAttachmentBase64(parsed.id, att, deps);
    if (!base64) continue;
    const rawBytes = Math.floor((base64.length * 3) / 4);
    if (rawBytes > MAX_ATTACHMENT_BYTES) continue;
    files.push({ inlineData: { mimeType: att.mime, data: base64 } });
  }
  return files;
}

function buildDraft(row, parsed, source, index, extra = {}) {
  const defaultCurrency = source === 'daily-sweep' ? 'CAD' : '';
  return {
    vendor: String(row.vendor || '').slice(0, 200),
    description: String(row.description || row.vendor || 'Email receipt').slice(0, 400),
    reference: String(row.reference || '').slice(0, 120),
    date: String(row.date || formatLocalDay(parsed.internalDateSec * 1000 || Date.now())).slice(0, 10),
    dueDate: String(row.dueDate || '').slice(0, 10),
    currency: String(row.currency || defaultCurrency).toUpperCase().slice(0, 3),
    amount: Number(row.amount) || 0,
    subtotal: row.subtotal ?? null,
    tax: row.tax ?? null,
    shipping: row.shipping ?? null,
    supplierTaxNumber: String(row.supplierTaxNumber || '').slice(0, 60),
    taxLines: Array.isArray(row.taxLines) ? row.taxLines.slice(0, 10) : [],
    category: String(row.category || 'Other').slice(0, 80),
    paymentStatus: String(row.paymentStatus || 'unknown'),
    documentType: String(row.documentType || '').slice(0, 40),
    confidence: Number(row.confidence) || 0,
    sourceSnippet: String(row.sourceSnippet || parsed.snippet || '').slice(0, 500),
    lineItems: Array.isArray(row.lineItems) ? row.lineItems.slice(0, 40) : [],
    gmailMessageId: parsed.id,
    receiptIndex: index || 0,
    source,
    ...extra,
  };
}

/**
 * Runs one incremental hourly receipt sweep, using shared `src/lib/receipt-finder.js`
 * and `src/lib/receipt-signals.js` logic directly — zero ES5 regex duplication.
 */
export async function runHourlyReceiptSweep(deps = {}) {
  const nowMs = deps.nowMs || Date.now();
  const nowS = Math.floor(nowMs / 1000);
  const stateSnap = await getDb(deps.db).collection('opsState').doc('receiptSweep').get();
  const state = stateSnap.exists ? (stateSnap.data() || {}) : {};
  const rules = await readSenderRules({ db: deps.db });

  const fallbackStart = state.lastDay
    ? Math.floor(Date.parse(`${dayAfter(state.lastDay)}T00:00:00Z`) / 1000)
    : nowS - HOURLY_FIRST_LOOKBACK_S;
  const rawSince = Number(state.hourlySince) || fallbackStart;
  const since = Math.max(rawSince, nowS - HOURLY_MAX_LOOKBACK_S);
  const seenList = Array.isArray(state.hourlySeen) ? [...state.hourlySeen] : [];
  const seenSet = new Set(seenList);
  const linkOnly = Array.isArray(state.linkOnly) ? [...state.linkOnly] : [];
  const aiState = { geminiSpent: false };

  // An hour before the last check, because Gmail can list a message late; `seenSet` keeps out what was read then.
  const from = Math.max(0, since - HOURLY_OVERLAP_S);
  const { ids: threadIds, more } = await oldestThreads(`${HOURLY_QUERY} after:${from}`, deps);
  const { messages, failed: unread } = await readThreadMessages(threadIds, deps);
  const candidates = messages.filter((p) => p.internalDateSec >= from && !seenSet.has(p.id));
  candidates.sort((a, b) => a.internalDateSec - b.internalDateSec);

  let found = 0;
  let skipped = 0;
  let blocked = 0;
  let gaveUp = 0;
  let holdS = 0;
  let reads = 0;
  let halted = '';

  const markSeen = (id) => {
    if (!seenSet.has(id)) {
      seenSet.add(id);
      seenList.push(id);
    }
  };

  for (const parsed of candidates) {
    if (reads >= HOURLY_MAX_READS) {
      if (!holdS) holdS = parsed.internalDateSec;
      break;
    }
    const rule = senderRule(parsed.from, rules);
    if (rule === 'never') {
      blocked++;
      markSeen(parsed.id);
      continue;
    }
    if (rule !== 'always') {
      const fileParts = parsed.attachments.map((a) => ({
        name: a.name,
        mime: a.mime,
        size: a.size,
      }));
      const reason = receiptSkipReason({ subject: parsed.subject, body: parsed.body, fileParts });
      if (reason) {
        skipped++;
        markSeen(parsed.id);
        continue;
      }
    }

    reads++;
    const markup = receiptMarkup(parsed.rawHtml);
    const link = receiptLinkOnly(parsed.rawHtml);
    const request = {
      subject: parsed.subject.slice(0, 1000),
      from: parsed.from.slice(0, 1000),
      date: parsed.date.slice(0, 200),
      body: parsed.body.slice(0, 24_000),
      ...(markup ? { orderStructuredData: markup } : {}),
    };

    try {
      const files = await readMessageAttachmentsForAi(parsed, deps);
      let out = await runReceiptAiRead(request, files, { ...deps, allowAppSettings: true, aiState });
      let rows = [];
      if (out.finished && out.text) {
        try {
          const parsedJson = JSON.parse(out.text);
          rows = Array.isArray(parsedJson?.receipts) ? parsedJson.receipts : [];
        } catch { rows = []; }
      }
      let extra = {};
      if (!rows.length && !files.length && link) {
        const fetched = await fetchReceiptLink(link, { fetchImpl: deps.fetchImpl, lookupImpl: deps.lookupImpl });
        if (fetched.ok) {
          const nextReq = fetched.text
            ? { ...request, body: `${parsed.body.slice(0, 8000)}\n\nReceipt page linked from this email:\n${fetched.text}` }
            : request;
          const nextFiles = fetched.file ? [{ inlineData: fetched.file }] : files;
          out = await runReceiptAiRead(nextReq, nextFiles, { ...deps, allowAppSettings: true, aiState });
          if (out.finished && out.text) {
            try {
              const j2 = JSON.parse(out.text);
              rows = Array.isArray(j2?.receipts) ? j2.receipts : [];
            } catch { rows = []; }
          }
          extra = { fromLink: link, links: [link] };
        } else {
          const filtered = linkOnly.filter((x) => x.id !== parsed.id);
          filtered.unshift({
            id: parsed.id,
            subject: parsed.subject.slice(0, 200),
            from: parsed.from.slice(0, 200),
            day: formatLocalDay(parsed.internalDateSec * 1000 || nowMs),
            link,
          });
          linkOnly.length = 0;
          linkOnly.push(...filtered.slice(0, MAX_LINK_ONLY));
        }
      }

      for (let idx = 0; idx < Math.min(rows.length, 20); idx++) {
        const draft = buildDraft(rows[idx], parsed, 'hourly-sweep', idx, extra);
        await writeEmailReceiptInbox(draft, { db: deps.db });
        found++;
      }
      markSeen(parsed.id);
    } catch (err) {
      const msg = String(err?.message || '');
      if (err?.aiOff || /unavailable \((429|400|401|402|403)\)/.test(msg)) {
        halted = msg;
        if (!holdS) holdS = parsed.internalDateSec;
        break;
      }
      if (nowS - parsed.internalDateSec > HOURLY_GIVE_UP_S) {
        gaveUp++;
        markSeen(parsed.id);
      } else if (!holdS) {
        holdS = parsed.internalDateSec;
      }
    }
  }

  // An email held back, or one Gmail would not hand over, is looked for again next hour.
  // For three days, like one the AI can't read, so a thread that never opens can't hold the check back for good.
  let nextSince = nowS;
  if (more) nextSince = Math.max(since, ...messages.map((p) => Math.min(p.internalDateSec, nowS)));
  if (holdS) nextSince = Math.max(holdS - 1, since);
  if (unread) nextSince = Math.min(nextSince, Math.max(since, nowS - HOURLY_GIVE_UP_S));
  const resultText = halted
    ? `Paused: ${halted}`
    : `Checked ${reads} email(s): ${found} draft(s) found, ${skipped} skipped, ${blocked} blocked${gaveUp ? `, ${gaveUp} gave up` : ''}${unread ? `, ${unread} couldn't be opened and will be tried again` : ''}.`;
  await writeDoc(
    'opsState',
    'receiptSweep',
    {
      hourlySince: nextSince,
      hourlySeen: seenList.slice(-HOURLY_SEEN_MAX),
      linkOnly: linkOnly.slice(0, MAX_LINK_ONLY),
      lastRun: new Date(nowMs).toISOString(),
      lastResult: resultText,
    },
    { db: deps.db },
  );
  return { ok: true, reads, found, skipped, blocked, gaveUp, halted, lastResult: resultText };
}

export async function runDailyReceiptSweep(deps = {}) {
  const nowMs = deps.nowMs || Date.now();
  const todayDay = formatLocalDay(nowMs);
  const stateSnap = await getDb(deps.db).collection('opsState').doc('receiptSweep').get();
  const state = stateSnap.exists ? (stateSnap.data() || {}) : {};
  const yesterday = dayBefore(todayDay);
  let startDay = state.lastDay ? dayAfter(state.lastDay) : yesterday;
  if (startDay > yesterday) return { ok: true, skipped: true, lastResult: 'Already caught up.' };

  const minDay = new Date(`${todayDay}T12:00:00Z`);
  minDay.setUTCDate(minDay.getUTCDate() - 7);
  const minDayStr = minDay.toISOString().slice(0, 10);
  if (startDay < minDayStr) startDay = minDayStr;

  const q = `${DAILY_QUERY} after:${startDay.replaceAll('-', '/')} before:${todayDay.replaceAll('-', '/')}`;
  const { ids: threadIds, more } = await oldestThreads(q, deps);
  const { messages, failed: unread } = await readThreadMessages(threadIds, deps);
  const msgs = messages
    .map((p) => ({ parsed: p, day: formatLocalDay(p.internalDateSec * 1000) }))
    .filter(({ day }) => day >= startDay && day <= yesterday);
  msgs.sort((a, b) => a.parsed.internalDateSec - b.parsed.internalDateSec);
  const slice = msgs.slice(0, DAILY_MAX_READS);
  const overflow = msgs.length > DAILY_MAX_READS;
  // The earliest day not fully handled: the next run starts there. A thread that would not open could be from any day.
  let heldDay = unread ? startDay : overflow ? msgs[DAILY_MAX_READS].day : more && msgs.length ? msgs.at(-1).day : '';
  const aiState = { geminiSpent: false };
  let found = 0;
  let halted = '';

  for (const { parsed, day } of slice) {
    try {
      const files = await readMessageAttachmentsForAi(parsed, deps);
      const out = await runReceiptAiRead(
        {
          subject: parsed.subject.slice(0, 1000),
          from: parsed.from.slice(0, 1000),
          date: parsed.date.slice(0, 200),
          body: parsed.body.slice(0, 24_000),
        },
        files,
        { ...deps, allowAppSettings: true, aiState },
      );
      if (out.finished && out.text) {
        const parsedJson = JSON.parse(out.text);
        const rows = Array.isArray(parsedJson?.receipts) ? parsedJson.receipts : [];
        for (let idx = 0; idx < Math.min(rows.length, 20); idx++) {
          await writeEmailReceiptInbox(buildDraft(rows[idx], parsed, 'daily-sweep', idx), { db: deps.db });
          found++;
        }
      }
    } catch (err) {
      const msg = String(err?.message || '');
      if (!heldDay || day < heldDay) heldDay = day;
      if (err?.aiOff || /unavailable \((429|400|401|402|403)\)/.test(msg)) {
        halted = msg;
        break;
      }
    }
  }

  let nextLastDay = heldDay ? dayBefore(heldDay) : yesterday;
  // One day with more mail than a run reads: move past it and say so, or every run would read (and pay for) the same
  // first twenty again and never reach the days after it.
  const tooMany = overflow && !halted && nextLastDay < startDay;
  if (tooMany) nextLastDay = startDay;
  const lastResult = halted
    ? `Paused: ${halted}`
    : `Daily sweep (${startDay}..${nextLastDay}): ${found} draft(s) found.${tooMany ? ` More than ${DAILY_MAX_READS} emails arrived on ${startDay} and the rest were not read: check Gmail for receipts that day.` : ''}`;
  await writeDoc(
    'opsState',
    'receiptSweep',
    {
      lastDay: nextLastDay,
      lastRun: new Date(nowMs).toISOString(),
      lastResult,
    },
    { db: deps.db },
  );
  return { ok: true, found, halted, lastResult };
}

export async function runOpenCallSweep(deps = {}) {
  const nowMs = deps.nowMs || Date.now();
  const db = getDb(deps.db);
  const syncSnap = await db.collection('opsState').doc('openCallSync').get();
  const cfg = syncSnap.exists ? (syncSnap.data() || {}) : {};
  if (!cfg.enabled || !Array.isArray(cfg.contributors) || !cfg.contributors.length) {
    return { ok: true, skipped: true };
  }
  const { updates } = await scanOpenCallReplies(cfg.contributors, 120, deps);
  const findingsSnap = await db.collection('opsState').doc('openCallFindings').get();
  const existing = findingsSnap.exists && Array.isArray(findingsSnap.data()?.items) ? [...findingsSnap.data().items] : [];
  const seen = new Set(existing.map((f) => `${String(f.email).toLowerCase()}|${f.type}`));
  const nameByEmail = new Map(cfg.contributors.map((c) => [String(c.email || '').toLowerCase(), c.name || '']));
  const fresh = [];

  for (const u of updates) {
    const email = String(u.email || '').toLowerCase();
    const pushIfNew = (type, threadId, creditName = '') => {
      const k = `${email}|${type}`;
      if (seen.has(k)) return;
      seen.add(k);
      const item = { email, type, creditName, threadId: threadId || '', detectedAt: new Date(nowMs).toISOString() };
      existing.push(item);
      fresh.push(item);
    };
    if (u.creditReceived) pushIfNew('credit', u.creditThreadId, u.creditName || '');
    if (u.filesReceived) pushIfNew('files', u.filesThreadId);
    if (u.undeliverable) pushIfNew('bounce', u.bounceThreadId);
  }

  await writeDoc('opsState', 'openCallFindings', { items: existing.slice(-1000), updatedAt: nowMs }, { db, merge: false });
  await writeDoc('opsState', 'openCallSync', { lastRun: new Date(nowMs).toISOString() }, { db });

  if (fresh.length && cfg.digest && deps.ownerEmail) {
    const labels = {
      credit: 'Credit-name reply',
      files: 'High-res files received',
      bounce: 'Email bounced (undeliverable)',
    };
    const lines = fresh.map((f) => {
      const who = nameByEmail.get(f.email) || f.email;
      const credit = f.creditName ? ` ("${f.creditName}")` : '';
      return `• ${who} <${f.email}> — ${labels[f.type] || f.type}${credit}`;
    });
    const subject = `Open Call: ${fresh.length} update(s) to review`;
    const body = `${lines.join('\n')}\n\nNothing was applied automatically — review these updates in the Open Call tab.`;
    try {
      if (deps.mailCfg?.provider && deps.mailCfg?.apiKey && deps.mailCfg?.from) {
        await sendViaProvider({ to: deps.ownerEmail, subject, body }, deps.mailCfg, { fetchImpl: deps.fetchImpl });
      } else if (deps.accessToken) {
        await sendViaGmailApi({ to: deps.ownerEmail, subject, body }, { accessToken: deps.accessToken, fetchImpl: deps.fetchImpl, db });
      }
    } catch { /* digest best-effort */ }
  }

  return { ok: true, freshCount: fresh.length };
}

/**
 * Determines which scheduled tasks are due on a 15-minute `tick` invocation.
 * Single Cloud Scheduler job keeps billing inside GCP's 3-job billing-account free tier.
 */
export function evaluateDueJobs({ receiptState = {}, ocState = {}, nowMs = Date.now() }) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const torontoHour = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10);
  const todayDay = formatLocalDay(nowMs);
  const thisHourKey = `${formatLocalMonth(nowMs)}-${todayDay.slice(8, 10)}T${String(torontoHour).padStart(2, '0')}`;

  const due = { drainSheets: true, receiptHourly: false, receiptDaily: false, openCall: false };

  if (receiptState.enabled) {
    if (receiptState.every === 'hour') {
      const lastHour = receiptState.lastTickHour || '';
      if (lastHour !== thisHourKey) due.receiptHourly = true;
    } else {
      const targetHour = Number.isInteger(Number(receiptState.hour)) ? Number(receiptState.hour) : 5;
      if (torontoHour === targetHour && receiptState.lastDailyTickDay !== todayDay) {
        due.receiptDaily = true;
      }
    }
  }

  if (ocState.enabled) {
    const intervalMs = (Number(ocState.minutes) === 60 ? 60 : 30) * 60_000;
    const lastMs = ocState.lastRun ? Date.parse(ocState.lastRun) : 0;
    if (!lastMs || nowMs - lastMs >= intervalMs - 60_000) due.openCall = true;
  }

  return { due, thisHourKey, todayDay };
}

export async function runTickJob(deps = {}) {
  const nowMs = deps.nowMs || Date.now();
  const db = getDb(deps.db);
  const [receiptSnap, ocSnap] = await Promise.all([
    db.collection('opsState').doc('receiptSweep').get(),
    db.collection('opsState').doc('openCallSync').get(),
  ]);
  const receiptState = receiptSnap.exists ? (receiptSnap.data() || {}) : {};
  const ocState = ocSnap.exists ? (ocSnap.data() || {}) : {};
  const { due, thisHourKey, todayDay } = evaluateDueJobs({ receiptState, ocState, nowMs });

  // Reading receipts asks the AI. While the owner has it switched off the check waits and keeps its place, so the
  // emails that came in meanwhile are read once it is back on (up to two weeks of them).
  if ((due.receiptHourly || due.receiptDaily) && (await readCloudConfig({ db })).aiOff === true) {
    due.receiptHourly = false;
    due.receiptDaily = false;
    if (receiptState.lastResult !== SWEEP_OFF) await writeDoc('opsState', 'receiptSweep', { lastResult: SWEEP_OFF }, { db });
  }

  const summary = { due, results: {} };

  if (due.drainSheets && typeof deps.drainSheets === 'function') {
    summary.results.sheets = await deps.drainSheets().catch((err) => ({ ok: false, error: err.message }));
  }

  if ((due.receiptHourly || due.receiptDaily || due.openCall) && typeof deps.getAccessToken === 'function') {
    const accessToken = await deps.getAccessToken().catch(() => '');
    if (accessToken) {
      const authedDeps = { ...deps, accessToken, nowMs };
      if (due.receiptHourly) {
        summary.results.receiptHourly = await withLease('receiptSweepLock', 240_000, async () => {
          await writeDoc('opsState', 'receiptSweep', { lastTickHour: thisHourKey }, { db });
          return runHourlyReceiptSweep(authedDeps);
        }, { db, now: nowMs });
      } else if (due.receiptDaily) {
        summary.results.receiptDaily = await withLease('receiptSweepLock', 240_000, async () => {
          await writeDoc('opsState', 'receiptSweep', { lastDailyTickDay: todayDay }, { db });
          return runDailyReceiptSweep(authedDeps);
        }, { db, now: nowMs });
      }
      if (due.openCall) {
        summary.results.openCall = await withLease('openCallSweepLock', 180_000, () => runOpenCallSweep(authedDeps), { db, now: nowMs });
      }
    } else {
      summary.results.oauthMissing = true;
    }
  }

  return summary;
}

export async function readReceiptSweepStatus({ db } = {}) {
  const snap = await getDb(db).collection('opsState').doc('receiptSweep').get();
  const s = snap.exists ? (snap.data() || {}) : {};
  return {
    ok: true,
    enabled: Boolean(s.enabled),
    every: s.every === 'hour' ? 'hour' : 'day',
    hour: Number.isInteger(Number(s.hour)) ? Number(s.hour) : 5,
    linkOnly: Array.isArray(s.linkOnly) ? s.linkOnly.slice(0, MAX_LINK_ONLY) : [],
    lastRun: s.lastRun || '',
    throughDay: s.lastDay || '',
    lastResult: s.lastResult || '',
  };
}
