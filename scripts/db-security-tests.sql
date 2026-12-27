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

-- ---------------------------------------------------------------------------------------------------------------
-- Slice 2 (20261228): activity days, draft feedback, NPS and AI theme runs. Same rules: run it, read the message,
-- every attack should say "blocked OK". It ALWAYS ends with an exception, so nothing is ever saved.
-- Needs one profile to test with. It adds temporary posts inside the transaction, which are rolled back.
do $$
declare uid uuid; res text := ''; n int; got uuid; got2 uuid; t text;
begin
  select id into uid from public.profiles limit 1;
  if uid is null then raise exception 'NEEDS a profile to test with'; end if;

  -- The browser roles must not touch any of the four tables, or call either function.
  foreach t in array array['authenticated', 'anon'] loop
    perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', t)::text, true);
    execute format('set local role %I', t);
    begin perform 1 from public.nps_prompts limit 1; res := res || t || ' read nps_prompts: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' read nps_prompts: blocked OK; '; end;
    begin perform 1 from public.draft_feedback limit 1; res := res || t || ' read draft_feedback: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' read draft_feedback: blocked OK; '; end;
    begin perform 1 from public.user_activity_days limit 1; res := res || t || ' read user_activity_days: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' read user_activity_days: blocked OK; '; end;
    begin perform 1 from public.feedback_theme_runs limit 1; res := res || t || ' read feedback_theme_runs: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' read feedback_theme_runs: blocked OK; '; end;
    begin insert into public.user_activity_days (user_id, day) values (uid, current_date); res := res || t || ' write activity: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' write activity: blocked OK; '; end;
    begin insert into public.draft_feedback (user_id, rating) values (uid, 'up'); res := res || t || ' write feedback: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' write feedback: blocked OK; '; end;
    begin insert into public.nps_prompts (user_id, published_count, outcome, score) values (uid, 9, 'answered', 10); res := res || t || ' write nps: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' write nps: blocked OK; '; end;
    begin perform public.nps_claim(uid); res := res || t || ' call nps_claim: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' call nps_claim: blocked OK; '; end;
    begin perform public.admin_user_signals(); res := res || t || ' call admin_user_signals: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' call admin_user_signals: blocked OK; '; end;
    execute 'reset role';
  end loop;

  -- As the server: the NPS rule. Drafts never count, 5 published posts do, and it is once per 90 days.
  delete from public.nps_prompts where user_id = uid;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  execute 'set local role service_role';
  got := public.nps_claim(uid);
  select count(*) into n from public.posts where user_id = uid and status = 'published';
  res := res || 'server claim with ' || n || ' published: ' || case when n < 5 and got is null then 'none OK' when n >= 5 and got is not null then 'shown OK' else 'WRONG (BAD)' end || '; ';
  execute 'reset role';

  delete from public.nps_prompts where user_id = uid;
  insert into public.posts (user_id, content, status) select uid, 'tmp draft', 'draft' from generate_series(1, 9);
  insert into public.posts (user_id, content, status) select uid, 'tmp published', 'published' from generate_series(1, 4) where (select count(*) from public.posts where user_id = uid and status = 'published') < 4;
  select count(*) into n from public.posts where user_id = uid and status = 'published';
  if n = 4 then
    execute 'set local role service_role';
    got := public.nps_claim(uid);
    res := res || '9 drafts + 4 published: ' || case when got is null then 'not asked OK' else 'ASKED (BAD)' end || '; ';
    execute 'reset role';
    insert into public.posts (user_id, content, status) values (uid, 'tmp published 5', 'published');
  end if;
  execute 'set local role service_role';
  got := public.nps_claim(uid);
  got2 := public.nps_claim(uid);
  res := res || '5th published: ' || case when got is not null then 'asked OK' else 'NOT ASKED (BAD)' end
              || ', immediate second claim: ' || case when got2 is null then 'blocked OK' else 'ASKED TWICE (BAD)' end || '; ';
  execute 'reset role';
  update public.nps_prompts set shown_at = now() - interval '91 days' where user_id = uid;
  execute 'set local role service_role';
  got := public.nps_claim(uid);
  res := res || 'claim after 91 days: ' || case when got is not null then 'asked again OK' else 'NOT ASKED (BAD)' end || '; ';
  execute 'reset role';

  -- Table rules hold even for the server.
  begin insert into public.nps_prompts (user_id, published_count, outcome, score) values (uid, 5, 'answered', null);
    res := res || 'answered with no score: ALLOWED (BAD); '; exception when check_violation then res := res || 'answered with no score: blocked OK; '; end;
  begin insert into public.nps_prompts (user_id, published_count, outcome, score) values (uid, 5, null, 7);
    res := res || 'score with no answer: ALLOWED (BAD); '; exception when check_violation then res := res || 'score with no answer: blocked OK; '; end;
  begin insert into public.nps_prompts (user_id, published_count, outcome, score) values (uid, 5, 'answered', 11);
    res := res || 'score 11: ALLOWED (BAD); '; exception when check_violation then res := res || 'score 11: blocked OK; '; end;
  begin insert into public.draft_feedback (user_id, rating, reason_tag) values (uid, 'up', 'too_long');
    res := res || 'reason tag on thumbs up: ALLOWED (BAD); '; exception when check_violation then res := res || 'reason tag on thumbs up: blocked OK; '; end;
  begin insert into public.draft_feedback (user_id, rating, reason_text) values (uid, 'down', repeat('x', 501));
    res := res || '501 character reason: ALLOWED (BAD); '; exception when check_violation then res := res || '501 character reason: blocked OK; '; end;
  begin insert into public.user_activity_days (user_id, day, source) values (uid, current_date, 'hacked');
    res := res || 'activity source: ALLOWED (BAD); '; exception when check_violation then res := res || 'activity source: blocked OK; '; end;

  raise exception 'ROLLED BACK: %', res;
end $$;

-- ============================================================================================================
-- Slice 3 (20261229): health snapshots, cohorts, AI quality, posts.original_content / edit_ratio.
-- Rolled back. Expect every line to read OK. Run as the postgres role through execute_sql.
-- ============================================================================================================
do $$
declare uid uuid; pid uuid; res text := ''; n int; t text;
begin
  select id into uid from auth.users limit 1;
  insert into public.posts (user_id, content, original_content, status) values (uid, 'edited text', 'draft text', 'published') returning id into pid;

  -- Browser roles never reach the four new tables or the four functions.
  foreach t in array array['user_health_daily','segment_counts_daily','cohort_weekly','ai_quality_weekly'] loop
    execute 'set local role authenticated';
    begin execute format('select count(*) from public.%I', t); res := res || t || ' read: ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ' read: blocked OK; '; end;
    execute 'reset role';
  end loop;
  foreach t in array array['admin_build_cohort_weekly(4)','admin_build_ai_quality(4)','admin_health_trend(30)','admin_user_signals()'] loop
    execute 'set local role authenticated';
    begin execute 'select * from public.' || t; res := res || t || ': ALLOWED (BAD); ';
    exception when insufficient_privilege then res := res || t || ': blocked OK; '; end;
    execute 'reset role';
  end loop;

  -- A user may write original_content on their own post, but never edit_ratio (it is a server measurement).
  execute 'set local role authenticated';
  execute format('set local request.jwt.claims = %L', json_build_object('sub', uid, 'role', 'authenticated')::text);
  update public.posts set original_content = 'new draft' where id = pid; get diagnostics n = row_count;
  res := res || 'own original_content rows=' || n || '; ';
  begin update public.posts set edit_ratio = 0 where id = pid; res := res || 'user sets edit_ratio: ALLOWED (BAD); ';
  exception when insufficient_privilege then res := res || 'user sets edit_ratio: blocked OK; '; end;
  begin insert into public.posts (user_id, content, edit_ratio) values (uid, 'x', 0); res := res || 'insert with edit_ratio: ALLOWED (BAD); ';
  exception when insufficient_privilege then res := res || 'insert with edit_ratio: blocked OK; '; end;
  update public.posts set content = 'still editable' where id = pid; get diagnostics n = row_count;
  res := res || 'own content edit rows=' || n || '; ';
  execute 'reset role';

  -- The server can write it, and the builders are idempotent.
  execute 'set local role service_role';
  update public.posts set edit_ratio = 44 where id = pid; get diagnostics n = row_count;
  res := res || 'service_role sets edit_ratio rows=' || n || '; ';
  perform public.admin_build_cohort_weekly(26); select count(*) into n from public.cohort_weekly;
  res := res || 'cohort rows first=' || n || '; ';
  perform public.admin_build_cohort_weekly(26);
  res := res || 'cohort rows second=' || (select count(*) from public.cohort_weekly) || ' (must equal first); ';
  perform public.admin_build_ai_quality(4);
  res := res || 'quality weeks=' || (select count(*) from public.ai_quality_weekly) || '; ';
  execute 'reset role';

  raise exception 'ROLLED BACK: %', res;
end $$;

-- ============================================================================================================
-- Two-user access test across the main per-user tables. Rolled back. Run before and after any RLS change:
-- the output must be identical. Replace the two uuids with two real, different users.
-- Expect: A reads only A rows, B reads only B rows, signed-out reads nothing, and A cannot write B's rows.
-- ============================================================================================================
do $$
declare a uuid; b uuid; res text := ''; t text; n int; bad int := 0; ok int := 0; who text; me uuid; seen int; mine int;
begin
  select id into a from auth.users order by created_at limit 1;
  select id into b from auth.users where id <> a order by created_at limit 1;
  foreach t in array array['posts','profiles','post_versions','publish_log','notifications','push_subscriptions','draft_feedback','nps_prompts','user_activity_days','contact_messages','data_requests','newsletter_sends','disputes','refunds','intelligence_cache','post_analytics','user_pattern_cache'] loop
    foreach who in array array['a','b','anon'] loop
      me := case who when 'a' then a when 'b' then b else null end;
      execute case when who = 'anon' then 'set local role anon' else 'set local role authenticated' end;
      execute format('set local request.jwt.claims = %L', json_build_object('sub', me, 'role', case when who = 'anon' then 'anon' else 'authenticated' end)::text);
      begin
        execute format('select count(*) from public.%I', t) into seen;
        if who = 'anon' then if seen = 0 then ok := ok + 1; else bad := bad + 1; res := res || t || ' anon sees ' || seen || ' (BAD); '; end if;
        else
          begin execute format('select count(*) from public.%I where user_id is distinct from %L', t, me) into mine;
          exception when undefined_column then mine := 0; end;
          if mine = 0 then ok := ok + 1; else bad := bad + 1; res := res || t || ' ' || who || ' sees others rows (BAD); '; end if;
        end if;
      exception when insufficient_privilege then ok := ok + 1; end;
      execute 'reset role';
    end loop;
  end loop;
  res := res || 'checks ok=' || ok || ' bad=' || bad;
  raise exception 'ROLLED BACK: %', res;
end $$;
