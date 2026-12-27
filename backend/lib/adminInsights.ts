import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';

const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const DAY = 86400000;

export interface Signals {
  id: string; email: string; createdAt: string; lastActiveAt: string | null; tier: string; status: string | null; trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean; suspended: boolean; postsTotal: number; published30: number; publishedTotal: number; lastPostAt: string | null;
  liConnected: boolean; tokenExpiresAt: string | null; personaDone: boolean; aiCalls30: number; aiCost30: number; failedPublishes30: number;
  /** Days in the last 14 the person opened the app. Counting started when app opens began being recorded. */
  activeDays14?: number;
  /** Thumbs down given to drafts in the last 30 days. */
  thumbsDown30?: number;
  /** The person's latest answered NPS score, or null when they have never answered. */
  npsScore?: number | null;
  /** Posts published in the last 30 days where more than 40 percent of the AI's words were changed. */
  heavyEdits30?: number;
}

/** Settings an admin can change. Stored in admin_settings. */
export interface InsightsConfig { heavyEditorMin: number }
export const DEFAULT_CONFIG: InsightsConfig = { heavyEditorMin: 3 };
export const HEAVY_EDITOR_MIN_RANGE = { min: 1, max: 50 };

const ms = (s: string | null) => (s ? new Date(s).getTime() : null);
const daysSince = (s: string | null, now: number) => (s ? Math.floor((now - new Date(s).getTime()) / DAY) : null);
const isPaid = (u: Signals) => u.tier !== 'free';

/** Days since the person last did anything we can see: opened the app or made a post. */
export function inactiveDays(u: Signals, now: number): number | null {
  const last = Math.max(ms(u.lastActiveAt) ?? 0, ms(u.lastPostAt) ?? 0);
  return last ? Math.floor((now - last) / DAY) : null;
}

export interface Health { score: number; band: 'healthy' | 'at_risk' | 'churning' | 'new'; reasons: string[] }

/**
 * A 0 to 100 score built from four visible parts, so it can be explained to a person:
 * recency 35, output 25 (published posts only), setup 20, and billing and reliability 20.
 * People in their first 7 days are shown as new instead of being scored low for having no history.
 */
export function computeHealth(u: Signals, now = Date.now()): Health {
  const reasons: string[] = [];
  const idle = inactiveDays(u, now);
  const recency = idle === null ? 0 : idle <= 3 ? 35 : idle <= 7 ? 28 : idle <= 14 ? 18 : idle <= 30 ? 8 : 0;
  if (idle === null) reasons.push('No activity recorded'); else if (idle > 14) reasons.push(`Inactive for ${idle} days`);

  const p = u.published30;
  const output = p === 0 ? 0 : p === 1 ? 8 : p <= 3 ? 15 : p <= 7 ? 21 : 25;
  if (p === 0) reasons.push('No published posts in 30 days');

  const setup = (u.liConnected ? 8 : 0) + (u.personaDone ? 6 : 0) + (u.publishedTotal > 0 ? 6 : 0);
  if (!u.liConnected) reasons.push('LinkedIn not connected');

  let risk = 20;
  if (u.status === 'past_due') { risk = 0; reasons.push('Payment is failing'); }
  else {
    if (u.cancelAtPeriodEnd) { risk -= 12; reasons.push('Set to cancel at period end'); }
    const exp = ms(u.tokenExpiresAt);
    if (u.liConnected && exp !== null && exp < now) { risk -= 6; reasons.push('LinkedIn connection expired'); }
    if (u.failedPublishes30 >= 2) { risk -= 5; reasons.push(`${u.failedPublishes30} failed publishes in 30 days`); }
  }
  const score = Math.max(0, Math.min(100, recency + output + setup + Math.max(0, risk)));
  const age = daysSince(u.createdAt, now) ?? 999;
  const band = age < 7 ? 'new' : score >= 70 ? 'healthy' : score >= 40 ? 'at_risk' : 'churning';
  return { score, band, reasons };
}

export interface SegmentDef { key: string; label: string; help: string; match: (u: Signals, now: number, cfg?: InsightsConfig) => boolean; describe?: (cfg: InsightsConfig) => string }
export const SEGMENTS: SegmentDef[] = [
  { key: 'payment_failing', label: 'Payment failing', help: 'Subscription is past due. Worth a personal email.', match: u => u.status === 'past_due' },
  { key: 'trial_ending', label: 'Trial ending in 3 days', help: 'On a trial that ends within 3 days.', match: (u, n) => u.status === 'trialing' && (ms(u.trialEndsAt) ?? 0) > n && (ms(u.trialEndsAt) ?? 0) <= n + 3 * DAY },
  { key: 'paid_inactive', label: 'Paying but inactive 14+ days', help: 'The people most likely to cancel next.', match: (u, n) => isPaid(u) && (inactiveDays(u, n) ?? 999) >= 14 },
  { key: 'cancelling', label: 'Set to cancel', help: 'Will cancel at the end of the current period.', match: u => u.cancelAtPeriodEnd },
  { key: 'connected_never_published', label: 'Connected LinkedIn, never published', help: 'Set up but stuck before the first post, 3+ days after signing up.', match: (u, n) => u.liConnected && u.publishedTotal === 0 && (daysSince(u.createdAt, n) ?? 0) >= 3 },
  { key: 'never_created', label: 'Signed up, never made a post', help: 'Signed up 2+ days ago and has not created anything.', match: (u, n) => u.postsTotal === 0 && (daysSince(u.createdAt, n) ?? 0) >= 2 },
  { key: 'failing_publishes', label: 'Publishing keeps failing', help: '2 or more failed publishes in 30 days.', match: u => u.failedPublishes30 >= 2 },
  { key: 'token_expiring', label: 'LinkedIn connection expired or expiring', help: 'Expired, or expiring within 7 days. Scheduled posts will fail.', match: (u, n) => u.liConnected && (ms(u.tokenExpiresAt) ?? Infinity) < n + 7 * DAY },
  { key: 'power_users', label: 'Power users', help: '8 or more published posts in 30 days. Good for testimonials and feedback.', match: u => u.published30 >= 8 },
  { key: 'thumbs_down_repeat', label: 'Rated drafts down 2+ times', help: 'Gave a thumbs down to 2 or more drafts in 30 days. Worth asking what is wrong with the drafts.', match: u => (u.thumbsDown30 ?? 0) >= 2 },
  { key: 'nps_detractors', label: 'NPS detractors', help: 'Their latest NPS answer was 0 to 6. Worth a personal reply.', match: u => typeof u.npsScore === 'number' && u.npsScore <= 6 },
  { key: 'heavy_editors', label: 'Heavy editors', help: 'Rewrite most of the AI draft before posting.',
    describe: cfg => `Changed more than 40 percent of the words in ${cfg.heavyEditorMin} or more published posts in 30 days. They may need a better voice setup.`,
    match: (u, _n, cfg) => (u.heavyEdits30 ?? 0) >= (cfg?.heavyEditorMin ?? DEFAULT_CONFIG.heavyEditorMin) },
  { key: 'heavy_ai_free', label: 'Free plan, heavy AI use', help: 'Free people costing more than $1 of AI in 30 days.', match: u => !isPaid(u) && u.aiCost30 > 1 },
];

let cache: { at: number; rows: Signals[] } | null = null;
export const resetInsightsCache = () => { cache = null; };

async function signals(supabase: SupabaseClient): Promise<Signals[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.rows;
  const { data, error } = await supabase.rpc('admin_user_signals');
  if (error) throw new Error(error.message);
  const rows = ((data || []) as Signals[]).filter(u => !u.suspended);
  cache = { at: Date.now(), rows };
  return rows;
}

/** Signals read straight from the database, ignoring the one minute cache. Used by the nightly snapshot. */
export async function freshSignals(supabase: SupabaseClient): Promise<Signals[]> { cache = null; return signals(supabase); }

/** Admin editable settings. A failed read falls back to the defaults so the segments page still opens. */
export async function loadInsightsConfig(supabase: SupabaseClient): Promise<InsightsConfig> {
  try {
    const { data } = await supabase.from('admin_settings').select('value').eq('key', 'heavy_editor_min').maybeSingle();
    const n = Number((data as any)?.value?.min);
    return { heavyEditorMin: Number.isInteger(n) && n >= HEAVY_EDITOR_MIN_RANGE.min && n <= HEAVY_EDITOR_MIN_RANGE.max ? n : DEFAULT_CONFIG.heavyEditorMin };
  } catch { return { ...DEFAULT_CONFIG }; }
}

/** How many heavily edited posts in 30 days make someone a heavy editor. Audited, and the audit entry comes first. */
export async function setHeavyEditorMin(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const n = typeof q.min === 'number' ? q.min : /^\d{1,3}$/.test(String(q.min ?? '')) ? Number(q.min) : NaN;
  if (!Number.isInteger(n) || n < HEAVY_EDITOR_MIN_RANGE.min || n > HEAVY_EDITOR_MIN_RANGE.max) {
    throw reject(400, `Enter a whole number from ${HEAVY_EDITOR_MIN_RANGE.min} to ${HEAVY_EDITOR_MIN_RANGE.max}`);
  }
  const before = await loadInsightsConfig(supabase);
  await logAdminAction(supabase, ctx, 'segments.heavy_editor_min', { type: 'setting', id: 'heavy_editor_min' }, { from: before.heavyEditorMin, to: n });
  const { error } = await supabase.from('admin_settings').upsert({ key: 'heavy_editor_min', value: { min: n }, updated_by: ctx.userId, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  resetInsightsCache();
  return { ok: true, heavyEditorMin: n };
}

export async function healthOverview(supabase: SupabaseClient, q: Record<string, any>, now = Date.now()) {
  const rows = (await signals(supabase)).map(u => ({ u, h: computeHealth(u, now) }));
  const bands = { healthy: 0, at_risk: 0, churning: 0, new: 0 };
  for (const r of rows) bands[r.h.band]++;
  const filter = ['healthy', 'at_risk', 'churning', 'new'].includes(String(q.band)) ? String(q.band) : null;
  const list = rows.filter(r => !filter || r.h.band === filter).sort((a, b) => a.h.score - b.h.score).slice(0, 100)
    .map(r => ({ id: r.u.id, email: r.u.email, tier: r.u.tier, score: r.h.score, band: r.h.band, reasons: r.h.reasons, inactiveDays: inactiveDays(r.u, now), activeDays14: r.u.activeDays14 ?? 0 }));
  const paidChurning = rows.filter(r => isPaid(r.u) && r.h.band === 'churning').length;
  return {
    total: rows.length, bands, paidChurning, people: list, trackingSince: await trackingSince(supabase),
    note: 'Score out of 100: recency 35, published posts 25, setup 20, billing and reliability 20. Healthy is 70 and up, at risk 40 to 69, churning under 40. People in their first 7 days show as new.',
  };
}

/** The day real app opens started being recorded. Before it, the 14 day count is only an estimate from posts and sign ins. */
export async function trackingSince(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase.from('user_activity_days').select('first_seen_at').eq('source', 'app').order('first_seen_at', { ascending: true }).limit(1).maybeSingle();
  return (data as any)?.first_seen_at ?? null;
}

export async function segmentsSummary(supabase: SupabaseClient, now = Date.now()) {
  const rows = await signals(supabase);
  const config = await loadInsightsConfig(supabase);
  // Daily counts for the last 30 days, oldest first. Empty until the nightly job has run.
  let trend: Record<string, number[]> = {}; let trendFrom: string | null = null;
  try {
    const since = new Date(now - 30 * DAY).toISOString().slice(0, 10);
    const { data } = await supabase.from('segment_counts_daily').select('day, segment_key, count').gte('day', since).order('day', { ascending: true }).limit(5000);
    for (const r of (data || []) as any[]) { (trend[r.segment_key] ||= []).push(Number(r.count)); if (!trendFrom || r.day < trendFrom) trendFrom = r.day; }
  } catch { trend = {}; }
  return {
    total: rows.length, config, trend, trendFrom,
    segments: SEGMENTS.map(s => ({ key: s.key, label: s.label, help: s.describe ? s.describe(config) : s.help, count: rows.filter(u => s.match(u, now, config)).length })),
  };
}

export async function segmentMembers(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>, now = Date.now()) {
  const def = SEGMENTS.find(s => s.key === String(q.key));
  if (!def) throw reject(400, 'Unknown segment');
  const config = await loadInsightsConfig(supabase);
  const members = (await signals(supabase)).filter(u => def.match(u, now, config));
  if (q.export === true) await logAdminAction(supabase, ctx, 'segment.export', { type: 'segment', id: def.key }, { count: members.length });
  const rows = members.slice(0, 500).map(u => ({ id: u.id, email: u.email, tier: u.tier, health: computeHealth(u, now).score, inactiveDays: inactiveDays(u, now), published30: u.published30, createdAt: u.createdAt }));
  return { key: def.key, label: def.label, count: members.length, truncated: members.length > 500, members: rows };
}

export async function cohorts(supabase: SupabaseClient, q: Record<string, any>, now = Date.now()) {
  const weeks = [4, 8, 12, 26].includes(Number(q.weeks)) ? Number(q.weeks) : 8;
  const { data, error } = await supabase.rpc('admin_cohorts', { p_weeks: weeks });
  if (error) throw new Error(error.message);
  const today = new Date(now);
  const metric = (['posted', 'app', 'published'] as const).find(m => m === q.metric) ?? 'posted';

  // The stored weekly table, rebuilt every night. Missing or unreadable means we fall back to the live numbers.
  const stored = new Map<string, { active: number; appTracked: boolean }>();
  let builtAt: string | null = null;
  try {
    const { data: cw } = await supabase.from('cohort_weekly').select('cohort_week, week_offset, active_posted, active_app, published, app_tracked, built_at').limit(5000);
    const col = metric === 'app' ? 'active_app' : metric === 'published' ? 'published' : 'active_posted';
    for (const r of (cw || []) as any[]) {
      stored.set(`${r.cohort_week}:${r.week_offset}`, { active: Number(r[col]), appTracked: !!r.app_tracked });
      if (!builtAt || r.built_at > builtAt) builtAt = r.built_at;
    }
  } catch { stored.clear(); }
  const usedStored = stored.size > 0;

  const rows = ((data || []) as any[]).map(c => {
    const start = new Date(c.cohort + 'T00:00:00Z').getTime();
    const elapsed = Math.floor((now - start) / (7 * DAY)); // week 0 is the signup week
    const by: Record<number, number> = {}; for (const r of c.retention) by[r.week] = r.active;
    const retention = Array.from({ length: Math.min(elapsed, 25) + 1 }, (_, k) => {
      const s = usedStored ? stored.get(`${c.cohort}:${k}`) : undefined;
      const active = s ? s.active : (by[k] ?? 0);
      return { week: k, active, pct: c.size ? Math.round((active / c.size) * 100) : 0, estimated: metric === 'app' && !!s && !s.appTracked };
    });
    return { cohort: c.cohort, size: c.size, stages: c.stages, retention };
  });
  const NOTES: Record<string, string> = {
    posted: 'Active means the person created at least one post that week.',
    app: 'Active means the person opened the app that week. Weeks marked as estimated come from before app opens were recorded, so they are built from posts and sign ins and run low.',
    published: 'Active means the person published at least one post to LinkedIn that week.',
  };
  return { weeks, metric, metricApplied: usedStored ? metric : 'posted', source: usedStored ? 'stored' : 'live', builtAt, asOf: today.toISOString(), cohorts: rows,
    note: usedStored ? NOTES[metric] : 'Stored weekly numbers are not built yet, so this shows live numbers where active means the person created at least one post that week.' };
}
