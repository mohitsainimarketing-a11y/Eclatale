import type { SupabaseClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { logAdminAction, recentMfa, type AdminContext } from './adminAuth';
import { sendWelcomeEmail } from './emailService';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const PERMANENT_BAN = '876000h'; // about 100 years; Supabase has no permanent flag

export const PLAN_TIERS = ['free', 'individual'] as const;
export const ROLES = ['user', 'support', 'admin'] as const;

export interface Target { id: string; email: string; first_name: string | null; access_role: string; suspended_at: string | null; deleted_at: string | null;
  subscription_tier: string; trial_ends_at: string | null; stripe_subscription_id: string | null; }

export async function loadTarget(supabase: SupabaseClient, userId: string): Promise<Target> {
  if (!UUID.test(userId)) throw reject(400, 'Bad user id');
  const { data: p } = await supabase.from('profiles')
    .select('id, first_name, access_role, suspended_at, deleted_at, subscription_tier, trial_ends_at, stripe_subscription_id').eq('id', userId).maybeSingle();
  if (!p) throw reject(404, 'User not found');
  const { data: au } = await supabase.auth.admin.getUserById(userId);
  return { ...(p as any), email: au?.user?.email || '' };
}

const needReason = (r: unknown) => {
  const s = String(r || '').trim().slice(0, 500);
  if (s.length < 3) throw reject(400, 'A reason is required');
  return s;
};

export async function changePlan(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  if (!(PLAN_TIERS as readonly string[]).includes(String(q.tier))) throw reject(400, 'Unknown plan');
  const reason = needReason(q.reason);
  await logAdminAction(supabase, ctx, 'user.plan', { type: 'user', id: t.id }, { from: t.subscription_tier, to: q.tier, reason, note: 'Manual change. Stripe is not touched.' });
  const { error } = await supabase.from('profiles').update({ subscription_tier: q.tier }).eq('id', t.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function extendTrial(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  const days = Math.floor(Number(q.days));
  if (!(days >= 1 && days <= 60)) throw reject(400, 'Choose between 1 and 60 days');
  const base = Math.max(Date.now(), t.trial_ends_at ? new Date(t.trial_ends_at).getTime() : 0);
  const until = new Date(base + days * 86_400_000).toISOString();
  await logAdminAction(supabase, ctx, 'user.trial_extend', { type: 'user', id: t.id }, { days, until, reason: needReason(q.reason) });
  const { error } = await supabase.from('profiles').update({ trial_ends_at: until }).eq('id', t.id);
  if (error) throw new Error(error.message);
  return { ok: true, trialEndsAt: until };
}

export async function suspend(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  if (t.id === ctx.userId) throw reject(409, 'You cannot suspend your own account');
  if (t.access_role !== 'user') throw reject(409, 'Change this person to a normal user before suspending');
  if (t.deleted_at) throw reject(409, 'This account is deleted');
  if (t.suspended_at) throw reject(409, 'Already suspended');
  const reason = needReason(q.reason);
  await logAdminAction(supabase, ctx, 'user.suspend', { type: 'user', id: t.id }, { reason });
  await supabase.from('profiles').update({ suspended_at: new Date().toISOString(), suspended_reason: reason }).eq('id', t.id);
  const ban = await supabase.auth.admin.updateUserById(t.id, { ban_duration: PERMANENT_BAN });
  if (ban.error) throw new Error(`Login block failed: ${ban.error.message}`);
  // The publisher only picks up 'scheduled', so 'paused' stops publishing. Emails check suspended_at when sending.
  const { data: paused } = await supabase.from('posts').update({ schedule_status: 'paused' }).eq('user_id', t.id).eq('schedule_status', 'scheduled').select('id');
  return { ok: true, pausedPosts: (paused || []).length };
}

export async function unsuspend(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  if (!t.suspended_at) throw reject(409, 'This account is not suspended');
  if (t.deleted_at) throw reject(409, 'This account is deleted');
  await logAdminAction(supabase, ctx, 'user.unsuspend', { type: 'user', id: t.id }, { reason: needReason(q.reason) });
  const ban = await supabase.auth.admin.updateUserById(t.id, { ban_duration: 'none' });
  if (ban.error) throw new Error(`Could not restore login: ${ban.error.message}`);
  await supabase.from('profiles').update({ suspended_at: null, suspended_reason: null }).eq('id', t.id);
  // Posts whose time passed during the suspension are held for approval by the publisher, never sent late.
  const { data: back } = await supabase.from('posts').update({ schedule_status: 'scheduled' }).eq('user_id', t.id).eq('schedule_status', 'paused').select('id');
  return { ok: true, restoredPosts: (back || []).length };
}

export async function resendWelcome(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  if (t.suspended_at || t.deleted_at) throw reject(409, 'Emails are paused for this account');
  if (!t.email) throw reject(404, 'No email address on file');
  await logAdminAction(supabase, ctx, 'user.resend_welcome', { type: 'user', id: t.id });
  const r = await sendWelcomeEmail(t.id, t.email, t.first_name || 'there');
  if (!r.sent) throw reject(502, `Not sent: ${r.reason || 'unknown reason'}`);
  await supabase.from('profiles').update({ welcome_email_sent: true }).eq('id', t.id);
  return { ok: true };
}

export async function setRole(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  const role = String(q.role);
  if (!(ROLES as readonly string[]).includes(role)) throw reject(400, 'Unknown role');
  if (!recentMfa(ctx.token)) throw Object.assign(reject(403, 'Enter your authenticator code again to change roles'), { code: 'mfa_recent_required' });
  if (t.id === ctx.userId) throw reject(409, 'You cannot change your own role');
  if (t.deleted_at || t.suspended_at) throw reject(409, 'Restore this account before changing its role');
  if (t.access_role === 'admin' && role !== 'admin') {
    const { count } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('access_role', 'admin');
    if ((count || 0) <= 1) throw reject(409, 'There must always be at least one admin');
  }
  await logAdminAction(supabase, ctx, 'user.role', { type: 'user', id: t.id }, { from: t.access_role, to: role });
  const { error } = await supabase.from('profiles').update({ access_role: role }).eq('id', t.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function deletePreview(supabase: SupabaseClient, userId: string) {
  const t = await loadTarget(supabase, userId);
  const head = { count: 'exact' as const, head: true };
  const n = async (q: PromiseLike<{ count: number | null }>) => (await q).count || 0;
  const [posts, published, scheduled, linkedin, emails, notes] = await Promise.all([
    n(supabase.from('posts').select('id', head).eq('user_id', t.id)),
    n(supabase.from('posts').select('id', head).eq('user_id', t.id).eq('status', 'published')),
    n(supabase.from('posts').select('id', head).eq('user_id', t.id).in('schedule_status', ['scheduled', 'needs_approval', 'paused'])),
    n(supabase.from('linkedin_connections').select('id', head).eq('user_id', t.id)),
    n(supabase.from('email_log').select('id', head).eq('user_id', t.id)),
    n(supabase.from('user_notes').select('id', head).eq('user_id', t.id)),
  ]);
  return {
    email: t.email, name: t.first_name, isAdmin: t.access_role !== 'user', alreadyDeleted: !!t.deleted_at,
    willDo: [
      t.stripe_subscription_id ? 'Cancel the Stripe subscription' : 'No Stripe subscription to cancel',
      linkedin ? 'Delete the stored LinkedIn connection and its tokens' : 'No LinkedIn connection stored',
      `Cancel ${scheduled} scheduled post${scheduled === 1 ? '' : 's'}`,
      'Block sign in and stop all emails right away',
      `Keep the account recoverable for 30 days, then remove ${posts} post${posts === 1 ? '' : 's'} (${published} published on LinkedIn stay on LinkedIn), ${emails} email log row${emails === 1 ? '' : 's'} and ${notes} note${notes === 1 ? '' : 's'}`,
    ],
  };
}

/** Cancels a Stripe subscription right away. A subscription Stripe no longer has counts as already cancelled. */
export async function cancelStripeSubscription(subscriptionId: string): Promise<void> {
  try { await new Stripe(process.env.STRIPE_SECRET_KEY!).subscriptions.cancel(subscriptionId); }
  catch (e: any) { if (e?.code !== 'resource_missing') throw new Error(`Stripe cancel failed, nothing else was changed: ${String(e?.message || e).slice(0, 160)}`); }
}

/**
 * The deletion itself, shared by the admin action and the account owner's own request. Billing first: if Stripe
 * fails we stop, so nobody keeps being charged for a deleted account. The account stays recoverable for 30 days,
 * then the purge job removes it.
 */
export async function applySoftDelete(supabase: SupabaseClient, t: Target, deletedBy: string, cancelSub: (id: string) => Promise<void> = cancelStripeSubscription) {
  if (t.stripe_subscription_id) await cancelSub(t.stripe_subscription_id);
  await supabase.from('linkedin_connections').delete().eq('user_id', t.id);
  await supabase.from('posts').update({ schedule_status: 'cancelled' }).eq('user_id', t.id).in('schedule_status', ['scheduled', 'needs_approval', 'paused', 'publishing']);
  // Block sign in before marking the account deleted: if this fails nothing is half deleted and a retry works.
  const ban = await supabase.auth.admin.updateUserById(t.id, { ban_duration: PERMANENT_BAN });
  if (ban.error) throw new Error(`Login block failed: ${ban.error.message}`);
  await supabase.from('profiles').update({ deleted_at: new Date().toISOString(), deleted_by: deletedBy, subscription_tier: 'free', subscription_status: 'cancelled' }).eq('id', t.id);
}

export async function softDelete(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const t = await loadTarget(supabase, String(q.userId));
  if (t.id === ctx.userId) throw reject(409, 'You cannot delete your own account here');
  if (t.access_role !== 'user') throw reject(409, 'Change this person to a normal user before deleting');
  if (t.deleted_at) throw reject(409, 'Already deleted');
  if (!t.email || String(q.confirmEmail || '').trim().toLowerCase() !== t.email.toLowerCase()) throw reject(400, 'The email you typed does not match');

  await logAdminAction(supabase, ctx, 'user.delete', { type: 'user', id: t.id }, { email: t.email, mode: 'soft', hardDeleteAfterDays: 30 });

  await applySoftDelete(supabase, t, ctx.userId);
  await logAdminAction(supabase, ctx, 'user.delete.completed', { type: 'user', id: t.id });
  return { ok: true };
}
