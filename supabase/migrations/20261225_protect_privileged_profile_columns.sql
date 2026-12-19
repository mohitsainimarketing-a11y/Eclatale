-- SECURITY FIX. The earlier protect_access_role trigger never worked (it was security definer, so it always saw the owner).
-- Before this fix, a signed in person could change their own plan, trial, Stripe ids and weekly post
-- counter with their browser key, and a person with no profile row yet could INSERT themselves in as an admin.
-- Server (service role) and database owner writes are unchanged. Browser writes to these columns are blocked.
create or replace function public.protect_privileged_profile_columns()
-- Deliberately NOT security definer: inside a definer function current_user is the owner, which made the old check always pass.
returns trigger language plpgsql set search_path = public as $$
declare privileged boolean := coalesce((select auth.role()), '') = 'service_role' or current_user in ('postgres', 'supabase_admin');
begin
  if privileged then return new; end if;

  if tg_op = 'INSERT' then
    -- a person creating their own row can only ever start with the safe defaults
    new.access_role := 'user';
    new.suspended_at := null; new.suspended_reason := null; new.deleted_at := null; new.deleted_by := null;
    new.subscription_tier := 'free'; new.subscription_status := 'free';
    new.subscription_started_at := null; new.subscription_cancels_at := null; new.cancel_at_period_end := false;
    new.current_period_end := null; new.trial_ends_at := null; new.first_charge_at := null;
    new.stripe_customer_id := null; new.stripe_subscription_id := null; new.cancellation_reason := null;
    new.posts_this_week := 0; new.week_reset_at := now();
    return new;
  end if;

  if new.access_role is distinct from old.access_role
     or new.suspended_at is distinct from old.suspended_at or new.suspended_reason is distinct from old.suspended_reason
     or new.deleted_at is distinct from old.deleted_at or new.deleted_by is distinct from old.deleted_by
     or new.subscription_tier is distinct from old.subscription_tier or new.subscription_status is distinct from old.subscription_status
     or new.subscription_started_at is distinct from old.subscription_started_at or new.subscription_cancels_at is distinct from old.subscription_cancels_at
     or new.cancel_at_period_end is distinct from old.cancel_at_period_end or new.current_period_end is distinct from old.current_period_end
     or new.trial_ends_at is distinct from old.trial_ends_at or new.first_charge_at is distinct from old.first_charge_at
     or new.stripe_customer_id is distinct from old.stripe_customer_id or new.stripe_subscription_id is distinct from old.stripe_subscription_id
     or new.cancellation_reason is distinct from old.cancellation_reason
     or new.posts_this_week is distinct from old.posts_this_week or new.week_reset_at is distinct from old.week_reset_at then
    raise exception 'plan, billing, usage and account status can only be changed by the server';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_access_role on public.profiles;
drop trigger if exists trg_protect_privileged_profile_columns on public.profiles;
create trigger trg_protect_privileged_profile_columns before insert or update on public.profiles
  for each row execute function public.protect_privileged_profile_columns();
