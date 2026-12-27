-- Webhook idempotency: each Stripe event id is claimed once before it is processed, so a duplicate delivery
-- is skipped and a failed run releases its claim so Stripe's retry can try again. Server only.
create table if not exists public.stripe_events (
  id text primary key,
  type text not null,
  received_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;
create index if not exists stripe_events_received_idx on public.stripe_events (received_at);
