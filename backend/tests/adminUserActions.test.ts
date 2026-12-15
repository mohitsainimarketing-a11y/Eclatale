import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { softDelete, suspend, setRole } from '../lib/adminUserActions';

const ADMIN = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-000000000002';
const ctx = (token = 'h.e30.s') => ({ userId: ADMIN, role: 'admin' as const, ip: '1.1.1.1', userAgent: 't', token });

// Minimal fake: records writes so a test can prove nothing changed when an action is refused.
function fake(profile: Record<string, any>, email = 'person@example.com') {
  const writes: string[] = [];
  const chain = (table: string): any => {
    const c: any = {
      select: () => c, eq: () => c, in: () => c, order: () => c, limit: () => c,
      maybeSingle: async () => ({ data: table === 'profiles' ? profile : null }),
      update: () => { writes.push(`update ${table}`); return c; }, delete: () => { writes.push(`delete ${table}`); return c; }, insert: async () => { writes.push(`insert ${table}`); return { error: null }; },
      then: (r: any) => r({ data: [], count: 0, error: null }),
    };
    return c;
  };
  return { writes, client: { from: chain, auth: { admin: { getUserById: async () => ({ data: { user: { email } } }), updateUserById: async () => { writes.push('ban'); return { error: null }; } } } } as any };
}
const prof = (over: Record<string, any> = {}) => ({ id: USER, first_name: 'P', access_role: 'user', suspended_at: null, deleted_at: null, subscription_tier: 'free', trial_ends_at: null, stripe_subscription_id: null, ...over });

test('delete refuses when the typed email does not match, and changes nothing', async () => {
  const f = fake(prof());
  await assert.rejects(softDelete(f.client, ctx(), { userId: USER, confirmEmail: 'wrong@example.com' }), /does not match/);
  assert.deepEqual(f.writes, []);
});

test('delete matches the email without caring about case', async () => {
  const f = fake(prof());
  const r = await softDelete(f.client, ctx(), { userId: USER, confirmEmail: ' PERSON@example.com ' });
  assert.equal(r.ok, true);
  assert.ok(f.writes.includes('ban'));
  assert.ok(f.writes.some(w => w === 'delete linkedin_connections'));
});

test('an admin or support account cannot be deleted or suspended directly', async () => {
  for (const role of ['admin', 'support']) {
    const f = fake(prof({ access_role: role }));
    await assert.rejects(softDelete(f.client, ctx(), { userId: USER, confirmEmail: 'person@example.com' }), /normal user/);
    await assert.rejects(suspend(f.client, ctx(), { userId: USER, reason: 'abuse' }), /normal user/);
    assert.deepEqual(f.writes.filter(w => w !== 'insert admin_audit_log'), []);
  }
});

test('you cannot delete or suspend yourself', async () => {
  const f = fake(prof({ id: ADMIN }));
  await assert.rejects(softDelete(f.client, ctx(), { userId: ADMIN, confirmEmail: 'person@example.com' }), /own account/);
  await assert.rejects(suspend(f.client, ctx(), { userId: ADMIN, reason: 'x y z' }), /own account/);
});

test('suspend needs a reason and blocks login and pauses posts', async () => {
  const f = fake(prof());
  await assert.rejects(suspend(f.client, ctx(), { userId: USER, reason: '' }), /reason/);
  const r = await suspend(f.client, ctx(), { userId: USER, reason: 'spam posting' });
  assert.equal(r.ok, true);
  assert.ok(f.writes.includes('ban'));
});

test('a suspended user is not suspended twice', async () => {
  const f = fake(prof({ suspended_at: '2026-12-01T00:00:00Z' }));
  await assert.rejects(suspend(f.client, ctx(), { userId: USER, reason: 'again' }), /Already suspended/);
});

test('role change is refused without a recent second factor', async () => {
  const f = fake(prof());
  await assert.rejects(setRole(f.client, ctx(), { userId: USER, role: 'support' }), /authenticator code again/);
  assert.deepEqual(f.writes, []);
});

import { cronLight, expectedGapMinutes, purgeDeletedUsers } from '../lib/adminHealth';

test('cron lights: failed is red, paused is amber, late frequent jobs are amber, weekly jobs are not flagged late', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const base = { active: true, schedule: '*/5 * * * *', last_start: '2026-12-14T11:58:00Z', last_status: 'succeeded' };
  assert.equal(cronLight(base, now), 'green');
  assert.equal(cronLight({ ...base, last_status: 'failed' }, now), 'red');
  assert.equal(cronLight({ ...base, active: false }, now), 'amber');
  assert.equal(cronLight({ ...base, last_start: '2026-12-14T10:00:00Z' }, now), 'amber');
  assert.equal(cronLight({ ...base, schedule: '2 * * * 0,1', last_start: '2026-12-08T12:00:00Z' }, now), 'green');
  assert.equal(cronLight({ ...base, last_start: null }, now), 'unknown');
  assert.equal(expectedGapMinutes('0 12-17 * * 0'), 7 * 24 * 60);
});

test('purge only touches accounts past 30 days and clears blocking tables before the final delete', async () => {
  const calls: string[] = [];
  const client: any = {
    from: (t: string) => {
      const c: any = {
        select: () => c, not: () => c, lt: (_col: string, v: string) => { calls.push(`cutoff ${v.slice(0, 10)}`); return c; }, limit: async () => ({ data: [{ id: 'u1', deleted_by: 'a1' }] }),
        insert: async () => { calls.push(`insert ${t}`); return { error: null }; },
        delete: () => ({ lt: async () => { calls.push(`retention ${t}`); return { error: null }; }, eq: async () => { calls.push(`delete ${t}`); return { error: null }; }, ilike: async () => { calls.push(`delete ${t} by email`); return { error: null }; } }),
      };
      return c;
    },
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'x@example.com' } } }), deleteUser: async () => { calls.push('deleteUser'); return { error: null }; } } },
  };
  const r = await purgeDeletedUsers(client, Date.parse('2026-12-31T00:00:00Z'));
  assert.equal(r.purged, 1);
  assert.ok(calls.includes('cutoff 2026-12-01'));
  assert.ok(calls.indexOf('delete publish_log') < calls.indexOf('deleteUser'));
  assert.ok(calls.includes('retention site_visits'));
  assert.equal(calls[calls.length - 1], 'deleteUser');
});
