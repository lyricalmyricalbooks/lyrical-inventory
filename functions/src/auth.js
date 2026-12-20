import { getAuth } from 'firebase-admin/auth';
import { PUBLISHER_EMAIL } from './config.js';

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

/**
 * Extracts a Firebase ID token from the Authorization Bearer header,
 * falling back to body.idToken or query.idToken during transition.
 */
export function extractIdToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const bodyToken = req.body && typeof req.body === 'object' ? req.body.idToken : undefined;
  if (typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  const queryToken = req.query ? req.query.idToken : undefined;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  return '';
}

/**
 * Verifies the Firebase ID token on the incoming request.
 */
export async function verifyCaller(req, { authClient } = {}) {
  const token = extractIdToken(req);
  if (!token) {
    throw new AuthError(401, 'Missing authentication token');
  }
  const client = authClient || getAuth();
  try {
    return await client.verifyIdToken(token);
  } catch {
    throw new AuthError(401, 'Invalid or expired authentication token');
  }
}

/**
 * Requires a signed-in caller with a verified email address.
 */
export async function requireVerifiedUser(req, deps = {}) {
  const decoded = await verifyCaller(req, deps);
  if (decoded?.email_verified !== true || !decoded?.email) {
    throw new AuthError(403, 'Verified email required');
  }
  return decoded;
}

/**
 * Requires the verified publisher account.
 */
export async function requirePublisher(req, deps = {}) {
  const decoded = await requireVerifiedUser(req, deps);
  if (String(decoded.email).toLowerCase() !== PUBLISHER_EMAIL) {
    throw new AuthError(403, 'Publisher account required');
  }
  return decoded;
}
