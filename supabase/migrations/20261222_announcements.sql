-- Eclatale Admin, Phase 2 slice 4: in app announcements, plus closing table access for server only tables.
create table if not exists public.announcements (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(title) between 1 and 80),
  body        text not null check (char_length(body) between 1 and 400),
  kind        text not null default 'info' check (kind in ('info', 'warning', 'maintenance')),
  plans       text[] not null default '{}',
  starts_at   timestamptz not null default now(),
  ends_at     timestamptz,
  active      boolean not null default true,
  dismissible boolean not null default true,
  link_url    text check (link_url is null or link_url ~ '^https://'),
  link_label  text check (link_label is null or char_length(link_label) <= 40),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.announcements enable row level security;
create index if not exists announcements_live_idx on public.announcements (active, starts_at, ends_at);

-- Server only tables: no policies AND no table grants for browser keys (the earlier migrations left grants open).
revoke all on public.announcements, public.feature_flags, public.admin_settings, public.site_visits from anon, authenticated;
