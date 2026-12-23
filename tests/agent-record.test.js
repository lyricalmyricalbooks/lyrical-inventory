// @vitest-environment jsdom
// The assistant's record, note and rules: one for both apps, kept with the website's Assistant.
import { describe, expect, it, vi } from 'vitest';
import { changeDid, editRows, entryTag, entryTitle, localEntries, mergeRecord, toKeep, websiteEntries } from '../src/agent/record.js';
import { sharedDesk } from '../src/agent/shared-desk.js';
import { noteRows, renderNote, renderRules, renderYes } from '../src/agent/views/note-view.js';
import { renderOpenJobs } from '../src/agent/views/jobs-view.js';
import { renderEntry, renderRecordList } from '../src/agent/views/record-view.js';
import { costWords, goalLine, noteLine, ruleLine, sayHtml, stepDay, whenText } from '../src/agent/words.js';
import { assistantRules } from '../src/agent/rules.js';
import { escapeHtml as esc } from '../src/lib/html.js';

const at = (h) => new Date(2026, 11, 23, h).getTime();
const NOW = new Date(2026, 11, 23, 11);
const price = { record: 'Harbour', fieldName: 'listPrice', fieldLabel: 'price', beforeText: 'CA$24', afterText: 'CA$26', restore: [['x']] };
const task = { id: 't1', kind: 'task', name: 'Raise Harbour to 26', status: 'Answered', summary: 'It is ready.', askedAt: at(9), steps: ['queryCatalog', 'proposeEdits'], batches: ['b1'], ai: 'DeepSeek', costMicros: 21000 };
const batch = { id: 'batch-b1', kind: 'proposal', agentId: 'b1', name: 'New price for Harbour', status: 'open', items: [price] };
const receipt = { id: 'execution-b1', kind: 'receipt', items: [price], doneAt: at(10), updated: at(10) };

describe("this app's part of the record", () => {
  it('follows one question from the words to the Undo', () => {
    const [waiting] = localEntries([task, batch]);
    expect(waiting).toMatchObject({ key: 't1', words: 'Raise Harbour to 26', looked: ['books and stock'], ai: 'DeepSeek' });
    expect(waiting.did).toHaveLength(1);
    expect(entryTag(waiting)[0]).toBe('Needs your yes');
    const [done] = localEntries([task, { ...batch, status: 'applied' }, receipt]);
    expect(done.did[0]).toMatchObject({ status: 'done', undo: { action: 'undo-edits', key: 'execution-b1' } });
    const [undone] = localEntries([task, batch, { ...receipt, undoneAt: at(11) }]);
    expect(undone.did[0]).toMatchObject({ status: 'undone', undo: null });
    expect(entryTitle(done)).toBe('New price for Harbour');
  });

  it('never keeps contact details, only that they changed', () => {
    const rows = editRows([{ record: 'Corner Books', fieldName: 'contact', fieldLabel: 'contact', beforeText: 'a@example.com', afterText: 'b@example.com' }]);
    expect(rows).toEqual([{ label: 'Corner Books, contact', from: '', to: 'Changed' }]);
    const [e] = localEntries([task, { ...batch, items: [{ ...price, fieldName: 'contact', fieldLabel: 'contact', afterText: 'b@example.com' }] }]);
    expect(JSON.stringify(toKeep(e))).not.toContain('@');
  });

  it('leaves out a question that is still being answered', () => {
    expect(localEntries([{ ...task, status: 'Investigating' }])).toEqual([]);
  });

  it('keeps bulk edits and logged sales, which nobody asked in a question', () => {
    const found = localEntries([
      { ...batch, createdAt: at(8) },
      { id: 'log-1', kind: 'quicklog', said: 'sold 2 at the fair', lines: ['Sale · Harbour · 2 copies · CA$24 each'], createdAt: at(9) },
    ]);
    expect(found.map((e) => e.words)).toEqual(['sold 2 at the fair', 'New price for Harbour']);
    expect(found[0].did[0].undo).toEqual({ action: 'undo-log', key: 'log-1' });
  });
});

describe('both halves together', () => {
  const change = { id: 'c1', summary: 'Sale on Fog Zine', status: 'proposed', changes: [{ product: 'Fog Zine', label: 'Sale price', field: 'salePrice', from: null, to: 12 }] };
  const remote = websiteEntries({
    entries: [
      { id: 'w1', kind: 'question', from: 'website', at: new Date(at(10)).toISOString(), words: 'Put Fog Zine on sale', say: '', changeIds: ['c1'] },
      { id: 'inv-t1', kind: 'question', from: 'inventory', at: new Date(at(9)).toISOString(), words: 'Raise Harbour to 26', say: '', did: [], wrong: null },
    ],
    changes: [change],
  });

  it('shows an entry both apps hold once, and keeps the Undo this app can do', () => {
    const list = mergeRecord(localEntries([task, batch, receipt]), remote);
    expect(list.map((e) => e.key)).toEqual(['w1', 't1']);
    expect(list[1].did[0].undo).toBeTruthy();
    expect(list[0].did[0]).toMatchObject({ onWebsite: true, status: 'waiting', rows: [{ label: 'Fog Zine, Sale price', from: 'None', to: '$12' }] });
  });

  it('holds back older ones of its own while the website has more to show', () => {
    const old = localEntries([{ ...task, id: 't0', askedAt: at(1) }]);
    expect(mergeRecord(old, remote, { more: true }).map((e) => e.key)).not.toContain('t0');
    expect(mergeRecord(old, remote).map((e) => e.key)).toContain('t0');
  });

  it('finds by words and by kind', () => {
    const mine = localEntries([task, batch]);
    expect(mergeRecord(mine, [], { words: 'harbour' })).toHaveLength(1);
    expect(mergeRecord(mine, [], { words: 'fog' })).toHaveLength(0);
    expect(mergeRecord(mine, [], { kind: 'practice' })).toHaveLength(0);
  });

  it('says how a request to the other app ended', () => {
    const asked = changeDid({ id: 'c2', summary: 'Asked inventory', action: 'inventory.request', status: 'done', answer: 'no', changes: [] });
    expect(asked).toMatchObject({ status: 'no', tag: 'You said no here', onWebsite: false });
  });

  it('escapes what it draws', () => {
    const [e] = localEntries([{ ...task, name: '<img src=x>', summary: '**Yes** <b>', batches: [] }]);
    const html = renderEntry({ entry: e, now: NOW, esc }) + renderRecordList({ entries: [e], open: '', now: NOW, esc });
    expect(html).not.toMatch(/<img|<b>/);
    expect(html).toContain('<strong>Yes</strong>');
    expect(html).toContain('DeepSeek, 2 cents.');
  });
});

describe('what is read from the website', () => {
  const memory = () => {
    const kept = new Map();
    return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  };
  const answer = { note: { at: NOW.toISOString(), items: [], used: [] }, rules: [{ id: 'r1', at: NOW.toISOString(), text: 'Reorder under 10' }] };
  const make = (ask, over = {}) => sharedDesk('u1', { ask, storage: memory(), now: () => NOW.getTime(), online: () => true, ...over });

  it('reads once, then keeps the copy for a while', async () => {
    const ask = vi.fn(async () => answer);
    const desk = make(ask);
    expect(await desk.load()).toBe(true);
    expect(await desk.load()).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(desk.today()).toBe(answer.note);
    expect(desk.state.rules).toHaveLength(1);
  });

  it('shows the kept copy with no connection, and says why nothing can be saved', async () => {
    const storage = memory();
    await make(async () => answer, { storage }).load();
    const later = make(vi.fn(), { storage, online: () => false });
    expect(later.today()).toEqual(answer.note);
    await expect(later.addRule('x')).rejects.toThrow('Connect to the internet');
    await expect(later.record()).rejects.toThrow("You're offline");
  });

  it("never shows yesterday's note as today's", async () => {
    const desk = make(async () => ({ ...answer, note: { ...answer.note, at: new Date(2026, 11, 22, 9).toISOString() } }));
    await desk.load();
    expect(desk.today()).toBeNull();
  });

  it('tells a switched-off Assistant from a failed read, and never talks of Claude', async () => {
    const off = make(async () => { throw Object.assign(Error('off'), { off: true }); });
    await off.load();
    expect(off.state).toMatchObject({ off: true, problem: '' });
    const out = make(async () => { throw Object.assign(Error('sign in again to use Claude'), { status: 401, __alreadyFriendly: true }); });
    await out.load();
    expect(out.state).toMatchObject({ off: false, problem: 'Sign in again to reach the website.' });
  });

  it('tells the website about an entry once, and again only when it changed', async () => {
    const ask = vi.fn(async () => ({ id: 'x' }));
    const desk = make(ask);
    expect(await desk.tell(localEntries([task, batch]))).toBe(1);
    expect(await desk.tell(localEntries([task, batch]))).toBe(0);
    expect(await desk.tell(localEntries([task, batch, receipt]))).toBe(1);
    expect(ask.mock.calls.at(-1)[0]).toMatchObject({ op: 'website', keep: { key: 't1', did: [{ status: 'done' }] } });
  });

  it('stops at the first failure and tries again later', async () => {
    const ask = vi.fn(async () => { throw Error('down'); });
    const desk = make(ask);
    await desk.tell(localEntries([task, batch, { ...task, id: 't2', batches: [] }]));
    expect(ask).toHaveBeenCalledOnce();
    ask.mockImplementation(async () => ({ id: 'x' }));
    expect(await desk.tell(localEntries([task, batch, { ...task, id: 't2', batches: [] }]))).toBe(2);
  });
});

describe('the note and the rules on screen', () => {
  const owed = (n) => ({ action: 'chase', key: `i${n}`, title: `Shop ${n} owes CA$10`, detail: '', label: 'Remind' });
  const note = { items: [
    { id: 'orders', title: '3 paid orders to send', sub: 'The oldest is from Saturday', action: { label: 'See them', tab: 'orders' } },
    { id: 'owed-0', title: 'Shop 1 owes $10', sub: '', action: { label: 'Draft a reminder', app: false, ask: 'x' } },
    { id: 'inventory', title: 'Here', sub: '', action: { label: 'Open', app: true } },
    { id: 'messages', title: '2 messages are waiting', sub: '', action: { label: 'Read them', tab: 'messages' } },
  ] };

  it('puts both apps in one list, without saying a thing twice', () => {
    const rows = noteRows({ note, shop: [owed(1), owed(2), owed(3), { key: 'orders-1', title: 'Orders to send', group: 'website' }], websiteAdmin: 'https://shop.example/admin' });
    expect(rows.map((r) => r.title)).toEqual([
      '3 paid orders to send', 'Shop 1 owes CA$10', 'Shop 2 owes CA$10', '2 messages are waiting', 'Shop 3 owes CA$10',
    ]);
    expect(rows[0].href).toBe('https://shop.example/admin#orders');
  });

  it('shows six, and a way to the rest', () => {
    const html = renderNote({ rows: Array.from({ length: 9 }, (_, i) => owed(i)), ready: true, both: false, now: NOW, esc });
    expect(html.match(/<li>/g)).toHaveLength(6);
    expect(html).toContain('See your whole to-do list');
    expect(html).toContain('6 things to start with, of 9.');
    expect(html).toContain('Good morning, Julian');
  });

  it('counts what waits for a yes and offers the rest in Approvals', () => {
    const html = renderYes({ rows: Array.from({ length: 4 }, (_, i) => ({ action: 'page', key: 'approvals', title: `Change ${i}` })), esc });
    expect(html).toContain('4 waiting');
    expect(html).toContain('See them all');
    expect(renderYes({ rows: [], esc })).toBe('');
  });

  it('offers to put a removed rule back, and nothing to press while the Assistant is off', () => {
    expect(renderRules({ rules: [], gone: { text: 'x' }, now: NOW, esc })).toContain('Put it back');
    expect(renderRules({ rules: [], off: true, now: NOW, esc })).not.toContain('<button');
  });

  it('gives the rules to the AI, above the limits', () => {
    const text = assistantRules({ today: '2026-12-23', rules: ['Reorder under 10'] });
    expect(text.indexOf('- Reorder under 10')).toBeGreaterThan(0);
    expect(text.indexOf('- Reorder under 10')).toBeLessThan(text.indexOf('You cannot refund'));
    expect(assistantRules({ today: '2026-12-23' })).not.toContain('standing rules');
  });
});

describe('open jobs and what looks wrong', () => {
  const job = { id: 'g1', title: 'Montreal fair', status: 'open', steps: [{ id: 's1', title: 'Pack the books', by: '2026-12-26', done: false }, { id: 's2', title: 'Count them back in', by: '2027-01-04', done: false }] };
  const items = [
    { id: 'goal-g1', title: 'Pack the books', sub: 'Montreal fair', action: { label: 'Open', app: true } },
    { id: 'trouble-0', title: 'Fog Zine sells below cost', sub: '', hush: 'cost|fog|3', action: { label: 'Open', app: true } },
  ];
  const kept = new Map();
  const desk = (ask) => sharedDesk('u2', { ask, storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, now: () => NOW.getTime(), online: () => true });

  it('ticks a step of this app here, and opens the book something is wrong with', () => {
    const rows = noteRows({ note: { items }, goals: [job] });
    expect(rows[0]).toMatchObject({ action: 'goal-tick', label: 'Mark done', key: JSON.stringify({ id: 'g1', step: 's1', done: true }) });
    expect(rows[1]).toMatchObject({ action: 'book', key: 'fog', hush: JSON.stringify({ key: 'cost|fog|3', title: 'Fog Zine sells below cost' }) });
    expect(renderNote({ rows, ready: true, both: true, now: NOW, esc })).toContain('Stop mentioning: Fog Zine sells below cost');
  });

  it('keeps a stopped job in sight, so a slip can be put right', async () => {
    const ask = vi.fn(async (p) => (p.note ? { note: { at: NOW.toISOString(), items, used: [] }, rules: [], goals: ask.stopped ? [] : [job] } : { goals: [{ ...job, status: 'stopped' }] }));
    const d = desk(ask);
    await d.load({ force: true });
    await d.goal({ id: 'g1', stop: true });
    ask.stopped = true;
    await d.load({ force: true });
    expect(d.state.goals).toEqual([{ ...job, status: 'stopped' }]);
    expect(renderOpenJobs({ goals: d.state.goals, open: 'g1', now: NOW, esc })).toContain('Open it again');
  });

  it('takes a hushed line off the list, and says plainly when that did not work', async () => {
    const ask = vi.fn(async (p) => (p.note ? { note: { at: NOW.toISOString(), items, used: [] }, rules: [], goals: [job] } : { hushed: [p.hush] }));
    const d = desk(ask);
    await d.load({ force: true });
    await d.hush({ key: 'cost|fog|3', title: 'Fog Zine' }, true);
    expect(d.today().items.map((i) => i.id)).toEqual(['goal-g1']);
    ask.mockImplementation(async () => { throw Error('ECONNRESET'); });
    await expect(d.hush({ key: 'cost|fog|3', title: 'Fog Zine' }, false)).rejects.toThrow('could not be reached');
  });

  it('says what comes next and how late it is', () => {
    expect(goalLine(job, NOW)).toBe('Next: pack the books, by 26 December. 0\u00a0of\u00a02\u00a0done');
    expect(stepDay('2026-12-22', NOW)).toEqual({ text: '1 day late', late: true });
    expect(renderOpenJobs({ goals: [job], open: 'g1', now: NOW, esc })).toContain('role="checkbox"');
  });
});

describe('the words', () => {
  it('reads times, costs and rules the way a person would', () => {
    expect(noteLine(1, { both: false, now: NOW })).toBe('Wednesday 23 December. 1 thing for today.');
    expect(whenText(new Date(2026, 11, 22, 16, 10).toISOString(), NOW)).toBe('Yesterday, 4:10 pm');
    expect([0, 4000, 10000, 60000, 1200000].map(costWords)).toEqual(['no cost', 'less than 1 cent', '1 cent', '6 cents', '$1.20']);
    expect(ruleLine({ id: 'r', at: new Date(2026, 11, 18).toISOString() }, [], NOW)).toBe('Told on 18 December');
    expect(sayHtml('Two books:\n- One\n- Two\nThat is all.', esc)).toBe('<p>Two books:</p><ul><li>One</li><li>Two</li></ul><p>That is all.</p>');
  });
});
