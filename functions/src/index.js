import { getApps, initializeApp } from 'firebase-admin/app';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { OAuth2Client } from 'google-auth-library';
import {
  REGION,
  PROJECT_ID,
  CALLABLE_CORS_ORIGINS,
  PUBLISHER_EMAIL,
  APP_URL,
  RUNTIME_SERVICE_ACCOUNT,
  DEFAULT_COMPUTE_SERVICE_ACCOUNT,
  GOOGLE_AUTH_CALLBACK_URL,
  ADDON_SERVICE_ACCOUNT,
  GMAIL_ADDON_URL,
} from './config.js';
import {
  GEMINI_API_KEY,
  OPENROUTER_API_KEY,
  PLAID_CLIENT_ID,
  PLAID_SECRET,
  MAIL_API_KEY,
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  TOKEN_ENCRYPTION_KEY,
} from './secrets.js';
import { requirePublisher } from './auth.js';
import { withHttpHandler } from './http.js';
import {
  assertCallablePublisher,
  assertCallableAuthorOrPublisher,
  checkRateLimit,
  getDb,
  readCloudConfig,
  writeDoc,
} from './store.js';
import { runIdempotent } from './idempotency.js';
import { proxyCanadaPost } from './proxies/canadapost.js';
import { proxyChitChats } from './proxies/chitchats.js';
import { proxyZonos } from './proxies/zonos.js';
import { proxyBigCartel } from './proxies/bigcartel.js';
import { fetchReceiptLink } from './proxies/link-fetch.js';
import { plaidAction } from './plaid.js';
import { extractReceipt, testReceiptAi } from './receipt-ai.js';
import {
  DEFAULT_VERTEX_LOCATION,
  DEFAULT_VERTEX_MODEL,
  listVertexModels,
  testVertexModel,
  vertexGenerateChat,
  vertexGenerateRead,
} from './vertex-ai.js';
import { AI_OFF, isAiCap, readAiMeter, withAiMeter } from './ai-meter.js';
import { buildNotifyEmailHtml, buildAuthorPaymentEmailHtml } from './mail/templates.js';
import { sendViaProvider, sendViaGmailApi, readMailQuota, recordMailSent } from './mail/providers.js';
import {
  createGoogleAuthUrl,
  exchangeGoogleAuthCode,
  getGoogleAccessToken,
  disconnectGoogleOAuth,
} from './google-oauth.js';
import {
  scanBigCartelGmail,
  listReceiptEmails,
  getEmailContent,
  getEmailContents,
  getThreadContent,
  getAttachment,
  getGmailProfile,
  listGmailMessages,
  getGmailMessage,
  getSendAsAliases,
  scanOpenCallSubmissions,
  scanOpenCallReplies,
} from './gmail.js';
import {
  applySheetsOperations,
  drainSheetsOutbox,
  getSheetBookData,
  retryFailedOutbox,
  verifySheetsConnection,
} from './sheets.js';
import { readReceiptSweepStatus, runTickJob } from './scheduler.js';
import { handleGmailAddonEvent } from './gmail-addon.js';

if (!getApps().length) {
  initializeApp();
}
const USE_TRANSACTIONAL_MAIL = process.env.USE_TRANSACTIONAL_MAIL === 'true';

setGlobalOptions({
  region: REGION,
  maxInstances: 5,
  serviceAccount: RUNTIME_SERVICE_ACCOUNT,
});

export const ALL_CAPABILITIES = {
  reset: true,
  voidDeletes: true,
  providerEmail: true,
  invoiceColumn: true,
  getBookData: true,
  captureThread: true,
  openCallIntake: true,
  bounceDetection: true,
  senderAlias: true,
  mailQuota: true,
  ocSchedule: true,
  batchSync: true,
  bigCartelShipping: true,
  proxyBigCartel: true,
  batchEmailContent: true,
  cheapReceiptList: true,
  proxyCanadaPost: true,
  proxyChitChats: true,
  proxyZonos: true,
  canadaPostTracking: true,
  canadaPostOAuth: true,
  canadaPostRefund: true,
  graphicalEmails: true,
  authorPaymentEmails: true,
  dateOrderedRows: true,
  receiptExtraction: true,
  receiptSelfTest: true,
  receiptDailySweep: true,
  receiptHourlySweep: true,
  receiptLinkFetch: true,
  plaidBank: true,
  plaidReconnect: true,
  plaidAccounts: true,
  plaidPurchaseDay: true,
  receiptBackupAi: true,
  pruneOrphans: true,
  expenseRows: true,
  pruneDuplicates: true,
  renameBook: true,
  deferSummary: true,
  cloudFunctionsV2: true,
  sheetsOutbox: true,
  idempotency: true,
};

export function resolveRuntimeServiceAccount(env = process.env) {
  return env.USE_DEDICATED_SA === 'false' ? DEFAULT_COMPUTE_SERVICE_ACCOUNT : RUNTIME_SERVICE_ACCOUNT;
}

// The Host header is the caller's to write, so a local address counts only when
// this really is the emulator, never on the live server.
const isLocalEmulator = (env = process.env) => env.FUNCTIONS_EMULATOR === 'true';

export function resolveGoogleRedirectUri(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').toLowerCase();
  if (isLocalEmulator() && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))) {
    const proto = req?.headers?.['x-forwarded-proto'] || 'http';
    return `${proto}://${host}/${PROJECT_ID}/${REGION}/googleAuth/callback`;
  }
  return GOOGLE_AUTH_CALLBACK_URL;
}

export function resolveGmailAddonEndpoint(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').toLowerCase();
  if (isLocalEmulator() && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))) {
    const proto = req?.headers?.['x-forwarded-proto'] || 'http';
    return `${proto}://${host}/${PROJECT_ID}/${REGION}/gmailAddon`;
  }
  return GMAIL_ADDON_URL;
}

async function resolveMailConfig() {
  const cfg = await readCloudConfig();
  return {
    provider: String(cfg.mailProvider || '').trim(),
    apiKey: USE_TRANSACTIONAL_MAIL ? (MAIL_API_KEY.value() || '') : '',
    from: String(cfg.mailFrom || '').trim(),
    fromName: String(cfg.mailFromName || 'Lyricalmyrical Inventory').trim(),
    replyTo: String(cfg.mailReplyTo || '').trim(),
    domain: String(cfg.mailDomain || '').trim(),
    region: String(cfg.mailRegion || '').trim(),
  };
}

function getGmailAccess() {
  return getGoogleAccessToken({
    clientId: GOOGLE_OAUTH_CLIENT_ID.value(),
    clientSecret: GOOGLE_OAUTH_CLIENT_SECRET.value(),
    encryptionKey: TOKEN_ENCRYPTION_KEY.value(),
  });
}

// ── 1. Health & Capability Status (HTTP) ────────────────────────────────────
export function createApiStatusHandler(deps = {}) {
  return withHttpHandler(async (req, res) => {
    const checkAuth = req.method === 'POST' || String(req.query?.checkAuth || '') === '1';
    if (checkAuth) {
      const caller = await requirePublisher(req, deps);
      res.status(200).json({ ok: true, role: 'publisher', email: caller.email });
      return;
    }

    res.status(200).json({
      ok: true,
      service: 'lyrical-cloud-functions',
      runtime: 'nodejs24',
      region: REGION,
      capabilities: {
        phase0Foundation: true,
        ...ALL_CAPABILITIES,
      },
    });
  }, deps);
}

export const apiStatus = onRequest({ region: REGION, cors: false }, createApiStatusHandler());

// ── 2. Shipping, Store & Link-Fetch Proxies (Callable) ──────────────────────
export const shipping = onCall(
  {
    region: REGION,
    cors: CALLABLE_CORS_ORIGINS,
    timeoutSeconds: 60,
    memory: '256MiB',
    secrets: [TOKEN_ENCRYPTION_KEY],
  },
  async (request) => {
    assertCallablePublisher(request);
    const { op, payload = {}, idempotencyKey = '' } = request.data || {};
    const action = String(op || '').toLowerCase();

    if (action === 'canadapost' || action === 'proxycanadapost') {
      const method = String(payload.method || (payload.jsonPayload ? 'POST' : 'GET')).toUpperCase();
      const spendy = method === 'POST' && /(?:shipments|manifests|refunds)/i.test(String(payload.endpoint || payload.targetEndpoint || ''));
      const run = () => proxyCanadaPost(payload, { encryptionKey: TOKEN_ENCRYPTION_KEY.value() });
      if (spendy && idempotencyKey) {
        const { value, replayed } = await runIdempotent('canadapost', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    if (action === 'chitchats' || action === 'proxychitchats') {
      const spendy = /\/(buy|refund)$/.test(String(payload.endpoint || '').split('?')[0]);
      const run = () => proxyChitChats(payload);
      if (spendy && idempotencyKey) {
        const { value, replayed } = await runIdempotent('chitchats', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    if (action === 'zonos' || action === 'proxyzonos') {
      return proxyZonos(payload);
    }

    if (action === 'bigcartel' || action === 'proxybigcartel') {
      return proxyBigCartel(payload);
    }

    if (action === 'receiptlinkfetch') {
      return fetchReceiptLink(payload.url || payload.link || '');
    }

    throw new HttpsError('invalid-argument', `Unknown shipping action: ${action}`);
  },
);

// ── 3. Plaid Bank Link & Receipt AI (Callable) ──────────────────────────────
export const money = onCall(
  {
    region: REGION,
    cors: CALLABLE_CORS_ORIGINS,
    timeoutSeconds: 120,
    memory: '512MiB',
    secrets: [...(USE_TRANSACTIONAL_MAIL ? [MAIL_API_KEY] : []), GEMINI_API_KEY, OPENROUTER_API_KEY, PLAID_CLIENT_ID, PLAID_SECRET, TOKEN_ENCRYPTION_KEY],
  },
  async (request) => {
    assertCallablePublisher(request);
    const { op, payload = {}, idempotencyKey = '' } = request.data || {};
    const action = String(op || '').toLowerCase();

    if (action === 'plaid') {
      const cfg = await readCloudConfig();
      const run = () =>
        plaidAction(payload, {
          env: cfg.plaidEnv || 'production',
          clientId: PLAID_CLIENT_ID.value(),
          secret: PLAID_SECRET.value(),
          encryptionKey: TOKEN_ENCRYPTION_KEY.value(),
        });
      if (payload.op === 'exchange' && idempotencyKey) {
        const { value, replayed } = await runIdempotent('plaid-exchange', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    if (action === 'extractreceipt') {
      const cfg = await readCloudConfig();
      return extractReceipt(payload, {
        aiConfig: cfg,
        aiProvider: cfg.aiProvider || 'vertex',
        vertexModel: cfg.vertexModel || DEFAULT_VERTEX_MODEL,
        vertexLocation: cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
        vertexPdfFallback: cfg.vertexPdfFallback,
        geminiKey: GEMINI_API_KEY.value(),
        geminiModel: cfg.geminiModel,
        openRouterKey: OPENROUTER_API_KEY.value(),
        openRouterModel: cfg.openRouterModel,
      });
    }

    if (action === 'testreceiptai') {
      const cfg = await readCloudConfig();
      return testReceiptAi({
        aiConfig: cfg,
        aiProvider: cfg.aiProvider || 'vertex',
        vertexModel: cfg.vertexModel || DEFAULT_VERTEX_MODEL,
        vertexLocation: cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
        geminiKey: GEMINI_API_KEY.value(),
        geminiModel: cfg.geminiModel,
        openRouterKey: OPENROUTER_API_KEY.value(),
        openRouterModel: cfg.openRouterModel,
      });
    }

    if (action === 'listvertexmodels') {
      const cfg = await readCloudConfig();
      return listVertexModels({
        location: payload.location || cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
      });
    }

    if (action === 'testvertexmodel') {
      const cfg = await readCloudConfig();
      if (cfg.aiOff === true) return { ok: false, aiOff: true, error: AI_OFF };
      return testVertexModel({
        model: payload.model || cfg.vertexModel || DEFAULT_VERTEX_MODEL,
        location: payload.location || cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
      });
    }

    if (action === 'vertexread') {
      const cfg = await readCloudConfig();
      try {
        const out = await withAiMeter(cfg, ({ onUsage }) => vertexGenerateRead({
          onUsage,
          model: payload.model || cfg.vertexModel || DEFAULT_VERTEX_MODEL,
          location: payload.location || cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
          parts: payload.parts,
          schema: payload.schema,
          maxOutputTokens: payload.maxOutputTokens,
          pdfFallback: payload.pdfFallback !== undefined ? payload.pdfFallback : cfg.vertexPdfFallback,
          enforceRateLimit: true,
        }));
        return { ok: true, ...out };
      } catch (err) {
        return { ok: false, status: err?.status || 0, error: err?.message || 'Model Garden read failed.', ...(err?.aiOff ? { aiOff: true } : {}) };
      }
    }

    if (action === 'vertexchat') {
      const cfg = await readCloudConfig();
      try {
        return await withAiMeter(cfg, ({ onUsage }) => vertexGenerateChat({
          onUsage,
          model: payload.model || cfg.vertexModel || DEFAULT_VERTEX_MODEL,
          location: payload.location || cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
          contents: payload.contents,
          tools: payload.tools,
          systemInstruction: payload.systemInstruction,
          maxOutputTokens: payload.maxOutputTokens,
          think: payload.think !== false,
          enforceRateLimit: true,
        }));
      } catch (err) {
        return { ok: false, status: err?.status || 0, error: err?.message || 'Model Garden chat failed.', ...(err?.aiOff ? { aiOff: true } : {}) };
      }
    }

    if (action === 'aimeter') {
      if (payload.capDollars !== undefined) {
        const capDollars = Number(payload.capDollars);
        if (!isAiCap(capDollars)) return { ok: false, error: 'Choose a whole number of dollars from 1 to 100.' };
        await writeDoc('settings', 'cloudConfig', { aiMonthlyCap: capDollars });
      }
      // The owner's switch. Off stops every AI request on this server, the hourly receipt check included.
      if (payload.off !== undefined) {
        if (typeof payload.off !== 'boolean') return { ok: false, error: 'Choose on or off.' };
        await writeDoc('settings', 'cloudConfig', { aiOff: payload.off });
      }
      return { ok: true, meter: await readAiMeter(await readCloudConfig()) };
    }

    if (action === 'aistatus') {
      const cfg = await readCloudConfig();
      const modelName = String(cfg.geminiModel || 'gemini-3.8-flash');
      const aiProvider = cfg.aiProvider || 'vertex';
      const vertexModel = String(cfg.vertexModel || DEFAULT_VERTEX_MODEL);
      const vertexLocation = String(cfg.vertexLocation || DEFAULT_VERTEX_LOCATION);
      return {
        ok: true,
        aiProvider,
        vertex: {
          enabled: aiProvider === 'vertex',
          model: vertexModel,
          location: vertexLocation,
          pdfFallback: cfg.vertexPdfFallback !== false,
          configured: Boolean(vertexModel),
        },
        receiptAi: {
          geminiApiKey: Boolean(GEMINI_API_KEY.value()),
          openRouterApiKey: Boolean(OPENROUTER_API_KEY.value()),
          model: /^[a-zA-Z0-9.-]+$/.test(modelName),
          modelName,
        },
        plaidConfigured: Boolean(PLAID_CLIENT_ID.value() && PLAID_SECRET.value()),
        mailMode: USE_TRANSACTIONAL_MAIL ? 'transactional' : 'gmail',
        mailConfigured: USE_TRANSACTIONAL_MAIL && Boolean(MAIL_API_KEY.value() && cfg.mailProvider && cfg.mailFrom),
      };
    }

    throw new HttpsError('invalid-argument', `Unknown money action: ${action}`);
  },
);

// ── 4. Transactional & Campaign Mail (Callable) ─────────────────────────────
export const mail = onCall(
  {
    region: REGION,
    cors: CALLABLE_CORS_ORIGINS,
    timeoutSeconds: 60,
    memory: '256MiB',
    secrets: [...(USE_TRANSACTIONAL_MAIL ? [MAIL_API_KEY] : []), GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY],
  },
  async (request) => {
    const { op, payload = {}, idempotencyKey = '' } = request.data || {};
    const action = String(op || '').toLowerCase();

    if (action === 'notifypublisher') {
      const caller = await assertCallableAuthorOrPublisher(request);
      const allowed = await checkRateLimit(`notify_${caller.uid}`, 15, 60_000);
      if (!allowed) throw new HttpsError('resource-exhausted', 'Too many alerts sent recently. Wait a minute and retry.');

      const clean = (s) => String(s || '').replace(/[\x00-\x1F\x7F]+/g, ' ').trim();
      const kind = clean(payload.kind || 'Submission');
      const needsAction = /approval|payment|payout|transfer|reimburse/i.test(kind);
      const prefix = needsAction ? '[ACTION REQUIRED]' : '[Lyricalmyrical Inventory]';
      const subject = `${prefix} ${kind}${payload.bookTitle ? ` — ${clean(payload.bookTitle)}` : ''}`;
      const body = [
        `${kind}`,
        `Book: ${clean(payload.bookTitle || payload.bookId || '—')}`,
        `Author: ${caller.email}`,
        payload.summary ? `\n${clean(payload.summary)}` : '',
        `\nOpen app: ${APP_URL}`,
      ].join('\n');
      const htmlBody = buildNotifyEmailHtml({
        kind,
        needsAction,
        bookTitle: clean(payload.bookTitle),
        bookId: clean(payload.bookId),
        authorEmail: caller.email,
        submittedAt: payload.submittedAt || new Date().toISOString(),
        summary: clean(payload.summary),
        data: payload.data || {},
      });

      const run = async () => {
        const mailCfg = await resolveMailConfig();
        if (mailCfg.provider && mailCfg.apiKey && mailCfg.from) {
          await sendViaProvider({ to: PUBLISHER_EMAIL, subject, body, htmlBody }, mailCfg);
        } else {
          const accessToken = await getGmailAccess();
          await sendViaGmailApi({ to: PUBLISHER_EMAIL, subject, body, htmlBody }, { accessToken });
        }
        return { ok: true, notified: true };
      };
      if (idempotencyKey) {
        const { value, replayed } = await runIdempotent('notify', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    assertCallablePublisher(request);

    if (action === 'emailauthor') {
      const to = String(payload.to || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        throw new HttpsError('invalid-argument', 'Invalid recipient email address.');
      }
      const subject = String(payload.subject || `Payment Request — ${payload.bookTitle || 'Lyricalmyrical Books'}`);
      const body = String(payload.body || payload.message || '');
      const htmlBody = payload.htmlBody || buildAuthorPaymentEmailHtml(payload);
      const run = async () => {
        const mailCfg = await resolveMailConfig();
        if (mailCfg.provider && mailCfg.apiKey && mailCfg.from) {
          const sent = await sendViaProvider({ to, subject, body, htmlBody }, mailCfg);
          await recordMailSent(1).catch(() => { });
          return { ok: true, emailed: true, via: sent.provider };
        }
        const accessToken = await getGmailAccess();
        const sent = await sendViaGmailApi({ to, subject, body, htmlBody }, { accessToken });
        return { ok: true, emailed: true, via: sent.provider, threadId: sent.threadId };
      };
      if (idempotencyKey) {
        const { value, replayed } = await runIdempotent('emailauthor', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    if (action === 'sendcampaignemail') {
      const to = String(payload.to || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        throw new HttpsError('invalid-argument', 'Invalid recipient email address.');
      }
      const wantsThread = Boolean(payload.threadId) || payload.captureThread === true || payload.captureThread === 'true';
      const run = async () => {
        const msgOpts = {
          to,
          subject: String(payload.subject || 'Newsletter'),
          body: String(payload.body || ''),
          htmlBody: String(payload.htmlBody || ''),
          replyTo: String(payload.replyTo || ''),
          threadId: String(payload.threadId || ''),
          fromName: String(payload.fromName || ''),
          attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
        };
        if (wantsThread) {
          const accessToken = await getGmailAccess();
          if (payload.fromAlias) {
            const { aliases } = await getSendAsAliases({ accessToken });
            if (aliases.includes(payload.fromAlias)) msgOpts.from = payload.fromAlias;
          }
          const sent = await sendViaGmailApi(msgOpts, { accessToken });
          return {
            ok: true,
            emailed: true,
            via: payload.threadId ? 'gmail-thread-reply' : 'gmail-new-thread',
            threadId: sent.threadId,
          };
        }
        const mailCfg = await resolveMailConfig();
        if (mailCfg.provider && mailCfg.apiKey && mailCfg.from) {
          const sent = await sendViaProvider(msgOpts, mailCfg);
          await recordMailSent(1).catch(() => { });
          return { ok: true, emailed: true, via: sent.provider };
        }
        const accessToken = await getGmailAccess();
        const sent = await sendViaGmailApi(msgOpts, { accessToken });
        return { ok: true, emailed: true, via: sent.provider, threadId: sent.threadId };
      };
      if (idempotencyKey) {
        const { value, replayed } = await runIdempotent('campaign-mail', idempotencyKey, run);
        return { ...value, replayed };
      }
      return run();
    }

    if (action === 'getmailsenderinfo') {
      const accessToken = await getGmailAccess().catch(() => '');
      const sender = accessToken ? await getSendAsAliases({ accessToken }) : { primary: '', aliases: [] };
      const quota = await readMailQuota();
      return {
        ok: true,
        primary: sender.primary || PUBLISHER_EMAIL,
        aliases: sender.aliases,
        remainingQuota: quota.remaining,
        dailyLimit: quota.limit,
        sentToday: quota.sent,
      };
    }

    throw new HttpsError('invalid-argument', `Unknown mail action: ${action}`);
  },
);

// ── 5. Gmail Reading, Open Call & Schedule Control (Callable) ───────────────
export const gmail = onCall(
  {
    region: REGION,
    cors: CALLABLE_CORS_ORIGINS,
    timeoutSeconds: 120,
    memory: '512MiB',
    secrets: [GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY],
  },
  async (request) => {
    assertCallablePublisher(request);
    const { op, payload = {} } = request.data || {};
    const action = String(op || '').toLowerCase();

    if (action === 'receiptdailyschedule') {
      if (payload.op === 'set') {
        const hour = parseInt(payload.hour, 10);
        await writeDoc('opsState', 'receiptSweep', {
          enabled: payload.enabled === true || payload.enabled === 'true',
          every: payload.every === 'hour' ? 'hour' : 'day',
          hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 5,
        });
      }
      return readReceiptSweepStatus();
    }

    if (action === 'syncopencallsnapshot') {
      const contributors = (Array.isArray(payload.contributors) ? payload.contributors : []).slice(0, 1000);
      await writeDoc('opsState', 'openCallSync', { contributors, updatedAt: Date.now() });
      const byEmail = new Map(contributors.map((c) => [String(c.email || '').toLowerCase(), c]));
      const db = getDb();
      const snap = await db.collection('opsState').doc('openCallFindings').get();
      if (snap.exists && Array.isArray(snap.data()?.items)) {
        const kept = snap.data().items.filter((f) => {
          const c = byEmail.get(String(f.email || '').toLowerCase());
          if (!c) return false;
          if (f.type === 'credit' && c.creditReceived) return false;
          if (f.type === 'files' && c.filesReceived) return false;
          if (f.type === 'bounce' && c.undeliverable) return false;
          return true;
        });
        await writeDoc('opsState', 'openCallFindings', { items: kept, updatedAt: Date.now() }, { merge: false });
      }
      return { ok: true, count: contributors.length };
    }

    if (action === 'ocschedule') {
      const db = getDb();
      if (payload.op === 'set') {
        const minutes = Number(payload.minutes) === 60 ? 60 : 30;
        await writeDoc('opsState', 'openCallSync', {
          enabled: Boolean(payload.enabled),
          minutes,
          digest: Boolean(payload.digest),
        });
      }
      const snap = await db.collection('opsState').doc('openCallSync').get();
      const s = snap.exists ? (snap.data() || {}) : {};
      return {
        ok: true,
        enabled: Boolean(s.enabled),
        minutes: Number(s.minutes) === 60 ? 60 : 30,
        digest: Boolean(s.digest),
        lastRun: s.lastRun || '',
      };
    }

    const accessToken = await getGmailAccess();
    const deps = { accessToken, accountEmail: PUBLISHER_EMAIL, ownerEmail: PUBLISHER_EMAIL };

    if (action === 'scangmail') return scanBigCartelGmail(payload.daysBack || 30, deps);
    if (action === 'listreceiptemails') return listReceiptEmails(payload.q, payload.limit || 50, deps);
    if (action === 'getemailcontent') return getEmailContent(payload.id, deps);
    if (action === 'getemailcontents') {
      return getEmailContents(payload.ids, { includeFull: payload.attachments === 'full' }, deps);
    }
    if (action === 'getthreadcontent') return getThreadContent(payload.threadId, deps);
    if (action === 'getattachment') return getAttachment(payload, deps);
    if (action === 'getprofile') return getGmailProfile(deps);
    if (action === 'listmessages') return listGmailMessages(payload, deps);
    if (action === 'getmessage') return getGmailMessage(payload.id, { metadataOnly: false }, deps);
    if (action === 'getmessageheaders') return getGmailMessage(payload.id, { metadataOnly: true }, deps);
    if (action === 'scanopencallsubmissions') return scanOpenCallSubmissions(payload, deps);
    if (action === 'scanopencallreplies') return scanOpenCallReplies(payload.contributors || [], payload.daysBack || 120, deps);

    throw new HttpsError('invalid-argument', `Unknown gmail action: ${action}`);
  },
);

// ── 6. Google Sheets API v4 & Outbox Drain (Callable) ───────────────────────
export const sheets = onCall(
  {
    region: REGION,
    cors: CALLABLE_CORS_ORIGINS,
    timeoutSeconds: 120,
    memory: '512MiB',
  },
  async (request) => {
    assertCallablePublisher(request);
    const { op, payload = {} } = request.data || {};
    const action = String(op || 'drain').toLowerCase();

    if (action === 'drain') return drainSheetsOutbox();
    if (action === 'retryfailed') return retryFailedOutbox();
    if (action === 'verify') return verifySheetsConnection(payload);
    if (action === 'getbookdata') return getSheetBookData(payload.book, payload);
    if (action === 'reset' || action === 'rebuild') return applySheetsOperations([{ action: 'reset' }], payload);
    if (action === 'prune') return applySheetsOperations([{ action: 'prune', ...payload }], payload);
    if (action === 'renamebook') return applySheetsOperations([{ action: 'renamebook', ...payload }], payload);
    if (action === 'batch') {
      const rows = Array.isArray(payload.rows) ? payload.rows : [];
      return applySheetsOperations(rows, payload);
    }
    if (action === 'status') {
      const db = getDb();
      const [pendingSnap, failedSnap, statusSnap] = await Promise.all([
        db.collection('sheetsOutbox').where('status', '==', 'pending').count().get(),
        db.collection('sheetsOutbox').where('status', '==', 'failed').count().get(),
        db.collection('opsState').doc('sheetsStatus').get(),
      ]);
      return {
        ok: true,
        pending: pendingSnap.data().count,
        failed: failedSnap.data().count,
        serviceAccount: resolveRuntimeServiceAccount(),
        dedicatedSaEnabled: process.env.USE_DEDICATED_SA !== 'false',
        ...(statusSnap.exists ? statusSnap.data() : {}),
      };
    }

    throw new HttpsError('invalid-argument', `Unknown sheets action: ${action}`);
  },
);

// ── 7. Unified 15-minute Scheduler Tick (1 job total for free tier!) ────────
export const tick = onSchedule(
  {
    schedule: 'every 15 minutes',
    region: REGION,
    timeZone: 'America/Toronto',
    maxInstances: 1,
    timeoutSeconds: 300,
    memory: '512MiB',
    secrets: [
      GEMINI_API_KEY,
      OPENROUTER_API_KEY,
      ...(USE_TRANSACTIONAL_MAIL ? [MAIL_API_KEY] : []),
      GOOGLE_OAUTH_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET,
      TOKEN_ENCRYPTION_KEY,
    ],
  },
  async () => {
    const cfg = await readCloudConfig();
    await runTickJob({
      ownerEmail: PUBLISHER_EMAIL,
      aiConfig: cfg,
      aiProvider: cfg.aiProvider || 'vertex',
      vertexModel: cfg.vertexModel || DEFAULT_VERTEX_MODEL,
      vertexLocation: cfg.vertexLocation || DEFAULT_VERTEX_LOCATION,
      vertexPdfFallback: cfg.vertexPdfFallback,
      geminiKey: GEMINI_API_KEY.value(),
      geminiModel: cfg.geminiModel,
      openRouterKey: OPENROUTER_API_KEY.value(),
      openRouterModel: cfg.openRouterModel,
      mailCfg: await resolveMailConfig().catch(() => ({})),
      getAccessToken: () => getGmailAccess(),
      drainSheets: () => drainSheetsOutbox(),
    });
  },
);

// ── 8. One-Click Google OAuth2 Connect / Callback / Disconnect (HTTP) ───────
export const googleAuth = onRequest(
  {
    region: REGION,
    cors: false,
    timeoutSeconds: 60,
    memory: '256MiB',
    secrets: [GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY],
  },
  withHttpHandler(async (req, res) => {
    const sub = String(req.path || '/').toLowerCase();

    if (sub.endsWith('/callback')) {
      const code = String(req.query?.code || '');
      const state = String(req.query?.state || '');
      if (!code || !state) {
        res.status(400).send('Missing OAuth code or state. Close this tab and try again from Settings › Cloud Services.');
        return;
      }
      try {
        await exchangeGoogleAuthCode({
          code,
          state,
          clientId: GOOGLE_OAUTH_CLIENT_ID.value(),
          clientSecret: GOOGLE_OAUTH_CLIENT_SECRET.value(),
          redirectUri: resolveGoogleRedirectUri(req),
          encryptionKey: TOKEN_ENCRYPTION_KEY.value(),
        });
        res.status(200).send(`<!doctype html><html><body style="font-family:system-ui;padding:32px;max-width:480px;margin:40px auto">
          <h2>Connected ✓</h2>
          <p>${PUBLISHER_EMAIL} is now connected for Gmail, Receipt Finder, and Open Call.</p>
          <p><a href="${APP_URL}">Return to Lyricalmyrical Inventory</a></p>
        </body></html>`);
      } catch (err) {
        res.status(400).send(`<!doctype html><html><body style="font-family:system-ui;padding:32px;max-width:480px;margin:40px auto">
          <h2>Could not connect</h2>
          <p>${String(err?.message || 'OAuth failed').replace(/[<>]/g, '')}</p>
          <p><a href="${APP_URL}">Return to Lyricalmyrical Inventory</a></p>
        </body></html>`);
      }
      return;
    }

    await requirePublisher(req);

    if (sub.endsWith('/disconnect') || req.body?.op === 'disconnect') {
      const out = await disconnectGoogleOAuth({ encryptionKey: TOKEN_ENCRYPTION_KEY.value() });
      res.status(200).json({ ok: true, ...out });
      return;
    }

    const url = await createGoogleAuthUrl({
      clientId: GOOGLE_OAUTH_CLIENT_ID.value(),
      redirectUri: resolveGoogleRedirectUri(req),
      encryptionKey: TOKEN_ENCRYPTION_KEY.value(),
    });
    res.status(200).json({ ok: true, url });
  }),
);

// ── 9. Google Workspace Add-on HTTP Endpoint (replaces GmailAddon.gs) ───────
const addonOAuthClient = new OAuth2Client();

/**
 * Who may call the add-on endpoint: the add-ons account Google keeps for THIS
 * project, or the publisher. Any Google Cloud customer can make a valid token
 * for this public address with a service account of their own, so "ends in
 * .gserviceaccount.com" is not enough.
 * https://developers.google.com/workspace/add-ons/guides/alternate-runtimes#validate-requests
 */
export function isAllowedAddonCaller(payload) {
  const email = String(payload?.email || '').toLowerCase();
  return payload?.email_verified === true && (email === ADDON_SERVICE_ACCOUNT || email === PUBLISHER_EMAIL);
}

export const gmailAddon = onRequest(
  {
    region: REGION,
    cors: false,
    timeoutSeconds: 60,
    memory: '256MiB',
  },
  async (req, res) => {
    try {
      const authHeader = String(req.headers?.authorization || '');
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Missing Google Workspace authorization token' });
        return;
      }
      const endpointUrl = resolveGmailAddonEndpoint(req);
      const ticket = await addonOAuthClient.verifyIdToken({ idToken: token, audience: endpointUrl });
      const payload = ticket.getPayload();
      if (!isAllowedAddonCaller(payload)) {
        res.status(403).json({ error: 'Unauthorized Workspace Add-on caller' });
        return;
      }
      const out = await handleGmailAddonEvent(req.body || {}, { endpointUrl });
      res.status(200).json(out);
    } catch (err) {
      console.error('[gmailAddon]', err?.message || err);
      res.status(401).json({ error: 'Invalid Workspace Add-on request' });
    }
  },
);
