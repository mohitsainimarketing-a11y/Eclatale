import type { SupabaseClient } from '@supabase/supabase-js';
import { lifecycleEmailsEnabled } from './emailPolicy';
import { sendTrialEnding } from './emailService';

const HOUR = 3_600_000;
export const TRIAL_NOTICE_HOURS = 72;

type TrialSender = (userId: string, email: string, firstName: string, endDate: string, key: string) => Promise<{ sent: boolean; reason?: string }>;

/** "Friday, Dec 30" in UTC, so the email and the server agree on the day. */
export const formatEndDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * Daily job: tells people their trial ends within 3 days. Does nothing until a mailing address is set. Each
 * subscription is told once, because the send is keyed on the subscription id and a repeat is skipped.
 */
export async function runLifecycleEmails(supabase: SupabaseClient, now = new Date(), sender: TrialSender = sendTrialEnding, enabled: () => boolean = lifecycleEmailsEnabled) {
  if (!enabled()) return { enabled: false, considered: 0, sent: 0, skipped: 0, failed: 0 };
  const { data } = await supabase.from('profiles')
    .select('id, first_name, trial_ends_at, stripe_subscription_id')
    .eq('subscription_status', 'trialing').is('deleted_at', null).is('suspended_at', null)
    .gt('trial_ends_at', now.toISOString()).lte('trial_ends_at', new Date(now.getTime() + TRIAL_NOTICE_HOURS * HOUR).toISOString())
    .limit(500);
  let sent = 0, skipped = 0, failed = 0;
  for (const p of (data || []) as any[]) {
    try {
      const { data: au } = await supabase.auth.admin.getUserById(p.id);
      const email = au?.user?.email;
      if (!email) { skipped++; continue; }
      const r = await sender(p.id, email, p.first_name || 'there', formatEndDate(p.trial_ends_at), `trial:${p.stripe_subscription_id || p.id}`);
      r.sent ? sent++ : skipped++;
    } catch { failed++; }
  }
  return { enabled: true, considered: (data || []).length, sent, skipped, failed };
}
