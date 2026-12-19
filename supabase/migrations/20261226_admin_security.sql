-- Eclatale Admin, Phase 3 slice 3: security review. NOT applied yet.

-- 1. Hardening with no change in behaviour. RLS already denies the anonymous key everything (no policy gives it access),
--    and tables with row security but no policies already deny signed in keys everything. These revokes remove the
--    table level grants as a second layer.
revoke all on all tables in schema public from anon;
do $$
declare r record;
begin
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
      and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
  loop
    execute format('revoke all on public.%I from authenticated', r.relname);
  end loop;
end $$;
drop function if exists public.protect_access_role();  -- replaced by protect_privileged_profile_columns

-- 2. Staff (admin and support) access review.
create or replace function public.admin_staff_access()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'email', au.email, 'role', p.access_role,
    'mfa', exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified'),
    'lastSignInAt', au.last_sign_in_at,
    'sessions', (select count(*) from auth.sessions s where s.user_id = p.id),
    'lastAdminAction', (select max(a.created_at) from public.admin_audit_log a where a.admin_id = p.id),
    'suspended', p.suspended_at is not null
  ) order by case p.access_role when 'admin' then 0 else 1 end, au.email), '[]'::jsonb)
  from public.profiles p join auth.users au on au.id = p.id
  where p.access_role in ('admin', 'support') and p.deleted_at is null;
$$;

-- 3. Posture checks: every row is {key, name, status ok|warn|fail, detail}.
create or replace function public.admin_security_checks()
returns jsonb language sql security definer set search_path = public as $$
  with
  rls as (select coalesce(string_agg(c.relname, ', '), '') names, count(*) n from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  openpol as (select coalesce(string_agg(tablename || '.' || policyname, ', '), '') names, count(*) n from pg_policies
              where schemaname = 'public' and (qual = 'true' or with_check = 'true') and roles && array['public', 'anon']::name[]),
  anon as (select coalesce(string_agg(c.relname, ', ' order by c.relname), '') names, count(*) n from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('anon', c.oid, 'select,insert,update,delete')),
  nopol as (select coalesce(string_agg(c.relname, ', ' order by c.relname), '') names, count(*) n from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
              and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
              and has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')),
  prot as (select count(*) n, count(*) filter (where not p.prosecdef) invoker from pg_trigger t join pg_proc p on p.oid = t.tgfoid
           where t.tgrelid = 'public.profiles'::regclass and t.tgname = 'trg_protect_privileged_profile_columns'),
  immut as (select count(*) n from pg_trigger where tgrelid = 'public.admin_audit_log'::regclass and not tgisinternal),
  defn as (select coalesce(string_agg(p.proname, ', ' order by p.proname), '') names, count(*) n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
             and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  staff as (select count(*) total, count(*) filter (where p.access_role = 'admin') admins,
                   count(*) filter (where not exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')) no_mfa
            from public.profiles p where p.access_role in ('admin', 'support') and p.deleted_at is null)
  select jsonb_build_array(
    jsonb_build_object('key', 'rls_all', 'name', 'Row security on every table', 'status', case when (select n from rls) = 0 then 'ok' else 'fail' end,
      'detail', case when (select n from rls) = 0 then 'All public tables are protected' else 'Missing on: ' || (select names from rls) end),
    jsonb_build_object('key', 'open_policies', 'name', 'No policy that allows everyone', 'status', case when (select n from openpol) = 0 then 'ok' else 'fail' end,
      'detail', case when (select n from openpol) = 0 then 'Every policy limits rows to their owner' else (select names from openpol) end),
    jsonb_build_object('key', 'anon_grants', 'name', 'Anonymous key has no table access', 'status', case when (select n from anon) = 0 then 'ok' else 'warn' end,
      'detail', case when (select n from anon) = 0 then 'No public table is open to the anonymous key' else (select n from anon) || ' tables still carry anonymous grants (blocked by row security): ' || (select names from anon) end),
    jsonb_build_object('key', 'server_only_closed', 'name', 'Server only tables closed to signed in keys', 'status', case when (select n from nopol) = 0 then 'ok' else 'warn' end,
      'detail', case when (select n from nopol) = 0 then 'Tables with no policies also have no grants' else (select names from nopol) end),
    jsonb_build_object('key', 'profile_protection', 'name', 'Plan, billing and role columns protected', 'status', case when (select invoker from prot) = 1 then 'ok' else 'fail' end,
      'detail', case when (select n from prot) = 0 then 'The protection trigger is missing' when (select invoker from prot) = 1 then 'Trigger present and runs as the caller' else 'Trigger exists but runs as its owner, so it blocks nothing' end),
    jsonb_build_object('key', 'audit_immutable', 'name', 'Audit log cannot be edited or deleted', 'status', case when (select n from immut) > 0 then 'ok' else 'fail' end,
      'detail', case when (select n from immut) > 0 then 'The append only trigger is in place' else 'No append only trigger on the audit log' end),
    jsonb_build_object('key', 'definer_functions', 'name', 'No powerful functions exposed to browser keys', 'status', case when (select n from defn) = 0 then 'ok' else 'fail' end,
      'detail', case when (select n from defn) = 0 then 'No elevated function can be called by browser keys' else (select names from defn) end),
    jsonb_build_object('key', 'staff_mfa', 'name', 'Every admin and support account has a second factor', 'status', case when (select no_mfa from staff) = 0 then 'ok' else 'fail' end,
      'detail', case when (select no_mfa from staff) = 0 then (select total from staff) || ' staff account(s), all enrolled' else (select no_mfa from staff) || ' staff account(s) have no authenticator' end),
    jsonb_build_object('key', 'admin_count', 'name', 'Number of admins', 'status', case when (select admins from staff) between 1 and 3 then 'ok' else 'warn' end,
      'detail', (select admins from staff) || ' admin account(s). Keep this small')
  );
$$;

-- 4. Force sign out: ends every session for one person. Server only.
create or replace function public.admin_revoke_sessions(p_user uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from auth.sessions where user_id = p_user;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.admin_staff_access() from public, anon, authenticated;
revoke all on function public.admin_security_checks() from public, anon, authenticated;
revoke all on function public.admin_revoke_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_staff_access() to service_role;
grant execute on function public.admin_security_checks() to service_role;
grant execute on function public.admin_revoke_sessions(uuid) to service_role;
