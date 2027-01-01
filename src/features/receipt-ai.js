/** Asking the AI to read a receipt: preparing the picture, the questions, and making sense of the answer. */
import { TAX_CATEGORIES } from './tax-entries.js';
import { localDay, today } from '../lib/calendar-day.js';
import { runOpenRouterRead, friendlyOpenRouterError } from '../lib/openrouter-chat.js';
import { anyAiReady, runClaudeRead, withClaude } from '../lib/claude-chat.js';
import { vertexOn, runVertexRead, friendlyVertexError } from '../lib/vertex-chat.js';
import { _friendlyScanError, askGemini, askGeminiOrBackup } from '../lib/gemini-quota.js';
import { geminiUsesThinkingLevel } from '../lib/gemini-models.js';
import { setSelectCurrency } from '../lib/money.js';
import { isCurrencyCode, parseScannedAmount } from '../lib/receipt-scan-checks.js';
import { EXPENSE_CATEGORIES, readCachedReceipt } from './book-expenses.js';
import { cacheReceiptFile, resolveLocalReceiptFile, _noteReceiptFolderHealth } from './receipt-files.js';
import { loadReceiptFolderHandle } from './receipt-folder.js';
import { _receiptScanHome } from './receipt-scan.js';
import { TAX_CENTER } from '../core/tax-book.js';

function inferReceiptCategory(vendor, description) {
  const hay = `${vendor || ''} ${description || ''}`.toLowerCase();
  if (typeof TAX_CATEGORIES === 'object' && TAX_CATEGORIES) {
    for (const kw in TAX_CATEGORIES) {
      if (hay.includes(kw)) return TAX_CATEGORIES[kw];
    }
  }
  // Extra heuristics for common online vendors
  const map = [
    ['stripe', 'Software & Subscriptions'],
    ['paypal', 'Professional Services'],
    ['amazon', 'Office Supplies'],
    ['etsy', 'Marketing & Advertising'],
    ['canva', 'Software & Subscriptions'],
    ['notion', 'Software & Subscriptions'],
    ['github', 'Software & Subscriptions'],
    ['openai', 'Software & Subscriptions'],
    ['anthropic', 'Software & Subscriptions'],
    ['gemini', 'Software & Subscriptions'],
    ['canada post', 'Shipping & Postage'],
    ['stallion', 'Shipping & Postage'],
    ['chit chats', 'Shipping & Postage'],
    ['ingram', 'Printing & Production'],
    ['lulu', 'Printing & Production'],
    ['blurb', 'Printing & Production'],
    ['vistaprint', 'Printing & Production'],
    ['costco', 'Office Supplies'],
    ['staples', 'Office Supplies'],
    ['uline', 'Packaging Materials'],
    ['airbnb', 'Travel'],
    ['rent', 'Home Office'],
    ['landlord', 'Home Office'],
    ['property management', 'Home Office'],
    ['hydro', 'Home Office'],
    ['electric', 'Home Office'],
    ['enbridge', 'Home Office'],
    ['utility', 'Home Office'],
    ['utilities', 'Home Office'],
    ['internet', 'Home Office'],
    ['rogers', 'Home Office'],
    ['bell canada', 'Home Office'],
    ['telus', 'Home Office'],
    ['comcast', 'Home Office'],
    ['home insurance', 'Home Office'],
    ['tenant insurance', 'Home Office'],
    ['condo fee', 'Home Office'],
    ['strata', 'Home Office'],
    ['property tax', 'Home Office']
  ];
  for (const [kw, cat] of map) if (hay.includes(kw)) return cat;
  return 'Other';
}

// Best-effort date normalization to YYYY-MM-DD
function normalizeReceiptDate(s) {
  if (!s) return '';
  // Format in LOCAL time. toISOString() converts to UTC, so any evening
  // timestamp ("2026-03-05 20:14") rolled forward a day west of Greenwich —
  // which then broke _findDuplicateExpense's exact date-string match and let
  // the same purchase import twice. localDay keeps a bare YYYY-MM-DD as-is and
  // gives '' for anything unreadable.
  return localDay(String(s).trim());
}

// Above this serialized size, don't probe the fallback chain — re-uploading
// megabytes to guess at a model costs far more than surfacing the error.
const GEMINI_SINGLE_ATTEMPT_BYTES = 2_000_000;

// Flash models reason before answering, and on this job that reasoning is pure
// latency: one receipt, a fixed schema, nothing to work out beyond reading what
// is printed on the paper. Capping it is the single biggest cut to scan time.
// Pulling apart a whole email thread is a real judgement call — how many
// receipts are in here, which figures belong together — so that path keeps a
// small allowance rather than none.
const GEMINI_THINKING_READ = 0;
const GEMINI_THINKING_SORT = 512;

// How the thinking control is spelled, cheapest-first, ending in not asking at
// all. Model families disagree: some take a token budget, some take a named
// level, and one handed a spelling it does not know rejects the WHOLE request
// with a bare "Request contains an invalid argument" that names no field — so
// there is nothing in the error to match on and no way to tell the shapes apart
// except by trying. 'off' is last and always valid: it is the request shape
// that predates any of this.
const GEMINI_THINKING_MODES = ['budget', 'level', 'off'];

// What each model turned out to accept, as an index into the list above.
// Learned once and reused, so the probing costs a round-trip on the first scan
// of a session rather than on every scan.
const _geminiThinkingMode = new Map();

// The fragment of generationConfig that carries the control, or null for 'off'.
//
// The number-shaped request also keeps its temperature. Only Gemini 2.x reads
// either: Google's guide for Gemini 3 and later says to drop both, the API
// ignores temperature on those models today, and it has said a future release
// will refuse it outright.
function _geminiThinkingPatch(mode, budget) {
  if (mode === 'budget') return { temperature: 0.1, thinking_config: { thinking_budget: budget } };
  // 'low' rather than a budget-derived guess: it is the one named level every
  // family that uses names accepts, and it is still far below the default.
  if (mode === 'level') return { thinking_config: { thinking_level: 'low' } };
  return null;
}

// All app receipt readers use Gemini first, then the saved OpenRouter backup.
// Accepts Gemini-style `parts` (e.g. `{ text }` and `{ inline_data: { mime_type, data } }`).
// Runs directly from the browser using the publisher's saved keys.
//
// When Google is asked and when the backup takes over is decided once, for
// every AI caller, by askGeminiOrBackup in gemini-quota.js — including skipping
// straight to the backup once Google's allowance is known to be spent, instead
// of paying three refused requests and a few seconds of backoff on every
// receipt in a batch. What stays here is how a receipt failure is worded.
async function _callAiForReceipts(apiKey, parts, opts = {}) {
  if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (vertexOn(TAX_CENTER.settings) && !opts.withoutVertex) {
    try {
      return await runVertexRead({
        ...opts,
        parts,
        model: TAX_CENTER.settings.vertexModel,
        location: TAX_CENTER.settings.vertexLocation,
        pdfFallback: TAX_CENTER.settings.vertexPdfFallback !== false,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw Object.assign(new Error(friendlyVertexError(error)), {
        __alreadyFriendly: true,
        __viaVertex: true,
        status: error?.status || 0,
        ...(error?.aiOff ? { aiOff: true, systemic: error.systemic } : {}),
      });
    }
  }
  if (TAX_CENTER.settings?.claudeOn === true && !opts.withoutClaude) return _callAiWithClaude(apiKey, parts, opts);
  const key = TAX_CENTER.settings?.openRouterKey?.trim();
  if (!apiKey && !key) throw new Error('Add a Gemini or OpenRouter key in Settings › AI and receipts');
  return askGeminiOrBackup({
    google: apiKey ? () => _callGeminiForReceipts(apiKey, parts, opts) : null,
    backup: key
      ? () => runOpenRouterRead({ ...opts, parts, apiKey: key,
        model: TAX_CENTER.settings?.openRouterModel?.trim() || 'openrouter/free' })
      : null,
    bothFailed: (error, { googleError, skipped }) => {
      // Why Google's reader did not produce the answer, kept so that when the
      // backup fails too the screen can name BOTH reasons. Showing only the
      // backup's error left the publisher unable to tell a spent allowance
      // from a rejected key on the side that normally does the work.
      const googleWhy = googleError
        ? _friendlyScanError(googleError)
        : (skipped ? 'its free allowance is used up for now, so the backup was tried first' : '');
      // The status travels with the friendly wording so the Gmail finder can
      // tell a refused key (stop the scan) from one email that failed to read.
      const backupWhy = `OpenRouter: ${friendlyOpenRouterError(error)}`;
      const trimmed = text => String(text).replace(/[.\s]+$/, '');
      return Object.assign(new Error(googleWhy ? `Google: ${trimmed(googleWhy)}. ${backupWhy}` : backupWhy),
        // classifyAs keeps the stop-the-scan decision on the backup's own
        // wording: Google's text is there to be read, not to change what
        // counts as fatal.
        { __alreadyFriendly: true, status: error?.status, classifyAs: backupWhy });
    },
  });
}

// Claude switched on (Settings › AI and receipts; it runs through the website,
// on prepaid credits only): it reads first when the publisher chose that,
// otherwise only when Gemini and OpenRouter can't. The Gemini-then-OpenRouter
// path above runs unchanged as "the others".
function _callAiWithClaude(apiKey, parts, opts) {
  const hasOthers = !!(apiKey || TAX_CENTER.settings?.openRouterKey?.trim());
  return withClaude({
    claude: () => runClaudeRead({ ...opts, parts }),
    others: hasOthers ? () => _callAiForReceipts(apiKey, parts, { ...opts, withoutClaude: true }) : null,
    claudeFirst: TAX_CENTER.settings?.claudeFirst === true,
  });
}

// The receipt-shaped half of a Gemini read: one JSON answer against a schema,
// thinking switched down, serialised once however many models or retries it
// takes. Walking the model chain, the shared pause, stepping past a model this
// key cannot use and stopping on a dead key all happen in askGemini
// (gemini-quota.js) — the same code the assistant uses.
async function _callGeminiForReceipts(apiKey, parts, opts = {}) {
  const {
    signal,
    schema,
    maxOutputTokens = 8192,
    thinkingBudget = GEMINI_THINKING_READ
  } = opts;

  // Serialize ONCE. This used to sit inside the per-attempt closure, so each
  // model and each retry re-stringified and re-uploaded the entire body.
  const generationConfig = {
    response_mime_type: 'application/json',
    maxOutputTokens
  };
  if (schema) generationConfig.response_schema = schema;
  // Each spelling is stringified only when a model actually needs it —
  // otherwise this would re-serialize the same multi-megabyte payload two more
  // times on every single scan.
  const bodyCache = new Map();
  const bodyFor = (mode) => {
    if (!bodyCache.has(mode)) {
      const patch = _geminiThinkingPatch(mode, thinkingBudget);
      bodyCache.set(mode, JSON.stringify({
        contents: [{ parts }],
        generationConfig: patch ? { ...generationConfig, ...patch } : generationConfig
      }));
    }
    return bodyCache.get(mode);
  };

  return askGemini(apiKey, {
    signal,
    body: (_model, step) => bodyFor(GEMINI_THINKING_MODES[step]),
    // Step down the thinking control until the model stops objecting. The
    // last rung (no control at all) is the request shape that worked before
    // any of this existed, so a speed setting can never be what stops a
    // receipt being read. Only a rung that worked is remembered.
    ladder: {
      // Which spelling a model is asked in first: what it accepted before,
      // else the named level for Gemini 3 and later, else the number.
      first: (model) => _geminiThinkingMode.get(model)
        ?? (geminiUsesThinkingLevel(model) ? GEMINI_THINKING_MODES.indexOf('level') : 0),
      last: GEMINI_THINKING_MODES.length - 1,
      worked: (model, step) => _geminiThinkingMode.set(model, step),
    },
    // A big upload gets one real attempt. A model that Google refuses outright
    // (see geminiModelRefused) does not use it up: that answer comes back
    // before any reading happens, and is remembered for the rest of the session.
    singleAttemptBytes: GEMINI_SINGLE_ATTEMPT_BYTES,
    read: (cand, model, finish) => {
      // Newer flash models emit a thought part first. Reading only
      // parts[0].text made a perfectly good answer look like a failure and
      // escalated to the next model — another full upload.
      const text = (cand?.content?.parts || [])
        .filter(p => p && p.text && !p.thought)
        .map(p => p.text)
        .join('')
        .trim();
      return text ? { text, truncated: finish === 'MAX_TOKENS', model } : null;
    },
  });
}

// Structured output beats prompt rules: `enum` stops a near-miss category like
// "Software" from being silently rerouted to Other, and NUMBER stops
// Number("1,234.56") -> NaN from silently dropping the row.
const RECEIPT_EXTRACTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    receipts: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          sourceSnippet: { type: 'STRING' },
          vendor: { type: 'STRING' },
          date: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          currency: { type: 'STRING' },
          description: { type: 'STRING' },
          reference: { type: 'STRING' },
          category: { type: 'STRING', enum: EXPENSE_CATEGORIES },
          confidence: { type: 'NUMBER' }
        },
        required: ['vendor', 'date', 'amount', 'currency', 'category']
      }
    }
  },
  required: ['receipts']
};

// ── AI RECEIPT SCAN (single attached file → expense form)
// The two "✨ AI Scan" buttons used to be near-duplicate functions that read a
// phone photo straight to base64, asked for JSON in prose, then poked raw
// strings into strict `number`/`date` inputs. Everything below exists to fix
// one of those three steps.

// A phone capture is 4–12 MB and base64 adds ~33% on top, so the upload was
// the bulk of every scan's wall time — and anything over
// GEMINI_SINGLE_ATTEMPT_BYTES silently forfeited the model fallback chain too.
// 1600px on the long edge keeps receipt text comfortably legible for OCR while
// typically taking a 6 MB capture under 400 KB.
const RECEIPT_SCAN_MAX_EDGE = 1600;
// A till receipt is a long ribbon: capping its 4000px length at the long edge
// takes the printed text down with it, and a scan of unreadable 6px type costs
// the same as a good one. Hold the narrow side at a legible width instead and
// let the strip stay tall.
const RECEIPT_SCAN_MIN_SHORT_EDGE = 1000;
// The ceiling that keeps the rule above from ever producing a monster: a very
// long, very wide scan is downscaled on total area regardless.
const RECEIPT_SCAN_MAX_PIXELS = 4_000_000;
const RECEIPT_SCAN_JPEG_QUALITY = 0.82;
// Under this, re-encoding costs more time than the smaller upload saves.
const RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES = 220_000;
// A scan that never settles left the button reading "Scanning..." forever.
const RECEIPT_SCAN_TIMEOUT_MS = 45_000;

const RECEIPT_MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf'
};

// Some Android pickers and share targets hand over a File with an empty
// `type`. That empty string went straight into `mime_type` and Gemini rejected
// the request outright.
function _receiptMimeFor(file) {
  if (file && file.type) return file.type;
  const ext = String(file?.name || '').split('.').pop().toLowerCase();
  return RECEIPT_MIME_BY_EXT[ext] || 'application/octet-stream';
}

function _fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    // The old scan awaited `reader.onload` alone. A read failure (file removed
    // from disk mid-scan, an iOS memory error, a revoked permission) never
    // settled that promise, so the whole scan hung with no error and no way
    // back except a reload.
    r.onload = () => {
      const s = String(r.result || '');
      const comma = s.indexOf(',');
      if (comma >= 0) resolve(s.slice(comma + 1));
      else reject(new Error('Could not read that file'));
    };
    r.onerror = () => reject(r.error || new Error('Could not read that file'));
    r.onabort = () => reject(new Error('File read cancelled'));
    r.readAsDataURL(file);
  });
}

// Returns { mime, base64, scaled, bytes }. Always resolves to *something*
// uploadable: every downscale failure path (HEIC on a browser that can't
// decode it, a canvas taint, an OOM on a huge scan) falls back to the
// original bytes rather than failing the scan.
async function _prepareReceiptUpload(file) {
  const mime = _receiptMimeFor(file);
  const raw = async () => ({ mime, base64: await _fileToBase64(file), scaled: false, bytes: file.size });
  if (!/^image\//.test(mime) || file.size <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return raw();
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return raw();

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const long = Math.max(bitmap.width, bitmap.height);
    const short = Math.min(bitmap.width, bitmap.height);
    let scale = Math.min(1, RECEIPT_SCAN_MAX_EDGE / long);
    // Give the narrow side back its legibility on an elongated receipt. Capped
    // at 1 either way, so this only ever undoes shrinking — never enlarges a
    // small photo into a blurry big one.
    if (short * scale < RECEIPT_SCAN_MIN_SHORT_EDGE) {
      scale = Math.min(1, RECEIPT_SCAN_MIN_SHORT_EDGE / short);
    }
    const area = (long * scale) * (short * scale);
    if (area > RECEIPT_SCAN_MAX_PIXELS) scale *= Math.sqrt(RECEIPT_SCAN_MAX_PIXELS / area);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return raw();
    // Flatten onto white first: a PNG scan with an alpha channel composites
    // transparent pixels as BLACK on JPEG, which turns a white receipt into an
    // unreadable dark rectangle.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', RECEIPT_SCAN_JPEG_QUALITY));
    // Re-encoding an already-tight JPEG can come out bigger; never ship the
    // worse of the two.
    if (!blob || blob.size >= file.size) return raw();
    return { mime: 'image/jpeg', base64: await _fileToBase64(blob), scaled: true, bytes: blob.size };
  } catch (_) {
    return raw();
  } finally {
    try { bitmap?.close?.(); } catch (_) { /* not all browsers implement close */ }
  }
}

// ── SCANNING LESS, AND SOONER
// Two costs the scan used to pay every time. Shrinking a 12-megapixel phone
// photo takes a noticeable moment on a phone, and it only started once the
// button was pressed — so it is now started the moment a receipt is attached
// and the button picks up the finished result. And the same receipt read twice
// (a second tap, a batch that picked up a duplicate photo, the postage matcher
// re-reading a receipt logged weeks ago) paid for a full AI read each time.

// Per attached file, so a second scan of the same attachment — or a scan that
// follows the warm-up below — never shrinks the photo twice.
const _receiptUploadMemo = new WeakMap();

function _prepareReceiptUploadOnce(file) {
  let pending = _receiptUploadMemo.get(file);
  if (!pending) {
    pending = _prepareReceiptUpload(file);
    _receiptUploadMemo.set(file, pending);
    // A failed read must not be handed to every later scan of this file.
    pending.catch(() => _receiptUploadMemo.delete(file));
  }
  return pending;
}

const _receiptFingerprintMemo = new WeakMap();

// A fingerprint of the file's actual contents, so the same photo is recognised
// whatever it is called and however it was opened. The original bytes, not the
// shrunk copy, so a hit can skip the shrinking too. Empty when the browser
// can't produce one (an insecure page, an unreadable file), which just means
// the scan goes ahead as normal.
function _receiptScanFingerprint(file) {
  if (!file || typeof file !== 'object') return Promise.resolve('');
  let pending = _receiptFingerprintMemo.get(file);
  if (!pending) {
    pending = (async () => {
      try {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle || typeof file.arrayBuffer !== 'function') return '';
        const digest = await subtle.digest('SHA-256', await file.arrayBuffer());
        return Array.from(new Uint8Array(digest).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
      } catch (_) {
        return '';
      }
    })();
    _receiptFingerprintMemo.set(file, pending);
  }
  return pending;
}

const RECEIPT_SCAN_MEMORY_KEY = 'lm_receipt_scan_memory';
// Each answer is a few hundred bytes, so this is a small corner of storage —
// and comfortably more than one book fair's worth of receipts.
const RECEIPT_SCAN_MEMORY_MAX = 150;
let _receiptScanMemory = null;

// Answers are only good for the question that produced them. Tied to the
// instructions and the list of fields, so changing either quietly retires
// every remembered answer instead of serving ones read under the old rules.
function _receiptScanMemorySignature() {
  const s = _buildReceiptScanPrompt() + JSON.stringify(RECEIPT_SCAN_SCHEMA);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// Read lazily, and treated as disposable: a private window, full storage or a
// garbled entry all just mean starting with nothing remembered.
function _receiptScanMemoryLoad() {
  if (_receiptScanMemory) return _receiptScanMemory;
  _receiptScanMemory = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(RECEIPT_SCAN_MEMORY_KEY) || 'null');
    if (saved && saved.sig === _receiptScanMemorySignature() && Array.isArray(saved.entries)) {
      for (const [fp, parsed] of saved.entries) {
        if (typeof fp === 'string' && parsed && typeof parsed === 'object') _receiptScanMemory.set(fp, parsed);
      }
    }
  } catch (_) { /* unreadable storage: nothing remembered */ }
  return _receiptScanMemory;
}

function _receiptScanRecall(fingerprint) {
  if (!fingerprint) return null;
  const memory = _receiptScanMemoryLoad();
  const parsed = memory.get(fingerprint);
  if (!parsed) return null;
  // Most recently used goes to the back, so the oldest untouched is dropped first.
  memory.delete(fingerprint);
  memory.set(fingerprint, parsed);
  return { ...parsed };
}

// Only a clean, confident read is worth keeping. A shaky one must stay
// re-scannable: the owner pressing the button again on a blurry photo is
// asking for a second look, not for the same doubtful answer back.
function _receiptScanRemember(fingerprint, parsed) {
  if (!fingerprint || !parsed || typeof parsed !== 'object') return;
  const conf = Number(parsed.confidence);
  if (!(_parseReceiptAmount(parsed.amount) > 0)) return;
  if (!normalizeReceiptDate(parsed.date)) return;
  if (Number.isFinite(conf) && conf < 0.5) return;
  const memory = _receiptScanMemoryLoad();
  const { fromMemory: _fromMemory, ...answer } = parsed;
  memory.delete(fingerprint);
  memory.set(fingerprint, answer);
  while (memory.size > RECEIPT_SCAN_MEMORY_MAX) memory.delete(memory.keys().next().value);
  try {
    localStorage.setItem(RECEIPT_SCAN_MEMORY_KEY, JSON.stringify({
      sig: _receiptScanMemorySignature(),
      entries: Array.from(memory.entries())
    }));
  } catch (_) { /* storage full or blocked: remembered for this session only */ }
}

// Called when a receipt is attached. Starts the slow local work — reading and
// shrinking the photo — while the owner is still filling in the rest of the
// form, so pressing AI Scan goes straight to the upload. Only when a reader key
// is set: with no key the button can't scan, and the phone shouldn't do the
// work anyway.
function warmReceiptScan(file) {
  if (!file) return;
  const hasKey = anyAiReady(TAX_CENTER.settings);
  if (!hasKey) return;
  _receiptScanFingerprint(file).then(fp => {
    if (!_receiptScanRecall(fp)) _prepareReceiptUploadOnce(file).catch(() => {});
  });
}

// Prompt-only "return strict JSON" was the root of most bad scans: the model
// fenced the output, added a preamble, returned "$1,234.56" as a string, or
// invented a category outside the ledger's list. A response schema makes the
// shape non-negotiable, so the regex salvage below is only a backstop.
const RECEIPT_SCAN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    vendor: { type: 'STRING' },
    date: { type: 'STRING' },
    amount: { type: 'NUMBER' },
    currency: { type: 'STRING' },
    description: { type: 'STRING' },
    reference: { type: 'STRING' },
    category: { type: 'STRING', enum: EXPENSE_CATEGORIES },
    confidence: { type: 'NUMBER' },
    // The breakdown printed above the total. Not logged anywhere on its own:
    // it is what lets checkReceiptMath() catch the reader handing back the
    // subtotal as the total — the single most common misread — and say what
    // the real total probably is.
    subtotal: { type: 'NUMBER' },
    tax: { type: 'NUMBER' },
    gst: { type: 'NUMBER' },
    tip: { type: 'NUMBER' },
    shipping: { type: 'NUMBER' },
    discount: { type: 'NUMBER' },
    taxIncluded: { type: 'BOOLEAN' },
    // The reader's own "I couldn't make this out", per field, so the form can
    // point at the one box to check instead of a blanket "low confidence".
    uncertain: { type: 'ARRAY', items: { type: 'STRING', enum: ['vendor', 'date', 'amount', 'currency', 'category', 'reference'] } },
    // Shipping receipts only. On a postage receipt the addressee's name and
    // the tracking number are the only things that also identify the website
    // order it paid for, and they appear nowhere but on the paper — so the
    // reader that is already looking at the document may as well lift them.
    shipRecipient: { type: 'STRING' },
    shipTracking: { type: 'STRING' }
  },
  required: ['vendor', 'date', 'amount', 'currency']
};

// "Extract these exact 4 keys" never said WHICH number to extract, so a
// receipt with a subtotal, tax line and total was a coin flip.
//
// Every word here is paid for on every scan, so it says each rule once and
// leaves out what the schema already guarantees (the JSON shape, the category
// list, which fields are numbers). The rules themselves are all still here:
// cutting one is how the subtotal-vs-total coin flip came back last time.
//
// `asOf` is today's date. Without it a receipt with no year printed ("Mar 4")
// was dated whatever year the model assumed. It is left out of the remembered-
// answers signature (which calls this with no arguments), or every answer
// would be forgotten at midnight. `home` is the currency of the ledger being
// filled, used only when nothing on the receipt says otherwise.
function _buildReceiptScanPrompt({ asOf = '', home = 'CAD', pages = 1 } = {}) {
  const intro = pages > 1
    ? `These ${pages} images are parts of ONE purchase (e.g. an invoice and its payment receipt, or the pages of one bill) for a book publisher's bookkeeping. Read them together and answer once for the purchase; the total may be on any of them. Never add up the same total printed on two of them.`
    : 'Read this ONE receipt or invoice for a book publisher\'s bookkeeping.';
  return `${intro}${asOf ? ` Today is ${asOf}.` : ''}
amount: the grand total actually charged, incl. tax, tip and shipping; prefer "Balance due", "Amount paid" or "Total charged". Never the subtotal, a line item, or a pre-discount figure.
subtotal, tax, tip, shipping, discount: as printed, else 0. tax = all sales taxes together (GST, PST, HST, QST, VAT). gst = only the Canadian GST or HST part of it (TPS/TVH), else 0. discount as a positive number.
taxIncluded: true only if the prices already include the tax shown (e.g. "incl. VAT").
currency: ISO 4217. Use a printed code; else "$" with GST/HST/QST or a Canadian address = CAD, "$" with a US state or "Sales Tax" = USD, A$ = AUD, £ = GBP, € = EUR. ${home} only if nothing indicates otherwise.
date: purchase date as YYYY-MM-DD, not the due date, print, delivery or statement date. Read NN/NN/YYYY in the vendor country's convention. No year printed: the latest one not after today.
vendor: the merchant paid, as its name is usually written (no store number), not the customer, nor a payment processor unless it is the merchant.
description: what was bought, 60 characters max.
reference: printed invoice/order/receipt number, else "".
category: best fit.
confidence: 0-1 for amount and date together. If blurry, cropped or partly unreadable, still give your best reading with confidence below 0.4.
uncertain: the fields you could not read clearly, else [].
Shipping/postage receipts or labels only, otherwise "":
shipRecipient: full name the parcel is addressed TO. Never the sender, the publisher, or its business name.
shipTracking: the tracking/article/barcode number exactly as printed, preferring one labelled "Tracking Number", "Numéro de repérage" or "Article". Not an order, authorization, postage-paid or account number.`;
}

// A <select> silently ignores an assignment to a value it has no <option> for.
// `cur.value = 'AUD'` on the Tax Center form (CAD/USD/EUR/GBP only) therefore
// left the PREVIOUS currency selected and logged an Australian receipt as
// Canadian — a wrong number in the ledger with nothing on screen to hint at
// it. A real currency the list doesn't carry is now added to it for this
// receipt — both ledgers convert any currency the exchange-rate lookup knows
// at the moment the expense is logged — and only a code that is not a real
// currency at all is refused and reported.
function _applyScanCurrency(el, code) {
  if (!el || !code) return null;
  const want = String(code).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (!want) return null;
  if (el.tagName === 'SELECT') {
    const match = Array.from(el.options).find(o => (o.value || o.textContent || '').trim().toUpperCase() === want);
    if (!match) {
      if (!isCurrencyCode(want)) return { ok: false, code: want };
      setSelectCurrency(el, want);
      return { ok: true, code: want, added: true };
    }
    el.value = match.value || match.textContent.trim();
    return { ok: true, code: want };
  }
  el.value = want;
  return { ok: true, code: want };
}

function _applyScanCategory(el, category, vendor, description) {
  if (!el) return false;
  // A category this form offers is taken as it is, even one outside the AI's
  // list — that is how a remembered filing habit ("Artist Royalties") lands.
  const offered = Array.from(el.options || []).some(o => (o.value || o.textContent || '').trim() === category);
  const cat = (EXPENSE_CATEGORIES.includes(category) || (category && offered))
    ? category
    : inferReceiptCategory(vendor, description);
  if (!cat) return false;
  const match = Array.from(el.options || []).find(o => (o.value || o.textContent || '').trim() === cat);
  if (!match) return false;
  el.value = match.value || match.textContent.trim();
  return true;
}

// Read ONE receipt file and return the parsed fields. The single "✨ AI Scan"
// buttons and the batch scanner all go through here, so a prompt or schema
// change lands on every screen at once — the same reason the two hand-written
// prompts were collapsed into one in the first place.
//
// A receipt this browser has already read confidently is answered from memory
// instead: no upload, no AI allowance spent, and it works offline. The answer
// comes back with `fromMemory: true` so a screen can say why it was instant.
// `file` may be one File or several that make up ONE purchase (an invoice and
// its payment slip, a two-page bill): they are read together in one request
// and answered with one combined reading.
async function _extractReceiptFromFile(apiKey, file, opts = {}) {
  const { signal, asOf = '', home = 'CAD' } = opts;
  const files = (Array.isArray(file) ? file : [file]).filter(Boolean);
  const prints = await Promise.all(files.map(_receiptScanFingerprint));
  // A remembered answer is only good for the same set of files: one missing
  // fingerprint means the set can't be recognised, so it is read afresh.
  const fingerprint = prints.every(Boolean) ? prints.join('+') : '';
  const remembered = _receiptScanRecall(fingerprint);
  if (remembered) return { ...remembered, fromMemory: true };

  const uploads = await Promise.all(files.map(_prepareReceiptUploadOnce));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const out = await _callAiForReceipts(apiKey, [
    { text: _buildReceiptScanPrompt({ asOf, home, pages: files.length }) },
    ...uploads.map(upload => ({ inline_data: { mime_type: upload.mime, data: upload.base64 } }))
  ], {
    signal,
    schema: RECEIPT_SCAN_SCHEMA,
    // One receipt's JSON is a few hundred tokens; the old 8192 default let a
    // confused model ramble, which cost latency on every scan. Kept at 2048
    // rather than tighter because these flash models spend part of the
    // budget on thought parts before the answer.
    maxOutputTokens: 2048
  });

  const parsed = _parseReceiptJson(out?.text || '') || {};
  _receiptScanRemember(fingerprint, parsed);
  return parsed;
}

/**
 * Re-open a receipt that is already filed, as a File the scanner can read.
 *
 * The scan path elsewhere always has a live <input type=file> to read from.
 * Re-reading a receipt logged weeks ago has no such input, so this walks the
 * same folder → cached-copy → URL ladder viewLocalReceipt() uses. Returns null
 * when the file cannot be found anywhere, so callers can say so plainly.
 */
async function loadReceiptFileForScan(receiptRef) {
  const ref = String(receiptRef || '').trim();
  if (!ref) return null;

  if (!ref.startsWith('local://')) {
    const res = await fetch(ref);
    if (!res.ok) throw new Error(`could not be downloaded (HTTP ${res.status})`);
    const blob = await res.blob();
    return new File([blob], ref.split('/').pop() || 'receipt', { type: blob.type || 'application/octet-stream' });
  }

  const path = ref.replace('local://', '');
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);
  if (dirHandle) {
    try {
      const permission = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted' || await dirHandle.requestPermission({ mode: 'readwrite' }) === 'granted') {
        const file = await resolveLocalReceiptFile(dirHandle, path);
        cacheReceiptFile(path, file);
        _noteReceiptFolderHealth(true);
        return file;
      }
    } catch (e) {
      console.warn('Receipt not reachable in folder, trying cached copy', e);
    }
  }

  const cached = await readCachedReceipt(path);
  if (cached?.blob) {
    _noteReceiptFolderHealth(false);
    return new File([cached.blob], path.split('/').pop() || 'receipt', {
      type: cached.blob.type || 'application/octet-stream',
    });
  }
  return null;
}

/**
 * Read the two things only a postage receipt carries: who it was posted to,
 * and the tracking number.
 *
 * Shares the receipt reader the expense form already uses, so there is one
 * prompt and one schema rather than a second one to drift out of step. The
 * caller decides what to do with the answer — nothing here writes to the
 * ledger, because a misread name must never link money on its own.
 *
 * @param {string} receiptRef
 * @param {{signal?: AbortSignal}} [opts]
 */
async function readShippingFieldsFromReceipt(receiptRef, { signal } = {}) {
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!anyAiReady(TAX_CENTER.settings)) throw new Error('choose a Google Cloud Model Garden model in Settings › AI and receipts first');
  const file = await loadReceiptFileForScan(receiptRef);
  if (!file) throw new Error('the receipt file could not be opened from your folder');
  const parsed = await _extractReceiptFromFile(apiKey, file, {
    signal, asOf: today(), home: _receiptScanHome('business'),
  });
  return {
    recipient: String(parsed?.shipRecipient || '').trim(),
    tracking: String(parsed?.shipTracking || '').trim(),
    reference: String(parsed?.reference || '').trim(),
  };
}

// Gemini sometimes returns "1,234.56" or "$45.00" despite the NUMBER schema.
// Coercing here beats the old silent `.filter()` drop. The rules live in
// receipt-scan-checks.js: the old strip-to-digits read "12,50 $" as 1250.
function _parseReceiptAmount(v) {
  return parseScannedAmount(v);
}

function _parseReceiptJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    // Truncated or fenced output — salvage what we can rather than throwing
    // away the whole email.
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch (_e) { /* fall through */ }
    }
    return { receipts: [] };
  }
}

/**
 * Ask whichever AI the publisher set up (Claude, Gemini, then the OpenRouter
 * backup, in the order Settings › AI and receipts says) for one JSON answer.
 * Shared with Quick log, so a spoken sentence is read by the same chain and
 * with the same free-tier rules as a receipt.
 */
function readWithAppAi(parts, opts = {}) {
  return _callAiForReceipts(TAX_CENTER.settings?.geminiKey || '', parts, opts);
}

export {
  GEMINI_THINKING_SORT, RECEIPT_EXTRACTION_SCHEMA, RECEIPT_SCAN_SCHEMA, RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES,
  RECEIPT_SCAN_TIMEOUT_MS, _applyScanCategory, _applyScanCurrency, _buildReceiptScanPrompt, _callAiForReceipts,
  _callGeminiForReceipts, _extractReceiptFromFile, _fileToBase64, _parseReceiptAmount, _parseReceiptJson,
  _prepareReceiptUpload, _receiptMimeFor, inferReceiptCategory, loadReceiptFileForScan, normalizeReceiptDate,
  readShippingFieldsFromReceipt, readWithAppAi, warmReceiptScan,
};
