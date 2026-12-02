import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { encryptToken } from '../../../lib/tokenCrypto';
import { requireUser } from '../../../lib/verifyAuth';
import { createState, readState } from '../../../lib/linkedinState';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

/**
 * Connect flow:
 * 1. POST { action: 'start' } (signed in) returns the LinkedIn authorize URL.
 * 2. LinkedIn redirects here (GET). We only pass code and state to the website.
 *    Nothing is saved yet.
 * 3. POST { action: 'complete', code, state } (signed in) saves the connection,
 *    only if the signed-in user is the one who started it.
 */
const FINISH_URL = 'https://eclatale.com/linkedin/finish';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { code, state, error: oauthError } = req.query;
    if (oauthError) {
      return res.redirect(302, `https://eclatale.com/dashboard?linkedin=error&message=${encodeURIComponent(String(oauthError))}`);
    }
    if (!code || !state) return res.redirect(302, 'https://eclatale.com/settings');
    // A URL fragment is never sent to a server, so the code stays out of logs.
    const fragment = new URLSearchParams({ code: String(code), state: String(state) }).toString();
    return res.redirect(302, `${FINISH_URL}#${fragment}`);
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const signedIn = await requireUser(supabase, req);
  if ('error' in signedIn) return res.status(signedIn.error.status).json({ error: signedIn.error.message });
  const { userId } = signedIn;
  const { action, code, state } = req.body || {};

  if (action === 'start') {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: process.env.LINKEDIN_CLIENT_ID!,
      redirect_uri: process.env.LINKEDIN_REDIRECT_URI!,
      state: createState(userId),
      scope: ['openid', 'profile', 'email', 'w_member_social'].join(' '),
    });
    return res.json({ url: `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}` });
  }

  if (action !== 'complete' || !code || !state) return res.status(400).json({ error: 'Missing code or state' });
  if (readState(String(state)) !== userId) {
    return res.status(403).json({ error: 'This LinkedIn link has expired or was started from another account. Please connect again from Settings.' });
  }

  try {
    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code: String(code),
      client_id: process.env.LINKEDIN_CLIENT_ID!,
      client_secret: process.env.LINKEDIN_CLIENT_SECRET!,
      redirect_uri: process.env.LINKEDIN_REDIRECT_URI!,
    });

    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenParams.toString(),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      console.error('Token exchange failed:', err);
      return res.status(502).json({ error: 'LinkedIn did not accept the connection. Please try again.' });
    }

    const tokenData: any = await tokenRes.json();
    const accessToken = tokenData.access_token;
    const refreshToken = tokenData.refresh_token || null;
    const expiresIn = tokenData.expires_in || 5184000;
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    const profileRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    let linkedinName = '';
    let linkedinPicture = '';
    let linkedinMemberId = '';

    if (profileRes.ok) {
      const profile: any = await profileRes.json();
      linkedinMemberId = profile.sub || '';
      linkedinName = profile.name || '';
      linkedinPicture = profile.picture || '';
    }

    if (!linkedinMemberId) {
      return res.status(502).json({ error: 'LinkedIn did not return your profile. Please try again.' });
    }

    // Encrypt before storing. A missing or bad key must fail loudly, never fall back to plaintext.
    let encAccess: string;
    let encRefresh: string | null;
    try {
      encAccess = encryptToken(accessToken);
      encRefresh = refreshToken ? encryptToken(refreshToken) : null;
    } catch (e: any) {
      console.error('LinkedIn token encryption failed:', e?.message);
      return res.status(500).json({ error: 'Server is missing its token encryption key. Please contact info@eclatale.com.' });
    }

    const { error: saveError } = await supabase.from('linkedin_connections').upsert({
      user_id: userId,
      linkedin_member_id: linkedinMemberId,
      linkedin_name: linkedinName,
      linkedin_picture_url: linkedinPicture,
      access_token: encAccess,
      refresh_token: encRefresh,
      token_expires_at: tokenExpiresAt,
      updated_at: new Date().toISOString(),
    });
    if (saveError) {
      console.error('LinkedIn connection save failed:', saveError.message);
      return res.status(500).json({ error: 'Could not save your LinkedIn connection. Please try again.' });
    }

    return res.json({ success: true });
  } catch (error: any) {
    console.error('LinkedIn callback error:', error);
    return res.status(500).json({ error: 'Could not connect LinkedIn. Please try again.' });
  }
}
