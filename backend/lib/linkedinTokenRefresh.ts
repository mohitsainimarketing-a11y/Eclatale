import { SupabaseClient } from '@supabase/supabase-js';
import { encryptToken, decryptToken, TokenKeyError } from './tokenCrypto';

interface LinkedInConnection {
  id: string;
  user_id: string;
  linkedin_member_id: string;
  access_token: string;
  refresh_token: string | null;
  token_expires_at: string;
}

export async function getValidToken(
  supabase: SupabaseClient,
  userId: string
): Promise<{ token: string; memberId: string } | { error: string }> {
  const { data: conn } = await supabase
    .from('linkedin_connections')
    .select('*')
    .eq('user_id', userId)
    .single();

  if (!conn) return { error: 'LinkedIn not connected. Please connect your account first.' };

  const expiresAt = new Date(conn.token_expires_at);
  const now = new Date();
  const fiveMinBuffer = 5 * 60 * 1000;

  // Tokens are stored encrypted (AES-256-GCM). Decrypt here, server-side only.
  let accessToken: string;
  let refreshToken: string | null = null;
  try {
    accessToken = decryptToken(conn.access_token);
    if (conn.refresh_token) refreshToken = decryptToken(conn.refresh_token);
  } catch (e: any) {
    console.error('LinkedIn token decrypt failed:', e?.message);
    return { error: e instanceof TokenKeyError ? e.message : 'Could not read the stored LinkedIn token. Please reconnect.' };
  }

  if (expiresAt.getTime() - now.getTime() > fiveMinBuffer) {
    return { token: accessToken, memberId: conn.linkedin_member_id };
  }

  if (!refreshToken) {
    return { error: 'LinkedIn token expired and no refresh token available. Please reconnect.' };
  }

  try {
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: process.env.LINKEDIN_CLIENT_ID!,
      client_secret: process.env.LINKEDIN_CLIENT_SECRET!,
    });

    const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!res.ok) {
      return { error: 'LinkedIn token refresh failed. Please reconnect your account.' };
    }

    const data: any = await res.json();
    const newExpiry = new Date(Date.now() + data.expires_in * 1000).toISOString();

    await supabase.from('linkedin_connections').update({
      access_token: encryptToken(data.access_token),
      refresh_token: encryptToken(data.refresh_token || refreshToken),
      token_expires_at: newExpiry,
      updated_at: new Date().toISOString(),
    }).eq('user_id', userId);

    return { token: data.access_token, memberId: conn.linkedin_member_id };
  } catch (e: any) {
    if (e instanceof TokenKeyError) return { error: e.message };
    return { error: 'Failed to refresh LinkedIn token. Please reconnect.' };
  }
}
