import type { SupabaseClient } from '@supabase/supabase-js';
import { getValidToken } from './linkedinTokenRefresh';
import { checkPostMilestone } from './notifications';
import { PLACEHOLDER_RE } from './placeholder';

/**
 * Text post publishing, shared by the manual route (/api/linkedin/publish) and
 * the scheduler. A post is CLAIMED (schedule_status = 'publishing') before
 * LinkedIn is called, so two overlapping requests cannot publish it twice.
 *
 * If we cannot tell whether LinkedIn accepted a post (network drop, 5xx), it is
 * marked failed and never retried automatically. A person has to check LinkedIn
 * first.
 */

const DAILY_LIMIT = 5;

export const UNKNOWN_OUTCOME_MESSAGE =
  'We could not confirm whether LinkedIn received this post. Check your LinkedIn profile before trying again.';

export type PublishResult =
  | { ok: true; linkedinPostUrn: string | null; recentWarning: boolean }
  | { ok: false; status: number; error: string; skipped?: boolean };

export async function logPublish(
  supabase: SupabaseClient,
  userId: string,
  postId: string | null,
  success: boolean,
  errorMessage: string | null,
  action: string = 'publish_linkedin',
) {
  await supabase.from('publish_log').insert({
    user_id: userId,
    post_id: postId,
    action,
    success,
    error_message: errorMessage,
  });
}

export async function publishTextPost(
  supabase: SupabaseClient,
  userId: string,
  postId: string,
  options: { scheduled?: boolean } = {},
): Promise<PublishResult> {
  const { data: current } = await supabase
    .from('posts')
    .select('status, schedule_status, content')
    .eq('id', postId)
    .eq('user_id', userId)
    .maybeSingle();

  if (!current) return { ok: false, status: 404, error: 'Post not found' };
  // A draft that still has an [ADD: ...] note must never reach LinkedIn.
  if (PLACEHOLDER_RE.test(String(current.content || ''))) {
    if (options.scheduled) {
      await supabase.from('posts').update({ schedule_status: 'needs_approval' })
        .eq('id', postId).eq('user_id', userId).eq('schedule_status', 'scheduled');
      return { ok: false, status: 400, error: 'Draft still has an [ADD: ...] note.', skipped: true };
    }
    return { ok: false, status: 400, error: 'Replace each [ADD: ...] note with your own detail before publishing.' };
  }
  if (current.status === 'published') {
    return { ok: false, status: 400, error: 'This post has already been published to LinkedIn', skipped: true };
  }
  const previous: string | null = current.schedule_status ?? null;
  const busy: PublishResult = { ok: false, status: 409, error: 'This post is already being published.', skipped: true };
  if (previous === 'publishing') return busy;
  if (options.scheduled && previous !== 'scheduled') return busy;

  // The claim only succeeds if nobody changed the post since we read it.
  let claim = supabase
    .from('posts')
    .update({ schedule_status: 'publishing', publishing_started_at: new Date().toISOString() })
    .eq('id', postId)
    .eq('user_id', userId);
  claim = previous === null ? claim.is('schedule_status', null) : claim.eq('schedule_status', previous);
  // A post moved to a later time after the scheduler picked it up must wait.
  if (options.scheduled) claim = claim.lte('scheduled_for', new Date().toISOString());

  const { data: post, error: claimError } = await claim.select('content').maybeSingle();
  if (claimError) {
    console.error('Publish claim failed:', claimError);
    return { ok: false, status: 500, error: 'Could not start publishing. Please try again.' };
  }
  if (!post) return busy;

  // A manual attempt that definitely did not post goes back to how it was.
  // A scheduled one is marked failed so the timer does not keep retrying it.
  const fail = async (status: number, error: string, outcomeUnknown = false): Promise<PublishResult> => {
    const next = options.scheduled || outcomeUnknown ? 'failed' : previous;
    await supabase
      .from('posts')
      .update({ schedule_status: next, publishing_started_at: null })
      .eq('id', postId);
    await logPublish(supabase, userId, postId, false, `${status}: ${error}`);
    return { ok: false, status, error };
  };

  let linkedInCalled = false;
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: todayPosts } = await supabase
      .from('posts')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'published')
      .gte('published_at', since);

    if (todayPosts && todayPosts.length >= DAILY_LIMIT) {
      return await fail(429, `Daily LinkedIn posting limit reached (${DAILY_LIMIT}/day). Try again tomorrow.`);
    }

    const { data: recentPublish } = await supabase
      .from('posts')
      .select('published_at')
      .eq('user_id', userId)
      .eq('status', 'published')
      .order('published_at', { ascending: false })
      .limit(1);

    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    const recentWarning = !!recentPublish?.length && new Date(recentPublish[0].published_at).getTime() > twoHoursAgo;

    const tokenResult = await getValidToken(supabase, userId);
    if ('error' in tokenResult) return await fail(401, tokenResult.error as string);
    const { token, memberId } = tokenResult;

    linkedInCalled = true;
    const publishRes = await fetch('https://api.linkedin.com/v2/ugcPosts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify({
        author: `urn:li:person:${memberId}`,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': {
            shareCommentary: { text: post.content },
            shareMediaCategory: 'NONE',
          },
        },
        visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
      }),
    });

    if (!publishRes.ok) {
      if (publishRes.status >= 500) return await fail(502, UNKNOWN_OUTCOME_MESSAGE, true);

      let errorMsg = 'Failed to publish to LinkedIn';
      try {
        const parsed = JSON.parse(await publishRes.text());
        errorMsg = parsed.message || parsed.error || errorMsg;
      } catch {}
      if (publishRes.status === 401 || publishRes.status === 403) {
        errorMsg = 'LinkedIn token is invalid or expired. Please reconnect your account.';
      } else if (publishRes.status === 429) {
        errorMsg = 'LinkedIn rate limit exceeded. Please wait and try again later.';
      }
      return await fail(publishRes.status, errorMsg);
    }

    const publishData: any = await publishRes.json().catch(() => ({}));
    const linkedinPostUrn = publishData.id || publishRes.headers.get('x-restli-id') || null;

    // The post is live now. If this save fails, the row stays 'publishing' and
    // the scheduler later marks it for a manual check. It is never reposted.
    const { error: saveError } = await supabase
      .from('posts')
      .update({
        status: 'published',
        schedule_status: 'published',
        publishing_started_at: null,
        published_at: new Date().toISOString(),
        linkedin_post_urn: linkedinPostUrn,
      })
      .eq('id', postId);
    if (saveError) console.error('Post published but not saved:', postId, saveError);

    await logPublish(supabase, userId, postId, true, null);
    await checkPostMilestone(supabase, userId);

    return { ok: true, linkedinPostUrn, recentWarning };
  } catch (e: any) {
    console.error('Publish error:', e);
    return await fail(
      500,
      linkedInCalled ? UNKNOWN_OUTCOME_MESSAGE : (e.message || 'Failed to publish'),
      linkedInCalled,
    );
  }
}
