import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { aiSpike, checkAlerts, alertMute, alertAck, type Condition } from '../lib/adminAlerts';

const NOW = new Date('2026-12-15T12:00:00Z');
const cond = (o: Partial<Condition> = {}): Condition => ({ key: 'system:Database', severity: 'critical', title: 'Database is failing', detail: '2000 ms', firing: true, ...o });

/** Minimal in memory fake of the tables the engine touches. */
function fake(open: any[] = [], muted: string[] = []) {
  const alerts = open.map((a, i) => ({ id: `id${i}`, resolved_at: null, notified_at: null, acknowledged_at: null, ...a }));
  const writes: string[] = [];
  const sent: any[] = [];
  const from = (t: string) => {
    const c: any = { _t: t, _f: [] as any[] };
    c.select = () => c; c.is = (col: string) => { c._f.push(col); return c; }; c.not = () => c; c.order = () => c; c.limit = () => c; c.eq = (_: string, v: any) => { c._eq = v; return c; };
    c.maybeSingle = async () => t === 'admin_settings' ? { data: { value: { keys: muted } } } : { data: c._ins ? { id: 'new1' } : null };
    c.insert = (r: any) => { writes.push(`insert ${t} ${r.key || ''}`); if (t === 'admin_alerts') alerts.push({ id: 'new1', resolved_at: null, notified_at: null, acknowledged_at: null, ...r }); c._ins = true; return c; };
    c.update = (r: any) => { c._upd = r; return c; };
    c.then = (res: any) => {
      if (c._upd) { writes.push(`update ${t} ${Object.keys(c._upd).join(',')}`); const a = alerts.find(x => x.id === c._eq); if (a) Object.assign(a, c._upd); return res({ error: null }); }
      if (t === 'admin_alerts') return res({ data: alerts.filter(a => !a.resolved_at) });
      if (t === 'profiles') return res({ data: [{ id: 'admin1' }] });
      return res({ data: [] });
    };
    c.upsert = async (r: any) => { writes.push(`upsert ${t}`); return { error: null }; };
    return c;
  };
  return { alerts, writes, sent, client: { from, auth: { admin: { getUserById: async () => ({ data: { user: { email: 'admin@example.com' } } }) } } } as any };
}

test('a spike needs real money and at least double the weekly average', () => {
  const day = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  const normal = Array.from({ length: 7 }, (_, i) => ({ cost_usd: 1, created_at: day(i + 1) }));
  assert.equal(aiSpike([...normal, { cost_usd: 5, created_at: day(0) }], NOW).firing, true);
  assert.equal(aiSpike([...normal, { cost_usd: 1.5, created_at: day(0) }], NOW).firing, false);
  assert.equal(aiSpike([{ cost_usd: 0.5, created_at: day(0) }], NOW).firing, false); // under $1 never alerts
  assert.equal(aiSpike([], NOW).firing, false);
});

test('mute and ack validate their input and write an audit entry first', async () => {
  const ctx: any = { userId: 'admin1', role: 'admin', ip: 'x', userAgent: 'x', token: 't' };
  const f = fake();
  await assert.rejects(() => alertMute(f.client, ctx, { key: 'nonsense' }), (e: any) => e.status === 400);
  await assert.rejects(() => alertAck(f.client, ctx, { id: 'not-a-uuid' }), (e: any) => e.status === 400);
  assert.equal(f.writes.length, 0);
});

test('a firing rule that is not open yet opens an alert and emails the admins once', async () => {
  const f = fake(); const mails: any[] = [];
  const r = await checkAlerts(f.client, NOW, [cond()], (async (m: any) => { mails.push(m); }) as any);
  assert.equal(r.opened, 1); assert.equal(r.emailedAdmins, 1);
  assert.equal(mails[0].to, 'admin@example.com'); assert.match(mails[0].subject, /Database is failing/);
  assert.ok(f.writes.some(w => w === 'update admin_alerts notified_at'));
  assert.ok(f.writes.some(w => w.startsWith('insert admin_alerts system:Database')));
});

test('a rule that stops firing is resolved without any email', async () => {
  const f = fake([{ key: 'system:Database', severity: 'critical', title: 't', detail: '' }]);
  const r = await checkAlerts(f.client, NOW, [cond({ firing: false })], (async () => { throw new Error('must not email'); }) as any);
  assert.equal(r.resolved, 1); assert.equal(r.opened, 0);
  assert.ok(f.alerts[0].resolved_at);
});

test('a muted rule never opens, and an open one for it is closed', async () => {
  const f = fake([], ['system:Database']);
  assert.equal((await checkAlerts(f.client, NOW, [cond()], (async () => { throw new Error('must not email'); }) as any)).opened, 0);
  const g = fake([{ key: 'system:Database', severity: 'critical', title: 't', detail: '' }], ['system:Database']);
  assert.equal((await checkAlerts(g.client, NOW, [cond()])).resolved, 1);
});

test('a failed email leaves the alert unmarked so the next hourly check retries', async () => {
  const f = fake();
  const r = await checkAlerts(f.client, NOW, [cond()], (async () => { throw new Error('smtp down'); }) as any);
  assert.equal(r.opened, 1); assert.equal(r.emailedAdmins, 0);
  assert.ok(!f.writes.some(w => w === 'update admin_alerts notified_at'));
});

test('a reminder goes out after 24 hours if still open and not acknowledged', async () => {
  const f = fake([{ key: 'system:Database', severity: 'critical', title: 't', detail: '', notified_at: new Date(NOW.getTime() - 25 * 3_600_000).toISOString() }]);
  const mails: any[] = [];
  const r = await checkAlerts(f.client, NOW, [cond()], (async (m: any) => { mails.push(m); }) as any);
  assert.equal(r.emailedAdmins, 1); assert.match(mails[0].text, /still open after 24 hours/);
});

test('an alert for a rule that no longer exists is closed', async () => {
  const f = fake([{ key: 'job:eclatale-old', severity: 'critical', title: 't', detail: '' }]);
  assert.equal((await checkAlerts(f.client, NOW, [])).resolved, 1);
});

test('a still firing alert is not duplicated and not re emailed within 24 hours', async () => {
  const f = fake([{ key: 'system:Database', severity: 'critical', title: 't', detail: '', notified_at: new Date(NOW.getTime() - 3 * 3_600_000).toISOString() }]);
  const r = await checkAlerts(f.client, NOW, [cond()]);
  assert.equal(r.opened, 0); assert.equal(r.emailedAdmins, 0);
  assert.ok(!f.writes.some(w => w.startsWith('insert admin_alerts')));
});

test('an acknowledged alert gets no reminder even after 24 hours', async () => {
  const f = fake([{ key: 'system:Database', severity: 'critical', title: 't', detail: '', notified_at: new Date(NOW.getTime() - 30 * 3_600_000).toISOString(), acknowledged_at: NOW.toISOString() }]);
  assert.equal((await checkAlerts(f.client, NOW, [cond()])).emailedAdmins, 0);
});
