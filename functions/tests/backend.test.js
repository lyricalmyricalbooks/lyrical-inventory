import { describe, it, expect, beforeEach, vi } from 'vitest';
import { proxyCanadaPost, validateCanadaPostUrl, clearCanadaPostMemCache } from '../src/proxies/canadapost.js';
import { proxyChitChats, isValidChitChatsRequest } from '../src/proxies/chitchats.js';
import { proxyZonos } from '../src/proxies/zonos.js';
import { proxyBigCartel, isValidBigCartelUrl } from '../src/proxies/bigcartel.js';
import { fetchReceiptLink, isPrivateIp } from '../src/proxies/link-fetch.js';
import { plaidAction } from '../src/plaid.js';
import { extractReceipt, receiptModelChain, isModelRefused, testReceiptAi } from '../src/receipt-ai.js';
import { buildMimeMessage, sendViaProvider } from '../src/mail/providers.js';
import { buildNotifyEmailHtml, buildAuthorPaymentEmailHtml } from '../src/mail/templates.js';
import { parseGmailPayload, extractBigCartelFinancials, getGmailProfile, listGmailMessages, getGmailMessage, getAttachment } from '../src/gmail.js';
import { evaluateDueJobs } from '../src/scheduler.js';
import { bookSheetName, normalizeCcy, rowSortKey, rowFingerprint, computeOverviewKpis, extractSpreadsheetId } from '../src/sheets.js';
import { handleGmailAddonEvent } from '../src/gmail-addon.js';
import { runIdempotent } from '../src/idempotency.js';
import { ADDON_SERVICE_ACCOUNT, PUBLISHER_EMAIL } from '../src/config.js';
import { isAllowedAddonCaller, resolveGoogleRedirectUri, resolveGmailAddonEndpoint, resolveRuntimeServiceAccount } from '../src/index.js';

function createFakeDb() {
  const store = new Map();
  const makeDoc = (path) => ({
    path,
    async get() {
      const val = store.get(path);
      return { exists: val !== undefined, data: () => (val ? structuredClone(val) : undefined) };
    },
    async set(data, opts) {
      if (opts?.merge && store.has(path)) {
        store.set(path, { ...store.get(path), ...structuredClone(data) });
      } else {
        store.set(path, structuredClone(data));
      }
    },
    async delete() {
      store.delete(path);
    },
  });
  return {
    _store: store,
    collection(col) {
      return { doc: (id) => makeDoc(`${col}/${id}`) };
    },
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        delete: (ref) => ref.delete(),
      };
      return fn(tx);
    },
  };
}

const mockJsonRes = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(headers),
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  arrayBuffer: async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
});

describe('Phase 1 — Shipping & Store Proxies', () => {
  beforeEach(() => clearCanadaPostMemCache());

  it('validates Canada Post allowlist and rejects traversal/credentials', () => {
    expect(validateCanadaPostUrl('https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/rating/v1/prices')).toBeTruthy();
    expect(validateCanadaPostUrl('https://evil.example/prices')).toBeNull();
    expect(validateCanadaPostUrl('https://api.canadapost-postescanada.ca/../etc/passwd')).toBeNull();
    expect(validateCanadaPostUrl('https://user:pass@api.canadapost-postescanada.ca/foo')).toBeNull();
  });

  it('negotiates Canada Post media types on 406 and caches OAuth token', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, headers: opts.headers, method: opts.method, redirect: opts.redirect });
      if (url.includes('/oauth2/token')) return mockJsonRes({ access_token: 'tok-123' });
      if (opts.headers.Accept === 'application/json') return mockJsonRes({ err: 'not acceptable' }, 406);
      return mockJsonRes({ priceQuotes: [] }, 200);
    };
    const out = await proxyCanadaPost(
      {
        endpoint: 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/rating/v1/prices',
        apiKey: 'cp-key',
        apiSecret: 'cp-sec',
        jsonPayload: '{}',
        zonosAccountKey: 'z-1',
      },
      { fetchImpl, db: null },
    );
    expect(out.ok).toBe(true);
    expect(out.authMode).toBe('oauth');
    expect(out.mediaType).toBe('application/vnd.cpc.ship.rate-v4+json');
    expect(typeof out.json).toBe('string');
    expect(calls[1].redirect).toBe('manual');
    expect(calls[1].headers['X-CPC-Zonos-Key']).toBe('z-1');
  });

  it('enforces Chit Chats URL + method allowlist and blocks redirects', async () => {
    expect(isValidChitChatsRequest('https://chitchats.com/api/v1/clients/123/shipments', 'POST', false).ok).toBe(true);
    expect(isValidChitChatsRequest('https://chitchats.com/api/v1/clients/123/shipments/abc/buy', 'GET', false).ok).toBe(false);
    expect(isValidChitChatsRequest('https://evil.example/api/v1/clients/123/shipments', 'GET', false).ok).toBe(false);
    expect(isValidChitChatsRequest('https://chitchats.com/labels/shipments/abc.pdf', 'POST', true).ok).toBe(false);

    let seenRedirect = '';
    const out = await proxyChitChats(
      { endpoint: 'https://chitchats.com/labels/shipments/abc123.pdf', method: 'GET', isArtifact: true, apiKey: 'cc-key' },
      {
        fetchImpl: async (_url, opts) => {
          seenRedirect = opts.redirect;
          return mockJsonRes('%PDF-1.4', 200, { 'content-type': 'application/pdf' });
        },
      },
    );
    expect(seenRedirect).toBe('manual');
    expect(out.ok).toBe(true);
    expect(Buffer.from(out.base64, 'base64').toString()).toBe('%PDF-1.4');
  });

  it('preserves Big Cartel { ok: true, code, content } envelope on 4xx', async () => {
    expect(isValidBigCartelUrl('https://api.bigcartel.com/v1/accounts/1/orders')).toBe(true);
    expect(isValidBigCartelUrl('https://evil.example/v1/accounts')).toBe(false);
    const out = await proxyBigCartel(
      { url: 'https://api.bigcartel.com/v1/accounts/1/orders', username: 'u', password: 'p' },
      { fetchImpl: async () => mockJsonRes('Not Found', 404) },
    );
    expect(out).toEqual({ ok: true, code: 404, content: 'Not Found' });
  });

  it('proxies Zonos GraphQL cleanly', async () => {
    const out = await proxyZonos(
      { query: '{ viewer { id } }', apiKey: 'z-tok' },
      { fetchImpl: async () => mockJsonRes({ data: { viewer: { id: '1' } } }) },
    );
    expect(out.ok).toBe(true);
    expect(out.data.viewer.id).toBe('1');
  });

  it('blocks private/RFC1918/metadata IPs on receipt link fetch', async () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('192.168.1.5')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('93.184.216.34')).toBe(false);

    const blocked = await fetchReceiptLink('https://internal.example/receipt', {
      lookupImpl: async () => [{ address: '169.254.169.254' }],
      fetchImpl: async () => { throw new Error('should not fetch'); },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/Blocked unsafe/);

    const loginPage = await fetchReceiptLink('https://vendor.example/receipt', {
      lookupImpl: async () => [{ address: '93.184.216.34' }],
      fetchImpl: async () => mockJsonRes('<form><input type="password"></form>', 200, { 'content-type': 'text/html' }),
    });
    expect(loginPage.ok).toBe(false);
    expect(loginPage.error).toMatch(/sign in/);
  });
});

describe('Phase 1 — Plaid & Receipt AI', () => {
  it('imports legacy PLAID_ITEMS encrypted and never leaks access tokens', async () => {
    const db = createFakeDb();
    const encKey = 'test-enc-key-32-chars-minimum-ok';
    const imported = await plaidAction(
      { op: 'importItems', itemsJson: JSON.stringify([{ itemId: 'item_1', token: 'access-prod-secret', institution: 'RBC', added: '2026-01-10' }]) },
      { db, encryptionKey: encKey, clientId: 'cid', secret: 'sec', env: 'production' },
    );
    expect(imported.ok).toBe(true);
    expect(imported.imported).toBe(1);
    expect(JSON.stringify(imported)).not.toContain('access-prod-secret');

    const stored = db._store.get('privateConfig/plaid');
    expect(stored.encrypted).toMatch(/^v1:/);
    expect(stored.encrypted).not.toContain('access-prod-secret');

    const status = await plaidAction(
      { op: 'status' },
      {
        db,
        encryptionKey: encKey,
        clientId: 'cid',
        secret: 'sec',
        env: 'production',
        fetchImpl: async (url) => {
          if (url.endsWith('/item/get')) return mockJsonRes({ item: { error: null } });
          return mockJsonRes({ accounts: [{ account_id: 'acc_1', name: 'Chequing', mask: '1234', type: 'depository' }] });
        },
      },
    );
    expect(status.ok).toBe(true);
    expect(status.items[0].itemId).toBe('item_1');
    expect(status.items[0].accounts[0].mask).toBe('1234');
    expect(JSON.stringify(status)).not.toContain('access-prod-secret');
  });

  it('builds Gemini fallback chain and detects model refusal vs key errors', () => {
    expect(receiptModelChain('gemini-3.8-flash')[0]).toBe('gemini-3.8-flash');
    expect(isModelRefused(404, 'not found')).toBe(true);
    expect(isModelRefused(403, 'API key not valid')).toBe(false);
    expect(isModelRefused(429, 'limit: 0 for this model')).toBe(true);
  });

  it('falls back from Gemini 429 to OpenRouter and blocks invalid storagePath', async () => {
    const out = await extractReceipt(
      { email: { subject: 'Invoice #1', body: 'Total $42.00 CAD' }, files: [] },
      {
        db: null,
        geminiKey: 'gem-key',
        openRouterKey: 'or-key',
        openRouterModel: 'openrouter/free',
        fetchImpl: async (url) => {
          if (url.includes('generativelanguage.googleapis.com')) return mockJsonRes('quota', 429);
          return mockJsonRes({
            choices: [{ finish_reason: 'stop', message: { content: '```json\n{"receipts":[{"vendor":"Acme","amount":42,"currency":"CAD"}]}\n```' } }],
          });
        },
      },
    );
    expect(out.ok).toBe(true);
    expect(out.via).toBe('openrouter');
    expect(out.receipts[0].vendor).toBe('Acme');

    const badPath = await extractReceipt(
      { email: { body: 'hi' }, files: [{ storagePath: 'receipts/other-book/secret.pdf' }] },
      { db: null, geminiKey: 'gem-key' },
    );
    expect(badPath.ok).toBe(false);
    expect(badPath.error).toMatch(/Invalid receipt storage path/);
  });
});

describe('Phase 2 & 3 — Mail, MIME, Gmail & Open Call', () => {
  it('encodes UTF-8 headers and thread references in MIME messages', () => {
    const mime = buildMimeMessage({
      from: 'lyricalmyricalbooks@gmail.com',
      fromName: 'Élodie Presse',
      to: 'artist@example.com',
      subject: 'Sélection — Photobook',
      inReplyTo: '<prev@mail.gmail.com>',
      references: '<root@mail.gmail.com> <prev@mail.gmail.com>',
      body: 'Bonjour!',
      htmlBody: '<p>Bonjour!</p>',
      attachments: [{ filename: 'invoice.pdf', mimeType: 'application/pdf', base64: Buffer.from('PDF').toString('base64') }],
    });
    expect(mime).toContain('=?UTF-8?B?');
    expect(mime).toContain('In-Reply-To: <prev@mail.gmail.com>');
    expect(mime).toContain('References: <root@mail.gmail.com> <prev@mail.gmail.com>');
    expect(mime).toContain('multipart/mixed');
  });

  it('sends multiple attachments through Mailgun and renders luxury HTML templates', async () => {
    let sentForm = null;
    const out = await sendViaProvider(
      {
        to: 'a@example.com',
        subject: 'Invoice',
        body: 'Attached',
        attachments: [
          { filename: 'a.pdf', mimeType: 'application/pdf', base64: Buffer.from('1').toString('base64') },
          { filename: 'b.pdf', mimeType: 'application/pdf', base64: Buffer.from('2').toString('base64') },
        ],
      },
      { provider: 'mailgun', apiKey: 'mg-key', from: 'ops@example.com', domain: 'mg.example.com' },
      {
        fetchImpl: async (_url, opts) => {
          sentForm = opts.body;
          return mockJsonRes({ id: '1' });
        },
      },
    );
    expect(out.provider).toBe('mailgun');
    expect(sentForm.getAll('attachment').length).toBe(2);

    expect(buildNotifyEmailHtml({ kind: 'Payout Request', needsAction: true, data: { qty: 3 } })).toContain('ACTION REQUIRED');
    expect(buildAuthorPaymentEmailHtml({ bookTitle: 'Hound', amountDue: '120.00', currency: 'CAD' })).toContain('120.00');
  });

  it('preserves unfiltered attachment idx in parseGmailPayload and computes Big Cartel promo rules', () => {
    const parsed = parseGmailPayload({
      id: 'm1',
      threadId: 't1',
      internalDate: '1700000000000',
      payload: {
        headers: [{ name: 'Subject', value: 'Hello' }, { name: 'From', value: 'Shop <a@b.com>' }],
        parts: [
          { filename: 'notes.txt', mimeType: 'text/plain', body: { attachmentId: 'att0', size: 10 } },
          { filename: 'inv.pdf', mimeType: 'application/pdf', body: { attachmentId: 'att1', size: 200 } },
        ],
      },
    });
    expect(parsed.attachments[0].idx).toBe(0);
    expect(parsed.attachments[1].idx).toBe(1);
    expect(parsed.attachments[1].name).toBe('inv.pdf');

    const fin = extractBigCartelFinancials('Subtotal: $80.00\nDiscount code: LMBCOLLECTIVE\nTotal: $50.00', 2);
    expect(fin.discountAmount).toBe(40);
    expect(fin.discountSource).toBe('code-rule');
    expect(fin.shippingPaid).toBe(10);
  });
});

describe('Phase 4 & 5 — Scheduler Tick, Sheets Helpers, Idempotency & Gmail Add-on', () => {
  it('evaluates due jobs accurately in America/Toronto time', () => {
    // 2026-06-15 10:05 UTC = 06:05 EDT (Toronto)
    const nowMs = Date.parse('2026-06-15T10:05:00Z');
    const out = evaluateDueJobs({
      receiptState: { enabled: true, every: 'day', hour: 6 },
      ocState: { enabled: true, minutes: 30, lastRun: '2026-06-15T09:20:00Z' },
      nowMs,
    });
    expect(out.due.receiptDaily).toBe(true);
    expect(out.due.openCall).toBe(true);
    expect(out.due.drainSheets).toBe(true);
  });

  it('normalizes currencies, sorts dates, fingerprints rows, and computes Overview KPIs', () => {
    expect(bookSheetName('Book: A/B?')).toBe('Book AB');
    expect(normalizeCcy('CA$')).toBe('CAD');
    expect(normalizeCcy('US$')).toBe('USD');
    expect(rowSortKey('invalid')).toBe('9999-12-31');
    expect(extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit')).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');

    const r1 = ['id1', '2026-06-10', 'Hound', 'order', '#1', 'Fair', 2, 'CAD', 20, 40, 40, 'OK', '', ''];
    const r2 = ['id2', '2026-06-10', 'Hound', 'order', '#1', 'Fair', 2, 'CAD', 20, 40, 40, 'OK', '', ''];
    expect(rowFingerprint(r1)).toBe(rowFingerprint(r2));

    const kpi = computeOverviewKpis([
      r1,
      ['id3', '2026-06-10', 'Hound', 'shipping', '#1', 'Fair', 1, 'CAD', 10, 10, 10, 'OK', '', ''],
      ['id4', '2026-06-10', 'Hound', 'expense', 'INV-1', 'Printer', 1, 'CAD', 100, 100, 100, 'OK', '', ''],
      ['id5', '2026-06-10', 'Hound', 'order', '#2', 'Fair', 1, 'CAD', 20, 20, 20, 'VOID', '', ''],
    ], Date.parse('2026-06-15T12:00:00Z'));
    expect(kpi.unitsSold).toBe(2);
    expect(kpi.revenueCAD).toBe(50);
    expect(kpi.expenseCAD).toBe(100);
  });

  it('guarantees at-most-once execution via runIdempotent', async () => {
    const db = createFakeDb();
    let runs = 0;
    const first = await runIdempotent('canadapost', 'order-123-label', async () => {
      runs++;
      return { pin: 'PIN999' };
    }, { db });
    const second = await runIdempotent('canadapost', 'order-123-label', async () => {
      runs++;
      return { pin: 'DIFFERENT' };
    }, { db });
    expect(runs).toBe(1);
    expect(first).toEqual({ replayed: false, value: { pin: 'PIN999' } });
    expect(second).toEqual({ replayed: true, value: { pin: 'PIN999' } });
  });

  it('writes Gmail Add-on HTTP submissions into emailReceiptInbox', async () => {
    const db = createFakeDb();
    const res = await handleGmailAddonEvent(
      {
        commonEventObject: {
          parameters: { addonAction: 'submit', messageId: 'msg99' },
          formInputs: {
            vendor: { stringInputs: { value: ['Paper Co'] } },
            amount: { stringInputs: { value: ['55.25'] } },
            currency: { stringInputs: { value: ['cad'] } },
            date: { stringInputs: { value: ['2026-06-12'] } },
            category: { stringInputs: { value: ['Printing & Production'] } },
          },
        },
      },
      { db, uploadAttachment: false },
    );
    expect(res.renderActions.action.notification.text).toContain('Sent to Lyricalmyrical Inventory');
    const saved = db._store.get('emailReceiptInbox/gmail_msg99');
    expect(saved.source).toBe('gmail-addon');
    expect(JSON.parse(saved.data).amount).toBe(55.25);
  });

  it("lets only this project's add-ons account, or the publisher, call the add-on endpoint", () => {
    const allowed = (email, email_verified = true) => isAllowedAddonCaller({ email, email_verified });
    expect(allowed(ADDON_SERVICE_ACCOUNT)).toBe(true);
    expect(allowed(PUBLISHER_EMAIL)).toBe(true);
    expect(allowed(PUBLISHER_EMAIL, false)).toBe(false);
    // Anyone can make these in a Google Cloud project of their own.
    expect(allowed('robot@somebody-else.iam.gserviceaccount.com')).toBe(false);
    expect(allowed('service-123456789012@gcp-sa-gsuiteaddons.iam.gserviceaccount.com')).toBe(false);
    expect(allowed('reader@example.com')).toBe(false);
    expect(isAllowedAddonCaller(undefined)).toBe(false);
  });

  it('stores only real receipt files from the add-on, under a name and type of our own', async () => {
    const saved = [];
    const storageBucket = { file: (path) => ({ save: async (bytes, opts) => { saved.push({ path, type: opts.contentType }); } }) };
    const base64 = Buffer.from('x').toString('base64');
    await handleGmailAddonEvent({
      commonEventObject: {
        parameters: { addonAction: 'submit', messageId: '../../public/msg1' },
        formInputs: { amount: { stringInputs: { value: ['5'] } }, currency: { stringInputs: { value: ['CAD'] } } },
      },
      attachments: [
        { name: 'bill.pdf', mimeType: 'text/html', base64 },
        { name: 'page.html', mimeType: 'text/html', base64 },
        { name: 'drawing.svg', mimeType: 'image/svg+xml', base64 },
        { name: '../photo', mimeType: 'image/jpeg', base64 },
        { name: 'empty.pdf', mimeType: 'application/pdf', base64: '' },
        ...Array.from({ length: 20 }, () => ({ name: 'more.png', mimeType: 'image/png', base64 })),
      ],
    }, { db: createFakeDb(), storageBucket });
    expect(saved[0]).toEqual({ path: 'receipts/email-imports/publicmsg1/bill.pdf', type: 'application/pdf' });
    expect(saved[1]).toEqual({ path: 'receipts/email-imports/publicmsg1/_photo', type: 'image/jpeg' });
    expect(saved.slice(2).every((f) => f.type === 'image/png')).toBe(true);
    expect(saved).toHaveLength(7);
  });

  it('resolves canonical OAuth callback, add-on endpoint, and active runtime SA', () => {
    expect(resolveGoogleRedirectUri({ headers: { host: 'googleauth-bhfe23m4nq-uc.a.run.app' } }))
      .toBe('https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/googleAuth/callback');
    expect(resolveGoogleRedirectUri({ headers: { host: 'us-central1-lyricalmyrical-37c46.cloudfunctions.net' } }))
      .toBe('https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/googleAuth/callback');
    // On the live server a made-up Host header changes nothing; only the emulator uses a local address.
    expect(resolveGoogleRedirectUri({ headers: { host: '127.0.0.1:5001' } }))
      .toBe('https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/googleAuth/callback');
    expect(resolveGmailAddonEndpoint({ headers: { 'x-forwarded-host': 'localhost.example.com' } }))
      .toBe('https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/gmailAddon');
    vi.stubEnv('FUNCTIONS_EMULATOR', 'true');
    expect(resolveGoogleRedirectUri({ headers: { host: '127.0.0.1:5001' } }))
      .toBe('http://127.0.0.1:5001/lyricalmyrical-37c46/us-central1/googleAuth/callback');
    vi.unstubAllEnvs();
    expect(resolveGmailAddonEndpoint({ headers: { host: 'gmailaddon-bhfe23m4nq-uc.a.run.app' } }))
      .toBe('https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/gmailAddon');
    expect(resolveRuntimeServiceAccount({})).toBe('inventory-functions@lyricalmyrical-37c46.iam.gserviceaccount.com');
    expect(resolveRuntimeServiceAccount({ USE_DEDICATED_SA: 'false' })).toBe('448719824639-compute@developer.gserviceaccount.com');
  });

  it('exposes Gmail REST parity ops (profile, list, message, headers, attachmentId)', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      if (url.endsWith('/profile')) return { ok: true, json: async () => ({ emailAddress: 'lyricalmyricalbooks@gmail.com' }) };
      if (url.includes('/messages?')) return { ok: true, json: async () => ({ messages: [{ id: 'm1' }], nextPageToken: 'tok2' }) };
      if (url.includes('/attachments/att-9')) return { ok: true, json: async () => ({ data: 'YWJj' }) };
      return { ok: true, json: async () => ({ id: 'm1', payload: { headers: [{ name: 'Subject', value: 'Inv' }] } }) };
    };
    const deps = { accessToken: 'tok', fetchImpl };
    await expect(getGmailProfile(deps)).resolves.toEqual({ emailAddress: 'lyricalmyricalbooks@gmail.com' });
    await expect(listGmailMessages({ q: 'receipt', pageToken: 'tok1', maxResults: 25 }, deps))
      .resolves.toEqual({ messages: [{ id: 'm1' }], nextPageToken: 'tok2' });
    await expect(getGmailMessage('m1', { metadataOnly: true }, deps)).resolves.toMatchObject({ id: 'm1' });
    await expect(getGmailMessage('m1', { metadataOnly: false }, deps)).resolves.toMatchObject({ id: 'm1' });
    await expect(getAttachment({ messageId: 'm1', attachmentId: 'att-9' }, deps))
      .resolves.toEqual({ ok: true, base64: 'YWJj', data: 'YWJj' });
    expect(urls.some(u => u.includes('pageToken=tok1'))).toBe(true);
    expect(urls.some(u => u.includes('format=metadata'))).toBe(true);
    expect(urls.some(u => u.includes('/attachments/att-9'))).toBe(true);
  });

  it('testReceiptAi falls back to OpenRouter when Gemini returns 402 and reports failure if both fail', async () => {
    const fetchFallback = async (url) => {
      if (new URL(String(url)).hostname === 'generativelanguage.googleapis.com') {
        return { ok: false, status: 402 };
      }
      return { ok: true, status: 200 };
    };
    const fallbackOut = await testReceiptAi({
      geminiKey: 'gem-bad',
      geminiModel: 'gemini-3.8-flash',
      openRouterKey: 'or-good',
      openRouterModel: 'openrouter/free',
      fetchImpl: fetchFallback,
    });
    expect(fallbackOut).toMatchObject({
      ok: true,
      aiOk: true,
      via: 'openrouter',
      fallback: true,
      geminiStatus: 402,
      model: 'openrouter/free',
    });

    const bothFail = await testReceiptAi({
      geminiKey: 'gem-bad',
      openRouterKey: 'or-bad',
      fetchImpl: async () => ({ ok: false, status: 402 }),
    });
    expect(bothFail).toMatchObject({
      ok: true,
      aiOk: false,
      aiStatus: 402,
      openRouterStatus: 402,
    });
  });
});
