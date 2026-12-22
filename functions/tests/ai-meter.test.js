import { describe, expect, it, vi } from 'vitest';
import { aiCapOf, aiCostMicros, isAiCap, readAiMeter, withAiMeter } from '../src/ai-meter.js';

const NOW = new Date('2026-12-22T15:00:00Z');
function fakeDb(seed) {
  let data = seed;
  const ref = { get: async () => ({ exists: !!data, data: () => data }) };
  return {
    collection: () => ({ doc: () => ref }),
    runTransaction: (fn) => fn({ get: () => ref.get(), set: (_r, next) => { data = { ...data, ...next, months: { ...data?.months, ...next.months } }; } }),
  };
}
const spent = (costMicros) => fakeDb({ months: { '2026-12': { costMicros, requests: 3 }, '2026-11': { costMicros: 9e6 } } });

describe('AI monthly limit', () => {
  it('counts thinking as output and cached words at their own price', () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 400 } };
    expect(aiCostMicros('deepseek-ai/deepseek-v4.1-flash-maas', usage)).toBe(Math.ceil(600 * 0.3 + 400 * 0.03 + 500 * 1.2));
    expect(aiCostMicros('gemini-3.5-flash-lite', { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 6, totalTokenCount: 20 })).toBe(28);
    expect(aiCostMicros('some-new-model', { prompt_tokens: 1000, total_tokens: 1000 })).toBe(4000);
  });

  it('only takes whole dollars from 1 to 100, and starts at $5', () => {
    expect([1, 100, 0, 101, 2.5, '5', null].map(isAiCap)).toEqual([true, true, false, false, false, false, false]);
    expect(aiCapOf({ aiMonthlyCap: 0 })).toBe(5);
  });

  it('adds up this month and reports it with the answer', async () => {
    const db = spent(1e6);
    const out = await withAiMeter({}, async ({ onUsage }) => { onUsage('deepseek-ai/deepseek-v4.1-flash-maas', { prompt_tokens: 1e6, total_tokens: 1e6 }); return { text: 'hi' }; }, { db, now: NOW });
    expect(out).toMatchObject({ text: 'hi', costMicros: 3e5, meter: { capDollars: 5, spentMicros: 1.3e6, requests: 4, resting: false } });
    expect(await readAiMeter({}, { db, now: NOW })).toMatchObject({ spentMicros: 1.3e6, requests: 4 });
  });

  it('asks nothing once the limit is reached', async () => {
    const ask = vi.fn();
    await expect(withAiMeter({ aiMonthlyCap: 2 }, ask, { db: spent(2e6), now: NOW })).rejects.toMatchObject({ status: 402 });
    expect(ask).not.toHaveBeenCalled();
  });

  it('still counts an answer that arrived but could not be used', async () => {
    const db = spent(0);
    await expect(withAiMeter({}, async ({ onUsage }) => { onUsage('gemini-3.5-flash-lite', { promptTokenCount: 1e6, totalTokenCount: 1e6 }); throw Error('no text'); }, { db, now: NOW })).rejects.toThrow('no text');
    expect((await readAiMeter({}, { db, now: NOW })).spentMicros).toBe(3e5);
  });
});
