-- Eclatale Admin, Phase 1 slice 5: cookieless traffic, trend series.
-- NOT applied yet.
-- site_visits holds no IP address and no cookie id. A visitor is a daily rotating hash, so one person
-- cannot be followed from one day to the next. Rows older than 400 days are deleted by the daily purge job.

create table if not exists public.site_visits (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  path          text not null check (length(path) <= 200),
  referrer_host text check (length(referrer_host) <= 100),
  utm_source    text check (length(utm_source) <= 80),
  utm_medium    text check (length(utm_medium) <= 80),
  utm_campaign  text check (length(utm_campaign) <= 80),
  device        text check (device in ('mobile', 'tablet', 'desktop')),
  visitor_hash  text not null
);
alter table public.site_visits enable row level security; -- no policies: server only
create index if not exists site_visits_created_idx on public.site_visits (created_at desc);
create index if not exists site_visits_path_idx    on public.site_visits (path, created_at desc);

create or replace function public.admin_traffic(p_days integer)
returns jsonb language sql security definer set search_path = public as $$
  with v as (select * from public.site_visits where created_at >= now() - make_interval(days => least(greatest(p_days, 1), 365)))
  select jsonb_build_object(
    'pageViews', (select count(*) from v),
    'visitors',  (select coalesce(sum(n), 0) from (select count(distinct visitor_hash) n from v group by created_at::date) d),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'views', views, 'visitors', visitors) order by day), '[]'::jsonb)
              from (select created_at::date as day, count(*) views, count(distinct visitor_hash) visitors from v group by 1) x),
    'topPages', (select coalesce(jsonb_agg(jsonb_build_object('path', path, 'views', views, 'visitors', visitors) order by views desc), '[]'::jsonb)
              from (select path, count(*) views, count(distinct visitor_hash) visitors from v group by path order by count(*) desc limit 15) x),
    'referrers', (select coalesce(jsonb_agg(jsonb_build_object('host', referrer_host, 'views', views) order by views desc), '[]'::jsonb)
              from (select referrer_host, count(*) views from v where referrer_host is not null group by 1 order by count(*) desc limit 15) x),
    'campaigns', (select coalesce(jsonb_agg(jsonb_build_object('source', utm_source, 'medium', utm_medium, 'campaign', utm_campaign, 'views', views) order by views desc), '[]'::jsonb)
              from (select utm_source, utm_medium, utm_campaign, count(*) views from v where utm_campaign is not null or utm_source is not null group by 1, 2, 3 order by count(*) desc limit 15) x),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('device', device, 'views', views) order by views desc), '[]'::jsonb)
              from (select coalesce(device, 'unknown') as device, count(*) views from v group by 1) x)
  );
$$;

create or replace function public.admin_daily_series(p_days integer)
returns jsonb language sql security definer set search_path = public as $$
  with d as (select generate_series(current_date - (least(greatest(p_days, 1), 365) - 1), current_date, interval '1 day')::date as day)
  select coalesce(jsonb_agg(jsonb_build_object(
    'day', d.day,
    'signups',   (select count(*) from public.profiles p where p.created_at::date = d.day),
    'published', (select count(*) from public.posts po where po.status = 'published' and po.published_at::date = d.day),
    'emailsSent',   (select count(*) from public.email_log e where e.status = 'sent' and e.sent_at::date = d.day),
    'emailsFailed', (select count(*) from public.email_log e where e.status = 'failed' and e.sent_at::date = d.day),
    'views', (select count(*) from public.site_visits s where s.created_at::date = d.day)
  ) order by d.day), '[]'::jsonb) from d;
$$;

revoke all on function public.admin_traffic(integer) from public, anon, authenticated;
revoke all on function public.admin_daily_series(integer) from public, anon, authenticated;
grant execute on function public.admin_traffic(integer) to service_role;
grant execute on function public.admin_daily_series(integer) to service_role;
