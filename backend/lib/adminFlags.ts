import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { describeGates } from './featureGates';
import { PLAN_PRICE_USD } from './adminAiCost';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[a-z0-9_]{2,60}$/;

export interface Flag { key: string; description: string; enabled: boolean; rollout_percent: number; plans: string[]; allow_user_ids: string[] }

/** Stable 0 to 99 bucket for a person and flag, so the same person always gets the same answer. */
export function bucket(key: string, userId: string): number {
  return createHash('sha256').update(`${key}:${userId}`).digest().readUInt32BE(0) % 100;
}

/**
 * Decides whether a flag is on for someone. Order matters:
 * off means off for everyone (the kill switch), then the allow list wins, then plan, then percentage.
 * Anonymous callers only get a flag that is fully rolled out and not limited to plans.
 */
export function evalFlag(flag: Flag, who: { userId?: string | null; tier?: string | null }): boolean {
  if (!flag.enabled) return false;
  if (who.userId && flag.allow_user_ids.includes(who.userId)) return true;
  if (flag.plans.length && !flag.plans.includes(who.tier || 'free')) return false;
  if (flag.rollout_percent >= 100) return true;
  if (!who.userId || flag.rollout_percent <= 0) return false;
  return bucket(flag.key, who.userId) < flag.rollout_percent;
}

let cache: { at: number; flags: Flag[] } | null = null;
export const resetFlagCache = () => { cache = null; };

async function allFlags(supabase: SupabaseClient): Promise<Flag[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.flags;
  const { data, error } = await supabase.from('feature_flags').select('key, description, enabled, rollout_percent, plans, allow_user_ids').order('key');
  if (error) throw new Error(error.message);
  cache = { at: Date.now(), flags: (data || []) as Flag[] };
  return cache.flags;
}

/** Use this anywhere on the server to ask whether a flag is on. A missing flag is off, and a failure is off. */
export async function isFlagOn(supabase: SupabaseClient, key: string, userId?: string | null, tier?: string | null): Promise<boolean> {
  try { const f = (await allFlags(supabase)).find(x => x.key === key); return !!f && evalFlag(f, { userId, tier }); } catch { return false; }
}

/** All flags as seen by one signed in person (key to true or false). Contains no admin only detail. */
export async function flagsForUser(supabase: SupabaseClient, userId: string): Promise<Record<string, boolean>> {
  const { data } = await supabase.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle();
  const tier = (data as any)?.subscription_tier || 'free';
  const out: Record<string, boolean> = {};
  try { for (const f of await allFlags(supabase)) out[f.key] = evalFlag(f, { userId, tier }); } catch { /* none on */ }
  return out;
}

export async function flagsList(supabase: SupabaseClient) {
  resetFlagCache();
  const { data, error } = await supabase.from('feature_flags').select('*').order('key');
  if (error) throw new Error(error.message);
  return { flags: data || [] };
}

export async function flagSave(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const key = String(q.key || '').trim();
  if (!KEY.test(key)) throw reject(400, 'Use 2 to 60 lowercase letters, numbers or underscores for the key');
  const pct = Number(q.rollout_percent ?? 100);
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw reject(400, 'Rollout must be a whole number from 0 to 100');
  const plans = (Array.isArray(q.plans) ? q.plans : []).map(String);
  if (plans.some(p => !(p in PLAN_PRICE_USD))) throw reject(400, 'Unknown plan');
  const allow = (Array.isArray(q.allow_user_ids) ? q.allow_user_ids : []).map((x: any) => String(x).trim()).filter(Boolean);
  if (allow.length > 200 || allow.some((u: string) => !UUID.test(u))) throw reject(400, 'The allow list needs valid user ids, at most 200');
  const row = { key, description: String(q.description || '').slice(0, 300), enabled: !!q.enabled, rollout_percent: pct, plans, allow_user_ids: allow, updated_at: new Date().toISOString(), updated_by: ctx.userId };
  const { data: before } = await supabase.from('feature_flags').select('enabled, rollout_percent, plans').eq('key', key).maybeSingle();
  await logAdminAction(supabase, ctx, before ? 'flag.update' : 'flag.create', { type: 'flag', id: key }, { before, after: { enabled: row.enabled, rollout_percent: pct, plans, allowCount: allow.length } });
  const { error } = await supabase.from('feature_flags').upsert(row, { onConflict: 'key' });
  if (error) throw new Error(error.message);
  resetFlagCache();
  return { ok: true };
}

export async function flagDelete(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const key = String(q.key || '');
  if (!KEY.test(key)) throw reject(400, 'A valid key is required');
  await logAdminAction(supabase, ctx, 'flag.delete', { type: 'flag', id: key }, {});
  const { error } = await supabase.from('feature_flags').delete().eq('key', key);
  if (error) throw new Error(error.message);
  resetFlagCache();
  return { ok: true };
}

/** Read only view of what each plan includes today, with how many people are on each. */
export async function plansView(supabase: SupabaseClient) {
  const tiers = Object.keys(PLAN_PRICE_USD);
  const counts: Record<string, number> = {};
  for (const t of tiers) {
    const { count } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('subscription_tier', t).is('deleted_at', null);
    counts[t] = count || 0;
  }
  return {
    plans: tiers.map(t => ({ tier: t, priceUsdMonthly: PLAN_PRICE_USD[t], users: counts[t], gates: describeGates(t) })),
    note: 'This is a read only view. Plan limits live in the product code on both the server and the app, so they are changed with a release, not from here, to avoid locking paying people out by accident.',
  };
}
