import { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest } from '@vercel/node';
import { setAiContext } from './aiLedger';

export interface AuthCheckResult {
  /** The verified user id from a valid Authorization token, or null if no token was sent. */
  verifiedUserId: string | null;
  /** True if a token WAS sent but failed verification (expired, malformed, revoked). */
  tokenInvalid: boolean;
}

/**
 * Verifies the Authorization: Bearer <token> header against Supabase Auth.
 */
export async function checkAuthToken(supabase: SupabaseClient, req: VercelRequest): Promise<AuthCheckResult> {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return { verifiedUserId: null, tokenInvalid: false };

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return { verifiedUserId: null, tokenInvalid: true };
  return { verifiedUserId: data.user.id, tokenInvalid: false };
}

/**
 * Requires a valid token. If the caller also sent a userId, it must match.
 * Always use the returned userId, never one from the request.
 */
export async function requireUser(
  supabase: SupabaseClient,
  req: VercelRequest,
  bodyUserId?: string,
): Promise<{ userId: string } | { error: { status: number; message: string } }> {
  const auth = await checkAuthToken(supabase, req);
  if (!auth.verifiedUserId) {
    return { error: { status: 401, message: 'Please sign in again to continue.' } };
  }
  if (bodyUserId && bodyUserId !== auth.verifiedUserId) {
    return { error: { status: 403, message: 'Token does not match requested userId' } };
  }
  // Attribute any AI calls this request makes to this person and to the endpoint they called.
  const feature = String(req.query?.action || String(req.url || '').split('?')[0].split('/').pop() || '');
  setAiContext({ userId: auth.verifiedUserId, feature });
  return { userId: auth.verifiedUserId };
}
