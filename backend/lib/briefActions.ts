import Anthropic from '@anthropic-ai/sdk';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { SupabaseClient } from '@supabase/supabase-js';
import {
  API_BASE, ActionToken, DRAFT_ACTIONS, PREFERENCE_ACTIONS, claimToken, createActionLinks, logEmailEvent, lookupToken, saveTokenResult,
} from './emailLinks';
import { ClusterData, SITE, esc, generateBriefDraft, localNow, pickStories, topicsFor, DraftKind } from './mondayBrief';
import { feedGroupFor } from './newsFeeds';
import { renderInShell, sendRenderedEmail } from './emailService';

// ── Small HTML pages for link landings (no login needed) ────────────────────

function page(res: VercelResponse, status: number, title: string, bodyHtml: string) {
  res.status(status).setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | Eclatale</title>
<style>body{margin:0;background:#f4f1fb;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;color:#1A1A2E}
.card{max-width:440px;margin:48px auto;background:#fff;border-radius:20px;padding:32px 24px;box-shadow:0 8px 30px rgba(124,92,252,.08)}
h1{font-size:22px;margin:0 0 12px}p{font-size:16px;line-height:1.6;color:#4a4560;margin:0 0 16px}
.btn{display:block;width:100%;box-sizing:border-box;border:0;border-radius:12px;padding:15px;font-size:16px;font-weight:700;color:#fff;cursor:pointer;
background:#7C5CFC;background-image:linear-gradient(135deg,#7C5CFC,#F72585);text-align:center;text-decoration:none}
.link{color:#7C5CFC;font-weight:700;text-decoration:none}textarea{width:100%;box-sizing:border-box;border:1px solid #e3dcfa;border-radius:12px;padding:12px;font:inherit;font-size:16px;min-height:110px;margin:0 0 16px}
.brand{font-weight:800;font-size:18px;margin:0 0 20px;color:#7C5CFC}</style></head>
<body><div class="card"><p class="brand">Eclatale</p>${bodyHtml}</div></body></html>`);
}

const expired = (res: VercelResponse) => page(res, 410, 'Link expired',
  `<h1>This link has expired</h1><p>Email links work for 14 days. You can change everything in your settings.</p><a class="btn" href="${SITE}/settings?tab=notifications">Open settings</a>`);

function redirect(res: VercelResponse, url: string) {
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(303, url);
}

// ── Draft actions ────────────────────────────────────────────────────────────

const KIND: Record<string, DraftKind> = { post_take: 'take', contrarian: 'contrarian', stat_post: 'stat', hook_post: 'hook', tone_draft: 'take' };

async function createDraft(anthropic: Anthropic, supabase: SupabaseClient, t: ActionToken): Promise<string> {
  const p = t.params || {};
  let text = '';
  let topic = '';
  if (t.action === 'tone_draft' && p.tone === 'as_is' && p.draft) {
    text = p.draft; // the draft shown in the email, saved as it is (no AI call)
  } else if (t.action === 'hook_post') {
    const { data: send } = await supabase.from('brief_sends').select('week_start').eq('id', t.send_id).maybeSingle();
    const { data: profile } = await supabase.from('profiles').select('domain').eq('id', t.user_id).maybeSingle();
    const { data: cw } = await supabase.from('brief_cluster_week').select('data')
      .eq('cluster_key', feedGroupFor(profile?.domain)).eq('week_start', send?.week_start || '').maybeSingle();
    const hook = (cw?.data as ClusterData | undefined)?.hook;
    if (!hook) throw new Error('This week\'s hook is no longer available.');
    topic = hook.text.slice(0, 120);
    text = await generateBriefDraft(anthropic, supabase, t.user_id, { kind: 'hook', hook });
  } else {
    const { data: story } = await supabase.from('news_stories').select('title, source_name, url, summary').eq('id', p.story).maybeSingle();
    if (!story?.summary) throw new Error('This story is no longer available.');
    topic = story.title.slice(0, 120);
    if (t.action === 'stat_post') {
      const { data: send } = await supabase.from('brief_sends').select('week_start').eq('id', t.send_id).maybeSingle();
      const { data: profile } = await supabase.from('profiles').select('domain').eq('id', t.user_id).maybeSingle();
      const { data: cw } = await supabase.from('brief_cluster_week').select('data')
        .eq('cluster_key', feedGroupFor(profile?.domain)).eq('week_start', send?.week_start || '').maybeSingle();
      const stat = (cw?.data as ClusterData | undefined)?.stat;
      if (!stat) throw new Error('This week\'s stat is no longer available.');
      text = await generateBriefDraft(anthropic, supabase, t.user_id, { kind: 'stat', stat });
    } else {
      text = await generateBriefDraft(anthropic, supabase, t.user_id, {
        kind: KIND[t.action], tone: p.tone,
        story: { title: story.title, sourceName: story.source_name, url: story.url, summary: story.summary },
      });
    }
  }
  if (!topic && p.story) {
    const { data: s } = await supabase.from('news_stories').select('title').eq('id', p.story).maybeSingle();
    topic = (s?.title || '').slice(0, 120);
  }
  // A plain draft: never scheduled, never published from here.
  const { data: post, error } = await supabase.from('posts').insert({
    user_id: t.user_id, content: text, original_content: text, topic: topic || 'From your Monday Brief', status: 'draft',
    source: 'monday_brief', mode: 'brief', tone: p.tone && p.tone !== 'as_is' ? p.tone : null, email_send_id: t.send_id,
  }).select('id').single();
  if (error || !post) throw new Error('Could not save the draft.');
  return post.id;
}

const draftUrl = (postId: string) => `${SITE}/create?draft=${postId}`;

async function handleDraft(anthropic: Anthropic, supabase: SupabaseClient, req: VercelRequest, res: VercelResponse, t: ActionToken, token: string) {
  if (t.result?.postId) return redirect(res, draftUrl(t.result.postId));
  // GET only shows a page that submits itself. Link scanners in mail systems
  // follow GET links without running scripts, so they never create drafts.
  if (req.method !== 'POST') {
    await logEmailEvent(supabase, t.send_id, t.user_id, 'click', t.section, { action: t.action });
    return page(res, 200, 'Drafting your post',
      `<h1>Drafting your post&hellip;</h1><p>This takes about 10 seconds. Your draft opens in Eclatale when it is ready. Nothing is posted.</p>
<form id="f" method="post" action="${API_BASE}/api/e/a?t=${esc(token)}"><button class="btn" type="submit">Create my draft</button></form>
<script>document.getElementById('f').submit();document.querySelector('.btn').disabled=true;</script>`);
  }
  if (!(await claimToken(supabase, t.id))) {
    return page(res, 202, 'Almost ready', `<h1>Your draft is on its way</h1><p>Give it a few seconds.</p>
<meta http-equiv="refresh" content="4;url=${API_BASE}/api/e/a?t=${esc(token)}"><a class="btn" href="${API_BASE}/api/e/a?t=${esc(token)}">Open my draft</a>`);
  }
  try {
    const postId = await createDraft(anthropic, supabase, t);
    await saveTokenResult(supabase, t.id, { postId });
    await logEmailEvent(supabase, t.send_id, t.user_id, 'draft_created', t.section, { action: t.action, postId });
    return redirect(res, draftUrl(postId));
  } catch (e: any) {
    await supabase.from('email_action_tokens').update({ used_at: null }).eq('id', t.id); // allow a retry
    return page(res, 500, 'Something went wrong', `<h1>We could not create that draft</h1><p>${esc(e?.message || 'Please try again in a minute.')}</p>
<a class="btn" href="${API_BASE}/api/e/a?t=${esc(token)}">Try again</a>`);
  }
}

// ── Preference actions (one tap, confirmation page, no login) ───────────────

async function handlePreference(supabase: SupabaseClient, req: VercelRequest, res: VercelResponse, t: ActionToken, token: string) {
  const action = `${API_BASE}/api/e/a?t=${esc(token)}`;
  const { data: profile } = await supabase.from('profiles')
    .select('brief_story_count, brief_topics, domain, timezone').eq('id', t.user_id).maybeSingle();
  if (t.used_at) {
    return page(res, 200, 'Already done', `<h1>All set</h1><p>This change was already saved.</p><a class="link" href="${SITE}/settings?tab=notifications">Email preferences</a>`);
  }

  if (req.method !== 'POST') {
    await logEmailEvent(supabase, t.send_id, t.user_id, 'click', t.section, { action: t.action });
    if (t.action === 'skip_week') return page(res, 200, 'Skip next week', `<h1>Skip next week's brief?</h1><p>You will get The Monday Brief again the week after.</p>
<form method="post" action="${action}"><button class="btn">Yes, skip next week</button></form>`);
    if (t.action === 'fewer_stories') {
      const n = Math.max(1, (profile?.brief_story_count || 3) - 1);
      return page(res, 200, 'Fewer stories', `<h1>Get ${n} ${n === 1 ? 'story' : 'stories'} instead?</h1><p>Starting next Monday. You can change it back in settings.</p>
<form method="post" action="${action}"><button class="btn">Yes, send ${n}</button></form>`);
    }
    const { data: brain } = await supabase.from('persona_profiles').select('expertise_topic').eq('user_id', t.user_id).maybeSingle();
    const current = topicsFor(profile || {}, brain?.expertise_topic).join(', ');
    return page(res, 200, 'Change topics', `<h1>Your brief topics</h1><p>Up to 5, separated by commas. Example: performance marketing, Google Ads, attribution.</p>
<form method="post" action="${action}"><textarea name="topics" maxlength="300">${esc(current)}</textarea><button class="btn">Save topics</button></form>`);
  }

  if (!(await claimToken(supabase, t.id))) {
    return page(res, 200, 'Already done', `<h1>All set</h1><p>This change was already saved.</p>`);
  }
  if (t.action === 'skip_week') {
    const { data: send } = await supabase.from('brief_sends').select('week_start').eq('id', t.send_id).maybeSingle();
    const base = send?.week_start || localNow(profile?.timezone || 'UTC').date;
    const next = new Date(`${base}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 7);
    await supabase.from('profiles').update({ brief_skip_week: next.toISOString().slice(0, 10) }).eq('id', t.user_id);
    await saveTokenResult(supabase, t.id, { skipped: next.toISOString().slice(0, 10) });
    return page(res, 200, 'Skipped', `<h1>Done. Next week is skipped.</h1><p>See you the Monday after.</p>`);
  }
  if (t.action === 'fewer_stories') {
    const n = Math.max(1, (profile?.brief_story_count || 3) - 1);
    await supabase.from('profiles').update({ brief_story_count: n }).eq('id', t.user_id);
    await saveTokenResult(supabase, t.id, { storyCount: n });
    return page(res, 200, 'Saved', `<h1>Done. ${n} ${n === 1 ? 'story' : 'stories'} from next Monday.</h1>`);
  }
  const raw = String((req.body as any)?.topics || '');
  const topics = Array.from(new Set(raw.split(',').map(s => s.trim().replace(/\s+/g, ' ')).filter(s => s.length >= 2 && s.length <= 40))).slice(0, 5);
  await supabase.from('profiles').update({ brief_topics: topics.length ? topics : null }).eq('id', t.user_id);
  await saveTokenResult(supabase, t.id, { topics });
  return page(res, 200, 'Saved', `<h1>Topics saved</h1><p>${topics.length ? esc(topics.join(', ')) : 'Back to your Brand Brain topics.'}</p><p>Your next brief uses them.</p>`);
}

/** GET or POST /api/e/a?t=... */
export async function handleEmailAction(anthropic: Anthropic, supabase: SupabaseClient, req: VercelRequest, res: VercelResponse) {
  const token = String(req.query.t || '');
  const t = await lookupToken(supabase, token);
  if (!t) return expired(res);
  if (DRAFT_ACTIONS.has(t.action)) return handleDraft(anthropic, supabase, req, res, t, token);
  if (PREFERENCE_ACTIONS.has(t.action)) return handlePreference(supabase, req, res, t, token);
  if (t.action === 'fill_day') {
    await logEmailEvent(supabase, t.send_id, t.user_id, 'click', t.section, { action: t.action, day: t.params.d });
    return redirect(res, `${SITE}/calendar?tab=calendar&day=${encodeURIComponent(t.params.date || '')}&brief=${t.send_id || ''}`);
  }
  return expired(res);
}

// ── Tracking ─────────────────────────────────────────────────────────────────

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/e/o?s=sendId. Always returns the pixel, even for unknown ids. */
export async function handleOpen(supabase: SupabaseClient, req: VercelRequest, res: VercelResponse) {
  const sendId = String(req.query.s || '');
  if (UUID.test(sendId)) {
    const { data: send } = await supabase.from('brief_sends').select('id, user_id, open_count, first_opened_at').eq('id', sendId).maybeSingle();
    if (send) {
      await supabase.from('brief_sends').update({
        open_count: (send.open_count || 0) + 1, first_opened_at: send.first_opened_at || new Date().toISOString(),
      }).eq('id', send.id);
      await logEmailEvent(supabase, send.id, send.user_id, 'open');
    }
  }
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.status(200).send(PIXEL);
}

/** GET /api/e/c?s=sendId&st=storyId&k=section. Only redirects to a story that was in that email. */
export async function handleClick(supabase: SupabaseClient, req: VercelRequest, res: VercelResponse) {
  const sendId = String(req.query.s || ''), storyId = String(req.query.st || '');
  const section = String(req.query.k || '').slice(0, 40);
  if (!UUID.test(sendId) || !UUID.test(storyId)) return redirect(res, SITE);
  const { data: send } = await supabase.from('brief_sends').select('id, user_id, story_ids').eq('id', sendId).maybeSingle();
  if (!send || !(send.story_ids || []).includes(storyId)) return redirect(res, SITE);
  const { data: story } = await supabase.from('news_stories').select('url').eq('id', storyId).maybeSingle();
  await logEmailEvent(supabase, send.id, send.user_id, 'click', section, { action: 'read_source' });
  return redirect(res, story?.url || SITE);
}

/** Signed in: the stories from one of the user's own briefs, as ideas for the calendar. */
export async function dayIdeas(supabase: SupabaseClient, userId: string, sendId: string) {
  if (!UUID.test(sendId)) return { ideas: [] };
  const { data: send } = await supabase.from('brief_sends').select('story_ids').eq('id', sendId).eq('user_id', userId).maybeSingle();
  if (!send) return { ideas: [] };
  const { data: stories } = await supabase.from('news_stories').select('id, title, summary, source_name').in('id', send.story_ids || []);
  return { ideas: (stories || []).slice(0, 3).map((s: any) => ({ id: s.id, title: s.title, summary: s.summary, source: s.source_name })) };
}

// ── Admin weekly summary ─────────────────────────────────────────────────────

export async function adminSummary(supabase: SupabaseClient, weeks = 8) {
  const since = new Date(Date.now() - weeks * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { data: sends } = await supabase.from('brief_sends').select('id, kind, week_start, first_opened_at').gte('week_start', since);
  const list = sends || [];
  const ids = list.map((s: any) => s.id);
  const [{ data: events }, { data: posts }, { data: tokens }] = await Promise.all([
    ids.length ? supabase.from('email_events').select('send_id, event, section').in('send_id', ids) : Promise.resolve({ data: [] as any[] }),
    ids.length ? supabase.from('posts').select('email_send_id, status, schedule_status').in('email_send_id', ids) : Promise.resolve({ data: [] as any[] }),
    ids.length ? supabase.from('email_action_tokens').select('send_id, action, used_at').in('send_id', ids).not('used_at', 'is', null) : Promise.resolve({ data: [] as any[] }),
  ]);
  const weekOf = new Map(list.map((s: any) => [s.id, `${s.week_start}|${s.kind}`]));
  const rows = new Map<string, any>();
  const row = (key: string) => {
    if (!rows.has(key)) {
      const [week, kind] = key.split('|');
      rows.set(key, { week, kind, sent: 0, opened: 0, clicks: {} as Record<string, number>, draftsCreated: 0, postsPublished: 0, skipWeek: 0, fewerStories: 0, changeTopics: 0 });
    }
    return rows.get(key);
  };
  for (const s of list) { const r = row(`${s.week_start}|${s.kind}`); r.sent++; if (s.first_opened_at) r.opened++; }
  for (const e of events || []) {
    const r = row(weekOf.get(e.send_id)!);
    if (e.event === 'click') r.clicks[e.section || 'other'] = (r.clicks[e.section || 'other'] || 0) + 1;
    if (e.event === 'draft_created') r.draftsCreated++;
  }
  for (const p of posts || []) {
    if (p.status === 'published' || p.schedule_status === 'published') row(weekOf.get(p.email_send_id)!).postsPublished++;
  }
  for (const t of tokens || []) {
    const r = row(weekOf.get(t.send_id)!);
    if (t.action === 'skip_week') r.skipWeek++;
    if (t.action === 'fewer_stories') r.fewerStories++;
    if (t.action === 'change_topics') r.changeTopics++;
  }
  const { count: unsubscribed } = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('notif_weekly_brief', false);
  return {
    weeks: Array.from(rows.values()).sort((a, b) => (a.week < b.week ? 1 : -1)).map(r => ({
      ...r, openRate: r.sent ? Math.round((r.opened / r.sent) * 100) : 0,
      totalClicks: Object.values(r.clicks as Record<string, number>).reduce((a, b) => a + b, 0),
    })),
    unsubscribedTotal: unsubscribed || 0,
    note: 'Opens come from a tracking pixel. Apple Mail Privacy Protection loads every pixel, so opens are overstated. Clicks and drafts are exact.',
  };
}

// ── Day 14 re-engagement: top story with a drafted take ─────────────────────

export async function sendStoryReengagement(
  anthropic: Anthropic, supabase: SupabaseClient, userId: string, email: string, firstName: string,
): Promise<{ sent: boolean; reason?: string } | null> {
  const { data: profile } = await supabase.from('profiles')
    .select('domain, timezone, brief_topics, unsubscribe_token, notif_reengagement').eq('id', userId).maybeSingle();
  // The caller checks too. This is the last line of defence, because the rendered send path does not check preferences.
  if ((profile as any)?.notif_reengagement === false) return { sent: false, reason: 'preference_off' };
  const group = feedGroupFor(profile?.domain);
  const { data: cw } = await supabase.from('brief_cluster_week').select('data, week_start')
    .eq('cluster_key', group).order('week_start', { ascending: false }).limit(1).maybeSingle();
  const cluster = cw?.data as ClusterData | undefined;
  if (!cluster?.stories?.length) return null; // fall back to the standard re-engagement email
  if (Date.now() - new Date(`${cw!.week_start}T00:00:00Z`).getTime() > 10 * 24 * 60 * 60 * 1000) return null; // news too old
  const { data: brain } = await supabase.from('persona_profiles').select('expertise_topic').eq('user_id', userId).maybeSingle();
  const top = pickStories(cluster, topicsFor(profile || {}, brain?.expertise_topic), 1, new Set())[0];
  const { data: story } = await supabase.from('news_stories').select('id, title, source_name, url, summary').eq('id', top.id).maybeSingle();
  if (!story?.summary) return null;

  const draft = await generateBriefDraft(anthropic, supabase, userId, {
    kind: 'take', story: { title: story.title, sourceName: story.source_name, url: story.url, summary: story.summary },
  });
  const today = localNow(profile?.timezone || 'UTC').date;
  const { data: row, error } = await supabase.from('brief_sends')
    .insert({ user_id: userId, kind: 'reengagement_story', week_start: today, story_ids: [story.id] }).select('id').single();
  if (error || !row) return { sent: false, reason: 'already_sent_today' };

  const [useIt, pro, casual, data] = await createActionLinks(supabase, userId, row.id, [
    { action: 'tone_draft', params: { story: story.id, tone: 'as_is', draft }, section: 'draft_card' },
    { action: 'tone_draft', params: { story: story.id, tone: 'professional' }, section: 'tone' },
    { action: 'tone_draft', params: { story: story.id, tone: 'casual' }, section: 'tone' },
    { action: 'tone_draft', params: { story: story.id, tone: 'data-driven' }, section: 'tone' },
  ]);
  const industry = (profile?.brief_topics?.[0]) || profile?.domain || 'your industry';
  const subject = `Big news in ${industry} this week. Here's your take, drafted.`;
  const readUrl = `${API_BASE}/api/e/c?s=${row.id}&st=${story.id}&k=story_1`;
  const F = "font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;";
  const pill = (href: string, label: string) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:4px 3px;padding:10px 14px;border:1px solid #d9cffc;border-radius:999px;${F}font-size:14px;font-weight:700;color:#7C5CFC;text-decoration:none;">${label}</a>`;
  const body = `
    <h1 style="margin:0 0 8px;${F}font-size:22px;line-height:1.3;font-weight:800;color:#1A1A2E;">Hi ${esc(firstName)}, this one is worth a post.</h1>
    <p style="margin:0 0 6px;${F}font-size:17px;line-height:1.4;font-weight:800;color:#1A1A2E;">${esc(story.title)}</p>
    <p style="margin:0 0 18px;${F}font-size:15px;line-height:1.6;color:#4a4560;">${esc(story.summary)} <a href="${esc(readUrl)}" style="color:#9a92ad;">${esc(story.source_name)}</a></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8ff;border:1px solid #ece7fb;border-radius:16px;"><tr><td style="padding:18px;">
      <p style="margin:0 0 10px;${F}font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#7C5CFC;">Your draft</p>
      <p style="margin:0;${F}font-size:15px;line-height:1.65;color:#1A1A2E;white-space:pre-wrap;">${esc(draft)}</p>
    </td></tr></table>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:16px 0 0;"><tr>
      <td align="center" style="border-radius:12px;background:#7C5CFC;background-image:linear-gradient(135deg,#7C5CFC 0%,#F72585 100%);">
        <a href="${esc(useIt)}" style="display:block;padding:14px 18px;${F}font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;">Open this draft</a>
      </td></tr></table>
    <p style="margin:14px 0 0;text-align:center;${F}font-size:13px;color:#9a92ad;">Or redraft it in another tone:</p>
    <p style="margin:4px 0 0;text-align:center;">${pill(pro, 'More professional')}${pill(casual, 'More casual')}${pill(data, 'More data-driven')}</p>`;
  const unsubscribe = `${SITE}/unsubscribe?token=${profile?.unsubscribe_token || ''}&type=notif_reengagement`;
  const address = process.env.BRIEF_MAILING_ADDRESS || '';
  const footer = `<p style="margin:0;${F}font-size:12px;line-height:1.6;color:#9a92ad;">You get this because you have an Eclatale account and re-engagement emails are on.
    <a href="${esc(unsubscribe)}" style="color:#9a92ad;">Unsubscribe from re-engagement emails</a></p>
    <p style="margin:8px 0 0;${F}font-size:11px;color:#b8b2c9;">Sent by Eclatale${address ? `, ${esc(address)}` : ''} &middot; info@eclatale.com &middot; eclatale.com</p>
    <img src="${API_BASE}/api/e/o?s=${row.id}" width="1" height="1" alt="" style="display:block;border:0;" />`;
  const text = [`Hi ${firstName}, this one is worth a post.`, '', story.title, story.summary, `Source: ${story.source_name}, ${readUrl}`, '',
    'YOUR DRAFT', draft, '', `Open this draft: ${useIt}`, `More professional: ${pro}`, `More casual: ${casual}`, `More data-driven: ${data}`, '',
    `Unsubscribe from re-engagement emails: ${unsubscribe}`, `Sent by Eclatale${address ? `, ${address}` : ''}. info@eclatale.com`].join('\n');

  const result = await sendRenderedEmail({
    userId, emailType: 'reengagement', to: email, subject, html: renderInShell(subject, body, footer), text,
    unsubscribeUrl: `${API_BASE}/api/email/unsubscribe?token=${profile?.unsubscribe_token || ''}&type=notif_reengagement`,
  });
  if (!result.sent) await supabase.from('brief_sends').delete().eq('id', row.id);
  return result;
}
