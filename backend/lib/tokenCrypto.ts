import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * AES-256-GCM encryption for LinkedIn OAuth tokens stored in linkedin_connections.
 *
 * Key: LINKEDIN_TOKEN_KEY, 32 random bytes, base64 encoded.
 * Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 *
 * Stored format: "v1:<iv>:<auth tag>:<ciphertext>", each part base64. A fresh random IV is
 * used for every value. Decrypt only on the server, right before calling LinkedIn.
 */

const VERSION = 'v1';

export class TokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenKeyError';
  }
}

function getKey(): Buffer {
  const raw = process.env.LINKEDIN_TOKEN_KEY;
  if (!raw) {
    throw new TokenKeyError('LINKEDIN_TOKEN_KEY is not set. Add it to the backend Vercel project and redeploy.');
  }
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) {
    throw new TokenKeyError(`LINKEDIN_TOKEN_KEY must be 32 random bytes, base64 encoded (got ${key.length} bytes).`);
  }
  return key;
}

export function encryptToken(plain: string): string {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join(':');
}

export function decryptToken(stored: string): string {
  const key = getKey();
  const parts = (stored || '').split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new TokenKeyError('Stored LinkedIn token is not in the expected encrypted format. Please reconnect LinkedIn.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch {
    // Wrong key or tampered data. GCM authentication fails either way.
    throw new TokenKeyError('Could not decrypt the stored LinkedIn token. The key may have changed. Please reconnect LinkedIn.');
  }
}
