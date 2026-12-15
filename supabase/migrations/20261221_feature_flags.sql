-- Eclatale Admin, Phase 2 slice 3: feature flags. Server only, no policies on purpose.
create table if not exists public.feature_flags (
  key              text primary key check (key ~ '^[a-z0-9_]{2,60}$'),
  description      text not null default '',
  enabled          boolean not null default false,
  rollout_percent  integer not null default 100 check (rollout_percent between 0 and 100),
  plans            text[] not null default '{}',
  allow_user_ids   uuid[] not null default '{}',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by       uuid
);
alter table public.feature_flags enable row level security;
