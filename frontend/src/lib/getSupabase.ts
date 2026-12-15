import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Loads the shared Supabase client on first use. Marketing pages (home,
 * pricing, tools, blog) only need it when someone signs up or checks out, so
 * importing it lazily keeps the ~150 KB client out of their first load.
 * App pages that import '../lib/supabaseClient' directly get the same instance.
 */
let client: Promise<SupabaseClient> | null = null;
export function getSupabase(): Promise<SupabaseClient> {
  if (!client) client = import('./supabaseClient').then(m => m.supabase);
  return client;
}
