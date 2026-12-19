import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewActivity, staffReview, signOutUser, securityConditions, type AuditRow } from '../lib/adminSecurity';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const row = (action: string, o: Partial<AuditRow> = {}): AuditRow => ({ admin_id: 'a1', action, target_type: 'user', target_id: 'u1', ip: '1.1.1.1', created_at: new Date(NOW - 3_600_000).toISOString(), ...o });
const rules = (rows: AuditRow[]) => reviewActivity(rows, NOW).map(f => f.rule);

test('normal admin work raises nothing', () => {
  assert.deepEqual(rules([row('user.view'), row('note.add'), row('users.export'), row('user.plan')]), []);
});
test('three exports in a day are flagged, two are not', () => {
  assert.deepEqual(rules([row('users.export'), row('segment.export')]), []);
  assert.deepEqual(rules([row('users.export'), row('segment.export'), row('data_request.export')]), ['exports']);
});
test('any role change is flagged for review', () => { assert.deepEqual(rules([row('user.role')]), ['roles']); });
test('two deletions and many suspensions are flagged', () => {
  assert.deepEqual(rules([row('user.delete'), row('user.delete')]), ['deletes']);
  assert.deepEqual(rules(Array.from({ length: 5 }, () => row('user.suspend'))), ['suspends']);
});
test('several IP addresses in a day are flagged', () => {
  assert.deepEqual(rules([row('user.view', { ip: '1.1.1.1' }), row('user.view', { ip: '2.2.2.2' }), row('user.view', { ip: '3.3.3.3' })]), ['ips']);
});
test('entries older than 24 hours are ignored and admins are judged separately', () => {
  const old = new Date(NOW - 30 * 3_600_000).toISOString();
  assert.deepEqual(rules([row('user.role', { created_at: old })]), []);
  assert.deepEqual(rules([row('users.export', { admin_id: 'a1' }), row('users.export', { admin_id: 'a2' }), row('users.export', { admin_id: 'a3' })]), []);
});

test('staff review flags missing authenticators and long absences', async () => {
  const staff = [
    { id: 'a1', email: 'a@example.test', role: 'admin', mfa: true, lastSignInAt: new Date(NOW - 86_400_000).toISOString(), suspended: false },
    { id: 'a2', email: 'b@example.test', role: 'support', mfa: false, lastSignInAt: new Date(NOW - 90 * 86_400_000).toISOString(), suspended: false },
  ];
  const r = await staffReview({ rpc: async () => ({ data: staff, error: null }) } as any, NOW);
  assert.deepEqual(r[0].issues, []);
  assert.equal(r[1].issues.length, 2);
  assert.ok(r[1].issues[0].includes('No authenticator'));
});

const ctx: any = { userId: '11111111-1111-4111-8111-111111111111', role: 'admin', ip: 'x', userAgent: 'x', token: 't' };
const U2 = '22222222-2222-4222-8222-222222222222';
function fake(exists = true) {
  const order: string[] = [];
  return { order, client: { from: (t: string) => { const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: exists ? { id: U2 } : null }), insert: async () => { order.push(t); return { error: null }; } }; return c; }, rpc: async (name: string) => { order.push(name); return { data: 3, error: null }; } } as any };
}
test('sign out validates the target and refuses to sign out the caller', async () => {
  await assert.rejects(() => signOutUser(fake().client, ctx, { userId: 'nope' }), (e: any) => e.status === 400);
  await assert.rejects(() => signOutUser(fake().client, ctx, { userId: ctx.userId }), (e: any) => e.status === 400);
  await assert.rejects(() => signOutUser(fake(false).client, ctx, { userId: U2 }), (e: any) => e.status === 404);
});
test('sign out writes the audit entry before ending the sessions', async () => {
  const f = fake();
  const r = await signOutUser(f.client, ctx, { userId: U2 });
  assert.deepEqual(f.order, ['admin_audit_log', 'admin_revoke_sessions']);
  assert.equal(r.revoked, 3);
});

test('failed security checks and high severity activity become alert conditions', async () => {
  const checks = [{ key: 'rls_all', name: 'Row security on every table', status: 'ok', detail: '' }, { key: 'staff_mfa', name: 'Second factor', status: 'fail', detail: '1 staff account(s) have no authenticator' }, { key: 'anon_grants', name: 'x', status: 'warn', detail: '' }];
  const audit = [row('user.role')];
  const client = { rpc: async () => ({ data: checks, error: null }), from: () => ({ select: () => ({ gte: () => ({ limit: async () => ({ data: audit }) }) }) }) } as any;
  const c = await securityConditions(client, new Date(NOW));
  assert.equal(c.find(x => x.key === 'security:staff_mfa')!.firing, true);
  assert.equal(c.find(x => x.key === 'security:rls_all')!.firing, false);
  assert.equal(c.find(x => x.key === 'security:anon_grants')!.firing, false); // warnings never alert
  assert.ok(c.some(x => x.key === 'security:activity:roles:a1' && x.firing));
});
