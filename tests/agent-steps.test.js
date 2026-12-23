// The helper's small steps: what each card says and leaves out, what it does, and that a name never reaches the AI.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { AREAS, STEPS, STEP_KINDS } from '../src/agent/steps/index.js';

let STEP_DOES; let app; let intel; let rules; let rec; let look; let oc; let sent; let answer; let results;
const call = () => oc.ocNow_().projects.rivers;
const person = (id) => call().contributors.find((c) => c.id === id);
const who = (id) => `oc_person::rivers/${id}`;
const prepare = (tool, args, more = {}) => rules.prepareStep(tool, args, { ...rec.entriesContext(), ...more });
const stage = async (tool, args) => {
  const out = await prepare(tool, args);
  expect(out.error || '').toBe('');
  intel.stageAgentBatch(out.batch, crypto.randomUUID());
  return [...intel.INTEL_PROPOSALS.values()].at(-1);
};
const drawn = (b) => { const d = document.createElement('div'); d.innerHTML = intel.intelBatchHtml(b); return d; };
const press = async (b, card = drawn(b)) => { await intel.intelActions['intel.apply'](card.querySelector('[data-action="intel.apply"]')); await app.settle(); return drawn(b); };
const doIt = async (tool, args) => press(await stage(tool, args));
const refusal = async (tool, args, more) => (await prepare(tool, args, more)).error || '';
const find = (args) => look.lookUpRecords(args, rec.entriesContext());

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'night', title: 'Night Walks', author: 'Ada Quill', currency: 'CA$' })], overrides: { _fbReadBackendRoutes: async () => ({ mail: 'cloud', gmail: 'cloud' }) } });
  intel = await import('../src/features/intel.js');
  rules = await import('../src/agent/press-rules.js');
  look = await import('../src/agent/change-rules.js');
  rec = await import('../src/agent/record-entries.js');
  ({ STEP_DOES } = await import('../src/agent/steps/index-saves.js'));
  oc = await app.main.openCallScreen.get();
}, 30000);
beforeEach(async () => {
  intel.INTEL_PROPOSALS.clear();
  (await import('../src/lib/cloud-api.js')).setRoutesCacheForTest({ mail: 'cloud', gmail: 'cloud' });
  sent = []; results = []; answer = async () => ({ success: true, threadId: 't-new' });
  window.fetch = async (_url, req) => { const body = req?.body ? JSON.parse(req.body) : {}; sent.push(body); const out = await answer(body, _url); return { ok: true, json: async () => out, text: async () => '' }; };
  window._fbCallCloud = async (fn, req) => { sent.push({ fn, op: req.op, ...req.payload }); return answer(req.payload); };
  window.shopAgent = { ready: () => true, changed: () => {}, claim: async () => true, result: async (b, status) => { results.push({ status, items: b.items }); } };
  localStorage.removeItem('lm-oc-last-deadline');
  const data = oc.ocNow_();
  data.projects = {
    rivers: {
      id: 'rivers', title: 'Rivers', createdAt: '2026-11-01', inbox: [], outbox: [], inboxDismissed: {}, outboxDismissed: {},
      contributors: [
        { id: 'c1', name: 'Mira Vale', email: 'mira@example.com', photos: ['river.jpg'], photo: 'river.jpg', createdAt: '2026-11-02' },
        { id: 'c2', name: 'Tomas Reed', email: 'tomas@example.com', photos: ['bank.jpg'], photo: 'bank.jpg', selectionSent: true, createdAt: '2026-11-03' },
        { id: 'c3', name: 'No Mail', email: '', photos: [], createdAt: '2026-11-04' },
      ],
    },
  };
  data.activeProjectId = 'rivers';
});
afterEach(() => { delete window.shopAgent; vi.restoreAllMocks(); });

describe('every step', () => {
  it('has one name, a way to do it, and is told to the AI', () => {
    expect(new Set([...STEPS, ...rules.JOBS]).size).toBe(STEPS.length + rules.JOBS.length);
    expect(STEPS.filter((s) => !STEP_DOES[s])).toEqual([]);
    for (const a of AREAS) for (const s of Object.keys(a.steps)) expect(a.tool.description, s).toContain(s);
    expect(Object.keys(STEP_KINDS).filter((k) => !look.lookUpTool.description.includes(k))).toEqual([]);
  });
  it('that can’t be undone is never prepared from what the owner was sent', async () => {
    expect(await refusal('openCallStep', { do: 'delete_call', id: 'oc_call::rivers' }, { given: true })).toContain('own words');
    expect((await prepare('openCallStep', { do: 'add_people', people: [{ name: 'New', email: 'new@example.com' }] }, { given: true })).ok).toBe(true);
  });
});

describe('Open Call', () => {
  it('finds a person by name, and never tells the AI the name', async () => {
    const out = find({ kind: 'oc_person', find: 'mira' });
    expect(out.records.map((r) => r.id)).toEqual([who('c1')]);
    expect(JSON.stringify(out)).not.toMatch(/Mira|example\.com|river\.jpg/);
    const card = await prepare('openCallStep', { do: 'remove_people', ids: [who('c1')] });
    expect(JSON.stringify(card)).not.toContain('Mira');
    expect(JSON.stringify(card.batch.items.map(({ press: _p, ...i }) => i))).not.toContain('Mira');
    expect(card.batch.plan.button).toBe('Remove Mira Vale');
  });
  it('sends the selection email to whoever is due it, leaves out who can’t have it, and ticks the stage', async () => {
    const b = await stage('openCallStep', { do: 'email_people', email: 'selected', ids: [who('c1'), who('c3')] });
    const card = drawn(b);
    expect(card.querySelector('[data-action="intel.apply"]').textContent).toBe('Send the selection email to Mira Vale');
    expect(card.textContent).toContain('No Mail (no email address)');
    expect(card.textContent).toContain('no Undo');
    sent = [];
    const after = await press(b, card);
    expect(after.querySelector('.ag-tag').textContent).toBe('Done');
    expect(sent.filter((x) => x.to)).toHaveLength(1);
    expect(sent.find((x) => x.to).to).toBe('mira@example.com');
    expect(person('c1').selectionSent).toBe(true);
    expect(person('c1').gmailThreadId).toBe('t-new');
    expect(JSON.stringify(results.map((r) => r.items.map(({ press: _p, ...i }) => i)))).not.toContain('Mira');
  });
  it('does nothing when somebody’s address changed after the card was drawn', async () => {
    const b = await stage('openCallStep', { do: 'email_people', email: 'selected', ids: [who('c1')] });
    const card = drawn(b);
    person('c1').email = 'other@example.com';
    sent = [];
    expect((await press(b, card)).textContent).toContain('changed since it was drawn');
    expect(sent.filter((x) => x.to)).toEqual([]);
  });
  it('marks a stage, gets the next email ready and sends what waits', async () => {
    await doIt('openCallStep', { do: 'mark_stage', ids: [who('c2')], stage: 'credit_name' });
    expect(person('c2').creditReceived).toBe(true);
    expect(call().outbox).toHaveLength(1);
    expect(find({ kind: 'oc_email' }).records[0].email).toBe('the request for files');
    call().templates.cmykSent = { subject: 'Files for {{project}}', body: 'By {{date}}' };
    expect(await refusal('openCallStep', { do: 'send_ready_emails' })).toMatch(/^None can go: Tomas Reed, the email needs/);
    call().templates.cmykSent.body = 'Hi {{name}}';
    sent = [];
    await doIt('openCallStep', { do: 'send_ready_emails' });
    expect(sent.find((x) => x.to)).toMatchObject({ to: 'tomas@example.com', subject: 'Files for Rivers' });
    expect(call().outbox).toEqual([]);
    expect(person('c2').cmykSent).toBe(true);
  });
  it('approves and leaves out what the emails say', async () => {
    call().inbox = [{ id: 'p1', contributorId: 'c2', type: 'creditReceived', creditName: 'T. Reed', detectedAt: '2026-12-01T00:00:00Z' }, { id: 'p2', contributorId: 'c2', type: 'filesReceived', detectedAt: '2026-12-01T00:00:00Z' }];
    await doIt('openCallStep', { do: 'approve_answers', ids: ['oc_answer::rivers/p1'] });
    expect(person('c2')).toMatchObject({ creditReceived: true, creditName: 'T. Reed' });
    await doIt('openCallStep', { do: 'dismiss_answers', ids: ['oc_answer::rivers/p2'] });
    expect(call().inbox).toEqual([]);
    expect(person('c2').filesReceived).toBeFalsy();
    expect(Object.keys(call().inboxDismissed)).toHaveLength(1);
  });
  it('adds, changes and takes out people, each once', async () => {
    await doIt('openCallStep', { do: 'add_people', people: [{ name: 'Ines Park', email: 'ines@example.com', photos: ['dam.jpg'] }, { name: 'Mira again', email: 'MIRA@example.com' }] });
    expect(call().contributors.map((c) => c.name)).toEqual(['Mira Vale', 'Tomas Reed', 'No Mail', 'Ines Park']);
    await doIt('openCallStep', { do: 'change_person', id: who('c1'), creditName: 'M. Vale', addPhotos: ['mist.jpg'], removePhotos: ['RIVER.jpg'] });
    expect(person('c1')).toMatchObject({ creditName: 'M. Vale', photos: ['mist.jpg'], photo: 'mist.jpg', name: 'Mira Vale' });
    await doIt('openCallStep', { do: 'remove_people', ids: [who('c1'), who('c3')] });
    expect(call().contributors.map((c) => c.id.length > 0 && c.name)).toEqual(['Tomas Reed', 'Ines Park']);
  });
  it('starts, renames and deletes an open call', async () => {
    await doIt('openCallStep', { do: 'new_call', title: 'Harbours' });
    const made = Object.values(oc.ocNow_().projects).find((p) => p.title === 'Harbours');
    expect(oc.ocNow_().activeProjectId).toBe(made.id);
    await doIt('openCallStep', { do: 'rename_call', id: `oc_call::${made.id}`, title: 'Ports' });
    expect(made.title).toBe('Ports');
    const card = drawn(await stage('openCallStep', { do: 'delete_call', id: 'oc_call::rivers' }));
    expect(card.textContent).toContain('3 people');
    await doIt('openCallStep', { do: 'delete_call', id: 'oc_call::rivers' });
    expect(Object.keys(oc.ocNow_().projects)).toEqual([made.id]);
  });
  it('looks for answers and only brings them to be approved', async () => {
    answer = async () => ({ updates: [{ email: 'tomas@example.com', creditReceived: true, creditName: 'Tom R' }] });
    const after = await doIt('openCallStep', { do: 'look_for_replies' });
    expect(after.textContent).toContain('1 new answer found');
    expect(call().inbox).toHaveLength(1);
    expect(person('c2').creditReceived).toBeFalsy();
  });
  it('changes the words of an email, with what the owner typed', async () => {
    const b = await stage('openCallStep', { do: 'change_email_words', email: 'selected', subject: 'You are in', words: 'Hi {{name}},\n\nyou are in.' });
    const card = drawn(b);
    const box = card.querySelector('textarea');
    box.value = 'Hello {{name}}, welcome.';
    intel.intelActions['intel.words'](box);
    await press(b, card);
    expect(call().templates.selectionSent.subject).toBe('You are in');
    expect(call().templates.selectionSent.body).toContain('Hello {{name}}, welcome.');
  });
  it('writes to one person in the conversation they have', async () => {
    person('c1').gmailThreadId = 't1';
    sent = [];
    await doIt('openCallStep', { do: 'write_to_person', id: who('c1'), words: 'Lovely work.\nThank you.' });
    expect(sent.find((x) => x.to)).toMatchObject({ to: 'mira@example.com', subject: 'Re: Rivers', threadId: 't1' });
  });
});

describe('readers', () => {
  let customers;
  const reader = (find) => look.lookUpRecords({ kind: 'reader', find }, rec.entriesContext()).records[0].id;
  beforeEach(async () => {
    customers = await import('../src/features/customers.js');
    window._fbSaveSettings = async () => true;
    window._fbLoadSettings = async () => null;
    customers._setMailingList({ subs: { 'ann@example.com': { email: 'ann@example.com', name: 'Ann Lee', added: '2026-01-01' } }, autoAdd: false, removed: {} });
    customers._setCustomerSuppress(new Set(['gone@example.com']));
    await app.resetBook('night', { hist: [{ num: 'A1', qty: 2, price: 30, date: '2026-12-01', chan: 'Direct', customer: 'Bo Tan', shipName: 'Bo Tan', shipEmail: 'bo@example.com' }], ledger: [], stores: [], invoices: [], artistPayouts: [], expenses: [] });
  });
  it('are found by name, and only what they bought is told', () => {
    const out = find({ kind: 'reader', find: 'bo tan' });
    expect(out.records).toHaveLength(1);
    expect(out.records[0]).toMatchObject({ orders: 1, copies: 2, books: ['Night Walks'], mailingList: 'not on it' });
    expect(JSON.stringify(out)).not.toMatch(/Bo Tan|example/);
  });
  it('join and leave the list, never when they unsubscribed', async () => {
    const card = drawn(await stage('readerStep', { do: 'add_readers', people: [{ name: 'New', email: 'new@example.com' }, { name: 'Gone', email: 'gone@example.com' }] }));
    expect(card.textContent).toContain('1 reader who unsubscribed');
    await doIt('readerStep', { do: 'add_readers', people: [{ name: 'New', email: 'new@example.com' }, { name: 'Gone', email: 'gone@example.com' }] });
    await doIt('readerStep', { do: 'add_readers', everyoneWhoBought: true });
    expect(customers.mailingSubsArray().map((s) => s.email).sort()).toEqual(['ann@example.com', 'bo@example.com', 'new@example.com']);
    await doIt('readerStep', { do: 'take_off_list', ids: [reader('ann')] });
    expect(customers.mailingListHas('ann@example.com')).toBe(false);
  });
  it('are unsubscribed and signed up again', async () => {
    const id = reader('ann');
    await doIt('readerStep', { do: 'unsubscribe_reader', ids: [id] });
    expect(customers._isCustomerSuppressed('ann@example.com')).toBe(true);
    expect(await refusal('readerStep', { do: 'unsubscribe_reader', ids: [id] })).toBe('They are unsubscribed already.');
    await doIt('readerStep', { do: 'subscribe_again', ids: [id] });
    expect(customers._isCustomerSuppressed('ann@example.com')).toBe(false);
  });
  it('join by themselves, and a newsletter is kept for later', async () => {
    await doIt('readerStep', { do: 'new_buyers_join' });
    expect(customers.MAILING_LIST.autoAdd).toBe(true);
    expect(customers.mailingListHas('bo@example.com')).toBe(true);
    await doIt('readerStep', { do: 'save_newsletter', subject: 'Spring', words: 'Soon.' });
    const kept = customers.campaignsNow().find((c) => c.subject === 'Spring');
    expect(kept).toMatchObject({ body: 'Soon.', status: 'draft', segment: 'all-curated' });
    await doIt('readerStep', { do: 'save_newsletter', id: `newsletter::${kept.id}`, group: 'repeat_buyers' });
    expect(customers.campaignsNow().filter((c) => c.subject === 'Spring')).toMatchObject([{ segment: 'repeat', body: 'Soon.' }]);
  });
});
