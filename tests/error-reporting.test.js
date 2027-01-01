import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let cloud;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

// The reporter runs on the failure path, so its own failure modes matter more
// than usual: it must not throw, must not recurse, and must not flood. Those
// are behaviours, not text, so they're exercised rather than grepped.
//
// The real module is loaded afresh for every test, against a stand-in for the
// database's own writer.
async function loadReporter({ logImpl, describe } = {}) {
  vi.resetModules();
  const calls = [];
  window.IS_PUBLISHER = true;
  ({ cloud } = await import('../src/data/cloud.js'));
  cloud.logClientError = logImpl || (async (e) => { calls.push(e); });
  const { reportClientError, sendClientErrors, describeAppInErrors } = await import('../src/lib/client-errors.js');
  describeAppInErrors(describe || { role: () => 'anon', book: () => 'book-1' });
  return { reportClientError, flush: sendClientErrors, calls, win: window };
}

const flushAsync = () => new Promise(r => setTimeout(r, 0));

describe('client error reporting', () => {
  let r;
  beforeEach(async () => { r = await loadReporter(); });

  it('reports an error with actionable context', async () => {
    r.reportClientError('unhandledrejection', 'promptDialog is not defined', {
      stack: 'at relinkEditExpenseReceipt',
    });
    await flushAsync();

    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({
      kind: 'unhandledrejection',
      message: 'promptDialog is not defined',
      role: 'publisher',
      book: 'book-1',
      build: __GIT_COMMIT_DATE__,
    });
    expect(r.calls[0].ts).toBeGreaterThan(0);
  });

  it('de-duplicates the same fault so a render loop cannot flood the collection', async () => {
    for (let i = 0; i < 50; i++) {
      r.reportClientError('error', 'same failure', { source: 'main.js', line: 10 });
    }
    await flushAsync();
    expect(r.calls).toHaveLength(1);
  });

  it('caps distinct reports per session', async () => {
    for (let i = 0; i < 100; i++) {
      r.reportClientError('error', `distinct failure ${i}`);
    }
    await flushAsync();
    expect(r.calls.length).toBeLessThanOrEqual(25);
    expect(r.calls.length).toBeGreaterThan(0);
  });

  it('truncates long messages and stacks rather than storing unbounded data', async () => {
    r.reportClientError('error', 'x'.repeat(5000), { stack: 'y'.repeat(9000) });
    await flushAsync();
    expect(r.calls[0].message.length).toBeLessThanOrEqual(500);
    expect(r.calls[0].stack.length).toBeLessThanOrEqual(2000);
  });

  it('does not throw when the Firestore write rejects', async () => {
    const failing = await loadReporter({ logImpl: async () => { throw new Error('offline'); } });
    expect(() => failing.reportClientError('error', 'boom')).not.toThrow();
    await flushAsync();
    // And a later report still works rather than the reporter wedging itself.
    expect(() => failing.reportClientError('error', 'second')).not.toThrow();
  });

  it('does not throw when no Firestore sink is installed yet', async () => {
    const early = await loadReporter();
    delete cloud.logClientError;
    expect(() => early.reportClientError('error', 'during startup')).not.toThrow();
    await flushAsync();

    // Buffered, not dropped: once the sink appears the report goes out.
    const sent = [];
    cloud.logClientError = async (e) => { sent.push(e); };
    early.flush();
    await flushAsync();
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toBe('during startup');
  });

  it('still reports when gathering context throws', async () => {
    // Stands in for the real hazard: a fault before the rest of the app has
    // finished loading, when reading the page or the open book can throw. The
    // field should degrade, not the report — a start-up error is the one most
    // worth keeping.
    const broken = () => { throw new ReferenceError("Cannot access 'x' before initialization"); };
    const hostile = await loadReporter({ describe: { role: broken, book: broken } });
    window.IS_PUBLISHER = false;
    const page = vi.spyOn(document, 'querySelector').mockImplementation(broken);
    hostile.reportClientError('error', 'failed during startup');
    page.mockRestore();
    await flushAsync();

    expect(hostile.calls).toHaveLength(1);
    expect(hostile.calls[0].message).toBe('failed during startup');
    expect(hostile.calls[0]).toMatchObject({ tab: '', role: 'unknown', book: '' });
  });

  it('never lets a malformed reason reach the sink as a throw', async () => {
    expect(() => r.reportClientError('unhandledrejection', undefined)).not.toThrow();
    expect(() => r.reportClientError('unhandledrejection', null)).not.toThrow();
    await flushAsync();
    expect(r.calls.every(c => typeof c.message === 'string')).toBe(true);
  });
});

describe('what reaches the reporter by itself', () => {
  it('a fault on the page, and a promise nobody caught', async () => {
    const r = await loadReporter();
    window.dispatchEvent(new ErrorEvent('error', { message: 'broken button', filename: 'pos.js', lineno: 7 }));
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('nobody caught this') }));
    await flushAsync();
    await flushAsync();
    expect(r.calls.map((c) => c.message)).toEqual(expect.arrayContaining(['broken button', 'nobody caught this']));
  });
});

describe('clientErrors security rule', () => {
  it('is publisher-read, append-only, and size-capped', () => {
    const block = rules.match(/match \/clientErrors\/\{id\} \{([\s\S]*?)\n {4}\}/);
    expect(block).not.toBeNull();
    const body = block[1];
    expect(body).toContain('allow read, delete: if isPublisher();');
    expect(body).toContain('allow update: if false;');
    expect(body).toContain('allow create: if request.auth != null');
    // A create rule without a size cap would make this collection free storage.
    expect(body).toMatch(/message\.size\(\) <= 500/);
    expect(body).toMatch(/stack\.size\(\) <= 2000/);
  });
});
