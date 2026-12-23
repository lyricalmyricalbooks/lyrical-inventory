import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const CANONICAL_CALLBACK = 'https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/googleAuth/callback';

const mocks = vi.hoisted(() => ({
  requirePublisher: vi.fn(async () => ({ email: 'lyricalmyricalbooks@gmail.com' })),
  createGoogleAuthUrl: vi.fn(async ({ clientId, redirectUri }) => {
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state: 'test-state' });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }),
  exchangeGoogleAuthCode: vi.fn(async () => ({ connected: true, email: 'lyricalmyricalbooks@gmail.com' })),
  disconnectGoogleOAuth: vi.fn(async () => ({ connected: false })),
}));

vi.mock('../src/auth.js', () => ({
  requirePublisher: mocks.requirePublisher,
}));

vi.mock('../src/google-oauth.js', () => ({
  createGoogleAuthUrl: mocks.createGoogleAuthUrl,
  exchangeGoogleAuthCode: mocks.exchangeGoogleAuthCode,
  getGoogleAccessToken: vi.fn(),
  disconnectGoogleOAuth: mocks.disconnectGoogleOAuth,
}));

vi.mock('../src/secrets.js', () => {
  const secret = (val) => ({ value: () => val });
  return {
    GEMINI_API_KEY: secret('test-gemini'),
    OPENROUTER_API_KEY: secret('test-openrouter'),
    PLAID_CLIENT_ID: secret('test-plaid-id'),
    PLAID_SECRET: secret('test-plaid-secret'),
    MAIL_API_KEY: null,
    GOOGLE_OAUTH_CLIENT_ID: secret('test-client-id'),
    GOOGLE_OAUTH_CLIENT_SECRET: secret('test-client-secret'),
    TOKEN_ENCRYPTION_KEY: secret('test-encryption-key-32-chars-minimum'),
  };
});

import { googleAuth } from '../src/index.js';
import { GOOGLE_AUTH_CALLBACK_URL } from '../src/config.js';

function makeRes() {
  const headers = {};
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = headers;
  res.body = undefined;
  res.headersSent = false;
  res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
  res.getHeader = (k) => headers[k.toLowerCase()];
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; res.headersSent = true; res.emit('finish'); return res; };
  res.send = (payload) => { res.body = payload; res.headersSent = true; res.emit('finish'); return res; };
  res.end = (payload) => { if (payload !== undefined) res.body = payload; res.headersSent = true; res.emit('finish'); return res; };
  return res;
}

describe('googleAuth HTTP handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts OAuth using the canonical callback URL even behind a Cloud Run host', async () => {
    expect(GOOGLE_AUTH_CALLBACK_URL).toBe(CANONICAL_CALLBACK);

    const req = {
      method: 'POST',
      path: '/',
      headers: {
        host: 'googleauth-bhfe23m4nq-uc.a.run.app',
        origin: 'https://lyricalmyricalbooks.github.io',
        authorization: 'Bearer fake-id-token',
      },
      body: { op: 'start' },
      query: {},
    };
    const res = makeRes();

    await googleAuth(req, res);

    expect(mocks.requirePublisher).toHaveBeenCalledWith(req);
    expect(res.statusCode).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(mocks.createGoogleAuthUrl).toHaveBeenCalledWith({
      clientId: 'test-client-id',
      redirectUri: CANONICAL_CALLBACK,
      encryptionKey: 'test-encryption-key-32-chars-minimum',
    });
    const authUrl = new URL(res.body.url);
    expect(authUrl.searchParams.get('redirect_uri')).toBe(CANONICAL_CALLBACK);
  });

  it('exchanges the OAuth callback using the exact same canonical callback URL', async () => {
    const req = {
      method: 'GET',
      path: '/callback',
      headers: {
        host: 'googleauth-bhfe23m4nq-uc.a.run.app',
      },
      query: { code: 'sample-code', state: 'sample-state' },
      body: {},
    };
    const res = makeRes();

    await googleAuth(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Connected');
    expect(mocks.exchangeGoogleAuthCode).toHaveBeenCalledWith({
      code: 'sample-code',
      state: 'sample-state',
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      redirectUri: CANONICAL_CALLBACK,
      encryptionKey: 'test-encryption-key-32-chars-minimum',
    });
  });

  it('keeps localhost emulator callback URLs on localhost', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', 'true');
    const req = {
      method: 'POST',
      path: '/',
      headers: {
        host: '127.0.0.1:5001',
        origin: 'http://127.0.0.1:5173',
        authorization: 'Bearer fake-id-token',
      },
      body: { op: 'start' },
      query: {},
    };
    const res = makeRes();

    await googleAuth(req, res);

    expect(res.statusCode).toBe(200);
    expect(mocks.createGoogleAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
      redirectUri: 'http://127.0.0.1:5001/lyricalmyrical-37c46/us-central1/googleAuth/callback',
    }));
    vi.unstubAllEnvs();
  });
});
