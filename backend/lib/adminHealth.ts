import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { purgeOldVisits } from './adminTraffic';

export type Light = 'green' | 'amber' | 'red' | 'unknown';
const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/** Rough period of a cron expression in minutes, enough to tell "late" from "on time". */
export function expectedGapMinutes(schedule: string): number {
  const [min, hour, , , dow] = schedule.trim().split(/\s+/);
  if (dow && dow !== '*') return 7 * 24 * 60; // only runs on certain weekdays, so quiet days are normal
  if (min.startsWith('*/')) return Number(min.slice(2)) || 60;
  if (hour === '*') return 60;
  return 24 * 60;
}

export function cronLight(job: { active: boolean; schedule: string; last_start: string | null; last_status: string | null }, now = Date.now()): Light {
  if (!job.active) return 'amber';
  if (!job.last_start) return 'unknown';
  if (job.last_status === 'failed') return 'red';
  const late = now - new Date(job.last_start).getTime() > expectedGapMinutes(job.schedule) * 60_000 * 2.5;
  // Weekly jobs run only on Sunday and Monday, so "late" only means something for the frequent ones.
  return late && expectedGapMinutes(job.schedule) <= 24 * 60 ? 'amber' : 'green';
}

async function externalStatus(url: string): Promise<{ light: Light; text: string }> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const j: any = await r.json();
    const ind = String(j?.status?.indicator || '');
    return { light: ind === 'none' ? 'green' : ind === 'minor' ? 'amber' : ind ? 'red' : 'unknown', text: String(j?.status?.description || 'Unknown') };
  } catch { return { light: 'unknown', text: 'Could not reach the status page' }; }
}

export async function health(supabase: SupabaseClient) {
  const head = { count: 'exact' as const, head: true };
  const n = async (q: PromiseLike<{ count: number | null }>) => (await q).count || 0;

  const t0 = Date.now();
  await supabase.from('profiles').select('id', head).limit(1);
  const dbMs = Date.now() - t0;

  const [cronRes, httpRes, failedEmails, sentEmails, failedPublish, stuck, expiring, supa, vercel] = await Promise.all([
    supabase.rpc('admin_cron_status'),
    supabase.rpc('admin_http_summary'),
    n(supabase.from('email_log').select('id', head).eq('status', 'failed').gte('sent_at', dayAgo(1))),
    n(supabase.from('email_log').select('id', head).gte('sent_at', dayAgo(1))),
    n(supabase.from('publish_log').select('id', head).eq('success', false).gte('created_at', dayAgo(1))),
    n(supabase.from('posts').select('id', head).eq('schedule_status', 'publishing').lt('publishing_started_at', new Date(Date.now() - 15 * 60_000).toISOString())),
    n(supabase.from('linkedin_connections').select('id', head).lte('token_expires_at', new Date(Date.now() + 7 * 86_400_000).toISOString())),
    externalStatus('https://status.supabase.com/api/v2/status.json'),
    externalStatus('https://www.vercel-status.com/api/v2/status.json'),
  ]);

  const jobs = ((cronRes.data || []) as any[]).map(j => ({ ...j, light: cronLight(j) }));
  const http = (httpRes.data || []) as { status_code: number | null; total: number }[];
  const httpTotal = http.reduce((a, r) => a + Number(r.total), 0);
  const httpBad = http.filter(r => !r.status_code || r.status_code >= 400).reduce((a, r) => a + Number(r.total), 0);

  const checks: { name: string; light: Light; detail: string }[] = [
    { name: 'Database', light: dbMs < 500 ? 'green' : dbMs < 1500 ? 'amber' : 'red', detail: `${dbMs} ms for a simple query` },
    { name: 'Scheduled job calls', light: !httpTotal ? 'unknown' : httpBad === 0 ? 'green' : httpBad / httpTotal > 0.2 ? 'red' : 'amber',
      detail: httpTotal ? `${httpTotal - httpBad} of ${httpTotal} succeeded in 24 hours` : 'No calls in 24 hours' },
    { name: 'Failed emails (24h)', light: failedEmails === 0 ? 'green' : sentEmails && failedEmails / sentEmails > 0.1 ? 'red' : 'amber', detail: `${failedEmails} failed of ${sentEmails}` },
    { name: 'Failed publishes (24h)', light: failedPublish === 0 ? 'green' : failedPublish > 3 ? 'red' : 'amber', detail: `${failedPublish} failed` },
    { name: 'Stuck publishing', light: stuck === 0 ? 'green' : 'red', detail: `${stuck} post${stuck === 1 ? '' : 's'} stuck for over 15 minutes` },
    { name: 'LinkedIn tokens expiring (7 days)', light: expiring === 0 ? 'green' : 'amber', detail: `${expiring} connection${expiring === 1 ? '' : 's'}` },
    { name: 'Supabase status', light: supa.light, detail: supa.text },
    { name: 'Vercel status', light: vercel.light, detail: vercel.text },
  ];
  const overall: Light = checks.some(c => c.light === 'red') || jobs.some(j => j.light === 'red') ? 'red'
    : checks.some(c => c.light === 'amber') || jobs.some(j => j.light === 'amber') ? 'amber' : 'green';
  return {
    overall, checks, jobs,
    notYetMeasured: 'API error rate and slow endpoint times (p95) need request logging that does not exist yet. They arrive with the AI and request ledger in Phase 2.',
  };
}

export async function cronSetActive(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const name = String(q.name || ''); const active = q.active === true;
  if (!/^eclatale-[a-z0-9-]+$/.test(name)) throw reject(400, 'Unknown job');
  await logAdminAction(supabase, ctx, active ? 'cron.resume' : 'cron.pause', { type: 'cron', id: name });
  const { error } = await supabase.rpc('admin_cron_set_active', { p_name: name, p_active: active });
  if (error) throw reject(400, error.message);
  return { ok: true };
}

export async function cronRun(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const name = String(q.name || '');
  if (!/^eclatale-[a-z0-9-]+$/.test(name)) throw reject(400, 'Unknown job');
  await logAdminAction(supabase, ctx, 'cron.run', { type: 'cron', id: name });
  const { error } = await supabase.rpc('admin_cron_run', { p_name: name });
  if (error) throw reject(400, error.message);
  return { ok: true, note: 'The job was started. Refresh in a minute to see its result.' };
}

/**
 * Permanently removes accounts that were deleted more than 30 days ago. Tables whose link to the account
 * would block the final delete are cleared first; everything else is removed by the database cascade.
 */
const BLOCKING_TABLES = ['publish_log', 'linkedin_connections', 'generated_assets', 'image_usage', 'persona_profiles', 'persona_signals'];

export async function purgeDeletedUsers(supabase: SupabaseClient, now = Date.now(), maxPerRun = 25) {
  await purgeOldVisits(supabase, now); // retention: traffic rows older than 400 days
  const cutoff = new Date(now - 30 * 86_400_000).toISOString();
  const { data: due } = await supabase.from('profiles').select('id, deleted_by').not('deleted_at', 'is', null).lt('deleted_at', cutoff).limit(maxPerRun);
  const results: { id: string; purged: boolean; error?: string }[] = [];
  for (const p of (due || []) as { id: string; deleted_by: string | null }[]) {
    try {
      const { data: au } = await supabase.auth.admin.getUserById(p.id);
      const email = au?.user?.email;
      // Record first (append only): an id and a time, never the email address.
      await supabase.from('admin_audit_log').insert({ admin_id: p.deleted_by || p.id, action: 'user.purge', target_type: 'user', target_id: p.id, details: { reason: '30 day retention ended' } });
      for (const t of BLOCKING_TABLES) { const { error } = await supabase.from(t).delete().eq('user_id', p.id); if (error) throw new Error(`${t}: ${error.message}`); }
      if (email) await supabase.from('newsletter_subscribers').delete().ilike('email', email);
      const del = await supabase.auth.admin.deleteUser(p.id);
      if (del.error) throw new Error(del.error.message);
      results.push({ id: p.id, purged: true });
    } catch (e: any) {
      results.push({ id: p.id, purged: false, error: String(e?.message || e).slice(0, 200) });
    }
  }
  return { purged: results.filter(r => r.purged).length, failed: results.filter(r => !r.purged).length, results };
}
