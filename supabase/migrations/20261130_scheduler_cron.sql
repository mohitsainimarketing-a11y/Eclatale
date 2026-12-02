-- Free 5 minute publishing timer using Supabase pg_cron and pg_net.
-- Apply AFTER the backend is deployed.
--
-- First add a Vault secret named eclatale_cron_secret (Supabase dashboard,
-- Vault). Its value must match CRON_SECRET in the backend Vercel project.
-- Never put the value in this file. Until both match, calls are rejected
-- and nothing publishes.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Only calls the backend when there is work: a due post, or a stuck one.
-- Re-running this file replaces the job with the same name.
select cron.schedule(
  'eclatale-publish-due',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/schedule/publish-due',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (
    select 1 from public.posts
    where (schedule_status = 'scheduled' and scheduled_for <= now())
       or (schedule_status = 'publishing' and publishing_started_at < now() - interval '10 minutes')
  );
  $job$
);

-- To pause all publishing:  select cron.unschedule('eclatale-publish-due');
