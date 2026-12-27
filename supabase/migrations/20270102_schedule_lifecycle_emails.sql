-- Daily lifecycle emails (trial ending). NOT applied on purpose: apply after the backend with the route is deployed.
-- The job does nothing until BRIEF_MAILING_ADDRESS is set, so it is safe to schedule early. 15:00 UTC.
select cron.schedule('eclatale-lifecycle-emails', '0 15 * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/lifecycle-emails',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$job$);
