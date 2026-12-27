import test from 'node:test';
import assert from 'node:assert/strict';
import { periodEndIso, refundEligibility, hasLiveSubscription, refundableCharge, existingRefund } from '../lib/billingHelpers';

const NOW = Date.parse('2026-12-26T00:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

test('period end reads the old subscription shape and the new items shape', () => {
  assert.equal(periodEndIso({ current_period_end: 1_800_000_000 }), new Date(1_800_000_000_000).toISOString());
  assert.equal(periodEndIso({ items: { data: [{ current_period_end: 1_800_000_000 }] } }), new Date(1_800_000_000_000).toISOString());
});
test('period end is null, never a throw, when Stripe sends nothing usable', () => {
  for (const bad of [{}, null, undefined, { current_period_end: 'x' }, { current_period_end: 0 }, { items: { data: [] } }]) assert.equal(periodEndIso(bad), null);
});
test('refund window: 7 days auto, 30 days review, after that declined, never charged declined', () => {
  assert.equal(refundEligibility(day(7), NOW), 'auto');
  assert.equal(refundEligibility(day(7.01), NOW), 'review');
  assert.equal(refundEligibility(day(30), NOW), 'review');
  assert.equal(refundEligibility(day(30.01), NOW), 'declined');
  assert.equal(refundEligibility(null, NOW), 'declined');
});
test('only a live subscription blocks a new checkout', () => {
  for (const s of ['active', 'trialing', 'past_due', 'unpaid']) assert.equal(hasLiveSubscription({ stripe_subscription_id: 'sub_1', subscription_status: s }), true, s);
  for (const s of ['cancelled', 'canceled', 'free', null]) assert.equal(hasLiveSubscription({ stripe_subscription_id: 'sub_1', subscription_status: s }), false, String(s));
  assert.equal(hasLiveSubscription({ stripe_subscription_id: null, subscription_status: 'active' }), false);
  assert.equal(hasLiveSubscription(null), false);
});
test('refundable charge skips unpaid, refunded and fully refunded charges', () => {
  const list = [{ id: 'a', paid: false, amount: 10 }, { id: 'b', paid: true, refunded: true, amount: 10 }, { id: 'c', paid: true, refunded: false, amount: 10, amount_refunded: 10 }, { id: 'd', paid: true, refunded: false, amount: 10, amount_refunded: 0 }];
  assert.equal(refundableCharge(list)?.id, 'd');
  assert.equal(refundableCharge(list.slice(0, 3)), null);
  assert.equal(refundableCharge([]), null);
});
test('a repeat refund request finds the earlier one; rejected or old ones do not count', () => {
  assert.equal(existingRefund([{ status: 'pending', created_at: day(1) }], NOW)?.status, 'pending');
  assert.equal(existingRefund([{ status: 'completed', created_at: day(10) }], NOW)?.status, 'completed');
  assert.equal(existingRefund([{ status: 'rejected', created_at: day(1) }], NOW), null);
  assert.equal(existingRefund([{ status: 'completed', created_at: day(60) }], NOW), null);
  assert.equal(existingRefund([], NOW), null);
});
