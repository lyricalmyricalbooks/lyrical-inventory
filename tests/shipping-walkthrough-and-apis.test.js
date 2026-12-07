import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('Shipping APIs, Proxy Sync & Walkthrough Fixes', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = origFetch;
    localStorage.clear();
  });

  it('inspectCanadaPostCredentials accepts valid 32-char OAuth Client IDs without inverted warning', async () => {
    const { inspectCanadaPostCredentials } = await import('../src/lib/carriers/canadapost.js');
    const res = inspectCanadaPostCredentials({
      apiKey: '1ed63baea3162824ee820aa20130a893',
      apiSecret: 'super-secret-value-1234',
      customerNumber: '0001298882',
    });
    expect(res.ok).toBe(true);
    expect(res.findings).toEqual([]);
  });

  it('parseCanadaPostShipmentResponse and parseCanadaPostTrackingSummary read flat messages[]', async () => {
    const { parseCanadaPostShipmentResponse, parseCanadaPostTrackingSummary } = await import('../src/lib/carriers/canadapost.js');
    const flatError = JSON.stringify({
      messages: [{ code: '1128', description: 'Postal code is invalid' }],
    });
    expect(() => parseCanadaPostShipmentResponse(flatError)).toThrow('Canada Post [1128]: Postal code is invalid');
    expect(() => parseCanadaPostTrackingSummary(flatError)).toThrow('Canada Post [1128]: Postal code is invalid');
  });

  it('buildNonContractShipmentJson preserves explicit SupplierAccount settlementInfo', async () => {
    const { buildNonContractShipmentJson } = await import('../src/lib/carriers/canadapost.js');
    const json = JSON.parse(buildNonContractShipmentJson({
      serviceCode: 'DOM.EP',
      sender: { name: 'Shop', company: 'Shop', phone: '4165550100', address1: '1 Main', city: 'Toronto', state: 'ON', postalCode: 'M5V2T6', country: 'CA' },
      destination: { name: 'Buyer', address1: '2 Oak', city: 'Ottawa', state: 'ON', postalCode: 'K1A0B1', country: 'CA' },
      parcel: { weightKg: 0.5 },
      customerNumber: '0001298882',
      intendedMethodOfPayment: 'SupplierAccount',
      paidByCustomer: '0009998887',
    }));
    expect(json.deliverySpec.settlementInfo.intendedMethodOfPayment).toBe('SupplierAccount');
    expect(json.deliverySpec.settlementInfo.paidByCustomer).toBe('0009998887');
  });

  it('fetchCanadaPostLabelArtifact rejects non-2xx Apps Script base64 error bodies', async () => {
    localStorage.setItem('lm-sheets-url', 'https://script.google.com/macros/s/test/exec');
    const { fetchCanadaPostLabelArtifact } = await import('../src/lib/carriers/canadapost.js');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: false,
        status: 404,
        base64: btoa('{"messages":[{"code":"404","description":"Not found"}]}'),
        mime: 'application/json',
      }),
    });
    const out = await fetchCanadaPostLabelArtifact({
      labelUrl: 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/shipping/v1/artifacts/abc/shipping/art123/0',
      apiKey: '1ed63baea3162824ee820aa20130a893',
      apiSecret: 'secret',
      shipmentContext: { trackingPin: '1234567890123456', sender: { name: 'Shop' }, destination: { name: 'Buyer' } },
    });
    expect(out?.mailable).toBe(false);
    expect(out?.kind).toBe('svg');
  });

  it('transmitCanadaPostShipments posts to /manifests and returns manifestId + artifactUrl', async () => {
    localStorage.setItem('lm-sheets-url', 'https://script.google.com/macros/s/test/exec');
    const { transmitCanadaPostShipments } = await import('../src/lib/carriers/canadapost.js');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        status: 200,
        json: JSON.stringify({
          manifestId: 'MAN-999',
          links: [{ rel: 'artifact', href: 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/shipping/v1/artifacts/1/manifest/999/0' }],
        }),
      }),
    });
    const res = await transmitCanadaPostShipments({
      customerNumber: '0001298882',
      requestedShippingPoint: 'M5V 2T6',
      apiKey: '1ed63baea3162824ee820aa20130a893',
      apiSecret: 'secret',
      isTest: true,
    });
    expect(res.ok).toBe(true);
    expect(res.manifestId).toBe('MAN-999');
    expect(res.artifactUrl).toContain('/manifest/999/0');
  });

  it('voidCanadaPostShipment sends DELETE to the shipment endpoint', async () => {
    localStorage.setItem('lm-sheets-url', 'https://script.google.com/macros/s/test/exec');
    const { voidCanadaPostShipment } = await import('../src/lib/carriers/canadapost.js');
    global.fetch = vi.fn(async (url) => {
      if (String(url).startsWith('/api/')) {
        return { ok: false, status: 404, text: async () => '<html>Not Found</html>' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, status: 204, json: '' }),
      };
    });
    const res = await voidCanadaPostShipment({
      shipmentId: 'SHIP-42',
      trackingPin: '1234567890',
      customerNumber: '0001298882',
      apiKey: '1ed63baea3162824ee820aa20130a893',
      apiSecret: 'secret',
      isTest: true,
    });
    expect(res.voided).toBe(true);
    const gasCall = global.fetch.mock.calls.find(([u]) => String(u).includes('script.google.com'));
    expect(gasCall).toBeTruthy();
    const body = JSON.parse(gasCall[1].body);
    expect(body.payload.method).toBe('DELETE');
    expect(body.payload.endpoint).toContain('/shipments/SHIP-42');
  });

  it('executeZonosGraphQL surfaces proxy GraphQL errors instead of masking with Failed to fetch', async () => {
    localStorage.setItem('lm-sheets-url', 'https://script.google.com/macros/s/test/exec');
    const { calculateZonosLandedCost } = await import('../src/lib/zonos.js');
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('api.zonos.com')) throw new TypeError('Failed to fetch');
      if (String(url).startsWith('/api/')) return { ok: false, status: 404, json: async () => null };
      return {
        ok: true,
        status: 200,
        json: async () => ({ errors: [{ message: 'Invalid credentialToken' }] }),
      };
    });

    await expect(calculateZonosLandedCost({
      apiKey: 'bad_token',
      origin: { country: 'CA', state: 'ON', postalCode: 'M5V2T6' },
      destination: { country: 'US', state: 'NY', postalCode: '10001' },
      items: [{ name: 'Book', amount: 25, quantity: 1 }],
    })).rejects.toThrow('Invalid credentialToken');
  });

  it('unshipOrderForRefund unships when tracking matches and preserves replacement tracking when blank', async () => {
    const { unshipOrderForRefund } = await import('../src/lib/carriers/label-refunds.js');
    const matching = { shipped: true, shippedDate: '2026-12-01', trackingNumber: 'TRACK123' };
    expect(unshipOrderForRefund(matching, 'TRACK123')).toBe(true);
    expect(matching.shipped).toBe(false);
    expect(matching.trackingNumber).toBe('');

    const replaced = { shipped: true, shippedDate: '2026-12-01', trackingNumber: 'NEW123' };
    expect(unshipOrderForRefund(replaced, '')).toBe(false);
    expect(replaced.shipped).toBe(true);
    expect(replaced.trackingNumber).toBe('NEW123');
  });
});
