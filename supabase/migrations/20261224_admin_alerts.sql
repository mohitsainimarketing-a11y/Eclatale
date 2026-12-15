-- Eclatale Admin, Phase 3 slice 2: alerts. NOT applied yet. Server only.
create table if not exists public.admin_alerts (
  id              uuid primary key default gen_random_uuid(),
  key             text not null check (char_length(key) between 1 and 100),
  severity        text not null check (severity in ('warning', 'critical')),
  title           text not null,
  detail          text not null default '',
  opened_at       timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  resolved_at     timestamptz,
  notified_at     timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by uuid
);
alter table public.admin_alerts enable row level security;
-- one open alert per rule, so a problem that stays broken never piles up duplicates
create unique index if not exists admin_alerts_one_open_per_key on public.admin_alerts (key) where resolved_at is null;
create index if not exists admin_alerts_recent_idx on public.admin_alerts (opened_at desc);
revoke all on public.admin_alerts from anon, authenticated;

-- Hourly check (apply this part only after the backend route is deployed).
select cron.schedule('eclatale-alerts-check', '45 * * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/alerts-check',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$job$);
