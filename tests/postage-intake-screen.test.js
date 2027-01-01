// Postage bought elsewhere finding its way in, run in the real app: labels
// from Shippo's website, Canada Post's own list and the carriers' emails. The
// three services are stood in for, so nothing here can reach them.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => ({ read: null, watches: [] }));
vi.mock('../src/lib/carriers/canadapost.js', async (original) => ({
  ...(await original()), executeCanadaPostProxy: (...a) => post.read(...a),
}));
vi.mock('../src/lib/watch-schedule.js', async (original) => {
  const real = await original();
  return { ...real, startWatch: (poll, opts) => { post.watches.push(opts.intervalMs); return real.startWatch(poll, opts); } };
});

import { loadApp, makeBook } from './helpers/load-app.js';
import { appAlertEntries, clearAppAlerts } from '../src/lib/app-alert.js';
import { setRoutesCacheForTest } from '../src/lib/cloud-api.js';
import { cloud } from '../src/data/cloud.js';

const $ = (id) => document.getElementById(id);
const NUMBER = 'EE123456789CA';
let app;
let shipping;
let saves;

const tax = () => app.main.TAX_CENTER;
const costs = () => tax().businessExpenses;
const order = () => app.main.states.bk.hist[0];
const asking = () => $('m-confirm').style.display === 'flex' && !$('m-confirm').classList.contains('closing');

// ── Shippo ──
let shippo;
const label = (id, over = {}) => ({
  object_id: id, status: 'SUCCESS', object_created: '2026-11-03T15:00:00Z', tracking_number: '',
  rate: { amount: '14.20', currency: 'CAD' }, shipment: { address_to: { name: 'Mara Quist', zip: 'V6B 2W9' } }, order: {}, ...over,
});
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const silently = (over = {}) => shipping.importShippoShippingFromApi({ silent: true, maxPages: 1, skipInvoices: true, skipRefunds: true, ...over });
async function pressImport(ok) {
  const done = shipping.importShippoShippingFromApi();
  await vi.waitFor(() => { if (!asking()) throw new Error('no question'); }, { timeout: 2000, interval: 5 });
  const said = $('m-confirm-body').textContent;
  app.answerConfirm(ok);
  await done;
  await app.settle();
  return said;
}

// ── Canada Post ──
let shipments;
const parcel = (over = {}) => ({ pin: NUMBER, name: 'Mara Quist', postal: 'V6B2W9', charged: 18.45, ...over });
/** Answers in the shapes docs/shipping-api-openapi.yaml gives. */
async function canadaPost({ targetEndpoint }) {
  const id = (targetEndpoint.match(/\/shipments\/([^/?]+)/) || [])[1];
  if (!id) return { json: Object.keys(shipments).map((s) => ({ rel: 'shipment', href: `https://post.example/shipments/${s}`, mediaType: 'application/json' })) };
  const p = shipments[id];
  if (/receipt/.test(targetEndpoint)) return { json: p.charged ? { ccReceiptDetails: { chargeAmount: p.charged, currency: 'CAD' } } : {} };
  if (/price/.test(targetEndpoint)) return { json: {} };
  const destination = { name: p.name, addressDetails: { addressLine1: '1 Main Street', city: 'Vancouver', postalZipCode: p.postal } };
  return { json: {
    shipmentStatus: 'created', trackingPin: p.pin,
    shipmentDetail: { expectedMailingDate: '2026-11-03T00:00:00.000Z', deliverySpec: { destination }, ...p.more },
  } };
}
const sweepPost = () => shipping.sweepCanadaPostShipments({ force: true });

// ── Email ──
let inbox;
let gmail;
const letter = (over = {}) => ({
  id: 'm1', from: 'no-reply@canadapost.ca', date: '2026-11-03T15:00:00Z', subject: 'Your Canada Post shipping label',
  body: `Tracking number: ${NUMBER}\nTotal charged: $18.45\nThank you.`, ...over,
});
const sweepMail = (over = {}) => shipping.sweepShippingEmails({ force: true, ...over });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' })] });
  shipping = await app.main.shippingScreen.get();
  await app.settle();
}, 30000);

beforeEach(async () => {
  localStorage.clear();
  clearAppAlerts();
  shippo = { pages: [[label('t1')]], asked: [], refuse: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const at = String(url);
    shippo.asked.push(at);
    if (!at.startsWith('https://api.goshippo.com/')) throw new TypeError('Failed to fetch');
    if (shippo.refuse) return answer({ detail: 'no' }, shippo.refuse);
    if (!at.includes('/transactions/')) return answer({ results: [] });
    const page = Number(new URL(at).searchParams.get('page'));
    return answer({ results: shippo.pages[page - 1] || [], next: page < shippo.pages.length ? 'more' : null });
  }));
  shipments = { 'S-1': parcel() };
  post.read = vi.fn(canadaPost);
  inbox = [letter()];
  gmail = [];
  setRoutesCacheForTest({ gmail: 'cloud' });
  cloud.callServer = async (fn, req) => {
    gmail.push(req);
    return { emails: req.op === 'listreceiptemails' ? inbox.map(({ id }) => ({ id })) : inbox };
  };
  await app.resetBook('bk', { hist: [{ id: 'o1', num: '#LYRI-100001', chan: 'Website', qty: 1, price: 40, date: '2026-11-02', shipName: 'Mara Quist', shipPostal: 'V6B 2W9', shipCountry: 'Canada' }] });
  tax().businessExpenses = [];
  tax().discardedPostageRefs = [];
  tax().removedDuplicatePostage = [];
  tax().settings = { shippoKey: 'shippo_test_saved', cpApiKey: 'a'.repeat(32), cpApiSecret: 'b'.repeat(32), cpCustomerNumber: '0001234567' };
  saves = [];
  cloud.saveSettings = async (name, value) => { if (name === 'taxCenter') saves.push(JSON.parse(JSON.stringify(value))); return true; };
});

describe('the regular checks', () => {
  it('start once each, however often they are asked to', () => {
    const before = [...post.watches];
    shipping.startShippoLabelWatch();
    shipping.startCanadaPostSweep();
    shipping.startShippingEmailSweep();
    const again = [...post.watches];
    shipping.startShippoLabelWatch();
    shipping.startCanadaPostSweep();
    shipping.startShippingEmailSweep();
    expect(post.watches).toEqual(again);
    expect(again.length - before.length).toBeLessThanOrEqual(3);
    expect(again.filter((ms) => ms === 5 * 60000).length).toBeGreaterThanOrEqual(1);
    expect(again.filter((ms) => ms === 30 * 60000).length).toBeGreaterThanOrEqual(1);
  });
});

describe('labels bought on the Shippo website', () => {
  it('files a label with the saved key and no screen open, links it, and saves once', async () => {
    expect($('tc-shippo-key')?.value || '').toBe('');
    expect(await silently()).toMatchObject({ imported: 1, autoLinked: 1 });
    expect(asking()).toBe(false);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('ShippoToken shippo_test_saved');
    expect(saves).toHaveLength(1);
    expect(saves[0].businessExpenses).toEqual([expect.objectContaining({ ref: 'shippo:t1', amount: 14.2, shippingOrderNumber: '#LYRI-100001', shippingMatchStatus: 'matched' })]);
  });

  it('reads one page in the background, and every page when asked by hand', async () => {
    shippo.pages = [[label('t1')], [label('t2')], [label('t3')]];
    expect((await silently()).imported).toBe(1);
    expect(shippo.asked.filter((u) => u.includes('/transactions/'))).toHaveLength(1);
    expect(shippo.asked.some((u) => /invoice|refunds/.test(u))).toBe(false);
    await pressImport(true);
    expect(costs().map((c) => c.ref).sort()).toEqual(['shippo:t1', 'shippo:t2', 'shippo:t3']);
  });

  it('writes and says nothing when there is nothing new', async () => {
    await silently();
    saves.length = 0;
    const said = app.toast();
    expect(await silently()).toMatchObject({ imported: 0, alreadyImported: 1 });
    expect(saves).toEqual([]);
    expect(app.toast()).toBe(said);
  });

  it('passes a refusal on, instead of looking like a day with no labels', async () => {
    shippo.refuse = 401;
    await expect(silently()).rejects.toMatchObject({ status: 401 });
    expect(costs()).toEqual([]);
    await shipping.importShippoShippingFromApi();
    expect(app.toast()).toContain('Shippo import failed');
  });

  it('asks before filing when you press the button, and says what it did', async () => {
    const said = await pressImport(true);
    expect(said).toContain('Add 1 new Shippo shipping cost');
    expect(said).toContain('14.20 CAD');
    expect(app.toast()).toContain('Imported 1 new Shippo expense');
    expect(costs()).toHaveLength(1);
  });

  it('files and links nothing when you say no', async () => {
    tax().businessExpenses = [{ id: 1, ref: 'postage:OTHER', cat: 'Shipping & Postage', amount: 9, currency: 'CAD', date: '2026-11-03', shippingMatchStatus: 'suggested', shippingMatchTier: 'tracking', shippingSuggestedOrderNumber: '#LYRI-100001' }];
    await pressImport(false);
    expect(costs()).toHaveLength(1);
    expect(costs()[0].shippingMatchStatus).toBe('suggested');
    expect(saves).toEqual([]);
  });
});

describe('labels bought on the Canada Post website', () => {
  it('files one with its price, links it, and puts the number on the order', async () => {
    expect(await sweepPost()).toMatchObject({ filed: 1, linked: 1, stamped: 1, blank: 0 });
    expect(costs()).toEqual([expect.objectContaining({ ref: `postage:${NUMBER}`, amount: 18.45, shippingOrderNumber: '#LYRI-100001' })]);
    expect(order()).toMatchObject({ trackingNumber: NUMBER, shipped: true });
    expect(appAlertEntries().map((a) => a.id)).toContain('postage-sweep-canada-post');
  });

  it('leaves the price for you when Canada Post gives none', async () => {
    shipments['S-1'].charged = 0;
    expect(await sweepPost()).toMatchObject({ filed: 1, blank: 1 });
    expect(costs()[0]).toMatchObject({ amountUnknown: true, date: '2026-11-03' });
  });

  it('files several with an id each, and none whose money was asked back', async () => {
    shipments = { 'S-1': parcel(), 'S-2': parcel({ pin: 7099999999999998 }), 'S-3': parcel({ pin: 'LE055214725CA', more: { refundRequestInfo: { serviceTicketId: '1' } } }) };
    expect((await sweepPost()).filed).toBe(2);
    expect(new Set(costs().map((c) => c.id)).size).toBe(2);
    expect(costs().map((c) => c.trackingNumber).sort()).toEqual(['7099999999999998', NUMBER]);
  });

  it('files nothing for a label bought in this app', async () => {
    tax().businessExpenses = [{ id: 1, ref: `canadapost:${NUMBER}`, trackingPin: NUMBER, cat: 'Shipping & Postage', amount: 18.45, currency: 'CAD', date: '2026-11-03' }];
    expect((await sweepPost()).filed).toBe(0);
    expect(costs()).toHaveLength(1);
  });

  it('only ever reads, and never accepts a made-up answer', async () => {
    await sweepPost();
    expect(post.read.mock.calls.length).toBeGreaterThan(2);
    for (const [call] of post.read.mock.calls) expect(call).toMatchObject({ jsonPayload: '', isShipment: false, allowSimulation: false });
    expect(post.read.mock.calls.every(([call]) => !call.method)).toBe(true);
  });

  it('files a parcel once, and never one you threw away', async () => {
    await sweepPost();
    expect((await sweepPost()).filed).toBe(0);
    expect(costs()).toHaveLength(1);
    tax().businessExpenses = [];
    tax().discardedPostageRefs = [`postage:${NUMBER}`];
    expect((await sweepPost()).filed).toBe(0);
    expect(costs()).toEqual([]);
  });

  it('looks back a day before the last check, since a missed label is silent', async () => {
    localStorage.setItem('lm-cp-sweep-last', String(Date.parse('2026-11-10T12:00:00Z')));
    await sweepPost();
    expect(post.read.mock.calls[0][0].targetEndpoint).toContain('20261109');
  });

  it('answers quietly when Canada Post refuses', async () => {
    post.read = vi.fn(async () => { throw new Error('refused'); });
    expect(await sweepPost()).toBeNull();
    expect(costs()).toEqual([]);
  });
});

describe('labels found in the carriers\u2019 emails', () => {
  it('files one, links it, and says it came from your email', async () => {
    expect(await sweepMail()).toMatchObject({ filed: 1 });
    expect(costs()).toEqual([expect.objectContaining({ ref: `postage:${NUMBER}`, amount: 18.45, postageEmailFrom: 'no-reply@canadapost.ca' })]);
    expect(appAlertEntries().map((a) => a.id)).toContain('postage-sweep-your-email');
  });

  it('leaves alone an email with no number it can check', async () => {
    inbox = [letter({ body: 'Free shipping this week' })];
    expect(await sweepMail()).toMatchObject({ filed: 0 });
    expect(costs()).toEqual([]);
  });

  it('files nothing twice, and nothing you threw away', async () => {
    await sweepMail();
    expect((await sweepMail()).filed).toBe(0);
    tax().businessExpenses = [];
    tax().discardedPostageRefs = [`postage:${NUMBER}`];
    expect((await sweepMail()).filed).toBe(0);
  });

  it('gives each label in one reading its own id', async () => {
    inbox = [letter(), letter({ id: 'm2', body: 'Tracking number: 1Z999AA10123456784\nTotal charged: $24.10' })];
    expect((await sweepMail()).filed).toBe(2);
    expect(new Set(costs().map((c) => c.id)).size).toBe(2);
  });

  it('looks back a day before the last check', async () => {
    localStorage.setItem('lm-shipping-email-sweep-last', String(Date.parse('2026-11-10T12:00:00Z')));
    await sweepMail();
    expect(gmail[0].payload.q).toContain('after:2026/11/09');
  });

  it('counts an error in the answer as a failure', async () => {
    cloud.callServer = async () => ({ error: 'bad query' });
    expect(await sweepMail()).toBeNull();
    expect(localStorage.getItem('lm-shipping-email-sweep-last')).toBeNull();
  });
});

describe('one label is one cost, whichever way it arrives', () => {
  const onShippo = () => { shippo.pages = [[label('t1', { tracking_number: NUMBER })]]; };

  it('keeps Canada Post\u2019s record when Shippo has the same number', async () => {
    onShippo();
    await sweepPost();
    expect(await silently()).toMatchObject({ imported: 0, alreadyImported: 1 });
    expect(costs().map((c) => c.ref)).toEqual([`postage:${NUMBER}`]);
  });

  it('skips a Canada Post parcel or an email that Shippo already filed', async () => {
    onShippo();
    await silently();
    expect((await sweepPost()).filed).toBe(0);
    expect((await sweepMail()).filed).toBe(0);
    expect(costs().map((c) => c.ref)).toEqual(['shippo:t1']);
  });

  it('replaces the email\u2019s copy with the Shippo record, and says so', async () => {
    onShippo();
    await sweepMail();
    await silently();
    expect(costs().map((c) => c.ref)).toEqual(['shippo:t1']);
    expect(appAlertEntries().map((a) => a.id)).toContain('postage-duplicates-removed');
  });

  it('never puts a refunded label\u2019s number back on its order', async () => {
    tax().businessExpenses = [{ id: 1, ref: 'shippo:old', cat: 'Shipping & Postage', amount: 14, currency: 'CAD', date: '2026-11-02', trackingNumber: '9400111899223197428490', shippingMatchStatus: 'matched', shippingOrderNumber: '#LYRI-100001', refundRequest: { at: '2026-11-03' } }];
    expect((await sweepMail()).filed).toBe(1);
    expect(order().trackingNumber || '').toBe('');
    expect(order().shipped).toBeFalsy();
  });
});

describe('your own address on the Shipping page', () => {
  const sender = { name: 'Test Press', phone: '4165550123', street1: '9 Sample Road', city: 'Toronto', state: 'ON', zip: 'M5V 2T6' };

  const screenIs = (wide) => vi.stubGlobal('matchMedia', (media) => ({ media, matches: wide, addEventListener() {}, removeEventListener() {} }));
  afterAll(() => screenIs(true));

  it('stays folded on a phone once complete, and opens when something needed is missing', () => {
    app.window.switchTab('shipping');
    screenIs(false);
    for (const missing of ['', ...Object.keys(sender)]) {
      for (const [key, value] of Object.entries(sender)) localStorage.setItem(`lm-shippo-origin-${key}`, key === missing ? '' : value);
      shipping.initShippingTab();
      expect($('ship-sender-fold').open, missing || 'complete').toBe(!!missing);
    }
  });

  it('is always open on a computer', () => {
    screenIs(true);
    for (const [key, value] of Object.entries(sender)) localStorage.setItem(`lm-shippo-origin-${key}`, value);
    shipping.initShippingTab();
    expect($('ship-sender-fold').open).toBe(true);
  });
});
