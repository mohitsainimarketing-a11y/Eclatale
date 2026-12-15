import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAdmin, aalFromToken, rateLimited, OP_ROLES } from '../lib/adminAuth';

const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;

// A fake Supabase client: auth.getUser decides the user, profiles.maybeSingle decides the role.
function fakeSupabase(opts: { userId?: string | null; role?: string | null }) {
  return {
    auth: { getUser: async () => (opts.userId ? { data: { user: { id: opts.userId } }, error: null } : { data: null, error: new Error('bad') }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.role ? { access_role: opts.role } : null }) }) }) }),
  } as any;
}
const req = (token?: string, ip = '1.1.1.1') => ({ headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': ip, 'user-agent': 'test' } }) as any;

test('no token is rejected with 401', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: null }), req(), 'overview');
  assert.equal(r.ok, false); assert.equal((r as any).status, 401);
});

test('an invalid token is rejected with 401', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: null }), req('garbage'), 'overview');
  assert.equal((r as any).status, 401);
});

test('a normal user gets 404, so the admin area is not discoverable', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: 'u-user', role: 'user' }), req(jwt({ aal: 'aal2' }), '2.2.2.2'), 'overview');
  assert.equal((r as any).status, 404);
});

test('a user with no profile row gets 404', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: 'u-none', role: null }), req(jwt({ aal: 'aal2' }), '3.3.3.3'), 'overview');
  assert.equal((r as any).status, 404);
});

test('an admin without a second factor gets mfa_required', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: 'u-admin1', role: 'admin' }), req(jwt({ aal: 'aal1' }), '4.4.4.4'), 'overview');
  assert.equal((r as any).status, 403); assert.equal((r as any).code, 'mfa_required');
});

test('an admin with aal2 is allowed', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: 'u-admin2', role: 'admin' }), req(jwt({ aal: 'aal2' }), '5.5.5.5'), 'audit-list');
  assert.equal(r.ok, true); assert.equal((r as any).ctx.role, 'admin');
});

test('support can view the overview but not the audit log', async () => {
  const token = jwt({ aal: 'aal2' });
  const ok = await requireAdmin(fakeSupabase({ userId: 'u-support', role: 'support' }), req(token, '6.6.6.6'), 'overview');
  const denied = await requireAdmin(fakeSupabase({ userId: 'u-support', role: 'support' }), req(token, '6.6.6.6'), 'audit-list');
  assert.equal(ok.ok, true); assert.equal((denied as any).status, 404);
});

test('an unknown operation defaults to admin only', async () => {
  const token = jwt({ aal: 'aal2' });
  const r = await requireAdmin(fakeSupabase({ userId: 'u-support2', role: 'support' }), req(token, '7.7.7.7'), 'delete-user');
  assert.equal((r as any).status, 404);
  assert.equal(OP_ROLES['delete-user'], undefined);
});

test('the "me" check works before MFA so the page can start enrollment', async () => {
  const r = await requireAdmin(fakeSupabase({ userId: 'u-admin3', role: 'admin' }), req(jwt({ aal: 'aal1' }), '8.8.8.8'), 'me', { requireMfa: false });
  assert.equal(r.ok, true);
});

test('the token claim is read safely', () => {
  assert.equal(aalFromToken('not.a.jwt'), 'aal1');
  assert.equal(aalFromToken(jwt({ aal: 'aal2' })), 'aal2');
});

test('rate limiter blocks after the limit and recovers after the window', () => {
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(rateLimited('k', 5, 1000, t0 + i), false);
  assert.equal(rateLimited('k', 5, 1000, t0 + 10), true);
  assert.equal(rateLimited('k', 5, 1000, t0 + 5000), false);
});
