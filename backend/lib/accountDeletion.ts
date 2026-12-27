import type { SupabaseClient } from '@supabase/supabase-js';
import { applySoftDelete, loadTarget, cancelStripeSubscription } from './adminUserActions';
import { sendRawEmail } from './emailService';

const RETENTION_DAYS = 30;
const reject = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The note sent after a deletion, to the address on the account. Also the person's warning if someone else did it. */
export function deletionEmail(firstName: string | null, restoreBy: string) {
  const name = firstName || 'there';
  return {
    subject: 'Your Eclatale account has been deleted',
    text: `Hi ${name},\n\nWe deleted your Eclatale account, as requested. Your subscription was cancelled and sign in is now turned off. Posts you already published on LinkedIn stay on LinkedIn.\n\nWe keep your data for ${RETENTION_DAYS} days in case you change your mind. If you did this by mistake, or did not do it at all, reply to this email before ${restoreBy} and we will restore your account. After that your data is permanently removed.\n\nThe Eclatale team`,
  };
}

/**
 * A signed in person deletes their own account. The same soft delete the admin tool uses: cancel billing first,
 * disconnect LinkedIn, cancel scheduled posts, block sign in, keep the data for 30 days, then the purge job removes it.
 * The record is written first, so if it cannot be saved nothing is deleted. No email address goes in the record.
 */
export async function deleteOwnAccount(
  supabase: SupabaseClient, userId: string, confirmEmail: unknown,
  deps: { cancelSub?: (id: string) => Promise<void>; mailer?: typeof sendRawEmail; now?: Date } = {},
) {
  const t = await loadTarget(supabase, userId);
  if (t.deleted_at) throw reject(409, 'This account is already deleted');
  if (t.access_role !== 'user') throw reject(409, 'Team accounts cannot be deleted here. Please contact us.');
  if (!t.email || String(confirmEmail || '').trim().toLowerCase() !== t.email.toLowerCase()) throw reject(400, 'The email you typed does not match your account');

  const record = (action: string, details: Record<string, unknown> = {}) =>
    supabase.from('admin_audit_log').insert({ admin_id: userId, action, target_type: 'user', target_id: userId, details });
  const first = await record('user.delete.self', { mode: 'soft', hardDeleteAfterDays: RETENTION_DAYS, hadSubscription: !!t.stripe_subscription_id });
  if (first.error) throw new Error('Could not record the request, nothing was deleted');

  await applySoftDelete(supabase, t, userId, deps.cancelSub || cancelStripeSubscription);
  await record('user.delete.self.completed');

  const restoreBy = new Date((deps.now || new Date()).getTime() + RETENTION_DAYS * 86_400_000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  try { const m = deletionEmail(t.first_name, restoreBy); await (deps.mailer || sendRawEmail)({ to: t.email, subject: m.subject, text: m.text }); } catch { /* the email is a courtesy, never undo a deletion for it */ }
  return { ok: true, restoreBy };
}
