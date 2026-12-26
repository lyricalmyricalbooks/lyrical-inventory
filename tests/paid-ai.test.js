import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Nothing may start spending on AI by accident (24 December 2026: tests that started by themselves ran up the Google
// bill). Made for a mistake, not for someone set on getting round it: the list below is in this same repository, so
// adding to it needs the owner's yes (CLAUDE.md).
const read = (file) => readFileSync(file, 'utf8');

/** A paid AI's address, or its package being loaded. */
const PAID_AI = new RegExp([
  String.raw`aiplatform\.googleapis`, String.raw`generativelanguage\.googleapis`, String.raw`openrouter\.ai/api`,
  String.raw`api\.(openai|anthropic|deepseek|mistral|groq|perplexity|together|x)\.(com|ai|xyz)`,
  String.raw`(from|import|require\(|import\()\s*["'](@anthropic-ai/|@google/gen|@google-cloud/(aiplatform|vertexai)|@ai-sdk/|openai["'])`,
].join('|'));

/** Every file that can reach one, and what stops it spending without end. */
const MAY_REACH = {
  'apps-script/Code.gs': "the owner's own key, in their own Google Sheet",
  'apps-script/receipt-finder/Code.gs': "the owner's own key, in their own Google Sheet",
  'public/gas-code.txt': 'the copy of Code.gs the owner pastes',
  'functions/src/receipt-ai.js': "the monthly dollar limit on Google's AI; with the owner's own key, that key's allowance",
  'functions/src/vertex-ai.js': 'the monthly dollar limit (withAiMeter), checked before each call',
  'src/lib/ai-key-check.js': "the owner's own key, when they check it",
  'src/lib/gemini-chat.js': "the owner's own key, when they ask",
  'src/lib/gemini-quota.js': "the owner's own key, when they ask",
  'src/lib/openrouter-chat.js': "the owner's own key, when they ask",
};

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const code = files.filter((f) => /\.([cm]?[jt]sx?|gs|py|sh|html|ya?ml|txt)$/.test(f) && !/\.test\.[cm]?[jt]sx?$|(^|\/)tests?\//.test(f));
/** What in a GitHub job or a command would let it spend on AI. */
const paidIn = (text) => text.match(new RegExp(`${PAID_AI.source}|\\b\\w*(GEMINI|OPENROUTER|ANTHROPIC|OPENAI|DEEPSEEK|CLAUDE|VERTEX)_\\w*(KEY|TOKEN)\\w*\\b|aiplatform`))?.[0] ?? '';

describe('paid AI', () => {
  it('is reached only by the known files, each with a limit', () => {
    expect(code.filter((f) => PAID_AI.test(read(f))).sort()).toEqual(Object.keys(MAY_REACH).sort());
  });

  it('is never asked by a GitHub job or a command', () => {
    const workflows = files.filter((f) => /^\.github\/.*\.ya?ml$/.test(f));
    expect(workflows.length).toBeGreaterThan(1);
    for (const f of workflows) expect(paidIn(read(f)), f).toBe('');
    for (const f of files.filter((name) => /(^|\/)package\.json$/.test(name))) expect(paidIn(JSON.stringify(JSON.parse(read(f)).scripts ?? {})), f).toBe('');
  });

  it("goes through the monthly limit every time the server asks Google's AI", () => {
    const asks = files.filter((f) => /^functions\/src\/.*\.js$/.test(f) && !f.endsWith('vertex-ai.js')).flatMap((f) => [...read(f).matchAll(/vertexGenerate\w+\(/g)].map(({ index }) => [f, read(f).slice(Math.max(0, index - 120), index + 1200)]));
    expect(asks.length).toBe(3);
    for (const [f, near] of asks) expect(near, f).toMatch(/withAiMeter\(/);
  });

  it('notices the ways a job could start spending', () => {
    for (const bad of ['run: gcloud services enable aiplatform.googleapis.com', 'ANTHROPIC_API_KEY: x', 'run: curl https://openrouter.ai/api/v1/chat']) expect(paidIn(bad), bad).not.toBe('');
    expect(paidIn('run: npm test')).toBe('');
  });
});
