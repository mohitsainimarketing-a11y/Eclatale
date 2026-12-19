import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import {
  loadPlanLimits, invalidatePlanLimits, planLimitsSource, describeGates, TIERS, FEATURE_KEYS, COLUMN_KEYS, COUNT_KEYS,
  SERVER_ENFORCED, DEFAULT_GATES, type Tier,
} from './featureGates';
import { PLAN_PRICE_USD } from './adminAiCost';
import { PLAN_KEY_INFO, labelOf } from './planKeyInfo';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
export type GateValue = number | boolean | null;
const MAX_COUNT = 100000;
const isCount = (k: string) => (COUNT_KEYS as readonly string[]).includes(k);

export { PLAN_KEY_INFO, labelOf };

/** Checks the submitted values against the known keys and types. Unknown keys are refused, not ignored. */
export function validatePlanValues(values: unknown): Record<string, GateValue> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw reject(400, 'Send the plan values as an object.');
  const out: Record<string, GateValue> = {};
  for (const [key, v] of Object.entries(values as Record<string, unknown>)) {
    if (!(FEATURE_KEYS as string[]).includes(key)) throw reject(400, `Unknown setting: ${key}`);
    if (isCount(key)) {
      if (v === null) { out[key] = null; continue; }
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_COUNT) throw reject(400, `${key} must be a whole number from 0 to ${MAX_COUNT}, or unlimited.`);
      out[key] = v;
    } else {
      if (typeof v !== 'boolean') throw reject(400, `${key} must be on or off.`);
      out[key] = v;
    }
  }
  return out;
}

export interface Change { key: string; from: GateValue; to: GateValue }

export function diffGates(before: Record<string, GateValue>, after: Record<string, GateValue>): Change[] {
  return Object.keys(after).filter(k => before[k] !== after[k]).map(k => ({ key: k, from: before[k] ?? null, to: after[k] }));
}

/** Rank for comparing counts: null (unlimited) is the highest. */
const rank = (v: GateValue) => (v === null ? Infinity : Number(v));

/**
 * Changes that can lock people out. Turning content generation off, setting any cap to zero, or taking
 * anything away from the paid plan. These need an explicit confirmation from the admin.
 */
export function riskyChanges(plan: string, changes: Change[]): string[] {
  const out: string[] = [];
  for (const c of changes) {
    if (c.key === 'contentGeneration' && c.to === false) out.push('Turning off content generation stops everyone on this plan from writing posts.');
    else if (isCount(c.key) && c.to === 0) out.push(`Setting "${labelOf(c.key)}" to 0 blocks everyone on this plan.`);
    else if (plan !== 'free') {
      if (typeof c.from === 'boolean' && c.from === true && c.to === false) out.push(`Takes "${labelOf(c.key)}" away from people who are paying.`);
      else if (isCount(c.key) && rank(c.to) < rank(c.from)) out.push(`Lowers "${labelOf(c.key)}" for people who are paying.`);
    }
  }
  return out;
}

async function planUpdates(supabase: SupabaseClient) {
  const { data } = await supabase.from('plan_limits').select('plan, updated_at, updated_by');
  return new Map(((data || []) as any[]).map(r => [r.plan as string, r]));
}

/** Everything the plan editor shows: effective values, built in defaults, who is on each plan, and what is enforced. */
export async function plansEditor(supabase: SupabaseClient) {
  invalidatePlanLimits();
  await loadPlanLimits(supabase);
  const updates = await planUpdates(supabase);
  const counts: Record<string, number> = {};
  for (const t of TIERS) {
    const { count } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('subscription_tier', t).is('deleted_at', null);
    counts[t] = count || 0;
  }
  const defaults = (t: Tier) => Object.fromEntries(Object.entries(DEFAULT_GATES[t]).map(([k, v]) => [k, v === Infinity ? null : v]));
  return {
    source: planLimitsSource(),
    plans: TIERS.map(t => ({ tier: t, priceUsdMonthly: PLAN_PRICE_USD[t] ?? 0, users: counts[t], gates: describeGates(t), defaults: defaults(t), updatedAt: updates.get(t)?.updated_at || null })),
    keys: FEATURE_KEYS.map(k => ({ key: k, label: labelOf(k), help: PLAN_KEY_INFO[k]?.help || null, kind: isCount(k) ? 'count' : 'toggle', enforced: SERVER_ENFORCED.includes(k) })),
    note: 'Prices come from Stripe and are not edited here. A change reaches every server within 5 minutes. If this table cannot be read the app keeps the last good limits, or the built in defaults.',
  };
}

export async function planLimitsSave(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const plan = String(q.plan || '');
  if (!(TIERS as string[]).includes(plan)) throw reject(400, 'Unknown plan');
  const clean = validatePlanValues(q.values);
  invalidatePlanLimits();
  await loadPlanLimits(supabase);
  const before = describeGates(plan) as Record<string, GateValue>;
  const after: Record<string, GateValue> = { ...before, ...clean };
  const changes = diffGates(before, after);
  if (!changes.length) return { ok: true, changed: 0, changes: [] };
  const risky = riskyChanges(plan, changes);
  if (risky.length && q.confirmRisky !== true) throw Object.assign(reject(409, risky.join(' ')), { risky, code: 'confirm_risky' });

  // The audit entry is written first. If it fails, nothing changes.
  await logAdminAction(supabase, ctx, 'plan_limits.update', { type: 'plan', id: plan }, { changes, confirmedRisky: risky.length > 0 });

  const features: Record<string, GateValue> = {};
  for (const k of FEATURE_KEYS) if (!(COLUMN_KEYS as readonly string[]).includes(k)) features[k] = after[k];
  const { error } = await supabase.from('plan_limits').upsert({
    plan, posts_per_week: after.postsPerWeek, ai_generations_per_day: after.aiGenerationsPerDay, image_templates: after.imageTemplates,
    features, updated_by: ctx.userId, updated_at: new Date().toISOString(),
  }, { onConflict: 'plan' });
  if (error) throw new Error(error.message);
  invalidatePlanLimits();
  return { ok: true, changed: changes.length, changes };
}
