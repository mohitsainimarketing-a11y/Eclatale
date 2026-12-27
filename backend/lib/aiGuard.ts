import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { currentAiContext } from './aiLedger';
import { logAdminAction, type AdminContext } from './adminAuth';

/** Daily AI spend caps in US dollars, per person by plan, plus an optional stop when the whole day's budget is used. */
export interface AiCaps { freeUsd: number; paidUsd: number; hardStop: boolean }
export const DEFAULT_CAPS: AiCaps = { freeUsd: 0.5, paidUsd: 3, hardStop: false };
export const CAP_RANGE = { min: 0.05, max: 1000 };
const TTL = 60_000;

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= CAP_RANGE.min && n <= CAP_RANGE.max;

/** Anything missing or out of range falls back to the default for that field, so bad stored data never disables a cap. */
export function normalizeCaps(v: any): AiCaps {
  const free = Number(v?.freeUsd), paid = Number(v?.paidUsd);
  return { freeUsd: valid(free) ? free : DEFAULT_CAPS.freeUsd, paidUsd: valid(paid) ? paid : DEFAULT_CAPS.paidUsd, hardStop: v?.hardStop === true };
}

export type Decision = { allowed: true } | { allowed: false; reason: 'user' | 'global'; message: string };

export function capDecision(i: { tier: string; userSpend: number; globalSpend: number; caps: AiCaps; dailyBudget: number | null }): Decision {
  if (i.caps.hardStop && i.dailyBudget && i.globalSpend >= i.dailyBudget) {
    return { allowed: false, reason: 'global', message: 'AI features are paused for the rest of today because of heavy demand. They come back at midnight UTC.' };
  }
  const cap = i.tier === 'individual' ? i.caps.paidUsd : i.caps.freeUsd;
  if (i.userSpend >= cap) return { allowed: false, reason: 'user', message: "You have reached today's AI limit for your plan. It resets at midnight UTC." };
  return { allowed: true };
}

let client: SupabaseClient | null = null;
function db(): SupabaseClient | null {
  if (client) return client;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  return client;
}

let shared: { at: number; caps: AiCaps; budget: number | null; globalSpend: number } | null = null;
const people = new Map<string, { at: number; tier: string; spend: number }>();
export function resetAiGuardCache(): void { shared = null; people.clear(); }

const dayStart = (ms: number) => { const d = new Date(ms); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString(); };
const sum = (rows: any[] | null) => (rows || []).reduce((a, r) => a + Number(r.cost_usd || 0), 0);

async function loadShared(s: SupabaseClient, now: number) {
  if (shared && now - shared.at < TTL) return shared;
  const { data } = await s.from('admin_settings').select('key, value').in('key', ['ai_caps', 'ai_budget']);
  const byKey = new Map(((data || []) as any[]).map(r => [r.key, r.value]));
  const caps = normalizeCaps(byKey.get('ai_caps'));
  const b = Number((byKey.get('ai_budget') as any)?.dailyUsd);
  const budget = b > 0 ? b : null;
  let globalSpend = 0;
  if (caps.hardStop && budget) { const { data: rows } = await s.from('ai_usage').select('cost_usd').gte('created_at', dayStart(now)).limit(100000); globalSpend = sum(rows as any[]); }
  shared = { at: now, caps, budget, globalSpend };
  return shared;
}

async function loadPerson(s: SupabaseClient, userId: string, now: number) {
  const hit = people.get(userId);
  if (hit && now - hit.at < TTL) return hit;
  const [{ data: prof }, { data: rows }] = await Promise.all([
    s.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle(),
    s.from('ai_usage').select('cost_usd').eq('user_id', userId).gte('created_at', dayStart(now)).limit(5000),
  ]);
  const entry = { at: now, tier: String((prof as any)?.subscription_tier || 'free'), spend: sum(rows as any[]) };
  if (people.size > 2000) people.clear();
  people.set(userId, entry);
  return entry;
}

/**
 * Called before every user triggered AI call. System calls with no user (crons, previews) pass. Any error in here
 * lets the call through, because a broken guard must never take the product down. Numbers are cached for a minute,
 * so one person can overshoot a cap by about one minute of use.
 */
export async function guardAiCall(opts: { now?: number; supabase?: SupabaseClient | null; userId?: string | null } = {}): Promise<Decision> {
  try {
    const userId = opts.userId === undefined ? currentAiContext().userId : opts.userId;
    if (!userId) return { allowed: true };
    const s = opts.supabase === undefined ? db() : opts.supabase;
    if (!s) return { allowed: true };
    const now = opts.now ?? Date.now();
    const sh = await loadShared(s, now);
    const p = await loadPerson(s, userId, now);
    return capDecision({ tier: p.tier, userSpend: p.spend, globalSpend: sh.globalSpend, caps: sh.caps, dailyBudget: sh.budget });
  } catch { return { allowed: true }; }
}

export async function getCaps(s: SupabaseClient): Promise<AiCaps> {
  const { data } = await s.from('admin_settings').select('value').eq('key', 'ai_caps').maybeSingle();
  return normalizeCaps((data as any)?.value);
}

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });

export async function setAiCaps(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const free = Number(q.freeUsd), paid = Number(q.paidUsd);
  if (!valid(free) || !valid(paid)) throw reject(400, `Enter amounts between ${CAP_RANGE.min} and ${CAP_RANGE.max} dollars`);
  if (q.hardStop !== undefined && typeof q.hardStop !== 'boolean') throw reject(400, 'Invalid stop setting');
  const next: AiCaps = { freeUsd: free, paidUsd: paid, hardStop: q.hardStop === true };
  const from = await getCaps(supabase);
  await logAdminAction(supabase, ctx, 'ai.caps', { type: 'setting', id: 'ai_caps' }, { from, to: next });
  const { error } = await supabase.from('admin_settings').upsert({ key: 'ai_caps', value: next, updated_by: ctx.userId, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  resetAiGuardCache();
  return { ok: true, caps: next };
}
