-- Eclatale Admin, Phase 2 slice 1: AI cost ledger reporting, settings, budget alert.
-- NOT applied yet. (ai_usage itself was created in 20261214.)

alter table public.ai_usage add column if not exists priced boolean not null default true;

-- Small key/value store for admin controlled settings (daily AI budget and similar).
create table if not exists public.admin_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.admin_settings enable row level security; -- no policies: server only

create or replace function public.admin_ai_cost(p_days integer)
returns jsonb language sql security definer set search_path = public as $$
  with u as (select * from public.ai_usage where created_at >= now() - make_interval(days => least(greatest(p_days, 1), 365)))
  select jsonb_build_object(
    'totals', (select jsonb_build_object('cost', coalesce(sum(cost_usd), 0), 'calls', count(*), 'inputTokens', coalesce(sum(input_tokens), 0),
                 'outputTokens', coalesce(sum(output_tokens), 0), 'searches', coalesce(sum(searches), 0),
                 'avgLatencyMs', coalesce(round(avg(latency_ms)), 0), 'unpricedCalls', count(*) filter (where not priced)) from u),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'cost', cost, 'calls', calls) order by day), '[]'::jsonb)
              from (select created_at::date as day, sum(cost_usd) cost, count(*) calls from u group by 1) x),
    'byFeature', (select coalesce(jsonb_agg(jsonb_build_object('feature', feature, 'calls', calls, 'cost', cost, 'avgLatencyMs', lat) order by cost desc), '[]'::jsonb)
              from (select feature, count(*) calls, sum(cost_usd) cost, round(avg(latency_ms)) lat from u group by 1 order by sum(cost_usd) desc limit 25) x),
    'byModel', (select coalesce(jsonb_agg(jsonb_build_object('model', model, 'calls', calls, 'cost', cost, 'avgLatencyMs', lat, 'p95LatencyMs', p95, 'priced', priced) order by calls desc), '[]'::jsonb)
              from (select model, count(*) calls, sum(cost_usd) cost, round(avg(latency_ms)) lat,
                           round(percentile_cont(0.95) within group (order by latency_ms)::numeric) p95, bool_and(priced) priced
                    from u group by 1) x),
    'topUsers', (select coalesce(jsonb_agg(jsonb_build_object('userId', user_id, 'email', email, 'tier', tier, 'cost', cost, 'calls', calls) order by cost desc), '[]'::jsonb)
              from (select u.user_id, au.email, p.subscription_tier tier, sum(u.cost_usd) cost, count(*) calls
                    from u join public.profiles p on p.id = u.user_id join auth.users au on au.id = u.user_id
                    group by u.user_id, au.email, p.subscription_tier order by sum(u.cost_usd) desc limit 15) x)
  );
$$;
revoke all on function public.admin_ai_cost(integer) from public, anon, authenticated;
grant execute on function public.admin_ai_cost(integer) to service_role;

-- Hourly check of today's AI spend against the daily budget (apply after the backend route is deployed).
select cron.schedule('eclatale-ai-budget', '30 * * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/ai-budget-check',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$job$);
