-- Eclatale Admin, Phase 1 slice 4: inbox, data requests, newsletter consent and campaigns.
-- NOT applied yet. All new tables have RLS on and no policies: only the server (service role) can read them.

-- Inbox ------------------------------------------------------------------------------------------
create table if not exists public.contact_messages (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 120),
  email       text not null check (length(email) between 3 and 254),
  subject     text check (length(subject) <= 200),
  message     text not null check (length(message) between 1 and 5000),
  source      text not null default 'contact_form' check (source in ('contact_form', 'in_app')),
  user_id     uuid references auth.users(id) on delete set null,
  status      text not null default 'new' check (status in ('new', 'handled')),
  handled_by  uuid,
  handled_at  timestamptz,
  reply_text  text,
  replied_at  timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.contact_messages enable row level security;
create index if not exists contact_messages_status_idx on public.contact_messages (status, created_at desc);
create index if not exists contact_messages_email_idx  on public.contact_messages (lower(email));

create table if not exists public.saved_replies (
  id         bigint generated always as identity primary key,
  title      text not null check (length(title) between 1 and 80),
  body       text not null check (length(body) between 1 and 3000),
  created_at timestamptz not null default now()
);
alter table public.saved_replies enable row level security;
insert into public.saved_replies (title, body) values
  ('Thanks, looking into it', 'Hi, thanks for reaching out. I am looking into this now and will get back to you within 2 business days.'),
  ('Billing question', 'Hi, thanks for your message. I have checked your billing details and will confirm what I found shortly. If you would like a refund, our policy covers the first 30 days after your first charge.'),
  ('Data request received', 'Hi, we received your privacy request. We will complete it within 30 days and confirm by email when it is done.')
on conflict do nothing;

-- Data requests ----------------------------------------------------------------------------------
create table if not exists public.data_requests (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('export', 'delete')),
  email        text not null check (length(email) between 3 and 254),
  user_id      uuid references auth.users(id) on delete set null,
  status       text not null default 'open' check (status in ('open', 'in_progress', 'done', 'rejected')),
  note         text check (length(note) <= 2000),
  requested_at timestamptz not null default now(),
  due_at       timestamptz not null default (now() + interval '30 days'),
  completed_at timestamptz,
  handled_by   uuid
);
alter table public.data_requests enable row level security;
create index if not exists data_requests_status_due_idx on public.data_requests (status, due_at);

-- Newsletter consent and campaigns ---------------------------------------------------------------
-- Existing rows get no consent date: we cannot prove they agreed, so they are not sendable until they re-subscribe.
alter table public.newsletter_subscribers
  add column if not exists consent_at     timestamptz,
  add column if not exists consent_text   text,
  add column if not exists consent_source text,
  add column if not exists consent_ip     text,
  add column if not exists unsubscribe_token uuid not null default gen_random_uuid();
create unique index if not exists newsletter_unsub_token_idx on public.newsletter_subscribers (unsubscribe_token);

create table if not exists public.newsletter_campaigns (
  id            uuid primary key default gen_random_uuid(),
  subject       text not null check (length(subject) between 1 and 150),
  body          text not null check (length(body) between 1 and 20000),
  status        text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled')),
  scheduled_for timestamptz,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
alter table public.newsletter_campaigns enable row level security;
create index if not exists newsletter_campaigns_status_idx on public.newsletter_campaigns (status, scheduled_for);

create table if not exists public.newsletter_sends (
  id            bigint generated always as identity primary key,
  campaign_id   uuid not null references public.newsletter_campaigns(id) on delete cascade,
  subscriber_id uuid not null references public.newsletter_subscribers(id) on delete cascade,
  status        text not null check (status in ('sent', 'failed')),
  error         text,
  sent_at       timestamptz not null default now(),
  unique (campaign_id, subscriber_id)
);
alter table public.newsletter_sends enable row level security;
create index if not exists newsletter_sends_campaign_idx on public.newsletter_sends (campaign_id, status);

-- Send scheduled newsletters every 10 minutes (apply after the backend route is deployed).
select cron.schedule('eclatale-newsletter-send', '*/10 * * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/newsletter-process',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$job$);
