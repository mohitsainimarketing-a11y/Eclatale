import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { getCaps } from './aiGuard';
import { sendRawEmail } from './emailService';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });

// Monthly price per plan, used to compare what a person costs with what they pay. The plan editor
// will make these editable later; for now they match the public pricing page.
export const PLAN_PRICE_USD: Record<string, number> = { free: 0, individual: 19 };

export type CostFlag = 'loss' | 'free_heavy' | null;

/** Flags paid people whose AI cost beat their price for the period, and free people using a lot. */
export function flagUser(tier: string, cost: number, days: number): { revenue: number; margin: number; flag: CostFlag } {
  const revenue = Math.round(((PLAN_PRICE_USD[tier] ?? 0) * days / 30) * 100) / 100;
  const margin = Math.round((revenue - cost) * 100) / 100;
  const paid = (PLAN_PRICE_USD[tier] ?? 0) > 0;
  const flag: CostFlag = paid ? (cost > revenue ? 'loss' : null) : (cost > 1 ? 'free_heavy' : null);
  return { revenue, margin, flag };
}

export async function aiCostReport(supabase: SupabaseClient, q: Record<string, any>) {
  const days = [1, 7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
  const { data, error } = await supabase.rpc('admin_ai_cost', { p_days: days });
  if (error) throw new Error(error.message);
  const r = data as any;
  const budget = await getBudget(supabase);
  const today = await todaySpend(supabase);
  const haiku = (r.byModel || []).filter((m: any) => /haiku/i.test(m.model)).reduce((a: number, m: any) => a + Number(m.calls), 0);
  return {
    days, ...r,
    topUsers: (r.topUsers || []).map((u: any) => ({ ...u, ...flagUser(u.tier, Number(u.cost), days) })),
    haikuShare: r.totals.calls ? Math.round((haiku / Number(r.totals.calls)) * 100) : null,
    budget: { dailyUsd: budget, spentTodayUsd: today },
    caps: await getCaps(supabase),
    note: 'History starts the day the ledger went live. Costs use configured per token prices, and models without a configured price are shown as estimated.',
  };
}

async function setting(supabase: SupabaseClient, key: string): Promise<any> {
  const { data } = await supabase.from('admin_settings').select('value').eq('key', key).maybeSingle();
  return (data as any)?.value ?? null;
}

export async function getBudget(supabase: SupabaseClient): Promise<number | null> {
  const v = await setting(supabase, 'ai_budget');
  return v && Number(v.dailyUsd) > 0 ? Number(v.dailyUsd) : null;
}

export async function todaySpend(supabase: SupabaseClient, now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const { data } = await supabase.from('ai_usage').select('cost_usd').gte('created_at', start).limit(100000);
  return Math.round(((data || []) as any[]).reduce((a, r) => a + Number(r.cost_usd), 0) * 100) / 100;
}

export async function setBudget(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const raw = q.dailyUsd === null || q.dailyUsd === '' ? null : Number(q.dailyUsd);
  if (raw !== null && !(raw > 0 && raw <= 10000)) throw reject(400, 'Enter an amount between 0.01 and 10000, or leave it blank to turn the budget off');
  await logAdminAction(supabase, ctx, 'ai.budget', { type: 'setting', id: 'ai_budget' }, { dailyUsd: raw });
  const { error } = await supabase.from('admin_settings').upsert({ key: 'ai_budget', value: { dailyUsd: raw }, updated_by: ctx.userId, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** Level of the budget used so far: 0 below 80 percent, 80, or 100. */
export function budgetLevel(spent: number, budget: number): 0 | 80 | 100 { return spent >= budget ? 100 : spent >= budget * 0.8 ? 80 : 0; }

/** Runs hourly. Emails the admins once per level per day when spend nears or passes the daily budget. */
export async function checkBudget(supabase: SupabaseClient, now = new Date()) {
  const budget = await getBudget(supabase);
  if (!budget) return { checked: false, reason: 'no_budget_set' };
  const spent = await todaySpend(supabase, now);
  const level = budgetLevel(spent, budget);
  if (level === 0) return { checked: true, spent, budget, alerted: false };
  const day = now.toISOString().slice(0, 10);
  const last = await setting(supabase, 'ai_budget_alerted');
  const already = last?.day === day ? Number(last.level) : 0;
  if (level <= already) return { checked: true, spent, budget, alerted: false };

  const { data: admins } = await supabase.from('profiles').select('id').eq('access_role', 'admin');
  const subject = level === 100 ? `AI budget reached: $${spent.toFixed(2)} of $${budget.toFixed(2)} today` : `AI budget at 80 percent: $${spent.toFixed(2)} of $${budget.toFixed(2)} today`;
  let sent = 0;
  for (const a of (admins || []) as any[]) {
    const { data: au } = await supabase.auth.admin.getUserById(a.id);
    if (!au?.user?.email) continue;
    try { await sendRawEmail({ to: au.user.email, subject, text: `${subject}.\n\nThe daily AI budget is $${budget.toFixed(2)}. Today's spend so far is $${spent.toFixed(2)}.\n\nSee the AI cost screen in Eclatale Admin for the breakdown by feature and user.` }); sent++; } catch { /* try the next admin */ }
  }
  await supabase.from('admin_settings').upsert({ key: 'ai_budget_alerted', value: { day, level }, updated_at: new Date().toISOString() });
  return { checked: true, spent, budget, alerted: true, level, emailed: sent };
}
