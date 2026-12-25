-- Performance advisor fixes. Access rules do not change.
--
-- 1. RLS: auth.uid() is re-evaluated for every row. Wrapping it as
--    (select auth.uid()) lets Postgres evaluate it once per query.
--    ALTER POLICY keeps each policy's command, roles and name. A policy whose
--    WITH CHECK was empty still falls back to its USING clause, as before.
-- 2. Duplicate permissive SELECT policies: on three tables an ALL policy
--    already allows SELECT with the same condition, so the separate SELECT
--    policy is dropped. Who can read what is unchanged.
-- 3. Indexes on foreign key columns the advisor flagged (10 of them, checked 2026-12-25).

begin;

-- 1. RLS rewrites (32 policies; the other 3 flagged ones are dropped in step 2)
alter policy "Users can manage own conversations" on public.aria_conversations using ((select auth.uid()) = user_id);
alter policy "Users can view own disputes" on public.disputes using ((select auth.uid()) = user_id);
alter policy "Users can delete own assets" on public.generated_assets using ((select auth.uid()) = user_id);
alter policy "Users can insert own assets" on public.generated_assets with check ((select auth.uid()) = user_id);
alter policy "Users can view own assets" on public.generated_assets using ((select auth.uid()) = user_id);
alter policy "Users can view own image usage" on public.image_usage using ((select auth.uid()) = user_id);
alter policy "own intelligence cache modify" on public.intelligence_cache using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "users_own_leads" on public.leads using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "Users see own insights history" on public.linkedin_insights_history using ((select auth.uid()) = user_id);
alter policy "Users see own post metrics" on public.linkedin_post_metrics using ((select auth.uid()) = user_id);
alter policy "Users can update own notifications" on public.notifications using ((select auth.uid()) = user_id);
alter policy "Users can view own notifications" on public.notifications using ((select auth.uid()) = user_id);
alter policy "Users can insert own persona" on public.persona_profiles with check ((select auth.uid()) = user_id);
alter policy "Users can update own persona" on public.persona_profiles using ((select auth.uid()) = user_id);
alter policy "Users can view own persona" on public.persona_profiles using ((select auth.uid()) = user_id);
alter policy "Users can insert own signals" on public.persona_signals with check ((select auth.uid()) = user_id);
alter policy "Users can view own signals" on public.persona_signals using ((select auth.uid()) = user_id);
alter policy "own post_analytics modify" on public.post_analytics using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "Users manage their own snippets" on public.post_snippets using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "Users own versions" on public.post_versions using ((select auth.uid()) = user_id);
alter policy "Users can delete own posts" on public.posts using ((select auth.uid()) = user_id);
alter policy "Users can insert own posts" on public.posts with check ((select auth.uid()) = user_id);
alter policy "Users can update own posts" on public.posts using ((select auth.uid()) = user_id);
alter policy "Users can view own posts" on public.posts using ((select auth.uid()) = user_id);
alter policy "Users can insert own profile" on public.profiles with check ((select auth.uid()) = id);
alter policy "Users can update own profile" on public.profiles using ((select auth.uid()) = id);
alter policy "Users can view own profile" on public.profiles using ((select auth.uid()) = id);
alter policy "Users can view own publish log" on public.publish_log using ((select auth.uid()) = user_id);
alter policy "Users can view own push subscriptions" on public.push_subscriptions using ((select auth.uid()) = user_id);
alter policy "Users can view own refunds" on public.refunds using ((select auth.uid()) = user_id);
alter policy "own user_pattern_cache modify" on public.user_pattern_cache using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "Users manage their own schedule slots" on public.user_schedule_slots using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 2. Merge duplicate permissive SELECT policies (the ALL policy above covers SELECT)
drop policy "own intelligence cache select" on public.intelligence_cache;
drop policy "own post_analytics select" on public.post_analytics;
drop policy "own user_pattern_cache select" on public.user_pattern_cache;

-- 3. Foreign key indexes
create index if not exists disputes_user_id_idx on public.disputes (user_id);
create index if not exists notifications_user_id_idx on public.notifications (user_id);
create index if not exists post_versions_user_id_idx on public.post_versions (user_id);
create index if not exists publish_log_post_id_idx on public.publish_log (post_id);
create index if not exists push_subscriptions_user_id_idx on public.push_subscriptions (user_id);
create index if not exists refunds_user_id_idx on public.refunds (user_id);
create index if not exists contact_messages_user_id_idx on public.contact_messages (user_id);
create index if not exists data_requests_user_id_idx on public.data_requests (user_id);
create index if not exists draft_feedback_post_id_idx on public.draft_feedback (post_id);
create index if not exists newsletter_sends_subscriber_id_idx on public.newsletter_sends (subscriber_id);
-- Not added on purpose: posts(user_id) and publish_log(user_id) are already the leading column of
-- posts_user_status_idx and publish_log_user_idx.

commit;
