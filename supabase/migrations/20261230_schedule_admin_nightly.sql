-- Nightly admin job: health snapshots, segment counts, weekly cohorts, AI quality, edit measurement.
-- NOT applied on purpose. Apply it only after the backend with the /api/admin/nightly route is deployed,
-- otherwise the job would call a route that does not exist yet.
-- 03:10 UTC, after the app is quiet. Safe to run more than once a day, every step is idempotent.
select cron.schedule('eclatale-admin-nightly', '10 3 * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/nightly',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$job$);
