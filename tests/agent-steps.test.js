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

describe('shipping', () => {
  let ship; let tax;
  const id = (kind, words) => find({ kind, find: words }).records[0].id;
  const order = (num) => app.main.states.night.hist.find((h) => h.num === num);
  const cost = (n) => tax.businessExpenses.find((e) => e.id === n);
  beforeEach(async () => {
    ship = await import('../src/features/shipping.js');
    tax = app.main.TAX_CENTER;
    window._fbSaveSettings = async () => true;
    window._fbSaveCatalog = async () => true;
    await app.resetBook('night', {
      hist: [
        { num: '#AAAA-1', qty: 1, price: 40, date: '2026-12-01', chan: 'Website', shipName: 'Bo Tan', shipEmail: 'bo@example.com', shipAddr1: '1 Elm St', shipCity: 'Toronto', shipProvince: 'ON', shipPostal: 'M5V 1A1', shipCountry: 'Canada', shippingPaid: 16 },
        { num: '#BBBB-2', qty: 2, price: 40, date: '2026-12-02', chan: 'Website', shipName: 'Cy Orr', shipAddr1: '2 Oak St', shipCity: 'Boston', shipProvince: 'MA', shipPostal: '02110', shipCountry: 'United States' },
      ], ledger: [], stores: [], invoices: [], artistPayouts: [], expenses: [],
    });
    tax.businessExpenses = [
      { id: 'p1', date: '2026-12-02', cat: 'Shipping & Postage', desc: 'Canada Post — Bo Tan', amount: 14.5, currency: 'CAD' },
      { id: 'p2', date: '2026-12-03', cat: 'Shipping & Postage', desc: 'Canada Post postage', amount: 22, currency: 'CAD', recipientName: 'Dee Fox', recipientCity: 'Halifax', ref: 'shippo:abc123' },
    ];
    tax.settings = { ...tax.settings, shipQueueHidden: {}, shippoKey: 'shippo_test_x' };
  });
  it('shows an order by its number, and never who it went to', () => {
    const out = find({ kind: 'parcel', find: 'bo tan' });
    expect(out.records).toHaveLength(1);
    expect(out.records[0]).toMatchObject({ order: '#AAAA-1', shipped: false, postage: 'not known', customerPaidForShipping: 16, address: 'not checked' });
    expect(JSON.stringify([out, find({ kind: 'postage' })])).not.toMatch(/Bo|Tan|Elm|example|Dee|Fox/);
    expect(find({ kind: 'postage', find: 'canada' }).records.length + find({ kind: 'postage', find: 'dee fox' }).records.length).toBeGreaterThan(0);
  });
  it('marks orders shipped, picked up, left out and off the list, and back', async () => {
    const ids = [id('parcel', 'AAAA'), id('parcel', 'BBBB')];
    for (const [step, is] of [['mark_shipped', (h) => !!h.shipped], ['local_pickup', (h) => !!h.localPickup], ['leave_out_of_figures', (h) => !!h.excludeFromShipping], ['take_off_ready_list', (h) => h.num in tax.settings.shipQueueHidden]]) {
      await doIt('shippingStep', { do: step, ids });
      expect(['#AAAA-1', '#BBBB-2'].map((n) => is(order(n))), step).toEqual([true, true]);
      expect(await refusal('shippingStep', { do: step, ids }), step).not.toBe('');
      await doIt('shippingStep', { do: step, ids: [ids[0]], on: false });
      expect(['#AAAA-1', '#BBBB-2'].map((n) => is(order(n))), step).toEqual([false, true]);
    }
  });
  it('sets and clears what the postage cost and what the customer paid', async () => {
    const one = id('parcel', 'AAAA');
    await doIt('shippingStep', { do: 'postage_cost', id: one, amount: 12.4 });
    await doIt('shippingStep', { do: 'customer_paid_shipping', id: one, amount: 20 });
    expect(order('#AAAA-1')).toMatchObject({ postagePaid: 12.4, manualPostagePaid: true, shippingPaid: 20, manualShippingPaid: true });
    await doIt('shippingStep', { do: 'postage_cost', id: one, clear: true });
    expect(order('#AAAA-1').postagePaid).toBeUndefined();
    expect(await refusal('shippingStep', { do: 'postage_cost', id: one, amount: -3 })).toBe('How much was it?');
  });
  it('corrects an address only as it was checked', async () => {
    const h = order('#AAAA-1');
    const { addressSignature } = await import('../src/lib/address-verification.js');
    expect(await refusal('shippingStep', { do: 'correct_address', id: id('parcel', 'AAAA') })).toBe('Check the address first.');
    h.addrVerify = { signature: addressSignature(ship.ledgerOrderAddress(h)), status: 'partially_valid', corrections: [{ field: 'street1', label: 'Street', from: '1 Elm St', to: '1 Elm Street' }], reasons: [] };
    const b = await stage('shippingStep', { do: 'correct_address', id: id('parcel', 'AAAA') });
    expect(drawn(b).textContent).toContain('1 Elm Street');
    await press(b);
    expect(h.shipAddr1).toBe('1 Elm Street');
  });
  it('keeps a book’s shipping prices and parcel size', async () => {
    await doIt('shippingStep', { do: 'shipping_prices', bookId: 'night', region: 'US', first: 28, each: 9 });
    expect(app.main.states.night.shippingRates.US).toEqual({ base: 28, addon: 9 });
    expect(app.main.states.night.shippingRates.CA).toEqual({ base: 20, addon: 10 });
    await doIt('shippingStep', { do: 'parcel_size', bookId: 'night', weight: 820, weightIn: 'g' });
    expect(app.main.BOOKS.night).toMatchObject({ shipWeight: 820, shipWeightUnit: 'g', shipLength: 25, shipDimUnit: 'cm' });
  });
  it('ties postage to its order, by hand and by name, and takes it off', async () => {
    await doIt('shippingStep', { do: 'match_postage' });
    expect(cost('p1')).toMatchObject({ shippingOrderNumber: '#AAAA-1', shippingMatchStatus: 'matched' });
    const p2 = id('postage', 'dee fox');
    expect(await refusal('shippingStep', { do: 'link_postage', id: p2, order: '#ZZZZ-9' })).toContain('Which order');
    await doIt('shippingStep', { do: 'link_postage', id: p2, order: '#BBBB-2' });
    expect(cost('p2').shippingOrderNumber).toBe('#BBBB-2');
    await doIt('shippingStep', { do: 'postage_tracking', id: p2, tracking: '1234 5678 9012 3456' });
    expect(order('#BBBB-2').trackingNumber).toBe('1234567890123456');
    await doIt('shippingStep', { do: 'unlink_postage', id: p2 });
    expect(cost('p2').shippingMatchStatus).toBe('unmatched');
    await doIt('shippingStep', { do: 'set_postage_aside', id: p2 });
    expect(cost('p2').shippingMatchStatus).toBe('dismissed');
  });
  it('writes down an order the app never saw, once', async () => {
    const before = app.main.states.night.stock;
    const p2 = id('postage', 'dee fox');
    const card = await doIt('shippingStep', { do: 'add_missing_order', id: p2, bookId: 'night', copies: 2, price: 40, order: 'DDDD-4' });
    expect(card.textContent).toContain('Done');
    expect(order('#DDDD-4')).toMatchObject({ qty: 2, price: 40, shipName: 'Dee Fox' });
    expect(app.main.states.night.stock).toBe(before - 2);
    expect(cost('p2').shippingOrderNumber).toBe('#DDDD-4');
    expect(await refusal('shippingStep', { do: 'add_missing_order', id: p2, bookId: 'night', price: 40, order: 'DDDD-4' })).toContain('already in your ledger');
  });
  it('says what is not connected', async () => {
    expect(await refusal('shippingStep', { do: 'canada_post_prices', id: id('parcel', 'AAAA') })).toContain('not connected');
    expect(await refusal('shippingStep', { do: 'fetch_postage', company: 'chitchats' })).toContain('not connected');
    tax.settings.shippoKey = '';
    expect(await refusal('shippingStep', { do: 'check_addresses', ids: [id('parcel', 'AAAA')] })).toContain('not connected');
  });
});

describe('being paid', () => {
  const id = (kind, words = '') => find({ kind, ...(words ? { find: words } : {}) }).records[0]?.id;
  const night = () => app.main.states.night;
  let stripe;
  beforeEach(async () => {
    window._fbSaveSettings = async () => true;
    window._fbSaveCatalog = async () => true;
    (await import('../src/lib/fair-plan-store.js')).resetFairPlans();
    for (const k of Object.keys(localStorage)) if (k.startsWith('lm-fair-plans')) localStorage.removeItem(k);
    Object.assign(app.main.BOOKS.night, { listPrice: 40, stripeLink: '', authorEmail: 'ada@example.com', profitTiers: [{ upTo: null, artistPct: 50 }] });
    await app.resetBook('night', {
      hist: ['#A-1', '#A-2', '#A-3'].map((num, i) => ({ num, qty: 1, price: 40, date: `2026-12-0${i + 1}`, chan: 'Direct', artistPending: true, sheetsId: `s${i}` })),
      artistTransfers: ['#A-1', '#A-2', '#A-3'].map((num, i) => ({ id: 100 + i, num, qty: 1, price: 40, total: 40, date: `2026-12-0${i + 1}`, sheetsId: `s${i}` })),
      ledger: [], stores: [], artistPayouts: [], expenses: [],
      invoices: [{ id: 'i1', num: 'INV-1', storeName: 'Type Books', total: 80, currency: 'CA$', currencyCode: 'CAD', status: 'sent', date: '2026-11-01', dueDate: '2026-12-01', items: [], stripe: { paymentLinkId: 'plink_old', url: 'https://buy.stripe.com/old' } }],
    });
    app.main.TAX_CENTER.settings.stripeKey = 'rk_test_x';
    const { getInvoiceSettings, saveInvoiceSettingsObj } = await import('../src/core/invoice-records.js');
    saveInvoiceSettingsObj({ ...getInvoiceSettings(), stripeKey: 'rk_test_x' });
    stripe = [];
    window.fetch = globalThis.fetch = async (url, req) => { stripe.push([String(url), String(req?.body || '')]); return { ok: true, status: 200, json: async () => ({ id: 'x1', url: 'https://buy.stripe.com/new' }), text: async () => '' }; };
  });
  const asked = (words) => stripe.some(([url, body]) => `${url} ${decodeURIComponent(body)}`.includes(words));

  it('makes a payment link for a book, an amount, an invoice and an author, and shows it', async () => {
    const book = await doIt('moneyStep', { do: 'book_pay_link', bookId: 'night' });
    expect(book.querySelector('a[href="https://buy.stripe.com/new"]')).not.toBeNull();
    expect(app.main.BOOKS.night.stripeLink).toBe('https://buy.stripe.com/new');
    expect(asked('unit_amount=4000')).toBe(true);
    await doIt('moneyStep', { do: 'amount_pay_link', bookId: 'night', amount: 25.5, currency: 'usd' });
    expect(asked('unit_amount=2550')).toBe(true);
    await doIt('moneyStep', { do: 'invoice_pay_link', id: 'invoice:night:i1' });
    expect(night().invoices[0].paymentLink).toBe('https://buy.stripe.com/new');
    expect(asked('plink_old')).toBe(true);
    const one = id('author_transfer', 'A-1');
    await doIt('moneyStep', { do: 'author_pays_link', id: one });
    expect(night().artistTransfers[0]).toMatchObject({ payUrl: 'https://buy.stripe.com/new', payAmount: 40 });
    expect(await refusal('moneyStep', { do: 'author_pays_link', id: one })).toContain('link for that amount already');
  });
  it('says so when Stripe says no, and changes nothing', async () => {
    window.fetch = globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'rk_live_secret is not allowed' } }), text: async () => '' });
    const card = await doIt('moneyStep', { do: 'book_pay_link', bookId: 'night' });
    expect(card.textContent).toContain('Stripe did not make the link');
    expect(card.textContent).not.toContain('rk_live');
    expect(app.main.BOOKS.night.stripeLink).toBe('');
  });
  it('closes a sale the author was paid for, each of the three ways, and one after all', async () => {
    await doIt('moneyStep', { do: 'author_sent_it_all', id: id('author_transfer', 'A-1') });
    await doIt('moneyStep', { do: 'author_kept_share', id: id('author_transfer', 'A-2') });
    await doIt('moneyStep', { do: 'author_kept_all', id: id('author_transfer', 'A-3') });
    expect(night().artistTransfers).toEqual([]);
    expect(night().hist.some((h) => h.artistPending)).toBe(false);
    expect(night().artistPayouts.map((p) => [p.sourceNum, p.method])).toEqual([['#A-2', 'Kept from direct sale'], ['#A-3', 'Kept from direct sale (full)']]);
    const sale = id('sale', 'A-3');
    await doIt('moneyStep', { do: 'author_sent_it_after_all', id: sale });
    expect(night().artistPayouts.map((p) => p.sourceNum)).toEqual(['#A-2']);
    expect(await refusal('moneyStep', { do: 'author_sent_it_after_all', id: sale })).toContain('not settled');
  });
  it('holds off on an invoice until the day they promised', async () => {
    const inv = { do: 'promised_to_pay', id: 'invoice:night:i1' };
    expect(await refusal('moneyStep', { ...inv, date: '2020-01-01' })).toContain('gone by');
    await doIt('moneyStep', { ...inv, date: '2099-01-15' });
    expect(night().invoices[0].remindAfter).toBe('2099-01-15');
    await doIt('moneyStep', { ...inv, clear: true });
    expect(night().invoices[0].remindAfter).toBe('');
  });
  it('asks an author where to pay them, and keeps only a real link', async () => {
    window.fetch = globalThis.fetch = async (_u, req) => { sent.push(JSON.parse(req.body)); return { ok: true, json: async () => ({ success: true }), text: async () => '' }; };
    sent = [];
    await doIt('moneyStep', { do: 'ask_author_for_link', bookId: 'night' });
    expect(sent.filter((s) => JSON.stringify(s).includes('ada@example.com'))).toHaveLength(1);
    expect(await refusal('moneyStep', { do: 'author_link', bookId: 'night', link: 'javascript:alert(1)' })).toContain('starts with https');
    await doIt('moneyStep', { do: 'author_link', bookId: 'night', link: 'https://paypal.me/adaquill' });
    expect(night().artistPaymentLink).toBe('https://paypal.me/adaquill');
    expect(await refusal('moneyStep', { do: 'author_link', bookId: 'night', link: 'https://paypal.me/other' }, { given: true })).toContain('own words');
  });
  it('adds, changes and removes something sold only at the table', async () => {
    await doIt('moneyStep', { do: 'table_book', title: 'Rain Zine', price: 8, currency: 'CAD', payLink: true });
    const zine = id('table_book', 'rain');
    const now = () => app.main.posExtraBooks[zine.split('::')[1]];
    expect(now()).toMatchObject({ title: 'Rain Zine', listPrice: 8, currency: 'CA$', stripeLink: 'https://buy.stripe.com/new', posOnly: true });
    await doIt('moneyStep', { do: 'table_book', id: zine, price: 10 });
    expect(now()).toMatchObject({ title: 'Rain Zine', listPrice: 10, stripeLink: '' });
    await doIt('moneyStep', { do: 'remove_table_book', id: zine });
    expect(now()).toBeUndefined();
  });
  it('sets up a fair, changes only what was asked, and deletes it', async () => {
    await doIt('moneyStep', { do: 'pack_fair', name: 'Mexico City', start: '2027-02-03', end: '2027-02-05', currency: 'MXN', amount: 500, books: [{ bookId: 'night', copies: 12, price: 700 }], extras: [{ title: 'Poster', copies: 5, price: 90 }] });
    const now = () => find({ kind: 'fair_setup' }).records;
    expect(now()[0]).toMatchObject({ name: 'Mexico City', start: '2027-02-03', end: '2027-02-05', currency: 'MXN', cashFloat: 500, copies: 17, books: [{ bookId: 'night', copies: 12, doorPrice: 700 }] });
    await doIt('moneyStep', { do: 'pack_fair', name: 'mexico city', books: [{ bookId: 'night', copies: 20 }] });
    expect(now()).toHaveLength(1);
    expect(now()[0]).toMatchObject({ name: 'Mexico City', copies: 25, cashFloat: 500, books: [{ copies: 20, doorPrice: 700 }] });
    const dollars = await stage('moneyStep', { do: 'pack_fair', id: id('fair_setup'), currency: 'USD' });
    expect(drawn(dollars).textContent).toContain('cleared');
    await press(dollars);
    expect(now()[0]).toMatchObject({ currency: 'USD', cashFloat: 0, books: [{ copies: 20 }] });
    expect(now()[0].books[0].doorPrice).toBeUndefined();
    expect(await refusal('moneyStep', { do: 'pack_fair', id: id('fair_setup'), currency: 'USD' })).toContain('already');
    await doIt('moneyStep', { do: 'delete_fair_setup', id: id('fair_setup') });
    expect(now() || []).toHaveLength(0);
  });
  it('ticks a fair’s checklist, picks its sheets and copies it for the next one', async () => {
    await doIt('moneyStep', { do: 'pack_fair', name: 'Ghent', currency: 'EUR', books: [{ bookId: 'night', copies: 8, price: 30 }] });
    const ghent = id('fair_setup', 'ghent'); const now = (words) => find({ kind: 'fair_setup', find: words }).records[0];
    expect(await refusal('moneyStep', { do: 'fair_checklist', id: ghent, ready: ['A parrot'] })).toContain('not on that checklist');
    await doIt('moneyStep', { do: 'fair_checklist', id: ghent, ready: ['banner'], add: ['Lamp'], remove: ['Bags'] });
    expect(now('ghent').checklist).toEqual(expect.arrayContaining([{ item: 'Banner', ready: true }, { item: 'Lamp', ready: false }]));
    expect(now('ghent').checklist.some((c) => c.item === 'Bags')).toBe(false);
    await doIt('moneyStep', { do: 'fair_sheets', id: ghent, sheets: ['packing', 'tally'], tallyBoxes: 20 });
    expect(now('ghent').sheets).toEqual(['packing', 'tally']);
    await doIt('moneyStep', { do: 'pack_fair', name: 'Oslo', currency: 'CAD', sameAs: ghent });
    expect(now('oslo')).toMatchObject({ currency: 'CAD', copies: 8, books: [{ bookId: 'night', copies: 8 }] });
    expect(now('oslo').books[0].doorPrice).toBeUndefined();
    expect(now('oslo').checklist.find((c) => c.item === 'Banner').ready).toBe(false);
  });
});

describe('taxes and tidying', () => {
  const ids = (kind) => (find({ kind, limit: 50 }).records || []);
  const tax = () => app.main.TAX_CENTER;
  const cost = (id, desc, amount, date, more = {}) => ({ id, desc, vendor: desc, amount, currency: 'CAD', baseAmount: amount, date, cat: 'Office expenses', ...more });
  const today = new Date().toISOString().slice(0, 10);
  const ago = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  beforeEach(async () => {
    window._fbSaveSettings = async () => true;
    window._fbSaveTaxCenter = async () => true;
    localStorage.removeItem('lm_dismissed_receipt_notices');
    await app.resetBook('night', { hist: [], ledger: [], stores: [], expenses: [], artistPayouts: [], invoices: [] });
    Object.assign(tax(), {
      businessExpenses: [
        cost('b1', 'Paper House', 84.2, ago(20), { receiptUrl: 'https://example.com/a.pdf' }), cost('b2', 'Paper House', 84.2, ago(20)),
        cost('m1', 'Ink Shop', 20, ago(100)), cost('m2', 'Ink Shop', 31, ago(80)), cost('m3', 'Ink Shop', 42, ago(60)), cost('m4', 'Ink Shop', 27, ago(40)), cost('m5', 'Ink Shop', 28, ago(30), { cat: 'Travel expenses' }),
      ],
      recurring: [{ id: 's1', desc: 'Mail Tool', amount: 20, currency: 'CAD', cat: 'Office expenses', frequency: 'monthly', day: 1, startDate: ago(200), bankMatch: 'mail tool', receiptSenders: ['bills@example.com'] }],
      pendingExpenses: [{ id: 'p1', desc: 'Booth deposit', estAmount: 300, currency: 'CAD', expectedDate: today }], deductionNotes: {}, quietChecks: {}, subscriptionLog: [],
    });
    delete tax()._preview;
  });
  const check = (words) => ids('check').find((c) => c.what.includes(words))?.id;

  it('takes out a cost that is in twice, and puts it back', async () => {
    const id = check('twice');
    expect(id).toBeTruthy();
    const b = await stage('tidyStep', { do: 'remove_double', id });
    expect(drawn(b).textContent).toContain('Take out the copy');
    await press(b);
    expect(tax().businessExpenses.filter((e) => e.vendor === 'Paper House')).toHaveLength(1);
    await doIt('tidyStep', { do: 'undo_last_check' });
    expect(tax().businessExpenses.filter((e) => e.vendor === 'Paper House')).toHaveLength(2);
  });
  it('moves one shop’s costs to one category', async () => {
    await doIt('tidyStep', { do: 'move_shop_costs', id: check('categories') });
    expect(tax().businessExpenses.find((e) => e.id === 'm5').cat).toBe('Office expenses');
    expect(await refusal('tidyStep', { do: 'move_shop_costs', id: check('twice') })).toContain('two places');
  });
  it('puts checks off, leaves them, and shows them all again', async () => {
    const id = check('twice'); const before = ids('check').length;
    await doIt('tidyStep', { do: 'put_check_off', ids: [id] });
    expect(check('twice')).toBeUndefined();
    await doIt('tidyStep', { do: 'leave_check', ids: [ids('check')[0].id] });
    expect(ids('check').length).toBeLessThan(before - 1);
    await doIt('tidyStep', { do: 'show_all_checks' });
    expect(ids('check')).toHaveLength(before);
    expect(await refusal('tidyStep', { do: 'show_all_checks' })).toContain('Nothing was put off');
  });
  it('stops checking a shop and starts again', async () => {
    await doIt('tidyStep', { do: 'never_check_shop', id: check('categories') });
    expect(check('categories')).toBeUndefined();
    expect(ids('quiet_shop')[0].shop).toBe('Ink Shop');
    await doIt('tidyStep', { do: 'check_shop_again', id: ids('quiet_shop')[0].id });
    expect(check('categories')).toBeTruthy();
  });
  it('looks after a cost still to come and what a subscription learned', async () => {
    await doIt('tidyStep', { do: 'remind_cost_later', id: ids('waiting_cost')[0].id, days: 10 });
    expect(tax().pendingExpenses[0].remindOn > today).toBe(true);
    expect(await refusal('tidyStep', { do: 'remind_cost_later', id: ids('waiting_cost')[0].id, days: 0 })).toContain('how many days');
    await doIt('tidyStep', { do: 'forget_subscription_links', id: 'subscription::s1' });
    expect(tax().recurring[0].bankMatch || '').toBe('');
    expect(await refusal('tidyStep', { do: 'forget_subscription_links', id: 'subscription::s1' })).toContain('nothing yet');
    expect(await refusal('tidyStep', { do: 'keep_charge_day', id: 'subscription::s1' })).toContain('another day');
  });
  it('takes and leaves what the app suggests about a subscription, and puts back what it did itself', async () => {
    const charge = (id, months, amount) => { const d = new Date(); d.setMonth(d.getMonth() - months, 1); return cost(id, 'Mail Tool', amount, d.toISOString().slice(0, 10), { recurringId: 's1', recurringPeriod: d.toISOString().slice(0, 7), receiptAmount: amount, receiptDate: d.toISOString().slice(0, 10), receiptUrl: 'https://example.com/r.pdf' }); };
    tax().businessExpenses = [charge('c1', 3, 26), charge('c2', 2, 26), charge('c3', 1, 26)];
    const idea = ids('subscription_idea')[0];
    expect(idea?.subscription).toBe('Mail Tool');
    const b = await stage('tidyStep', { do: 'take_subscription_idea', id: idea.id });
    expect(drawn(b).textContent).toMatch(/Change it to .*26\.00/);
    await doIt('tidyStep', { do: 'leave_subscription_idea', id: idea.id });
    expect(ids('subscription_idea').map((i) => i.id)).not.toContain(idea.id);
  });
  it('puts notices away and brings them back, and says when Stripe is missing', async () => {
    await doIt('tidyStep', { do: 'hide_receipt_notice', notice: 'missing' });
    expect(await refusal('tidyStep', { do: 'hide_receipt_notice', notice: 'missing' })).toContain('already');
    await doIt('tidyStep', { do: 'show_put_away', where: 'receipts' });
    expect(await refusal('tidyStep', { do: 'show_put_away', where: 'receipts' })).toContain('Nothing was put away');
    tax().settings.stripeKey = '';
    const { getInvoiceSettings, saveInvoiceSettingsObj } = await import('../src/core/invoice-records.js');
    saveInvoiceSettingsObj({ ...getInvoiceSettings(), stripeKey: '' });
    expect(await refusal('tidyStep', { do: 'file_stripe_fees' })).toContain('not connected');
  });
});

describe('copies and this device', () => {
  const ids = (kind) => (find({ kind, limit: 50 }).records || []);
  const night = () => app.main.states.night;
  let kept; let saves;
  beforeEach(async () => {
    kept = {}; saves = true;
    window._fbSaveSettings = async () => true;
    window._fbSaveCatalog = async () => true;
    window._fbSave = async () => true;
    window._fbSaveBackupSnapshot = async (id, snap) => { if (!saves) throw Error('offline'); kept[id] = JSON.parse(JSON.stringify(snap)); };
    window._fbLoadBackupSnapshot = async (id) => kept[id] || null;
    window._fbDeleteBackupSnapshot = async () => {};
    const manifest = [];
    const load = window._fbLoadSettings;
    window._fbLoadSettings = async (key, o) => (/backup/i.test(key) ? manifest : load(key, o));
    (await import('../src/features/backups.js')).onlineCopies().length = 0;
    localStorage.removeItem('lyrical_sync_conflicts_v1');
    await app.resetBook('night', { hist: [{ num: '#1', qty: 1, price: 40, date: '2026-12-01', chan: 'Direct' }], ledger: [], stores: [], expenses: [], artistPayouts: [], invoices: [] });
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('saves a copy, and puts one book back from it after it was emptied', async () => {
    await doIt('appStep', { do: 'save_copy' });
    expect(ids('backup')).toHaveLength(1);
    const copy = ids('backup')[0].id;
    await doIt('appStep', { do: 'empty_book', bookId: 'night' });
    expect(night().hist).toHaveLength(0);
    expect(Object.keys(kept).length).toBeGreaterThan(0);
    expect(await refusal('appStep', { do: 'restore_book', id: copy, book: 'No Such Book' })).toContain('Night Walks');
    const b = await stage('appStep', { do: 'restore_book', id: copy, book: 'night walks' });
    expect(drawn(b).textContent).toContain('1 sale');
    await press(b);
    expect(night().hist).toHaveLength(1);
  });
  it('changes nothing when no copy could be made first', async () => {
    saves = false;
    const card = await doIt('appStep', { do: 'empty_book', bookId: 'night' });
    expect(card.textContent).toContain('nothing was changed');
    expect(night().hist).toHaveLength(1);
  });
  it('settles a record two devices changed', async () => {
    const row = night().hist[0];
    const clash = (id) => ({ id, bookId: 'night', bookTitle: 'Night Walks', part: 'hist', key: 'x', kept: { ...row }, other: { ...row, price: 35 }, at: Date.now() });
    localStorage.setItem('lyrical_sync_conflicts_v1', JSON.stringify([clash('k1'), clash('k2')]));
    const [one, two] = ids('clash');
    expect(one.differs.join()).toMatch(/price/i);
    await doIt('appStep', { do: 'keep_my_version', id: one.id });
    expect(night().hist[0].price).toBe(40);
    await doIt('appStep', { do: 'use_other_version', id: two.id });
    expect(night().hist.at(-1).price).toBe(35);
    expect(ids('clash')).toHaveLength(0);
  });
  it('converts old amounts, or only marks them', async () => {
    expect(await refusal('appStep', { do: 'restate_currency', bookId: 'night', how: 'convert' })).toContain('already');
    expect(await refusal('appStep', { do: 'restate_currency', bookId: 'night', from: 'EUR' })).toContain('relabel');
    const b = await stage('appStep', { do: 'restate_currency', bookId: 'night', from: 'EUR', how: 'convert', rate: 1.5 });
    expect(drawn(b).textContent).toContain('1 EUR is 1.5 CAD');
    await press(b);
    expect(night().hist[0].price).toBe(60);
    expect(await refusal('appStep', { do: 'restate_currency', bookId: 'night', from: 'EUR', how: 'convert', rate: 1.5 })).toContain('already');
  });
  it('says what this device can’t do', async () => {
    expect(await refusal('appStep', { do: 'receipts_to_folder' })).toContain('folder');
    expect(await refusal('appStep', { do: 'device_news', news: 'orders', on: false })).toContain('does not tell you');
  });
});

describe('the BookNet file', () => {
  const saved = (title) => app.cloud.settings.booknetFeed?.records.find((r) => r.id === title);
  const files = [];
  beforeEach(async () => {
    window._fbSaveSettings = async (key, value) => { app.cloud.settings[key] = structuredClone(value); return true; };
    app.cloud.settings.booknetFeed = {
      v: 1, messageNumber: 7, last: null,
      records: [
        { id: 'night-walks', bookId: 'night', isbn13: '9781069101150', price_cad: '40.00', product_form: 'BC', publication_date: '202604', people: 'A08|Ada|Quill|https://ada.example|CA', status: 'stock' },
        { id: 'old-one', title: 'Old One', price_cad: '20.00', status: 'stock' },
      ],
    };
    window._fbLoadSettings = async (key) => structuredClone(app.cloud.settings[key] ?? null);
    files.length = 0;
    window.URL.createObjectURL = (blob) => { files.push(blob); return 'blob:onix'; };
    window.URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await rec.readySteps('booknet');
  });
  const walks = 'booknet_title::night-walks';

  it('says what BookNet has, what is missing and where the app disagrees', () => {
    const { records } = find({ kind: 'booknet_title', find: 'night walks' });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ id: walks, inTheFile: true, details: { product_form: 'Paperback', isbn13: '978-1-0691011-5-0' } });
    expect(records[0].disagree.map((d) => d.field)).toContain('price_cad');
    expect(find({ kind: 'booknet_title', find: 'old one' }).records[0]).toMatchObject({ inTheFile: false, leftOut: expect.stringContaining('no ISBN') });
  });
  it('makes the file with the next number, once pressed and not before', async () => {
    const b = await stage('booknetStep', { do: 'booknet_file' });
    expect(files).toHaveLength(0);
    expect(drawn(b).textContent).toContain('Old One (ISBN)');
    const after = await press(b);
    expect(files).toHaveLength(1);
    expect(after.textContent).toContain('onix folder');
    expect(app.cloud.settings.booknetFeed).toMatchObject({ messageNumber: 8, last: { n: 8, count: 1 } });
  });
  it('changes only the details asked for, and refuses what the page would', async () => {
    expect(await refusal('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'isbn13', value: '978-1-0691011-5-1' }] })).toContain('typo');
    expect(await refusal('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'product_form', value: 'Scroll' }] })).toContain('Paperback');
    expect(await refusal('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'product_form', value: 'paperback' }] })).toContain('already');
    const b = await stage('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'pages', value: '128' }, { field: 'status', value: 'Out of stock for now' }], people: [{ first: 'Ada', last: 'Quill' }, { role: 'Editor', first: 'Tom', last: 'Reed' }] });
    expect(drawn(b).textContent).toContain('Follow my stock count becomes Out of stock for now');
    await press(b);
    expect(saved('night-walks')).toMatchObject({ pages: '128', status: 'no-stock', price_cad: '40.00', people: [{ role: 'A08', last: 'Quill', website: 'https://ada.example', country: 'CA' }, { role: 'B01', last: 'Reed' }] });
    await doIt('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'leaveOut', value: 'yes' }] });
    expect(saved('night-walks').leaveOut).toBe(true);
  });
  it('settles a disagreement the way the owner said', async () => {
    expect(await refusal('booknetStep', { do: 'booknet_settle', id: walks, field: 'price_cad' })).toContain('Which one is right');
    await doIt('booknetStep', { do: 'booknet_settle', id: walks, field: 'price_cad', use: 'keep' });
    expect(saved('night-walks')).toMatchObject({ price_cad: '40.00', kept: { price_cad: expect.any(String) } });
    await doIt('booknetStep', { do: 'booknet_settle', id: walks, field: 'isbn13', use: 'booknet' });
    expect(app.main.BOOKS.night.isbn).toBe('978-1-0691011-5-0');
    expect(await refusal('booknetStep', { do: 'booknet_settle', id: walks, use: 'app' })).toContain('agree about that book');
  });
  it('says so when the details can’t be read', async () => {
    window._fbSaveSettings = async () => false;
    const b = await stage('booknetStep', { do: 'booknet_details', id: walks, details: [{ field: 'pages', value: '90' }] });
    expect((await press(b)).textContent).toContain('could not be saved');
    expect(saved('night-walks').pages).toBeUndefined();
  });
});
