-- Eclatale Admin, Phase 1 slice 1: user directory view for the admin Users screen.
-- NOT applied yet. Read only view, server (service role) access only.

create index if not exists posts_user_status_idx on public.posts (user_id, status);
create index if not exists posts_scheduled_idx   on public.posts (scheduled_for) where schedule_status is not null;
create index if not exists publish_log_created_idx on public.publish_log (created_at desc);
create index if not exists publish_log_user_idx    on public.publish_log (user_id, created_at desc);

create or replace view public.admin_user_directory as
select
  p.id,
  u.email,
  p.first_name,
  p.last_name,
  p.company_name,
  p.created_at,
  p.last_active_at,
  u.last_sign_in_at,
  p.subscription_tier,
  p.subscription_status,
  p.trial_ends_at,
  p.access_role,
  p.welcome_email_sent,
  (lc.user_id is not null) as linkedin_connected,
  lc.token_expires_at      as linkedin_token_expires_at,
  coalesce(pc.total, 0)     as posts_total,
  coalesce(pc.published, 0) as posts_published,
  coalesce(tg.tags, '{}'::text[]) as tags
from public.profiles p
join auth.users u on u.id = p.id
left join (select distinct on (user_id) user_id, token_expires_at from public.linkedin_connections order by user_id, updated_at desc nulls last) lc
  on lc.user_id = p.id
left join (select user_id, count(*) as total, count(*) filter (where status = 'published') as published from public.posts group by user_id) pc
  on pc.user_id = p.id
left join (select user_id, array_agg(tag order by tag) as tags from public.user_tags group by user_id) tg
  on tg.user_id = p.id;

-- Never readable by the browser keys. The admin API reads it with the service role.
revoke all on public.admin_user_directory from anon, authenticated;
