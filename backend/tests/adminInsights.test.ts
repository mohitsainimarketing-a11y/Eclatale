import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHealth, SEGMENTS, segmentMembers, cohorts, inactiveDays, resetInsightsCache, type Signals } from '../lib/adminInsights';

const NOW = Date.parse('2026-12-15T12:00:00Z'), D = 86400000;
const ago = (d: number) => new Date(NOW - d * D).toISOString();
const person = (o: Partial<Signals> = {}): Signals => ({ id: 'u1', email: 'a@example.test', createdAt: ago(60), lastActiveAt: ago(1), tier: 'free', status: 'free', trialEndsAt: null, cancelAtPeriodEnd: false,
  suspended: false, postsTotal: 10, published30: 4, publishedTotal: 10, lastPostAt: ago(2), liConnected: true, tokenExpiresAt: new Date(NOW + 30 * D).toISOString(), personaDone: true, aiCalls30: 0, aiCost30: 0, failedPublishes30: 0, ...o });
const seg = (k: string) => SEGMENTS.find(s => s.key === k)!;

test('an engaged person scores healthy and the score is explainable', () => {
  const h = computeHealth(person(), NOW);
  assert.equal(h.band, 'healthy'); assert.ok(h.score >= 85); assert.deepEqual(h.reasons, []);
});
test('an inactive person with nothing published is churning and the score says why', () => {
  const h = computeHealth(person({ lastActiveAt: ago(40), lastPostAt: ago(45), published30: 0, liConnected: false, personaDone: false }), NOW);
  assert.equal(h.band, 'churning'); assert.ok(h.score < 40);
  assert.ok(h.reasons.includes('Inactive for 40 days') && h.reasons.includes('No published posts in 30 days') && h.reasons.includes('LinkedIn not connected'));
});
test('the middle band is at risk: 40 to 69 is at risk, 70 and up is healthy, under 40 is churning', () => {
  // idle 12 days (18) + nothing published (0) + fully set up (20) + clean billing (20) = 58
  const mid = computeHealth(person({ lastActiveAt: ago(12), lastPostAt: ago(12), published30: 0 }), NOW);
  assert.equal(mid.score, 58); assert.equal(mid.band, 'at_risk');
  // The same person with 2 published posts in 30 days (15 more points) = 73
  const up = computeHealth(person({ lastActiveAt: ago(12), lastPostAt: ago(12), published30: 2 }), NOW);
  assert.equal(up.score, 73); assert.equal(up.band, 'healthy');
  // Not connected (-8) and idle 20 days (8): 8 + 0 + 12 + 20 = 40 exactly is at risk, not churning
  const edge = computeHealth(person({ lastActiveAt: ago(20), lastPostAt: ago(20), published30: 0, liConnected: false }), NOW);
  assert.equal(edge.score, 40); assert.equal(edge.band, 'at_risk');
});
test('people in their first week are new, not at risk', () => {
  const h = computeHealth(person({ createdAt: ago(2), lastActiveAt: null, lastPostAt: null, published30: 0, postsTotal: 0, publishedTotal: 0, liConnected: false, personaDone: false }), NOW);
  assert.equal(h.band, 'new');
});
test('failing payment and cancelling cost points', () => {
  const base = computeHealth(person(), NOW).score;
  assert.ok(computeHealth(person({ status: 'past_due' }), NOW).score <= base - 20);
  assert.ok(computeHealth(person({ cancelAtPeriodEnd: true }), NOW).score <= base - 12);
});
test('score stays between 0 and 100', () => {
  const worst = computeHealth(person({ lastActiveAt: null, lastPostAt: null, published30: 0, liConnected: false, personaDone: false, publishedTotal: 0, status: 'past_due', failedPublishes30: 9 }), NOW);
  assert.ok(worst.score >= 0 && worst.score <= 100);
});
test('inactive days uses the most recent of app visit and post', () => {
  assert.equal(inactiveDays(person({ lastActiveAt: ago(20), lastPostAt: ago(3) }), NOW), 3);
  assert.equal(inactiveDays(person({ lastActiveAt: null, lastPostAt: null }), NOW), null);
});

test('segments pick the right people', () => {
  assert.equal(seg('payment_failing').match(person({ status: 'past_due' }), NOW), true);
  assert.equal(seg('trial_ending').match(person({ status: 'trialing', trialEndsAt: new Date(NOW + 2 * D).toISOString() }), NOW), true);
  assert.equal(seg('trial_ending').match(person({ status: 'trialing', trialEndsAt: new Date(NOW + 9 * D).toISOString() }), NOW), false);
  assert.equal(seg('paid_inactive').match(person({ tier: 'individual', lastActiveAt: ago(20), lastPostAt: ago(25) }), NOW), true);
  assert.equal(seg('paid_inactive').match(person({ tier: 'free', lastActiveAt: ago(20), lastPostAt: ago(25) }), NOW), false);
  assert.equal(seg('connected_never_published').match(person({ publishedTotal: 0, createdAt: ago(5) }), NOW), true);
  assert.equal(seg('connected_never_published').match(person({ publishedTotal: 0, createdAt: ago(1) }), NOW), false);
  assert.equal(seg('never_created').match(person({ postsTotal: 0, createdAt: ago(3) }), NOW), true);
  assert.equal(seg('token_expiring').match(person({ tokenExpiresAt: new Date(NOW + 3 * D).toISOString() }), NOW), true);
  assert.equal(seg('token_expiring').match(person({ liConnected: false, tokenExpiresAt: null }), NOW), false);
  assert.equal(seg('power_users').match(person({ published30: 9 }), NOW), true);
  assert.equal(seg('heavy_ai_free').match(person({ aiCost30: 2 }), NOW), true);
  assert.equal(seg('heavy_ai_free').match(person({ tier: 'individual', aiCost30: 2 }), NOW), false);
});

const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };
function fake(rows: Signals[]) {
  const writes: any[] = [];
  return { writes, client: { rpc: async () => ({ data: rows, error: null }), from: (t: string) => ({ insert: async (r: any) => { writes.push([t, r]); return { error: null }; } }) } as any };
}
test('viewing a segment does not write an audit entry, exporting does', async () => {
  resetInsightsCache(); const f = fake([person({ status: 'past_due' })]);
  await segmentMembers(f.client, ctx, { key: 'payment_failing' }, NOW);
  assert.equal(f.writes.length, 0);
  await segmentMembers(f.client, ctx, { key: 'payment_failing', export: true }, NOW);
  assert.equal(f.writes[0][1].action, 'segment.export');
});
test('an unknown segment is rejected', async () => {
  resetInsightsCache();
  await assert.rejects(() => segmentMembers(fake([]).client, ctx, { key: 'nope' }, NOW), (e: any) => e.status === 400);
});
test('suspended people are left out', async () => {
  resetInsightsCache();
  const r = await segmentMembers(fake([person({ status: 'past_due', suspended: true })]).client, ctx, { key: 'payment_failing' }, NOW);
  assert.equal(r.count, 0);
});

test('cohort retention fills elapsed weeks with zero and never reports future weeks', async () => {
  const c = { rpc: async () => ({ data: [{ cohort: '2026-11-30', size: 4, stages: { createdPost: 3, connected: 2, published: 2, paid: 1 }, retention: [{ week: 0, active: 3 }, { week: 2, active: 1 }] }], error: null }) } as any;
  const r = await cohorts(c, { weeks: 8 }, NOW);
  const ret = r.cohorts[0].retention;
  assert.deepEqual(ret.map((x: any) => x.week), [0, 1, 2]);
  assert.deepEqual(ret.map((x: any) => x.active), [3, 0, 1]);
  assert.equal(ret[0].pct, 75);
});
