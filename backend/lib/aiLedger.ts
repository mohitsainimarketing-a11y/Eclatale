import { AsyncLocalStorage } from 'node:async_hooks';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';

/**
 * Every Claude call goes through createAnthropic(), which writes one row per call here: who, which feature,
 * which model, tokens, searches, cost and how long it took. Nothing in this file may ever break a request.
 */

export interface AiContext { userId?: string | null; feature?: string }
const store = new AsyncLocalStorage<AiContext>();

/** Wrap an API handler so every AI call it makes can be attributed to the request. */
export function withAiContext<H extends (req: VercelRequest, res: VercelResponse) => any>(handler: H): H {
  return ((req: VercelRequest, res: VercelResponse) => store.run({}, () => handler(req, res))) as H;
}

/** Adds to the current request's context (mutates it, so it holds across awaits). No effect outside a request. */
export function setAiContext(patch: AiContext): void {
  const ctx = store.getStore();
  if (!ctx) return;
  if (patch.userId) ctx.userId = patch.userId;
  if (patch.feature && !ctx.feature) ctx.feature = patch.feature;
}
export const currentAiContext = (): AiContext => store.getStore() || {};

// Dollars per million tokens. Haiku 5.5 is the figure we verified. Anything else is a stand in until
// AI_PRICES_JSON (for example {"claude-sonnet-5-5":{"in":3,"out":15}}) says otherwise, and is marked as estimated.
const DEFAULT_PRICES: Record<string, { in: number; out: number }> = { 'claude-haiku-5-5': { in: 0.10, out: 0.50 } };
const FALLBACK_PRICE = { in: 3, out: 15 };
export const WEB_SEARCH_USD = 0.01;

function priceTable(): Record<string, { in: number; out: number }> {
  try { return { ...DEFAULT_PRICES, ...(process.env.AI_PRICES_JSON ? JSON.parse(process.env.AI_PRICES_JSON) : {}) }; }
  catch { return DEFAULT_PRICES; }
}

export interface UsageLike { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; server_tool_use?: { web_search_requests?: number } }

export function costOf(model: string, usage: UsageLike | undefined | null): { costUsd: number; priced: boolean; inputTokens: number; outputTokens: number; searches: number } {
  const u = usage || {};
  const inputTokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const outputTokens = u.output_tokens || 0;
  const searches = u.server_tool_use?.web_search_requests || 0;
  const known = priceTable()[model];
  const p = known || FALLBACK_PRICE;
  const costUsd = (inputTokens * p.in + outputTokens * p.out) / 1_000_000 + searches * WEB_SEARCH_USD;
  return { costUsd: Math.round(costUsd * 1e6) / 1e6, priced: !!known, inputTokens, outputTokens, searches };
}

let client: SupabaseClient | null = null;
function db(): SupabaseClient | null {
  if (client) return client;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  return client;
}

/** Writes one ledger row. Waits briefly so the serverless function is not frozen first, never throws. */
export async function recordUsage(model: string, usage: UsageLike | undefined | null, latencyMs: number): Promise<void> {
  try {
    const supabase = db();
    if (!supabase || !usage) return;
    const c = costOf(model, usage);
    const ctx = currentAiContext();
    const write = supabase.from('ai_usage').insert({
      user_id: ctx.userId || null, feature: (ctx.feature || 'unknown').slice(0, 60), model: String(model || 'unknown').slice(0, 80),
      input_tokens: c.inputTokens, output_tokens: c.outputTokens, searches: c.searches, cost_usd: c.costUsd, priced: c.priced, latency_ms: Math.round(latencyMs),
    });
    await Promise.race([Promise.resolve(write), new Promise(r => setTimeout(r, 1500))]);
  } catch { /* the ledger must never break a request */ }
}
