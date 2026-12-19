export type Tier = 'free' | 'individual';

export interface Gates {
  postsPerWeek: number;
  aiGenerationsPerDay: number;
  imageTemplates: number;
  contentGeneration: boolean;
  guidedCreation: boolean;
  repurposeContent: boolean;
  personaLearning: boolean;
  semanticAnalysis: boolean;
  authenticityScore: boolean;
  supportingReferences: boolean;
  visualCreator: boolean;
  competitorIntelligence: boolean;
  profileOptimizer: boolean;
  voiceMatchScore: boolean;
  bestTimeToPost: boolean;
  weeklyDigest: boolean;
  schedulePost: boolean;
  contentHistoryLimit: number;
  writingInsights: boolean;
  analyticsPage: boolean;
  linkedinPublishing: boolean;
}

const FEATURE_GATES: Record<Tier, Gates> = {
  free: {
    postsPerWeek: 3,
    aiGenerationsPerDay: Infinity,
    imageTemplates: 10,
    contentGeneration: true,
    guidedCreation: false,
    repurposeContent: false,
    personaLearning: false,
    semanticAnalysis: false,
    authenticityScore: false,
    supportingReferences: false,
    visualCreator: false,
    competitorIntelligence: false,
    profileOptimizer: false,
    voiceMatchScore: false,
    bestTimeToPost: false,
    weeklyDigest: false,
    schedulePost: false,
    contentHistoryLimit: 10,
    writingInsights: false,
    analyticsPage: false,
    linkedinPublishing: true,
  },
  individual: {
    postsPerWeek: Infinity,
    aiGenerationsPerDay: Infinity,
    imageTemplates: 10,
    contentGeneration: true,
    guidedCreation: true,
    repurposeContent: true,
    personaLearning: true,
    semanticAnalysis: true,
    authenticityScore: true,
    supportingReferences: true,
    visualCreator: true,
    competitorIntelligence: true,
    profileOptimizer: true,
    voiceMatchScore: true,
    bestTimeToPost: true,
    weeklyDigest: true,
    schedulePost: true,
    contentHistoryLimit: Infinity,
    writingInsights: true,
    analyticsPage: true,
    linkedinPublishing: true,
  },
};

export const DEFAULT_GATES: Record<Tier, Gates> = FEATURE_GATES;
export const TIERS: Tier[] = ['free', 'individual'];
export const FEATURE_KEYS = Object.keys(FEATURE_GATES.free) as (keyof Gates)[];
/** Limits stored in their own columns of plan_limits. Everything else in Gates lives in the features json. */
export const COLUMN_KEYS = ['postsPerWeek', 'aiGenerationsPerDay', 'imageTemplates'] as const;
/** Features whose value is a count (null means unlimited) rather than on or off. */
export const COUNT_KEYS = ['postsPerWeek', 'aiGenerationsPerDay', 'imageTemplates', 'contentHistoryLimit'] as const;

/**
 * The gates the server really checks today. The plan editor labels every other gate as not enforced yet, so
 * nobody flips a switch that changes nothing. A test scans the API code to keep this list honest.
 */
export const SERVER_ENFORCED: (keyof Gates)[] = [
  'postsPerWeek', 'aiGenerationsPerDay', 'imageTemplates',
  'schedulePost', 'competitorIntelligence', 'bestTimeToPost', 'authenticityScore', 'profileOptimizer', 'repurposeContent',
];

export interface PlanLimitRow {
  plan: string;
  posts_per_week: number | null;
  ai_generations_per_day: number | null;
  image_templates: number | null;
  features: Record<string, unknown> | null;
}

/** null is unlimited. A missing or invalid value falls back to the built in default rather than opening anything up. */
function countValue(v: unknown, fallback: number): number {
  if (v === null) return Infinity;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
  return fallback;
}

/** Applies one plan_limits row on top of the built in defaults. Unknown keys are ignored, wrong types fall back. */
export function mergeRow(base: Gates, row: PlanLimitRow): Gates {
  const g: Gates = { ...base };
  g.postsPerWeek = countValue(row.posts_per_week, base.postsPerWeek);
  g.aiGenerationsPerDay = countValue(row.ai_generations_per_day, base.aiGenerationsPerDay);
  g.imageTemplates = countValue(row.image_templates, base.imageTemplates);
  const f = row.features && typeof row.features === 'object' ? row.features : {};
  for (const key of FEATURE_KEYS) {
    if ((COLUMN_KEYS as readonly string[]).includes(key)) continue;
    const v = (f as Record<string, unknown>)[key];
    if (key === 'contentHistoryLimit') {
      if (v !== undefined) g.contentHistoryLimit = countValue(v, base.contentHistoryLimit);
    } else if (typeof base[key] === 'boolean' && typeof v === 'boolean') {
      (g as unknown as Record<string, boolean>)[key] = v;
    }
  }
  return g;
}

// ---- The 5 minute cache ----------------------------------------------------------------------------------
// Each server instance keeps its own copy, so a change made in the admin is live everywhere within 5 minutes
// (and immediately on the instance that saved it). If the table cannot be read, the last good copy keeps
// serving, and with none the built in defaults apply. Failing never opens a limit up.

const TTL_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;
let cache: { gates: Record<Tier, Gates>; source: 'database' | 'defaults'; expires: number } | null = null;

export async function loadPlanLimits(supabase: any, now: number = Date.now()): Promise<Record<Tier, Gates>> {
  if (cache && now < cache.expires) return cache.gates;
  try {
    const { data, error } = await supabase.from('plan_limits').select('plan, posts_per_week, ai_generations_per_day, image_templates, features');
    if (error || !Array.isArray(data) || data.length === 0) throw error || new Error('plan_limits is empty');
    const gates: Record<Tier, Gates> = { free: { ...FEATURE_GATES.free }, individual: { ...FEATURE_GATES.individual } };
    for (const row of data as PlanLimitRow[]) {
      if ((TIERS as string[]).includes(row.plan)) gates[row.plan as Tier] = mergeRow(FEATURE_GATES[row.plan as Tier], row);
    }
    cache = { gates, source: 'database', expires: now + TTL_MS };
  } catch {
    cache = { gates: cache?.gates || FEATURE_GATES, source: cache?.source || 'defaults', expires: now + RETRY_MS };
  }
  return cache.gates;
}

/** Forget the cached copy on this instance, so the next call reads the table. */
export function invalidatePlanLimits(): void { cache = null; }
export function planLimitsSource(): 'database' | 'defaults' { return cache?.source || 'defaults'; }

function activeGates(tier: string): Gates {
  const all = cache?.gates || FEATURE_GATES;
  return all[tier as Tier] || all.free;
}

/** Plain list of what a plan includes right now, for the admin plans view. Infinity becomes null. */
export function describeGates(tier: string): Record<string, number | boolean | null> {
  return Object.fromEntries(Object.entries(activeGates(tier)).map(([k, v]) => [k, v === Infinity ? null : (v as number | boolean)]));
}

export function canAccess(userTier: string, feature: keyof Gates): boolean {
  const value = activeGates(userTier)[feature];
  return value !== false && value !== 0;
}

export function getLimit(userTier: string, feature: keyof Gates): number | boolean {
  return activeGates(userTier)[feature];
}

/** True when a person who has used `used` of `limit` may not do one more. Infinity means no limit. */
export function limitReached(used: number, limit: number): boolean {
  return limit !== Infinity && used >= limit;
}

/** The person's plan and its limits as they stand now. Unknown plans are treated as free. */
export async function getUserGates(supabase: any, userId: string): Promise<{ tier: Tier; gates: Gates }> {
  await loadPlanLimits(supabase);
  const { data: profile } = await supabase.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle();
  const tier = ((TIERS as string[]).includes(profile?.subscription_tier) ? profile.subscription_tier : 'free') as Tier;
  return { tier, gates: activeGates(tier) };
}

function mostRecentMonday(from: Date): Date {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const day = d.getUTCDay(); // 0 = Sunday
  const diff = day === 0 ? 6 : day - 1;
  d.setUTCDate(d.getUTCDate() - diff);
  return d;
}

export interface WeeklyLimitResult {
  allowed: boolean;
  postsUsed: number;
  postsAllowed: number;
  resetsAt: string;
  tier: Tier;
}

/** Checks + resets the rolling weekly post counter for a user, without incrementing it. */
export async function checkWeeklyPostLimit(supabase: any, userId: string): Promise<WeeklyLimitResult> {
  await loadPlanLimits(supabase);
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_tier, posts_this_week, week_reset_at')
    .eq('id', userId)
    .maybeSingle();

  const tier = ((TIERS as string[]).includes(profile?.subscription_tier) ? profile.subscription_tier : 'free') as Tier;
  const limit = getLimit(tier, 'postsPerWeek') as number;

  const thisMonday = mostRecentMonday(new Date());
  const weekResetAt = profile?.week_reset_at ? new Date(profile.week_reset_at) : new Date(0);
  let postsUsed = profile?.posts_this_week || 0;

  if (weekResetAt < thisMonday) {
    postsUsed = 0;
    await supabase.from('profiles').update({ posts_this_week: 0, week_reset_at: thisMonday.toISOString() }).eq('id', userId);
  }

  const nextMonday = new Date(thisMonday);
  nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);

  return {
    allowed: limit === Infinity || postsUsed < limit,
    postsUsed,
    postsAllowed: limit === Infinity ? -1 : limit,
    resetsAt: nextMonday.toISOString(),
    tier,
  };
}

export async function incrementWeeklyPostCount(supabase: any, userId: string) {
  const { data: profile } = await supabase.from('profiles').select('posts_this_week').eq('id', userId).maybeSingle();
  await supabase.from('profiles').update({ posts_this_week: (profile?.posts_this_week || 0) + 1 }).eq('id', userId);
}

export interface DailyGenerationResult { allowed: boolean; used: number; limit: number | null }

/**
 * The per 24 hours cap on writing and repurposing posts. With no cap set (the default) this does not touch the
 * database at all. The count is a rolling 24 hours, so there is no midnight cliff.
 */
export async function checkDailyGenerationLimit(supabase: any, userId: string, tier: Tier): Promise<DailyGenerationResult> {
  const limit = getLimit(tier, 'aiGenerationsPerDay') as number;
  if (limit === Infinity) return { allowed: true, used: 0, limit: null };
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count } = await supabase.from('generation_usage').select('id', { count: 'exact', head: true }).eq('user_id', userId).gte('created_at', since);
  const used = count || 0;
  return { allowed: !limitReached(used, limit), used, limit };
}

/** One row per generation request. Never allowed to break the request. */
export async function recordGeneration(supabase: any, userId: string, feature: string): Promise<void> {
  try { await supabase.from('generation_usage').insert({ user_id: userId, feature }); } catch { /* counting must not break writing */ }
}

export function featureLockedResponse(feature: string) {
  return {
    error: 'feature_locked',
    feature,
    requiredTier: 'individual',
    upgradeUrl: 'https://eclatale.com/pricing',
    message: 'Upgrade to Individual to access this feature',
  };
}

/** Fetches the user's tier and returns a locked-response payload if the feature is gated, else null. */
export async function requireFeature(supabase: any, userId: string, feature: keyof Gates): Promise<ReturnType<typeof featureLockedResponse> | null> {
  const { tier } = await getUserGates(supabase, userId);
  if (canAccess(tier, feature)) return null;
  return featureLockedResponse(feature);
}
