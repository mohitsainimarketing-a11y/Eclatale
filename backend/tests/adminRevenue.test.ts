import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRevenue, monthlyOfSub, monthlyOfItem } from '../lib/adminRevenue';

const NOW = 1_800_000_000, D = 86400;
const item = (cents: number, interval = 'month', count = 1, qty = 1) => ({ price: { unit_amount: cents, recurring: { interval, interval_count: count } }, quantity: qty });
const sub = (o: any = {}) => ({ id: 's' + Math.random(), status: 'active', items: { data: [item(1900)] }, start_date: NOW - 100 * D, ...o });

test('monthly, annual and multi month prices normalise to dollars per month', () => {
  assert.equal(monthlyOfItem(item(1900)), 19);
  assert.equal(monthlyOfItem(item(18240, 'year')), 15.2);
  assert.equal(monthlyOfItem(item(6000, 'month', 3)), 20);
  assert.equal(monthlyOfItem(item(1900, 'month', 1, 3)), 57);
});

test('percent and amount discounts reduce MRR, expired ones do not', () => {
  assert.equal(monthlyOfSub(sub({ discounts: [{ coupon: { percent_off: 50 } }] }), NOW), 9.5);
  assert.equal(monthlyOfSub(sub({ discounts: [{ coupon: { amount_off: 500 } }] }), NOW), 14);
  assert.equal(monthlyOfSub(sub({ discounts: [{ end: NOW - 10, coupon: { percent_off: 50 } }] }), NOW), 19);
  assert.equal(monthlyOfSub(sub({ discounts: ['di_123'] }), NOW), 19); // unexpanded id is ignored
});

test('MRR counts active and past due, never trials or cancelled', () => {
  const r = computeRevenue([sub(), sub({ status: 'past_due' }), sub({ status: 'trialing', trial_end: NOW + D }), sub({ status: 'canceled', canceled_at: NOW - 400 * D })], NOW);
  assert.equal(r.mrr, 38); assert.equal(r.arr, 456);
  assert.equal(r.trialPipelineMrr, 19);
  assert.equal(r.mrrAtRisk.pastDue, 19);
  assert.deepEqual(r.counts, { active: 1, trialing: 1, pastDue: 1, canceled: 1, scheduledToCancel: 0 });
});

test('cancelling during the trial is not churn of a paying customer', () => {
  const trial = sub({ status: 'canceled', trial_end: NOW - 5 * D, canceled_at: NOW - 6 * D });
  const paid = sub({ status: 'canceled', trial_end: NOW - 60 * D, canceled_at: NOW - 3 * D });
  const r = computeRevenue([sub(), sub(), trial, paid], NOW);
  assert.equal(r.churn30.trialCanceled, 1); assert.equal(r.churn30.paidCanceled, 1);
  assert.equal(r.churn30.ratePct, 33.3);
  assert.equal(r.churn30.estLifetimeMonths, 3);
  assert.equal(r.churn30.estLtv, 57);
});

test('trial conversion counts ended trials only', () => {
  const converted = sub({ trial_end: NOW - 10 * D });
  const lost = sub({ status: 'canceled', trial_end: NOW - 10 * D, canceled_at: NOW - 11 * D });
  const stillTrial = sub({ status: 'trialing', trial_end: NOW + 3 * D });
  const r = computeRevenue([converted, lost, stillTrial], NOW);
  assert.equal(r.trialConversion.ended, 2); assert.equal(r.trialConversion.converted, 1); assert.equal(r.trialConversion.ratePct, 50);
  assert.equal(r.trialConversion.trialingNow, 1);
});

test('subscriptions set to cancel are flagged with their MRR at risk', () => {
  const r = computeRevenue([sub({ cancel_at_period_end: true }), sub()], NOW);
  assert.equal(r.counts.scheduledToCancel, 1); assert.equal(r.mrrAtRisk.scheduledToCancel, 19);
});

test('no data gives nulls, not NaN or division errors', () => {
  const r = computeRevenue([], NOW);
  assert.equal(r.mrr, 0); assert.equal(r.arpu, null); assert.equal(r.churn30.ratePct, null); assert.equal(r.trialConversion.ratePct, null); assert.equal(r.churn30.estLtv, null);
});

test('annual plans are split out and still add to MRR', () => {
  const r = computeRevenue([sub({ items: { data: [item(18240, 'year')] } }), sub()], NOW);
  assert.equal(r.byInterval.annual.subs, 1); assert.equal(r.byInterval.annual.mrr, 15.2); assert.equal(r.mrr, 34.2);
});
