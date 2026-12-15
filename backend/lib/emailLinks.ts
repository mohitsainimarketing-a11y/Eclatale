import { createHash, randomBytes } from 'crypto';
import { SupabaseClient } from '@supabase/supabase-js';

/**
 * Single-use action links for emails. Each link carries a random 256-bit token.
 * Only its SHA-256 hash is stored, so a database leak cannot be replayed as
 * links. A token is bound to one user, one action and its parameters, and
 * expires after 14 days. None of these actions can publish anything.
 */
export const API_BASE = process.env.PUBLIC_API_URL || 'https://api.eclatale.com';

export type EmailAction =
  | 'post_take' | 'contrarian' | 'stat_post' | 'fill_day'
  | 'skip_week' | 'fewer_stories' | 'change_topics' | 'tone_draft' | 'hook_post';

export const DRAFT_ACTIONS = new Set<EmailAction>(['post_take', 'contrarian', 'stat_post', 'tone_draft', 'hook_post']);
export const PREFERENCE_ACTIONS = new Set<EmailAction>(['skip_week', 'fewer_stories', 'change_topics']);

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface LinkSpec { action: EmailAction; params?: Record<string, string>; section: string; }

/** Creates every link for one email in a single insert. Returns URLs in the same order. */
export async function createActionLinks(
  supabase: SupabaseClient, userId: string, sendId: string | null, specs: LinkSpec[], ttlDays = 14,
): Promise<string[]> {
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
  const tokens = specs.map(() => randomBytes(32).toString('base64url'));
  const rows = specs.map((s, i) => ({
    token_hash: hashToken(tokens[i]), user_id: userId, send_id: sendId,
    action: s.action, params: s.params || {}, section: s.section, expires_at: expiresAt,
  }));
  const { error } = await supabase.from('email_action_tokens').insert(rows);
  if (error) throw new Error(`Could not create email links: ${error.message}`);
  return tokens.map(t => `${API_BASE}/api/e/a?t=${t}`);
}

export interface ActionToken {
  id: string; user_id: string; send_id: string | null; action: EmailAction;
  params: Record<string, string>; section: string | null;
  expires_at: string; used_at: string | null; result: any;
}

export async function lookupToken(supabase: SupabaseClient, token: string): Promise<ActionToken | null> {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const { data } = await supabase.from('email_action_tokens').select('*').eq('token_hash', hashToken(token)).maybeSingle();
  if (!data) return null;
  if (new Date(data.expires_at).getTime() < Date.now()) return null;
  return data as ActionToken;
}

/**
 * Marks a token used. Returns false if another request used it first, so two
 * quick taps cannot run the same action twice.
 */
export async function claimToken(supabase: SupabaseClient, id: string): Promise<boolean> {
  const { data } = await supabase.from('email_action_tokens')
    .update({ used_at: new Date().toISOString() }).eq('id', id).is('used_at', null).select('id');
  return !!(data && data.length);
}

export async function saveTokenResult(supabase: SupabaseClient, id: string, result: unknown) {
  await supabase.from('email_action_tokens').update({ result }).eq('id', id);
}

export async function logEmailEvent(
  supabase: SupabaseClient, sendId: string | null, userId: string,
  event: 'open' | 'click' | 'draft_created' | 'post_published', section?: string | null, meta: Record<string, unknown> = {},
) {
  if (!sendId) return;
  await supabase.from('email_events').insert({ send_id: sendId, user_id: userId, event, section: section || null, meta });
}
