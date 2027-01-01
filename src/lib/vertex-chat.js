// Google Cloud Model Garden (Vertex AI) client transport.
// Routes receipt OCR, Intelligence chat (with tools), model listing, and live
// model self-tests through the authenticated `money` Cloud Function so zero
// API keys ever live in the browser.
import { aiOffError, assertAiOn, noteAiOff } from './ai-switch.js';
import { callCloud } from './cloud-api.js';
import { expandPdfPartsForModel } from './pdf-to-parts.js';
import { runIntelTool } from './publisher-intel-tools.js';

export const VERTEX_DEFAULT_MODEL = 'deepseek-ai/deepseek-v4.1-flash-maas';
export const VERTEX_DEFAULT_LOCATION = 'global';
export const MAX_TOOL_ROUNDS = 6;

export const VERTEX_PRESET_MODELS = [
  {
    id: 'deepseek-ai/deepseek-v4.1-flash-maas',
    label: 'DeepSeek V4.1 Flash (Model Garden)',
    kind: 'maas',
    defaultLocation: 'global',
    needsEnable: false,
    note: 'Verified on this project · multimodal + parallel tools · ~$0.30 in / $1.20 out per 1M tokens',
  },
  {
    id: 'deepseek-ai/deepseek-v4.1-flash-1017-maas',
    label: 'DeepSeek V4.1 Flash (1017)',
    kind: 'maas',
    defaultLocation: 'global',
    needsEnable: true,
    note: 'Previous V4.1 Flash snapshot · enable once in Model Garden if needed',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    kind: 'gemini',
    defaultLocation: 'global',
    needsEnable: false,
    note: 'Chat, tools, images & PDFs · ~$0.30 in / $2.50 out per 1M tokens',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    kind: 'gemini',
    defaultLocation: 'global',
    needsEnable: false,
    note: 'Deeper reasoning · ~$1.50 in / $7.50 out per 1M tokens from January 2027',
  },
];

export const vertexOn = (settings) => (
  settings?.aiProvider === 'vertex'
  && Boolean(String(settings?.vertexModel || '').trim())
);

export function shortVertexModelLabel(model) {
  const id = String(model || '').trim();
  const preset = VERTEX_PRESET_MODELS.find((m) => m.id === id);
  if (preset) return preset.label.replace(/\s*\(Model Garden\)$/i, '');
  const tail = id.includes('/') ? id.split('/').pop() : id;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : (tail || 'Model Garden');
}

export function friendlyVertexError(err) {
  const raw = String(err?.message || err || '').trim();
  if (err?.name === 'AbortError') return 'the request was stopped';
  if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) {
    return 'you are offline — reconnect and try again';
  }
  if (/not enabled|click Enable/i.test(raw)) return raw;
  if (/roles\/aiplatform\.user|permission denied/i.test(raw)) return raw;
  if (/rate limit|429/i.test(raw)) return 'Google Cloud Model Garden rate limit reached — wait a moment and try again';
  if (/Test Profile/i.test(raw)) return 'Cloud AI is paused in the Test Profile';
  return raw || 'Google Cloud Model Garden could not answer right now';
}

export async function listVertexModels(location = VERTEX_DEFAULT_LOCATION) {
  return callCloud('money', 'listvertexmodels', { location });
}

export async function testVertexModel({ model = VERTEX_DEFAULT_MODEL, location = VERTEX_DEFAULT_LOCATION } = {}) {
  assertAiOn();
  return callCloud('money', 'testvertexmodel', { model, location });
}

/**
 * @typedef {{text?: string, inline_data?: {mime_type: string, data: string}, inlineData?: {mimeType: string, data: string}}} AiPart
 * @param {{parts?: AiPart[], schema?: object, maxOutputTokens?: number, model?: string, location?: string,
 *   pdfFallback?: boolean, signal?: AbortSignal, callCloudFn?: typeof callCloud,
 *   expandPdfParts?: typeof expandPdfPartsForModel}} [ask]
 */
export async function runVertexRead({
  parts = [],
  schema,
  maxOutputTokens = 8192,
  model,
  location,
  pdfFallback = true,
  signal,
  callCloudFn = callCloud,
  expandPdfParts = expandPdfPartsForModel,
} = {}) {
  assertAiOn();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const targetModel = model || VERTEX_DEFAULT_MODEL;
  const preparedParts = await expandPdfParts(parts, { model: targetModel, signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const res = await callCloudFn('money', 'vertexread', {
    parts: preparedParts,
    ...(schema ? { schema } : {}),
    maxOutputTokens,
    ...(model ? { model } : {}),
    ...(location ? { location } : {}),
    pdfFallback,
  });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!res?.ok || !res?.text) {
    if (res?.aiOff) { noteAiOff(true); throw aiOffError(); }
    throw Object.assign(
      new Error(res?.error || 'Google Cloud Model Garden returned no text.'),
      { status: res?.status || 0, __viaVertex: true, __alreadyFriendly: Boolean(res?.error) },
    );
  }
  return {
    text: res.text,
    truncated: Boolean(res.truncated),
    model: res.model || model || VERTEX_DEFAULT_MODEL,
    via: res.via || 'vertex',
  };
}

const isReview = (c) => c?.role === 'user' && String(c.parts?.[0]?.text || '').startsWith('(From the app, not the owner.)');
function withoutReview(contents, reviewed) {
  return reviewed ? contents.filter((c, i) => !isReview(c) && !isReview(contents[i + 1])) : contents;
}

export async function runVertexTurn(/** @type {{ history?: any[], userText?: any, tools?: any[], ctx?: Record<string, any>, systemInstruction?: string, model?: any, location?: any, signal?: AbortSignal, maxRounds?: any, executeTool?: any, onToolStep?: any, beforeRound?: any, review?: any, settle?: (...args: any[]) => any, callCloudFn?: any }} */ {
  history = [],
  userText,
  tools = [],
  ctx = {},
  systemInstruction = '',
  model,
  location,
  signal,
  maxRounds = MAX_TOOL_ROUNDS,
  executeTool = runIntelTool,
  onToolStep,
  beforeRound,
  review,
  settle = (text) => text,
  callCloudFn = callCloud,
} = {}) {
  const contents = [...history, { role: 'user', parts: [{ text: String(userText || '') }] }];
  const toolCalls = [];
  const proposals = [];
  let resolvedModel = model || VERTEX_DEFAULT_MODEL;
  let truncated = false;
  let costMicros = 0;
  let meter = null;
  let reviewed = 0;

  for (let round = 0; round < maxRounds; round++) {
    assertAiOn();
    await beforeRound?.();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const res = await callCloudFn('money', 'vertexchat', {
      contents,
      tools,
      systemInstruction,
      ...(model ? { model } : {}),
      ...(location ? { location } : {}),
      maxOutputTokens: 8192,
      think: true,
    });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!res?.ok) {
      if (res?.aiOff) { noteAiOff(true); throw aiOffError(); }
      throw Object.assign(
        new Error(res?.error || 'Google Cloud Model Garden could not answer.'),
        { status: res?.status || 0, __viaVertex: true, __alreadyFriendly: Boolean(res?.error) },
      );
    }
    resolvedModel = res.model || resolvedModel;
    costMicros += Number(res.costMicros) || 0;
    meter = res.meter || meter;
    truncated = Boolean(res.truncated);
    const parts = Array.isArray(res.parts) ? res.parts : [];
    const calls = parts.filter((p) => p && p.functionCall && p.functionCall.name)
      .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args || {} }));

    if (!calls.length) {
      let text = String(res.text || parts.filter((p) => p && p.text && !p.thought).map((p) => p.text).join('')).trim();
      // A second look before the owner sees an answer that can't be right as it stands, and a last one if it still says so.
      const note = reviewed < 2 && round < maxRounds - 1 ? review?.(text, reviewed) : '';
      if (note) {
        reviewed++;
        contents.push(
          { role: 'model', parts: [{ text: text || '…' }] },
          { role: 'user', parts: [{ text: `(From the app, not the owner.) ${note} Don't mention this note.` }] },
        );
        continue;
      }
      const said = text;
      text = settle(text);
      return {
        text,
        // A finished question is carried on without the draft the second look replaced.
        history: [...withoutReview(contents, reviewed), { role: 'model', parts: parts.length && text === said ? parts : [{ text }] }],
        toolCalls,
        proposals,
        model: resolvedModel,
        via: 'vertex',
        rounds: round,
        hitRoundCap: false,
        truncated,
        costMicros,
        meter,
      };
    }

    contents.push({ role: 'model', parts });
    const responses = [];
    for (const call of calls) {
      onToolStep?.(call.name);
      const result = call.args?.__malformed
        ? { error: `Those arguments were not valid JSON, so ${call.name} did not run. Send them again as JSON.` }
        : await executeTool(call.name, call.args, ctx);
      toolCalls.push({ name: call.name, args: call.args });
      if (result?.ok && result.batch) proposals.push(result.batch);
      responses.push({ functionResponse: { name: call.name, response: { result } } });
    }
    contents.push({ role: 'user', parts: responses });
  }

  return {
    text: '',
    history: contents,
    toolCalls,
    proposals,
    model: resolvedModel,
    via: 'vertex',
    rounds: maxRounds,
    hitRoundCap: true,
    truncated: false,
    costMicros,
    meter,
  };
}
