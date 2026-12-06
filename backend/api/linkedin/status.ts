import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { requireUser } from '../../lib/verifyAuth';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'POST') {
    try {
      const signedIn = await requireUser(supabase, req, req.body?.userId);
      if ('error' in signedIn) return res.status(signedIn.error.status).json({ error: signedIn.error.message });
      const { userId } = signedIn;
      // Disconnecting removes the tokens AND all LinkedIn analytics we stored.
      // Analytics go first so a failure never leaves data behind with no way to remove it.
      for (const table of ['linkedin_post_metrics', 'linkedin_insights_history', 'linkedin_connections']) {
        const { error } = await supabase.from(table).delete().eq('user_id', userId);
        if (error) {
          console.error('LinkedIn disconnect delete failed:', table, error);
          return res.status(500).json({ error: 'Could not finish disconnecting. Please try again.' });
        }
      }
      return res.json({ success: true });
    } catch (error: any) {
      console.error('LinkedIn disconnect error:', error);
      return res.status(500).json({ error: error.message || 'Failed to disconnect' });
    }
  }

  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const signedIn = await requireUser(supabase, req, req.query.userId as string);
  if ('error' in signedIn) return res.status(signedIn.error.status).json({ error: signedIn.error.message });
  const { userId } = signedIn;

  const { data: conn } = await supabase
    .from('linkedin_connections')
    .select('linkedin_name, linkedin_picture_url, linkedin_member_id, token_expires_at, connected_at')
    .eq('user_id', userId)
    .single();

  if (!conn) return res.json({ connected: false });

  const expired = new Date(conn.token_expires_at) < new Date();

  res.json({
    connected: true,
    expired,
    name: conn.linkedin_name,
    picture: conn.linkedin_picture_url,
    memberId: conn.linkedin_member_id,
    connectedAt: conn.connected_at,
  });
}
