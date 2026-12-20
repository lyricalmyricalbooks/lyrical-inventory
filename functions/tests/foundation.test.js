import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret } from '../src/crypto.js';
import { applyCors } from '../src/cors.js';
import {
  AuthError,
  extractIdToken,
  requireVerifiedUser,
  requirePublisher,
} from '../src/auth.js';
import { PUBLISHER_EMAIL, REGION } from '../src/config.js';
import { createApiStatusHandler } from '../src/index.js';

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: undefined,
    headers,
    setHeader(k, v) {
      headers[k] = v;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(obj) {
      res.body = obj;
      return res;
    },
    send(text) {
      res.body = text;
      return res;
    },
  };
  return res;
}

describe('crypto.js', () => {
  it('round-trips plaintext with AES-256-GCM', () => {
    const key = 'test-encryption-key-material';
    const ciphertext = encryptSecret('refresh-token-12345', key);
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(decryptSecret(ciphertext, key)).toBe('refresh-token-12345');
  });

  it('rejects tampered ciphertext or auth tag', () => {
    const key = 'test-encryption-key-material';
    const ciphertext = encryptSecret('secret-value', key);
    const parts = ciphertext.split(':');
    const tamperedCt = Buffer.from(parts[3], 'base64');
    tamperedCt[0] ^= 0xff;
    parts[3] = tamperedCt.toString('base64');
    expect(() => decryptSecret(parts.join(':'), key)).toThrow();
  });

  it('rejects missing key material', () => {
    expect(() => encryptSecret('abc', '')).toThrow(/Missing encryption key/);
    expect(() => decryptSecret('v1:a:b:c', '')).toThrow(/Missing encryption key/);
  });
});

describe('cors.js', () => {
  it('allows production GitHub Pages and Firebase Hosting origins', () => {
    for (const origin of [
      'https://lyricalmyricalbooks.github.io',
      'https://lyricalmyrical-37c46.web.app',
      'https://lyricalmyrical-37c46.firebaseapp.com',
    ]) {
      const res = createMockRes();
      const handled = applyCors({ method: 'GET', headers: { origin } }, res, { isDev: false });
      expect(handled).toBe(false);
      expect(res.headers['Access-Control-Allow-Origin']).toBe(origin);
      expect(res.headers.Vary).toBe('Origin');
    }
  });

  it('blocks unknown origins', () => {
    const res = createMockRes();
    applyCors(
      { method: 'GET', headers: { origin: 'https://evil.example' } },
      res,
      { isDev: true },
    );
    expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('allows localhost only in emulator/dev mode', () => {
    const prodRes = createMockRes();
    applyCors(
      { method: 'GET', headers: { origin: 'http://localhost:5173' } },
      prodRes,
      { isDev: false },
    );
    expect(prodRes.headers['Access-Control-Allow-Origin']).toBeUndefined();

    const devRes = createMockRes();
    applyCors(
      { method: 'GET', headers: { origin: 'http://localhost:5173' } },
      devRes,
      { isDev: true },
    );
    expect(devRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:5173');
  });

  it('handles OPTIONS preflight with 204', () => {
    const res = createMockRes();
    const handled = applyCors(
      { method: 'OPTIONS', headers: { origin: 'https://lyricalmyricalbooks.github.io' } },
      res,
      { isDev: false },
    );
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(204);
  });
});

describe('auth.js', () => {
  it('extracts token from Bearer header, body, or query in priority order', () => {
    expect(
      extractIdToken({
        headers: { authorization: 'Bearer header-tok' },
        body: { idToken: 'body-tok' },
        query: { idToken: 'query-tok' },
      }),
    ).toBe('header-tok');
    expect(extractIdToken({ headers: {}, body: { idToken: 'body-tok' } })).toBe('body-tok');
    expect(extractIdToken({ headers: {}, query: { idToken: 'query-tok' } })).toBe('query-tok');
    expect(extractIdToken({ headers: {} })).toBe('');
  });

  it('rejects missing token with 401', async () => {
    await expect(requireVerifiedUser({ headers: {} }, { authClient: { verifyIdToken: async () => ({}) } }))
      .rejects.toMatchObject({ status: 401 });
  });

  it('rejects unverified email with 403', async () => {
    const authClient = { verifyIdToken: async () => ({ email: PUBLISHER_EMAIL, email_verified: false }) };
    await expect(
      requireVerifiedUser({ headers: { authorization: 'Bearer tok' } }, { authClient }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('allows verified non-publisher on requireVerifiedUser but rejects on requirePublisher', async () => {
    const authClient = { verifyIdToken: async () => ({ email: 'author@example.com', email_verified: true }) };
    const req = { headers: { authorization: 'Bearer tok' } };

    const caller = await requireVerifiedUser(req, { authClient });
    expect(caller.email).toBe('author@example.com');

    await expect(requirePublisher(req, { authClient })).rejects.toBeInstanceOf(AuthError);
    await expect(requirePublisher(req, { authClient })).rejects.toMatchObject({ status: 403 });
  });

  it('allows verified publisher on requirePublisher', async () => {
    const authClient = { verifyIdToken: async () => ({ email: PUBLISHER_EMAIL, email_verified: true }) };
    const caller = await requirePublisher({ headers: { authorization: 'Bearer tok' } }, { authClient });
    expect(caller.email).toBe(PUBLISHER_EMAIL);
  });
});

describe('apiStatus handler', () => {
  it('returns anonymous health status on GET /', async () => {
    const handler = createApiStatusHandler();
    const res = createMockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      service: 'lyrical-cloud-functions',
      runtime: 'nodejs24',
      region: REGION,
      capabilities: {
        phase0Foundation: true,
        cloudFunctionsV2: true,
        sheetsOutbox: true,
        idempotency: true,
        proxyCanadaPost: true,
        plaidBank: true,
        receiptExtraction: true,
      },
    });
  });

  it('validates publisher auth on GET /?checkAuth=1', async () => {
    const handler = createApiStatusHandler({
      authClient: {
        verifyIdToken: async () => ({ email: PUBLISHER_EMAIL, email_verified: true }),
      },
    });
    const res = createMockRes();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer valid' }, query: { checkAuth: '1' } },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, role: 'publisher', email: PUBLISHER_EMAIL });
  });

  it('returns 401 when checkAuth=1 has no token and 403 for non-publisher', async () => {
    const handler401 = createApiStatusHandler({
      authClient: { verifyIdToken: async () => ({}) },
    });
    const res401 = createMockRes();
    await handler401({ method: 'GET', headers: {}, query: { checkAuth: '1' } }, res401);
    expect(res401.statusCode).toBe(401);

    const handler403 = createApiStatusHandler({
      authClient: { verifyIdToken: async () => ({ email: 'author@example.com', email_verified: true }) },
    });
    const res403 = createMockRes();
    await handler403(
      { method: 'GET', headers: { authorization: 'Bearer author-tok' }, query: { checkAuth: '1' } },
      res403,
    );
    expect(res403.statusCode).toBe(403);
  });
});
