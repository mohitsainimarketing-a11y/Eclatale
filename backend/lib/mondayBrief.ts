import Anthropic from '@anthropic-ai/sdk';
import { SupabaseClient } from '@supabase/supabase-js';
import { getDateContext } from './dateContext';
import { MODELS } from './models';
import { NO_DASH_RULE, UNIVERSAL_HUMAN_WRITING_RULES } from './writingStyles';
import { TONE_INSTRUCTIONS } from './contentPrompts';
import { buildPersonaPrompt } from './personaPromptBuilder';
import { runFactualAccuracyCheck } from './authenticityScore';
import { getFormulaTemplates } from './hookLibrary';
import { cleanPostText } from './weekPlanner';
import { feedGroupFor, refreshFeedGroup } from './newsFeeds';
import { API_BASE, createActionLinks, LinkSpec } from './emailLinks';
import { renderInShell, sendRenderedEmail } from './emailService';

/**
 * The Monday Brief. One weekly email per user at 8am Monday in their own
 * timezone, replacing the weekly digest and the industry briefing.
 *
 * Cost control: all AI work happens once per feed group ("cluster") per week,
 * plus once per story (summaries and fact checks are cached on the story row).
 * Building a user's email is plain code. Drafts are only generated when a
 * reader taps a draft button.
 */

export const SITE = 'https://eclatale.com';
const DAY_MS = 24 * 60 * 60 * 1000;

// ── Small helpers ────────────────────────────────────────────────────────────

function parseJson(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : text); } catch { return {}; }
}

function textOf(msg: Anthropic.Messages.Message): string {
  return msg.content.filter((b): b is Anthropic.Messages.TextBlock => b.type === 'text').map(b => b.text).join('\n');
}

export function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** Weekday, hour and date (YYYY-MM-DD) in a timezone. */
export function localNow(tz: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'long', hour: 'numeric', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return { weekday: get('weekday'), hour: Number(get('hour')) % 24, date: `${get('year')}-${get('month')}-${get('day')}` };
}

function addDays(dateKey: string, n: number): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday the content is prepared for: today if it is Monday (UTC), else the next Monday. */
export function upcomingMondayUtc(now = new Date()): string {
  const day = now.getUTCDay(); // 0 Sunday, 1 Monday
  const ahead = (8 - day) % 7;
  return addDays(now.toISOString().slice(0, 10), ahead);
}

async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/** True if the summary reuses 8 or more consecutive words from the publisher's text. */
export function copiesSource(summary: string, source: string): boolean {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9%$ ]+/g, ' ').split(/\s+/).filter(Boolean);
  const src = words(source);
  const grams = new Set<string>();
  for (let i = 0; i + 8 <= src.length; i++) grams.add(src.slice(i, i + 8).join(' '));
  const sum = words(summary);
  for (let i = 0; i + 8 <= sum.length; i++) if (grams.has(sum.slice(i, i + 8).join(' '))) return true;
  return false;
}

const INDUSTRY_LABEL: Record<string, string> = {
  marketing: 'marketing', tech: 'tech', finance: 'finance', health: 'healthcare', education: 'education',
  people: 'HR', legal: 'legal', commerce: 'retail and commerce', property: 'real estate and construction',
  design: 'design', media: 'media', hospitality: 'hospitality', energy: 'energy', business: 'business',
};

// ── Cluster preparation (Sunday) ────────────────────────────────────────────

export interface ClusterStory { id: string; importance: number; topics: Record<string, number>; why: string; }
export interface ClusterData {
  group: string;
  stories: ClusterStory[];
  stat: { text: string; sourceName: string; sourceUrl: string; storyId: string } | null;
  hook: { formulaId: string; name: string; text: string; reason: string } | null;
  usage: { inputTokens: number; outputTokens: number; searches: number };
}

interface StoryRow {
  id: string; url: string; title: string; source_name: string; snippet: string | null;
  published_at: string; summary: string | null; summary_status: string;
}

function addUsage(u: ClusterData['usage'], msg: Anthropic.Messages.Message) {
  u.inputTokens += msg.usage?.input_tokens || 0;
  u.outputTokens += msg.usage?.output_tokens || 0;
  u.searches += (msg.usage as any)?.server_tool_use?.web_search_requests || 0;
}

/** Topics a user wants stories about: their brief topics, else their Brand Brain expertise topic, else their industry. */
export function topicsFor(profile: { brief_topics?: string[] | null; domain?: string | null }, expertiseTopic?: string | null): string[] {
  const own = (profile.brief_topics || []).map(t => t.trim()).filter(Boolean);
  if (own.length) return own.slice(0, 5);
  const fromBrain = (expertiseTopic || '').split(/[,/]| and /).map(t => t.trim()).filter(t => t && t.length <= 60);
  if (fromBrain.length) return fromBrain.slice(0, 3);
  return [profile.domain || 'business'];
}

export async function prepareCluster(
  anthropic: Anthropic, supabase: SupabaseClient, group: string, weekStart: string, topics: string[],
): Promise<ClusterData> {
  const usage = { inputTokens: 0, outputTokens: 0, searches: 0 };
  const industry = INDUSTRY_LABEL[group] || group;
  await refreshFeedGroup(supabase, group);

  const since = new Date(Date.now() - 7 * DAY_MS).toISOString();
  const { data: rows } = await supabase.from('news_stories')
    .select('id, url, title, source_name, snippet, published_at, summary, summary_status')
    .eq('feed_group', group).gte('published_at', since).neq('summary_status', 'red')
    .order('published_at', { ascending: false }).limit(60);
  const stories = (rows || []) as StoryRow[];
  if (!stories.length) return { group, stories: [], stat: null, hook: null, usage };

  // 1. Tag every story by importance and by relevance to each topic (one call).
  const topicList = Array.from(new Set(topics.map(t => t.toLowerCase()))).slice(0, 25);
  const tagMsg = await anthropic.messages.create({
    model: MODELS.haiku, max_tokens: 4000, system: getDateContext(),
    messages: [{ role: 'user', content: `You sort ${industry} news for a weekly email to LinkedIn creators.

Topics readers follow: ${topicList.map(t => `"${t}"`).join(', ')}

Stories (number. [publisher] headline: description):
${stories.map((s, i) => `${i}. [${s.source_name}] ${s.title}: ${(s.snippet || '').slice(0, 180)}`).join('\n')}

For each story give "importance" 0 to 3 (how much a ${industry} professional should care this week; 0 for promos, webinars, listicles, sponsored posts, newsletters, podcasts and roundups that bundle several topics) and a relevance score 0 to 3 for each topic.
Return ONLY JSON: { "stories": [ { "i": 0, "importance": 2, "topics": { "<topic>": 0 } } ] }
${NO_DASH_RULE}` }],
  });
  addUsage(usage, tagMsg);
  const tagged = new Map<number, { importance: number; topics: Record<string, number> }>();
  for (const t of (parseJson(textOf(tagMsg)).stories || [])) {
    const i = Number(t.i);
    if (Number.isInteger(i) && stories[i]) tagged.set(i, { importance: Number(t.importance) || 0, topics: t.topics || {} });
  }

  // 2. Candidates: the 3 best stories per topic plus the most important overall, capped at 12.
  const score = (i: number) => ROUNDUP_TITLE.test(stories[i].title) ? 0 : (tagged.get(i)?.importance || 0);
  const chosen = new Set<number>();
  for (const topic of topicList) {
    stories.map((_, i) => i).filter(i => (tagged.get(i)?.topics?.[topic] || 0) >= 2 && score(i) >= 1)
      .sort((a, b) => (tagged.get(b)!.topics[topic] - tagged.get(a)!.topics[topic]) || score(b) - score(a))
      .slice(0, 3).forEach(i => chosen.add(i));
  }
  stories.map((_, i) => i).filter(i => score(i) >= 2).sort((a, b) => score(b) - score(a)).forEach(i => { if (chosen.size < 12) chosen.add(i); });
  const candidates = Array.from(chosen).slice(0, 12);

  // 3. Original two-line summaries (once per story, cached) and "why it matters" lines (once per cluster).
  const summarizeMsg = await anthropic.messages.create({
    model: MODELS.haiku, max_tokens: 3000, system: `${getDateContext()}\n\n${UNIVERSAL_HUMAN_WRITING_RULES}`,
    messages: [{ role: 'user', content: `Write for a weekly email to ${industry} professionals who post on LinkedIn.

For each story:
- "summary": exactly two short sentences, 40 words at most, in your own words. Use ONLY facts in the headline and description. Never copy phrases from them, never quote, never add numbers, names or claims that are not there.
- "why": one sentence, 25 words at most, telling the reader why it matters for their work or their LinkedIn content. Address them as "you". No hype.

Stories:
${candidates.map(i => `${i}. [${stories[i].source_name}] ${stories[i].title}: ${(stories[i].snippet || '').slice(0, 500)}`).join('\n')}

Return ONLY JSON: { "stories": [ { "i": 0, "summary": "...", "why": "..." } ] }
${NO_DASH_RULE}` }],
  });
  addUsage(usage, summarizeMsg);
  const written = new Map<number, { summary: string; why: string }>();
  for (const s of (parseJson(textOf(summarizeMsg)).stories || [])) {
    const i = Number(s.i);
    if (candidates.includes(i) && s.summary && s.why) written.set(i, { summary: cleanPostText(String(s.summary)), why: cleanPostText(String(s.why)) });
  }

  // 4. Fact-check every new summary. Anything red (a false claim, or copied wording) is dropped.
  const toCheck = candidates.filter(i => written.has(i) && stories[i].summary_status !== 'ok');
  await pool(toCheck, 6, async i => {
    const s = stories[i];
    const w = written.get(i)!;
    let status: 'ok' | 'red' = 'ok';
    let note = '';
    if (copiesSource(w.summary, `${s.title} ${s.snippet || ''}`)) { status = 'red'; note = 'Summary reused the publisher wording'; }
    else {
      try {
        const check = await runFactualAccuracyCheck(anthropic, `Reported by ${s.source_name}: ${s.title}\n\n${w.summary}`, { model: MODELS.haiku, maxSearches: 2 });
        usage.searches += 2; // upper bound; the real count is not returned by the checker
        const red = check.claims.find(c => /false/i.test(c.status));
        if (red) { status = 'red'; note = `${red.claim}: ${red.note}`.slice(0, 400); }
      } catch (e: any) {
        status = 'red'; note = `Fact check failed: ${String(e?.message || e).slice(0, 200)}`;
      }
    }
    await supabase.from('news_stories').update({ summary: w.summary, summary_status: status, fact_note: note || null }).eq('id', s.id);
    s.summary = w.summary; s.summary_status = status;
  });

  const clusterStories: ClusterStory[] = candidates
    .filter(i => stories[i].summary_status === 'ok' && stories[i].summary && written.has(i))
    .map(i => ({ id: stories[i].id, importance: score(i), topics: tagged.get(i)?.topics || {}, why: written.get(i)!.why }));

  // 5. Stat of the week: a number stated in a story, verified with a source, or nothing.
  let stat: ClusterData['stat'] = null;
  const okIdx = candidates.filter(i => stories[i].summary_status === 'ok');
  if (okIdx.length) {
    const statMsg = await anthropic.messages.create({
      model: MODELS.haiku, max_tokens: 800, system: getDateContext(),
      messages: [{ role: 'user', content: `From these ${industry} stories, list up to 3 specific statistics (a number, percentage or amount) that the headline or description itself states. Never invent or estimate. Restate each as one plain sentence in your own words.

${okIdx.map(i => `${i}. [${stories[i].source_name}] ${stories[i].title}: ${(stories[i].snippet || '').slice(0, 500)}`).join('\n')}

Return ONLY JSON: { "stats": [ { "i": 0, "text": "..." } ] } (empty list if there are none)
${NO_DASH_RULE}` }],
    });
    addUsage(usage, statMsg);
    for (const c of (parseJson(textOf(statMsg)).stats || []).slice(0, 3)) {
      const i = Number(c.i);
      if (!okIdx.includes(i) || !c.text || !/\d/.test(String(c.text))) continue;
      try {
        const check = await runFactualAccuracyCheck(anthropic, `${c.text} (reported by ${stories[i].source_name})`, { model: MODELS.haiku, maxSearches: 3 });
        usage.searches += 3;
        const verified = check.claims.find(cl => /verified/i.test(cl.status) && cl.sourceUrl);
        const red = check.claims.find(cl => /false|unverifiable/i.test(cl.status));
        if (verified && !red && trustedStatSource(verified.sourceUrl!, stories[i].url)) {
          let sourceName = stories[i].source_name;
          try { sourceName = new URL(verified.sourceUrl!).hostname.replace(/^www\./, ''); } catch { /* keep publisher */ }
          stat = { text: cleanPostText(String(c.text)), sourceName, sourceUrl: verified.sourceUrl!, storyId: stories[i].id };
          break;
        }
      } catch { /* try the next one */ }
    }
  }

  // 6. Hook of the week: one of the 20 formulas, filled for this week's news.
  let hook: ClusterData['hook'] = null;
  const formulas = getFormulaTemplates('professional', industry);
  const top = clusterStories.slice().sort((a, b) => b.importance - a.importance).slice(0, 5);
  const topTitles = top.map(t => stories.find(s => s.id === t.id)!.title);
  if (topTitles.length) {
    const hookMsg = await anthropic.messages.create({
      model: MODELS.haiku, max_tokens: 500, system: `${getDateContext()}\n\n${UNIVERSAL_HUMAN_WRITING_RULES}`,
      messages: [{ role: 'user', content: `This week's top ${industry} stories:
${topTitles.map(t => `- ${t}`).join('\n')}

Hook formulas:
${formulas.map(f => `${f.formulaId} ${f.formulaName}: ${f.text}`).join('\n')}

Pick the ONE formula that best fits this week's news. Write a LinkedIn opening line with it for a ${industry} professional, tied to the news. Keep [brackets] wherever the writer must add their own number or experience. Never invent statistics. Then give "reason": ONE short sentence, 18 words at most, on why this style of opening suits the week. Do not name any company, product or story in the reason.
Return ONLY JSON: { "formulaId": "F04", "hook": "...", "reason": "..." }
${NO_DASH_RULE}` }],
    });
    addUsage(usage, hookMsg);
    const h = parseJson(textOf(hookMsg));
    const f = formulas.find(x => x.formulaId === h.formulaId);
    if (f && h.hook && h.reason) hook = { formulaId: f.formulaId, name: f.formulaName, text: cleanPostText(String(h.hook)), reason: (cleanPostText(String(h.reason)).match(/^[^.!?]*[.!?]?/)?.[0] || '').trim() };
  }

  const data: ClusterData = { group, stories: clusterStories, stat, hook, usage };
  await supabase.from('brief_cluster_week').upsert({ cluster_key: group, week_start: weekStart, data }, { onConflict: 'cluster_key,week_start' });
  return data;
}

// A stat only counts as verified when the confirming page is the story's own publisher or a well known outlet,
// never an aggregator or content farm.
const TRUSTED_HOSTS = [
  'reuters.com', 'apnews.com', 'bloomberg.com', 'ft.com', 'wsj.com', 'nytimes.com', 'washingtonpost.com', 'bbc.com', 'bbc.co.uk',
  'cnbc.com', 'theguardian.com', 'forbes.com', 'hbr.org', 'economist.com', 'techcrunch.com', 'theverge.com', 'wired.com',
  'arstechnica.com', 'axios.com', 'fortune.com', 'businessinsider.com', 'statista.com', 'pewresearch.org', 'gartner.com',
  'mckinsey.com', 'deloitte.com', 'linkedin.com', 'anthropic.com', 'openai.com', 'google.com', 'microsoft.com', 'apple.com',
  'statcan.gc.ca', 'canada.ca', 'cbc.ca', 'theglobeandmail.com',
];
function rootHost(u: string): string {
  try { return new URL(u).hostname.replace(/^www\./, '').split('.').slice(-2).join('.'); } catch { return ''; }
}
function trustedStatSource(sourceUrl: string, storyUrl: string): boolean {
  let host = '';
  try { host = new URL(sourceUrl).hostname.replace(/^www\./, ''); } catch { return false; }
  if (/\.(gov|edu)(\.[a-z]{2})?$/.test(host)) return true;
  const root = rootHost(sourceUrl);
  if (root && root === rootHost(storyUrl)) return true;
  return TRUSTED_HOSTS.some(t => host === t || host.endsWith('.' + t));
}
const ROUNDUP_TITLE = /\b(newsletter|roundup|round-up|digest|weekly recap|podcast|webinar|this week in|the week in|mobility:|sponsored|giveaway)\b/i;

interface BriefProfile {
  id: string; timezone: string | null; domain: string | null; first_name: string | null;
  notif_weekly_brief: boolean | null; brief_story_count: number | null; brief_skip_week: string | null;
  brief_topics: string[] | null; unsubscribe_token: string | null;
}
const PROFILE_COLS = 'id, timezone, domain, first_name, notif_weekly_brief, brief_story_count, brief_skip_week, brief_topics, unsubscribe_token';

async function expertiseTopics(supabase: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const { data } = await supabase.from('persona_profiles').select('user_id, expertise_topic').in('user_id', ids);
  return new Map((data || []).map((r: any) => [r.user_id, r.expertise_topic || '']));
}

/** Sunday job. Prepares every cluster that has subscribers, within a time budget. Safe to call repeatedly. */
export async function prepareAllClusters(anthropic: Anthropic, supabase: SupabaseClient, budgetMs = 50000) {
  const started = Date.now();
  const weekStart = upcomingMondayUtc();
  const { data: profiles } = await supabase.from('profiles').select(PROFILE_COLS).neq('notif_weekly_brief', false);
  const list = (profiles || []) as BriefProfile[];
  const brain = await expertiseTopics(supabase, list.map(p => p.id));
  const topicsByGroup = new Map<string, Set<string>>();
  for (const p of list) {
    const g = feedGroupFor(p.domain);
    if (!topicsByGroup.has(g)) topicsByGroup.set(g, new Set());
    topicsFor(p, brain.get(p.id)).forEach(t => topicsByGroup.get(g)!.add(t.toLowerCase()));
  }
  const { data: done } = await supabase.from('brief_cluster_week').select('cluster_key').eq('week_start', weekStart);
  const doneSet = new Set((done || []).map((d: any) => d.cluster_key));
  const results: { group: string; stories: number; stat: boolean; hook: boolean }[] = [];
  for (const [group, topics] of topicsByGroup) {
    if (doneSet.has(group)) continue;
    if (Date.now() - started > budgetMs) break;
    const d = await prepareCluster(anthropic, supabase, group, weekStart, Array.from(topics));
    results.push({ group, stories: d.stories.length, stat: !!d.stat, hook: !!d.hook });
  }
  const remaining = Array.from(topicsByGroup.keys()).filter(g => !doneSet.has(g) && !results.some(r => r.group === g));
  return { ok: true, weekStart, prepared: results, remaining };
}

// ── Building one user's email ────────────────────────────────────────────────

export interface BriefStory { id: string; title: string; sourceName: string; url: string; summary: string; why: string; }
export interface ScheduleDay { label: string; date: string; status: 'scheduled' | 'needs_approval' | 'published' | 'empty'; }

export interface BriefModel {
  firstName: string; industryLabel: string; weekLabel: string;
  stories: (BriefStory & { takeUrl: string; contrarianUrl: string; readUrl: string })[];
  stat: { text: string; sourceName: string; sourceUrl: string; postUrl: string } | null;
  hook: { name: string; text: string; reason: string; useUrl: string } | null;
  schedule: { days: ScheduleDay[]; summary: string; fillLinks: { label: string; url: string }[] };
  links: { skipWeek: string; fewerStories: string; changeTopics: string; unsubscribe: string; preferences: string; openPixel: string };
  mailingAddress: string;
}

export function pickStories(
  cluster: ClusterData, topics: string[], count: number, alreadySent: Set<string>,
): ClusterStory[] {
  const t = topics.map(x => x.toLowerCase());
  return cluster.stories
    .filter(s => !alreadySent.has(s.id))
    .map(s => ({ s, score: s.importance + 2 * Math.max(0, ...t.map(k => Number(s.topics?.[k]) || 0)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(x => x.s);
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const WEEKDAY_PARAM = ['mon', 'tue', 'wed', 'thu', 'fri'];

async function scheduleFor(supabase: SupabaseClient, userId: string, weekStart: string, tz: string): Promise<ScheduleDay[]> {
  const from = new Date(`${addDays(weekStart, -1)}T00:00:00Z`).toISOString();
  const to = new Date(`${addDays(weekStart, 8)}T00:00:00Z`).toISOString();
  const { data } = await supabase.from('posts').select('scheduled_for, schedule_status')
    .eq('user_id', userId).gte('scheduled_for', from).lt('scheduled_for', to)
    .in('schedule_status', ['scheduled', 'needs_approval', 'published']);
  const byDay = new Map<string, ScheduleDay['status']>();
  for (const p of data || []) {
    const key = localNow(tz, new Date((p as any).scheduled_for)).date;
    const st = (p as any).schedule_status as ScheduleDay['status'];
    if (byDay.get(key) !== 'scheduled') byDay.set(key, st);
  }
  return WEEKDAYS.map((label, i) => { const date = addDays(weekStart, i); return { label, date, status: byDay.get(date) || 'empty' }; });
}

function scheduleSummary(days: ScheduleDay[]): string {
  const sched = days.filter(d => d.status === 'scheduled').map(d => d.label);
  const waiting = days.filter(d => d.status === 'needs_approval').length;
  const parts: string[] = [];
  parts.push(sched.length ? `${sched.length} ${sched.length === 1 ? 'post' : 'posts'} scheduled (${sched.join(', ')}).` : 'Nothing scheduled yet this week.');
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? 'draft is' : 'drafts are'} waiting for your approval.`);
  return parts.join(' ');
}

export async function buildModelForUser(
  supabase: SupabaseClient, p: BriefProfile, cluster: ClusterData, weekStart: string, sendId: string, topics: string[],
): Promise<{ model: BriefModel; storyIds: string[] }> {
  const { data: past } = await supabase.from('brief_sends').select('story_ids').eq('user_id', p.id)
    .gte('week_start', addDays(weekStart, -56));
  const sent = new Set<string>((past || []).flatMap((r: any) => r.story_ids || []));
  const picked = pickStories(cluster, topics, Math.max(1, Math.min(3, p.brief_story_count || 3)), sent);
  const { data: rows } = await supabase.from('news_stories').select('id, url, title, source_name, summary').in('id', picked.map(s => s.id));
  const byId = new Map((rows || []).map((r: any) => [r.id, r]));
  const stories: BriefStory[] = picked.filter(s => byId.has(s.id)).map(s => {
    const r: any = byId.get(s.id);
    return { id: s.id, title: r.title, sourceName: r.source_name, url: r.url, summary: r.summary, why: s.why };
  });

  const tz = p.timezone || 'UTC';
  const days = await scheduleFor(supabase, p.id, weekStart, tz);
  const emptyDays = days.map((d, i) => ({ d, i })).filter(x => x.d.status === 'empty').slice(0, 2);

  const specs: LinkSpec[] = [];
  stories.forEach((s, n) => {
    specs.push({ action: 'post_take', params: { story: s.id }, section: `story_${n + 1}` });
    specs.push({ action: 'contrarian', params: { story: s.id }, section: `story_${n + 1}` });
  });
  if (cluster.stat) specs.push({ action: 'stat_post', params: { story: cluster.stat.storyId }, section: 'stat' });
  if (cluster.hook) specs.push({ action: 'hook_post', params: { formula: cluster.hook.formulaId }, section: 'hook' });
  emptyDays.forEach(x => specs.push({ action: 'fill_day', params: { d: WEEKDAY_PARAM[x.i], date: x.d.date }, section: 'schedule' }));
  specs.push({ action: 'skip_week', section: 'footer' }, { action: 'fewer_stories', section: 'footer' }, { action: 'change_topics', section: 'footer' });
  const urls = await createActionLinks(supabase, p.id, sendId, specs);
  let u = 0;

  const unsubscribe = `${SITE}/unsubscribe?token=${p.unsubscribe_token || ''}&type=notif_weekly_brief`;
  const model: BriefModel = {
    firstName: p.first_name || 'there',
    industryLabel: topics[0] || INDUSTRY_LABEL[cluster.group] || 'your industry',
    weekLabel: new Date(`${weekStart}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }),
    stories: stories.map((s, n) => ({
      ...s, takeUrl: urls[u++], contrarianUrl: urls[u++],
      readUrl: `${API_BASE}/api/e/c?s=${sendId}&st=${s.id}&k=story_${n + 1}`,
    })),
    stat: cluster.stat ? { ...cluster.stat, postUrl: urls[u++] } : null,
    hook: cluster.hook ? { ...cluster.hook, useUrl: urls[u++] } : null,
    schedule: { days, summary: scheduleSummary(days), fillLinks: emptyDays.map(x => ({ label: `Fill ${x.d.label}`, url: urls[u++] })) },
    links: {
      skipWeek: urls[u++], fewerStories: urls[u++], changeTopics: urls[u++],
      unsubscribe, preferences: `${SITE}/settings?tab=notifications`,
      openPixel: `${API_BASE}/api/e/o?s=${sendId}`,
    },
    mailingAddress: process.env.BRIEF_MAILING_ADDRESS || '',
  };
  return { model, storyIds: stories.map(s => s.id) };
}

// ── Rendering ────────────────────────────────────────────────────────────────

const FONT = "font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;";
const GRADIENT_BTN = (href: string, label: string) => `
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0 0;"><tr>
    <td align="center" style="border-radius:12px;background:#7C5CFC;background-image:linear-gradient(135deg,#7C5CFC 0%,#F72585 100%);">
      <a href="${esc(href)}" style="display:block;padding:14px 18px;${FONT}font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">${esc(label)}</a>
    </td></tr></table>`;
const TEXT_LINK = (href: string, label: string) =>
  `<a href="${esc(href)}" style="${FONT}font-size:14px;font-weight:700;color:#7C5CFC;text-decoration:none;">${esc(label)}</a>`;
const LABEL = (t: string) =>
  `<p style="margin:0 0 10px;${FONT}font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#7C5CFC;">${esc(t)}</p>`;
const CARD = (inner: string) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;background:#ffffff;border:1px solid #ece7fb;border-radius:16px;">
    <tr><td style="padding:20px 18px;">${inner}</td></tr></table>`;

export function renderBriefHtml(m: BriefModel, subject: string): string {
  const intro = `
    <p style="margin:0 0 4px;${FONT}font-size:13px;color:#9a92ad;">The Monday Brief &middot; ${esc(m.weekLabel)}</p>
    <h1 style="margin:0 0 8px;${FONT}font-size:24px;line-height:1.3;font-weight:800;color:#1A1A2E;">Good morning, ${esc(m.firstName)}.</h1>
    <p style="margin:0 0 22px;${FONT}font-size:16px;line-height:1.6;color:#4a4560;">${m.stories.length === 1 ? 'One story' : `${m.stories.length} stories`} from ${esc(m.industryLabel)} worth posting about this week. Tap a button and your draft is waiting in Eclatale. Nothing posts until you approve it.</p>`;

  const stories = m.stories.map((s, n) => CARD(`
    ${LABEL(`Story ${n + 1}`)}
    <p style="margin:0 0 10px;${FONT}font-size:18px;line-height:1.35;font-weight:800;color:#1A1A2E;">${esc(s.title)}</p>
    <p style="margin:0 0 12px;${FONT}font-size:15px;line-height:1.6;color:#4a4560;">${esc(s.summary)}</p>
    <p style="margin:0 0 12px;${FONT}font-size:15px;line-height:1.6;color:#1A1A2E;"><strong>Why it matters for you:</strong> ${esc(s.why)}</p>
    <p style="margin:0;${FONT}font-size:13px;color:#9a92ad;">Source: <a href="${esc(s.readUrl)}" style="color:#9a92ad;">${esc(s.sourceName)}</a></p>
    ${GRADIENT_BTN(s.takeUrl, 'Draft my take')}
    <p style="margin:12px 0 0;text-align:center;">${TEXT_LINK(s.contrarianUrl, 'Or draft a contrarian angle')}</p>`)).join('');

  const stat = m.stat ? CARD(`
    ${LABEL('Stat of the week')}
    <p style="margin:0 0 10px;${FONT}font-size:17px;line-height:1.5;font-weight:700;color:#1A1A2E;">${esc(m.stat.text)}</p>
    <p style="margin:0 0 12px;${FONT}font-size:13px;color:#9a92ad;">Verified source: <a href="${esc(m.stat.sourceUrl)}" style="color:#9a92ad;">${esc(m.stat.sourceName)}</a></p>
    ${TEXT_LINK(m.stat.postUrl, 'Draft a post from this stat')}`) : '';

  const hook = m.hook ? CARD(`
    ${LABEL('Hook of the week')}
    <p style="margin:0 0 10px;${FONT}font-size:17px;line-height:1.5;font-weight:700;color:#1A1A2E;">&ldquo;${esc(m.hook.text)}&rdquo;</p>
    <p style="margin:0 0 12px;${FONT}font-size:14px;line-height:1.6;color:#4a4560;">${esc(m.hook.name)}. ${esc(m.hook.reason)}</p>
    ${TEXT_LINK(m.hook.useUrl, 'Draft a post with this hook')}`) : '';

  const dot = (st: ScheduleDay['status']) => ({
    scheduled: ['#7C5CFC', '#ffffff', 'Set'], needs_approval: ['#FFE9DB', '#B4541C', 'Review'],
    published: ['#E3F7EC', '#1E7A4B', 'Live'], empty: ['#F4F1FB', '#9a92ad', 'Open'],
  } as Record<string, string[]>)[st];
  const week = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;"><tr>
      ${m.schedule.days.map(d => { const [bg, fg, txt] = dot(d.status); return `
      <td align="center" width="20%" style="padding:0 2px;">
        <p style="margin:0 0 6px;${FONT}font-size:12px;font-weight:700;color:#4a4560;">${d.label}</p>
        <p style="margin:0;padding:8px 0;border-radius:10px;background:${bg};${FONT}font-size:11px;font-weight:700;color:${fg};">${txt}</p>
      </td>`; }).join('')}
    </tr></table>`;
  const schedule = CARD(`
    ${LABEL('Your week')}
    ${week}
    <p style="margin:0 0 8px;${FONT}font-size:15px;line-height:1.6;color:#4a4560;">${esc(m.schedule.summary)}</p>
    ${m.schedule.fillLinks.length ? `<p style="margin:0;">${m.schedule.fillLinks.map(l => TEXT_LINK(l.url, `${l.label} with 3 ideas`)).join(' &nbsp;&middot;&nbsp; ')}</p>` : ''}`);

  const controls = `
    <p style="margin:8px 0 0;text-align:center;${FONT}font-size:13px;line-height:2;color:#9a92ad;">
      <a href="${esc(m.links.skipWeek)}" style="color:#7C5CFC;">Skip next week</a> &nbsp;&middot;&nbsp;
      <a href="${esc(m.links.fewerStories)}" style="color:#7C5CFC;">Fewer stories</a> &nbsp;&middot;&nbsp;
      <a href="${esc(m.links.changeTopics)}" style="color:#7C5CFC;">Change my topics</a>
    </p>`;

  const footer = `
    <p style="margin:0;${FONT}font-size:12px;line-height:1.6;color:#9a92ad;">
      You get The Monday Brief because you have an Eclatale account.
      <a href="${esc(m.links.unsubscribe)}" style="color:#9a92ad;">Unsubscribe from this email</a> &middot;
      <a href="${esc(m.links.preferences)}" style="color:#9a92ad;">Email preferences</a>
    </p>
    <p style="margin:8px 0 0;${FONT}font-size:11px;line-height:1.5;color:#b8b2c9;">
      Sent by Eclatale${m.mailingAddress ? `, ${esc(m.mailingAddress)}` : ''} &middot;
      <a href="mailto:info@eclatale.com" style="color:#b8b2c9;">info@eclatale.com</a> &middot;
      <a href="${SITE}" style="color:#b8b2c9;">eclatale.com</a>
    </p>
    <img src="${esc(m.links.openPixel)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px;" />`;

  return renderInShell(subject, intro + stories + stat + hook + schedule + controls, footer);
}

export function renderBriefText(m: BriefModel): string {
  const lines: string[] = [];
  lines.push(`THE MONDAY BRIEF, ${m.weekLabel}`, '', `Good morning, ${m.firstName}.`,
    `${m.stories.length === 1 ? 'One story' : `${m.stories.length} stories`} from ${m.industryLabel} worth posting about this week. Nothing posts until you approve it.`, '');
  m.stories.forEach((s, n) => {
    lines.push(`STORY ${n + 1}: ${s.title}`, s.summary, `Why it matters for you: ${s.why}`, `Source: ${s.sourceName}, ${s.readUrl}`,
      `Draft my take: ${s.takeUrl}`, `Draft a contrarian angle: ${s.contrarianUrl}`, '');
  });
  if (m.stat) lines.push('STAT OF THE WEEK', m.stat.text, `Verified source: ${m.stat.sourceName}, ${m.stat.sourceUrl}`, `Draft a post from this stat: ${m.stat.postUrl}`, '');
  if (m.hook) lines.push('HOOK OF THE WEEK', `"${m.hook.text}"`, `${m.hook.name}. ${m.hook.reason}`, `Draft a post with this hook: ${m.hook.useUrl}`, '');
  lines.push('YOUR WEEK', m.schedule.days.map(d => `${d.label}: ${({ scheduled: 'scheduled', needs_approval: 'needs review', published: 'live', empty: 'open' } as any)[d.status]}`).join(' | '), m.schedule.summary);
  m.schedule.fillLinks.forEach(l => lines.push(`${l.label} with 3 ideas: ${l.url}`));
  lines.push('', `Skip next week: ${m.links.skipWeek}`, `Fewer stories: ${m.links.fewerStories}`, `Change my topics: ${m.links.changeTopics}`, '',
    'You get The Monday Brief because you have an Eclatale account.', `Unsubscribe: ${m.links.unsubscribe}`, `Email preferences: ${m.links.preferences}`,
    `Sent by Eclatale${m.mailingAddress ? `, ${m.mailingAddress}` : ''}. info@eclatale.com. eclatale.com`);
  return lines.join('\n');
}

export function briefSubject(m: BriefModel): string {
  return `Your Monday Brief: ${m.stories.length === 1 ? '1 story' : `${m.stories.length} stories`} in ${m.industryLabel} to post about`;
}

// ── Sending (hourly on Sunday and Monday UTC) ───────────────────────────────

async function clusterFor(supabase: SupabaseClient, group: string, weekStart: string): Promise<ClusterData | null> {
  const { data } = await supabase.from('brief_cluster_week').select('data').eq('cluster_key', group).eq('week_start', weekStart).maybeSingle();
  return (data?.data as ClusterData) || null;
}

async function userEmail(supabase: SupabaseClient, userId: string): Promise<string> {
  const { data } = await supabase.auth.admin.getUserById(userId);
  return data?.user?.email || '';
}

export async function sendBriefToUser(
  anthropic: Anthropic, supabase: SupabaseClient, p: BriefProfile, weekStart: string, expertise: string,
  clusterWeek: string = weekStart,
): Promise<{ sent: boolean; reason?: string }> {
  const group = feedGroupFor(p.domain);
  const topics = topicsFor(p, expertise);
  let cluster = await clusterFor(supabase, group, clusterWeek);
  if (!cluster) cluster = await prepareCluster(anthropic, supabase, group, clusterWeek, topics);
  if (!cluster.stories.length) return { sent: false, reason: 'no_verified_stories' };
  const email = await userEmail(supabase, p.id);
  if (!email) return { sent: false, reason: 'no_email' };

  // Claim the week first, so two overlapping runs can never send twice.
  const { data: row, error } = await supabase.from('brief_sends')
    .insert({ user_id: p.id, kind: 'monday_brief', week_start: weekStart }).select('id').single();
  if (error || !row) return { sent: false, reason: 'already_claimed' };

  try {
    const { model, storyIds } = await buildModelForUser(supabase, p, cluster, weekStart, row.id, topics);
    if (!storyIds.length) throw new Error('no_new_stories');
    const subject = briefSubject(model);
    const result = await sendRenderedEmail({
      userId: p.id, emailType: 'monday_brief', to: email, subject,
      html: renderBriefHtml(model, subject), text: renderBriefText(model),
      unsubscribeUrl: `${API_BASE}/api/email/unsubscribe?token=${p.unsubscribe_token || ''}&type=notif_weekly_brief`,
    });
    if (!result.sent) throw new Error(result.reason || 'send_failed');
    await supabase.from('brief_sends').update({ story_ids: storyIds }).eq('id', row.id);
    return { sent: true };
  } catch (e: any) {
    // Release the claim so the next hourly run (until noon local) can retry.
    await supabase.from('brief_sends').delete().eq('id', row.id);
    return { sent: false, reason: String(e?.message || e) };
  }
}

export async function sendDueBriefs(anthropic: Anthropic, supabase: SupabaseClient, budgetMs = 50000) {
  const started = Date.now();
  const { data } = await supabase.from('profiles').select(PROFILE_COLS).neq('notif_weekly_brief', false);
  const profiles = (data || []) as BriefProfile[];
  const due: { p: BriefProfile; weekStart: string }[] = [];
  for (const p of profiles) {
    let now;
    try { now = localNow(p.timezone || 'UTC'); } catch { now = localNow('UTC'); }
    // 8am local, with a catch-up window until noon in case a run fails.
    if (now.weekday !== 'Monday' || now.hour < 8 || now.hour >= 12) continue;
    if (p.brief_skip_week === now.date) continue;
    due.push({ p, weekStart: now.date });
  }
  if (!due.length) return { ok: true, due: 0, results: [] };
  const { data: already } = await supabase.from('brief_sends').select('user_id, week_start')
    .eq('kind', 'monday_brief').in('user_id', due.map(d => d.p.id)).in('week_start', Array.from(new Set(due.map(d => d.weekStart))));
  const sentKey = new Set((already || []).map((r: any) => `${r.user_id}:${r.week_start}`));
  const brain = await expertiseTopics(supabase, due.map(d => d.p.id));
  const results: { userId: string; sent: boolean; reason?: string }[] = [];
  for (const { p, weekStart } of due) {
    if (sentKey.has(`${p.id}:${weekStart}`)) continue;
    if (Date.now() - started > budgetMs) { results.push({ userId: p.id, sent: false, reason: 'deferred_to_next_run' }); continue; }
    try { results.push({ userId: p.id, ...(await sendBriefToUser(anthropic, supabase, p, weekStart, brain.get(p.id) || '')) }); }
    catch (e: any) { results.push({ userId: p.id, sent: false, reason: String(e?.message || e) }); }
  }
  return { ok: true, due: due.length, results };
}

// ── Drafts from email buttons (never published) ─────────────────────────────

export type DraftKind = 'take' | 'contrarian' | 'stat' | 'hook';

export async function generateBriefDraft(
  anthropic: Anthropic, supabase: SupabaseClient, userId: string,
  input: { kind: DraftKind; story?: { title: string; sourceName: string; url: string; summary: string }; stat?: { text: string; sourceName: string; sourceUrl: string }; hook?: { name: string; text: string }; tone?: string },
): Promise<string> {
  const persona = await buildPersonaPrompt(supabase, userId).catch(() => '');
  const tone = input.tone && TONE_INSTRUCTIONS[input.tone] ? TONE_INSTRUCTIONS[input.tone] : '';
  const angle = {
    take: 'Share the writer\'s own take on this news: what it means for people in their field and what they would do about it.',
    contrarian: 'Take a respectful contrarian angle: challenge the obvious reading of this news and explain the overlooked side.',
    stat: 'Build the post around this statistic: what it shows, why it matters, and what the writer would do with it.',
    hook: 'Open with this hook (fill the [brackets] with a believable placeholder the writer can edit, kept in [brackets]) and build a useful post from it.',
  }[input.kind];
  const facts = input.story
    ? `News (reported by ${input.story.sourceName}): ${input.story.title}. ${input.story.summary}`
    : input.stat ? `Statistic: ${input.stat.text} (source: ${input.stat.sourceName})`
    : input.hook ? `Hook (${input.hook.name}): ${input.hook.text}` : '';
  const cite = input.story ? `${input.story.sourceName}: ${input.story.url}` : input.stat ? `${input.stat.sourceName}: ${input.stat.sourceUrl}` : '';

  const msg = await anthropic.messages.create({
    model: MODELS.sonnet, max_tokens: 900,
    system: `${getDateContext()}\n\n${persona}\n\n${UNIVERSAL_HUMAN_WRITING_RULES}\n\n${tone}`,
    messages: [{ role: 'user', content: `Write one LinkedIn post in this person's voice.

${angle}

${facts}

Rules: use only the facts given above. Do not add numbers, names, quotes or events that are not given. Opinions and lessons are fine and should sound like the writer. 120 to 220 words. No hashtags. Plain text only.
${cite ? 'Do not put the link in the body. It is added after.' : ''}
${NO_DASH_RULE}` }],
  });
  const body = cleanPostText(textOf(msg).trim());
  return cite ? `${body}\n\nSource: ${cite}` : body;
}
