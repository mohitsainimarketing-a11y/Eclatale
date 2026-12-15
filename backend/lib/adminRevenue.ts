import Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Revenue numbers computed from Stripe, the source of truth, with read-only calls.
 * Nothing here writes to Stripe. All money is returned in dollars (the account currency is reported alongside).
 */

const DAY = 86400;
const MAX_SUBS = 2000;

/** Price of one subscription item, normalised to dollars per month. */
export function monthlyOfItem(item: any): number {
  const price = item?.price || item?.plan;
  const unit = Number(price?.unit_amount ?? price?.amount ?? 0) / 100;
  const qty = Number(item?.quantity ?? 1);
  const rec = price?.recurring || { interval: price?.interval, interval_count: price?.interval_count };
  const n = Math.max(1, Number(rec?.interval_count || 1));
  const perMonth: Record<string, number> = { month: 1 / n, year: 1 / (12 * n), week: 52 / 12 / n, day: 365 / 12 / n };
  return unit * qty * (perMonth[rec?.interval as string] ?? 0);
}

/** Monthly value of a subscription after any live discount. */
export function monthlyOfSub(sub: any, nowSec: number): number {
  const gross = (sub?.items?.data || []).reduce((a: number, i: any) => a + monthlyOfItem(i), 0);
  let net = gross;
  const discounts: any[] = Array.isArray(sub?.discounts) ? sub.discounts.filter((d: any) => d && typeof d === 'object') : sub?.discount ? [sub.discount] : [];
  for (const d of discounts) {
    if (d.end && d.end < nowSec) continue;
    const c = d.coupon || {};
    if (c.percent_off) net = net * (1 - Number(c.percent_off) / 100);
    else if (c.amount_off) net = Math.max(0, net - normaliseOff(Number(c.amount_off) / 100, sub));
  }
  return Math.round(net * 100) / 100;
}
// A fixed amount off applies to each invoice, so convert it with the invoice's own interval.
function normaliseOff(amount: number, sub: any): number { const item = sub?.items?.data?.[0]; return item ? monthlyOfItem({ price: { ...(item.price || {}), unit_amount: amount * 100 }, quantity: 1 }) : amount; }

export interface RevenueReport {
  mode: 'live' | 'test' | 'unknown'; currency: string; asOf: string; truncated: boolean;
  mrr: number; arr: number; arpu: number | null;
  counts: { active: number; trialing: number; pastDue: number; canceled: number; scheduledToCancel: number };
  mrrAtRisk: { pastDue: number; scheduledToCancel: number };
  trialPipelineMrr: number;
  byInterval: { monthly: { subs: number; mrr: number }; annual: { subs: number; mrr: number }; other: { subs: number; mrr: number } };
  churn30: { paidCanceled: number; trialCanceled: number; ratePct: number | null; estLifetimeMonths: number | null; estLtv: number | null };
  trialConversion: { ended: number; converted: number; ratePct: number | null; trialingNow: number };
  newPaid30: number;
}

export function computeRevenue(subs: any[], nowSec: number): Omit<RevenueReport, 'mode' | 'currency' | 'asOf' | 'truncated'> {
  const billed = subs.filter(s => s.status === 'active' || s.status === 'past_due');
  const trialing = subs.filter(s => s.status === 'trialing');
  const canceled = subs.filter(s => s.status === 'canceled');
  const sum = (a: any[]) => Math.round(a.reduce((t, s) => t + monthlyOfSub(s, nowSec), 0) * 100) / 100;

  const mrr = sum(billed);
  const sched = billed.filter(s => s.cancel_at_period_end || s.cancel_at);
  const past = subs.filter(s => s.status === 'past_due');

  const kind = (s: any) => { const r = s.items?.data?.[0]?.price?.recurring; return r?.interval === 'month' && (r.interval_count || 1) === 1 ? 'monthly' : r?.interval === 'year' && (r.interval_count || 1) === 1 ? 'annual' : 'other'; };
  const byInterval = { monthly: { subs: 0, mrr: 0 }, annual: { subs: 0, mrr: 0 }, other: { subs: 0, mrr: 0 } } as RevenueReport['byInterval'];
  for (const s of billed) { const k = kind(s) as keyof RevenueReport['byInterval']; byInterval[k].subs++; byInterval[k].mrr = Math.round((byInterval[k].mrr + monthlyOfSub(s, nowSec)) * 100) / 100; }

  // Cancelled during the free trial is not churn of a paying customer.
  const wasTrial = (s: any) => !!s.trial_end && !!s.canceled_at && s.canceled_at <= s.trial_end + 3600;
  const recent = canceled.filter(s => s.canceled_at && s.canceled_at >= nowSec - 30 * DAY);
  const paidCanceled = recent.filter(s => !wasTrial(s)).length;
  const trialCanceled = recent.filter(wasTrial).length;
  const startBase = billed.length + paidCanceled; // paying at the start of the window, roughly
  const ratePct = startBase > 0 ? Math.round((paidCanceled / startBase) * 1000) / 10 : null;
  const arpu = billed.length ? Math.round((mrr / billed.length) * 100) / 100 : null;
  const estLifetimeMonths = ratePct && ratePct > 0 ? Math.round((100 / ratePct) * 10) / 10 : null;

  const endedTrials = subs.filter(s => s.trial_end && s.trial_end < nowSec);
  const converted = endedTrials.filter(s => s.status === 'active' || s.status === 'past_due' || (s.status === 'canceled' && !wasTrial(s)));
  const newPaid30 = subs.filter(s => (s.status === 'active' || s.status === 'past_due') && s.start_date >= nowSec - 30 * DAY).length;

  return {
    mrr, arr: Math.round(mrr * 12 * 100) / 100, arpu,
    counts: { active: subs.filter(s => s.status === 'active').length, trialing: trialing.length, pastDue: past.length, canceled: canceled.length, scheduledToCancel: sched.length },
    mrrAtRisk: { pastDue: sum(past), scheduledToCancel: sum(sched) },
    trialPipelineMrr: sum(trialing),
    byInterval,
    churn30: { paidCanceled, trialCanceled, ratePct, estLifetimeMonths, estLtv: arpu !== null && estLifetimeMonths ? Math.round(arpu * estLifetimeMonths * 100) / 100 : null },
    trialConversion: { ended: endedTrials.length, converted: converted.length, ratePct: endedTrials.length ? Math.round((converted.length / endedTrials.length) * 1000) / 10 : null, trialingNow: trialing.length },
    newPaid30,
  };
}

let cache: { at: number; value: any } | null = null;
export function resetRevenueCache() { cache = null; }

async function listSubs(stripe: Stripe): Promise<{ subs: any[]; truncated: boolean }> {
  const subs: any[] = []; let truncated = false;
  const params: any = { status: 'all', limit: 100, expand: ['data.discounts'] };
  const run = async (p: any) => { for await (const s of stripe.subscriptions.list(p)) { subs.push(s); if (subs.length >= MAX_SUBS) { truncated = true; break; } } };
  try { await run(params); } catch { subs.length = 0; truncated = false; delete params.expand; await run(params); }
  return { subs, truncated };
}

export async function revenueReport(stripe: Stripe, supabase: SupabaseClient, nowSec = Math.floor(Date.now() / 1000), force = false) {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.value;
  const key = process.env.STRIPE_SECRET_KEY || '';
  const mode: RevenueReport['mode'] = key.startsWith('sk_live') || key.startsWith('rk_live') ? 'live' : key.startsWith('sk_test') || key.startsWith('rk_test') ? 'test' : 'unknown';
  const { subs, truncated } = await listSubs(stripe);
  const core = computeRevenue(subs, nowSec);
  const currency = String(subs.find(s => s.currency)?.currency || 'usd').toUpperCase();

  let refunds = { count: 0, amount: 0 }; let disputes = { count: 0, amount: 0, open: 0 };
  try { for await (const r of stripe.refunds.list({ created: { gte: nowSec - 30 * DAY }, limit: 100 })) { refunds.count++; refunds.amount += (r.amount || 0) / 100; } } catch { /* leave zero */ }
  try { for await (const d of stripe.disputes.list({ created: { gte: nowSec - 30 * DAY }, limit: 100 })) { disputes.count++; disputes.amount += (d.amount || 0) / 100; if (['needs_response', 'warning_needs_response', 'under_review'].includes(d.status)) disputes.open++; } } catch { /* leave zero */ }

  // People we call paid but Stripe does not bill (manual grants or out of sync), and people to chase.
  const { data: paidProfiles } = await supabase.from('profiles').select('id, stripe_customer_id, stripe_subscription_id, subscription_tier').neq('subscription_tier', 'free');
  const billedIds = new Set(subs.filter(s => ['active', 'past_due', 'trialing'].includes(s.status)).map(s => s.id));
  const unbilled = ((paidProfiles || []) as any[]).filter(p => !p.stripe_subscription_id || !billedIds.has(p.stripe_subscription_id));
  const chase = subs.filter(s => s.status === 'past_due');
  const custIds = [...new Set(chase.map(s => String(s.customer)))];
  let chaseRows: any[] = [];
  if (custIds.length) {
    const { data: ps } = await supabase.from('profiles').select('id, stripe_customer_id').in('stripe_customer_id', custIds);
    const ids = ((ps || []) as any[]).map(p => p.id);
    const emails: Record<string, string> = {};
    for (const id of ids) { const { data } = await supabase.auth.admin.getUserById(id); if (data?.user?.email) emails[id] = data.user.email; }
    chaseRows = chase.map(s => { const p = ((ps || []) as any[]).find(x => x.stripe_customer_id === String(s.customer)); return { userId: p?.id || null, email: p ? emails[p.id] || null : null, monthly: monthlyOfSub(s, nowSec) }; });
  }
  const unbilledRows: any[] = [];
  for (const p of unbilled.slice(0, 20)) { const { data } = await supabase.auth.admin.getUserById(p.id); unbilledRows.push({ userId: p.id, email: data?.user?.email || null, tier: p.subscription_tier, hasStripeCustomer: !!p.stripe_customer_id }); }

  const value = {
    ...core, mode, currency, asOf: new Date(nowSec * 1000).toISOString(), truncated,
    refunds30: { ...refunds, amount: Math.round(refunds.amount * 100) / 100 }, disputes30: { ...disputes, amount: Math.round(disputes.amount * 100) / 100 },
    chase: chaseRows, unbilled: { count: unbilled.length, rows: unbilledRows },
    note: 'Computed live from Stripe and cached for one minute. Churn and lifetime value are rough estimates until there are a few months of history.',
  };
  cache = { at: Date.now(), value };
  return value;
}
