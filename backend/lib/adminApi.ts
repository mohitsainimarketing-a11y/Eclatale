import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAdmin, logAdminAction } from './adminAuth';

const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

async function count(q: PromiseLike<{ count: number | null; error: any }>): Promise<number> {
  const { count: c, error } = await q;
  if (error) throw new Error(error.message);
  return c || 0;
}

async function overview(supabase: SupabaseClient) {
  const head = { count: 'exact' as const, head: true };
  const [users, signups7, signups30, active7, active30, paying, published, failedEmails7, sentEmails7] = await Promise.all([
    count(supabase.from('profiles').select('id', head)),
    count(supabase.from('profiles').select('id', head).gte('created_at', dayAgo(7))),
    count(supabase.from('profiles').select('id', head).gte('created_at', dayAgo(30))),
    count(supabase.from('profiles').select('id', head).gte('last_active_at', dayAgo(7))),
    count(supabase.from('profiles').select('id', head).gte('last_active_at', dayAgo(30))),
    count(supabase.from('profiles').select('id', head).in('subscription_status', ['active', 'trialing', 'past_due'])),
    count(supabase.from('posts').select('id', head).eq('status', 'published')),
    count(supabase.from('email_log').select('id', head).neq('status', 'sent').gte('sent_at', dayAgo(7))),
    count(supabase.from('email_log').select('id', head).gte('sent_at', dayAgo(7))),
  ]);
  return {
    users, signups: { d7: signups7, d30: signups30 }, active: { wau: active7, mau: active30 },
    payingUsers: paying, postsPublished: published,
    emails7d: { sent: sentEmails7, failed: failedEmails7 },
    // Only published posts count toward any metric. Drafts are never included.
    note: 'Phase 0 snapshot. Trend charts, MRR and AI cost arrive in Phase 1 and 2.',
  };
}

async function auditList(supabase: SupabaseClient, q: Record<string, any>) {
  const page = Math.max(0, Number(q.page) || 0);
  const size = Math.min(100, Math.max(1, Number(q.pageSize) || 50));
  let query = supabase.from('admin_audit_log').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(page * size, page * size + size - 1);
  if (q.action) query = query.eq('action', String(q.action));
  if (q.adminId) query = query.eq('admin_id', String(q.adminId));
  const { data, count: total, error } = await query;
  if (error) throw new Error(error.message);
  return { rows: data || [], total: total || 0, page, pageSize: size };
}

/**
 * One entry point for the admin API: POST /api/admin/api with { op, ...params }.
 * It lives inside the existing multiplexer, so it adds no serverless function.
 */
export async function handleAdminApi(supabase: SupabaseClient, req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const body = (req.method === 'POST' ? req.body : {}) || {};
  const op = String(body.op || req.query.op || '');

  const auth = await requireAdmin(supabase, req, op, { requireMfa: op !== 'me' });
  if (!auth.ok) return res.status(auth.status).json({ error: auth.message, code: auth.code });
  const { ctx } = auth;

  try {
    if (op === 'me') {
      const aalOk = (await requireAdmin(supabase, req, 'me')).ok; // true only when the token is aal2
      return res.json({ userId: ctx.userId, role: ctx.role, mfaVerified: aalOk });
    }
    if (op === 'overview') return res.json(await overview(supabase));
    if (op === 'audit-list') return res.json(await auditList(supabase, body));
    return res.status(400).json({ error: 'Unknown operation', code: 'bad_op' });
  } catch (e: any) {
    return res.status(500).json({ error: 'Admin request failed', code: 'server_error', detail: String(e?.message || e).slice(0, 200) });
  }
}

export { logAdminAction };
