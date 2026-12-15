import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAnnouncement, statusOf, announcementSave, announcementsForUser } from '../lib/adminAnnouncements';

const ok = { title: 'Maintenance tonight', body: 'We will be down for ten minutes.', kind: 'maintenance' };
const bad = (o: any) => assert.throws(() => validateAnnouncement({ ...ok, ...o }), (e: any) => e.status === 400);

test('a valid announcement passes and is cleaned', () => {
  const a = validateAnnouncement({ ...ok, link_url: 'https://eclatale.com/status' });
  assert.equal(a.link_label, 'Learn more'); assert.equal(a.active, true);
});
test('maintenance cannot be dismissed unless asked; other types can', () => {
  assert.equal(validateAnnouncement(ok).dismissible, false);
  assert.equal(validateAnnouncement({ ...ok, kind: 'info' }).dismissible, true);
});
test('long dashes, empty text, long text, bad type, bad plan and bad dates are rejected', () => {
  bad({ title: 'Big — news' }); bad({ body: 'a – b' }); bad({ title: '  ' }); bad({ body: 'x'.repeat(401) });
  bad({ kind: 'party' }); bad({ plans: ['gold'] }); bad({ starts_at: 'nope' });
  bad({ starts_at: '2026-12-20T10:00:00Z', ends_at: '2026-12-19T10:00:00Z' });
});
test('only full https links are accepted', () => {
  bad({ link_url: 'http://example.com' }); bad({ link_url: 'javascript:alert(1)' }); bad({ link_url: 'example.com' });
});
test('status is worked out from dates and the active switch', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  assert.equal(statusOf({ active: false, starts_at: '2026-12-01T00:00:00Z', ends_at: null }, now), 'paused');
  assert.equal(statusOf({ active: true, starts_at: '2026-12-20T00:00:00Z', ends_at: null }, now), 'scheduled');
  assert.equal(statusOf({ active: true, starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-10T00:00:00Z' }, now), 'ended');
  assert.equal(statusOf({ active: true, starts_at: '2026-12-01T00:00:00Z', ends_at: null }, now), 'live');
});

const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };
test('saving is audited first and invalid input writes nothing', async () => {
  const writes: string[] = [];
  const from = (t: string) => { const c: any = { insert: async () => { writes.push(t); return { error: null }; }, update: () => c, eq: async () => { writes.push(t); return { error: null }; } }; return c; };
  await assert.rejects(() => announcementSave({ from } as any, ctx, { ...ok, title: '' }));
  assert.deepEqual(writes, []);
  await announcementSave({ from } as any, ctx, ok);
  assert.deepEqual(writes, ['admin_audit_log', 'announcements']);
});

test('people only see live announcements for their plan, newest first, public fields only', async () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const rows = [
    { id: 'a', title: 'A', body: 'a', kind: 'info', plans: [], dismissible: true, link_url: null, link_label: null, starts_at: '2026-12-10T00:00:00Z', ends_at: null },
    { id: 'b', title: 'B', body: 'b', kind: 'info', plans: ['individual'], dismissible: true, link_url: null, link_label: null, starts_at: '2026-12-11T00:00:00Z', ends_at: null },
    { id: 'c', title: 'C', body: 'c', kind: 'info', plans: [], dismissible: true, link_url: null, link_label: null, starts_at: '2026-12-12T00:00:00Z', ends_at: '2026-12-14T00:00:00Z' },
  ];
  const from = (t: string) => { const c: any = { select: () => c, eq: () => c, lte: () => c, order: () => c, limit: async () => ({ data: rows }), maybeSingle: async () => ({ data: { subscription_tier: 'free' } }) }; return c; };
  const r = await announcementsForUser({ from } as any, 'u1', now);
  assert.deepEqual(r.announcements.map((a: any) => a.id), ['a']);
  assert.equal('plans' in r.announcements[0], false);
});
