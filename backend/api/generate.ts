import { withAiContext } from '../lib/aiLedger';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import Anthropic from '@anthropic-ai/sdk';
import { createAnthropic } from '../lib/anthropicClient';
import { createClient } from '@supabase/supabase-js';
import { buildPersonaPrompt } from '../lib/personaPromptBuilder';
import { CONTENT_TYPE_INSTRUCTIONS, TONE_INSTRUCTIONS, CONTENT_LENGTH_INSTRUCTIONS, ContentLength } from '../lib/contentPrompts';
import { getWritingStyle, lengthInstruction, TALK_LENGTH_OPTIONS } from '../lib/writingStyles';
import { cachedSystem } from '../lib/promptCache';
import { getDateContext } from '../lib/dateContext';
import { getTrendContext, buildTrendPromptFragment } from '../lib/trendContext';
import { isCreditsExhaustedError, creditsExhaustedBody } from '../lib/anthropicErrors';
import { checkWeeklyPostLimit, incrementWeeklyPostCount, checkDailyGenerationLimit, recordGeneration } from '../lib/featureGates';
import { handleSendFreeLimit } from './intelligence';
import { requireUser } from '../lib/verifyAuth';
import { MODELS } from '../lib/models';
import { waitUntil } from '@vercel/functions';

const anthropic = createAnthropic();
const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export const config = { maxDuration: 60 };

async function handler(req: VercelRequest, res: VercelResponse) {
  const tStart = Date.now();
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'Missing request body' });
    const { topic, tone, contentType, styleNudge, contentLength, angleTags, structureTag } = req.body;
    // Smart Canvas angle-driven generation (Phase 2): `angle` carries the
    // style/hook/insight picked in Phase 1, `spark` is optional grounding
    // context (a URL's extracted text, or free-typed context) already
    // resolved to plain text client-side via /api/intelligence?action=fetch-url.
    const angle: { style?: string; styleId?: string; hook?: string; insight?: string } | undefined =
      req.body.angle && typeof req.body.angle === 'object' ? req.body.angle : undefined;
    const spark = typeof req.body.spark === 'string' ? req.body.spark.trim() : '';
    const researchMode = req.body.researchMode === true;
    let userId = req.body.userId;
    if (!topic || !tone || !contentType || !userId) return res.status(400).json({ error: 'Missing required fields' });
    const signedIn = await requireUser(supabase, req, userId);
    if ('error' in signedIn) return res.status(signedIn.error.status).json({ error: signedIn.error.message });
    userId = signedIn.userId;
    const length: ContentLength = CONTENT_LENGTH_INSTRUCTIONS[contentLength as ContentLength] ? contentLength : 'standard';
    // Angle-driven posts use the word-count length tiers from writingStyles.ts
    // (matches the Smart Canvas length pills exactly); non-angle callers keep
    // the legacy character-count tiers for backward compatibility.
    const useWordLength = !!angle && TALK_LENGTH_OPTIONS.some(o => o.id === contentLength);

    const t0 = Date.now();
    const marks: Record<string, number> = { auth: t0 - tStart };
    // Independent lookups run together instead of one after another.
    const [limitCheck, profileRes, personaFragment] = await Promise.all([
      checkWeeklyPostLimit(supabase, userId),
      supabase.from('profiles').select('role, domain, goals').eq('id', userId).single(),
      buildPersonaPrompt(supabase, userId),
    ]);
    if (!limitCheck.allowed) {
      return res.status(403).json({
        error: 'weekly_limit_reached',
        postsUsed: limitCheck.postsUsed,
        postsAllowed: limitCheck.postsAllowed,
        resetsAt: limitCheck.resetsAt,
        upgradeUrl: 'https://eclatale.com/pricing',
        message: `You have used all ${limitCheck.postsAllowed} of your free posts this week`,
      });
    }

    // Optional per 24 hour cap from the plan limits. With no cap set this does not read the database.
    const daily = await checkDailyGenerationLimit(supabase, userId, limitCheck.tier);
    if (!daily.allowed) {
      return res.status(429).json({
        error: 'daily_generation_limit', used: daily.used, limit: daily.limit,
        message: `You have used all ${daily.limit} of your AI generations for the last 24 hours. Please try again later.`,
      });
    }
    // Counted for every request, so a cap set later already has history, and so usage can be reported.
    void recordGeneration(supabase, userId, 'generate');

    marks.lookups = Date.now() - tStart;
    const profile = profileRes.data;
    const role = profile?.role || 'professional';
    const industry = profile?.domain || 'business';
    const goals = profile?.goals || [];
    const goalsText = goals.length > 0 ? `Their growth goals are: ${goals.join(', ')}.` : '';

    const STRUCTURE_FRAMEWORKS: Record<string, string> = {
      AIDA: 'the AIDA framework (Attention: open with a scroll-stopping hook, Interest: build curiosity, Desire: make the reader want the outcome, Action: end with a clear next step)',
      PAS: 'the PAS framework (Problem: name a real problem the reader has, Agitate: make the cost of that problem vivid, Solution: give the fix)',
      BAB: 'the Before/After/Bridge framework (Before: paint the reader\'s current state, After: paint the better state, Bridge: show how to get there)',
      PPP: 'the Problem/Promise/Proof framework (Problem: name the problem, Promise: state the outcome you\'re promising, Proof: back it with evidence or a specific result)',
    };
    const angleFragment = Array.isArray(angleTags) && angleTags.length
      ? `\nWrite this from the following angle(s): ${angleTags.join(', ')}.\n`
      : '';
    const structureFragment = structureTag && STRUCTURE_FRAMEWORKS[structureTag]
      ? `\nStructure the post using ${STRUCTURE_FRAMEWORKS[structureTag]}.\n`
      : '';

    const writingStyle = angle?.styleId ? getWritingStyle(angle.styleId) : undefined;
    const hookFragment = angle?.hook
      ? `\nOpen with or closely riff on this exact hook. Keep its energy and specificity, minor wording changes are fine: "${angle.hook}"\n`
      : '';
    const insightFragment = angle?.insight ? `\nWhy this angle resonates with this reader: ${angle.insight}\n` : '';
    // A live web search adds 5 to 7 seconds before the first word, so it only runs when
    // the caller asks for it (researchMode). Normal posts start writing immediately, and
    // "Research first" (the spark) is the route for fully researched posts.
    // Trend lookup is cache-first with a hard wait cap for the same reason.
    const researchPromise: Promise<string> = (!spark && topic && researchMode)
      ? anthropic.messages.create({
          model: MODELS.haiku,
          max_tokens: 500,
          tools: [{ type: 'web_search_20250305' as const, name: 'web_search', max_uses: 2 }],
          messages: [{ role: 'user', content: `Find 3 recent, specific, credible facts, stats, or news items about: ${topic}. Focus on data from the last 6 months. Include the source name for each finding. Return only the findings as a brief bullet list with source names.` }],
        }, { timeout: 7000, maxRetries: 0 }).then((searchRes: any) => searchRes.content
          .filter((b: any) => b.type === 'text')
          .map((b: any) => b.text)
          .join('\n')
          .trim()).catch(() => '')
      : Promise.resolve('');
    // Cached trends return instantly. On a cache miss the search keeps running while
    // the post streams and fills the cache for the next request, but we stop waiting
    // for it after 1.5s.
    const trendPromise = getTrendContext(anthropic, supabase, industry, role);
    // Keep the function alive after the response ends so a cache-miss search can finish
    // and fill the cache. Without this the search was cut off and every call missed.
    waitUntil(trendPromise.catch(() => undefined));
    const [researchText, trendResult] = await Promise.all([
      researchPromise,
      Promise.race([
        trendPromise,
        new Promise<{ trends: string[]; generatedAt: string; cached: boolean }>(r => setTimeout(() => r({ trends: [], generatedAt: new Date().toISOString(), cached: false }), 400)),
      ]),
    ]);
    marks.research = Date.now() - tStart;
    const researchFragment = researchText
      ? `\nVerified research context. You MUST use only these facts and numbers in the post. Do not invent any statistic, percentage, or figure not present here. If a number is not in this list, do not use it:\n${researchText.slice(0, 2000)}\n`
      : (!spark ? '\nNo research was provided for this post. Do not invent statistics, percentages, named studies, or quotes. Use concrete, specific details from the angle and experience instead of made-up numbers.\n' : '');

    const sparkFragment = spark
      ? `\nResearch and context that sparked this post. Ground every fact and number in this source material. Do not invent statistics not present here:\n${spark.slice(0, 4000)}\n`
      : '';

    const trendFragment = buildTrendPromptFragment(trendResult, industry);

    const dynamicContent = `${getDateContext()}

${personaFragment ? personaFragment + '\n' : ''}The person you're writing for:
- Role: ${role}
- Industry: ${industry}
${goalsText}

${trendFragment ? trendFragment + '\n' : ''}
${writingStyle ? writingStyle.prompt : (TONE_INSTRUCTIONS[tone] || TONE_INSTRUCTIONS.professional)}

${styleNudge ? `Additional instruction based on this person's own writing patterns: ${styleNudge}\n` : ''}
${angleFragment}${structureFragment}${hookFragment}${insightFragment}${sparkFragment}${researchFragment}
${CONTENT_TYPE_INSTRUCTIONS[contentType] || CONTENT_TYPE_INSTRUCTIONS['linkedin-post']}

${useWordLength ? lengthInstruction(contentLength) : (contentType === 'linkedin-post' ? CONTENT_LENGTH_INSTRUCTIONS[length] : '')}`.trim();

    // Stream the response so text appears token-by-token in the editor
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');

    marks.prompt = Date.now() - tStart;
    const stream = anthropic.messages.stream({
      model: MODELS.sonnet,
      max_tokens: 2048,
      // No hidden reasoning pass: it delays the first word and the post needs none.
      thinking: { type: 'disabled' },
      messages: [{ role: 'user', content: `Write a ${contentType.replace(/-/g, ' ')} about: ${topic}` }],
      system: cachedSystem(dynamicContent),
    });

    for await (const chunk of stream) {
      if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
        if (marks.firstToken === undefined) marks.firstToken = Date.now() - tStart;
        res.write(`data: ${JSON.stringify({ text: chunk.delta.text })}\n\n`);
      }
    }
    marks.total = Date.now() - tStart;
    try {
      const usage = (await stream.finalMessage()).usage as any;
      marks.inTok = usage.input_tokens;
      marks.cacheRead = usage.cache_read_input_tokens || 0;
      marks.cacheWrite = usage.cache_creation_input_tokens || 0;
    } catch { /* diagnostics only */ }
    // Timing breakdown for performance tuning. Clients ignore events without text.
    res.write(`data: ${JSON.stringify({ timing: marks })}\n\n`);

    await incrementWeeklyPostCount(supabase, userId);
    handleSendFreeLimit(userId).catch(err => console.error('free-limit notify failed:', err));
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (error: any) {
    console.error('Generation error:', error);
    // Once streaming has started the status line is already sent, so the
    // failure has to travel as an SSE event or the client keeps a half post.
    if (res.headersSent) {
      try {
        res.write(`data: ${JSON.stringify({ error: 'Generation stopped partway. Try again.' })}\n\n`);
        res.end();
      } catch { /* connection already closed */ }
      return;
    }
    if (isCreditsExhaustedError(error)) return res.status(503).json(creditsExhaustedBody());
    res.status(500).json({ error: error.message || 'Failed to generate content' });
  }
}

export default withAiContext(handler);
