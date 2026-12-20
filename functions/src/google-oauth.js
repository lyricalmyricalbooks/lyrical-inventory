import crypto from 'node:crypto';
import { GOOGLE_OAUTH_SCOPES, PUBLISHER_EMAIL } from './config.js';
import { deletePrivateDoc, readPrivateJson, writeDoc, writePrivateJson } from './store.js';

const AUTH_BASE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

let cachedAccessToken = null;
let cachedAccessExpiry = 0;

export function clearGoogleTokenCache() {
  cachedAccessToken = null;
  cachedAccessExpiry = 0;
}

export async function createGoogleAuthUrl({ clientId, redirectUri, encryptionKey, db }) {
  const state = crypto.randomBytes(24).toString('base64url');
  await writePrivateJson('googleOAuthState', { state, createdAt: Date.now() }, encryptionKey, { db });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    scope: GOOGLE_OAUTH_SCOPES.join(' '),
    login_hint: PUBLISHER_EMAIL,
    state,
  });
  return `${AUTH_BASE}?${params.toString()}`;
}

export async function exchangeGoogleAuthCode({
  code,
  state,
  clientId,
  clientSecret,
  redirectUri,
  encryptionKey,
  db,
  fetchImpl = globalThis.fetch,
}) {
  const storedState = await readPrivateJson('googleOAuthState', encryptionKey, { db });
  if (!storedState || !state || storedState.state !== state || Date.now() - storedState.createdAt > 15 * 60_000) {
    throw new Error('OAuth state check failed or expired. Start connecting again from Cloud Services.');
  }
  await deletePrivateDoc('googleOAuthState', { db });

  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) {
    throw new Error(tok.error_description || tok.error || 'Google token exchange failed.');
  }
  if (!tok.refresh_token) {
    throw new Error('Google did not return a long-lived refresh token. Remove app access in Google Account and reconnect.');
  }

  // Verify connected mailbox matches the publisher account so a personal inbox is never linked by mistake.
  const uRes = await fetchImpl(USERINFO_URL, {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  const info = await uRes.json().catch(() => ({}));
  const email = String(info.email || '').toLowerCase();
  if (!uRes.ok || email !== PUBLISHER_EMAIL) {
    throw new Error(`Please connect ${PUBLISHER_EMAIL} (got ${email || 'unknown account'}).`);
  }

  await writePrivateJson(
    'googleOAuth',
    {
      refreshToken: tok.refresh_token,
      email,
      scope: tok.scope || GOOGLE_OAUTH_SCOPES.join(' '),
      connectedAt: new Date().toISOString(),
    },
    encryptionKey,
    { db },
  );
  await writeDoc(
    'opsState',
    'googleOAuthStatus',
    { connected: true, email, connectedAt: new Date().toISOString(), lastError: '' },
    { db, merge: false },
  );
  cachedAccessToken = tok.access_token;
  cachedAccessExpiry = Date.now() + Math.max(60, Number(tok.expires_in || 3600) - 180) * 1000;
  return { connected: true, email };
}

export async function getGoogleAccessToken({
  clientId,
  clientSecret,
  encryptionKey,
  db,
  fetchImpl = globalThis.fetch,
  forceRefresh = false,
}) {
  const now = Date.now();
  if (!forceRefresh && cachedAccessToken && cachedAccessExpiry > now) {
    return cachedAccessToken;
  }
  const saved = await readPrivateJson('googleOAuth', encryptionKey, { db });
  if (!saved?.refreshToken) {
    throw new Error('Google account is not connected yet. Connect it in Settings › Cloud Services.');
  }
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: saved.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) {
    const errMsg = tok.error_description || tok.error || `HTTP ${res.status}`;
    await writeDoc('opsState', 'googleOAuthStatus', { lastError: errMsg, errorAt: new Date().toISOString() }, { db });
    throw new Error(`Google authorization expired (${errMsg}). Reconnect in Settings › Cloud Services.`);
  }
  cachedAccessToken = tok.access_token;
  cachedAccessExpiry = now + Math.max(60, Number(tok.expires_in || 3600) - 180) * 1000;
  return cachedAccessToken;
}

export async function disconnectGoogleOAuth({ encryptionKey, db, fetchImpl = globalThis.fetch }) {
  try {
    const saved = await readPrivateJson('googleOAuth', encryptionKey, { db });
    if (saved?.refreshToken) {
      await fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(saved.refreshToken)}`, { method: 'POST' }).catch(() => {});
    }
  } catch { /* proceed to clear local copy */ }
  await deletePrivateDoc('googleOAuth', { db });
  await writeDoc(
    'opsState',
    'googleOAuthStatus',
    { connected: false, email: '', connectedAt: '', lastError: '' },
    { db, merge: false },
  );
  clearGoogleTokenCache();
  return { connected: false };
}
