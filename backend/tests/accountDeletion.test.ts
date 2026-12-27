import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteOwnAccount, deletionEmail } from '../lib/accountDeletion';

const ME = '00000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-12-26T12:00:00Z');

function fake(profile: Record<string, any>, opts: { email?: string; auditFails?: boolean; banFails?: boolean } = {}) {
  const writes: string[] = [];
  const chain = (table: string): any => {
    const c: any = {
      select: () => c, eq: () => c, in: () => c, order: () => c, limit: () => c,
      maybeSingle: async () => ({ data: table === 'profiles' ? profile : null }),
      update: () => { writes.push(`update ${table}`); return c; }, delete: () => { writes.push(`delete ${table}`); return c; },
      insert: async (row: any) => { if (table === 'admin_audit_log' && opts.auditFails) return { error: { message: 'no' } }; writes.push(`insert ${table}:${row.action || ''}`); return { error: null }; },
      then: (r: any) => r({ data: [], count: 0, error: null }),
    };
    return c;
  };
  return { writes, client: { from: chain, auth: { admin: { getUserById: async () => ({ data: { user: { email: opts.email ?? 'me@example.com' } } }), updateUserById: async () => { if (opts.banFails) return { error: { message: 'auth down' } }; writes.push('ban'); return { error: null }; } } } } as any };
}
const prof = (over: Record<string, any> = {}) => ({ id: ME, first_name: 'Mia', access_role: 'user', suspended_at: null, deleted_at: null, subscription_tier: 'individual', trial_ends_at: null, stripe_subscription_id: 'sub_1', ...over });
const noMail = async () => undefined as any;

test('a wrong or missing confirmation email changes nothing', async () => {
  for (const typed of ['other@example.com', '', undefined, null]) {
    const f = fake(prof());
    await assert.rejects(deleteOwnAccount(f.client, ME, typed, { cancelSub: async () => { throw new Error('should not be called'); }, mailer: noMail, now: NOW }), /does not match/);
    assert.deepEqual(f.writes, []);
  }
});
test('team accounts and already deleted accounts are refused, with no writes', async () => {
  for (const [over, re] of [[{ access_role: 'admin' }, /Team accounts/], [{ access_role: 'support' }, /Team accounts/], [{ deleted_at: '2026-12-01' }, /already deleted/]] as const) {
    const f = fake(prof(over as any));
    await assert.rejects(deleteOwnAccount(f.client, ME, 'me@example.com', { cancelSub: async () => undefined, mailer: noMail, now: NOW }), re);
    assert.deepEqual(f.writes, []);
  }
});
test('a good request records first, cancels billing, disconnects, soft deletes, blocks sign in, then records completion', async () => {
  const f = fake(prof()); const order: string[] = [];
  const r = await deleteOwnAccount(f.client, ME, '  ME@Example.com ', { cancelSub: async id => { order.push('stripe:' + id); }, mailer: async () => { order.push('mail'); return undefined as any; }, now: NOW });
  assert.equal(r.ok, true); assert.equal(r.restoreBy, 'January 25, 2027');
  assert.deepEqual(f.writes, ['insert admin_audit_log:user.delete.self', 'delete linkedin_connections', 'update posts', 'ban', 'update profiles', 'insert admin_audit_log:user.delete.self.completed']);
  assert.deepEqual(order, ['stripe:sub_1', 'mail']);
});
test('if the record cannot be saved nothing is deleted and billing is untouched', async () => {
  const f = fake(prof(), { auditFails: true }); let called = false;
  await assert.rejects(deleteOwnAccount(f.client, ME, 'me@example.com', { cancelSub: async () => { called = true; }, mailer: noMail, now: NOW }), /nothing was deleted/);
  assert.equal(called, false); assert.deepEqual(f.writes, []);
});
test('if Stripe fails nothing else is changed and the person is not told it worked', async () => {
  const f = fake(prof());
  await assert.rejects(deleteOwnAccount(f.client, ME, 'me@example.com', { cancelSub: async () => { throw new Error('Stripe cancel failed, nothing else was changed'); }, mailer: noMail, now: NOW }), /Stripe cancel failed/);
  assert.deepEqual(f.writes, ['insert admin_audit_log:user.delete.self']);
});
test('someone with no subscription skips Stripe, and a failing email never undoes the deletion', async () => {
  const f = fake(prof({ stripe_subscription_id: null }));
  const r = await deleteOwnAccount(f.client, ME, 'me@example.com', { cancelSub: async () => { throw new Error('no subscription to cancel'); }, mailer: async () => { throw new Error('smtp down'); }, now: NOW });
  assert.equal(r.ok, true); assert.ok(f.writes.includes('ban'));
});
test('the deletion email says what happened and how to undo it, with no dashes', () => {
  const m = deletionEmail('Mia', 'January 25, 2027');
  assert.match(m.text, /Hi Mia/); assert.match(m.text, /January 25, 2027/); assert.match(m.text, /reply to this email/);
  assert.doesNotMatch(m.subject + m.text, /[\u2013\u2014\u2192\u2022;]/);
  assert.match(deletionEmail(null, 'x').text, /Hi there/);
});

test('if sign in cannot be blocked the account is not marked deleted, so a retry still works', async () => {
  const f = fake(prof(), { banFails: true });
  await assert.rejects(deleteOwnAccount(f.client, ME, 'me@example.com', { cancelSub: async () => undefined, mailer: noMail, now: NOW }), /Login block failed/);
  assert.ok(!f.writes.includes('update profiles'));
  assert.ok(!f.writes.includes('insert admin_audit_log:user.delete.self.completed'));
});
