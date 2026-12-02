-- Reliable scheduled publishing. Apply BEFORE deploying the matching backend.

-- Lets the publisher claim a post, and lets a post wait for approval.
alter table public.posts add column if not exists publishing_started_at timestamptz;

alter table public.posts drop constraint if exists posts_schedule_status_check;
alter table public.posts add constraint posts_schedule_status_check
  check (schedule_status = any (array[
    'needs_approval', 'scheduled', 'publishing', 'published', 'failed', 'cancelled'
  ]));

-- Changing the text of an approved post removes the approval. Scheduling it
-- again approves the new text. Runs in the database so it also covers edits
-- saved straight from the browser.
create or replace function public.reset_approval_on_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.schedule_status = 'scheduled'
     and new.schedule_status = 'scheduled'
     and new.content is distinct from old.content then
    new.schedule_status := 'needs_approval';
  end if;
  return new;
end;
$$;

drop trigger if exists posts_reset_approval_on_edit on public.posts;
create trigger posts_reset_approval_on_edit
  before update on public.posts
  for each row execute function public.reset_approval_on_edit();
