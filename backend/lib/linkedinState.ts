import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Signed OAuth state for the LinkedIn connect flow. It records which signed-in
 * user started the flow, so it cannot be forged or edited. The finishing step
 * also requires that same user to be signed in, so a connect link sent to
 * someone else cannot attach their LinkedIn to the sender's account.
 */

const TTL_MS = 10 * 60 * 1000;

function sign(payload: string): Buffer {
  const secret = process.env.LINKEDIN_CLIENT_SECRET;
  if (!secret) throw new Error('LINKEDIN_CLIENT_SECRET is not set');
  return createHmac('sha256', secret).update(`eclatale-linkedin-state:${payload}`).digest();
}

export function createState(userId: string): string {
  const payload = Buffer.from(JSON.stringify({
    u: userId,
    e: Date.now() + TTL_MS,
    n: randomBytes(8).toString('hex'),
  })).toString('base64url');
  return `${payload}.${sign(payload).toString('base64url')}`;
}

/** The user id inside a genuine, unexpired state, otherwise null. */
export function readState(state: string): string | null {
  const [payload, signature, extra] = String(state).split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = sign(payload);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof data.u === 'string' && typeof data.e === 'number' && data.e > Date.now() ? data.u : null;
  } catch {
    return null;
  }
}
