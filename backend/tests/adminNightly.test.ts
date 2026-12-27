import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { wordEditRatio, isHeavyEdit, measureEdits, runNightly, runNightlyAsAdmin, aiQuality, healthTrend, MIN_SAMPLE } from '../lib/adminNightly';
import { SEGMENTS, setHeavyEditorMin, segmentsSummary, cohorts, loadInsightsConfig, resetInsightsCache, type Signals } from '../lib/adminInsights';

const NOW = Date.parse('2026-12-23T12:00:00Z'), D = 86400000;
const ago = (d: number) => new Date(NOW - d * D).toISOString();
const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };
const person = (o: Partial<Signals> = {}): Signals => ({ id: 'u1', email: 'a@example.test', createdAt: ago(60), lastActiveAt: ago(1), tier: 'free', status: 'free', trialEndsAt: null, cancelAtPeriodEnd: false,
  suspended: false, postsTotal: 10, published30: 4, publishedTotal: 10, lastPostAt: ago(2), liConnected: true, tokenExpiresAt: new Date(NOW + 30 * D).toISOString(), personaDone: true, aiCalls30: 0, aiCost30: 0, failedPublishes30: 0, ...o });
const seg = (k: string) => SEGMENTS.find(s => s.key === k)!;

/** A small in memory database that really applies filters, so tests prove which rows were touched. */
function makeDb(seed: Record<string, any[]> = {}, opts: { failInsert?: string[]; rpc?: Record<string, (a: any) => any> } = {}) {
  const tables: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  const order: string[] = []; const rpcCalls: string[] = [];
  const from = (name: string) => {
    tables[name] ||= [];
    const st: any = { f: [] as ((r: any) => boolean)[], op: 'select', payload: null, limitN: Infinity, key: undefined };
    const rows = () => tables[name];
    const run = () => {
      const hit = () => rows().filter(r => st.f.every((fn: any) => fn(r)));
      if (st.op === 'select') return { data: hit().slice(0, st.limitN), error: null };
      if (st.op === 'insert') {
        order.push(`insert:${name}`);
        if (opts.failInsert?.includes(name)) return { data: null, error: { message: 'boom' } };
        for (const p of [].concat(st.payload)) rows().push({ ...(p as any) }); return { data: null, error: null };
      }
      if (st.op === 'upsert') {
        order.push(`upsert:${name}`);
        const keys = String(st.key || 'key').split(',');
        for (const p of [].concat(st.payload) as any[]) {
          const i = rows().findIndex(r => keys.every(k => r[k] === p[k]));
          if (i >= 0) rows()[i] = { ...rows()[i], ...p }; else rows().push({ ...p });
        }
        return { data: null, error: null };
      }
      if (st.op === 'update') { order.push(`update:${name}`); hit().forEach(r => Object.assign(r, st.payload)); return { data: null, error: null }; }
      if (st.op === 'delete') { order.push(`delete:${name}`); const h = new Set(hit()); tables[name] = rows().filter(r => !h.has(r)); return { data: null, error: null }; }
      return { data: null, error: null };
    };
    const q: any = {
      select() { return q; }, order() { return q; }, limit(n: number) { st.limitN = n; return q; },
      eq(c: string, v: any) { st.f.push((r: any) => r[c] === v); return q; },
      is(c: string, v: any) { st.f.push((r: any) => (r[c] ?? null) === v); return q; },
      not(c: string, op: string, v: any) { if (op === 'is' && v === null) st.f.push((r: any) => r[c] !== null && r[c] !== undefined); return q; },
      lt(c: string, v: any) { st.f.push((r: any) => r[c] < v); return q; },
      gte(c: string, v: any) { st.f.push((r: any) => r[c] >= v); return q; },
      insert(p: any) { st.op = 'insert'; st.payload = p; return q; },
      upsert(p: any, o?: any) { st.op = 'upsert'; st.payload = p; st.key = o?.onConflict; return q; },
      update(p: any) { st.op = 'update'; st.payload = p; return q; },
      delete() { st.op = 'delete'; return q; },
      maybeSingle() { const r: any = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); },
      then(res: any, rej: any) { return Promise.resolve(run()).then(res, rej); },
    };
    return q;
  };
  const rpc = async (name: string, args: any) => { rpcCalls.push(name); return (opts.rpc?.[name] ?? (() => ({ data: null, error: null })))(args); };
  return { client: { from, rpc } as any, tables, order, rpcCalls };
}

// ---- word edit ratio -----------------------------------------------------------------------------------------

test('edit ratio: untouched is 0, rewritten is high, whitespace is ignored', () => {
  assert.equal(wordEditRatio('one two three', 'one two three'), 0);
  assert.equal(wordEditRatio('one two three', '  one   two\nthree  '), 0);
  assert.equal(wordEditRatio('', ''), 0);
  assert.equal(wordEditRatio('one two three', ''), 100);
  assert.equal(wordEditRatio('', 'one two'), 100);
  assert.equal(wordEditRatio('a b c d', 'w x y z'), 100);
});
test('edit ratio counts a change, an insert and a delete as one word each', () => {
  assert.equal(wordEditRatio('a b c d e f g h i j', 'a b c d e f g h i X'), 10); // 1 of 10 changed
  assert.equal(wordEditRatio('a b c d e f g h i j', 'a b c d e f g h i j k'), 9); // 1 added to 11 words
  assert.equal(wordEditRatio('a b c d e f g h i j', 'a b c d e f g h i'), 10); // 1 removed
});
test('heavy edit is strictly more than 40 percent: exactly 40 is not heavy, 44 is', () => {
  const base = Array.from({ length: 25 }, (_, i) => `w${i}`);
  const change = (n: number) => base.map((w, i) => (i < n ? `X${i}` : w)).join(' ');
  assert.equal(wordEditRatio(base.join(' '), change(10)), 40);
  assert.equal(isHeavyEdit(40), false);
  assert.equal(wordEditRatio(base.join(' '), change(11)), 44);
  assert.equal(isHeavyEdit(44), true);
});
test('edit ratio stays fast and bounded on huge input', () => {
  const big = Array.from({ length: 5000 }, (_, i) => `w${i}`).join(' ');
  const t = Date.now();
  const r = wordEditRatio(big, big.split(' ').reverse().join(' '));
  assert.ok(r >= 0 && r <= 100); assert.ok(Date.now() - t < 3000);
});

// ---- measuring ---------------------------------------------------------------------------------------------------

test('only published posts with an AI draft and no measurement yet are measured', async () => {
  const db = makeDb({ posts: [
    { id: 'p1', status: 'published', content: 'a b c d', original_content: 'a b c d', edit_ratio: null },     // measure: 0
    { id: 'p2', status: 'published', content: 'a b X X', original_content: 'a b c d', edit_ratio: null },     // measure: 50
    { id: 'p3', status: 'draft', content: 'changed', original_content: 'a b c d', edit_ratio: null },          // a draft: never
    { id: 'p4', status: 'published', content: 'typed myself', original_content: null, edit_ratio: null },      // no AI draft: never
    { id: 'p5', status: 'published', content: 'a', original_content: 'b', edit_ratio: 7 },                     // already measured: leave
  ] });
  const r = await measureEdits(db.client);
  assert.equal(r.measured, 2);
  const by = (id: string) => db.tables.posts.find(p => p.id === id).edit_ratio;
  assert.equal(by('p1'), 0); assert.equal(by('p2'), 50);
  assert.equal(by('p3'), null); assert.equal(by('p4'), null); assert.equal(by('p5'), 7);
});

// ---- the nightly run ---------------------------------------------------------------------------------------------

const signalRows = [person({ id: 'u1', heavyEdits30: 3 }), person({ id: 'u2', suspended: true }), person({ id: 'u3', status: 'past_due' })];
const nightlyDb = (rpc: Record<string, (a: any) => any> = {}, extra: any = {}) =>
  makeDb({ admin_settings: [], ...extra }, { rpc: { admin_user_signals: () => ({ data: signalRows, error: null }), admin_build_cohort_weekly: () => ({ data: 33, error: null }), admin_build_ai_quality: () => ({ data: 26, error: null }), ...rpc } });

test('the nightly run stores a health row per active person, segment counts, and the outcome', async () => {
  resetInsightsCache(); const db = nightlyDb();
  const r = await runNightly(db.client, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(db.tables.user_health_daily.map(x => x.user_id).sort(), ['u1', 'u3']); // the suspended person is left out
  assert.ok(db.tables.user_health_daily.every(x => x.day === '2026-12-23'));
  assert.equal(db.tables.segment_counts_daily.length, SEGMENTS.length);
  assert.equal(db.tables.segment_counts_daily.find(x => x.segment_key === 'payment_failing').count, 1);
  assert.equal(db.tables.segment_counts_daily.find(x => x.segment_key === 'heavy_editors').count, 1);
  assert.equal(db.tables.admin_settings.find(x => x.key === 'nightly_last_run').value.ok, true);
});
test('running the nightly job twice in a day does not duplicate rows', async () => {
  resetInsightsCache(); const db = nightlyDb();
  await runNightly(db.client, NOW); await runNightly(db.client, NOW + 3600_000);
  assert.equal(db.tables.user_health_daily.length, 2); assert.equal(db.tables.segment_counts_daily.length, SEGMENTS.length);
});
test('one failing step does not stop the others, and the failure is recorded', async () => {
  resetInsightsCache(); const db = nightlyDb({ admin_build_cohort_weekly: () => ({ data: null, error: { message: 'cohort sql broke' } }) });
  const r = await runNightly(db.client, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.steps.cohorts.ok, false); assert.match(String(r.steps.cohorts.error), /cohort sql broke/);
  assert.equal(r.steps.health.ok, true); assert.equal(r.steps.ai_quality.ok, true); assert.equal(r.steps.purge.ok, true);
  assert.equal(db.tables.admin_settings.find(x => x.key === 'nightly_last_run').value.steps.cohorts.ok, false);
});
test('old snapshots are purged, recent ones kept', async () => {
  resetInsightsCache();
  const db = nightlyDb({}, { user_health_daily: [{ user_id: 'old', day: '2026-05-01' }, { user_id: 'new', day: '2026-12-01' }], segment_counts_daily: [{ day: '2025-10-01', segment_key: 'x', count: 1 }, { day: '2026-12-01', segment_key: 'x', count: 1 }] });
  await runNightly(db.client, NOW);
  assert.ok(!db.tables.user_health_daily.some(x => x.user_id === 'old')); assert.ok(db.tables.user_health_daily.some(x => x.user_id === 'new'));
  assert.ok(!db.tables.segment_counts_daily.some(x => x.day === '2025-10-01')); assert.ok(db.tables.segment_counts_daily.some(x => x.day === '2026-12-01' && x.segment_key === 'x'));
});
test('Run now writes the audit entry first, and if that fails nothing runs', async () => {
  resetInsightsCache(); const ok = nightlyDb();
  await runNightlyAsAdmin(ok.client, ctx);
  assert.equal(ok.order[0], 'insert:admin_audit_log'); assert.equal(ok.tables.admin_audit_log[0].action, 'nightly.run');
  resetInsightsCache(); const bad = makeDb({}, { failInsert: ['admin_audit_log'], rpc: { admin_user_signals: () => ({ data: signalRows, error: null }) } });
  await assert.rejects(() => runNightlyAsAdmin(bad.client, ctx), /Audit log write failed/);
  assert.deepEqual(bad.rpcCalls, []); assert.equal((bad.tables.user_health_daily || []).length, 0);
});

// ---- segments and the editable threshold ----------------------------------------------------------------------

test('heavy editors: the bar defaults to 3 and follows the setting', () => {
  const s = seg('heavy_editors');
  assert.equal(s.match(person({ heavyEdits30: 2 }), NOW), false);
  assert.equal(s.match(person({ heavyEdits30: 3 }), NOW), true);
  assert.equal(s.match(person({}), NOW), false);
  assert.equal(s.match(person({ heavyEdits30: 3 }), NOW, { heavyEditorMin: 5 }), false);
  assert.equal(s.match(person({ heavyEdits30: 5 }), NOW, { heavyEditorMin: 5 }), true);
  assert.match(s.describe!({ heavyEditorMin: 5 }), /5 or more published posts/);
});
test('thumbs down and NPS detractor segments have exact boundaries', () => {
  assert.equal(seg('thumbs_down_repeat').match(person({ thumbsDown30: 1 }), NOW), false);
  assert.equal(seg('thumbs_down_repeat').match(person({ thumbsDown30: 2 }), NOW), true);
  assert.equal(seg('nps_detractors').match(person({ npsScore: 6 }), NOW), true);
  assert.equal(seg('nps_detractors').match(person({ npsScore: 7 }), NOW), false);
  assert.equal(seg('nps_detractors').match(person({ npsScore: 0 }), NOW), true);
  assert.equal(seg('nps_detractors').match(person({ npsScore: null }), NOW), false);
  assert.equal(seg('nps_detractors').match(person({}), NOW), false);
});
test('changing the heavy editor bar is validated, audited first, and read back', async () => {
  for (const bad of [0, 51, -1, 2.5, 'abc', '', null, undefined, '1e2', NaN]) {
    const db = makeDb(); await assert.rejects(() => setHeavyEditorMin(db.client, ctx, { min: bad }), (e: any) => e.status === 400, `rejects ${String(bad)}`);
    assert.equal((db.tables.admin_settings || []).length, 0); assert.equal((db.tables.admin_audit_log || []).length, 0);
  }
  const db = makeDb({ admin_settings: [{ key: 'heavy_editor_min', value: { min: 3 } }] });
  const r = await setHeavyEditorMin(db.client, ctx, { min: '5' });
  assert.equal(r.heavyEditorMin, 5);
  assert.deepEqual(db.order.slice(0, 2), ['insert:admin_audit_log', 'upsert:admin_settings']);
  assert.deepEqual(db.tables.admin_audit_log[0].details, { from: 3, to: 5 }); assert.equal(db.tables.admin_audit_log[0].action, 'segments.heavy_editor_min');
  assert.equal((await loadInsightsConfig(db.client)).heavyEditorMin, 5);
});
test('if the audit write fails the bar is not changed', async () => {
  const db = makeDb({ admin_settings: [{ key: 'heavy_editor_min', value: { min: 3 } }] }, { failInsert: ['admin_audit_log'] });
  await assert.rejects(() => setHeavyEditorMin(db.client, ctx, { min: 9 }), /Audit log write failed/);
  assert.equal(db.tables.admin_settings[0].value.min, 3);
});
test('a bad stored setting falls back to 3 instead of breaking the page', async () => {
  for (const v of [{ min: 0 }, { min: 'x' }, { min: 999 }, null, {}]) {
    assert.equal((await loadInsightsConfig(makeDb({ admin_settings: [{ key: 'heavy_editor_min', value: v }] }).client)).heavyEditorMin, 3);
  }
});
test('the segments summary reports the setting, the new segments and the 30 day trend', async () => {
  resetInsightsCache();
  const db = makeDb({ admin_settings: [{ key: 'heavy_editor_min', value: { min: 2 } }],
    segment_counts_daily: [{ day: '2026-12-21', segment_key: 'payment_failing', count: 1 }, { day: '2026-12-22', segment_key: 'payment_failing', count: 2 }, { day: '2026-10-01', segment_key: 'payment_failing', count: 9 }] },
  { rpc: { admin_user_signals: () => ({ data: [person({ id: 'a', heavyEdits30: 2 }), person({ id: 'b', heavyEdits30: 1, npsScore: 3 })], error: null }) } });
  const r: any = await segmentsSummary(db.client, NOW);
  assert.equal(r.config.heavyEditorMin, 2);
  const count = (k: string) => r.segments.find((s: any) => s.key === k).count;
  assert.equal(count('heavy_editors'), 1); assert.equal(count('nps_detractors'), 1);
  assert.match(r.segments.find((s: any) => s.key === 'heavy_editors').help, /2 or more published posts/);
  assert.deepEqual(r.trend.payment_failing, [1, 2]); // the October row is outside 30 days
});

// ---- cohorts -----------------------------------------------------------------------------------------------------

const liveRow = { cohort: '2026-12-14', size: 4, stages: { createdPost: 3, connected: 2, published: 2, paid: 1 }, retention: [{ week: 0, active: 3 }, { week: 1, active: 1 }] };
test('cohorts read the stored table by metric and mark estimated app weeks', async () => {
  const db = makeDb({ cohort_weekly: [
    { cohort_week: '2026-12-14', week_offset: 0, active_posted: 3, active_app: 4, published: 2, app_tracked: false, built_at: '2026-12-23T03:10:00Z' },
    { cohort_week: '2026-12-14', week_offset: 1, active_posted: 1, active_app: 2, published: 1, app_tracked: true, built_at: '2026-12-23T03:10:00Z' },
  ] }, { rpc: { admin_cohorts: () => ({ data: [liveRow], error: null }) } });
  const app: any = await cohorts(db.client, { weeks: 8, metric: 'app' }, NOW);
  assert.equal(app.source, 'stored'); assert.equal(app.metric, 'app');
  assert.deepEqual(app.cohorts[0].retention.map((x: any) => [x.active, x.pct, x.estimated]), [[4, 100, true], [2, 50, false]]);
  const posted: any = await cohorts(db.client, { weeks: 8 }, NOW);
  assert.deepEqual(posted.cohorts[0].retention.map((x: any) => [x.active, x.estimated]), [[3, false], [1, false]]);
  const pub: any = await cohorts(db.client, { weeks: 8, metric: 'published' }, NOW);
  assert.deepEqual(pub.cohorts[0].retention.map((x: any) => x.active), [2, 1]);
});
test('cohorts fall back to live numbers when nothing is stored, and say so', async () => {
  const db = makeDb({}, { rpc: { admin_cohorts: () => ({ data: [liveRow], error: null }) } });
  const r: any = await cohorts(db.client, { weeks: 8, metric: 'app' }, NOW);
  assert.equal(r.source, 'live'); assert.equal(r.metricApplied, 'posted');
  assert.deepEqual(r.cohorts[0].retention.map((x: any) => x.active), [3, 1]);
});

// ---- AI quality and health trend ---------------------------------------------------------------------------------

const qRow = (week: string, o: any = {}) => ({ week, drafts: 0, rated: 0, thumbs_up: 0, measured: 0, heavy_edits: 0, avg_edit_ratio: null, published: 0, published_7d: 0, cost_usd: 0, ...o });
test('a rate with fewer than 10 behind it says not enough data instead of a percentage', async () => {
  const db = makeDb({ ai_quality_weekly: [
    qRow('2026-11-30', { rated: 9, thumbs_up: 9, measured: 9, heavy_edits: 3, drafts: 9, published_7d: 5 }),
    qRow('2026-12-07', { rated: MIN_SAMPLE, thumbs_up: 7, measured: MIN_SAMPLE, heavy_edits: 4, drafts: MIN_SAMPLE, published_7d: 5, published: 4, cost_usd: 2, avg_edit_ratio: '31.5' }),
  ] });
  const r: any = await aiQuality(db.client, { weeks: 13 }, NOW);
  const [a, b] = r.series;
  assert.equal(a.thumbsUpRate, null); assert.equal(a.heavyEditRate, null); assert.equal(a.publishThroughRate, null);
  assert.equal(b.thumbsUpRate, 70); assert.equal(b.heavyEditRate, 40); assert.equal(b.publishThroughRate, 50);
  assert.equal(b.avgEditRatio, 31.5); assert.equal(b.costPerPublished, 0.5);
  assert.equal(r.totals.thumbsUpRate, 84); // 16 of 19 rated, enough behind it
});
test('recent weeks are flagged as still maturing, and a week with no posts has no cost per post', async () => {
  const db = makeDb({ ai_quality_weekly: [qRow('2026-11-30'), qRow('2026-12-14', { cost_usd: 1 }), qRow('2026-12-21')] });
  const r: any = await aiQuality(db.client, { weeks: 13 }, NOW);
  assert.deepEqual(r.series.map((x: any) => x.maturing), [false, true, true]);
  assert.equal(r.series[1].costPerPublished, null);
});
test('the health trend passes through what the database returns and when the job last ran', async () => {
  const db = makeDb({ admin_settings: [{ key: 'nightly_last_run', value: { at: '2026-12-23T03:10:00Z', ok: true, steps: {} } }] },
    { rpc: { admin_health_trend: a => ({ data: { latest: '2026-12-23', previous: '2026-12-16', days: [{ day: '2026-12-23', healthy: 1, at_risk: 0, churning: 2, new: 0 }], movers: [{ userId: 'u1', email: 'a@example.test', from: 'healthy', score: 30, tier: 'free', reasons: [] }], _days: a.p_days }, error: null }) } });
  const r: any = await healthTrend(db.client, { days: 90 });
  assert.equal(r.days, 90); assert.equal(r.series.length, 1); assert.equal(r.movers[0].from, 'healthy'); assert.equal(r.lastRun.ok, true);
  assert.equal((await healthTrend(db.client, { days: 7 })).days, 30); // only 30, 90 and 180 are offered
});
