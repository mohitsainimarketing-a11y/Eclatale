import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { computeHealth, SEGMENTS, freshSignals, loadInsightsConfig } from './adminInsights';

const DAY = 86400000;
const MAX_WORDS = 1500;
/** More than this percent of words changed counts as a heavy edit. */
export const HEAVY_EDIT_PCT = 40;
export const HEALTH_KEEP_DAYS = 180;
export const SEGMENT_KEEP_DAYS = 400;
/** A rate on fewer people or posts than this is shown as "not enough data" instead of a percentage. */
export const MIN_SAMPLE = 10;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);

/**
 * Percent of words changed between the AI's text and the final text: the word level edit distance
 * divided by the longer of the two. 0 means untouched, 100 means nothing survived. Whitespace is ignored.
 */
export function wordEditRatio(original: string, final: string): number {
  const a = words(original), b = words(final);
  if (!a.length && !b.length) return 0;
  if (!a.length || !b.length) return 100;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.min(100, Math.round((100 * prev[b.length]) / Math.max(a.length, b.length)));
}
export const isHeavyEdit = (ratio: number) => ratio > HEAVY_EDIT_PCT;

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Measures PUBLISHED posts that came from AI text and have not been measured yet. Drafts are never measured. */
export async function measureEdits(supabase: SupabaseClient, limit = 500) {
  const { data, error } = await supabase.from('posts').select('id, content, original_content')
    .eq('status', 'published').is('edit_ratio', null).not('original_content', 'is', null).limit(limit);
  if (error) throw new Error(error.message);
  const posts = (data || []) as { id: string; content: string | null; original_content: string }[];
  let measured = 0;
  for (const group of chunks(posts, 25)) {
    await Promise.all(group.map(async p => {
      const { error: e } = await supabase.from('posts').update({ edit_ratio: wordEditRatio(p.original_content, p.content || '') }).eq('id', p.id);
      if (!e) measured++;
    }));
  }
  return { measured, more: posts.length === limit };
}

export async function snapshotHealth(supabase: SupabaseClient, now: number, day: string) {
  const people = await freshSignals(supabase);
  const rows = people.map(u => { const h = computeHealth(u, now); return { user_id: u.id, day, score: h.score, band: h.band, reasons: h.reasons }; });
  for (const group of chunks(rows, 500)) {
    const { error } = await supabase.from('user_health_daily').upsert(group, { onConflict: 'user_id,day' });
    if (error) throw new Error(error.message);
  }
  return { people: rows.length };
}

export async function snapshotSegments(supabase: SupabaseClient, now: number, day: string) {
  const [people, config] = [await freshSignals(supabase), await loadInsightsConfig(supabase)];
  const rows = SEGMENTS.map(s => ({ day, segment_key: s.key, count: people.filter(u => s.match(u, now, config)).length }));
  const { error } = await supabase.from('segment_counts_daily').upsert(rows, { onConflict: 'day,segment_key' });
  if (error) throw new Error(error.message);
  return { segments: rows.length };
}

export async function purgeSnapshots(supabase: SupabaseClient, now: number) {
  const cut = (days: number) => new Date(now - days * DAY).toISOString().slice(0, 10);
  const a = await supabase.from('user_health_daily').delete().lt('day', cut(HEALTH_KEEP_DAYS));
  const b = await supabase.from('segment_counts_daily').delete().lt('day', cut(SEGMENT_KEEP_DAYS));
  if (a.error || b.error) throw new Error((a.error || b.error)!.message);
  return { keptHealthDays: HEALTH_KEEP_DAYS, keptSegmentDays: SEGMENT_KEEP_DAYS };
}

export interface NightlyResult { at: string; ok: boolean; steps: Record<string, { ok: boolean; error?: string; [k: string]: unknown }> }

/**
 * The nightly job. Every step is independent and safe to repeat, so one failing step never blocks the rest.
 * The outcome is kept in admin_settings so the admin screens can show when it last ran and what failed.
 */
export async function runNightly(supabase: SupabaseClient, now = Date.now()): Promise<NightlyResult> {
  const day = new Date(now).toISOString().slice(0, 10);
  const steps: NightlyResult['steps'] = {};
  const step = async (name: string, fn: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = { ok: true, ...(await fn()) }; }
    catch (e: any) { steps[name] = { ok: false, error: String(e?.message || e).slice(0, 300) }; }
  };
  await step('measure_edits', () => measureEdits(supabase));
  await step('health', () => snapshotHealth(supabase, now, day));
  await step('segments', () => snapshotSegments(supabase, now, day));
  await step('cohorts', async () => { const { data, error } = await supabase.rpc('admin_build_cohort_weekly', { p_weeks: 26 }); if (error) throw new Error(error.message); return { rows: data }; });
  await step('ai_quality', async () => { const { data, error } = await supabase.rpc('admin_build_ai_quality', { p_weeks: 26 }); if (error) throw new Error(error.message); return { weeks: data }; });
  await step('purge', () => purgeSnapshots(supabase, now));
  const result: NightlyResult = { at: new Date(now).toISOString(), ok: Object.values(steps).every(s => s.ok), steps };
  await supabase.from('admin_settings').upsert({ key: 'nightly_last_run', value: result, updated_at: result.at });
  return result;
}

/** "Run now" from the admin screen. The audit entry is written first, and if it fails nothing runs. */
export async function runNightlyAsAdmin(supabase: SupabaseClient, ctx: AdminContext) {
  await logAdminAction(supabase, ctx, 'nightly.run', { type: 'job', id: 'admin-nightly' }, {});
  return runNightly(supabase);
}

async function lastRun(supabase: SupabaseClient): Promise<NightlyResult | null> {
  const { data } = await supabase.from('admin_settings').select('value').eq('key', 'nightly_last_run').maybeSingle();
  return ((data as any)?.value as NightlyResult) ?? null;
}

export async function healthTrend(supabase: SupabaseClient, q: Record<string, any>) {
  const days = [30, 90, 180].includes(Number(q.days)) ? Number(q.days) : 30;
  const { data, error } = await supabase.rpc('admin_health_trend', { p_days: days });
  if (error) throw new Error(error.message);
  const t = (data || {}) as any;
  return { days, latest: t.latest ?? null, previous: t.previous ?? null, series: t.days ?? [], movers: t.movers ?? [], lastRun: await lastRun(supabase) };
}

const pct = (n: number, d: number) => (d >= MIN_SAMPLE ? Math.round((100 * n) / d) : null);
const mondayOf = (t: number) => { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

export async function aiQuality(supabase: SupabaseClient, q: Record<string, any>, now = Date.now()) {
  const weeks = [8, 13, 26].includes(Number(q.weeks)) ? Number(q.weeks) : 13;
  const since = mondayOf(now - (weeks - 1) * 7 * DAY);
  const { data, error } = await supabase.from('ai_quality_weekly').select('*').gte('week', since).order('week', { ascending: true });
  if (error) throw new Error(error.message);
  const rows = (data || []) as any[];
  const recentCut = mondayOf(now - 7 * DAY); // this week and last week are still maturing
  const out = rows.map(r => ({
    week: r.week, drafts: r.drafts, rated: r.rated, thumbsUp: r.thumbs_up, thumbsUpRate: pct(r.thumbs_up, r.rated),
    measured: r.measured, heavyEdits: r.heavy_edits, heavyEditRate: pct(r.heavy_edits, r.measured), avgEditRatio: r.avg_edit_ratio === null ? null : Number(r.avg_edit_ratio),
    published: r.published, published7d: r.published_7d, publishThroughRate: pct(r.published_7d, r.drafts),
    costUsd: Number(r.cost_usd), costPerPublished: r.published > 0 ? Math.round((Number(r.cost_usd) / r.published) * 1000) / 1000 : null,
    maturing: r.week >= recentCut,
  }));
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
  const totals = {
    drafts: sum('drafts'), rated: sum('rated'), thumbsUp: sum('thumbs_up'), measured: sum('measured'), heavyEdits: sum('heavy_edits'),
    published: sum('published'), published7d: sum('published_7d'), costUsd: Math.round(sum('cost_usd') * 100) / 100,
  };
  return {
    weeks, minSample: MIN_SAMPLE, heavyEditPct: HEAVY_EDIT_PCT, series: out,
    totals: { ...totals, thumbsUpRate: pct(totals.thumbsUp, totals.rated), heavyEditRate: pct(totals.heavyEdits, totals.measured), publishThroughRate: pct(totals.published7d, totals.drafts),
      costPerPublished: totals.published > 0 ? Math.round((totals.costUsd / totals.published) * 1000) / 1000 : null },
    lastRun: await lastRun(supabase),
    note: `A rate needs at least ${MIN_SAMPLE} people or posts behind it, otherwise it says not enough data. Heavy edit means more than ${HEAVY_EDIT_PCT} percent of the words changed between the AI draft and the published post. Only published posts are measured. Posts written before this tracking started have no AI draft saved and are left out.`,
  };
}
