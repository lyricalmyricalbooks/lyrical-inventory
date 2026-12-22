import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as router from '../src/lib/openrouter-chat.js';
import * as quota from '../src/lib/gemini-quota.js';
import { runIntelTurn } from '../src/lib/gemini-chat.js';
import { geminiUsesThinkingLevel } from '../src/lib/gemini-models.js';
import { buildHarness } from './helpers/extract-decl.js';
import { claudeOn, withClaude } from '../src/lib/claude-chat.js';

const good = () => ({ ok: true, status: 200, json: async () => ({ model: 'selected/model', choices: [{ message: { content: '{"total":12}' }, finish_reason: 'stop' }] }) });

describe('backup AI requests', () => {
  it('reports provider errors carried inside HTTP 200 responses', async () => {
    await expect(router.runOpenRouterTurn({ apiKey: 'b', model: 'm', userText: 'hello', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ error: { code: 402, message: 'Key limit exceeded' } }) }) }))
      .rejects.toMatchObject({ status: 402, message: 'Key limit exceeded' });
  });

  it('sends images, PDF files and the receipt schema to OpenRouter', async () => {
    const fetchImpl = vi.fn(async () => good());
    expect(typeof router.runOpenRouterRead).toBe('function');
    const out = await router.runOpenRouterRead({ apiKey: 'b', parts: [{ text: 'Read the receipt' }, { inline_data: { mime_type: 'image/jpeg', data: 'aA==' } }, { inlineData: { mimeType: 'application/pdf', data: 'cA==' } }], schema: { type: 'OBJECT', properties: { total: { type: 'NUMBER' } } }, fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer b');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('openrouter/free');
    expect(body.messages[0].content).toContainEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aA==' } });
    expect(body.messages[0].content).toContainEqual({ type: 'file', file: { filename: 'document.pdf', file_data: 'data:application/pdf;base64,cA==' } });
    expect(body.response_format.json_schema.schema.properties.total.type).toBe('number');
    expect(out).toMatchObject({ text: '{"total":12}', model: 'selected/model', via: 'openrouter' });
  });
});

describe('backup reader when no free model fits the request', () => {
  const noProvider = () => ({ ok: false, status: 404, json: async () => ({ error: { code: 404, message: 'No endpoints found that can handle the requested parameters' } }) });
  const parts = [{ text: 'Read the receipt' }, { inlineData: { mimeType: 'application/pdf', data: 'cA==' } }];

  it('asks for less, one step at a time, instead of giving up', async () => {
    const fetchImpl = vi.fn().mockImplementationOnce(async () => noProvider()).mockImplementationOnce(async () => noProvider()).mockImplementation(async () => good());
    const out = await router.runOpenRouterRead({ apiKey: 'b', parts, schema: { type: 'OBJECT', properties: {} }, fetchImpl });
    const bodies = fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies[0].provider).toEqual({ require_parameters: true });
    expect(bodies[1].provider).toBeUndefined();
    expect(bodies[1].messages[0].content.some(p => p.type === 'file')).toBe(true);
    expect(bodies[2].messages[0].content.every(p => p.type === 'text')).toBe(true);
    expect(out.text).toBe('{"total":12}');
  });

  it('does not retry an unrelated failure', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 402, json: async () => ({ error: { code: 402, message: 'Insufficient credits' } }) }));
    await expect(router.runOpenRouterRead({ apiKey: 'b', parts, fetchImpl })).rejects.toMatchObject({ status: 402 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('receipt fallback', () => {
  function reader(primary, settings = { geminiKey: 'g', openRouterKey: 'b' }, { resting = false } = {}) {
    const backup = vi.fn(async () => ({ text: '{"total":12}', via: 'openrouter' }));
    const noteSpent = vi.fn();
    const call = buildHarness({ names: ['_callAiForReceipts', 'askGeminiOrBackup'], deps: { TAX_CENTER: { settings }, vertexOn: () => false, runVertexRead: vi.fn(), friendlyVertexError: (e) => e.message, _callGeminiForReceipts: primary, runOpenRouterRead: backup, friendlyOpenRouterError: router.friendlyOpenRouterError, _friendlyScanError: e => `friendly(${e.message})`,
      _geminiResting: () => resting, _geminiNoteSpent: noteSpent }, returns: '_callAiForReceipts' });
    return { call, backup, noteSpent };
  }
  it('retries the same receipt with the saved backup after quota exhaustion', async () => {
    const h = reader(async () => { throw Object.assign(new Error('Quota exceeded'), { status: 429 }); });
    const parts = [{ text: 'receipt' }];
    expect((await h.call('g', parts)).via).toBe('openrouter');
    expect(h.backup).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'b', parts }));
  });
  it('names both readers when the backup fails too, without changing what counts as fatal', async () => {
    const h = reader(async () => { throw Object.assign(new Error('Bad key'), { status: 400 }); });
    h.backup.mockRejectedValue(Object.assign(new Error('No endpoints found that can handle this'), { status: 404 }));
    const error = await h.call('g', []).catch(e => e);
    expect(error.message).toBe('Google: friendly(Bad key). OpenRouter: no OpenRouter provider currently supports everything this request needs — retry, or choose a compatible model in Settings › AI and receipts');
    expect(error.status).toBe(404);
    expect(error.classifyAs).toMatch(/^OpenRouter: /);
    expect(error.classifyAs).not.toMatch(/Google/);
  });
  it('says the Google reader was skipped when its allowance is known to be spent', async () => {
    const h = reader(async () => ({ text: 'unused' }), undefined, { resting: true });
    h.backup.mockRejectedValue(new Error('No endpoints found'));
    expect((await h.call('g', []).catch(e => e)).message).toMatch(/^Google: its free allowance is used up for now/);
  });
  it('does not spend backup requests when Gemini succeeds', async () => {
    const h = reader(async () => ({ text: 'primary' }));
    expect((await h.call('g', [])).text).toBe('primary');
    expect(h.backup).not.toHaveBeenCalled();
  });
  it('does not fall back when the user cancels', async () => {
    const h = reader(async () => { throw new DOMException('Stopped', 'AbortError'); });
    await expect(h.call('g', [])).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.backup).not.toHaveBeenCalled();
  });
  it('records the failure, so the next receipt can skip a spent allowance', async () => {
    const quota = Object.assign(new Error('Quota exceeded'), { status: 429 });
    const h = reader(async () => { throw quota; });
    await h.call('g', []);
    expect(h.noteSpent).toHaveBeenCalledWith(quota);
  });
  it('goes straight to the backup while Google’s allowance is known to be spent', async () => {
    const primary = vi.fn();
    const h = reader(primary, undefined, { resting: true });
    expect((await h.call('g', [])).via).toBe('openrouter');
    expect(primary).not.toHaveBeenCalled();
  });
  it('still asks Google while resting when no backup is saved', async () => {
    const primary = vi.fn(async () => ({ text: 'primary' }));
    const h = reader(primary, { geminiKey: 'g' }, { resting: true });
    expect((await h.call('g', [])).text).toBe('primary');
  });
  it('works with a backup key alone', async () => {
    const primary = vi.fn();
    const h = reader(primary, { openRouterKey: 'b' });
    expect((await h.call('', [])).via).toBe('openrouter');
    expect(primary).not.toHaveBeenCalled();
  });
});
import { extractFoundReceipts } from '../src/lib/receipt-finder-client.js';

describe('Gmail Finder shared AI', () => {
  it('uses app AI without requiring a separate deployment', async () => {
    const readAi = vi.fn(async () => ({ text: '{"receipts":[{"vendor":"Shop","amount":12}]}' }));
    const out = await extractFoundReceipts({ email: { body: 'Invoice', fileParts: [] }, readAi });
    expect(out.receipts[0].vendor).toBe('Shop');
    expect(readAi.mock.calls[0][0][0].text).toContain('paymentStatus');
  });
  it('rejects a truncated extraction before importing any draft', async () => {
    await expect(extractFoundReceipts({ email: { body: 'Invoice', fileParts: [] }, readAi: async () => ({ text: '{"receipts":[]}', truncated: true }) })).rejects.toThrow(/finish/);
  });
});

describe('provider boundary integration', () => {
  it('sends exhausted Gemini receipt requests to OpenRouter with only the backup credential', async () => {
    const requests = [];
    const fetchImpl = async (url, init) => {
      requests.push({ url, ...init });
      return url.includes('generativelanguage')
        ? { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exhausted' } }) }
        : good();
    };
    const read = buildHarness({
      names: ['_callAiForReceipts', 'askGeminiOrBackup', '_callGeminiForReceipts', 'askGemini', 'geminiModelRefused', 'geminiUsesThinkingLevel', 'geminiErrorBody', '_geminiNoModelError', 'GEMINI_THINKING_READ', 'GEMINI_THINKING_MODES', '_geminiThinkingMode', '_geminiThinkingPatch', 'GEMINI_SINGLE_ATTEMPT_BYTES'],
      deps: { TAX_CENTER: { settings: { openRouterKey: 'backup-test-key' } },
        vertexOn: () => false, runVertexRead: vi.fn(), friendlyVertexError: (e) => e.message,
        fetch: fetchImpl, DOMException, _geminiModelChain: () => ['gemini-test'],
        _geminiUnavailable: new Set(), _geminiAwaitCooldown: async () => {}, _geminiNoteThrottle: () => {},
        _geminiResting: () => false, _geminiNoteSpent: () => 0,
        runOpenRouterRead: args => router.runOpenRouterRead({ ...args, fetchImpl }), friendlyOpenRouterError: router.friendlyOpenRouterError, _friendlyScanError: e => e.message },
      returns: '_callAiForReceipts',
    });
    expect((await read('google-test-key', [{ text: 'Return receipt JSON' }])).text).toBe('{"total":12}');
    const backup = requests.filter(request => request.url.includes('openrouter'));
    expect(backup).toHaveLength(1);
    expect(backup[0].headers.Authorization).toBe('Bearer backup-test-key');
    expect(JSON.stringify(backup)).not.toContain('google-test-key');
  });
});

// ── One AI reader ───────────────────────────────────────────────────────────
// Receipt scanning and the assistant used to walk Google's models with two
// hand-kept copies of the same loop, and the copies drifted. Both now go
// through askGemini and askGeminiOrBackup in gemini-quota.js. These run the
// two real callers against one stubbed network and check they do the same
// thing: step past a model that answers "limit: 0", and hand over to the
// backup the same way when Google cannot answer at all.
describe('receipt scanning and the assistant share one Gemini reader', () => {
  const CHAIN = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
  const zero = (model) => json(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: ${model}` } });
  const answer = (text) => json(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
  const backupAnswer = (content) => json(200, { model: 'backup/model', choices: [{ message: { content }, finish_reason: 'stop' }] });

  /** A network where `refuses(model)` decides which Google models answer "limit: 0". */
  function network(refuses, { quotaSpent = false } = {}) {
    const seen = [];
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('openrouter.ai')) { seen.push('openrouter'); return backupAnswer('{"total":7}'); }
      const model = u.match(/models\/([^:]+):generateContent/)[1];
      seen.push(model);
      if (quotaSpent) return json(429, { error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details' } });
      return refuses(model) ? zero(model) : answer('{"total":7}');
    });
    return { fetchImpl, seen };
  }

  function receiptReader(settings) {
    return buildHarness({
      names: ['_callAiForReceipts', '_callGeminiForReceipts', 'GEMINI_THINKING_READ', 'GEMINI_THINKING_MODES', '_geminiThinkingMode', '_geminiThinkingPatch', 'GEMINI_SINGLE_ATTEMPT_BYTES'],
      deps: {
        TAX_CENTER: { settings }, DOMException, vertexOn: () => false, runVertexRead: vi.fn(), friendlyVertexError: (e) => e.message,
        // The real shared module, not stand-ins: this is what the scanner runs.
        askGemini: quota.askGemini, askGeminiOrBackup: quota.askGeminiOrBackup, _friendlyScanError: quota._friendlyScanError,
        geminiUsesThinkingLevel, runOpenRouterRead: router.runOpenRouterRead, friendlyOpenRouterError: router.friendlyOpenRouterError,
      },
      returns: '_callAiForReceipts',
    });
  }

  function assistant(settings) {
    const setIntelStatus = vi.fn();
    const ask = buildHarness({
      names: ['backupProvider', 'askWithFallback', 'askOthers'],
      deps: {
        claudeOn, withClaude, runClaudeTurn: vi.fn(), vertexOn: () => false, runVertexTurn: vi.fn(), shortVertexModelLabel: (m) => m,
        TAX_CENTER: { settings }, INTEL_HISTORY: [], INTEL_TOOL_SCHEMAS: [],
        intelContext: () => ({}), questionFor: () => ({ systemInstruction: 'sys' }), intelAbort: { signal: undefined },
        setIntelStatus, console: { warn: () => {} },
        askGeminiOrBackup: quota.askGeminiOrBackup, runIntelTurn, runOpenRouterTurn: router.runOpenRouterTurn,
        friendlyChatError: quota._friendlyScanError, friendlyOpenRouterError: router.friendlyOpenRouterError,
      },
      returns: 'askWithFallback',
    });
    return { ask, setIntelStatus };
  }

  beforeEach(() => {
    // The chain and the "this key can't use that" set are shared on purpose,
    // so each test starts both callers from the same clean slate.
    quota._geminiUnavailable.clear();
    quota._geminiClearRest();
    try { localStorage.removeItem('lm_gemini_models'); } catch (_) { /* no storage */ }
  });
  afterEach(() => vi.unstubAllGlobals());

  it('both step past models that answer "limit: 0" instead of stopping', async () => {
    const refuses = (m) => m === 'gemini-3.8-flash' || m === 'gemini-3.6-flash';

    const scan = network(refuses);
    vi.stubGlobal('fetch', scan.fetchImpl);
    const read = await receiptReader({ geminiKey: 'g' })('g', [{ text: 'Read this receipt' }]);
    expect(read).toMatchObject({ text: '{"total":7}', model: 'gemini-3.5-flash-lite' });

    quota._geminiUnavailable.clear();
    const chat = network(refuses);
    vi.stubGlobal('fetch', chat.fetchImpl);
    const reply = await assistant({ geminiKey: 'g' }).ask('How did the fair go?');
    expect(reply).toMatchObject({ text: '{"total":7}', model: 'gemini-3.5-flash-lite' });

    // Same models, same order, and nothing sent to the backup by either.
    expect(scan.seen).toEqual(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']);
    expect(chat.seen).toEqual(scan.seen);
  });

  it('both reach 2.5 Flash, the last free rung, when every newer model says "limit: 0"', async () => {
    const refuses = (m) => m !== 'gemini-2.5-flash';
    const scan = network(refuses);
    vi.stubGlobal('fetch', scan.fetchImpl);
    expect((await receiptReader({ geminiKey: 'g' })('g', [{ text: 'x' }])).model).toBe('gemini-2.5-flash');

    quota._geminiUnavailable.clear();
    const chat = network(refuses);
    vi.stubGlobal('fetch', chat.fetchImpl);
    expect((await assistant({ geminiKey: 'g' }).ask('q')).model).toBe('gemini-2.5-flash');
    expect(scan.seen).toEqual(CHAIN);
    expect(chat.seen).toEqual(CHAIN);
  });

  it('both hand over to the backup the same way when no Google model will serve the key', async () => {
    const settings = { geminiKey: 'g', openRouterKey: 'b' };
    const scan = network(() => true);
    vi.stubGlobal('fetch', scan.fetchImpl);
    expect((await receiptReader(settings)('g', [{ text: 'x' }])).via).toBe('openrouter');

    quota._geminiUnavailable.clear();
    const chat = network(() => true);
    vi.stubGlobal('fetch', chat.fetchImpl);
    const { ask, setIntelStatus } = assistant(settings);
    expect((await ask('q')).via).toBe('openrouter');
    expect(setIntelStatus).toHaveBeenCalledWith(expect.stringMatching(/backup/i));

    expect(scan.seen).toEqual([...CHAIN, 'openrouter']);
    expect(chat.seen).toEqual(scan.seen);
    // A key no model will serve has used nothing up, so neither caller may
    // rest Google until midnight on the strength of it.
    expect(quota._geminiResting()).toBe(false);
  });

  it('a spent allowance seen by one caller sends the other straight to the backup', async () => {
    const settings = { geminiKey: 'g', openRouterKey: 'b' };
    const scan = network(() => false, { quotaSpent: true });
    vi.stubGlobal('fetch', scan.fetchImpl);
    expect((await receiptReader(settings)('g', [{ text: 'x' }])).via).toBe('openrouter');
    // An ordinary quota refusal stops the walk: every model would say the same.
    expect(scan.seen.filter(m => m !== 'gemini-3.8-flash')).toEqual(['openrouter']);
    expect(quota._geminiResting()).toBe(true);

    const chat = network(() => false);
    vi.stubGlobal('fetch', chat.fetchImpl);
    const { ask, setIntelStatus } = assistant(settings);
    expect((await ask('q')).via).toBe('openrouter');
    expect(chat.seen).toEqual(['openrouter']);
    expect(setIntelStatus).toHaveBeenCalledWith(expect.stringMatching(/used up/i));
  });
});
