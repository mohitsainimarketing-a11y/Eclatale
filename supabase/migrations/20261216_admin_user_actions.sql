-- Eclatale Admin, Phase 1 slice 2: suspend and soft delete.
-- NOT applied yet.

alter table public.profiles
  add column if not exists suspended_at     timestamptz,
  add column if not exists suspended_reason text,
  add column if not exists deleted_at       timestamptz,
  add column if not exists deleted_by       uuid;

create index if not exists profiles_deleted_idx   on public.profiles (deleted_at) where deleted_at is not null;
create index if not exists profiles_suspended_idx on public.profiles (suspended_at) where suspended_at is not null;

-- Users can edit their own profile row, so these control columns must only change through the admin API.
create or replace function public.protect_access_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.access_role is distinct from old.access_role
      or new.suspended_at is distinct from old.suspended_at
      or new.suspended_reason is distinct from old.suspended_reason
      or new.deleted_at is distinct from old.deleted_at
      or new.deleted_by is distinct from old.deleted_by)
     and coalesce((select auth.role()), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'access and account status can only be changed by an administrator';
  end if;
  return new;
end;
$$;

-- The directory view gains the two status fields (new columns go at the end).
create or replace view public.admin_user_directory as
select p.id, u.email, p.first_name, p.last_name, p.company_name, p.created_at, p.last_active_at, u.last_sign_in_at,
  p.subscription_tier, p.subscription_status, p.trial_ends_at, p.access_role, p.welcome_email_sent,
  (lc.user_id is not null) as linkedin_connected, lc.token_expires_at as linkedin_token_expires_at,
  coalesce(pc.total, 0) as posts_total, coalesce(pc.published, 0) as posts_published, coalesce(tg.tags, '{}'::text[]) as tags,
  p.suspended_at, p.deleted_at
from public.profiles p
join auth.users u on u.id = p.id
left join (select distinct on (user_id) user_id, token_expires_at from public.linkedin_connections order by user_id, updated_at desc nulls last) lc on lc.user_id = p.id
left join (select user_id, count(*) as total, count(*) filter (where status = 'published') as published from public.posts group by user_id) pc on pc.user_id = p.id
left join (select user_id, array_agg(tag order by tag) as tags from public.user_tags group by user_id) tg on tg.user_id = p.id;

revoke all on public.admin_user_directory from anon, authenticated;
