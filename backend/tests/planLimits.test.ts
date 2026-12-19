import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_GATES, FEATURE_KEYS, SERVER_ENFORCED, mergeRow, loadPlanLimits, invalidatePlanLimits, canAccess, getLimit,
  limitReached, checkDailyGenerationLimit, type Tier,
} from '../lib/featureGates';
import { validatePlanValues, diffGates, riskyChanges, planLimitsSave, PLAN_KEY_INFO } from '../lib/adminPlans';

const rowFor = (t: Tier, over: Record<string, any> = {}) => {
  const d: any = Object.fromEntries(Object.entries(DEFAULT_GATES[t]).map(([k, v]) => [k, v === Infinity ? null : v]));
  const { postsPerWeek, aiGenerationsPerDay, imageTemplates, ...features } = d;
  return { plan: t, posts_per_week: postsPerWeek, ai_generations_per_day: aiGenerationsPerDay, image_templates: imageTemplates, features, ...over };
};
const SEED = [rowFor('free'), rowFor('individual')];

function fakeDb(opts: { rows?: any[]; selectError?: boolean; auditError?: boolean; generations?: number } = {}) {
  const touched = new Set<string>(); const calls: string[] = []; const upserts: any[] = []; let planSelects = 0;
  const from = (table: string) => {
    touched.add(table);
    const c: any = {
      select: () => {
        if (table === 'plan_limits') { planSelects++; return Promise.resolve(opts.selectError ? { data: null, error: { message: 'down' } } : { data: opts.rows ?? SEED, error: null }); }
        return c;
      },
      eq: () => c,
      gte: () => Promise.resolve({ count: opts.generations ?? 0 }),
      insert: async () => { calls.push(`insert:${table}`); return { error: table === 'admin_audit_log' && opts.auditError ? { message: 'audit down' } : null }; },
      upsert: async (r: any) => { calls.push(`upsert:${table}`); upserts.push(r); return { error: null }; },
    };
    return c;
  };
  return { client: { from } as any, touched, calls, upserts, planSelects: () => planSelects };
}
const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };

test('the migration seed matches the built in limits value for value, so applying it changes nothing', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261227_plan_limits_reengagement.sql'), 'utf8');
  const re = /\(\s*'(free|individual)'\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*'(\{[\s\S]*?\})'::jsonb\s*\)/g;
  let m: RegExpExecArray | null; let found = 0;
  while ((m = re.exec(sql))) {
    found++;
    const tier = m[1] as Tier; const num = (x: string) => (x === 'null' ? null : Number(x));
    const merged = mergeRow(DEFAULT_GATES[tier], { plan: tier, posts_per_week: num(m[2]), ai_generations_per_day: num(m[3]), image_templates: num(m[4]), features: JSON.parse(m[5]) });
    for (const k of FEATURE_KEYS) assert.equal((merged as any)[k], (DEFAULT_GATES[tier] as any)[k], `${tier}.${k} differs between the seed and the code`);
    const seededKeys = Object.keys(JSON.parse(m[5]));
    for (const k of FEATURE_KEYS.filter(k => !['postsPerWeek', 'aiGenerationsPerDay', 'imageTemplates'].includes(k))) assert.ok(seededKeys.includes(k), `${tier} seed is missing ${k}`);
  }
  assert.equal(found, 2);
});

test('mergeRow: null is unlimited, wrong types and unknown keys fall back, nothing opens up by accident', () => {
  const base = DEFAULT_GATES.free;
  const g = mergeRow(base, { plan: 'free', posts_per_week: null, ai_generations_per_day: 20, image_templates: -5 as any, features: { guidedCreation: true, contentHistoryLimit: null, schedulePost: 'yes', madeUpKey: true } as any });
  assert.equal(g.postsPerWeek, Infinity);
  assert.equal(g.aiGenerationsPerDay, 20);
  assert.equal(g.imageTemplates, base.imageTemplates, 'a negative number falls back');
  assert.equal(g.guidedCreation, true);
  assert.equal(g.contentHistoryLimit, Infinity);
  assert.equal(g.schedulePost, false, 'a string is not a boolean, so the default stays');
  assert.equal((g as any).madeUpKey, undefined);
});

test('the cache reads the table once, again only after 5 minutes, and a change is picked up then', async () => {
  invalidatePlanLimits();
  const db = fakeDb();
  await loadPlanLimits(db.client, 1_000);
  await loadPlanLimits(db.client, 1_000 + 4 * 60_000);
  assert.equal(db.planSelects(), 1);
  const changed = fakeDb({ rows: [rowFor('free', { posts_per_week: 7 }), rowFor('individual')] });
  const g = await loadPlanLimits(changed.client, 1_000 + 5 * 60_000 + 1);
  assert.equal(changed.planSelects(), 1);
  assert.equal(g.free.postsPerWeek, 7);
  assert.equal(getLimit('free', 'postsPerWeek'), 7);
  invalidatePlanLimits();
});

test('if the table cannot be read, the built in limits apply and nothing is unlocked', async () => {
  invalidatePlanLimits();
  const g = await loadPlanLimits(fakeDb({ selectError: true }).client, 5_000);
  assert.equal(g.free.postsPerWeek, 3);
  assert.equal(canAccess('free', 'guidedCreation'), false);
  invalidatePlanLimits();
  const empty = await loadPlanLimits(fakeDb({ rows: [] }).client, 5_000);
  assert.equal(empty.free.postsPerWeek, 3);
  invalidatePlanLimits();
});

test('a failed refresh keeps serving the last good limits instead of snapping back', async () => {
  invalidatePlanLimits();
  await loadPlanLimits(fakeDb({ rows: [rowFor('free', { posts_per_week: 9 }), rowFor('individual')] }).client, 10_000);
  const g = await loadPlanLimits(fakeDb({ selectError: true }).client, 10_000 + 6 * 60_000);
  assert.equal(g.free.postsPerWeek, 9);
  invalidatePlanLimits();
});

test('canAccess and getLimit follow the table, and unknown plans are treated as free', async () => {
  invalidatePlanLimits();
  const rows = [rowFor('free'), rowFor('individual', { features: { ...rowFor('individual').features, repurposeContent: false } })];
  await loadPlanLimits(fakeDb({ rows }).client, 20_000);
  assert.equal(canAccess('individual', 'repurposeContent'), false);
  assert.equal(canAccess('individual', 'schedulePost'), true);
  assert.equal(getLimit('gold', 'postsPerWeek'), 3);
  invalidatePlanLimits();
});

test('limitReached: no limit never blocks, a limit blocks at the limit', () => {
  assert.equal(limitReached(1_000_000, Infinity), false);
  assert.equal(limitReached(4, 5), false);
  assert.equal(limitReached(5, 5), true);
  assert.equal(limitReached(0, 0), true);
});

test('the daily generation cap does not touch the database when no cap is set', async () => {
  invalidatePlanLimits();
  const db = fakeDb(); await loadPlanLimits(db.client, 30_000);
  const r = await checkDailyGenerationLimit(db.client, 'u1', 'free');
  assert.deepEqual(r, { allowed: true, used: 0, limit: null });
  assert.equal(db.touched.has('generation_usage'), false);
  invalidatePlanLimits();
});

test('the daily generation cap blocks once the count reaches it', async () => {
  invalidatePlanLimits();
  const rows = [rowFor('free', { ai_generations_per_day: 5 }), rowFor('individual')];
  const under = fakeDb({ rows, generations: 4 }); await loadPlanLimits(under.client, 40_000);
  assert.equal((await checkDailyGenerationLimit(under.client, 'u1', 'free')).allowed, true);
  const at = fakeDb({ rows, generations: 5 });
  const r = await checkDailyGenerationLimit(at.client, 'u1', 'free');
  assert.equal(r.allowed, false); assert.equal(r.limit, 5); assert.equal(r.used, 5);
  invalidatePlanLimits();
});

test('the list of enforced gates matches what the API code really checks', () => {
  const dir = path.join(__dirname, '../api');
  const used = new Set<string>();
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/requireFeature\(\s*supabase\s*,\s*userId\s*,\s*'(\w+)'\s*\)/g)) used.add(m[1]);
  }
  const countKeys = ['postsPerWeek', 'aiGenerationsPerDay', 'imageTemplates'];
  const listed = new Set(SERVER_ENFORCED.filter(k => !countKeys.includes(k)));
  assert.deepEqual([...used].sort(), [...listed].sort(), 'update SERVER_ENFORCED when a gate is added or removed in the API');
});

// ---- the editor ---------------------------------------------------------------------------------------

test('validatePlanValues refuses unknown settings, wrong types, fractions, negatives and huge numbers', () => {
  for (const bad of [{ nope: true }, { schedulePost: 'yes' }, { postsPerWeek: 1.5 }, { postsPerWeek: -1 }, { postsPerWeek: 100001 }, { contentHistoryLimit: '10' }, null, [], 'x']) {
    assert.throws(() => validatePlanValues(bad), (e: any) => e.status === 400);
  }
  assert.deepEqual(validatePlanValues({ postsPerWeek: null, schedulePost: true, imageTemplates: 0 }), { postsPerWeek: null, schedulePost: true, imageTemplates: 0 });
});

test('riskyChanges flags lockouts and anything taken from paying people, and not loosening free', () => {
  const free = diffGates({ contentGeneration: true, postsPerWeek: 3, guidedCreation: false }, { contentGeneration: false, postsPerWeek: 0, guidedCreation: true });
  assert.equal(riskyChanges('free', free).length, 2, 'content generation off and a zero cap');
  assert.equal(riskyChanges('free', diffGates({ guidedCreation: false, postsPerWeek: 3 }, { guidedCreation: true, postsPerWeek: 10 })).length, 0);
  assert.equal(riskyChanges('individual', diffGates({ schedulePost: true, imageTemplates: 10 }, { schedulePost: false, imageTemplates: 5 })).length, 2);
  assert.equal(riskyChanges('individual', diffGates({ imageTemplates: 10 }, { imageTemplates: null })).length, 0, 'unlimited is not a reduction');
});

test('saving a risky change needs an explicit confirmation and writes nothing without it', async () => {
  invalidatePlanLimits();
  const db = fakeDb();
  await assert.rejects(() => planLimitsSave(db.client, ctx, { plan: 'individual', values: { schedulePost: false } }), (e: any) => e.status === 409 && e.code === 'confirm_risky');
  assert.equal(db.upserts.length, 0);
  assert.equal(db.calls.includes('insert:admin_audit_log'), false);
  invalidatePlanLimits();
});

test('a save is audited first, and if the audit write fails nothing changes', async () => {
  invalidatePlanLimits();
  const bad = fakeDb({ auditError: true });
  await assert.rejects(() => planLimitsSave(bad.client, ctx, { plan: 'free', values: { postsPerWeek: 5 } }));
  assert.equal(bad.upserts.length, 0);
  invalidatePlanLimits();
  const ok = fakeDb();
  const r = await planLimitsSave(ok.client, ctx, { plan: 'free', values: { postsPerWeek: 5, aiGenerationsPerDay: 20 } });
  assert.equal(r.changed, 2);
  assert.deepEqual(ok.calls, ['insert:admin_audit_log', 'upsert:plan_limits'], 'audit first, then the write');
  const w = ok.upserts[0];
  assert.equal(w.plan, 'free'); assert.equal(w.posts_per_week, 5); assert.equal(w.ai_generations_per_day, 20); assert.equal(w.image_templates, 10);
  assert.equal(w.features.guidedCreation, false);
  assert.equal(w.features.postsPerWeek, undefined, 'count columns are not duplicated into the features json');
  invalidatePlanLimits();
});

test('saving nothing new is a no op, and an unknown plan is refused', async () => {
  invalidatePlanLimits();
  const db = fakeDb();
  assert.equal((await planLimitsSave(db.client, ctx, { plan: 'free', values: { postsPerWeek: 3 } })).changed, 0);
  assert.equal(db.calls.length, 0);
  await assert.rejects(() => planLimitsSave(db.client, ctx, { plan: 'gold', values: {} }), (e: any) => e.status === 400);
  invalidatePlanLimits();
});

test('every plan key has a plain name, and warnings use it instead of the code name', () => {
  for (const k of FEATURE_KEYS) assert.ok(PLAN_KEY_INFO[k] && PLAN_KEY_INFO[k].label.length > 0, `${k} needs a label`);
  assert.deepEqual(Object.keys(PLAN_KEY_INFO).sort(), [...FEATURE_KEYS].sort(), 'no label for a key that does not exist');
  const msg = riskyChanges('individual', diffGates({ schedulePost: true }, { schedulePost: false })).join(' ');
  assert.match(msg, /Schedule posts/);
  assert.doesNotMatch(msg, /schedulePost/);
});
