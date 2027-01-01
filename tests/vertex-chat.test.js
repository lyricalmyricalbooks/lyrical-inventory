import { describe, expect, it, vi } from 'vitest';
import { anyAiReady } from '../src/lib/claude-chat.js';
import {
  VERTEX_DEFAULT_MODEL,
  runVertexRead,
  runVertexTurn,
  shortVertexModelLabel,
  vertexOn,
} from '../src/lib/vertex-chat.js';
import { checkReceiptFinderService, describeAiTest } from '../src/lib/receipt-finder-client.js';
import { setRoutesCacheForTest } from '../src/lib/cloud-api.js';
import { cloud } from '../src/data/cloud.js';

describe('vertex-chat client', () => {
  it('detects Model Garden readiness without any API keys', () => {
    expect(vertexOn({ aiProvider: 'vertex', vertexModel: VERTEX_DEFAULT_MODEL })).toBe(true);
    expect(anyAiReady({ aiProvider: 'vertex', vertexModel: VERTEX_DEFAULT_MODEL })).toBe(true);
    expect(vertexOn({ aiProvider: 'legacy', vertexModel: VERTEX_DEFAULT_MODEL })).toBe(false);
    expect(VERTEX_DEFAULT_MODEL).toBe('deepseek-ai/deepseek-v4.1-flash-maas');
    expect(shortVertexModelLabel(VERTEX_DEFAULT_MODEL)).toBe('DeepSeek V4.1 Flash');
  });

  it('runs a receipt read through the money callable', async () => {
    const callCloudFn = vi.fn(async () => ({
      ok: true,
      text: '{"vendor":"Staples","amount":24.1}',
      truncated: false,
      model: VERTEX_DEFAULT_MODEL,
      via: 'vertex',
    }));

    const out = await runVertexRead({
      parts: [{ text: 'Read receipt' }],
      model: VERTEX_DEFAULT_MODEL,
      location: 'global',
      callCloudFn,
    });

    expect(out.text).toBe('{"vendor":"Staples","amount":24.1}');
    expect(callCloudFn).toHaveBeenCalledWith('money', 'vertexread', expect.objectContaining({
      model: VERTEX_DEFAULT_MODEL,
      location: 'global',
    }));
  });

  it('expands PDF parts for the target model before calling money/vertexread', async () => {
    const expanded = [
      { text: '[PDF attachment text — 1 of 1 page(s)]\nStaples $24.10' },
      { inlineData: { mimeType: 'image/jpeg', data: 'SlBFRw==' } },
    ];
    const expandPdfParts = vi.fn(async () => expanded);
    const callCloudFn = vi.fn(async () => ({
      ok: true,
      text: '{"vendor":"Staples","amount":24.1}',
      truncated: false,
      model: VERTEX_DEFAULT_MODEL,
      via: 'vertex',
    }));

    await runVertexRead({
      parts: [{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } }],
      model: VERTEX_DEFAULT_MODEL,
      location: 'global',
      callCloudFn,
      expandPdfParts,
    });

    expect(expandPdfParts).toHaveBeenCalledWith(
      [{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } }],
      expect.objectContaining({ model: VERTEX_DEFAULT_MODEL }),
    );
    expect(callCloudFn).toHaveBeenCalledWith('money', 'vertexread', expect.objectContaining({
      parts: expanded,
      model: VERTEX_DEFAULT_MODEL,
      location: 'global',
    }));
  });

  it('runs a multi-round Intelligence tool loop and collects proposals', async () => {
    const callCloudFn = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        model: VERTEX_DEFAULT_MODEL,
        parts: [{ functionCall: { name: 'proposeEdits', args: { items: [1] } } }],
      })
      .mockResolvedValueOnce({
        ok: true,
        model: VERTEX_DEFAULT_MODEL,
        text: 'Staged 1 edit.',
        parts: [{ text: 'Staged 1 edit.' }],
      });

    const executeTool = vi.fn(async () => ({ ok: true, batch: { items: [{ id: 'a' }] } }));
    const out = await runVertexTurn({
      userText: 'Fix price',
      tools: [],
      model: VERTEX_DEFAULT_MODEL,
      location: 'global',
      executeTool,
      callCloudFn,
    });

    expect(out.via).toBe('vertex');
    expect(out.text).toBe('Staged 1 edit.');
    expect(out.toolCalls).toEqual([{ name: 'proposeEdits', args: { items: [1] } }]);
    expect(out.proposals).toHaveLength(1);
    expect(callCloudFn).toHaveBeenCalledTimes(2);
  });

  it('formats Model Garden test and readiness checks cleanly', async () => {
    expect(describeAiTest({ ok: true, aiOk: true, via: 'vertex', model: VERTEX_DEFAULT_MODEL })).toMatchObject({
      level: 'ready',
      blocksScan: false,
    });
    expect(describeAiTest({
      ok: true,
      aiOk: false,
      via: 'vertex',
      needsEnable: true,
      error: 'Model is not enabled yet.',
    })).toMatchObject({
      level: 'error',
      blocksScan: true,
    });

    setRoutesCacheForTest({ receiptAi: 'cloud' });
    const prevCall = cloud.callServer;
    cloud.callServer = vi.fn(async () => ({
      ok: true,
      aiProvider: 'vertex',
      vertex: { enabled: true, model: VERTEX_DEFAULT_MODEL, location: 'global' },
      receiptAi: { geminiApiKey: false, openRouterApiKey: false },
    }));
    try {
      const check = await checkReceiptFinderService({ endpoint: '' });
      expect(check.level).toBe('ready');
      expect(check.headline).toContain(VERTEX_DEFAULT_MODEL);
    } finally {
      cloud.callServer = prevCall;
      setRoutesCacheForTest({});
    }
  });
});
