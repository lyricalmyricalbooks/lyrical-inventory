import { beforeEach, describe, expect, it, vi } from 'vitest';

const failures = [];
const successes = [];
vi.mock('../src/lib/integration-watch.js', () => ({
  noteIntegrationFailure: (id, err) => failures.push([id, err]),
  noteIntegrationSuccess: (id) => successes.push(id),
}));

const { checkAiKeys, keyVerdict } = await import('../src/lib/ai-key-check.js');

const reply = (status, message) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (message ? { error: { message } } : {}),
});

describe('AI key weekly test', () => {
  beforeEach(() => { failures.length = 0; successes.length = 0; });

  it('reads answers as working, refused, or not the key’s fault', () => {
    expect(keyVerdict(200)).toBe('ok');
    expect(keyVerdict(401)).toBe('refused');
    expect(keyVerdict(403)).toBe('refused');
    expect(keyVerdict(400, 'API key expired. Please renew the API key.')).toBe('refused');
    expect(keyVerdict(400, 'Bad request')).toBe('unknown');
    expect(keyVerdict(429)).toBe('unknown');
    expect(keyVerdict(503)).toBe('unknown');
    expect(keyVerdict(0)).toBe('unknown');
  });

  it('uses only the free calls, with each key in its own header', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push([url, init.headers]); return reply(200); };
    const out = await checkAiKeys({ geminiKey: ' g-key ', openRouterKey: 'sk-or', fetchImpl });
    expect(out).toEqual({ gemini: 'ok', openrouter: 'ok' });
    expect(calls).toEqual([
      ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': 'g-key' }],
      ['https://openrouter.ai/api/v1/key', { Authorization: 'Bearer sk-or' }],
    ]);
    expect(successes).toEqual(['gemini', 'openrouter']);
  });

  it('raises the card for an expired Google key, and only for that', async () => {
    const fetchImpl = async (url) => (url.includes('googleapis')
      ? reply(400, 'API key expired. Please renew the API key.')
      : reply(200));
    const out = await checkAiKeys({ geminiKey: 'old', openRouterKey: 'sk-or', fetchImpl });
    expect(out).toEqual({ gemini: 'refused', openrouter: 'ok' });
    expect(failures.map(f => f[0])).toEqual(['gemini']);
    expect(failures[0][1].status).toBe(401);
  });

  it('says nothing when offline or Google is down', async () => {
    const out = await checkAiKeys({ geminiKey: 'k', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    expect(out.gemini).toBe('unknown');
    const down = await checkAiKeys({ geminiKey: 'k', fetchImpl: async () => reply(503) });
    expect(down.gemini).toBe('unknown');
    expect(failures).toEqual([]);
    expect(successes).toEqual([]);
  });

  it('skips keys that aren’t saved', async () => {
    const fetchImpl = vi.fn();
    expect(await checkAiKeys({ fetchImpl })).toEqual({ gemini: 'none', openrouter: 'none' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
