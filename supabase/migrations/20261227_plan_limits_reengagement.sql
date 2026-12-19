-- Eclatale Admin, Phase 3 build, slice 1: editable plan limits, a separate re-engagement toggle,
-- a daily generation counter, and an email suppression list.
-- Applied 2026-12-19. Every new table has row level security on, no policies and no browser grants:
-- only the server (service role) can read or write them.

-- 1. Plan limits -------------------------------------------------------------------------------------
-- null means unlimited. Seeded value for value from the limits that were hardcoded in featureGates.ts
-- and generate-image.ts, so applying this changes nothing for anyone. Stripe price ids are NOT here:
-- Stripe stays the source of truth for billing.
create table if not exists public.plan_limits (
  plan                   text primary key check (plan in ('free', 'individual')),
  posts_per_week         integer check (posts_per_week >= 0 and posts_per_week <= 100000),
  ai_generations_per_day integer check (ai_generations_per_day >= 0 and ai_generations_per_day <= 100000),
  image_templates        integer check (image_templates >= 0 and image_templates <= 100000),  -- AI images per 24 hours
  features               jsonb not null default '{}'::jsonb,
  updated_by             uuid,
  updated_at             timestamptz not null default now()
);
alter table public.plan_limits enable row level security;
revoke all on public.plan_limits from anon, authenticated;

insert into public.plan_limits (plan, posts_per_week, ai_generations_per_day, image_templates, features) values
  ('free', 3, null, 10, '{
    "contentGeneration": true, "guidedCreation": false, "repurposeContent": false, "personaLearning": false,
    "semanticAnalysis": false, "authenticityScore": false, "supportingReferences": false, "visualCreator": false,
    "competitorIntelligence": false, "profileOptimizer": false, "voiceMatchScore": false, "bestTimeToPost": false,
    "weeklyDigest": false, "schedulePost": false, "contentHistoryLimit": 10, "writingInsights": false,
    "analyticsPage": false, "linkedinPublishing": true}'::jsonb),
  ('individual', null, null, 10, '{
    "contentGeneration": true, "guidedCreation": true, "repurposeContent": true, "personaLearning": true,
    "semanticAnalysis": true, "authenticityScore": true, "supportingReferences": true, "visualCreator": true,
    "competitorIntelligence": true, "profileOptimizer": true, "voiceMatchScore": true, "bestTimeToPost": true,
    "weeklyDigest": true, "schedulePost": true, "contentHistoryLimit": null, "writingInsights": true,
    "analyticsPage": true, "linkedinPublishing": true}'::jsonb)
on conflict (plan) do nothing;

-- 2. Daily generation counter ---------------------------------------------------------------------------
-- ai_usage has one row per Claude call and a researched post makes two, so it cannot count generations.
-- One row per generation request, the same pattern as image_usage.
create table if not exists public.generation_usage (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  feature    text not null default 'generate' check (length(feature) between 1 and 40),
  created_at timestamptz not null default now()
);
alter table public.generation_usage enable row level security;
revoke all on public.generation_usage from anon, authenticated;
create index if not exists generation_usage_user_time_idx on public.generation_usage (user_id, created_at desc);

-- 3. Notification preferences ---------------------------------------------------------------------------
-- Re-engagement used to share notif_post_reminders. It gets its own switch. Backfill from the old one so
-- nobody who already opted out is emailed.
alter table public.profiles add column if not exists notif_reengagement boolean not null default true;
update public.profiles set notif_reengagement = coalesce(notif_post_reminders, true);
-- Upgrade and limit notices (the "you used all your free posts" email) get a working opt out too.
alter table public.profiles add column if not exists notif_plan_notices boolean not null default true;

-- 4. Email suppression list -----------------------------------------------------------------------------
-- For people who are not users (demo leads), so their unsubscribe is honoured.
create table if not exists public.email_suppressions (
  email      text primary key check (email = lower(email) and length(email) between 3 and 254),
  reason     text not null default 'unsubscribed' check (length(reason) <= 40),
  created_at timestamptz not null default now()
);
alter table public.email_suppressions enable row level security;
revoke all on public.email_suppressions from anon, authenticated;
