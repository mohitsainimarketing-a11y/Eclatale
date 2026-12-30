import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Where a signed-in person should land.
 * - No role or industry yet: onboarding (goals are optional there).
 * - Onboarded but has never written a post: straight to /create, the moment
 *   that matters most, instead of an empty dashboard.
 * - Everyone else: the dashboard.
 */
export async function homeRouteFor(supabase: SupabaseClient, userId: string): Promise<string> {
  try {
    const { data: profile } = await supabase.from('profiles').select('role, domain').eq('id', userId).single();
    if (!(profile?.role && profile?.domain)) return '/onboarding';
    const { count } = await supabase.from('posts').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    return count === 0 ? '/create' : '/dashboard';
  } catch {
    return '/dashboard';
  }
}
