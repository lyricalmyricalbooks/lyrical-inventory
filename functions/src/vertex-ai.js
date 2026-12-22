import { GoogleAuth } from 'google-auth-library';
import { PROJECT_ID } from './config.js';
import { checkRateLimit } from './store.js';

export const DEFAULT_VERTEX_MODEL = 'deepseek-ai/deepseek-v4.1-flash-maas';
export const DEFAULT_VERTEX_LOCATION = 'global';
// Reads the PDFs DeepSeek refuses. Gemini 2.5 passed Google's retirement date in October 2026.
export const DEFAULT_VERTEX_PDF_HELPER = 'gemini-3.5-flash-lite';

const LOCATION_RE = /^(?:global|[a-z]+-[a-z]+\d)$/;
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,120}$/;
const ALLOWED_MIME_RE = /^(application\/pdf|image\/(jpeg|png|webp|gif|heic|heif))$/;
const MAX_CHAT_PARTS = 200;
const MAX_READ_FILES = 20;

const TYPE_MAP = {
  OBJECT: 'object',
  STRING: 'string',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  ARRAY: 'array',
  INTEGER: 'integer',
};

export const VERTEX_PRESET_MODELS = [
  {
    id: 'deepseek-ai/deepseek-v4.1-flash-maas',
    label: 'DeepSeek V4.1 Flash (Model Garden)',
    kind: 'maas',
    defaultLocation: 'global',
    needsEnable: false,
    note: 'Verified on this project · multimodal + parallel tool calling · ~$0.30 in / $1.20 out per 1M tokens',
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

let _authClient = null;

export async function getVertexAccessToken() {
  if (!_authClient) {
    _authClient = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
  }
  const client = await _authClient.getClient();
  const tokenRes = await client.getAccessToken();
  const token = typeof tokenRes === 'string' ? tokenRes : tokenRes?.token;
  if (!token) throw new Error('Could not obtain Google Cloud access token for Model Garden.');
  return token;
}

export function normalizeVertexLocation(raw) {
  const loc = String(raw || DEFAULT_VERTEX_LOCATION).trim().toLowerCase() || DEFAULT_VERTEX_LOCATION;
  if (!LOCATION_RE.test(loc)) {
    throw new Error('Invalid Google Cloud region. Use global or a region like us-central1.');
  }
  return loc;
}

export function normalizeVertexModel(raw) {
  const model = String(raw || DEFAULT_VERTEX_MODEL).trim() || DEFAULT_VERTEX_MODEL;
  if (!MODEL_RE.test(model) || model.includes('..') || model.includes('//')) {
    throw new Error('Invalid Model Garden model ID.');
  }
  return model;
}

export function isAnthropicVertexModel(model) {
  return String(model || '').toLowerCase().startsWith('anthropic/');
}

export function isGoogleGeminiVertexModel(model) {
  const id = String(model || '').trim().toLowerCase();
  if (id.startsWith('google/')) return true;
  return !id.includes('/') && id.startsWith('gemini-');
}

export function stripGooglePublisherPrefix(model) {
  return String(model || '').trim().replace(/^google\//i, '');
}

export function vertexHost(location) {
  const loc = normalizeVertexLocation(location);
  return loc === 'global'
    ? 'https://aiplatform.googleapis.com'
    : `https://${loc}-aiplatform.googleapis.com`;
}

export function vertexOpenAiUrl(projectId, location) {
  const loc = normalizeVertexLocation(location);
  const pid = encodeURIComponent(String(projectId || PROJECT_ID));
  return `${vertexHost(loc)}/v1/projects/${pid}/locations/${loc}/endpoints/openapi/chat/completions`;
}

export function vertexGeminiUrl(projectId, location, model) {
  const loc = normalizeVertexLocation(location);
  const pid = encodeURIComponent(String(projectId || PROJECT_ID));
  const modelId = encodeURIComponent(stripGooglePublisherPrefix(normalizeVertexModel(model)));
  return `${vertexHost(loc)}/v1/projects/${pid}/locations/${loc}/publishers/google/models/${modelId}:generateContent`;
}

export function toJsonSchema(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(toJsonSchema);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'type' && typeof v === 'string') out.type = TYPE_MAP[v] || v.toLowerCase();
    else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toJsonSchema(pv)]));
    } else if (k === 'items') out.items = toJsonSchema(v);
    else out[k] = v;
  }
  return out;
}

export function toOpenAITools(schemas) {
  return (Array.isArray(schemas) ? schemas : []).map((s) => ({
    type: 'function',
    function: {
      name: s.name,
      description: s.description,
      parameters: toJsonSchema(s.parameters) || { type: 'object', properties: {} },
    },
  }));
}

const callId = (turn, index, name) => `call_${turn}_${index}_${name}`;

export function toOpenAIMessages(contents, systemInstruction) {
  const messages = [];
  if (systemInstruction) messages.push({ role: 'system', content: String(systemInstruction) });

  (Array.isArray(contents) ? contents : []).forEach((entry, turn) => {
    const parts = Array.isArray(entry?.parts) ? entry.parts : [];
    const text = parts.filter((p) => p && p.text && !p.thought).map((p) => p.text).join('').trim();
    const calls = parts.filter((p) => p && p.functionCall && p.functionCall.name);
    const results = parts.filter((p) => p && p.functionResponse && p.functionResponse.name);

    if (results.length) {
      results.forEach((p, i) => messages.push({
        role: 'tool',
        tool_call_id: callId(turn - 1, i, p.functionResponse.name),
        content: JSON.stringify(p.functionResponse.response ?? {}),
      }));
      return;
    }

    if (entry?.role === 'model') {
      const msg = { role: 'assistant', content: text || null };
      if (calls.length) {
        // The model must see its own thinking again beside the look-ups it led to.
        const thinking = parts.filter((p) => p && p.thought && p.text).map((p) => p.text).join('');
        if (thinking) msg.reasoning_content = thinking;
        msg.tool_calls = calls.map((p, i) => ({
          id: callId(turn, i, p.functionCall.name),
          type: 'function',
          function: {
            name: p.functionCall.name,
            arguments: JSON.stringify(p.functionCall.args || {}),
          },
        }));
      }
      messages.push(msg);
      return;
    }

    if (text) messages.push({ role: 'user', content: text });
  });

  return messages;
}

function normalizeInlinePart(part) {
  if (typeof part?.text === 'string') return { kind: 'text', text: part.text };
  const file = part?.inlineData || part?.inline_data;
  const mime = String(file?.mimeType || file?.mime_type || '').split(';')[0].trim().toLowerCase();
  const data = String(file?.data || '');
  if (!mime || !data) throw new Error('Invalid attachment part for Model Garden.');
  if (!ALLOWED_MIME_RE.test(mime)) throw new Error(`Unsupported attachment type (${mime}).`);
  return { kind: 'file', mime, data };
}

function toGeminiWireParts(parts) {
  return (Array.isArray(parts) ? parts : []).map((part) => {
    const p = normalizeInlinePart(part);
    if (p.kind === 'text') return { text: p.text };
    return { inlineData: { mimeType: p.mime, data: p.data } };
  });
}

function toOpenAIContent(parts) {
  return (Array.isArray(parts) ? parts : []).map((part) => {
    const p = normalizeInlinePart(part);
    if (p.kind === 'text') return { type: 'text', text: p.text };
    const url = `data:${p.mime};base64,${p.data}`;
    if (p.mime === 'application/pdf') {
      return { type: 'file', file: { filename: 'document.pdf', file_data: url } };
    }
    return { type: 'image_url', image_url: { url } };
  });
}

/** A retired Gemini still named in saved settings is asked as its replacement, never as a model that is gone. */
function currentModel(model) {
  if (/^(?:google\/)?gemini-(?:1|2)\b/i.test(model)) return /pro/i.test(model) ? 'gemini-3.8-flash' : DEFAULT_VERTEX_PDF_HELPER;
  return model;
}

function parseToolArgs(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return { __malformed: String(raw).slice(0, 200) };
  }
}

function stripJsonFence(text) {
  return String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
}

function extractErrorMessage(data, fallbackText, status) {
  const errObj = Array.isArray(data) ? data[0]?.error : data?.error;
  const msg = typeof errObj === 'string'
    ? errObj
    : (errObj?.message || String(fallbackText || '').slice(0, 300) || `HTTP ${status}`);
  return String(msg).replace(/\s+/g, ' ').trim();
}

export function isModelNotEnabledError(status, message) {
  const text = String(message || '');
  if (status === 404) return true;
  if (status === 403 && /not enabled|enable|access|permission|publisher model|not found|marketplace/i.test(text)) {
    return true;
  }
  return false;
}

export function isPdfUnsupportedError(status, message) {
  if (status !== 400 && status !== 422) return false;
  return /pdf|file|document|media type|mime|unsupported.*type|invalid.*content/i.test(String(message || ''));
}

function usesThinkingLevel(model) {
  const id = stripGooglePublisherPrefix(model);
  const m = /^gemini-(\d+)/i.exec(id);
  return !m || Number(m[1]) >= 3;
}

function friendlyStatusError(status, message, model, location) {
  const clean = String(message || '').trim();
  if (isModelNotEnabledError(status, clean)) {
    if (status === 403 && /aiplatform\.endpoints\.predict|roles\/aiplatform\.user/i.test(clean)) {
      return `Permission denied on Google Cloud Model Garden (${status}). Grant roles/aiplatform.user to the backend service account.`;
    }
    return `Model "${model}" is not enabled in "${location}" yet. Open Vertex AI Model Garden in Google Cloud Console and click Enable on its card (${status}).`;
  }
  if (status === 429) {
    return `Google Cloud Model Garden rate limit reached for "${model}" (${status}). Wait a moment and retry.`;
  }
  return `Google Cloud Model Garden returned ${status} for "${model}": ${clean}`;
}

async function callVertexJson(url, body, { fetchImpl, getToken }) {
  const token = await getToken();
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const rawText = await res.text().catch(() => '');
  let data = null;
  try { data = rawText ? JSON.parse(rawText) : null; } catch { data = null; }
  return { res, data, rawText };
}

export async function listVertexModels({
  projectId = PROJECT_ID,
  location = DEFAULT_VERTEX_LOCATION,
  fetchImpl = globalThis.fetch,
  getToken = getVertexAccessToken,
} = {}) {
  const loc = normalizeVertexLocation(location);
  const models = VERTEX_PRESET_MODELS.map((m) => ({ ...m }));
  const seen = new Set(models.map((m) => m.id));
  let liveError = '';

  // Also fetch Google's live publisher model catalog when accessible.
  try {
    const token = await getToken();
    const listLoc = loc === 'global' ? 'us-central1' : loc;
    const url = `${vertexHost(listLoc)}/v1beta1/publishers/google/models?pageSize=100`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      for (const entry of data?.publisherModels || []) {
        const rawName = String(entry?.name || '');
        const id = rawName.split('/models/')[1] || '';
        if (!/^gemini-\d+(?:\.\d+)?-(flash|pro)(?:-lite)?$/i.test(id)) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        models.push({
          id,
          label: id,
          kind: 'gemini',
          defaultLocation: 'global',
          needsEnable: false,
          note: 'Available in your Google Cloud project',
        });
      }
    } else {
      liveError = `Could not refresh live Google model list (${res.status}). Showing curated Model Garden list.`;
    }
  } catch (err) {
    liveError = err?.message ? `Showing curated Model Garden list (${err.message}).` : '';
  }

  return { ok: true, projectId, location: loc, models, liveError };
}

export async function testVertexModel({
  projectId = PROJECT_ID,
  model = DEFAULT_VERTEX_MODEL,
  location = DEFAULT_VERTEX_LOCATION,
  fetchImpl = globalThis.fetch,
  getToken = getVertexAccessToken,
} = {}) {
  const startedAt = Date.now();
  const normModel = currentModel(normalizeVertexModel(model));
  const normLoc = normalizeVertexLocation(location);

  if (isAnthropicVertexModel(normModel)) {
    return {
      ok: false,
      model: normModel,
      location: normLoc,
      status: 400,
      needsEnable: false,
      error: 'Anthropic Claude on Vertex uses a separate endpoint format not wired yet. Pick DeepSeek V4.1 Flash or a Google Gemini model.',
    };
  }

  try {
    let reply = '';
    let resolvedModel = normModel;
    let res;
    let data;
    let rawText;

    if (isGoogleGeminiVertexModel(normModel)) {
      ({ res, data, rawText } = await callVertexJson(
        vertexGeminiUrl(projectId, normLoc, normModel),
        {
          contents: [{ role: 'user', parts: [{ text: 'Reply only with OK.' }] }],
          generationConfig: { maxOutputTokens: 16 },
        },
        { fetchImpl, getToken },
      ));
      if (res.ok) {
        reply = (data?.candidates?.[0]?.content?.parts || [])
          .filter((p) => !p.thought && p.text)
          .map((p) => p.text)
          .join('')
          .trim();
        resolvedModel = data?.modelVersion || normModel;
      }
    } else {
      ({ res, data, rawText } = await callVertexJson(
        vertexOpenAiUrl(projectId, normLoc),
        {
          model: normModel,
          messages: [{ role: 'user', content: 'Reply only with OK.' }],
          max_tokens: 16,
          temperature: 0,
        },
        { fetchImpl, getToken },
      ));
      if (res.ok) {
        reply = String(data?.choices?.[0]?.message?.content || '').trim();
        resolvedModel = data?.model || normModel;
      }
    }

    if (!res.ok) {
      const errMsg = extractErrorMessage(data, rawText, res.status);
      return {
        ok: false,
        model: normModel,
        location: normLoc,
        status: res.status,
        needsEnable: isModelNotEnabledError(res.status, errMsg),
        error: friendlyStatusError(res.status, errMsg, normModel, normLoc),
      };
    }

    return {
      ok: true,
      model: resolvedModel,
      requestedModel: normModel,
      location: normLoc,
      status: 200,
      latencyMs: Date.now() - startedAt,
      reply: reply || 'OK',
    };
  } catch (err) {
    return {
      ok: false,
      model: normModel,
      location: normLoc,
      status: 0,
      needsEnable: false,
      error: err?.message || 'Could not reach Google Cloud Model Garden.',
    };
  }
}

async function runGeminiVertexRead({ projectId, model, location, parts, schema, maxOutputTokens, fetchImpl, getToken, onUsage }) {
  const wireParts = toGeminiWireParts(parts);
  const generationConfig = {
    responseMimeType: 'application/json',
    maxOutputTokens: Math.min(Math.max(Number(maxOutputTokens) || 8192, 64), 16384),
  };
  if (schema && typeof schema === 'object') generationConfig.responseSchema = schema;
  if (usesThinkingLevel(model)) {
    generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  } else {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  const { res, data, rawText } = await callVertexJson(
    vertexGeminiUrl(projectId, location, model),
    {
      contents: [{ role: 'user', parts: wireParts }],
      generationConfig,
    },
    { fetchImpl, getToken },
  );
  if (!res.ok) {
    const errMsg = extractErrorMessage(data, rawText, res.status);
    throw Object.assign(new Error(friendlyStatusError(res.status, errMsg, model, location)), { status: res.status });
  }
  onUsage?.(model, data?.usageMetadata);
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((p) => !p.thought && p.text)
    .map((p) => p.text)
    .join('')
    .trim();
  const finish = candidate?.finishReason || '';
  if (!text) throw new Error(`Google Cloud Model Garden (${model}) returned no text.`);
  return {
    text: stripJsonFence(text),
    truncated: finish === 'MAX_TOKENS',
    model: data?.modelVersion || model,
    via: 'vertex',
  };
}

export async function vertexGenerateRead({
  projectId = PROJECT_ID,
  model = DEFAULT_VERTEX_MODEL,
  location = DEFAULT_VERTEX_LOCATION,
  parts = [],
  schema,
  maxOutputTokens = 8192,
  pdfFallback = true,
  pdfHelperModel = DEFAULT_VERTEX_PDF_HELPER,
  enforceRateLimit = false,
  db,
  onUsage,
  fetchImpl = globalThis.fetch,
  getToken = getVertexAccessToken,
} = {}) {
  if (enforceRateLimit && db !== null) {
    const allowed = await checkRateLimit('vertexAi', 120, 60_000, { db });
    if (!allowed) throw new Error('Model Garden rate limit reached. Wait a minute and retry.');
  }
  const normModel = currentModel(normalizeVertexModel(model));
  const normLoc = normalizeVertexLocation(location);
  if (isAnthropicVertexModel(normModel)) {
    throw new Error('Anthropic Claude on Vertex uses a separate endpoint format not wired yet. Pick DeepSeek V4.1 Flash or a Google Gemini model.');
  }
  if (!Array.isArray(parts) || !parts.length) throw new Error('No input parts provided for reading.');
  const fileCount = parts.filter((p) => p?.inlineData || p?.inline_data).length;
  if (fileCount > MAX_READ_FILES) throw new Error(`Too many attachments (max ${MAX_READ_FILES}).`);

  if (isGoogleGeminiVertexModel(normModel)) {
    return runGeminiVertexRead({
      projectId, model: normModel, location: normLoc, parts, schema, maxOutputTokens, fetchImpl, getToken, onUsage,
    });
  }

  const content = toOpenAIContent(parts);
  const hasPdf = content.some((p) => p.type === 'file');
  const buildBody = (strictSchema) => {
    const body = {
      model: normModel,
      messages: [{ role: 'user', content }],
      temperature: 0.1,
      max_tokens: Math.min(Math.max(Number(maxOutputTokens) || 8192, 64), 16384),
      response_format: strictSchema && schema
        ? { type: 'json_schema', json_schema: { name: 'receipt', schema: toJsonSchema(schema) } }
        : { type: 'json_object' },
    };
    return body;
  };

  let attempt = await callVertexJson(vertexOpenAiUrl(projectId, normLoc), buildBody(Boolean(schema)), { fetchImpl, getToken });

  // Retry once with json_object if a MaaS endpoint rejects json_schema.
  if (!attempt.res.ok && schema && (attempt.res.status === 400 || attempt.res.status === 422)) {
    const msg = extractErrorMessage(attempt.data, attempt.rawText, attempt.res.status);
    if (/json_schema|response_format|schema/i.test(msg)) {
      attempt = await callVertexJson(vertexOpenAiUrl(projectId, normLoc), buildBody(false), { fetchImpl, getToken });
    }
  }

  if (!attempt.res.ok) {
    const errMsg = extractErrorMessage(attempt.data, attempt.rawText, attempt.res.status);
    if (hasPdf && pdfFallback !== false && isPdfUnsupportedError(attempt.res.status, errMsg)) {
      const helperModel = currentModel(normalizeVertexModel(pdfHelperModel || DEFAULT_VERTEX_PDF_HELPER));
      try {
        const helperOut = await runGeminiVertexRead({
          projectId,
          model: helperModel,
          location: normLoc,
          parts,
          schema,
          maxOutputTokens,
          fetchImpl,
          getToken,
          onUsage,
        });
        return { ...helperOut, via: 'vertex-gemini-pdf', fallbackFrom: normModel };
      } catch (helperErr) {
        if (isModelNotEnabledError(helperErr?.status, helperErr?.message)) {
          throw Object.assign(
            new Error(
              `Model "${normModel}" could not read the raw PDF directly, and the fallback PDF helper "${helperModel}" is not enabled in "${normLoc}". Reload the app so PDFs are sent as page images + text to "${normModel}", or enable "${helperModel}" in Vertex AI Model Garden (${helperErr.status}).`,
            ),
            { status: helperErr.status },
          );
        }
        throw helperErr;
      }
    }
    throw Object.assign(new Error(friendlyStatusError(attempt.res.status, errMsg, normModel, normLoc)), { status: attempt.res.status });
  }

  onUsage?.(normModel, attempt.data?.usage);
  const choice = attempt.data?.choices?.[0];
  const text = stripJsonFence(choice?.message?.content || '');
  if (!text) throw new Error(`Google Cloud Model Garden (${normModel}) returned no text.`);
  return {
    text,
    truncated: choice?.finish_reason === 'length',
    model: attempt.data?.model || normModel,
    via: 'vertex',
  };
}

export async function vertexGenerateChat({
  projectId = PROJECT_ID,
  model = DEFAULT_VERTEX_MODEL,
  location = DEFAULT_VERTEX_LOCATION,
  contents = [],
  tools = [],
  systemInstruction = '',
  maxOutputTokens = 8192,
  think = true,
  enforceRateLimit = false,
  db,
  onUsage,
  fetchImpl = globalThis.fetch,
  getToken = getVertexAccessToken,
} = {}) {
  if (enforceRateLimit && db !== null) {
    const allowed = await checkRateLimit('vertexAi', 120, 60_000, { db });
    if (!allowed) throw new Error('Model Garden rate limit reached. Wait a minute and retry.');
  }
  const normModel = currentModel(normalizeVertexModel(model));
  const normLoc = normalizeVertexLocation(location);
  if (isAnthropicVertexModel(normModel)) {
    throw new Error('Anthropic Claude on Vertex uses a separate endpoint format not wired yet. Pick DeepSeek V4.1 Flash or a Google Gemini model.');
  }
  if (!Array.isArray(contents) || contents.length > MAX_CHAT_PARTS) {
    throw new Error('Invalid conversation history.');
  }

  // Thinking is spent from the same allowance as the answer, so it always gets the whole of it.
  const outTokens = think ? 8192 : Math.min(Math.max(Number(maxOutputTokens) || 8192, 64), 8192);

  if (isGoogleGeminiVertexModel(normModel)) {
    const generationConfig = usesThinkingLevel(normModel)
      ? { maxOutputTokens: outTokens, thinkingConfig: { thinkingLevel: think ? 'medium' : 'low' } }
      : { temperature: 0.2, maxOutputTokens: outTokens, thinkingConfig: { thinkingBudget: 512 } };
    // Another model's thinking means nothing to Gemini, and it checks its own.
    const own = contents.map((entry) => ({ ...entry, parts: (entry?.parts || []).filter((p) => !p?.thought || p.thoughtSignature) }));
    const body = { contents: own, generationConfig };
    if (systemInstruction) body.systemInstruction = { parts: [{ text: String(systemInstruction) }] };
    if (Array.isArray(tools) && tools.length) {
      body.tools = [{ functionDeclarations: tools }];
      body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    const { res, data, rawText } = await callVertexJson(
      vertexGeminiUrl(projectId, normLoc, normModel),
      body,
      { fetchImpl, getToken },
    );
    if (!res.ok) {
      const errMsg = extractErrorMessage(data, rawText, res.status);
      throw Object.assign(new Error(friendlyStatusError(res.status, errMsg, normModel, normLoc)), { status: res.status });
    }
    onUsage?.(normModel, data?.usageMetadata);
    const cand = data?.candidates?.[0];
    const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
    const text = parts.filter((p) => p && p.text && !p.thought).map((p) => p.text).join('').trim();
    return {
      ok: true,
      parts,
      text,
      truncated: cand?.finishReason === 'MAX_TOKENS',
      model: data?.modelVersion || normModel,
      via: 'vertex',
    };
  }

  const body = {
    model: normModel,
    messages: toOpenAIMessages(contents, systemInstruction),
    temperature: think ? 0.6 : 0.2,
    max_tokens: outTokens,
    // Without this, DeepSeek answers off the top of its head and skips look-ups.
    ...(think ? { chat_template_kwargs: { thinking: true, enable_thinking: true } } : {}),
  };
  const openAiTools = toOpenAITools(tools);
  if (openAiTools.length) {
    body.tools = openAiTools;
    body.tool_choice = 'auto';
  }

  let answer = await callVertexJson(vertexOpenAiUrl(projectId, normLoc), body, { fetchImpl, getToken });
  // Google doesn't document the thinking switch for this model: if it stops being accepted, still ask.
  if (answer.res.status === 400 && think) {
    const { chat_template_kwargs: _off, ...plain } = body;
    answer = await callVertexJson(vertexOpenAiUrl(projectId, normLoc), { ...plain, temperature: 0.2 }, { fetchImpl, getToken });
  }
  const { res, data, rawText } = answer;
  if (!res.ok) {
    const errMsg = extractErrorMessage(data, rawText, res.status);
    throw Object.assign(new Error(friendlyStatusError(res.status, errMsg, normModel, normLoc)), { status: res.status });
  }
  onUsage?.(normModel, data?.usage);
  const choice = data?.choices?.[0];
  const msg = choice?.message;
  if (!msg) throw new Error(`Google Cloud Model Garden (${normModel}) returned nothing.`);

  // An answer cut short never runs its tools: half a change is worse than none.
  const cut = choice?.finish_reason === 'length';
  const calls = !cut && Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const text = String(msg.content || '').trim();
  const parts = [];
  const thinking = String(msg.reasoning_content || msg.reasoning || '');
  if (thinking && calls.length) parts.push({ text: thinking, thought: true });
  if (text) parts.push({ text });
  for (const c of calls) {
    if (!c?.function?.name) continue;
    parts.push({
      functionCall: {
        name: c.function.name,
        args: parseToolArgs(c.function.arguments),
      },
    });
  }

  return {
    ok: true,
    parts,
    text,
    truncated: choice?.finish_reason === 'length',
    model: data?.model || normModel,
    via: 'vertex',
  };
}
