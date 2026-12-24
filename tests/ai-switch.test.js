// The owner's off switch: while it is off, no AI is asked from this browser either, whichever key it would use.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiOff, assertAiOn, noteAiOff } from '../src/lib/ai-switch.js';
import { runVertexRead, runVertexTurn, testVertexModel } from '../src/lib/vertex-chat.js';
import { askGemini } from '../src/lib/gemini-quota.js';
import { runOpenRouterRead, runOpenRouterTurn } from '../src/lib/openrouter-chat.js';
import { askStockroomClaude } from '../src/lib/claude-chat.js';
import { extractFoundReceipts, testReceiptAiService } from '../src/lib/receipt-finder-client.js';
import { websiteSwitches } from '../src/agent/website.js';
import { renderSettingsView } from '../src/agent/views/settings-view.js';

const kept = new Map();
beforeEach(() => vi.stubGlobal('localStorage', { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) }));
afterEach(() => { kept.clear(); vi.unstubAllGlobals(); });

describe('while the AI is switched off', () => {
  it('sends nothing, whichever AI would answer', async () => {
    noteAiOff(true);
    const net = vi.fn(), cloud = vi.fn();
    vi.stubGlobal('fetch', net);
    const parts = [{ text: 'x' }];
    const tries = [
      () => runVertexTurn({ userText: 'Hi', callCloudFn: cloud }),
      () => runVertexRead({ parts, callCloudFn: cloud }),
      () => testVertexModel(),
      () => askGemini('key', { body: () => '{}', read: () => 'x', fetchImpl: net }),
      () => runOpenRouterTurn({ apiKey: 'k', model: 'm', userText: 'Hi', fetchImpl: net }),
      () => runOpenRouterRead({ apiKey: 'k', parts, fetchImpl: net }),
      () => askStockroomClaude({ op: 'message' }, { getIdToken: () => 't', fetchImpl: net }),
      () => askStockroomClaude({ op: 'check' }, { getIdToken: () => 't', fetchImpl: net }),
      () => extractFoundReceipts({ endpoint: '', email: { fileParts: [] }, readAi: cloud }),
      () => testReceiptAiService({ endpoint: 'https://example.com', fetchImpl: net }),
    ];
    for (const go of tries) await expect(go()).rejects.toMatchObject({ aiOff: true, __alreadyFriendly: true });
    expect(net).not.toHaveBeenCalled();
    expect(cloud).not.toHaveBeenCalled();
  });

  it('learns it from the server when another device pressed it, so no backup AI steps in', async () => {
    expect(() => assertAiOn()).not.toThrow();
    await expect(runVertexTurn({ userText: 'Hi', callCloudFn: async () => ({ ok: false, status: 409, aiOff: true, error: 'off' }) })).rejects.toMatchObject({ aiOff: true });
    expect(aiOff()).toBe(true);
    noteAiOff(false);
    expect(aiOff()).toBe(false);
  });

  it('still reaches the website for the switches themselves', async () => {
    noteAiOff(true);
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ on: true, off: false, inventoryOff: true }) }));
    const ask = (payload) => askStockroomClaude(payload, { getIdToken: () => 't', fetchImpl });
    expect(await websiteSwitches({ inventory: false }, ask)).toEqual({ on: true, off: false, inventoryOff: true });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ op: 'website', switch: { inventory: false } });
  });
});

describe('the two switches in Settings', () => {
  const meter = { capDollars: 5, spentMicros: 0, off: false };
  const practice = { right: 0, total: 1, done: 0, misses: [] };
  const draw = (vm) => { const box = document.createElement('div'); box.innerHTML = renderSettingsView({ limit: 80, practice, ...vm }); return box; };
  const states = (box) => [...box.querySelectorAll('[role=switch]')].map((b) => [b.dataset.key, b.getAttribute('aria-checked')]);
  it('shows each as its server has it, and no practice while off', () => {
    expect(states(draw({ meter, site: { on: true, off: false } }))).toEqual([['inventory', 'true'], ['website', 'true']]);
    const off = draw({ meter: { ...meter, off: true }, site: { on: false, off: true } });
    expect(states(off)).toEqual([['inventory', 'false'], ['website', 'false']]);
    expect(off.querySelector('[data-agent=practise]')).toBeNull();
  });
  it('shows no switch a server does not know yet', () => {
    expect(states(draw({ meter: { capDollars: 5, spentMicros: 0 }, site: { on: true } }))).toEqual([]);
  });
});
