import { createHmac } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest } from '@vercel/node';
import { clientIp, rateLimited } from './adminAuth';

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|preview|facebookexternalhit|monitor|curl|wget|python-requests|axios|node-fetch|go-http/i;
// Pages that carry private links or are not part of the public site are never recorded.
const SKIP_PATH = /^\/(admin|auth|unsubscribe|e\/|api)/;

export function deviceFrom(ua: string): 'mobile' | 'tablet' | 'desktop' {
  if (/ipad|tablet|android(?!.*mobile)/i.test(ua)) return 'tablet';
  if (/mobi|iphone|android/i.test(ua)) return 'mobile';
  return 'desktop';
}

export function cleanPath(raw: unknown): string | null {
  let p = String(raw || '').trim();
  if (!p.startsWith('/')) return null;
  p = p.split('?')[0].split('#')[0].slice(0, 200);
  return SKIP_PATH.test(p) ? null : p;
}

export function refHost(raw: unknown): string | null {
  try {
    const h = new URL(String(raw || '')).hostname.replace(/^www\./, '').toLowerCase().slice(0, 100);
    return !h || h === 'eclatale.com' || h.endsWith('.eclatale.com') ? null : h;
  } catch { return null; }
}

const utm = (v: unknown) => { const s = String(v || '').trim().slice(0, 80).replace(/[^\w .:+%-]/g, ''); return s || null; };

/** One daily hash per visitor: same person, same day, same hash. Tomorrow it is different, so nobody is followed over time. */
export function visitorHash(ip: string, ua: string, now = new Date()): string {
  const secret = process.env.TRAFFIC_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || 'dev';
  return createHmac('sha256', secret).update(`${now.toISOString().slice(0, 10)}|${ip}|${ua}`).digest('hex').slice(0, 32);
}

/** Records one page view. Always answers quickly and says nothing about why a view was skipped. */
export async function recordVisit(supabase: SupabaseClient, req: VercelRequest): Promise<void> {
  if (String(req.headers['dnt'] || '') === '1' || String(req.headers['sec-gpc'] || '') === '1') return;
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOT.test(ua)) return;
  const ip = clientIp(req);
  if (rateLimited(`track:${ip}`, 120)) return;
  let body: any = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return; } }
  const path = cleanPath(body?.path);
  if (!path) return;
  await supabase.from('site_visits').insert({
    path, referrer_host: refHost(body?.referrer), utm_source: utm(body?.utm_source), utm_medium: utm(body?.utm_medium),
    utm_campaign: utm(body?.utm_campaign), device: deviceFrom(ua), visitor_hash: visitorHash(ip, ua),
  });
}

export async function trafficReport(supabase: SupabaseClient, q: Record<string, any>) {
  const days = [7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
  const { data, error } = await supabase.rpc('admin_traffic', { p_days: days });
  if (error) throw new Error(error.message);
  return { days, ...(data as object) };
}

export async function trends(supabase: SupabaseClient, q: Record<string, any>) {
  const days = [7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
  const { data, error } = await supabase.rpc('admin_daily_series', { p_days: days });
  if (error) throw new Error(error.message);
  return { days, series: data };
}

export async function purgeOldVisits(supabase: SupabaseClient, now = Date.now()): Promise<void> {
  await supabase.from('site_visits').delete().lt('created_at', new Date(now - 400 * 86_400_000).toISOString());
}
