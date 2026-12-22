import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_VERTEX_MODEL,
  listVertexModels,
  normalizeVertexLocation,
  normalizeVertexModel,
  testVertexModel,
  toOpenAIMessages,
  toOpenAITools,
  vertexGeminiUrl,
  vertexGenerateChat,
  vertexGenerateRead,
  vertexOpenAiUrl,
} from '../src/vertex-ai.js';
import { runReceiptAiRead, testReceiptAi } from '../src/receipt-ai.js';

const fakeToken = async () => 'fake-iam-token';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('vertex-ai URL and validation helpers', () => {
  it('builds global and regional Model Garden URLs', () => {
    expect(vertexOpenAiUrl('lyricalmyrical-37c46', 'global')).toBe(
      'https://aiplatform.googleapis.com/v1/projects/lyricalmyrical-37c46/locations/global/endpoints/openapi/chat/completions',
    );
    expect(vertexOpenAiUrl('lyricalmyrical-37c46', 'us-central1')).toBe(
      'https://us-central1-aiplatform.googleapis.com/v1/projects/lyricalmyrical-37c46/locations/us-central1/endpoints/openapi/chat/completions',
    );
    expect(vertexGeminiUrl('lyricalmyrical-37c46', 'global', 'google/gemini-2.5-flash')).toBe(
      'https://aiplatform.googleapis.com/v1/projects/lyricalmyrical-37c46/locations/global/publishers/google/models/gemini-2.5-flash:generateContent',
    );
  });

  it('rejects unsafe locations and model IDs', () => {
    expect(() => normalizeVertexLocation('global/../evil')).toThrow(/Invalid Google Cloud region/);
    expect(() => normalizeVertexModel('../secrets')).toThrow(/Invalid Model Garden model ID/);
    expect(normalizeVertexModel('deepseek-ai/deepseek-v4.1-flash-maas')).toBe(
      'deepseek-ai/deepseek-v4.1-flash-maas',
    );
    expect(DEFAULT_VERTEX_MODEL).toBe('deepseek-ai/deepseek-v4.1-flash-maas');
  });

  it('converts Gemini schemas and tool history to OpenAI format', () => {
    const tools = toOpenAITools([{
      name: 'lookupBook',
      description: 'Find a book',
      parameters: { type: 'OBJECT', properties: { title: { type: 'STRING' } } },
    }]);
    expect(tools[0].function.parameters).toEqual({
      type: 'object',
      properties: { title: { type: 'string' } },
    });

    const msgs = toOpenAIMessages([
      { role: 'user', parts: [{ text: 'How many copies left?' }] },
      { role: 'model', parts: [{ functionCall: { name: 'lookupBook', args: { title: 'Test' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'lookupBook', response: { stock: 4 } } }] },
    ], 'You help the shop.');

    expect(msgs[0]).toEqual({ role: 'system', content: 'You help the shop.' });
    expect(msgs[2].tool_calls[0].function.name).toBe('lookupBook');
    expect(msgs[3]).toEqual({
      role: 'tool',
      tool_call_id: msgs[2].tool_calls[0].id,
      content: '{"stock":4}',
    });
  });
});

describe('vertexGenerateRead', () => {
  it('calls DeepSeek V4.1 Flash via OpenAI-compatible endpoint with IAM token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      model: DEFAULT_VERTEX_MODEL,
      choices: [{ finish_reason: 'stop', message: { content: '```json\n{"vendor":"Canada Post","amount":12.5}\n```' } }],
    }));

    const out = await vertexGenerateRead({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      parts: [
        { text: 'Read this receipt' },
        { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } },
      ],
      fetchImpl,
      getToken: fakeToken,
    });

    expect(out).toEqual({
      text: '{"vendor":"Canada Post","amount":12.5}',
      truncated: false,
      model: DEFAULT_VERTEX_MODEL,
      via: 'vertex',
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toContain('/locations/global/endpoints/openapi/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer fake-iam-token');
    const body = JSON.parse(init.body);
    expect(body.model).toBe(DEFAULT_VERTEX_MODEL);
    expect(body.messages[0].content[1].image_url.url).toBe('data:image/jpeg;base64,QUJD');
  });

  it('retries with json_object when MaaS rejects json_schema', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Unsupported response_format json_schema' } }, 400))
      .mockResolvedValueOnce(jsonResponse({
        model: DEFAULT_VERTEX_MODEL,
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      }));

    const out = await vertexGenerateRead({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      parts: [{ text: 'Extract' }],
      schema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
      fetchImpl,
      getToken: fakeToken,
    });
    expect(out.text).toBe('{"ok":true}');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).response_format).toEqual({ type: 'json_object' });
  });

  it('falls back to Gemini Flash-Lite on Vertex when DeepSeek rejects a raw PDF', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Unsupported file media type: application/pdf' } }, 400))
      .mockResolvedValueOnce(jsonResponse({
        modelVersion: 'gemini-3.5-flash-lite',
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"vendor":"Shippo","amount":9.99}' }] } }],
      }));

    const out = await vertexGenerateRead({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      parts: [
        { text: 'Extract PDF' },
        { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } },
      ],
      pdfFallback: true,
      fetchImpl,
      getToken: fakeToken,
    });

    expect(out.via).toBe('vertex-gemini-pdf');
    expect(out.fallbackFrom).toBe(DEFAULT_VERTEX_MODEL);
    expect(out.model).toBe('gemini-3.5-flash-lite');
    expect(fetchImpl.mock.calls[1][0]).toContain('/publishers/google/models/gemini-3.5-flash-lite:generateContent');
  });

  it('gives a clearer error when DeepSeek rejects a raw PDF and Gemini PDF helper returns 404', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Unsupported file media type: application/pdf' } }, 400))
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Publisher model gemini-2.5-flash-lite not found' } }, 404));

    await expect(vertexGenerateRead({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      parts: [
        { text: 'Extract PDF' },
        { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } },
      ],
      pdfFallback: true,
      fetchImpl,
      getToken: fakeToken,
    })).rejects.toThrow(
      /Model "deepseek-ai\/deepseek-v4\.1-flash-maas" could not read the raw PDF directly, and the fallback PDF helper "gemini-3\.5-flash-lite" is not enabled in "global"/,
    );
  });
});

describe('vertexGenerateChat', () => {
  it('returns canonical Google functionCall parts from OpenAI tool_calls', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      model: DEFAULT_VERTEX_MODEL,
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: '',
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'getSales', arguments: '{"book":"Poems"}' },
          }],
        },
      }],
    }));

    const out = await vertexGenerateChat({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      contents: [{ role: 'user', parts: [{ text: 'Sales for Poems?' }] }],
      tools: [{ name: 'getSales', description: 'Sales', parameters: { type: 'OBJECT', properties: { book: { type: 'STRING' } } } }],
      fetchImpl,
      getToken: fakeToken,
    });

    expect(out.ok).toBe(true);
    expect(out.via).toBe('vertex');
    expect(out.parts).toEqual([{ functionCall: { name: 'getSales', args: { book: 'Poems' } } }]);
  });

  const chat = (over) => vertexGenerateChat({
    contents: [{ role: 'user', parts: [{ text: 'Sales?' }] }], getToken: fakeToken, ...over,
  });
  const bodyOf = (fetchImpl, call = 0) => JSON.parse(fetchImpl.mock.calls[call][1].body);

  it('thinks first, keeps the thinking beside the look-ups it led to, and hands it back next time', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      choices: [{ message: { reasoning_content: 'Look it up.', tool_calls: [{ function: { name: 'getSales', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 100, total_tokens: 150 },
    }));
    const onUsage = vi.fn();
    const out = await chat({ fetchImpl, onUsage });
    expect(bodyOf(fetchImpl).chat_template_kwargs).toEqual({ thinking: true, enable_thinking: true });
    expect(out.parts[0]).toEqual({ text: 'Look it up.', thought: true });
    expect(out.text).toBe('');
    expect(onUsage).toHaveBeenCalledWith(DEFAULT_VERTEX_MODEL, { prompt_tokens: 100, total_tokens: 150 });
    const back = toOpenAIMessages([{ role: 'model', parts: out.parts }], '');
    expect(back[0]).toMatchObject({ content: null, reasoning_content: 'Look it up.' });
  });

  it('still answers when Google stops accepting the thinking switch', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'unknown field' } }, 400))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'Six.' } }] }));
    expect((await chat({ fetchImpl })).text).toBe('Six.');
    expect(bodyOf(fetchImpl, 1).chat_template_kwargs).toBeUndefined();
  });

  it('never runs the tools of an answer that was cut short', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      choices: [{ finish_reason: 'length', message: { tool_calls: [{ function: { name: 'proposeEdits', arguments: '{}' } }] } }],
    }));
    expect((await chat({ fetchImpl })).parts).toEqual([]);
  });

  it('asks the replacement when a retired Gemini is still saved, without another model\'s thinking', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ candidates: [{ content: { parts: [{ text: 'Six.' }] } }] }));
    await chat({
      fetchImpl, model: 'gemini-2.5-flash-lite',
      contents: [{ role: 'model', parts: [{ text: 'Look it up.', thought: true }, { functionCall: { name: 'getSales', args: {} } }] }],
    });
    expect(fetchImpl.mock.calls[0][0]).toContain('/models/gemini-3.5-flash-lite:');
    expect(bodyOf(fetchImpl).contents[0].parts).toEqual([{ functionCall: { name: 'getSales', args: {} } }]);
  });
});

describe('testVertexModel & listVertexModels & receipt-ai integration', () => {
  it('flags models that need one-click Enable in Model Garden', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      error: { message: 'Publisher model deepseek-ai/deepseek-v4.1-flash-maas is not enabled for this project.' },
    }, 403));

    const res = await testVertexModel({
      projectId: 'lyricalmyrical-37c46',
      model: DEFAULT_VERTEX_MODEL,
      location: 'global',
      fetchImpl,
      getToken: fakeToken,
    });

    expect(res.ok).toBe(false);
    expect(res.needsEnable).toBe(true);
    expect(res.error).toMatch(/click Enable/i);
  });

  it('merges live Google models with curated presets', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      publisherModels: [{ name: 'publishers/google/models/gemini-3.5-flash' }],
    }));
    const out = await listVertexModels({
      projectId: 'lyricalmyrical-37c46',
      location: 'global',
      fetchImpl,
      getToken: fakeToken,
    });
    expect(out.models.some((m) => m.id === DEFAULT_VERTEX_MODEL)).toBe(true);
    expect(out.models.some((m) => m.id === 'gemini-3.5-flash')).toBe(true);
  });

  it('routes receipt-ai read and test through Vertex when aiProvider is vertex (no API keys)', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        model: DEFAULT_VERTEX_MODEL,
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        model: DEFAULT_VERTEX_MODEL,
        choices: [{ finish_reason: 'stop', message: { content: '{"receipts":[]}' } }],
      }));

    const probe = await testReceiptAi({
      aiProvider: 'vertex',
      vertexProjectId: 'lyricalmyrical-37c46',
      vertexModel: DEFAULT_VERTEX_MODEL,
      vertexLocation: 'global',
      fetchImpl,
      getVertexToken: fakeToken,
    });
    expect(probe).toMatchObject({ ok: true, aiOk: true, via: 'vertex', model: DEFAULT_VERTEX_MODEL });

    const read = await runReceiptAiRead(
      { subject: 'Invoice', from: 'a@b.com', date: '2026-12-20', body: 'Hello' },
      [],
      {
        aiProvider: 'vertex',
        vertexProjectId: 'lyricalmyrical-37c46',
        vertexModel: DEFAULT_VERTEX_MODEL,
        vertexLocation: 'global',
        fetchImpl,
        getVertexToken: fakeToken,
      },
    );
    expect(read).toEqual({
      text: '{"receipts":[]}',
      finished: true,
      via: 'vertex',
      model: DEFAULT_VERTEX_MODEL,
    });
  });

  it('returns clear message for Anthropic Vertex models not yet wired', async () => {
    const res = await testVertexModel({
      projectId: 'lyricalmyrical-37c46',
      model: 'anthropic/claude-sonnet-4',
      location: 'global',
      fetchImpl: vi.fn(),
      getToken: fakeToken,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/separate endpoint format/i);
  });
});
