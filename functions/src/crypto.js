import crypto from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const VERSION = 'v1';

function deriveKey(keyMaterial) {
  if (!keyMaterial || typeof keyMaterial !== 'string' || !keyMaterial.trim()) {
    throw new Error('Missing encryption key material');
  }
  return crypto.createHash('sha256').update(keyMaterial, 'utf8').digest();
}

/**
 * Encrypts a UTF-8 plaintext string using AES-256-GCM.
 * Format: v1:<iv_b64>:<tag_b64>:<ct_b64>
 */
export function encryptSecret(plaintext, keyMaterial) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Plaintext must be a non-empty string');
  }
  const key = deriveKey(keyMaterial);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/**
 * Decrypts a payload produced by encryptSecret().
 * Throws on missing key, malformed payload, or tampered ciphertext/tag.
 */
export function decryptSecret(payload, keyMaterial) {
  const key = deriveKey(keyMaterial);
  if (typeof payload !== 'string') {
    throw new Error('Encrypted payload must be a string');
  }
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Malformed encrypted payload');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ct = Buffer.from(parts[3], 'base64');
  if (iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error('Malformed encrypted payload parameters');
  }
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}
