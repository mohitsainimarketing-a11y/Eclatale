import test from 'node:test';
import assert from 'node:assert/strict';
import { capDecision, normalizeCaps, guardAiCall, setAiCaps, resetAiGuardCache, DEFAULT_CAPS } from '../lib/aiGuard';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const caps = DEFAULT_CAPS;

test('free and paid people stop at their own daily cap, not before', () => {
  assert.equal(capDecision({ tier: 'free', userSpend: 0.49, globalSpend: 0, caps, dailyBudget: null }).allowed, true);
  assert.equal(capDecision({ tier: 'free', userSpend: 0.5, globalSpend: 0, caps, dailyBudget: null }).allowed, false);
  assert.equal(capDecision({ tier: 'individual', userSpend: 2.99, globalSpend: 0, caps, dailyBudget: null }).allowed, true);
  assert.equal(capDecision({ tier: 'individual', userSpend: 3, globalSpend: 0, caps, dailyBudget: null }).allowed, false);
  assert.equal(capDecision({ tier: 'weird', userSpend: 0.5, globalSpend: 0, caps, dailyBudget: null }).allowed, false); // unknown plan is treated as free
});
test('hard stop only applies when switched on and a budget exists', () => {
  const on = { ...caps, hardStop: true };
  const d = capDecision({ tier: 'individual', userSpend: 0, globalSpend: 50, caps: on, dailyBudget: 50 });
  assert.equal(d.allowed, false); assert.equal((d as any).reason, 'global');
  assert.equal(capDecision({ tier: 'individual', userSpend: 0, globalSpend: 49.99, caps: on, dailyBudget: 50 }).allowed, true);
  assert.equal(capDecision({ tier: 'individual', userSpend: 0, globalSpend: 999, caps, dailyBudget: 50 }).allowed, true);
  assert.equal(capDecision({ tier: 'individual', userSpend: 0, globalSpend: 999, caps: on, dailyBudget: null }).allowed, true);
});
test('bad stored caps fall back to defaults field by field', () => {
  assert.deepEqual(normalizeCaps(null), DEFAULT_CAPS);
  assert.deepEqual(normalizeCaps({ freeUsd: -1, paidUsd: 'x', hardStop: 'yes' }), DEFAULT_CAPS);
  assert.deepEqual(normalizeCaps({ freeUsd: 1, paidUsd: 9, hardStop: true }), { freeUsd: 1, paidUsd: 9, hardStop: true });
});
test('the cap messages contain no dashes', () => {
  for (const d of [capDecision({ tier: 'free', userSpend: 9, globalSpend: 0, caps, dailyBudget: null }), capDecision({ tier: 'free', userSpend: 0, globalSpend: 9, caps: { ...caps, hardStop: true }, dailyBudget: 1 })]) assert.doesNotMatch((d as any).message, /[\u2013\u2014]/);
});

function fake(opts: { spend: number; tier?: string; settings?: any[]; fail?: boolean }) {
  let queries = 0;
  const chain = (table: string): any => {
    const c: any = { select: () => c, eq: () => c, in: () => c, gte: () => c, limit: () => c,
      maybeSingle: () => { queries++; if (opts.fail) throw new Error('db down'); return Promise.resolve({ data: { subscription_tier: opts.tier || 'free' } }); },
      then: (ok: any, bad: any) => { queries++; if (opts.fail) return Promise.reject(new Error('db down')).then(ok, bad); return Promise.resolve({ data: table === 'admin_settings' ? (opts.settings || []) : [{ cost_usd: opts.spend }] }).then(ok, bad); } };
    return c;
  };
  return { db: { from: chain } as any, queries: () => queries };
}

test('a person over the cap is stopped, one under it is not, and system calls pass', async () => {
  resetAiGuardCache();
  assert.equal((await guardAiCall({ now: NOW, supabase: fake({ spend: 0.6 }).db, userId: 'u1' })).allowed, false);
  resetAiGuardCache();
  assert.equal((await guardAiCall({ now: NOW, supabase: fake({ spend: 0.1 }).db, userId: 'u2' })).allowed, true);
  assert.equal((await guardAiCall({ now: NOW, supabase: fake({ spend: 99 }).db, userId: null })).allowed, true);
});
test('a database failure lets the call through instead of breaking the product', async () => {
  resetAiGuardCache();
  assert.equal((await guardAiCall({ now: NOW, supabase: fake({ spend: 99, fail: true }).db, userId: 'u3' })).allowed, true);
  assert.equal((await guardAiCall({ now: NOW, supabase: null, userId: 'u3' })).allowed, true);
});
test('numbers are cached for a minute so a busy person does not cost a query per call', async () => {
  resetAiGuardCache();
  const f = fake({ spend: 0.1 });
  await guardAiCall({ now: NOW, supabase: f.db, userId: 'u4' });
  const after1 = f.queries();
  await guardAiCall({ now: NOW + 30_000, supabase: f.db, userId: 'u4' });
  assert.equal(f.queries(), after1);
  await guardAiCall({ now: NOW + 61_000, supabase: f.db, userId: 'u4' });
  assert.ok(f.queries() > after1);
});

function adminDb(failAudit = false) {
  const log: string[] = []; const settings: any = {};
  return { log, settings, db: { from: (t: string) => ({
    insert: (row: any) => { if (t === 'admin_audit_log') { if (failAudit) return Promise.resolve({ error: { message: 'no' } }); log.push('audit:' + row.action); } return Promise.resolve({ error: null }); },
    upsert: (row: any) => { log.push('write:' + row.key); settings[row.key] = row.value; return Promise.resolve({ error: null }); },
    select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }),
  }) } as any };
}
const ctx = { userId: 'admin1', email: 'a@x.test', role: 'admin', ip: null, ua: null } as any;

test('changing caps is validated and audited before it is saved', async () => {
  const a = adminDb();
  await setAiCaps(a.db, ctx, { freeUsd: 1, paidUsd: 5, hardStop: true });
  assert.deepEqual(a.log, ['audit:ai.caps', 'write:ai_caps']);
  assert.deepEqual(a.settings.ai_caps, { freeUsd: 1, paidUsd: 5, hardStop: true });
  for (const bad of [{ freeUsd: 0, paidUsd: 5 }, { freeUsd: 1, paidUsd: 5000 }, { freeUsd: 'x', paidUsd: 5 }, { freeUsd: 1, paidUsd: 5, hardStop: 'true' }]) {
    const b = adminDb(); await assert.rejects(() => setAiCaps(b.db, ctx, bad as any)); assert.deepEqual(b.log, []);
  }
});
test('if the audit entry fails the caps are not changed', async () => {
  const a = adminDb(true);
  await assert.rejects(() => setAiCaps(a.db, ctx, { freeUsd: 1, paidUsd: 5 }));
  assert.equal(a.settings.ai_caps, undefined);
});

test('nightly alert: clean and recent is quiet, a failed step or a stale run fires, no record is quiet', () => {
  process.env.SUPABASE_URL ||= 'http://localhost.test'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'k';
  const { nightlyCondition } = require('../lib/adminAlerts');
  const now = new Date(NOW); const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  assert.equal(nightlyCondition({ at: hoursAgo(5), ok: true, steps: { health: { ok: true } } }, now).firing, false);
  const failed = nightlyCondition({ at: hoursAgo(5), ok: false, steps: { cohorts: { ok: false }, health: { ok: true } } }, now);
  assert.equal(failed.firing, true); assert.match(failed.detail, /cohorts/);
  assert.equal(nightlyCondition({ at: hoursAgo(37), ok: true, steps: {} }, now).firing, true);
  assert.equal(nightlyCondition({ at: hoursAgo(35), ok: true, steps: {} }, now).firing, false);
  assert.equal(nightlyCondition(undefined, now).firing, false);
});
