// The receipt check must never move past an email it hasn't read. Made-up Gmail and AI answers; nothing real is asked.
import { describe, expect, it, vi } from 'vitest';
import { runDailyReceiptSweep, runHourlyReceiptSweep } from '../src/scheduler.js';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const NOW_S = NOW / 1000;
const HOUR = 3600;

function store(docs = {}) {
  return {
    docs,
    collection: (col) => ({ doc: (id) => ({
      get: async () => ({ exists: `${col}/${id}` in docs, data: () => docs[`${col}/${id}`] }),
      set: async (next) => { docs[`${col}/${id}`] = { ...docs[`${col}/${id}`], ...next }; },
    }) }),
  };
}

/** `mail`: { id, at (seconds), files }. `broken`: thread ids Gmail answers with a fault. */
function run(sweep, { mail, state, broken = [], brokenFiles = [] }) {
  const db = store({ 'opsState/receiptSweep': state });
  const read = [];
  const fetchImpl = vi.fn(async (url, init) => {
    const u = new URL(url);
    if (u.hostname !== 'gmail.googleapis.com') {
      read.push(/Receipt (\w+)/.exec(String(init.body))[1]);
      const text = JSON.stringify({ receipts: [{ vendor: 'Paper Mill', amount: 12 }] });
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
    }
    const [, id, what] = /\/(?:threads|messages)\/([^/]+)(\/attachments)?/.exec(u.pathname) || [];
    if (!id) {
      const after = Number(/after:(\d{9,})/.exec(u.searchParams.get('q'))?.[1] || 0);
      const newestFirst = mail.filter((m) => m.at >= after).sort((a, b) => b.at - a.at);
      const start = Number(u.searchParams.get('pageToken') || 0), size = Number(u.searchParams.get('maxResults'));
      return Response.json({ threads: newestFirst.slice(start, start + size).map((m) => ({ id: m.id })), ...(start + size < newestFirst.length ? { nextPageToken: String(start + size) } : {}) });
    }
    if (what) return brokenFiles.includes(id) ? new Response('busy', { status: 500 }) : Response.json({ data: 'JVBERi0=' });
    if (broken.includes(id)) return new Response('busy', { status: 429 });
    const m = mail.find((x) => x.id === id);
    return Response.json({ messages: [{
      id, threadId: id, internalDate: String(m.at * 1000),
      payload: { mimeType: 'multipart/mixed', headers: [{ name: 'Subject', value: `Receipt ${id}` }, { name: 'From', value: 'shop@paper.example' }], parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Your receipt. Total paid $12.00').toString('base64url') } },
        { mimeType: 'application/pdf', filename: 'receipt.pdf', body: { attachmentId: 'a1', size: 100 } },
      ] },
    }] });
  });
  const deps = { db, fetchImpl, nowMs: NOW, accessToken: 't', aiProvider: 'legacy', geminiKey: 'g' };
  return sweep(deps).then((out) => ({ out, read, state: db.docs['opsState/receiptSweep'] }));
}
const hourly = (options) => run(runHourlyReceiptSweep, options);
const daily = (options) => run(runDailyReceiptSweep, options);

describe('the hourly receipt check', () => {
  const since = NOW_S - HOUR;

  it('reads an email Gmail listed late, and never the ones it has already read', async () => {
    const mail = [{ id: 'late', at: since - 60 }, { id: 'done', at: since - 120 }, { id: 'fresh', at: since + 60 }];
    const { read, state } = await hourly({ mail, state: { hourlySince: since, hourlySeen: ['done'] } });
    expect(read).toEqual(['late', 'fresh']);
    expect(state.hourlySince).toBe(NOW_S);
  });

  it('looks again next hour when Gmail would not hand an email over', async () => {
    const mail = [{ id: 'stuck', at: since + 60 }, { id: 'fresh', at: since + 90 }];
    const first = await hourly({ mail, broken: ['stuck'], state: { hourlySince: since } });
    expect(first.read).toEqual(['fresh']);
    expect(first.state.hourlySince).toBe(since);
    expect(first.out.lastResult).toMatch(/1 couldn't be opened/);
    const next = await hourly({ mail, state: first.state });
    expect(next.read).toEqual(['stuck']);
    expect(next.state.hourlySince).toBe(NOW_S);
  });

  it('does not wait more than three days for one that never opens', async () => {
    const { state } = await hourly({ mail: [{ id: 'stuck', at: since }], broken: ['stuck'], state: { hourlySince: NOW_S - 10 * 86400 } });
    expect(state.hourlySince).toBe(NOW_S - 3 * 86400);
  });

  it('carries on past an email whose file cannot be downloaded, and tries that one again', async () => {
    const mail = [{ id: 'bad', at: since + 60 }, { id: 'good', at: since + 90 }];
    const { read, state } = await hourly({ mail, brokenFiles: ['bad'], state: { hourlySince: since } });
    expect(read).toEqual(['good']);
    expect(state.hourlySince).toBe(since + 59);
    expect(state.hourlySeen).toEqual(['good']);
  });

  it('after a long pause starts with the oldest emails and leaves none out', async () => {
    const start = NOW_S - 10 * 86400;
    const mail = Array.from({ length: 130 }, (_, i) => ({ id: `m${i}`, at: start + (i + 1) * HOUR }));
    let state = { hourlySince: start };
    const seen = new Set();
    for (let i = 0; i < 8; i++) {
      const pass = await hourly({ mail, state });
      expect(pass.read.length).toBeLessThanOrEqual(25);
      pass.read.forEach((id) => { expect(seen.has(id)).toBe(false); seen.add(id); });
      state = pass.state;
    }
    expect(seen.size).toBe(130);
    expect(state.hourlySince).toBe(NOW_S);
  });
});

describe('the daily receipt check', () => {
  const noon = (day) => Date.parse(`2026-12-${day}T17:00:00Z`) / 1000;

  it('moves on after a day with more mail than it reads, instead of reading the same twenty again', async () => {
    const mail = Array.from({ length: 23 }, (_, i) => ({ id: `m${i}`, at: noon(20) + i }));
    const { read, state, out } = await daily({ mail, state: { lastDay: '2026-12-19' } });
    expect(read).toHaveLength(20);
    expect(state.lastDay).toBe('2026-12-20');
    expect(out.lastResult).toMatch(/More than 20 emails arrived on 2026-12-20/);
  });

  it('keeps its place when Gmail would not hand an email over, also on its first run', async () => {
    const mail = [{ id: 'stuck', at: noon(21) }];
    expect((await daily({ mail, broken: ['stuck'], state: { lastDay: '2026-12-19' } })).state.lastDay).toBe('2026-12-19');
    expect((await daily({ mail, broken: ['stuck'], state: {} })).state.lastDay).toBe('2026-12-20');
    expect((await daily({ mail, state: { lastDay: '2026-12-19' } })).state.lastDay).toBe('2026-12-21');
  });
});
