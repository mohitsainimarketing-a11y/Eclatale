-- Eclatale Admin, Phase 3 slice 1: per person signals (for health scores and segments) and signup cohorts.
-- Read only functions, server only. NOT applied yet.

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
    'failedPublishes30', coalesce(pl.failed, 0)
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
  where p.deleted_at is null;
$$;

create or replace function public.admin_cohorts(p_weeks integer)
returns jsonb language sql security definer set search_path = public as $$
  with n as (select least(greatest(p_weeks, 1), 26) w),
  cohorts as (
    select p.id, date_trunc('week', p.created_at)::date cohort, p.subscription_tier
    from public.profiles p, n
    where p.deleted_at is null and p.created_at >= date_trunc('week', now()) - make_interval(weeks => n.w - 1)),
  act as (select distinct user_id, date_trunc('week', created_at)::date wk from public.posts),
  stages as (
    select c.cohort, count(*) size,
      count(*) filter (where exists (select 1 from public.posts x where x.user_id = c.id)) created_post,
      count(*) filter (where exists (select 1 from public.linkedin_connections l where l.user_id = c.id)) connected,
      count(*) filter (where exists (select 1 from public.posts x where x.user_id = c.id and x.status = 'published')) published,
      count(*) filter (where c.subscription_tier <> 'free') paid
    from cohorts c group by c.cohort),
  ret as (
    select c.cohort, k, count(distinct c.id) active
    from cohorts c cross join generate_series(0, 25) k
    join act a on a.user_id = c.id and a.wk = (c.cohort + (k * 7))
    where c.cohort + (k * 7) <= current_date group by c.cohort, k)
  select coalesce(jsonb_agg(jsonb_build_object(
    'cohort', s.cohort, 'size', s.size,
    'stages', jsonb_build_object('createdPost', s.created_post, 'connected', s.connected, 'published', s.published, 'paid', s.paid),
    'retention', (select coalesce(jsonb_agg(jsonb_build_object('week', r.k, 'active', r.active) order by r.k), '[]'::jsonb) from ret r where r.cohort = s.cohort)
  ) order by s.cohort), '[]'::jsonb)
  from stages s;
$$;

revoke all on function public.admin_user_signals() from public, anon, authenticated;
revoke all on function public.admin_cohorts(integer) from public, anon, authenticated;
grant execute on function public.admin_user_signals() to service_role;
grant execute on function public.admin_cohorts(integer) to service_role;
