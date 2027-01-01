import { afterEach, describe, expect, it, vi } from 'vitest';
import { askScript, postToScript, sendText, tellScript, whoAnswers } from '../src/data/sheet-script.js';
import { SCRIPT_PAGE_REPLY } from '../src/lib/script-reply.js';

const URL_ = 'https://script.google.com/macros/s/abc/exec';
const answers = (body, { status = 200 } = {}) => {
  const fetch = vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

describe('the door to the Google Sheet script', () => {
  it('asks with the action first and every value safe in an address', async () => {
    const fetch = answers({ ok: true, rows: [] });
    expect(await askScript(URL_, 'getBookData', { book: 'Salt & Ink?', limit: 5 })).toEqual({ ok: true, rows: [] });
    expect(fetch.mock.calls[0][0]).toBe(`${URL_}?action=getBookData&book=Salt%20%26%20Ink%3F&limit=5`);
    await askScript(`${URL_}?user=1`, 'scanGmail', 'q=a%20b');
    expect(fetch.mock.calls[1][0]).toBe(`${URL_}?user=1&action=scanGmail&q=a%20b`);
  });

  it('tells it as plain text, which needs no permission round trip', async () => {
    const fetch = answers({ ok: true });
    await tellScript(URL_, 'ocschedule', { op: 'get' }, { idToken: 't', eventId: 'e' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init.headers['Content-Type']).toMatch(/^text\/plain/);
    expect(JSON.parse(init.body)).toEqual({ version: 2, action: 'ocschedule', idToken: 't', eventId: 'e', payload: { op: 'get' } });
    await tellScript(URL_, 'testReceiptAi');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ version: 2, action: 'testReceiptAi' });
  });

  it('says in plain words what went wrong, and whether to try again', async () => {
    answers('', { status: 503 });
    await expect(askScript(URL_, 'scanGmail')).rejects.toMatchObject({ status: 503, retryable: true, message: expect.stringContaining('HTTP 503') });
    answers('', { status: 404 });
    await expect(tellScript(URL_, 'plaid', {})).rejects.toMatchObject({ status: 404, retryable: false });
    answers('<html>Sign in</html>');
    await expect(tellScript(URL_, 'plaid', {})).rejects.toThrow(SCRIPT_PAGE_REPLY);
  });

  it('hands over the whole answer when a purchase hangs on it', async () => {
    answers('', { status: 500 });
    expect((await postToScript(URL_, 'proxycanadapost', {})).status).toBe(500);
  });

  it('sends a row unread when the browser may not read the answer', async () => {
    const fetch = answers('');
    await sendText(URL_, 'row', { mode: 'no-cors' });
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', mode: 'no-cors', body: 'row' });
  });

  it('reads what the script says it is, and null for anything else', async () => {
    answers({ service: 'lyrical-sheets-webhook-v68' });
    expect(await whoAnswers(URL_)).toEqual({ ok: true, status: 200, report: { service: 'lyrical-sheets-webhook-v68' } });
    answers('<html>');
    expect(await whoAnswers(URL_)).toMatchObject({ ok: true, report: null });
    answers('no', { status: 403 });
    expect(await whoAnswers(URL_)).toEqual({ ok: false, status: 403, report: null });
  });
});
