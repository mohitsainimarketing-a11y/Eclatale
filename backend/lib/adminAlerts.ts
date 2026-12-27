import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { health } from './adminHealth';
import { sendRawEmail } from './emailService';
import { todaySpend } from './adminAiCost';
import { securityConditions } from './adminSecurity';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR = 3_600_000, REMIND_AFTER = 24 * HOUR;

export interface Condition { key: string; severity: 'warning' | 'critical'; title: string; detail: string; firing: boolean }

/** Every rule the engine knows. System rules come from the health checks, business rules from the data. */
export async function evaluate(supabase: SupabaseClient, now = new Date()): Promise<Condition[]> {
  const out: Condition[] = [];
  const h = await health(supabase);
  for (const c of h.checks) out.push({ key: `system:${c.name}`, severity: 'critical', title: `${c.name} is failing`, detail: c.detail, firing: c.light === 'red' });
  for (const j of h.jobs as any[]) out.push({ key: `job:${j.jobname}`, severity: 'critical', title: `Scheduled job ${String(j.jobname).replace('eclatale-', '')} is failing or overdue`, detail: `Schedule ${j.schedule}`, firing: j.light === 'red' });

  const { count: pastDue } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('subscription_status', 'past_due').is('deleted_at', null);
  out.push({ key: 'billing:payment_failing', severity: 'warning', title: 'Customer payments are failing', detail: `${pastDue || 0} subscription${pastDue === 1 ? '' : 's'} past due`, firing: (pastDue || 0) > 0 });

  const since = new Date(now.getTime() - 8 * 86_400_000).toISOString();
  const { data: spend } = await supabase.from('ai_usage').select('cost_usd, created_at').gte('created_at', since).limit(100000);
  out.push(aiSpike((spend || []) as any[], now));
  const { data: nl } = await supabase.from('admin_settings').select('value').eq('key', 'nightly_last_run').maybeSingle();
  out.push(nightlyCondition((nl as any)?.value, now));
  try { out.push(...await securityConditions(supabase, now)); } catch { /* a failing security check must not stop the other alerts */ }
  return out;
}

/** The nightly job: fires when its last run had a failed step, or when it has not run for 36 hours. No record yet means no alert. */
export function nightlyCondition(v: any, now: Date): Condition {
  const at = v?.at ? new Date(v.at).getTime() : NaN;
  const stale = Number.isFinite(at) && now.getTime() - at > 36 * HOUR;
  const failed = Object.entries(v?.steps || {}).filter(([, s]: any) => s && s.ok === false).map(([k]) => k.replace(/_/g, ' '));
  const bad = v?.ok === false || failed.length > 0;
  const detail = bad ? `These steps failed on the last run: ${failed.join(', ') || 'unknown'}. Open Health scores and press Run now.` : stale ? 'The nightly job has not run for over 36 hours.' : 'Last run was clean.';
  return { key: 'nightly:last_run', severity: 'warning', title: bad ? 'The nightly admin job had a failure' : 'The nightly admin job is overdue', detail, firing: !!v && (bad || stale) };
}

/** Today's AI spend against the average of the 7 days before it. Needs at least $1 to matter. */
export function aiSpike(rows: { cost_usd: number | string; created_at: string }[], now: Date): Condition {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const today = day(now); const byDay: Record<string, number> = {};
  for (const r of rows) { const k = r.created_at.slice(0, 10); byDay[k] = (byDay[k] || 0) + Number(r.cost_usd); }
  const t = Math.round((byDay[today] || 0) * 100) / 100;
  const prev = Array.from({ length: 7 }, (_, i) => byDay[day(new Date(now.getTime() - (i + 1) * 86_400_000))] || 0);
  const avg = Math.round((prev.reduce((a, b) => a + b, 0) / 7) * 100) / 100;
  return { key: 'ai:spend_spike', severity: 'warning', title: 'AI spend is far above normal', detail: `$${t.toFixed(2)} so far today against a $${avg.toFixed(2)} daily average over the past week`, firing: t >= 1 && t > avg * 2 };
}

export async function mutedKeys(supabase: SupabaseClient): Promise<string[]> {
  const { data } = await supabase.from('admin_settings').select('value').eq('key', 'alert_mutes').maybeSingle();
  return Array.isArray((data as any)?.value?.keys) ? (data as any).value.keys : [];
}

async function adminEmails(supabase: SupabaseClient): Promise<string[]> {
  const { data: admins } = await supabase.from('profiles').select('id').eq('access_role', 'admin');
  const emails: string[] = [];
  for (const a of (admins || []) as any[]) { const { data } = await supabase.auth.admin.getUserById(a.id); if (data?.user?.email) emails.push(data.user.email); }
  return emails;
}

/**
 * The hourly check. Opens an alert when a rule starts firing and emails the admins once, reminds after 24 hours
 * if it is still open and unacknowledged, and closes it by itself when the rule stops firing.
 */
export async function checkAlerts(supabase: SupabaseClient, now = new Date(), conditions?: Condition[], mailer: typeof sendRawEmail = sendRawEmail) {
  const conds = conditions || await evaluate(supabase, now);
  const muted = new Set(await mutedKeys(supabase));
  const { data: openRows } = await supabase.from('admin_alerts').select('*').is('resolved_at', null);
  const open = new Map(((openRows || []) as any[]).map(a => [a.key, a]));
  const iso = now.toISOString();
  const toEmail: { title: string; detail: string; severity: string; reminder: boolean; id: string }[] = [];
  let opened = 0, resolved = 0;

  for (const c of conds) {
    const existing = open.get(c.key);
    const firing = c.firing && !muted.has(c.key);
    if (firing && !existing) {
      const { data: row } = await supabase.from('admin_alerts').insert({ key: c.key, severity: c.severity, title: c.title, detail: c.detail, opened_at: iso, last_seen_at: iso }).select('id').maybeSingle();
      if (row) { opened++; toEmail.push({ ...c, reminder: false, id: (row as any).id }); }
    } else if (firing && existing) {
      await supabase.from('admin_alerts').update({ last_seen_at: iso, detail: c.detail }).eq('id', existing.id);
      const last = existing.notified_at ? new Date(existing.notified_at).getTime() : 0;
      if (!existing.acknowledged_at && now.getTime() - last >= REMIND_AFTER) toEmail.push({ ...c, reminder: true, id: existing.id });
    } else if (!firing && existing) {
      await supabase.from('admin_alerts').update({ resolved_at: iso }).eq('id', existing.id); resolved++;
    }
    open.delete(c.key);
  }
  for (const stale of open.values()) { await supabase.from('admin_alerts').update({ resolved_at: iso }).eq('id', stale.id); resolved++; } // rule no longer exists

  let emailed = 0;
  if (toEmail.length) {
    const subject = toEmail.length === 1 ? `Eclatale alert: ${toEmail[0].title}` : `Eclatale alerts: ${toEmail.length} need a look`;
    const text = toEmail.map(a => `${a.severity === 'critical' ? 'CRITICAL' : 'Warning'}${a.reminder ? ' (still open after 24 hours)' : ''}: ${a.title}\n${a.detail}`).join('\n\n') + '\n\nOpen Eclatale Admin, Alerts, to acknowledge or mute a rule.';
    for (const to of await adminEmails(supabase)) { try { await mailer({ to, subject, text }); emailed++; } catch { /* try the next admin */ } }
    if (emailed > 0) for (const a of toEmail) await supabase.from('admin_alerts').update({ notified_at: iso }).eq('id', a.id);
  }
  return { checked: conds.length, opened, resolved, emailedAdmins: emailed };
}

export async function alertsList(supabase: SupabaseClient) {
  const { data: open } = await supabase.from('admin_alerts').select('*').is('resolved_at', null).order('opened_at', { ascending: false });
  const { data: recent } = await supabase.from('admin_alerts').select('*').not('resolved_at', 'is', null).order('resolved_at', { ascending: false }).limit(30);
  return { open: open || [], recent: recent || [], muted: await mutedKeys(supabase) };
}

export async function alertAck(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const id = String(q.id || '');
  if (!UUID.test(id)) throw reject(400, 'Invalid alert');
  await logAdminAction(supabase, ctx, 'alert.acknowledge', { type: 'alert', id }, {});
  const { error } = await supabase.from('admin_alerts').update({ acknowledged_at: new Date().toISOString(), acknowledged_by: ctx.userId }).eq('id', id).is('resolved_at', null);
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function alertMute(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const key = String(q.key || '');
  if (!/^[a-z]+:[\w .()\-:]{1,90}$/i.test(key)) throw reject(400, 'Invalid rule');
  const muted = new Set(await mutedKeys(supabase));
  q.mute === false ? muted.delete(key) : muted.add(key);
  await logAdminAction(supabase, ctx, q.mute === false ? 'alert.unmute' : 'alert.mute', { type: 'alert_rule', id: key }, {});
  const { error } = await supabase.from('admin_settings').upsert({ key: 'alert_mutes', value: { keys: [...muted].slice(0, 100) }, updated_by: ctx.userId, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function alertsCheckNow(supabase: SupabaseClient, ctx: AdminContext) {
  await logAdminAction(supabase, ctx, 'alert.check_now', { type: 'alert', id: 'all' }, {});
  return checkAlerts(supabase);
}
