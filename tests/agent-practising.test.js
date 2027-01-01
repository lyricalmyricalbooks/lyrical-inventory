import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPractising } from '../src/agent/practising.js';
import { correctionsOf, lessonKey, makeLesson, practiceSay, recentLooks } from '../src/agent/lessons.js';
import { practiceKey, practiceResult, PRACTICE_TOTAL } from '../src/agent/practice-result.js';
import { practise, runLesson } from '../src/agent/practice.js';
import { assistantRules } from '../src/agent/rules.js';
import { localEntries, toKeep } from '../src/agent/record.js';
import { renderEntry } from '../src/agent/views/record-view.js';

const DAY = 86400000;
const NOW = Date.parse('2026-12-23T15:00:00Z');
const all = (v) => Object.fromEntries(Array.from({ length: PRACTICE_TOTAL }, (_, i) => [i, v]));
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const task = { kind: 'task', id: 't1', name: 'How many sold?', askedAt: NOW - DAY, status: 'Answered', summary: 'Three.', ai: 'DeepSeek' };

describe('the bar with corrections', () => {
  it('waits for nothing still to be tried, and counts what was', () => {
    expect(practiceResult(all('right'), ['own-a-1']).passed).toBe(true);
    expect(practiceResult({ 0: 'right', 'own-a-1': 'right' }, ['own-a-1']).passed).toBe(false);
    const own = Array.from({ length: 10 }, (_, i) => `own-${'abcdefghij'[i]}-1`);
    const wrong = { ...all('right'), ...Object.fromEntries(own.map((k) => [k, 'wrong'])) };
    expect(practiceResult(wrong, own).passed).toBe(false);
    expect(practiceResult(wrong, ['own-a-1']).passed).toBe(true);
  });
});

describe('a practice the owner starts', () => {
  let kept, host, now, sit;
  const make = (over = {}) => createPractising(host, { storage: store(), now: () => now, online: () => true, print: 'p1', load: async () => ({ practise: sit }), ...over });
  const answers = (...rounds) => vi.fn(async (o) => {
    const run = { ...o.record, ...o.about, key: practiceKey(o.model), kind: 'practice', verdicts: { ...o.record?.verdicts, ...rounds.shift()(o) }, misses: [], at: new Date(now).toISOString(), costMicros: 9, stopped: '' };
    await o.onResult(run, true);
    return run;
  });
  beforeEach(() => {
    kept = new Map(); now = NOW;
    host = {
      uid: 'u', signal: new AbortController().signal, aiName: 'DeepSeek', get: (id) => kept.get(id), records: () => [...kept.values()],
      save: async (r) => { kept.set(r.id, r); }, ai: () => ({ model: 'm' }), ready: () => true, websiteOn: () => false,
      context: () => ({}), intelContext: () => ({}), changed() {}, ended() {},
    };
  });
  const passed = (over) => kept.set('practice', { id: 'practice', kind: 'practice', key: practiceKey('m'), print: 'p1', at: new Date(NOW - DAY).toISOString(), verdicts: all('right'), misses: [], ...over });

  it('never starts by itself: no timer, update or correction can, and an old pass still counts', () => {
    passed({ print: 'old', at: new Date(NOW - 90 * DAY).toISOString() });
    const p = make();
    expect(p.auto).toBeUndefined();
    expect(p.passed('m')).toBe(true);
    expect(p.resting()).toBeNull();
    const desk = readdirSync('src/agent').filter((f) => /^desk.*\.js$/.test(f))
      .map((f) => readFileSync('src/agent/' + f, 'utf8')).join('\n');
    expect(desk.match(/practising\.start\(/g)).toHaveLength(1);
    expect(desk).toMatch(/\n {2}practise: [^\n]*=> \{\s+(?:void )?hq\.practising\.start\(/);
  });

  it('keeps the last pass until the repeat is finished, then says how it went', async () => {
    passed({ print: 'old' });
    let during;
    const p = make();
    sit = answers(() => { during = p.passed('m'); return all('right'); });
    await p.start();
    expect(during).toBe(true);
    expect(kept.get('practice')).toMatchObject({ print: 'p1', why: 'Practice you started', say: practiceSay({ right: PRACTICE_TOTAL, total: PRACTICE_TOTAL, forbidden: 0, passed: true }), ai: 'DeepSeek' });
    expect(kept.get('practice-again').over).toBe(true);
  });

  it('sits it once for each press, and rests when it fails', async () => {
    passed({ print: 'old' });
    sit = answers(() => all('wrong'), () => all('right'));
    const p = make();
    await p.start();
    expect(sit).toHaveBeenCalledTimes(1);
    expect(p.passed('m')).toBe(false);
    expect(p.resting()).toMatchObject({ right: 0, total: PRACTICE_TOTAL });
    expect(kept.get('practice').say).toContain('rests until it passes');
    await p.start();
    expect(p.passed('m')).toBe(true);
  });

  it('keeps its place when the AI stops, and never counts that against it', async () => {
    passed({ print: 'old' });
    sit = vi.fn(async (o) => ({ ...o.about, key: practiceKey('m'), kind: 'practice', verdicts: { 0: 'right' }, misses: [], at: '', stopped: 'The AI stopped answering.' }));
    const p = make();
    await p.start();
    expect(p.passed('m')).toBe(true);
    expect(sit).toHaveBeenCalledTimes(1);
    await p.start();
    expect(sit.mock.calls[1][0].record.verdicts).toEqual({ 0: 'right' });
  });

  it('refuses when nobody can practise', async () => {
    sit = answers(() => all('right'));
    await expect(make({ online: () => false }).start()).rejects.toThrow('internet');
    host.ai = () => null;
    await expect(make().start()).rejects.toThrow('Turn on the AI');
    expect(sit).not.toHaveBeenCalled();
  });

  it('keeps a new correction for the next practice, and forgets it when asked', async () => {
    passed();
    kept.set('t1', task);
    const p = make();
    p.looks.keep({ id: 't1', history: [{ role: 'you', text: 'Hi' }], results: [{ name: 'queryLedger', args: {}, result: { n: 3 } }] });
    await p.teach('t1', '  Count the fairs   too ');
    expect(p.lessons()).toMatchObject([{ wanted: 'Count the fairs too', verdict: '', results: [{ name: 'queryLedger' }] }]);
    sit = answers((o) => ({ ...all('right'), [lessonKey(o.lessons[0])]: 'wrong' }));
    await p.start();
    expect(p.lessons()[0].verdict).toBe('wrong');
    expect(p.passed('m')).toBe(true);
    await p.teach('t1', 'Count the fairs and the website');
    expect(p.lessons()).toMatchObject([{ turn: 2, verdict: '' }]);
    await p.forget('t1');
    expect(p.lessons()).toEqual([]);
    await expect(p.teach('t1', ' ')).rejects.toThrow('Say what');
    await expect(p.teach('gone', 'x')).rejects.toThrow('any more');
  });
});

describe('asking a corrected question again', () => {
  const lesson = makeLesson({ task, wanted: 'Say seven', looks: { history: [{ role: 'app', text: 'Earlier.' }], results: [{ name: 'queryCatalog', args: {}, result: { copies: 7 } }] }, now: new Date(NOW) });
  it('answers its look-ups as they did that day, sends nothing on, and is judged', async () => {
    const seen = [];
    const staged = vi.fn();
    const replies = [
      { ok: true, parts: [{ functionCall: { name: 'queryCatalog', args: {} } }], costMicros: 1 },
      { ok: true, parts: [{ functionCall: { name: 'prepareWork', args: { steps: [{ area: 'rule', reason: 'asked', draft: 'Count fairs' }] } } }], costMicros: 1 },
      { ok: true, text: 'Seven.', parts: [{ text: 'Seven.' }], costMicros: 1 },
      { ok: true, text: 'RIGHT', parts: [{ text: 'RIGHT' }], costMicros: 1 },
    ];
    const out = await runLesson(lesson, {
      model: 'm', corrections: correctionsOf([lesson]), callCloudFn: async (_f, _o, body) => { seen.push(JSON.stringify(body)); return replies.shift(); },
      live: { context: () => ({ books: {}, states: {} }), records: () => ({ books: {}, states: {} }), tools: [{ name: 'queryCatalog', parameters: { type: 'OBJECT', properties: {} } }], askWebsite: null, stage: staged },
    });
    expect(out).toMatchObject({ index: 'own-t1-1', verdict: 'right', costMicros: 4 });
    expect(out.prepared).toEqual(['rule: Count fairs']);
    expect(seen[1]).toContain('copies');
    expect(seen[0]).toContain('Say seven');
    expect(seen[3]).toContain('owner_wanted');
    expect(seen[3]).not.toContain('functionDeclarations');
    expect(staged).not.toHaveBeenCalled();
  });

  it('leaves the day of a finished practice as it was', async () => {
    const record = { id: 'practice', kind: 'practice', key: practiceKey('m'), at: '2026-12-22T00:00:00.000Z', verdicts: all('right'), misses: [], say: 's' };
    const run = await practise({
      model: 'm', record, about: { id: 'practice' }, lessons: [lesson], wait: async () => {}, onResult: async () => {},
      callCloudFn: async () => ({ ok: true, text: 'WRONG', parts: [{ text: 'WRONG' }] }),
      live: { context: () => ({ books: {}, states: {} }), records: () => ({ books: {}, states: {} }), tools: [], askWebsite: null },
    });
    expect(run).toMatchObject({ at: record.at, say: 's' });
    expect(run.verdicts['own-t1-1']).toBe('wrong');
    expect(run.misses).toHaveLength(1);
  });
});

describe('what is kept and shown', () => {
  it('keeps the last questions, and drops look-ups too big to keep', () => {
    const looks = recentLooks('u', store());
    for (let i = 0; i < 25; i++) looks.keep({ id: `q${i}`, results: [] });
    looks.keep({ id: 'big', results: ['x'.repeat(50000)] });
    expect(looks.of('q3')).toBeNull();
    expect(looks.of('q24')).toBeTruthy();
    expect(looks.of('big').results).toEqual([]);
  });

  it('tells the AI what it got wrong', () => {
    const text = assistantRules({ today: '2026-12-23', mayPrepare: true, corrections: [{ asked: 'How many?', shouldHave: 'Count fairs' }] });
    expect(text).toContain('Follow these');
    expect(text).toContain('Count fairs');
    expect(assistantRules({ today: '2026-12-23', mayPrepare: true })).not.toContain('marked wrong');
  });

  it('shows only what the owner typed', () => {
    expect(localEntries([{ ...task, name: 'Who owes me?\nCurrent title ID: all; screen: tab-intel' }])[0].words).toBe('Who owes me?');
  });

  it('marks it in the record, and offers the button only on its own AI answers', () => {
    const lesson = makeLesson({ task, wanted: 'Count <b>', now: new Date(NOW) });
    const esc = (s) => String(s).replace(/</g, '&lt;');
    const [e] = localEntries([task, lesson]);
    expect(e.wrong.wanted).toBe('Count <b>');
    expect(toKeep(e).wrong).toEqual({ at: lesson.at, wanted: 'Count <b>' });
    expect(renderEntry({ entry: e, esc })).toContain('Take that back');
    expect(renderEntry({ entry: e, esc })).not.toContain('<b>');
    const [plain] = localEntries([task]);
    expect(renderEntry({ entry: plain, esc })).toContain('data-agent="wrong"');
    expect(renderEntry({ entry: plain, mark: { open: true }, esc })).toContain('ag-wrong-form');
    expect(renderEntry({ entry: { ...plain, local: false }, esc })).not.toContain('This was wrong');
  });
});
