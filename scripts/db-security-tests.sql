-- Rolled back security checks for the profiles table. Run in the Supabase SQL editor (or via the MCP tool).
-- It ALWAYS ends with an exception on purpose, so nothing is ever saved. Read the message: every line should say
-- "blocked OK", the normal edit should work, the insert should become user/free, and the server should still be able to write.
do $$
declare free_id uuid; noprof uuid; res text := ''; r text; t text; fn text; tier_after text; role_after text;
begin
  select id into free_id from public.profiles where subscription_tier = 'free' limit 1;
  select u.id into noprof from auth.users u where not exists (select 1 from public.profiles q where q.id = u.id) limit 1;
  if free_id is null then raise exception 'NEEDS a free plan profile to test with'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', free_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin update public.profiles set subscription_tier = 'individual' where id = free_id; res := res || '1 upgrade: ALLOWED (BAD); ';
  exception when others then res := res || '1 upgrade: blocked OK; '; end;
  begin update public.profiles set posts_this_week = 0, trial_ends_at = now() + interval '1 year' where id = free_id; res := res || '2 usage and trial: ALLOWED (BAD); ';
  exception when others then res := res || '2 usage and trial: blocked OK; '; end;
  begin update public.profiles set access_role = 'admin' where id = free_id; res := res || '3 self admin: ALLOWED (BAD); ';
  exception when others then res := res || '3 self admin: blocked OK; '; end;
  begin update public.profiles set stripe_customer_id = 'cus_fake' where id = free_id; res := res || '4 stripe id: ALLOWED (BAD); ';
  exception when others then res := res || '4 stripe id: blocked OK; '; end;
  update public.profiles set bio = 'test bio' where id = free_id;
  select bio into fn from public.profiles where id = free_id;
  res := res || '5 normal edit: ' || coalesce(fn, 'null') || '; ';
  if noprof is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', noprof, 'role', 'authenticated')::text, true);
    insert into public.profiles (id, access_role, subscription_tier, subscription_status) values (noprof, 'admin', 'individual', 'active');
    select access_role, subscription_tier into r, t from public.profiles where id = noprof;
    res := res || '6 insert claiming admin became: ' || r || '/' || t || '; ';
  else res := res || '6 skipped (every account already has a profile); '; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  execute 'set local role service_role';
  update public.profiles set subscription_tier = 'individual', access_role = 'support' where id = free_id;
  select subscription_tier, access_role into tier_after, role_after from public.profiles where id = free_id;
  res := res || '7 server can still change tier/role: ' || tier_after || '/' || role_after || '; ';
  raise exception 'ROLLED BACK: %', res;
end $$;
