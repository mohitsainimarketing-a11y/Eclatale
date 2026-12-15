-- The Monday Brief: one weekly email replacing the weekly digest and the
-- industry briefing. Server-side only: every new table has RLS on and no
-- policies, so only the backend (service role) can read or write them.
begin;

-- Preferences --------------------------------------------------------------
alter table public.profiles
  add column if not exists notif_weekly_brief boolean not null default true,
  add column if not exists brief_story_count smallint not null default 3,
  add column if not exists brief_skip_week date,
  add column if not exists brief_topics text[];

-- Existing users: keep the stricter of their two old choices. Anyone who
-- turned off either the digest or the briefing starts with the brief off.
update public.profiles
   set notif_weekly_brief = not (coalesce(notif_weekly_digest, true) = false
                                 or coalesce(notif_industry_briefing, true) = false);

-- Stories from official publisher RSS feeds ----------------------------------
-- Only the headline, link, publisher name and the publisher's own short feed
-- description are stored. The description is used as model input only and is
-- never shown to users.
create table if not exists public.news_stories (
  id uuid primary key default gen_random_uuid(),
  url text not null unique,
  title text not null,
  source_name text not null,
  feed_group text not null,
  snippet text,
  published_at timestamptz not null,
  fetched_at timestamptz not null default now(),
  summary text,
  summary_status text not null default 'pending' check (summary_status in ('pending', 'ok', 'red')),
  fact_note text
);
create index if not exists news_stories_group_published_idx on public.news_stories (feed_group, published_at desc);
alter table public.news_stories enable row level security;

-- Per cluster (feed group) and week: story tags, "why it matters" lines,
-- the verified stat and the hook of the week.
create table if not exists public.brief_cluster_week (
  cluster_key text not null,
  week_start date not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (cluster_key, week_start)
);
alter table public.brief_cluster_week enable row level security;

-- One row per email sent (Monday Brief or the day 14 story re-engagement).
create table if not exists public.brief_sends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null default 'monday_brief' check (kind in ('monday_brief', 'reengagement_story')),
  week_start date not null,
  story_ids uuid[] not null default '{}',
  status text not null default 'sent' check (status in ('sent', 'failed')),
  error text,
  sent_at timestamptz not null default now(),
  first_opened_at timestamptz,
  open_count integer not null default 0
);
create unique index if not exists brief_sends_user_kind_week_key on public.brief_sends (user_id, kind, week_start);
create index if not exists brief_sends_week_idx on public.brief_sends (week_start);
alter table public.brief_sends enable row level security;

-- Single-use action links. Only a SHA-256 hash of the token is stored.
create table if not exists public.email_action_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  send_id uuid references public.brief_sends (id) on delete cascade,
  action text not null,
  params jsonb not null default '{}',
  section text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  result jsonb
);
create index if not exists email_action_tokens_user_id_idx on public.email_action_tokens (user_id);
create index if not exists email_action_tokens_send_id_idx on public.email_action_tokens (send_id);
alter table public.email_action_tokens enable row level security;

-- Opens, clicks per section, drafts created and posts published.
create table if not exists public.email_events (
  id bigint generated always as identity primary key,
  send_id uuid not null references public.brief_sends (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  event text not null check (event in ('open', 'click', 'draft_created', 'post_published')),
  section text,
  meta jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists email_events_send_id_idx on public.email_events (send_id);
create index if not exists email_events_user_id_idx on public.email_events (user_id);
alter table public.email_events enable row level security;

-- Drafts created from an email link remember which email they came from.
alter table public.posts add column if not exists email_send_id uuid references public.brief_sends (id) on delete set null;
create index if not exists posts_email_send_id_idx on public.posts (email_send_id) where email_send_id is not null;

-- Schedulers (same pattern as eclatale-publish-due: pg_net + the vault secret).
-- Prepare the week's content from Sunday 12:00 UTC (Sunday night in Asia and
-- Oceania, before anyone's Monday 8am). Each call works for under a minute and
-- skips finished clusters, so the hourly repeats until 17:00 finish the rest.
-- Send hourly on Sunday and Monday UTC, which covers Monday 8am in every
-- timezone from UTC-12 to UTC+14.
select cron.unschedule(jobid) from cron.job where jobname in ('eclatale-monday-brief-prepare', 'eclatale-monday-brief-send');
select cron.schedule('eclatale-monday-brief-prepare', '0 12-17 * * 0', $$
  select net.http_post(
    url := 'https://api.eclatale.com/api/monday-brief/prepare',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 300000);
$$);
select cron.schedule('eclatale-monday-brief-send', '2 * * * 0,1', $$
  select net.http_post(
    url := 'https://api.eclatale.com/api/monday-brief/send-due',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 300000);
$$);

commit;
