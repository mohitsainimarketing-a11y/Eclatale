import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;

export interface AuditRow { admin_id: string; action: string; target_type: string | null; target_id: string | null; ip: string | null; created_at: string }
export interface Finding { adminId: string; rule: string; severity: 'info' | 'high'; title: string; detail: string }

const EXPORTS = ['users.export', 'segment.export', 'data_request.export'];

/**
 * Looks at the last 24 hours of audit entries per admin for patterns worth a second look.
 * These are prompts to check, not accusations: a busy day can look like this too.
 */
export function reviewActivity(rows: AuditRow[], now = Date.now()): Finding[] {
  const recent = rows.filter(r => now - new Date(r.created_at).getTime() <= DAY);
  const byAdmin = new Map<string, AuditRow[]>();
  for (const r of recent) byAdmin.set(r.admin_id, [...(byAdmin.get(r.admin_id) || []), r]);
  const out: Finding[] = [];
  for (const [adminId, list] of byAdmin) {
    const n = (pred: (r: AuditRow) => boolean) => list.filter(pred).length;
    const exports = n(r => EXPORTS.includes(r.action));
    if (exports >= 3) out.push({ adminId, rule: 'exports', severity: 'high', title: 'Several data exports in 24 hours', detail: `${exports} exports of user or subscriber data` });
    const deletes = n(r => r.action === 'user.delete');
    if (deletes >= 2) out.push({ adminId, rule: 'deletes', severity: 'high', title: 'Several accounts deleted in 24 hours', detail: `${deletes} accounts` });
    const roles = n(r => r.action === 'user.role');
    if (roles >= 1) out.push({ adminId, rule: 'roles', severity: 'high', title: 'An access role was changed', detail: `${roles} role change${roles === 1 ? '' : 's'} in 24 hours. Confirm it was you` });
    const suspends = n(r => r.action === 'user.suspend');
    if (suspends >= 5) out.push({ adminId, rule: 'suspends', severity: 'high', title: 'Many accounts suspended in 24 hours', detail: `${suspends} accounts` });
    const plans = n(r => r.action === 'user.plan');
    if (plans >= 5) out.push({ adminId, rule: 'plans', severity: 'info', title: 'Many manual plan changes', detail: `${plans} plan changes in 24 hours` });
    const ips = new Set(list.map(r => r.ip).filter(Boolean));
    if (ips.size >= 3) out.push({ adminId, rule: 'ips', severity: 'high', title: 'Admin activity from several locations', detail: `${ips.size} different IP addresses in 24 hours` });
  }
  return out;
}

export async function staffReview(supabase: SupabaseClient, now = Date.now()) {
  const { data, error } = await supabase.rpc('admin_staff_access');
  if (error) throw new Error(error.message);
  return ((data || []) as any[]).map(s => {
    const issues: string[] = [];
    if (!s.mfa) issues.push('No authenticator enrolled');
    if (s.suspended) issues.push('Suspended');
    if (s.lastSignInAt && now - new Date(s.lastSignInAt).getTime() > 60 * DAY) issues.push('Has not signed in for 60 days. Consider removing access');
    return { ...s, issues };
  });
}

export async function securityChecks(supabase: SupabaseClient) {
  const { data, error } = await supabase.rpc('admin_security_checks');
  if (error) throw new Error(error.message);
  return (data || []) as { key: string; name: string; status: 'ok' | 'warn' | 'fail'; detail: string }[];
}

export async function securityReview(supabase: SupabaseClient, now = Date.now()) {
  const since = new Date(now - 7 * DAY).toISOString();
  const [staff, checks, audit] = await Promise.all([
    staffReview(supabase, now), securityChecks(supabase),
    supabase.from('admin_audit_log').select('admin_id, action, target_type, target_id, ip, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(5000),
  ]);
  const rows = ((audit.data || []) as AuditRow[]);
  const names: Record<string, string> = Object.fromEntries(staff.map((s: any) => [s.id, s.email]));
  const sensitive = rows.filter(r => /^(user\.(delete|role|plan|suspend|unsuspend|sign_out)|users\.export|segment\.export|data_request\.export)/.test(r.action)).slice(0, 50)
    .map(r => ({ at: r.created_at, who: names[r.admin_id] || r.admin_id, action: r.action, target: r.target_id, ip: r.ip }));
  return {
    staff, checks, findings: reviewActivity(rows, now).map(f => ({ ...f, who: names[f.adminId] || f.adminId })), sensitive,
    summary: { fail: checks.filter(c => c.status === 'fail').length, warn: checks.filter(c => c.status === 'warn').length },
    notMeasured: 'Failed attempts to open the admin area are not recorded, because logging every attempt on a public address would let anyone fill the database. Sign in attempts are held by Supabase.',
  };
}

/** Fed into the hourly alert check: failed posture checks and high severity activity open alerts. */
export async function securityConditions(supabase: SupabaseClient, now = new Date()) {
  const [checks, audit] = await Promise.all([
    securityChecks(supabase),
    supabase.from('admin_audit_log').select('admin_id, action, target_type, target_id, ip, created_at').gte('created_at', new Date(now.getTime() - DAY).toISOString()).limit(5000),
  ]);
  const out: { key: string; severity: 'warning' | 'critical'; title: string; detail: string; firing: boolean }[] = [];
  for (const c of checks) out.push({ key: `security:${c.key}`, severity: 'critical', title: `Security check failing: ${c.name}`, detail: c.detail, firing: c.status === 'fail' });
  for (const f of reviewActivity((audit.data || []) as AuditRow[], now.getTime()).filter(f => f.severity === 'high')) {
    out.push({ key: `security:activity:${f.rule}:${f.adminId}`, severity: 'warning', title: f.title, detail: f.detail, firing: true });
  }
  return out;
}

/** Ends every session for one person, so they have to sign in again. */
export async function signOutUser(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const userId = String(q.userId || '');
  if (!UUID.test(userId)) throw reject(400, 'A valid user is required');
  if (userId === ctx.userId) throw reject(400, 'You cannot sign yourself out from here. Use sign out in the menu');
  const { data: exists } = await supabase.from('profiles').select('id').eq('id', userId).maybeSingle();
  if (!exists) throw reject(404, 'User not found');
  await logAdminAction(supabase, ctx, 'user.sign_out', { type: 'user', id: userId }, {});
  const { data, error } = await supabase.rpc('admin_revoke_sessions', { p_user: userId });
  if (error) throw new Error(error.message);
  return { ok: true, revoked: Number(data) || 0 };
}
