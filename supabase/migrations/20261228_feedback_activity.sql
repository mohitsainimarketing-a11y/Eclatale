-- Eclatale Admin, Phase 3 build, slice 2: days a person opened the app, draft feedback, NPS.
-- Applied 2026-12-20 to production, then verified: RLS on, no policies, no browser grants, service role only
-- on both functions, 29 backfill rows.
-- Every new table has row level security on, no policies and no browser grants: only the server
-- (service role) can read or write them. People never touch these tables directly. They call the
-- backend, which takes the user id from the verified sign in token and never from the request body.

-- 1. Days a person opened the app ---------------------------------------------------------------------------
-- One row per person per day. "Logins" in the admin means active days in the last 14.
-- The day is worked out on the server in the person's own timezone (profiles.timezone, falling back to UTC),
-- so the client can never choose or fake it.
create table if not exists public.user_activity_days (
  user_id       uuid not null references auth.users(id) on delete cascade,
  day           date not null,
  source        text not null default 'app' check (source in ('app', 'backfill')),
  first_seen_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.user_activity_days enable row level security;
revoke all on public.user_activity_days from anon, authenticated;
create index if not exists user_activity_days_day_idx on public.user_activity_days (day);

-- 2. Draft feedback (thumbs) ---------------------------------------------------------------------------------
-- One rating per person per post, changeable. If the post is later deleted the rating stays (post_id becomes null)
-- so the score history is not rewritten. Reason tags exist only on a thumbs down.
create table if not exists public.draft_feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  post_id     uuid references public.posts(id) on delete set null,
  rating      text not null check (rating in ('up', 'down')),
  reason_tag  text check (reason_tag in ('not_my_voice', 'too_generic', 'too_long', 'too_short', 'wrong_facts', 'other')),
  reason_text text check (length(reason_text) <= 500),
  surface     text not null default 'editor' check (surface in ('editor', 'calendar')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (reason_tag is null or rating = 'down')
);
alter table public.draft_feedback enable row level security;
revoke all on public.draft_feedback from anon, authenticated;
create unique index if not exists draft_feedback_user_post_idx on public.draft_feedback (user_id, post_id) where post_id is not null;
create index if not exists draft_feedback_time_idx on public.draft_feedback (created_at desc);
create index if not exists draft_feedback_user_idx on public.draft_feedback (user_id);

-- 3. NPS ----------------------------------------------------------------------------------------------------
-- A row is created the moment the question is shown, so showing it counts toward the 90 day limit even if the
-- person ignores or dismisses it. outcome stays null while it is open.
create table if not exists public.nps_prompts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  published_count integer not null check (published_count >= 0),
  shown_at        timestamptz not null default now(),
  outcome         text check (outcome in ('answered', 'dismissed')),
  score           smallint check (score between 0 and 10),
  comment         text check (length(comment) <= 1000),
  responded_at    timestamptz,
  check (coalesce(outcome = 'answered', false) = (score is not null))
);
alter table public.nps_prompts enable row level security;
revoke all on public.nps_prompts from anon, authenticated;
create index if not exists nps_prompts_user_idx on public.nps_prompts (user_id, shown_at desc);
create index if not exists nps_prompts_answered_idx on public.nps_prompts (responded_at desc) where outcome = 'answered';

-- Decides and records in one step, so two open tabs cannot both be asked. Rules: at least 5 PUBLISHED posts
-- (drafts never count) and nothing shown to this person in the last 90 days. Returns the new prompt id, or null.
create or replace function public.nps_claim(p_user uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare pub integer; new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('nps:' || p_user::text));
  select count(*) into pub from public.posts where user_id = p_user and status = 'published';
  if pub < 5 then return null; end if;
  if exists (select 1 from public.nps_prompts where user_id = p_user and shown_at > now() - interval '90 days') then return null; end if;
  insert into public.nps_prompts (user_id, published_count) values (p_user, pub) returning id into new_id;
  return new_id;
end $$;
revoke all on function public.nps_claim(uuid) from public, anon, authenticated;
grant execute on function public.nps_claim(uuid) to service_role;

-- 4. AI theme summaries for the admin Feedback page -----------------------------------------------------------
-- Each refresh is stored, so the page loads instantly and the AI is only called when an admin asks.
create table if not exists public.feedback_theme_runs (
  id            bigint generated always as identity primary key,
  created_by    uuid not null,
  period_days   integer not null check (period_days between 1 and 365),
  comment_count integer not null check (comment_count >= 0),
  summary       text not null,
  themes        jsonb not null default '[]'::jsonb,
  model         text not null,
  created_at    timestamptz not null default now()
);
alter table public.feedback_theme_runs enable row level security;
revoke all on public.feedback_theme_runs from anon, authenticated;
create index if not exists feedback_theme_runs_time_idx on public.feedback_theme_runs (created_at desc);

-- 5. Backfill ---------------------------------------------------------------------------------------------------
-- profiles.last_active_at has never been written by anything (all profiles are null today), so the admin
-- "last active", daily and weekly active counts and the health recency score have been reading empty data.
-- Seed the day table from what we do know (days a post was created, last sign in), marked 'backfill' so it is
-- never mistaken for real app opens. Then fill last_active_at only where it is empty. That can only make people
-- look more recently active, so the re-engagement email job sends the same or fewer emails, never more.
insert into public.user_activity_days (user_id, day, source)
select p.user_id, p.created_at::date, 'backfill'
from public.posts p join public.profiles pr on pr.id = p.user_id
group by p.user_id, p.created_at::date
on conflict do nothing;

insert into public.user_activity_days (user_id, day, source)
select u.id, u.last_sign_in_at::date, 'backfill'
from auth.users u join public.profiles pr on pr.id = u.id
where u.last_sign_in_at is not null
on conflict do nothing;

update public.profiles pr
set last_active_at = greatest(
  (select max(u.last_sign_in_at) from auth.users u where u.id = pr.id),
  (select max(p.created_at) from public.posts p where p.user_id = pr.id))
where pr.last_active_at is null
  and greatest((select max(u.last_sign_in_at) from auth.users u where u.id = pr.id),
               (select max(p.created_at) from public.posts p where p.user_id = pr.id)) is not null;

-- 6. Health signals get "active days in the last 14" -------------------------------------------------------------
-- Same function as before with one new field (activeDays14) and one new join. Nothing else changes, and the
-- health score formula is untouched.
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
    'activeDays14', coalesce(ad.days, 0)
  )), '[]'::jsonb)
  from public.profiles p
  join auth.users au on au.id = p.id
  left join (select user_id, count(*) total,
                    count(*) filter (where status = 'published' and published_at > now() - interval '30 days') pub30,
                    count(*) filter (where status = 'published') pub_total, max(created_at) last_post
             from public.posts group by user_id) po on po.user_id = p.id
  left join (select distinct on (user_id) user_id, token_expires_at from public.linkedin_connections order by user_id, connected_at desc) li on li.user_id = p.id
  left join (select user_id, bool_or(persona_completed_at is not null) done from public.persona_profiles group by user_id) pe on pe.user_id = p.id
  left join (select user_id, count(*) calls, sum(cost_usd) cost from public.ai_usage where created_at > now() - interval '30 days' and user_id is not null group by user_id) ai on ai.user_id = p.id
  left join (select user_id, count(*) failed from public.publish_log where success = false and created_at > now() - interval '30 days' group by user_id) pl on pl.user_id = p.id
  left join (select user_id, count(*) days from public.user_activity_days where day > current_date - 14 group by user_id) ad on ad.user_id = p.id
  where p.deleted_at is null;
$$;
revoke all on function public.admin_user_signals() from public, anon, authenticated;
grant execute on function public.admin_user_signals() to service_role;
