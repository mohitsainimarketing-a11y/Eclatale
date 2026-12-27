import type Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildPersonaPrompt } from './personaPromptBuilder';
import { CONTENT_TYPE_INSTRUCTIONS, TONE_INSTRUCTIONS, CONTENT_LENGTH_INSTRUCTIONS } from './contentPrompts';
import { UNIVERSAL_HUMAN_WRITING_RULES } from './writingStyles';
import { getDateContext } from './dateContext';
import { getTrendContext, buildTrendPromptFragment } from './trendContext';
import { MODELS } from './models';
import { PLACEHOLDER_RE } from './placeholder';

/**
 * "Generate my week": drafts the next few LinkedIn posts, each placed on a
 * posting day as "needs approval". Nothing publishes until the user approves it.
 */

export const AUTOPILOT_SOURCE = 'autopilot';
/** Drafts a user can generate per rolling 7 days (skipped drafts still count). */
export const WEEK_POST_LIMIT = 6;
export const DEFAULT_COUNT = 3;
const MAX_COUNT = 5;

export { PLACEHOLDER_RE } from './placeholder';

const KINDS = [
  'a practical lesson or how-to the reader can use today',
  'an honest opinion that respectfully pushes back on common advice',
  'a short story with one clear lesson',
  'a common myth in the field, and what is actually true',
  'a behind-the-scenes look at how the work really gets done',
];

const HONESTY_RULES = `HONESTY RULES (these override everything else):
- Never invent statistics, studies, quotes, client names, company names, results or personal stories.
- Write only from general knowledge and the angle given.
- If the post truly needs a real detail that only the author knows (their own result, client, number or story), write a short note in square brackets in this exact form: [ADD: what the author should put here]. Use at most two of these notes.
- If the post does not need such a detail, write the full post with no square brackets at all.`;

// ─── time zones ──────────────────────────────────────────────────────────────

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function tzOffsetMs(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC moment when the wall clock in `tz` reads y-m-d hh:mm. */
export function zonedTimeToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - tzOffsetMs(new Date(guess), tz);
  const second = guess - tzOffsetMs(new Date(first), tz);
  return new Date(second);
}

export function localDateKey(date: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export interface Slot { time: string; days: number[]; }

const DEFAULT_SLOTS: Slot[] = [{ time: '09:00', days: [2, 3, 4] }];

/**
 * The next `count` free posting times: one per day, at least an hour away, on
 * days with no post planned yet. Uses the user's own posting times when set.
 */
export function pickPostingTimes(count: number, tz: string, userSlots: Slot[] | null, takenDays: Set<string>, now = new Date()): Date[] {
  const valid = (userSlots || []).filter(s => /^\d{2}:\d{2}$/.test(String(s?.time)) && Array.isArray(s.days) && s.days.length);
  const slots = valid.length ? valid : DEFAULT_SLOTS;
  const [ty, tm, td] = localDateKey(now, tz).split('-').map(Number);
  const picked: Date[] = [];
  const used = new Set(takenDays);
  for (let offset = 0; offset <= 28 && picked.length < count; offset++) {
    const day = new Date(Date.UTC(ty, tm - 1, td + offset));
    const weekday = day.getUTCDay();
    const key = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
    if (used.has(key)) continue;
    const times = slots.filter(s => s.days.includes(weekday)).map(s => s.time).sort();
    for (const time of times) {
      const [hh, mm] = time.split(':').map(Number);
      const when = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, tz);
      if (when.getTime() > now.getTime() + 60 * 60 * 1000) { picked.push(when); used.add(key); break; }
    }
  }
  return picked;
}

// ─── writing ─────────────────────────────────────────────────────────────────

/** Safety net: even if the model slips, no dash, arrow or bullet reaches the post. */
export function cleanPostText(text: string): string {
  return text
    .replace(new RegExp('\\s*[' + String.fromCharCode(8212, 8211) + ']\\s*', 'g'), ', ')
    .replace(new RegExp('\\s*' + String.fromCharCode(8594) + '\\s*', 'g'), ' to ')
    .replace(new RegExp('^\\s*' + String.fromCharCode(8226) + '\\s*', 'gm'), '')
    .replace(/;\s*(\w)/g, (_m, c: string) => '. ' + c.toUpperCase())
    .replace(/;/g, '.')
    .trim();
}

interface PlannedPost { topic: string; angle: string; kind: string; }

async function planPosts(
  anthropic: Anthropic, supabase: SupabaseClient, userId: string, count: number,
  who: { role: string; industry: string; persona: string },
): Promise<PlannedPost[]> {
  const { data: recent } = await supabase.from('posts').select('topic').eq('user_id', userId)
    .not('topic', 'is', null).order('created_at', { ascending: false }).limit(20);
  const recentTopics = (recent || []).map((r: any) => String(r.topic)).filter(Boolean);

  const trendPromise = getTrendContext(anthropic, supabase, who.industry, who.role);
  const trends = await Promise.race([
    trendPromise,
    new Promise<{ trends: string[]; generatedAt: string; cached: boolean }>(r => setTimeout(() => r({ trends: [], generatedAt: '', cached: false }), 1500)),
  ]).catch(() => ({ trends: [] as string[], generatedAt: '', cached: false }));
  const trendFragment = buildTrendPromptFragment(trends as any, who.industry);

  const kinds = Array.from({ length: count }, (_, i) => KINDS[i % KINDS.length]);
  const message = await anthropic.messages.create({
    model: MODELS.haiku,
    max_tokens: 900,
    system: `${getDateContext()}\n\n${trendFragment ? trendFragment + '\n\n' : ''}You plan a week of LinkedIn content for one person. Never use em dashes, en dashes or arrows in anything you write.`,
    messages: [{
      role: 'user',
      content: `Plan ${count} LinkedIn posts for a ${who.role} in the ${who.industry} industry.
${who.persona ? `\nAbout this person:\n${who.persona}\n` : ''}
${recentTopics.length ? `Topics already covered recently. Do not repeat or closely echo them:\n- ${recentTopics.join('\n- ')}\n` : ''}
Each post has a different format, in this order:
${kinds.map((k, i) => `${i + 1}. ${k}`).join('\n')}

Pick topics this person can speak about credibly using general knowledge, and keep them specific, not generic.
Return ONLY a JSON array of ${count} objects shaped exactly like: { "topic": "a specific topic in one sentence", "angle": "the point of view or main takeaway in one sentence" }. No other text.`,
    }],
  }, { timeout: 15000, maxRetries: 0 });

  const text = message.content[0]?.type === 'text' ? message.content[0].text : '[]';
  const match = text.match(/\[[\s\S]*\]/);
  let raw: any[] = [];
  try { raw = match ? JSON.parse(match[0]) : []; } catch { raw = []; }
  return (Array.isArray(raw) ? raw : []).slice(0, count)
    .map((r, i) => ({ topic: cleanPostText(String(r?.topic || '')), angle: cleanPostText(String(r?.angle || '')), kind: kinds[i] }))
    .filter(p => p.topic);
}

async function writePost(
  anthropic: Anthropic, plan: PlannedPost,
  who: { role: string; industry: string; goalsText: string; persona: string },
): Promise<string> {
  const system = `${getDateContext()}

${who.persona ? who.persona + '\n' : ''}The person you're writing for:
- Role: ${who.role}
- Industry: ${who.industry}
${who.goalsText}

${TONE_INSTRUCTIONS.professional}

${UNIVERSAL_HUMAN_WRITING_RULES}

${CONTENT_TYPE_INSTRUCTIONS['linkedin-post']}

${CONTENT_LENGTH_INSTRUCTIONS.standard}

${HONESTY_RULES}`.trim();

  const message = await anthropic.messages.create({
    model: MODELS.sonnet,
    max_tokens: 1400,
    system,
    messages: [{ role: 'user', content: `Write a LinkedIn post about: ${plan.topic}\nMain takeaway: ${plan.angle || 'your choice'}\nFormat: ${plan.kind}\nReturn only the post text.` }],
  }, { timeout: 45000, maxRetries: 0 });
  const text = message.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
  return cleanPostText(text);
}

// ─── orchestration ───────────────────────────────────────────────────────────

export type WeekResult =
  | { ok: true; created: { id: string; scheduledFor: string; needsDetail: boolean; topic: string }[]; failed: number }
  | { ok: false; status: number; error: string; message: string };

export async function generateWeek(
  anthropic: Anthropic, supabase: SupabaseClient, userId: string,
  options: { count?: number; timeZone?: string } = {},
): Promise<WeekResult> {
  const tz = isValidTimeZone(options.timeZone) ? options.timeZone : 'UTC';
  const wanted = Math.min(Math.max(Math.floor(Number(options.count)) || DEFAULT_COUNT, 1), MAX_COUNT);

  // Weekly allowance: drafts created in the last 7 days, including skipped ones.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const countUsed = async () => {
    const { data } = await supabase.from('posts').select('id, created_at').eq('user_id', userId)
      .eq('source', AUTOPILOT_SOURCE).gte('created_at', since).order('created_at', { ascending: true });
    return (data || []) as { id: string; created_at: string }[];
  };
  const used = await countUsed();
  const room = WEEK_POST_LIMIT - used.length;
  if (room <= 0) {
    const resets = used[0] ? new Date(new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(used[0].created_at) ? used[0].created_at : used[0].created_at + 'Z').getTime() + 7 * 24 * 60 * 60 * 1000) : null;
    return {
      ok: false, status: 429, error: 'week_limit_reached',
      message: `You have used this week's drafts.${resets ? ` More are available from ${resets.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: tz })}.` : ''}`,
    };
  }
  const count = Math.min(wanted, room);

  // Days that already have a post planned are left alone.
  const [{ data: planned }, { data: slotRow }, { data: profile }, persona] = await Promise.all([
    supabase.from('posts').select('scheduled_for').eq('user_id', userId).in('schedule_status', ['needs_approval', 'scheduled', 'publishing']).not('scheduled_for', 'is', null),
    supabase.from('user_schedule_slots').select('slots').eq('user_id', userId).maybeSingle(),
    supabase.from('profiles').select('role, domain, goals').eq('id', userId).maybeSingle(),
    buildPersonaPrompt(supabase, userId).catch(() => ''),
  ]);
  const takenDays = new Set((planned || []).map((p: any) => localDateKey(new Date(p.scheduled_for), tz)));
  const times = pickPostingTimes(count, tz, (slotRow as any)?.slots || null, takenDays);
  if (!times.length) {
    return { ok: false, status: 409, error: 'no_free_days', message: 'Your next few posting days already have posts planned.' };
  }

  const role = profile?.role || 'professional';
  const industry = profile?.domain || 'business';
  const goals: string[] = Array.isArray(profile?.goals) ? profile!.goals : [];
  const who = { role, industry, persona: persona || '', goalsText: goals.length ? `Their growth goals are: ${goals.join(', ')}.` : '' };

  const plans = await planPosts(anthropic, supabase, userId, times.length, who);
  if (!plans.length) {
    return { ok: false, status: 502, error: 'plan_failed', message: 'Could not plan your posts. Please try again.' };
  }

  const written = await Promise.allSettled(plans.map(p => writePost(anthropic, p, who)));
  const rows: any[] = [];
  let failed = times.length - plans.length;
  written.forEach((w, i) => {
    if (w.status === 'fulfilled' && w.value.length > 80 && w.value.length <= 3000) {
      rows.push({
        user_id: userId, content: w.value, original_content: w.value, topic: plans[i].topic, tone: 'professional', content_type: 'linkedin-post',
        source: AUTOPILOT_SOURCE, status: 'draft', scheduled_for: times[i].toISOString(), schedule_status: 'needs_approval',
      });
    } else {
      failed++;
      if (w.status === 'rejected') console.error('Week post write failed:', (w as PromiseRejectedResult).reason?.message || w.reason);
    }
  });
  if (!rows.length) {
    const firstError = written.find(w => w.status === 'rejected') as PromiseRejectedResult | undefined;
    if (firstError) throw firstError.reason;
    return { ok: false, status: 502, error: 'write_failed', message: 'Could not write your posts. Please try again.' };
  }

  const { data: inserted, error } = await supabase.from('posts').insert(rows).select('id, scheduled_for, content, topic');
  if (error || !inserted) {
    console.error('Week insert failed:', error);
    return { ok: false, status: 500, error: 'save_failed', message: 'Could not save your posts. Please try again.' };
  }

  // Two clicks at once could both pass the allowance check. If we ended up over, undo ours.
  const after = await countUsed();
  if (after.length > WEEK_POST_LIMIT) {
    await supabase.from('posts').delete().eq('user_id', userId).in('id', inserted.map((r: any) => r.id));
    return { ok: false, status: 429, error: 'week_limit_reached', message: 'Another request was already drafting your posts. Reload and check your calendar.' };
  }

  return {
    ok: true, failed,
    created: inserted.map((r: any) => ({ id: r.id, scheduledFor: r.scheduled_for, needsDetail: PLACEHOLDER_RE.test(r.content || ''), topic: r.topic })),
  };
}
