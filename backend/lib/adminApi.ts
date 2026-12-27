import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAdmin, logAdminAction, type AdminContext } from './adminAuth';
import type Anthropic from '@anthropic-ai/sdk';
import { inboxList, inboxSetStatus, inboxDraft, inboxReply, savedReplyAdd, savedReplyUpdate, savedReplyDelete, requestsList, requestCreate, requestSetStatus, exportUserData } from './adminInbox';
import { subscribersList, campaignsList, campaignSave, campaignPreview, campaignTest, campaignSchedule, campaignCancel } from './adminNewsletter';
import { trafficReport, trends } from './adminTraffic';
import { aiCostReport, setBudget } from './adminAiCost';
import { setAiCaps } from './aiGuard';
import { revenueReport } from './adminRevenue';
import { securityReview, signOutUser } from './adminSecurity';
import { alertsList, alertAck, alertMute, alertsCheckNow } from './adminAlerts';
import { healthOverview, segmentsSummary, segmentMembers, cohorts, trackingSince, setHeavyEditorMin } from './adminInsights';
import { healthTrend, aiQuality, runNightlyAsAdmin } from './adminNightly';
import { announcementsList, announcementSave, announcementDelete } from './adminAnnouncements';
import { flagsList, flagSave, flagDelete } from './adminFlags';
import { plansEditor, planLimitsSave } from './adminPlans';
import { feedbackOverview, feedbackList, feedbackThemesRefresh } from './feedback';
import Stripe from 'stripe';
import { health, cronSetActive, cronRun } from './adminHealth';
import { changePlan, extendTrial, suspend, unsuspend, resendWelcome, setRole, deletePreview, softDelete } from './adminUserActions';

const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

async function count(q: PromiseLike<{ count: number | null; error: any }>): Promise<number> {
  const { count: c, error } = await q;
  if (error) throw new Error(error.message);
  return c || 0;
}

async function overview(supabase: SupabaseClient) {
  const head = { count: 'exact' as const, head: true };
  const [users, signups7, signups30, active7, active30, paying, published, failedEmails7, sentEmails7, postsCreated, postsScheduled, failedPub1, failedPub7, failedPub30, failedEm1, failedEm30, activeDay] = await Promise.all([
    count(supabase.from('profiles').select('id', head)),
    count(supabase.from('profiles').select('id', head).gte('created_at', dayAgo(7))),
    count(supabase.from('profiles').select('id', head).gte('created_at', dayAgo(30))),
    count(supabase.from('profiles').select('id', head).gte('last_active_at', dayAgo(7))),
    count(supabase.from('profiles').select('id', head).gte('last_active_at', dayAgo(30))),
    count(supabase.from('profiles').select('id', head).neq('subscription_tier', 'free')),
    count(supabase.from('posts').select('id', head).eq('status', 'published')),
    count(supabase.from('email_log').select('id', head).neq('status', 'sent').gte('sent_at', dayAgo(7))),
    count(supabase.from('email_log').select('id', head).gte('sent_at', dayAgo(7))),
    count(supabase.from('posts').select('id', head).gte('created_at', dayAgo(7))),
    count(supabase.from('posts').select('id', head).in('schedule_status', ['scheduled', 'needs_approval'])),
    count(supabase.from('publish_log').select('id', head).eq('success', false).gte('created_at', dayAgo(1))),
    count(supabase.from('publish_log').select('id', head).eq('success', false).gte('created_at', dayAgo(7))),
    count(supabase.from('publish_log').select('id', head).eq('success', false).gte('created_at', dayAgo(30))),
    count(supabase.from('email_log').select('id', head).eq('status', 'failed').gte('sent_at', dayAgo(1))),
    count(supabase.from('email_log').select('id', head).eq('status', 'failed').gte('sent_at', dayAgo(30))),
    count(supabase.from('profiles').select('id', head).gte('last_active_at', dayAgo(1))),
  ]);
  return {
    users, signups: { d7: signups7, d30: signups30 }, active: { wau: active7, mau: active30 },
    payingUsers: paying, postsPublished: published,
    emails7d: { sent: sentEmails7, failed: failedEmails7 },
    dau: activeDay,
    posts: { createdThisWeek: postsCreated, scheduledNow: postsScheduled },
    failedPublishes: { d1: failedPub1, d7: failedPub7, d30: failedPub30 },
    failedEmails: { d1: failedEm1, d7: failedEmails7, d30: failedEm30 },
    // Only published posts count toward any metric. Drafts are never included.
    note: 'Revenue and AI cost arrive in Phase 2.',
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

// ---- Users ---------------------------------------------------------------------------------

/** Search text goes into a PostgREST filter, so strip the characters that could change its shape. */
export const safeSearch = (s: unknown) => String(s || '').replace(/[,()%*\\"']/g, ' ').trim().slice(0, 80);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SORTS = new Set(['created_at', 'last_active_at', 'posts_published', 'email']);

async function usersList(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const exporting = q.export === true;
  if (exporting && ctx.role !== 'admin') throw Object.assign(new Error('Only admins can export'), { status: 403 });
  const page = Math.max(0, Number(q.page) || 0);
  const size = exporting ? 5000 : Math.min(100, Math.max(1, Number(q.pageSize) || 25));
  const cols = 'id, email, first_name, last_name, company_name, created_at, last_active_at, last_sign_in_at, subscription_tier, subscription_status, trial_ends_at, access_role, linkedin_connected, posts_total, posts_published, tags, suspended_at, deleted_at';
  let query = supabase.from('admin_user_directory').select(cols, { count: 'exact' });
  const s = safeSearch(q.search);
  if (s) query = query.or(`email.ilike.%${s}%,first_name.ilike.%${s}%,last_name.ilike.%${s}%,company_name.ilike.%${s}%`);
  if (q.plan) query = query.eq('subscription_tier', String(q.plan));
  if (q.linkedin === 'yes') query = query.eq('linkedin_connected', true);
  if (q.linkedin === 'no') query = query.eq('linkedin_connected', false);
  if (q.activity === 'active') query = query.gte('last_active_at', dayAgo(30));
  if (q.activity === 'inactive') query = query.or(`last_active_at.is.null,last_active_at.lt.${dayAgo(30)}`);
  if (q.signupFrom) query = query.gte('created_at', String(q.signupFrom));
  if (q.signupTo) query = query.lte('created_at', String(q.signupTo));
  if (q.tag) query = query.contains('tags', [String(q.tag)]);
  const sort = SORTS.has(String(q.sort)) ? String(q.sort) : 'created_at';
  query = query.order(sort, { ascending: q.dir === 'asc', nullsFirst: false }).range(page * size, page * size + size - 1);
  const { data, count: total, error } = await query;
  if (error) throw new Error(error.message);
  if (exporting) await logAdminAction(supabase, ctx, 'users.export', { type: 'users' }, { rows: (data || []).length, filters: { ...q, export: undefined } });
  return { rows: data || [], total: total || 0, page, pageSize: size };
}

async function userDetail(supabase: SupabaseClient, ctx: AdminContext, userId: string) {
  if (!UUID.test(userId)) throw Object.assign(new Error('Bad user id'), { status: 400 });
  const { data: user, error } = await supabase.from('admin_user_directory').select('*').eq('id', userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!user) throw Object.assign(new Error('User not found'), { status: 404 });
  const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const [posts, emails, notes, publishLog, prefs, brief, activity, tracking] = await Promise.all([
    supabase.from('posts').select('id, status, schedule_status, topic, created_at, published_at, scheduled_for').eq('user_id', userId).order('created_at', { ascending: false }).limit(20),
    supabase.from('email_log').select('id, email_type, status, sent_at').eq('user_id', userId).order('sent_at', { ascending: false }).limit(20),
    supabase.from('user_notes').select('id, author_id, body, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
    supabase.from('publish_log').select('id, action, success, error_message, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(10),
    supabase.from('profiles').select('notif_weekly_brief, notif_weekly_digest, notif_post_reminders, notif_publish_confirm, growth_stage, total_posts_published, longest_streak').eq('id', userId).maybeSingle(),
    supabase.from('brief_sends').select('kind, week_start, status').eq('user_id', userId).order('week_start', { ascending: false }).limit(5),
    supabase.from('user_activity_days').select('day, source').eq('user_id', userId).gt('day', since14).order('day', { ascending: false }),
    trackingSince(supabase),
  ]);
  // Tokens are never selected or returned. Only whether LinkedIn is connected and when the token lapses.
  await logAdminAction(supabase, ctx, 'user.view', { type: 'user', id: userId });
  const timeline = [
    ...(posts.data || []).map((p: any) => ({ at: p.published_at || p.created_at, kind: p.status === 'published' ? 'Published a post' : 'Created a draft', detail: p.topic || '' })),
    ...(emails.data || []).map((e: any) => ({ at: e.sent_at, kind: `Email ${e.status}`, detail: e.email_type })),
    ...(publishLog.data || []).map((l: any) => ({ at: l.created_at, kind: l.success ? `Publish ${l.action}` : `Publish failed (${l.action})`, detail: l.error_message || '' })),
  ].filter(t => t.at).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30);
  return { user, posts: posts.data || [], emails: emails.data || [], notes: notes.data || [], preferences: prefs.data, briefSends: brief.data || [], timeline,
    appOpens: { days14: (activity.data || []).length, estimatedDays: (activity.data || []).filter((d: any) => d.source === 'backfill').length, trackingSince: tracking },
    aiCost: 'Per user AI cost arrives with the AI usage ledger in Phase 2.' };
}

async function addNote(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const body = String(q.body || '').trim().slice(0, 4000);
  if (!UUID.test(String(q.userId)) || !body) throw Object.assign(new Error('A user and a note are required'), { status: 400 });
  await logAdminAction(supabase, ctx, 'note.add', { type: 'user', id: String(q.userId) }, { length: body.length });
  const { error } = await supabase.from('user_notes').insert({ user_id: q.userId, author_id: ctx.userId, body });
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function changeTag(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>, add: boolean) {
  const tag = String(q.tag || '').trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '').slice(0, 40);
  if (!UUID.test(String(q.userId)) || !tag) throw Object.assign(new Error('A user and a tag are required'), { status: 400 });
  await logAdminAction(supabase, ctx, add ? 'tag.add' : 'tag.remove', { type: 'user', id: String(q.userId) }, { tag });
  const { error } = add
    ? await supabase.from('user_tags').upsert({ user_id: q.userId, tag, created_by: ctx.userId }, { onConflict: 'user_id,tag' })
    : await supabase.from('user_tags').delete().eq('user_id', q.userId).eq('tag', tag);
  if (error) throw new Error(error.message);
  return { ok: true };
}

// ---- Emails ----------------------------------------------------------------------------------

async function emailsList(supabase: SupabaseClient, q: Record<string, any>) {
  const page = Math.max(0, Number(q.page) || 0);
  const size = Math.min(100, Math.max(1, Number(q.pageSize) || 50));
  let query = supabase.from('email_log').select('id, user_id, email_type, sent_to, sent_at, status, metadata', { count: 'exact' }).order('sent_at', { ascending: false }).range(page * size, page * size + size - 1);
  if (q.type) query = query.eq('email_type', String(q.type));
  if (q.status) query = query.eq('status', String(q.status));
  if (q.from) query = query.gte('sent_at', String(q.from));
  if (q.to) query = query.lte('sent_at', String(q.to));
  const { data, count: total, error } = await query;
  if (error) throw new Error(error.message);
  const { data: all } = await supabase.from('email_log').select('email_type, status').gte('sent_at', dayAgo(30)).limit(10000);
  const byType: Record<string, { sent: number; failed: number; skipped: number }> = {};
  for (const r of all || []) {
    const t = (byType[(r as any).email_type] ||= { sent: 0, failed: 0, skipped: 0 });
    const st = (r as any).status as 'sent' | 'failed' | 'skipped';
    if (st in t) t[st]++;
  }
  const { data: ev } = await supabase.from('email_events').select('event').gte('created_at', dayAgo(30)).limit(10000);
  const opens = (ev || []).filter((e: any) => e.event === 'open').length;
  const clicks = (ev || []).filter((e: any) => /click/.test(e.event)).length;
  return { rows: data || [], total: total || 0, page, pageSize: size, byType, tracked30d: { opens, clicks, note: 'Opens and clicks are tracked for the Monday Brief only.' } };
}

// ---- Publishing queue ------------------------------------------------------------------------

async function queueList(supabase: SupabaseClient, q: Record<string, any>) {
  const page = Math.max(0, Number(q.page) || 0);
  const size = Math.min(100, Math.max(1, Number(q.pageSize) || 50));
  let query = supabase.from('posts').select('id, user_id, topic, status, schedule_status, scheduled_for, publishing_started_at, published_at', { count: 'exact' })
    .not('schedule_status', 'is', null).order('scheduled_for', { ascending: true, nullsFirst: false }).range(page * size, page * size + size - 1);
  if (q.scheduleStatus) query = query.eq('schedule_status', String(q.scheduleStatus));
  const { data, count: total, error } = await query;
  if (error) throw new Error(error.message);
  const ids = (data || []).map((r: any) => r.id);
  const { data: logs } = ids.length ? await supabase.from('publish_log').select('post_id, success, error_message, created_at').in('post_id', ids).eq('success', false).order('created_at', { ascending: false }) : { data: [] as any[] };
  const lastError = new Map<string, string>();
  for (const l of logs || []) if (!lastError.has((l as any).post_id)) lastError.set((l as any).post_id, (l as any).error_message || 'Unknown error');
  const { data: expiring } = await supabase.from('linkedin_connections').select('user_id, token_expires_at').lte('token_expires_at', new Date(Date.now() + 7 * 86_400_000).toISOString()).order('token_expires_at'); // token values are never selected
  const failed7 = await count(supabase.from('publish_log').select('id', { count: 'exact', head: true }).eq('success', false).gte('created_at', dayAgo(7)));
  return {
    rows: (data || []).map((r: any) => ({ ...r, failureReason: lastError.get(r.id) || null })),
    total: total || 0, page, pageSize: size, expiringTokens: expiring || [], failedPublishes7d: failed7,
  };
}

async function queueCancel(supabase: SupabaseClient, ctx: AdminContext, postId: string) {
  if (!UUID.test(postId)) throw Object.assign(new Error('Bad post id'), { status: 400 });
  const { data: post } = await supabase.from('posts').select('id, user_id, status, schedule_status').eq('id', postId).maybeSingle();
  if (!post) throw Object.assign(new Error('Post not found'), { status: 404 });
  if ((post as any).status === 'published') throw Object.assign(new Error('Published posts cannot be cancelled'), { status: 409 });
  await logAdminAction(supabase, ctx, 'queue.cancel', { type: 'post', id: postId }, { userId: (post as any).user_id, was: (post as any).schedule_status });
  const { error } = await supabase.from('posts').update({ schedule_status: 'cancelled' }).eq('id', postId);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/**
 * One entry point for the admin API: POST /api/admin/api with { op, ...params }.
 * It lives inside the existing multiplexer, so it adds no serverless function.
 */
export async function handleAdminApi(supabase: SupabaseClient, req: VercelRequest, res: VercelResponse, anthropic?: Anthropic) {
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
    if (op === 'users-list') return res.json(await usersList(supabase, ctx, body));
    if (op === 'user-detail') return res.json(await userDetail(supabase, ctx, String(body.userId || '')));
    if (op === 'note-add') return res.json(await addNote(supabase, ctx, body));
    if (op === 'tag-add') return res.json(await changeTag(supabase, ctx, body, true));
    if (op === 'tag-remove') return res.json(await changeTag(supabase, ctx, body, false));
    if (op === 'emails-list') return res.json(await emailsList(supabase, body));
    if (op === 'queue-list') return res.json(await queueList(supabase, body));
    if (op === 'user-plan') return res.json(await changePlan(supabase, ctx, body));
    if (op === 'user-trial-extend') return res.json(await extendTrial(supabase, ctx, body));
    if (op === 'user-suspend') return res.json(await suspend(supabase, ctx, body));
    if (op === 'user-unsuspend') return res.json(await unsuspend(supabase, ctx, body));
    if (op === 'user-resend-welcome') return res.json(await resendWelcome(supabase, ctx, body));
    if (op === 'user-set-role') return res.json(await setRole(supabase, ctx, body));
    if (op === 'user-delete-preview') return res.json(await deletePreview(supabase, String(body.userId || '')));
    if (op === 'user-delete') return res.json(await softDelete(supabase, ctx, body));
    if (op === 'inbox-list') return res.json(await inboxList(supabase, body));
    if (op === 'inbox-status') return res.json(await inboxSetStatus(supabase, ctx, body));
    if (op === 'inbox-draft') { if (!anthropic) throw new Error('AI not configured'); return res.json(await inboxDraft(anthropic, supabase, ctx, body)); }
    if (op === 'inbox-reply') return res.json(await inboxReply(supabase, ctx, body));
    if (op === 'saved-reply-add') return res.json(await savedReplyAdd(supabase, ctx, body));
    if (op === 'saved-reply-update') return res.json(await savedReplyUpdate(supabase, ctx, body));
    if (op === 'saved-reply-delete') return res.json(await savedReplyDelete(supabase, ctx, body));
    if (op === 'requests-list') return res.json(await requestsList(supabase, body));
    if (op === 'request-create') return res.json(await requestCreate(supabase, ctx, body));
    if (op === 'request-status') return res.json(await requestSetStatus(supabase, ctx, body));
    if (op === 'data-export') return res.json(await exportUserData(supabase, ctx, String(body.userId || '')));
    if (op === 'subscribers-list') return res.json(await subscribersList(supabase, body));
    if (op === 'campaigns-list') return res.json(await campaignsList(supabase));
    if (op === 'campaign-save') return res.json(await campaignSave(supabase, ctx, body));
    if (op === 'campaign-preview') return res.json(campaignPreview(body));
    if (op === 'campaign-test') return res.json(await campaignTest(supabase, ctx, body));
    if (op === 'campaign-schedule') return res.json(await campaignSchedule(supabase, ctx, body));
    if (op === 'campaign-cancel') return res.json(await campaignCancel(supabase, ctx, body));
    if (op === 'security-review') return res.json(await securityReview(supabase));
    if (op === 'user-sign-out') return res.json(await signOutUser(supabase, ctx, body));
    if (op === 'alerts-list') return res.json(await alertsList(supabase));
    if (op === 'alert-ack') return res.json(await alertAck(supabase, ctx, body));
    if (op === 'alert-mute') return res.json(await alertMute(supabase, ctx, body));
    if (op === 'alerts-check-now') return res.json(await alertsCheckNow(supabase, ctx));
    if (op === 'health-overview') return res.json(await healthOverview(supabase, body));
    if (op === 'health-trend') return res.json(await healthTrend(supabase, body));
    if (op === 'ai-quality') return res.json(await aiQuality(supabase, body));
    if (op === 'nightly-run') return res.json(await runNightlyAsAdmin(supabase, ctx));
    if (op === 'heavy-editor-min-set') return res.json(await setHeavyEditorMin(supabase, ctx, body));
    if (op === 'segments-summary') return res.json(await segmentsSummary(supabase));
    if (op === 'segment-members') return res.json(await segmentMembers(supabase, ctx, body));
    if (op === 'cohorts') return res.json(await cohorts(supabase, body));
    if (op === 'announcements-list') return res.json(await announcementsList(supabase));
    if (op === 'announcement-save') return res.json(await announcementSave(supabase, ctx, body));
    if (op === 'announcement-delete') return res.json(await announcementDelete(supabase, ctx, body));
    if (op === 'flags-list') return res.json(await flagsList(supabase));
    if (op === 'flag-save') return res.json(await flagSave(supabase, ctx, body));
    if (op === 'flag-delete') return res.json(await flagDelete(supabase, ctx, body));
    if (op === 'feedback-overview') return res.json(await feedbackOverview(supabase, body));
    if (op === 'feedback-list') return res.json(await feedbackList(supabase, body));
    if (op === 'feedback-themes-refresh') { if (!anthropic) throw new Error('AI not configured'); return res.json(await feedbackThemesRefresh(anthropic, supabase, ctx)); }
    if (op === 'plans-view') return res.json(await plansEditor(supabase));
    if (op === 'plan-limits-save') return res.json(await planLimitsSave(supabase, ctx, body));
    if (op === 'revenue') return res.json(await revenueReport(new Stripe(process.env.STRIPE_SECRET_KEY!), supabase, undefined, body.refresh === true));
    if (op === 'ai-cost') return res.json(await aiCostReport(supabase, body));
    if (op === 'ai-budget-set') return res.json(await setBudget(supabase, ctx, body));
    if (op === 'ai-caps-set') return res.json(await setAiCaps(supabase, ctx, body));
    if (op === 'traffic') return res.json(await trafficReport(supabase, body));
    if (op === 'trends') return res.json(await trends(supabase, body));
    if (op === 'health') return res.json(await health(supabase));
    if (op === 'cron-set-active') return res.json(await cronSetActive(supabase, ctx, body));
    if (op === 'cron-run') return res.json(await cronRun(supabase, ctx, body));
    if (op === 'queue-cancel') return res.json(await queueCancel(supabase, ctx, String(body.postId || '')));
    return res.status(400).json({ error: 'Unknown operation', code: 'bad_op' });
  } catch (e: any) {
    if (e?.status && e.status < 500) return res.status(e.status).json({ error: String(e.message), code: e.code || 'rejected' });
    return res.status(500).json({ error: 'Admin request failed', code: 'server_error', detail: String(e?.message || e).slice(0, 200) });
  }
}

export { logAdminAction };
