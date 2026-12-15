import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { PLAN_PRICE_USD } from './adminAiCost';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['info', 'warning', 'maintenance'];
// Built from code points so this file itself holds no dash characters (Rule Zero).
const DASHES = new RegExp("[" + String.fromCharCode(0x2013, 0x2014) + "]");

export interface AnnouncementInput { title: string; body: string; kind: string; plans: string[]; starts_at: string; ends_at: string | null; active: boolean; dismissible: boolean; link_url: string | null; link_label: string | null }

/** Checks and cleans what the admin typed. Text is shown as plain text, never as HTML. */
export function validateAnnouncement(q: Record<string, any>): AnnouncementInput {
  const title = String(q.title || '').trim(), body = String(q.body || '').trim();
  if (!title || title.length > 80) throw reject(400, 'The title needs 1 to 80 characters');
  if (!body || body.length > 400) throw reject(400, 'The message needs 1 to 400 characters');
  if (DASHES.test(title + body + String(q.link_label || ''))) throw reject(400, 'Please avoid long dashes. Use a period, comma or colon instead');
  const kind = String(q.kind || 'info');
  if (!KINDS.includes(kind)) throw reject(400, 'Unknown type');
  const plans = (Array.isArray(q.plans) ? q.plans : []).map(String);
  if (plans.some(p => !(p in PLAN_PRICE_USD))) throw reject(400, 'Unknown plan');
  const starts = q.starts_at ? new Date(q.starts_at) : new Date();
  const ends = q.ends_at ? new Date(q.ends_at) : null;
  if (isNaN(starts.getTime()) || (ends && isNaN(ends.getTime()))) throw reject(400, 'Check the dates');
  if (ends && ends <= starts) throw reject(400, 'The end must be after the start');
  let link_url: string | null = String(q.link_url || '').trim() || null;
  if (link_url) { try { const u = new URL(link_url); if (u.protocol !== 'https:') throw 0; link_url = u.toString(); } catch { throw reject(400, 'The link must be a full https address'); } }
  const link_label = link_url ? (String(q.link_label || '').trim().slice(0, 40) || 'Learn more') : null;
  return { title, body, kind, plans, starts_at: starts.toISOString(), ends_at: ends ? ends.toISOString() : null, active: q.active !== false, dismissible: kind === 'maintenance' ? q.dismissible === true : q.dismissible !== false, link_url, link_label };
}

export function statusOf(a: { active: boolean; starts_at: string; ends_at: string | null }, now = Date.now()): 'live' | 'scheduled' | 'ended' | 'paused' {
  if (!a.active) return 'paused';
  if (new Date(a.starts_at).getTime() > now) return 'scheduled';
  if (a.ends_at && new Date(a.ends_at).getTime() <= now) return 'ended';
  return 'live';
}

export async function announcementsList(supabase: SupabaseClient) {
  const { data, error } = await supabase.from('announcements').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return { announcements: (data || []).map((a: any) => ({ ...a, status: statusOf(a) })) };
}

export async function announcementSave(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const input = validateAnnouncement(q);
  const id = q.id ? String(q.id) : null;
  if (id && !UUID.test(id)) throw reject(400, 'Invalid announcement');
  await logAdminAction(supabase, ctx, id ? 'announcement.update' : 'announcement.create', { type: 'announcement', id: id || 'new' }, { title: input.title, kind: input.kind, plans: input.plans, active: input.active, starts_at: input.starts_at, ends_at: input.ends_at });
  const row = { ...input, updated_at: new Date().toISOString() };
  const { error } = id ? await supabase.from('announcements').update(row).eq('id', id) : await supabase.from('announcements').insert({ ...row, created_by: ctx.userId });
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function announcementDelete(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const id = String(q.id || '');
  if (!UUID.test(id)) throw reject(400, 'Invalid announcement');
  await logAdminAction(supabase, ctx, 'announcement.delete', { type: 'announcement', id }, {});
  const { error } = await supabase.from('announcements').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** What a signed in person should see right now. Only public fields, newest first, at most 3. */
export async function announcementsForUser(supabase: SupabaseClient, userId: string, now = new Date()) {
  const { data: p } = await supabase.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle();
  const tier = (p as any)?.subscription_tier || 'free';
  const iso = now.toISOString();
  const { data } = await supabase.from('announcements').select('id, title, body, kind, plans, dismissible, link_url, link_label, starts_at, ends_at')
    .eq('active', true).lte('starts_at', iso).order('starts_at', { ascending: false }).limit(50);
  const live = ((data || []) as any[]).filter(a => (!a.ends_at || new Date(a.ends_at) > now) && (!a.plans.length || a.plans.includes(tier)));
  return { announcements: live.slice(0, 3).map(({ id, title, body, kind, dismissible, link_url, link_label }) => ({ id, title, body, kind, dismissible, link_url, link_label })) };
}
