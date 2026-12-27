import type { SupabaseClient } from '@supabase/supabase-js';

export interface OnboardingFacts { hasName: boolean; hasVoice: boolean; hasDraft: boolean; liConnected: boolean; hasPublished: boolean }
export interface OnboardingStep { key: string; label: string; hint: string; href: string; done: boolean }

/** The five steps to a first published post, in the order a new person should do them. Pure, so it can be tested. */
export function buildSteps(f: OnboardingFacts): OnboardingStep[] {
  return [
    { key: 'profile', label: 'Tell us about you', hint: 'Your name and what you do shape every draft.', href: '/onboarding', done: f.hasName },
    { key: 'voice', label: 'Set up your voice', hint: 'Brand Brain teaches the AI to sound like you, not like a template.', href: '/brand-brain', done: f.hasVoice },
    { key: 'draft', label: 'Create your first post', hint: 'Pick a starting point and let the editor do the heavy lifting.', href: '/create', done: f.hasDraft },
    { key: 'connect', label: 'Connect LinkedIn', hint: 'One click, so posts can go out on your schedule.', href: '/settings', done: f.liConnected },
    { key: 'publish', label: 'Publish your first post', hint: 'This is the moment your brand score starts to count.', href: '/create', done: f.hasPublished },
  ];
}

export function summarize(f: OnboardingFacts) {
  const steps = buildSteps(f);
  const doneCount = steps.filter(s => s.done).length;
  const next = steps.find(s => !s.done) || null;
  return { steps, doneCount, total: steps.length, complete: doneCount === steps.length, next: next ? next.key : null };
}

const count = async (q: PromiseLike<{ count: number | null }>) => ((await q).count || 0) > 0;

/** Reads the facts for one signed in person. Only published posts count as published, never drafts. */
export async function onboardingStatus(supabase: SupabaseClient, userId: string) {
  const [prof, voice, draft, li, pub] = await Promise.all([
    supabase.from('profiles').select('first_name').eq('id', userId).maybeSingle(),
    count(supabase.from('persona_profiles').select('user_id', { count: 'exact', head: true }).eq('user_id', userId) as any),
    count(supabase.from('posts').select('id', { count: 'exact', head: true }).eq('user_id', userId) as any),
    count(supabase.from('linkedin_connections').select('user_id', { count: 'exact', head: true }).eq('user_id', userId) as any),
    count(supabase.from('posts').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'published') as any),
  ]);
  const name = String((prof.data as any)?.first_name || '').trim();
  return summarize({ hasName: name.length > 0, hasVoice: voice, hasDraft: draft, liConnected: li, hasPublished: pub });
}
