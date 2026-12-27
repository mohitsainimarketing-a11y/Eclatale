// Pure billing rules, kept out of api/billing.ts so they can be tested without Stripe.

/** Stripe moved current_period_end from the subscription onto its items in newer API versions. Accept both shapes. */
export function periodEndIso(sub: any): string | null {
  const secs = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end;
  if (typeof secs !== 'number' || !Number.isFinite(secs) || secs <= 0) return null;
  return new Date(secs * 1000).toISOString();
}

export type RefundEligibility = 'auto' | 'review' | 'declined';

export function refundEligibility(firstChargeAt: string | null, now = Date.now()): RefundEligibility {
  if (!firstChargeAt) return 'declined';
  const days = (now - new Date(firstChargeAt).getTime()) / 86_400_000;
  if (days <= 7) return 'auto';
  if (days <= 30) return 'review';
  return 'declined';
}

/** A person with a live subscription must go to the portal, not start a second one. */
export function hasLiveSubscription(profile: { stripe_subscription_id?: string | null; subscription_status?: string | null; subscription_tier?: string | null } | null | undefined): boolean {
  if (!profile?.stripe_subscription_id) return false;
  return ['active', 'trialing', 'past_due', 'unpaid'].includes(String(profile.subscription_status || ''));
}

/** The newest paid, not yet refunded charge on a customer's list, or null. Works on every Stripe API version. */
export function refundableCharge(charges: any[]): any | null {
  return charges.find(c => c && c.paid && !c.refunded && (c.amount_captured ?? c.amount) > (c.amount_refunded || 0)) || null;
}

/** True when a refund request for this person already exists, so a repeat must not create another or refund twice. */
export function existingRefund(rows: { status: string; created_at?: string }[], now = Date.now()): { status: string } | null {
  const recent = rows.filter(r => ['pending', 'completed'].includes(r.status) && (!r.created_at || now - new Date(r.created_at).getTime() < 45 * 86_400_000));
  return recent[0] || null;
}
