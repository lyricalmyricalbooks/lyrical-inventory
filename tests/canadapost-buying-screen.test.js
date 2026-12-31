// Buying a Canada Post label on the Shipping screen, start to finish: what
// stops a purchase, what the question says before money is spent, what is
// written down afterwards, and the label window. Canada Post itself is stood
// in for, so nothing here can reach it or buy anything.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => ({ rates: null, buy: null, label: null, saved: null }));
vi.mock('../src/lib/carriers/canadapost.js', async (original) => ({
  ...(await original()),
  getCanadaPostRates: (...a) => post.rates(...a),
  buyCanadaPostLabel: (...a) => post.buy(...a),
  fetchCanadaPostLabelArtifact: (...a) => post.label(...a),
}));
vi.mock('../src/lib/download.js', async (original) => ({ ...(await original()), downloadBlob: (...a) => post.saved(...a) }));

import { loadApp, makeBook } from './helpers/load-app.js';
import { setLastPurchasedShipmentContext } from '../src/lib/carriers/canadapost.js';

let app;
let shipping;
const $ = (id) => document.getElementById(id);
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const fill = (values) => { for (const [id, value] of Object.entries(values)) $(id).value = value; };
const settings = () => app.main.TAX_CENTER.settings;
const costs = () => app.main.TAX_CENTER.businessExpenses;
const order = () => app.main.states.bk.hist[0];
const buyButton = () => document.querySelector('.cp-buy-btn');
const question = () => text($('m-confirm-body'));
const panel = () => text($('cp-purchased-label-panel'));
const DECLARATION = '0rd4dpkrvc1y9';

const bought = (over = {}) => ({ trackingPin: '7099999999999998', shipmentId: 'S-1', labelUrl: 'https://labels.example/1', postageCharged: 13.4, ...over });

async function quote() {
  await shipping.calculateCanadaPostRatesHandler();
  await app.settle();
}
/** Presses Buy, and answers the question the way the owner would. */
async function buy(answer = true) {
  const done = shipping.buyCanadaPostLabelHandler('DOM.EP', 'Expedited Parcel', 12.32, buyButton());
  await app.settle();
  const asked = { title: text($('m-confirm-title')), body: question(), open: $('m-confirm').style.display !== 'none' && !$('m-confirm').classList.contains('closing') };
  await new Promise((r) => setTimeout(r, 5)); // the question takes the focus first
  if (asked.open) app.answerConfirm(answer);
  await done;
  await app.settle();
  return asked;
}
const toUs = () => { fill({ 'st-country': 'US', 'st-state': 'AZ', 'st-city': 'Bisbee', 'st-zip': '85603', 'st-phone': '6025550123' }); shipping.onShippoDestCountryChange(); };

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' })] });
  app.window.switchTab('shipping');
  shipping = await app.main.shippingScreen.get();
  await app.settle();
}, 30000);

beforeEach(async () => {
  localStorage.clear();
  setLastPurchasedShipmentContext(null);
  post.rates = vi.fn(async () => [{ serviceCode: 'DOM.EP', serviceName: 'Expedited Parcel', totalPrice: 12.32, taxes: 1.42 }]);
  post.buy = vi.fn(async () => bought());
  post.label = vi.fn(async () => ({ kind: 'svg', mailable: false, reason: 'offline', blob: new Blob(['x']) }));
  post.saved = vi.fn();
  await app.resetBook('bk', { hist: [{ id: 'o1', num: '#LYRI-100001', chan: 'Website', qty: 1, price: 40, date: '2026-11-02', shipName: 'Mara Quist', shipCountry: 'Canada', shippingPaid: 15 }] });
  app.main.TAX_CENTER.businessExpenses = [];
  app.main.TAX_CENTER.settings = { cpEnabled: true, cpApiKey: 'a'.repeat(32), cpApiSecret: 'b'.repeat(32), cpCustomerNumber: '0001234567' };
  fill({
    'sf-name': 'Test Press', 'sf-phone': '4165550123', 'sf-street1': '9 Sample Road', 'sf-city': 'Toronto', 'sf-state': 'ON', 'sf-zip': 'M5V 2T6', 'sf-country': 'CA',
    'st-name': 'Mara Quist', 'st-street1': '1 Main Street', 'st-street2': '', 'st-city': 'Vancouver', 'st-state': 'BC', 'st-zip': 'V6B 2W9', 'st-country': 'CA', 'st-phone': '6045550123',
    'sp-qty': '1', 'sp-weight': '0.5', 'sp-weight-unit': 'kg', 'sp-length': '20', 'sp-width': '15', 'sp-height': '2', 'sp-dim-unit': 'cm',
    'sp-order-num': '#LYRI-100001', 'sp-zonos-declaration-id': '',
  });
  $('ship-prefill-dest').dataset.orderNumber = '#LYRI-100001';
});
afterEach(() => { shipping.closeCanadaPostLabelModal(); vi.restoreAllMocks(); });

describe('when Buy Label is offered', () => {
  it('offers it on a real quote, and prices the carrier tile for this parcel only', async () => {
    await quote();
    expect(buyButton().disabled).toBe(false);
    const price = document.querySelector('.ship-carrier[data-carrier="canadapost"] .ship-carrier-price');
    expect(price.textContent).toBe('From 12.32 CAD');
    fill({ 'sp-weight': '2' });
    shipping.renderCarrierTiles();
    expect(price.textContent).toBe('');
  });

  it('forgets a price that comes back after the parcel changed', async () => {
    post.rates = vi.fn(async () => { fill({ 'sp-weight': '3' }); return [{ serviceCode: 'DOM.EP', serviceName: 'Expedited Parcel', totalPrice: 12.32 }]; });
    await quote();
    expect(document.querySelector('.ship-carrier[data-carrier="canadapost"] .ship-carrier-price').textContent).toBe('');
    await buy();
    expect(post.buy).not.toHaveBeenCalled();
    expect(app.toast()).toMatch(/parcel changed/i);
  });

  it.each([
    ['Canada Post is switched off', () => { settings().cpEnabled = false; }, /switched off/],
    ['the account number is missing', () => { settings().cpCustomerNumber = ''; }, /customer number/i],
    ['the return address is blank', () => { fill({ 'sf-street1': '' }); }, /return address|street/i],
  ])('holds it back, with the reason, when %s', async (_name, breakIt, reason) => {
    breakIt();
    await quote();
    expect(buyButton().disabled).toBe(true);
    expect(text(document.querySelector('.cp-buy-blocked'))).toMatch(reason);
    await buy(false);
    expect(post.buy).not.toHaveBeenCalled();
  });

  it('checks the same things again when pressed, in case they changed since the quote', async () => {
    await quote();
    settings().cpEnabled = false;
    await buy();
    expect(app.toast()).toMatch(/switched off/);
    settings().cpEnabled = true;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await buy();
    expect(app.toast()).toMatch(/offline/i);
    expect(post.buy).not.toHaveBeenCalled();
  });

  it('uses the saved return address when the form has not been filled in yet', () => {
    fill({ 'sf-name': '', 'sf-phone': '', 'sf-street1': '', 'sf-city': '', 'sf-state': '', 'sf-zip': '' });
    shipping.renderLiveReadinessChecklist('cp-live-readiness');
    expect(text($('cp-live-readiness'))).toMatch(/Your own .*blank/);
    for (const [k, v] of Object.entries({ name: 'Test Press', phone: '4165550123', street1: '9 Sample Road', city: 'Toronto', state: 'ON', zip: 'M5V 2T6' })) localStorage.setItem(`lm-shippo-origin-${k}`, v);
    shipping.renderLiveReadinessChecklist('cp-live-readiness');
    expect(text($('cp-live-readiness'))).not.toMatch(/Your own .*blank/);
  });
});

describe('the question before money is spent', () => {
  it('says what, where to, how much and on which account, and Cancel buys nothing', async () => {
    await quote();
    const asked = await buy(false);
    expect(asked.title).toBe('Buy this Canada Post label?');
    for (const part of ['Expedited Parcel', 'Mara Quist', '1 Main Street', 'Vancouver, BC, CA V6B 2W9', '$12.32 CAD (quoted)', 'Canada Post 0001234567', 'cannot be undone']) expect(asked.body).toContain(part);
    expect(asked.body).not.toContain('[object Object]');
    expect(post.buy).not.toHaveBeenCalled();
    expect(costs()).toHaveLength(0);
  });

  it('runs one purchase at a time, and lets go of the button after a failure', async () => {
    await quote();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail;
    post.buy = vi.fn(() => new Promise((_, reject) => { fail = reject; }));
    const first = shipping.buyCanadaPostLabelHandler('DOM.EP', 'Expedited Parcel', 12.32, buyButton());
    await app.settle();
    app.answerConfirm(true);
    await app.settle();
    expect(buyButton().disabled).toBe(true);
    await shipping.buyCanadaPostLabelHandler('DOM.EP', 'Expedited Parcel', 12.32, buyButton());
    expect(app.toast()).toMatch(/already running/);
    fail(new Error('No answer'));
    await first;
    expect(post.buy).toHaveBeenCalledTimes(1);
    expect(buyButton().disabled).toBe(false);
    expect(order().shipped).toBeFalsy();
    expect(costs()).toHaveLength(0);
  });

  it('stops for an address the check calls undeliverable', async () => {
    settings().shippoKey = 'shippo_test_x';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ validation_results: { is_valid: false, messages: [{ source: 'x', code: 'Not found', text: 'Address not found' }] } }) })));
    await quote();
    const asked = await buy(false);
    vi.unstubAllGlobals();
    expect(asked.title).toBe('Address check warning');
    expect(post.buy).not.toHaveBeenCalled();
  });
});

describe('what is written down after a real purchase', () => {
  it('books what Canada Post charged, not the quote, on the order and in the costs', async () => {
    await quote();
    await buy();
    expect(order()).toMatchObject({ shipped: true, trackingNumber: '7099999999999998', postagePaid: 13.4, simulated: false, trackingSimulated: false });
    expect(costs()).toHaveLength(1);
    expect(costs()[0]).toMatchObject({ amount: 13.4, baseAmount: 13.4, quotedAmount: 12.32, amountConfirmed: true, simulated: false, cat: 'Shipping & Postage', shippingOrderNumber: '#LYRI-100001', shippingMatchStatus: 'matched' });
    expect(panel()).toContain('Label purchased');
    expect(panel()).toContain('Charged $13.40 CAD');
  });

  it('falls back to the quote, and says so, when Canada Post names no price', async () => {
    post.buy = vi.fn(async () => bought({ postageCharged: undefined }));
    await quote();
    await buy();
    expect(costs()[0]).toMatchObject({ amount: 12.32, amountConfirmed: false });
    expect(panel()).toContain('(quoted)');
  });

  it('warns about a manifest in money, only when one is needed', async () => {
    await quote();
    await buy();
    expect(panel()).not.toMatch(/manifest/i);
    post.buy = vi.fn(async () => bought({ trackingPin: '7099999999999997', manifestRequired: true, manifestSignal: 'required' }));
    order().shipped = false; delete order().trackingNumber; costs().length = 0;
    await quote();
    await buy();
    expect(panel()).toMatch(/needs a manifest before you drop it off/);
    expect(panel()).toMatch(/adds an extra charge/);
  });

  it('marks a practice run as one everywhere it is written', async () => {
    Object.assign(settings(), { cpTestMode: true, cpTestApiKey: 'a'.repeat(32), cpTestApiSecret: 'b'.repeat(32), cpTestCustomerNumber: '0001234567' });
    post.buy = vi.fn(async () => bought({ isSimulated: true, manifestRequired: true, postageCharged: undefined }));
    toUs();
    fill({ 'sp-zonos-declaration-id': DECLARATION });
    await quote();
    await buy();
    expect(order()).toMatchObject({ shipped: true, simulated: true, trackingSimulated: true });
    expect(costs()[0]).toMatchObject({ simulated: true });
    expect(costs()[0].desc).toContain('SANDBOX TEST — not a real charge');
    expect(costs()[0].shippingOrderNumber).toBeFalsy();
    for (const part of ['Test label created', 'nothing was bought and nothing was charged', 'will not scan', 'Practice run — nothing was linked.', 'Do not take this to the counter.']) expect(panel()).toContain(part);
    expect(panel()).not.toMatch(/Label purchased|needs a manifest|duty is prepaid and attached/);
  });
});

describe('a parcel to the United States', () => {
  beforeEach(toUs);

  it.each([
    ['none', ''], ['half of one', '0RD4DPK'],
    ['none, even with a Zonos account', '', () => { settings().zonosAccountKey = 'zonos-account-key-1234567890'; }],
    ['none, even with the old setting off', '', () => { settings().requireZonosUsPrepay = false; }],
  ])('cannot be bought with %s of a Declaration ID', async (_name, id, also) => {
    also?.();
    fill({ 'sp-zonos-declaration-id': id });
    await quote();
    const asked = await buy(false);
    expect(asked.title).toBe('Declaration ID required before buying this label');
    expect(document.activeElement.id).toBe('sp-zonos-declaration-id');
    expect(post.buy).not.toHaveBeenCalled();
  });

  it('tidies a pasted ID, names it in the question and sends it with the label', async () => {
    fill({ 'sp-zonos-declaration-id': '0RD4-DPKRVC1Y9' });
    await quote();
    const asked = await buy();
    expect(asked.body).toContain(`Prepaid · ${DECLARATION}`);
    expect(post.buy.mock.calls[0][0]).toMatchObject({ declarationId: DECLARATION, customs: { declarationId: DECLARATION } });
    expect(order().declarationId).toBe(DECLARATION);
    for (const part of ['U.S. duty is prepaid and attached to this parcel', DECLARATION, '7099999999999998', 'Prepay order history', 'was sent with the label request']) expect(panel()).toContain(part);
    expect(panel()).not.toContain('Canada Post returned this Declaration ID');
  });

  it('says Canada Post returned the ID only when it did', async () => {
    post.buy = vi.fn(async () => bought({ declarationId: DECLARATION, declarationSignal: 'issued' }));
    fill({ 'sp-zonos-declaration-id': DECLARATION });
    await quote();
    await buy();
    expect(panel()).toContain('Canada Post returned this Declaration ID');
  });

  it('calls a complete ID well formed, never ready or accepted', () => {
    shipping.onZonosDeclarationIdInput(DECLARATION);
    expect(text($('tab-shipping'))).toContain('✓ Format OK');
    expect(text($('tab-shipping'))).not.toContain('Declaration ID Ready');
  });
});

describe('the label window', () => {
  const context = { trackingPin: '7099999999999998', labelUrl: 'https://labels.example/1', destination: { name: 'Mara Quist', countryCode: 'CA' }, sender: { name: 'Test Press' } };
  const pdf = () => { const blob = new Blob(['%PDF'], { type: 'application/pdf' }); post.label = vi.fn(async () => ({ kind: 'pdf', mailable: true, blob })); return blob; };

  it('shows nothing rather than a made-up label when none was bought', async () => {
    await shipping.showCanadaPostLabelModal();
    expect($('cp-label-modal-overlay')).toBeNull();
    expect(app.toast()).toMatch(/No label to show yet/);
  });

  it('prints and saves the official label itself', async () => {
    const blob = pdf();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('about:blank');
    await shipping.showCanadaPostLabelModal(context);
    const frame = $('cp-label-frame');
    const print = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { focus() {}, print } });
    const whole = vi.spyOn(window, 'print').mockImplementation(() => {});
    shipping.printCanadaPostLabelModal();
    expect(print).toHaveBeenCalledTimes(1);
    expect(whole).not.toHaveBeenCalled();
    shipping.downloadCanadaPostLabelModal();
    expect(post.saved).toHaveBeenCalledWith(blob, 'canadapost-label-7099999999999998.pdf');
  });

  it('will not print the drawn copy, and names it so it is not taken for the label', async () => {
    await shipping.showCanadaPostLabelModal(context);
    expect(text($('cp-label-status'))).toContain('will not accept it at the counter');
    expect($('cp-label-print-btn').disabled).toBe(true);
    shipping.downloadCanadaPostLabelModal();
    expect(post.saved.mock.calls[0][1]).toBe('canadapost-REFERENCE-COPY-7099999999999998.svg');
  });

  it('closes on Escape, and leaves no key listener behind', async () => {
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    await shipping.showCanadaPostLabelModal(context);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($('cp-label-modal-overlay')).toBeNull();
    const keys = (spy) => spy.mock.calls.filter(([type]) => type === 'keydown').map(([, fn]) => fn);
    expect(keys(removed)).toEqual(expect.arrayContaining(keys(added)));
    added.mockClear();
    await shipping.verifyShippedTrackingPinsHandler();
    expect(keys(added)).toHaveLength(0);
  });
});
