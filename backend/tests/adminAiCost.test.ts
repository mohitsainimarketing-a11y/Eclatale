import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { costOf, withAiContext, setAiContext, currentAiContext, recordUsage } from '../lib/aiLedger';
import { flagUser, budgetLevel, checkBudget } from '../lib/adminAiCost';

test('haiku cost uses the verified price and counts cached input', () => {
  const c = costOf('claude-haiku-5-5', { input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.equal(c.costUsd, 0.1 * 2 + 0.5);
  assert.equal(c.priced, true);
});

test('web searches are charged one cent each', () => {
  assert.equal(costOf('claude-haiku-5-5', { server_tool_use: { web_search_requests: 20 } }).costUsd, 0.2);
});

test('an unknown model is charged at the fallback and marked as estimated', () => {
  const c = costOf('claude-mystery-9', { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.equal(c.priced, false); assert.equal(c.costUsd, 18);
});

test('configured prices override the defaults', () => {
  process.env.AI_PRICES_JSON = JSON.stringify({ 'claude-sonnet-5-5': { in: 1, out: 2 } });
  const c = costOf('claude-sonnet-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  delete process.env.AI_PRICES_JSON;
  assert.equal(c.costUsd, 3); assert.equal(c.priced, true);
});

test('missing or garbage usage never throws', async () => {
  assert.equal(costOf('x', undefined).costUsd, 0);
  await recordUsage('claude-haiku-5-5', undefined, 10);
});

test('the request context holds across awaits and never leaks between requests', async () => {
  const seen: any[] = [];
  const handler = withAiContext(async (_req: any, _res: any) => {
    setAiContext({ feature: 'generate' });
    await new Promise(r => setTimeout(r, 5));
    setAiContext({ userId: 'user-a' });
    await new Promise(r => setTimeout(r, 5));
    setAiContext({ feature: 'later-should-not-override' });
    seen.push(currentAiContext());
  });
  const other = withAiContext(async () => { setAiContext({ userId: 'user-b', feature: 'refine' }); await new Promise(r => setTimeout(r, 8)); seen.push(currentAiContext()); });
  await Promise.all([handler({} as any, {} as any), other({} as any, {} as any)]);
  const a = seen.find(s => s.userId === 'user-a'), b = seen.find(s => s.userId === 'user-b');
  assert.deepEqual(a, { feature: 'generate', userId: 'user-a' });
  assert.deepEqual(b, { feature: 'refine', userId: 'user-b' });
  assert.deepEqual(currentAiContext(), {});
});

test('paid users who cost more than they pay are flagged; free heavy users are flagged separately', () => {
  assert.equal(flagUser('individual', 25, 30).flag, 'loss');
  assert.equal(flagUser('individual', 3, 30).flag, null);
  assert.equal(flagUser('free', 2, 30).flag, 'free_heavy');
  assert.equal(flagUser('free', 0.4, 30).flag, null);
  assert.equal(flagUser('individual', 19, 7).revenue, 4.43);
});

test('budget levels', () => { assert.equal(budgetLevel(5, 10), 0); assert.equal(budgetLevel(8, 10), 80); assert.equal(budgetLevel(10, 10), 100); });

function fakeBudget(spend: number, budget: number | null, alerted?: { day: string; level: number }) {
  const sent: string[] = [];
  const upserts: any[] = [];
  const from = (t: string) => {
    const c: any = { select: () => c, eq: () => c, gte: () => c, limit: async () => ({ data: [{ cost_usd: spend }] }),
      maybeSingle: async () => ({ data: t === 'admin_settings' ? (c._key === 'ai_budget' ? (budget ? { value: { dailyUsd: budget } } : null) : (alerted ? { value: alerted } : null)) : null }),
      upsert: async (r: any) => { upserts.push(r); return { error: null }; }, then: (r: any) => r({ data: [{ id: 'a1' }] }) };
    c.eq = (_col: string, v: any) => { c._key = v; return c; };
    return c;
  };
  return { sent, upserts, client: { from, auth: { admin: { getUserById: async () => ({ data: { user: { email: 'admin@example.com' } } }) } } } as any };
}

test('no budget set means no check', async () => { assert.equal((await checkBudget(fakeBudget(50, null).client) as any).checked, false); });
test('under 80 percent sends nothing', async () => { assert.equal((await checkBudget(fakeBudget(5, 10).client) as any).alerted, false); });
test('an alert already sent at this level today is not sent again', async () => {
  const day = new Date().toISOString().slice(0, 10);
  assert.equal((await checkBudget(fakeBudget(9, 10, { day, level: 80 }).client) as any).alerted, false);
});
