-- Eclatale Admin, Phase 1 slice 3: system health and the 30 day purge schedule.
-- NOT applied yet.
-- These helpers read and control only our own scheduled jobs (names starting "eclatale-").
-- Only the service role can run them; the browser keys cannot.

create or replace function public.admin_cron_status()
returns table(jobname text, schedule text, active boolean, last_start timestamptz, last_status text, last_duration_ms bigint, last_message text)
language sql security definer set search_path = public, cron as $$
  select j.jobname::text, j.schedule::text, j.active, d.start_time, d.status::text,
         (extract(epoch from (d.end_time - d.start_time)) * 1000)::bigint, left(d.return_message, 200)
  from cron.job j
  left join lateral (select * from cron.job_run_details r where r.jobid = j.jobid order by r.start_time desc limit 1) d on true
  where j.jobname like 'eclatale-%'
  order by j.jobname;
$$;

create or replace function public.admin_cron_set_active(p_name text, p_active boolean)
returns void language plpgsql security definer set search_path = public, cron as $$
declare v_id bigint;
begin
  select jobid into v_id from cron.job where jobname = p_name and jobname like 'eclatale-%';
  if v_id is null then raise exception 'No such job'; end if;
  perform cron.alter_job(v_id, active := p_active);
end;
$$;

create or replace function public.admin_cron_run(p_name text)
returns void language plpgsql security definer set search_path = public, cron as $$
declare v_cmd text;
begin
  select command into v_cmd from cron.job where jobname = p_name and jobname like 'eclatale-%';
  if v_cmd is null then raise exception 'No such job'; end if;
  execute v_cmd;
end;
$$;

create or replace function public.admin_http_summary()
returns table(status_code integer, total bigint)
language sql security definer set search_path = public, net as $$
  select r.status_code, count(*) from net._http_response r where r.created > now() - interval '24 hours' group by 1 order by 1;
$$;

revoke all on function public.admin_cron_status() from public, anon, authenticated;
revoke all on function public.admin_cron_set_active(text, boolean) from public, anon, authenticated;
revoke all on function public.admin_cron_run(text) from public, anon, authenticated;
revoke all on function public.admin_http_summary() from public, anon, authenticated;
grant execute on function public.admin_cron_status() to service_role;
grant execute on function public.admin_cron_set_active(text, boolean) to service_role;
grant execute on function public.admin_cron_run(text) to service_role;
grant execute on function public.admin_http_summary() to service_role;

-- Daily purge of accounts deleted more than 30 days ago.
select cron.schedule('eclatale-purge-deleted', '15 9 * * *', $job$
  select net.http_post(
    url := 'https://api.eclatale.com/api/admin/purge-deleted',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'eclatale_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$job$);
