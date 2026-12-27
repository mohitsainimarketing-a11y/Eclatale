-- Eclatale Admin, Phase 3 slice 3: stored nightly health scores, segment trends, weekly cohorts, AI quality.
-- Applied 2026-12-25. Additive only: two new nullable columns on posts, one guard trigger, four server only
-- tables and four service role functions. admin_user_signals gains three fields and keeps every old one.

-- 1. Heavy edit tracking. original_content is the text as the AI last produced it (set by the editor and the
--    server at the moment AI text is written). edit_ratio is the percent of words changed between that text and
--    the published post. It is measured by the nightly job, so browsers must not be able to set it.
alter table public.posts add column if not exists original_content text;
alter table public.posts add column if not exists edit_ratio smallint check (edit_ratio between 0 and 100);

create or replace function public.posts_protect_measurements()
returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' and new.edit_ratio is not null then
      raise exception 'edit_ratio is measured by the server' using errcode = '42501';
    elsif tg_op = 'UPDATE' and new.edit_ratio is distinct from old.edit_ratio then
      raise exception 'edit_ratio is measured by the server' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists posts_protect_measurements on public.posts;
create trigger posts_protect_measurements before insert or update on public.posts
  for each row execute function public.posts_protect_measurements();

-- 2. Stored snapshots. All four: RLS on, no policies, no browser access.
create table if not exists public.user_health_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null,
  score   smallint not null check (score between 0 and 100),
  band    text not null check (band in ('healthy', 'at_risk', 'churning', 'new')),
  reasons jsonb not null default '[]'::jsonb,
  primary key (user_id, day)
);
create index if not exists user_health_daily_day_band_idx on public.user_health_daily (day, band);

create table if not exists public.segment_counts_daily (
  day date not null, segment_key text not null, count integer not null check (count >= 0),
  primary key (day, segment_key)
);

create table if not exists public.cohort_weekly (
  cohort_week   date not null,
  week_offset   smallint not null check (week_offset between 0 and 25),
  size          integer not null,
  active_posted integer not null,
  active_app    integer not null,
  published     integer not null,
  paying        integer not null,   -- people in the cohort on a paid plan today, the same on every row of a cohort
  app_tracked   boolean not null,   -- false when app opens for that week are estimated from posts and sign ins
  built_at      timestamptz not null default now(),
  primary key (cohort_week, week_offset)
);

create table if not exists public.ai_quality_weekly (
  week           date primary key,
  drafts         integer not null,        -- AI drafts created that week (rows with original_content)
  rated          integer not null,        -- thumbs given that week
  thumbs_up      integer not null,
  measured       integer not null,        -- published that week with an edit measurement
  heavy_edits    integer not null,        -- of those, more than 40 percent of words changed
  avg_edit_ratio numeric(5, 1),
  published      integer not null,        -- all posts published that week
  published_7d   integer not null,        -- of the week's AI drafts, published within 7 days of creation
  cost_usd       numeric(12, 4) not null, -- all AI spend that week
  built_at       timestamptz not null default now()
);

alter table public.user_health_daily   enable row level security;
alter table public.segment_counts_daily enable row level security;
alter table public.cohort_weekly       enable row level security;
alter table public.ai_quality_weekly   enable row level security;
revoke all on public.user_health_daily, public.segment_counts_daily, public.cohort_weekly, public.ai_quality_weekly from anon, authenticated;

-- 3. Signals gain: thumbs down in 30 days, latest NPS score, heavy edits in 30 days.
create or replace function public.admin_user_signals()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'email', au.email, 'createdAt', p.created_at, 'lastActiveAt', p.last_active_at,
    'tier', p.subscription_tier, 'status', p.subscription_status, 'trialEndsAt', p.trial_ends_at,
    'cancelAtPeriodEnd', coalesce(p.cancel_at_period_end, false), 'suspended', p.suspended_at is not null,
    'postsTotal', coalesce(po.total, 0), 'published30', coalesce(po.pub30, 0), 'publishedTotal', coalesce(po.pub_total, 0), 'lastPostAt', po.last_post,
    'liConnected', li.user_id is not null, 'tokenExpiresAt', li.token_expires_at,
    'personaDone', coalesce(pe.done, false),
    'aiCalls30', coalesce(ai.calls, 0), 'aiCost30', coalesce(ai.cost, 0),
    'failedPublishes30', coalesce(pl.failed, 0),
    'activeDays14', coalesce(ad.days, 0),
    'thumbsDown30', coalesce(df.down30, 0),
    'npsScore', np.score,
    'heavyEdits30', coalesce(po.heavy30, 0)
  )), '[]'::jsonb)
  from public.profiles p
  join auth.users au on au.id = p.id
  left join (select user_id, count(*) total,
                    count(*) filter (where status = 'published' and published_at > now() - interval '30 days') pub30,
                    count(*) filter (where status = 'published') pub_total, max(created_at) last_post,
                    count(*) filter (where status = 'published' and published_at > now() - interval '30 days' and edit_ratio > 40) heavy30
             from public.posts group by user_id) po on po.user_id = p.id
  left join (select distinct on (user_id) user_id, token_expires_at from public.linkedin_connections order by user_id, connected_at desc) li on li.user_id = p.id
  left join (select user_id, bool_or(persona_completed_at is not null) done from public.persona_profiles group by user_id) pe on pe.user_id = p.id
  left join (select user_id, count(*) calls, sum(cost_usd) cost from public.ai_usage where created_at > now() - interval '30 days' and user_id is not null group by user_id) ai on ai.user_id = p.id
  left join (select user_id, count(*) failed from public.publish_log where success = false and created_at > now() - interval '30 days' group by user_id) pl on pl.user_id = p.id
  left join (select user_id, count(*) days from public.user_activity_days where day > current_date - 14 group by user_id) ad on ad.user_id = p.id
  left join (select user_id, count(*) down30 from public.draft_feedback where rating = 'down' and created_at > now() - interval '30 days' group by user_id) df on df.user_id = p.id
  left join (select distinct on (user_id) user_id, score from public.nps_prompts where outcome = 'answered' order by user_id, responded_at desc nulls last) np on np.user_id = p.id
  where p.deleted_at is null;
$$;

-- 4. Rebuild the last N weekly cohorts. Safe to run any number of times.
create or replace function public.admin_build_cohort_weekly(p_weeks integer)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer; tracked_week date;
begin
  select date_trunc('week', min(first_seen_at))::date into tracked_week from public.user_activity_days where source = 'app';
  with w as (select least(greatest(p_weeks, 1), 26) k),
  cohorts as (
    select p.id, date_trunc('week', p.created_at)::date cohort, (p.subscription_tier <> 'free') paid
    from public.profiles p, w
    where p.deleted_at is null and p.created_at >= date_trunc('week', now()) - make_interval(weeks => w.k - 1)),
  sizes as (select cohort, count(*) size, count(*) filter (where paid) paying from cohorts group by cohort),
  posted as (select distinct user_id, date_trunc('week', created_at)::date wk from public.posts),
  opened as (select distinct user_id, date_trunc('week', day)::date wk from public.user_activity_days),
  pub as (select distinct user_id, date_trunc('week', published_at)::date wk from public.posts where status = 'published' and published_at is not null),
  grid as (select s.cohort, k from sizes s cross join generate_series(0, 25) k where s.cohort + (k * 7) <= current_date),
  ap as (select c.cohort, g.k, count(distinct c.id) n from cohorts c join grid g on g.cohort = c.cohort join posted a on a.user_id = c.id and a.wk = c.cohort + (g.k * 7) group by 1, 2),
  ao as (select c.cohort, g.k, count(distinct c.id) n from cohorts c join grid g on g.cohort = c.cohort join opened a on a.user_id = c.id and a.wk = c.cohort + (g.k * 7) group by 1, 2),
  pb as (select c.cohort, g.k, count(distinct c.id) n from cohorts c join grid g on g.cohort = c.cohort join pub a on a.user_id = c.id and a.wk = c.cohort + (g.k * 7) group by 1, 2)
  insert into public.cohort_weekly (cohort_week, week_offset, size, active_posted, active_app, published, paying, app_tracked, built_at)
  select g.cohort, g.k::smallint, s.size, coalesce(ap.n, 0), coalesce(ao.n, 0), coalesce(pb.n, 0), s.paying,
         (tracked_week is not null and g.cohort + (g.k * 7) > tracked_week), now()
  from grid g join sizes s on s.cohort = g.cohort
  left join ap on ap.cohort = g.cohort and ap.k = g.k
  left join ao on ao.cohort = g.cohort and ao.k = g.k
  left join pb on pb.cohort = g.cohort and pb.k = g.k
  on conflict (cohort_week, week_offset) do update set
    size = excluded.size, active_posted = excluded.active_posted, active_app = excluded.active_app, published = excluded.published,
    paying = excluded.paying, app_tracked = excluded.app_tracked, built_at = excluded.built_at;
  get diagnostics n = row_count;
  return n;
end $$;

-- 5. Rebuild the last N weeks of AI quality numbers. Safe to run any number of times.
create or replace function public.admin_build_ai_quality(p_weeks integer)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.ai_quality_weekly (week, drafts, rated, thumbs_up, measured, heavy_edits, avg_edit_ratio, published, published_7d, cost_usd, built_at)
  select w.wk,
    (select count(*) from public.posts where original_content is not null and created_at >= w.wk and created_at < w.wk + 7),
    (select count(*) from public.draft_feedback where created_at >= w.wk and created_at < w.wk + 7),
    (select count(*) from public.draft_feedback where rating = 'up' and created_at >= w.wk and created_at < w.wk + 7),
    (select count(*) from public.posts where status = 'published' and edit_ratio is not null and published_at >= w.wk and published_at < w.wk + 7),
    (select count(*) from public.posts where status = 'published' and edit_ratio > 40 and published_at >= w.wk and published_at < w.wk + 7),
    (select round(avg(edit_ratio), 1) from public.posts where status = 'published' and edit_ratio is not null and published_at >= w.wk and published_at < w.wk + 7),
    (select count(*) from public.posts where status = 'published' and published_at >= w.wk and published_at < w.wk + 7),
    (select count(*) from public.posts where original_content is not null and created_at >= w.wk and created_at < w.wk + 7
       and status = 'published' and published_at <= (created_at at time zone 'UTC') + interval '7 days'),
    (select coalesce(sum(cost_usd), 0) from public.ai_usage where created_at >= w.wk and created_at < w.wk + 7),
    now()
  from (select (date_trunc('week', now())::date - (g * 7)) wk from generate_series(0, least(greatest(p_weeks, 1), 52) - 1) g) w
  on conflict (week) do update set
    drafts = excluded.drafts, rated = excluded.rated, thumbs_up = excluded.thumbs_up, measured = excluded.measured,
    heavy_edits = excluded.heavy_edits, avg_edit_ratio = excluded.avg_edit_ratio, published = excluded.published,
    published_7d = excluded.published_7d, cost_usd = excluded.cost_usd, built_at = excluded.built_at;
  get diagnostics n = row_count;
  return n;
end $$;

-- 6. Health trend: people per band per day, and who moved to churning in the last week.
create or replace function public.admin_health_trend(p_days integer)
returns jsonb language sql security definer set search_path = public as $$
  with lim as (select least(greatest(p_days, 7), 180) d),
  latest as (select max(day) as day from public.user_health_daily),
  prev as (select max(day) as day from public.user_health_daily where day <= (select day from latest) - 7)
  select jsonb_build_object(
    'latest', (select day from latest), 'previous', (select day from prev),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'healthy', h, 'at_risk', a, 'churning', c, 'new', n) order by day), '[]'::jsonb)
             from (select day, count(*) filter (where band = 'healthy') h, count(*) filter (where band = 'at_risk') a,
                          count(*) filter (where band = 'churning') c, count(*) filter (where band = 'new') n
                   from public.user_health_daily, lim where day >= current_date - lim.d group by day) x),
    'movers', (select coalesce(jsonb_agg(jsonb_build_object('userId', t.user_id, 'email', au.email, 'tier', p.subscription_tier,
                      'from', o.band, 'score', t.score, 'reasons', t.reasons) order by t.score), '[]'::jsonb)
               from public.user_health_daily t
               join public.user_health_daily o on o.user_id = t.user_id and o.day = (select day from prev)
               join public.profiles p on p.id = t.user_id and p.suspended_at is null and p.deleted_at is null
               join auth.users au on au.id = t.user_id
               where t.day = (select day from latest) and t.band = 'churning' and o.band in ('healthy', 'at_risk'))
  );
$$;

revoke all on function public.posts_protect_measurements() from public, anon, authenticated;
revoke all on function public.admin_build_cohort_weekly(integer), public.admin_build_ai_quality(integer), public.admin_health_trend(integer) from public, anon, authenticated;
revoke all on function public.admin_user_signals() from public, anon, authenticated;
grant execute on function public.admin_build_cohort_weekly(integer), public.admin_build_ai_quality(integer), public.admin_health_trend(integer), public.admin_user_signals() to service_role;
