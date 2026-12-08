import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

// The hourly receipt check in the Google Sheet script (v60), run for real in a
// sandbox with Gmail, Firestore and Gemini stood in for.
const source = fs.readFileSync(path.resolve('apps-script/Code.gs'), 'utf8');
const NOW = Date.parse('2026-11-27T12:00:00Z');
class PinnedDate extends Date {
  constructor(...args) { if (args.length) super(...args); else super(NOW); }
  static now() { return NOW; }
}

function hourly({ properties = {}, messages = [], receipts = [{ vendor: 'Printer', amount: 42, currency: 'CAD', date: '2026-11-27' }], aiStatus = 200, senders = null, triggers = [], links = {}, plaid = null } = {}) {
  const props = { GEMINI_API_KEY: 'server-secret', ...properties };
  const written = [], searches = [], aiCalls = [], created = [], fetched = [], plaidCalls = [];
  const ctx = vm.createContext({
    Date: PinnedDate,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => (key in props ? props[key] : null),
      setProperty: (key, value) => { props[key] = value; },
    }) },
    UrlFetchApp: { fetch: (url, options = {}) => {
      url = String(url);
      if (url.startsWith('https://firestore.googleapis.com/') && url.endsWith('/settings/receiptSenders')) {
        return { getResponseCode: () => (senders ? 200 : 404),
          getContentText: () => JSON.stringify({ fields: { data: { stringValue: JSON.stringify(senders || {}) } } }) };
      }
      if (url.startsWith('https://firestore.googleapis.com/') && url.endsWith('/settings/taxCenter')) {
        return { getResponseCode: () => 404, getContentText: () => '{}' };
      }
      if (url in links) {
        fetched.push(url);
        const l = links[url];
        return { getResponseCode: () => l.code || 200, getHeaders: () => ({ 'Content-Type': l.type }),
          getBlob: () => ({ getBytes: () => Array.from({ length: l.size || 10 }, () => 1) }), getContentText: () => l.body || '' };
      }
      if (/^https:\/\/(sandbox|production)\.plaid\.com\//.test(url)) {
        const body = JSON.parse(options.payload);
        plaidCalls.push({ url, body });
        const answer = plaid ? plaid(url.replace(/^https:\/\/\w+\.plaid\.com/, ''), body) : { code: 200, data: {} };
        return { getResponseCode: () => answer.code || 200, getContentText: () => JSON.stringify(answer.data || {}) };
      }
      if (url.startsWith('https://firestore.googleapis.com/')) {
        written.push(JSON.parse(JSON.parse(options.payload).fields.data.stringValue));
        return { getResponseCode: () => 200, getContentText: () => '{}' };
      }
      aiCalls.push({ url, body: JSON.parse(options.payload) });
      return { getResponseCode: () => aiStatus, getContentText: () => JSON.stringify({ candidates: [{ finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify({ receipts: typeof receipts === 'function' ? receipts(aiCalls.length) : receipts }) }] } }] }) };
    } },
    GmailApp: { search: (q) => { searches.push(q); return [messages]; }, getMessagesForThreads: threads => threads },
    ScriptApp: {
      getOAuthToken: () => 'owner-token',
      getProjectTriggers: () => triggers,
      deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: name => ({ timeBased: () => ({
        everyHours: n => ({ create: () => { created.push({ name, every: n + 'h' }); triggers.push({ getHandlerFunction: () => name }); } }),
        atHour: hour => ({ everyDays: () => ({ create: () => { created.push({ name, hour }); triggers.push({ getHandlerFunction: () => name }); } }) }),
      }) }),
    },
    Utilities: { formatDate: date => date.toISOString().slice(0, 10), base64Encode: () => 'AAAA' },
    Session: { getScriptTimeZone: () => 'UTC' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getName: () => 'Ledger' }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) },
    console,
  });
  vm.runInContext(source, ctx);
  vm.runInContext("verifyFirebaseCaller_ = () => ({ uid: \"p\" }); requirePublisher_ = verifyFirebaseCaller_;", ctx);
  const status = () => JSON.parse(props.RECEIPT_DAILY_STATUS || '{}');
  return { ctx, props, written, searches, aiCalls, created, triggers, status, fetched, plaidCalls };
}

const mail = (when, { id, subject = 'Your receipt', from = 'Printer <billing@printer.ca>', body = 'Total $42.00', html = '', attachments = [] } = {}) => ({
  getDate: () => new Date(when), getSubject: () => subject, getFrom: () => from, getPlainBody: () => body,
  getBody: () => html, getId: () => id || 'msg-' + when, getAttachments: () => attachments,
});
const secs = iso => Math.floor(Date.parse(iso) / 1000);

describe('hourly receipt check (v60)', () => {
  it('reads mail since it last looked and files what it finds, without guessing a currency', () => {
    const s = hourly({
      properties: { RECEIPT_HOURLY_SINCE: String(secs('2026-11-27T11:00:00Z')) },
      messages: [mail('2026-11-27T11:20:00Z')],
      receipts: [{ vendor: 'Printer', amount: 42, subtotal: 37.17, tax: 4.83, supplierTaxNumber: '123456789RT0001', taxLines: [{ name: 'HST', rate: 13, amount: 4.83 }] }],
    });
    s.ctx.receiptHourlyScan();
    expect(s.searches[0]).toContain('category:purchases');
    expect(s.searches[0]).toContain('after:' + (secs('2026-11-27T11:00:00Z') - 3600));
    expect(s.written).toHaveLength(1);
    expect(s.written[0]).toMatchObject({ vendor: 'Printer', currency: '', source: 'hourly-sweep', subtotal: 37.17, tax: 4.83,
      supplierTaxNumber: '123456789RT0001', taxLines: [{ name: 'HST', rate: 13, amount: 4.83 }], emailSubject: 'Your receipt' });
    // Next hour starts where this one began.
    expect(s.props.RECEIPT_HOURLY_SINCE).toBe(String(secs('2026-11-27T12:00:00Z')));
    expect(s.status().text).toMatch(/Read 1 email, found 1 receipt/);
  });

  it('never pays twice for an email it already read', () => {
    const s = hourly({ properties: { RECEIPT_HOURLY_SINCE: String(secs('2026-11-27T11:00:00Z')), RECEIPT_HOURLY_SEEN: JSON.stringify(['msg-a']) },
      messages: [mail('2026-11-27T10:30:00Z', { id: 'msg-a' }), mail('2026-11-27T11:10:00Z', { id: 'msg-b' })] });
    s.ctx.receiptHourlyScan();
    expect(s.aiCalls).toHaveLength(1);
    expect(JSON.parse(s.props.RECEIPT_HOURLY_SEEN)).toEqual(['msg-a', 'msg-b']);
  });

  it('sets aside notices and amount-less mail without an AI read', () => {
    const s = hourly({ messages: [
      mail('2026-11-27T11:00:00Z', { subject: 'Your order has shipped' }),
      mail('2026-11-27T11:05:00Z', { body: 'Hello there' }),
      mail('2026-11-27T11:10:00Z', { body: 'Hello there', attachments: [{ getContentType: () => 'application/pdf', getSize: () => 1000, getBytes: () => [] }] }),
    ] });
    s.ctx.receiptHourlyScan();
    expect(s.aiCalls).toHaveLength(1);
    expect(s.status().text).toMatch(/2 set aside as not receipts/);
  });

  it('follows the sender lists saved in the app', () => {
    const s = hourly({ senders: { never: ['spam.com'], always: ['shop.ca'] }, messages: [
      mail('2026-11-27T11:00:00Z', { from: 'deals@mail.spam.com' }),
      mail('2026-11-27T11:05:00Z', { from: 'orders@shop.ca', body: 'Thanks for your order', subject: 'Hi' }),
    ] });
    s.ctx.receiptHourlyScan();
    // The never sender is skipped; the always sender is read despite no amount.
    expect(s.aiCalls).toHaveLength(1);
    expect(s.status().text).toMatch(/1 from senders you never want read/);
  });

  it('passes on the order details a store embedded in its email', () => {
    const html = '<script type="application/ld+json">{"@type":"Order","merchant":{"name":"Paper Co"},"orderNumber":"PS-9","price":"42.00","priceCurrency":"CAD"}</script>';
    const s = hourly({ messages: [mail('2026-11-27T11:00:00Z', { html })] });
    s.ctx.receiptHourlyScan();
    const sent = JSON.parse(s.aiCalls[0].body.contents[0].parts[0].text);
    expect(sent.orderStructuredData).toMatchObject({ vendor: 'Paper Co', reference: 'PS-9', amount: 42, currency: 'CAD' });
  });

  it('leaves what it cannot finish for the next hour instead of skipping it', () => {
    const many = Array.from({ length: 30 }, (_, i) => mail(new Date(Date.parse('2026-11-27T10:00:00Z') + i * 60000).toISOString(), { id: 'm' + i }));
    const s = hourly({ messages: many });
    s.ctx.receiptHourlyScan();
    expect(s.aiCalls).toHaveLength(25);
    // The cursor stops just before the 26th email.
    expect(Number(s.props.RECEIPT_HOURLY_SINCE)).toBe(secs('2026-11-27T10:25:00Z') - 1);
    expect(s.status().text).toMatch(/5 more will be read next hour/);
  });

  it('stops on a spent allowance and keeps its place', () => {
    const s = hourly({ properties: { RECEIPT_HOURLY_SINCE: String(secs('2026-11-27T09:00:00Z')) }, aiStatus: 429,
      messages: [mail('2026-11-27T11:00:00Z'), mail('2026-11-27T11:30:00Z')] });
    s.ctx.receiptHourlyScan();
    expect(s.written).toHaveLength(0);
    expect(Number(s.props.RECEIPT_HOURLY_SINCE)).toBe(secs('2026-11-27T11:00:00Z') - 1);
    expect(s.status().text).toMatch(/Stopped/);
  });

  it('lists an email whose receipt is only behind a link', () => {
    const html = '<p>Thanks for paying $12.00</p><a href="https://pay.example.com/r/1">View receipt</a>';
    const s = hourly({ receipts: [], messages: [mail('2026-11-27T11:00:00Z', { id: 'link-1', subject: 'Payment received', html })] });
    s.ctx.receiptHourlyScan();
    expect(JSON.parse(s.props.RECEIPT_LINK_ONLY)).toEqual([expect.objectContaining({ id: 'link-1', link: 'https://pay.example.com/r/1', subject: 'Payment received' })]);
  });

  it('starts from the daily scan’s last day when switched over, and never more than two weeks back', () => {
    const s = hourly();
    expect(s.ctx.receiptHourlyStart_('', secs('2026-11-27T12:00:00Z'), '2026-11-25')).toBe(secs('2026-11-26T00:00:00Z'));
    expect(s.ctx.receiptHourlyStart_('', secs('2026-11-27T12:00:00Z'), '')).toBe(secs('2026-11-25T12:00:00Z'));
    expect(s.ctx.receiptHourlyStart_(String(secs('2026-01-01T00:00:00Z')), secs('2026-11-27T12:00:00Z'), '')).toBe(secs('2026-11-13T12:00:00Z'));
  });

  it('never throws out of the trigger', () => {
    const s = hourly();
    s.ctx.GmailApp.search = () => { throw new Error('Gmail unavailable'); };
    expect(() => s.ctx.receiptHourlyScan()).not.toThrow();
    expect(s.status().text).toContain('Failed');
  });

  it('is armed every hour, replacing the daily trigger, and reports itself', () => {
    const triggers = [{ getHandlerFunction: () => 'receiptDailyScan' }];
    const s = hourly({ triggers });
    const call = payload => s.ctx.doPost({ postData: { contents: JSON.stringify({ version: 2, action: 'receiptDailySchedule', payload }) } });
    expect(call({ op: 'set', enabled: true, every: 'hour' })).toMatchObject({ ok: true, enabled: true, every: 'hour' });
    expect(s.created).toEqual([{ name: 'receiptHourlyScan', every: '1h' }]);
    expect(triggers.map(t => t.getHandlerFunction())).toEqual(['receiptHourlyScan']);
    call({ op: 'set', enabled: false });
    expect(triggers).toHaveLength(0);
    expect(s.ctx.doGet({ parameter: {} }).capabilities.receiptHourlySweep).toBe(true);
  });

  it('downloads a PDF behind a "view your receipt" link and files the receipt with the link', () => {
    const html = '<p>Thanks for paying $12.00</p><a href="https://pay.example.com/r/1">View receipt</a>';
    const s = hourly({ receipts: n => (n === 1 ? [] : [{ vendor: 'Pay Co', amount: 12, currency: 'CAD' }]),
      links: { 'https://pay.example.com/r/1': { type: 'application/pdf' } },
      messages: [mail('2026-11-27T11:00:00Z', { id: 'link-2', subject: 'Payment received', html })] });
    s.ctx.receiptHourlyScan();
    expect(s.fetched).toEqual(['https://pay.example.com/r/1']);
    expect(s.aiCalls).toHaveLength(2);
    expect(s.aiCalls[1].body.contents[0].parts.some(p => p.inlineData?.mimeType === 'application/pdf')).toBe(true);
    expect(s.written[0]).toMatchObject({ vendor: 'Pay Co', receipt: 'https://pay.example.com/r/1', fromLink: 'https://pay.example.com/r/1' });
    expect(JSON.parse(s.props.RECEIPT_LINK_ONLY || '[]')).toEqual([]);
    expect(s.status().text).toMatch(/1 of them downloaded from a “view your receipt” link/);
  });

  it('reads a receipt web page behind the link, and leaves a sign-in page on the list', () => {
    const page = '<html><body><h1>Receipt</h1><p>Paper Co</p><p>Total $12.00 CAD</p><script>x()</script></body></html>';
    const s = hourly({ receipts: n => (n === 1 ? [] : [{ vendor: 'Paper Co', amount: 12 }]),
      links: { 'https://pay.example.com/r/2': { type: 'text/html; charset=utf-8', body: page } },
      messages: [mail('2026-11-27T11:00:00Z', { id: 'p', html: '<a href="https://pay.example.com/r/2">View your receipt</a> $12.00' })] });
    s.ctx.receiptHourlyScan();
    expect(JSON.parse(s.aiCalls[1].body.contents[0].parts[0].text).body).toContain('Total $12.00 CAD');
    expect(JSON.parse(s.aiCalls[1].body.contents[0].parts[0].text).body).not.toContain('x()');
    expect(s.written).toHaveLength(1);

    const login = hourly({ receipts: [],
      links: { 'https://pay.example.com/r/3': { type: 'text/html', body: '<form>Sign in <input type="password"> $0.00</form>' } },
      messages: [mail('2026-11-27T11:00:00Z', { id: 'q', html: '<a href="https://pay.example.com/r/3">View receipt</a> $9.00' })] });
    login.ctx.receiptHourlyScan();
    expect(login.aiCalls).toHaveLength(1);
    expect(JSON.parse(login.props.RECEIPT_LINK_ONLY)).toEqual([expect.objectContaining({ id: 'q' })]);
  });

  it('refuses links it should not download', () => {
    const s = hourly({ links: { 'https://big.example.com/r': { type: 'application/pdf', size: 13 * 1024 * 1024 } } });
    expect(s.ctx.receiptLinkFetch_('http://plain.example.com/r')).toEqual({ reason: 'Not a safe link' });
    expect(s.ctx.receiptLinkFetch_('https://big.example.com/r')).toEqual({ reason: 'The receipt is too large' });
  });

  it('answers the app’s request to download a link', () => {
    const s = hourly({ links: { 'https://pay.example.com/r/9': { type: 'image/png' } } });
    const out = s.ctx.doPost({ postData: { contents: JSON.stringify({ version: 2, action: 'receiptLinkFetch', payload: { link: 'https://pay.example.com/r/9' } }) } });
    expect(out).toEqual({ ok: true, file: { mimeType: 'image/png', data: 'AAAA' } });
    expect(s.ctx.doGet({ parameter: {} }).capabilities.receiptLinkFetch).toBe(true);
  });
});

describe('bank link through Plaid (v61, accounts and kinds v62)', () => {
  const call = (s, payload) => s.ctx.doPost({ postData: { contents: JSON.stringify({ version: 2, action: 'plaid', payload }) } });

  it('says when the keys are missing, without calling Plaid', () => {
    const s = hourly();
    expect(call(s, { op: 'status' })).toEqual({ ok: true, configured: false, env: 'production', accountSelection: true, items: [] });
    expect(call(s, { op: 'linkToken' })).toMatchObject({ ok: false, error: expect.stringContaining('PLAID_CLIENT_ID') });
    expect(s.plaidCalls).toHaveLength(0);
  });

  it('connects a bank, keeps its token in the script and pages through transactions', () => {
    const s = hourly({ properties: { PLAID_CLIENT_ID: 'cid', PLAID_SECRET: 'sec', PLAID_ENV: 'sandbox' }, plaid: (path, body) => {
      if (path === '/link/token/create') return { data: { link_token: 'link-sandbox-1' } };
      if (path === '/item/public_token/exchange') return { data: { item_id: 'item-1', access_token: 'access-sandbox-secret' } };
      if (path === '/transactions/sync') return { data: { added: [{ transaction_id: 't1', date: '2026-11-20', name: 'PAPER CO', amount: 12, iso_currency_code: 'CAD', pending: false, account_id: 'acc-1',
        payment_channel: 'in store', personal_finance_category: { primary: 'GENERAL_MERCHANDISE', detailed: 'GENERAL_MERCHANDISE_OFFICE_SUPPLIES' }, location: { address: 'kept out' } }],
        accounts: [{ account_id: 'acc-1', name: 'TD Visa', mask: '1234', type: 'credit', subtype: 'credit card', balances: { current: 500 } }],
        modified: [], removed: [{ transaction_id: 't0' }], next_cursor: body.cursor ? 'c3' : 'c2', has_more: false } };
      return { code: 400, data: { error_code: 'INVALID' } };
    } });
    expect(call(s, { op: 'linkToken' })).toEqual({ ok: true, linkToken: 'link-sandbox-1' });
    expect(s.plaidCalls[0].url).toBe('https://sandbox.plaid.com/link/token/create');
    expect(s.plaidCalls[0].body).toMatchObject({ client_id: 'cid', secret: 'sec', products: ['transactions'], country_codes: ['CA', 'US'] });
    const linked = call(s, { op: 'exchange', publicToken: 'public-sandbox-abcdef123456', institution: 'Test Bank' });
    expect(linked.items).toEqual([{ itemId: 'item-1', institution: 'Test Bank', added: '2026-11-27' }]);
    expect(JSON.stringify(linked)).not.toContain('access-sandbox-secret');
    expect(JSON.parse(s.props.PLAID_ITEMS)[0].token).toBe('access-sandbox-secret');
    const page = call(s, { op: 'sync', itemId: 'item-1', cursor: 'c1' });
    expect(s.plaidCalls[2].body).toMatchObject({ access_token: 'access-sandbox-secret', cursor: 'c1' });
    expect(page).toEqual({ ok: true,
      accounts: [{ account_id: 'acc-1', name: 'TD Visa', mask: '1234', type: 'credit', subtype: 'credit card' }],
      added: [{ transaction_id: 't1', date: '2026-11-20', name: 'PAPER CO', merchant_name: undefined, amount: 12, iso_currency_code: 'CAD', pending: false,
        account_id: 'acc-1', payment_channel: 'in store', authorized_date: '', pending_transaction_id: '', merchant_entity_id: '', category: 'GENERAL_MERCHANDISE', category_detail: 'GENERAL_MERCHANDISE_OFFICE_SUPPLIES' }],
      modified: [], removed: ['t0'], nextCursor: 'c3', hasMore: false });
    expect(call(s, { op: 'remove', itemId: 'item-1' })).toEqual({ ok: true, items: [] });
    expect(s.plaidCalls[3].url).toBe('https://sandbox.plaid.com/item/remove');
  });

  it('refuses a made-up token and an unknown bank', () => {
    const s = hourly({ properties: { PLAID_CLIENT_ID: 'cid', PLAID_SECRET: 'sec' } });
    expect(call(s, { op: 'exchange', publicToken: 'nope' })).toMatchObject({ ok: false });
    expect(call(s, { op: 'sync', itemId: 'ghost' })).toEqual({ ok: false, error: 'That bank is not connected any more' });
  });

  it('lists linked accounts in status, enables account_selection_enabled in update mode, and refreshes best-effort (v64)', () => {
    const s = hourly({
      properties: {
        PLAID_CLIENT_ID: 'cid',
        PLAID_SECRET: 'sec',
        PLAID_ENV: 'sandbox',
        PLAID_ITEMS: JSON.stringify([
          { itemId: 'item-ok', token: 'access-ok', institution: 'TD Bank', added: '2026-11-27' },
          { itemId: 'item-login', token: 'access-login', institution: 'RBC', added: '2026-11-28' },
        ]),
      },
      plaid: (path, body) => {
        if (path === '/item/get') {
          if (body.access_token === 'access-login') return { data: { item: { error: { error_code: 'ITEM_LOGIN_REQUIRED' } } } };
          return { data: { item: { error: null, consent_expiration_time: '2027-05-01T00:00:00Z' } } };
        }
        if (path === '/accounts/get') {
          return {
            data: {
              accounts: [
                { account_id: 'acc-1', name: 'Chequing', official_name: 'TD Everyday Chequing', mask: '0011', type: 'depository', subtype: 'checking', balances: { current: 1000 } },
                { account_id: 'acc-2', name: 'TD Visa', mask: '1234', type: 'credit', subtype: 'credit card', balances: { current: 250 } },
              ],
            },
          };
        }
        if (path === '/link/token/create') return { data: { link_token: 'link-update-1' } };
        if (path === '/transactions/refresh') return { code: 400, data: { error_code: 'PRODUCT_NOT_READY' } };
        return { code: 400, data: { error_code: 'INVALID' } };
      },
    });

    expect(s.ctx.doGet({ parameter: {} }).capabilities.plaidAccounts).toBe(true);

    const status = call(s, { op: 'status' });
    expect(status.ok).toBe(true);
    expect(status.accountSelection).toBe(true);
    expect(status.items[0]).toMatchObject({
      itemId: 'item-ok',
      needsLogin: false,
      accounts: [
        { account_id: 'acc-1', name: 'TD Everyday Chequing', mask: '0011', type: 'depository', subtype: 'checking' },
        { account_id: 'acc-2', name: 'TD Visa', mask: '1234', type: 'credit', subtype: 'credit card' },
      ],
    });
    expect(JSON.stringify(status)).not.toContain('balances');
    expect(status.items[1]).toMatchObject({ itemId: 'item-login', needsLogin: true });
    expect(status.items[1].accounts).toBeUndefined();
    expect(s.plaidCalls.filter(c => c.url.endsWith('/accounts/get'))).toHaveLength(1);

    expect(call(s, { op: 'linkToken', itemId: 'item-ok', accountSelection: true })).toEqual({ ok: true, linkToken: 'link-update-1' });
    const updateWithAccounts = s.plaidCalls[s.plaidCalls.length - 1].body;
    expect(updateWithAccounts.access_token).toBe('access-ok');
    expect(updateWithAccounts.update).toEqual({ account_selection_enabled: true });
    expect(updateWithAccounts.products).toBeUndefined();

    expect(call(s, { op: 'linkToken', itemId: 'item-ok' })).toEqual({ ok: true, linkToken: 'link-update-1' });
    const updatePlain = s.plaidCalls[s.plaidCalls.length - 1].body;
    expect(updatePlain.access_token).toBe('access-ok');
    expect(updatePlain.update).toBeUndefined();

    expect(call(s, { op: 'refresh', itemId: 'item-ok' })).toEqual({ ok: true });
    expect(s.plaidCalls[s.plaidCalls.length - 1].url).toBe('https://sandbox.plaid.com/transactions/refresh');
  });
});
