// What the AI cost this month, and the owner's monthly limit in dollars.
// Model Garden is paid for on the Google bill, not from prepaid credits, so this is the shop's own brake.
// The meter is opsState/aiUsage (only the server writes it); the limit is settings/cloudConfig.aiMonthlyCap.
// The owner's off switch is settings/cloudConfig.aiOff: while it is true, nothing on this server may ask any AI.
import { getDb, readCloudConfig } from './store.js';
import { formatLocalMonth } from './config.js';

export const DEFAULT_AI_CAP = 5;
export const MAX_AI_CAP = 100;

/** US dollars per million tokens, Google's price list, December 2026. Gemini 3.8 Flash is its 2027 price. */
const PRICES = [
  [/^deepseek-ai\/deepseek-v4\.1-flash/, { input: 0.3, cached: 0.03, output: 1.2 }],
  [/^gemini-3\.5-flash-lite/, { input: 0.3, cached: 0.03, output: 2.5 }],
  [/^gemini-3\.8-flash/, { input: 1.5, cached: 0.15, output: 7.5 }],
];
/** A model with no price here is counted high, never low. */
const UNKNOWN_PRICE = { input: 4, cached: 0.4, output: 18 };

export const isAiCap = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_AI_CAP;
export const aiCapOf = (cfg) => (isAiCap(cfg?.aiMonthlyCap) ? cfg.aiMonthlyCap : DEFAULT_AI_CAP);

/** Pure: millionths of a dollar for one answer, rounded up. Reads the DeepSeek and the Gemini usage shapes. */
export function aiCostMicros(model, usage) {
  const n = (v) => Math.max(0, Number(v) || 0);
  const id = String(model || '').replace(/^google\//, '');
  const price = PRICES.find(([re]) => re.test(id))?.[1] || UNKNOWN_PRICE;
  const input = n(usage?.prompt_tokens ?? usage?.promptTokenCount);
  const cached = Math.min(input, n(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cachedContentTokenCount));
  const answered = n(usage?.completion_tokens) || n(usage?.candidatesTokenCount) + n(usage?.thoughtsTokenCount);
  // Thinking is charged as output, and only the total is sure to include it.
  const output = Math.max(answered, n(usage?.total_tokens ?? usage?.totalTokenCount) - input);
  return Math.ceil((input - cached) * price.input + cached * price.cached + output * price.output);
}

export const AI_OFF = "The AI is switched off. Switch it on in the assistant's Settings.";
/** Throws while the owner has the AI switched off. Read fresh each time, so a check already under way stops too. */
export async function assertAiOn({ db } = {}) {
  if ((await readCloudConfig({ db })).aiOff === true) throw Object.assign(new Error(AI_OFF), { status: 409, aiOff: true });
}

const usageRef = (db) => getDb(db).collection('opsState').doc('aiUsage');

/** This month's figures: { off, capDollars, spentMicros, requests, resting }. */
export async function readAiMeter(cfg, { db, now = new Date() } = {}) {
  const snap = await usageRef(db).get();
  const month = (snap.exists && snap.data()?.months?.[formatLocalMonth(now)]) || {};
  const capDollars = aiCapOf(cfg);
  const spentMicros = Number(month.costMicros) || 0;
  return { off: cfg?.aiOff === true, capDollars, spentMicros, requests: Number(month.requests) || 0, resting: spentMicros >= capDollars * 1e6 };
}

async function addAiCost(costMicros, answers, { db, now = new Date() } = {}) {
  const key = formatLocalMonth(now);
  await getDb(db).runTransaction(async (tx) => {
    const ref = usageRef(db);
    const snap = await tx.get(ref);
    const month = (snap.exists && snap.data()?.months?.[key]) || {};
    tx.set(ref, {
      months: { [key]: { costMicros: (Number(month.costMicros) || 0) + costMicros, requests: (Number(month.requests) || 0) + answers } },
      updatedAt: Date.now(),
    }, { merge: true });
  });
}

/**
 * Runs one AI request inside the month's limit. `ask({ onUsage })` calls onUsage(model, usage) for each answer Google
 * charges for. Adds { costMicros, meter } to what it returns; at the limit it asks nothing and throws a 402, switched off a 409.
 */
export async function withAiMeter(cfg, ask, opts = {}) {
  await assertAiOn(opts);
  const before = await readAiMeter(cfg, opts);
  if (before.resting) {
    throw Object.assign(
      new Error(`The AI has used this month's $${before.capDollars} limit, so it is resting until next month. Raise the limit in the assistant's Settings to keep going.`),
      { status: 402 },
    );
  }
  let costMicros = 0;
  let answers = 0;
  try {
    const out = await ask({ onUsage: (model, usage) => { answers += 1; costMicros += aiCostMicros(model, usage); } });
    const spentMicros = before.spentMicros + costMicros;
    return {
      ...out,
      costMicros,
      meter: { ...before, spentMicros, requests: before.requests + answers, resting: spentMicros >= before.capDollars * 1e6 },
    };
  } finally {
    // An answer that arrived is charged even when it could not be used.
    if (answers) {
      await addAiCost(costMicros, answers, opts).catch((err) => console.error('ai-meter: could not record the cost', err?.message || err));
    }
  }
}
