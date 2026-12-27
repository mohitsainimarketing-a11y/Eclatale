import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest } from '@vercel/node';
import { checkAuthToken } from './verifyAuth';

export type AccessRole = 'user' | 'admin' | 'support';

export interface AdminContext {
  userId: string;
  role: 'admin' | 'support';
  ip: string;
  userAgent: string;
  token: string;
}

export type AdminAuthResult =
  | { ok: true; ctx: AdminContext }
  | { ok: false; status: number; code: string; message: string };

/** Which roles may call which admin operation. Anything not listed is admin only. */
export const OP_ROLES: Record<string, AccessRole[]> = {
  me: ['admin', 'support'],
  overview: ['admin', 'support'],
  'audit-list': ['admin'],
  'users-list': ['admin', 'support'],
  'user-detail': ['admin', 'support'],
  'note-add': ['admin', 'support'],
  'tag-add': ['admin', 'support'],
  'tag-remove': ['admin', 'support'],
  'emails-list': ['admin', 'support'],
  'queue-list': ['admin', 'support'],
  'queue-cancel': ['admin'],
  health: ['admin', 'support'],
  traffic: ['admin', 'support'],
  'ai-cost': ['admin'],
  revenue: ['admin'],
  'flags-list': ['admin'],
  'announcements-list': ['admin'],
  'health-overview': ['admin'],
  'alerts-list': ['admin'],
  'security-review': ['admin'],
  'user-sign-out': ['admin'],
  'alert-ack': ['admin'],
  'alert-mute': ['admin'],
  'alerts-check-now': ['admin'],
  'health-trend': ['admin'],
  'ai-quality': ['admin'],
  'nightly-run': ['admin'],
  'heavy-editor-min-set': ['admin'],
  'segments-summary': ['admin'],
  'segment-members': ['admin'],
  cohorts: ['admin'],
  'announcement-save': ['admin'],
  'announcement-delete': ['admin'],
  'flag-save': ['admin'],
  'flag-delete': ['admin'],
  'plans-view': ['admin'],
  'feedback-overview': ['admin'],
  'feedback-list': ['admin'],
  'feedback-themes-refresh': ['admin'],
  'ai-budget-set': ['admin'],
  'ai-caps-set': ['admin'],
  trends: ['admin', 'support'],
  'inbox-list': ['admin', 'support'],
  'inbox-status': ['admin', 'support'],
  'inbox-draft': ['admin', 'support'],
  'inbox-reply': ['admin', 'support'],
  'saved-reply-add': ['admin'],
  'requests-list': ['admin'],
  'request-create': ['admin'],
  'request-status': ['admin'],
  'data-export': ['admin'],
  'subscribers-list': ['admin'],
  'campaigns-list': ['admin'],
  'campaign-save': ['admin'],
  'campaign-preview': ['admin'],
  'campaign-test': ['admin'],
  'campaign-schedule': ['admin'],
  'campaign-cancel': ['admin'],
  'cron-set-active': ['admin'],
  'cron-run': ['admin'],
  'user-resend-welcome': ['admin', 'support'],
  // Everything below is admin only (also the default for any operation not listed).
  'user-plan': ['admin'],
  'user-trial-extend': ['admin'],
  'user-suspend': ['admin'],
  'user-unsuspend': ['admin'],
  'user-set-role': ['admin'],
  'user-delete-preview': ['admin'],
  'user-delete': ['admin'],
};

/** True when the token carries a second factor sign in made within the last `seconds`. */
export function recentMfa(token: string, seconds = 300, now = Date.now()): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64').toString('utf8'));
    return (payload.amr || []).some((a: any) => a?.method === 'totp' && now / 1000 - Number(a.timestamp) <= seconds);
  } catch {
    return false;
  }
}

/** Reads the authenticator assurance level from a token the server has already verified. */
export function aalFromToken(token: string): string {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64').toString('utf8'));
    return String(payload.aal || 'aal1');
  } catch {
    return 'aal1';
  }
}

export function clientIp(req: VercelRequest): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.headers['x-real-ip'] || '') || 'unknown';
}

// Best effort limiter, per server instance. Slows scripted abuse; not a security boundary on its own.
const hits = new Map<string, number[]>();
export function rateLimited(key: string, max = 60, windowMs = 60_000, now = Date.now()): boolean {
  const recent = (hits.get(key) || []).filter(t => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) for (const k of hits.keys()) { if (!(hits.get(k) || []).some(t => now - t < windowMs)) hits.delete(k); }
  return recent.length > max;
}

/**
 * Every admin call goes through here. It verifies the JWT with Supabase, reads the role from the
 * database with the service role (never from anything the client sent), requires a second factor
 * (aal2), and rate limits. Fails closed.
 */
export async function requireAdmin(
  supabase: SupabaseClient,
  req: VercelRequest,
  op: string,
  opts: { requireMfa?: boolean } = {},
): Promise<AdminAuthResult> {
  const allowed = OP_ROLES[op] || ['admin'];
  const auth = await checkAuthToken(supabase, req);
  if (!auth.verifiedUserId) return { ok: false, status: 401, code: 'unauthenticated', message: 'Please sign in again.' };

  const ip = clientIp(req);
  if (rateLimited(`admin:${auth.verifiedUserId}`) || rateLimited(`admin-ip:${ip}`, 200)) {
    return { ok: false, status: 429, code: 'rate_limited', message: 'Too many requests. Slow down.' };
  }

  const { data: profile } = await supabase.from('profiles').select('access_role').eq('id', auth.verifiedUserId).maybeSingle();
  const role = ((profile as any)?.access_role || 'user') as AccessRole;
  // Same answer for "not an admin" and "no such page", so the admin area is not discoverable.
  if (role === 'user' || !allowed.includes(role)) return { ok: false, status: 404, code: 'not_found', message: 'Not found' };

  const token = String(req.headers.authorization || '').slice(7).trim();
  if (opts.requireMfa !== false && aalFromToken(token) !== 'aal2') {
    return { ok: false, status: 403, code: 'mfa_required', message: 'Two factor sign in is required for the admin area.' };
  }

  return { ok: true, ctx: { userId: auth.verifiedUserId, role: role as 'admin' | 'support', ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 300), token } };
}

/** Every admin write calls this. Failure to log blocks the action. */
export async function logAdminAction(
  supabase: SupabaseClient,
  ctx: AdminContext,
  action: string,
  target?: { type?: string; id?: string },
  details: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await supabase.from('admin_audit_log').insert({
    admin_id: ctx.userId, action, target_type: target?.type || null, target_id: target?.id || null,
    details, ip: ctx.ip, user_agent: ctx.userAgent,
  });
  if (error) throw new Error(`Audit log write failed: ${error.message}`);
}
