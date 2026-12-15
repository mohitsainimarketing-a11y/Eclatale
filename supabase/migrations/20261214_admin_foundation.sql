-- Eclatale Admin, Phase 0 foundation.
-- NOT applied yet. Review, then apply.
-- Note: profiles.role already exists and holds the user's JOB role from onboarding,
-- so access control lives in a new column, access_role.

-- 1. Access role -------------------------------------------------------------
alter table public.profiles
  add column if not exists access_role text not null default 'user';

alter table public.profiles drop constraint if exists profiles_access_role_check;
alter table public.profiles
  add constraint profiles_access_role_check check (access_role in ('user', 'admin', 'support'));

-- Users can update their own profile row (settings, onboarding), so access_role
-- must be protected: only the service role or a database owner may change it.
create or replace function public.protect_access_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.access_role is distinct from old.access_role
     and coalesce((select auth.role()), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'access_role can only be changed by an administrator';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_access_role on public.profiles;
create trigger trg_protect_access_role
  before update on public.profiles
  for each row execute function public.protect_access_role();

-- The owner account, by user id. Add other admins or support staff the same way.
update public.profiles
set access_role = 'admin'
where id = '8729a9ef-329e-4034-8731-924993e56e87';

-- 2. Audit log: append only ---------------------------------------------------
create table if not exists public.admin_audit_log (
  id          bigint generated always as identity primary key,
  admin_id    uuid not null,
  action      text not null,
  target_type text,
  target_id   text,
  details     jsonb not null default '{}'::jsonb,
  ip          text,
  user_agent  text,
  created_at  timestamptz not null default now()
);
alter table public.admin_audit_log enable row level security; -- no policies: service role only
create index if not exists admin_audit_log_created_idx on public.admin_audit_log (created_at desc);
create index if not exists admin_audit_log_admin_idx   on public.admin_audit_log (admin_id, created_at desc);
create index if not exists admin_audit_log_target_idx  on public.admin_audit_log (target_type, target_id);

create or replace function public.audit_log_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'admin_audit_log is append only';
end;
$$;
drop trigger if exists trg_audit_log_no_update on public.admin_audit_log;
create trigger trg_audit_log_no_update
  before update or delete on public.admin_audit_log
  for each row execute function public.audit_log_immutable();

-- 3. Notes and tags on users ---------------------------------------------------
create table if not exists public.user_notes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  author_id  uuid not null,
  body       text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
alter table public.user_notes enable row level security;
create index if not exists user_notes_user_idx on public.user_notes (user_id, created_at desc);

create table if not exists public.user_tags (
  user_id    uuid not null references auth.users(id) on delete cascade,
  tag        text not null check (length(tag) between 1 and 40),
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (user_id, tag)
);
alter table public.user_tags enable row level security;
create index if not exists user_tags_tag_idx on public.user_tags (tag);

-- 4. AI usage ledger (written by the model router in Phase 2) ----------------
create table if not exists public.ai_usage (
  id            bigint generated always as identity primary key,
  user_id       uuid references auth.users(id) on delete set null,
  feature       text not null,
  model         text not null,
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  searches      integer not null default 0,
  cost_usd      numeric(10, 6) not null default 0,
  latency_ms    integer,
  created_at    timestamptz not null default now()
);
alter table public.ai_usage enable row level security;
create index if not exists ai_usage_created_idx on public.ai_usage (created_at desc);
create index if not exists ai_usage_user_idx    on public.ai_usage (user_id, created_at desc);
create index if not exists ai_usage_feature_idx on public.ai_usage (feature, created_at desc);

-- 5. Indexes the admin screens will lean on -----------------------------------
create index if not exists profiles_created_idx       on public.profiles (created_at desc);
create index if not exists profiles_last_active_idx   on public.profiles (last_active_at desc);
create index if not exists profiles_access_role_idx   on public.profiles (access_role) where access_role <> 'user';
create index if not exists email_log_sent_at_idx      on public.email_log (sent_at desc);
create index if not exists email_log_type_status_idx  on public.email_log (email_type, status, sent_at desc);
