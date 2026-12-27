import Anthropic from '@anthropic-ai/sdk';
import { recordUsage } from './aiLedger';
import { guardAiCall } from './aiGuard';

/**
 * Shared Anthropic client factory.
 *
 * Claude 5.x models run a hidden reasoning pass before the first word unless it is
 * turned off. For writing, rewriting and JSON tasks that pass added 3 to 5 seconds of
 * dead time per call and no quality we need. Every call made through this client has
 * thinking disabled by default. A caller can still pass its own `thinking` to override.
 *
 * Every call is also written to the AI usage ledger (tokens, cost, time, feature, user).
 */
export function createAnthropic(): Anthropic {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const messages = client.messages as any;
  const create = messages.create.bind(messages);
  const stream = messages.stream.bind(messages);
  messages.create = async (body: any, options?: any) => {
    const verdict = await guardAiCall();
    if (!verdict.allowed) throw Object.assign(new Error(verdict.message), { status: 429, code: 'ai_cap_reached' });
    const started = Date.now();
    const result = await create({ thinking: { type: 'disabled' }, ...body }, options);
    if (!body?.stream) await recordUsage(String(body?.model || result?.model || 'unknown'), result?.usage, Date.now() - started);
    return result;
  };
  messages.stream = (body: any, options?: any) => {
    const started = Date.now();
    const s = stream({ thinking: { type: 'disabled' }, ...body }, options);
    try { s.on?.('finalMessage', (m: any) => { void recordUsage(String(body?.model || m?.model || 'unknown'), m?.usage, Date.now() - started); }); } catch { /* ignore */ }
    return s;
  };
  return client;
}
