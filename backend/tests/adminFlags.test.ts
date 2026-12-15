import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { evalFlag, bucket, flagSave, type Flag } from '../lib/adminFlags';

const flag = (o: Partial<Flag> = {}): Flag => ({ key: 'new_editor', description: '', enabled: true, rollout_percent: 100, plans: [], allow_user_ids: [], ...o });
const U1 = '11111111-1111-4111-8111-111111111111';

test('a disabled flag is off for everyone, even people on the allow list (kill switch)', () => {
  assert.equal(evalFlag(flag({ enabled: false, allow_user_ids: [U1] }), { userId: U1 }), false);
});
test('a fully rolled out flag is on, including for signed out visitors', () => {
  assert.equal(evalFlag(flag(), {}), true);
});
test('the allow list beats plan and percentage', () => {
  assert.equal(evalFlag(flag({ rollout_percent: 0, plans: ['individual'], allow_user_ids: [U1] }), { userId: U1, tier: 'free' }), true);
});
test('a plan limited flag is off for other plans and for signed out visitors', () => {
  const f = flag({ plans: ['individual'] });
  assert.equal(evalFlag(f, { userId: U1, tier: 'individual' }), true);
  assert.equal(evalFlag(f, { userId: U1, tier: 'free' }), false);
  assert.equal(evalFlag(f, {}), false);
});
test('percentage rollout is stable per person and roughly proportional', () => {
  const f = flag({ rollout_percent: 30 });
  const a = evalFlag(f, { userId: U1 });
  for (let i = 0; i < 5; i++) assert.equal(evalFlag(f, { userId: U1 }), a);
  let on = 0; for (let i = 0; i < 2000; i++) if (evalFlag(f, { userId: `u${i}` })) on++;
  assert.ok(on > 480 && on < 720, `expected about 600, got ${on}`);
  assert.ok(bucket('a', U1) >= 0 && bucket('a', U1) < 100);
});
test('0 percent is off for everyone except the allow list; signed out never gets a partial rollout', () => {
  assert.equal(evalFlag(flag({ rollout_percent: 0 }), { userId: U1 }), false);
  assert.equal(evalFlag(flag({ rollout_percent: 50 }), {}), false);
});

const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };
function fake() {
  const writes: any[] = [];
  const from = (t: string) => { const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: null }), insert: async (r: any) => { writes.push([t, r]); return { error: null }; }, upsert: async (r: any) => { writes.push([t, r]); return { error: null }; } }; return c; };
  return { writes, client: { from } as any };
}
test('saving validates the key, rollout, plans and allow list before writing anything', async () => {
  for (const bad of [{ key: 'Bad Key' }, { key: 'ok_key', rollout_percent: 101 }, { key: 'ok_key', rollout_percent: 1.5 }, { key: 'ok_key', plans: ['gold'] }, { key: 'ok_key', allow_user_ids: ['nope'] }]) {
    const f = fake();
    await assert.rejects(() => flagSave(f.client, ctx, bad), (e: any) => e.status === 400);
    assert.equal(f.writes.length, 0);
  }
});
test('a valid save is audited before the flag is written', async () => {
  const f = fake();
  await flagSave(f.client, ctx, { key: 'ok_key', enabled: true, rollout_percent: 10, plans: ['free'], allow_user_ids: [U1] });
  assert.equal(f.writes[0][0], 'admin_audit_log'); assert.equal(f.writes[1][0], 'feature_flags');
});
