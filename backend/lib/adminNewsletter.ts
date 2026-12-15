import type { SupabaseClient } from '@supabase/supabase-js';
import { logAdminAction, type AdminContext } from './adminAuth';
import { renderInShell, sendRawEmail } from './emailService';
import { cleanPostText } from './weekPlanner';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
const SITE = 'https://eclatale.com';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** Plain text in, safe HTML out: paragraphs, line breaks, and https links. Nothing else is allowed through. */
export function bodyToHtml(text: string): string {
  return text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean).map(p => {
    const html = esc(p).replace(/\n/g, '<br>').replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" style="color:#7c5cfc;">$1</a>');
    return `<p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#2d2640;">${html}</p>`;
  }).join('\n');
}

export const mailingAddress = () => (process.env.BRIEF_MAILING_ADDRESS || '').trim();

export function unsubscribeUrl(token: string) { return `${SITE}/unsubscribe?token=${token}&type=newsletter`; }

export function renderCampaign(subject: string, body: string, token: string) {
  const address = mailingAddress();
  const footer = `<p style="margin:0 0 6px;">You get this because you subscribed to the Eclatale newsletter.</p>
<p style="margin:0 0 6px;"><a href="${unsubscribeUrl(token)}" style="color:#9a92ad;">Unsubscribe</a></p>
<p style="margin:0;">Eclatale, Toronto, Ontario, Canada${address ? `, ${esc(address)}` : ''}</p>`;
  const html = renderInShell(subject, bodyToHtml(body), footer);
  const text = `${body}\n\n--\nYou get this because you subscribed to the Eclatale newsletter.\nUnsubscribe: ${unsubscribeUrl(token)}\nEclatale, Toronto, Ontario, Canada${address ? `, ${address}` : ''}`;
  return { html, text };
}

// ---- Subscribers ------------------------------------------------------------------------------------

export async function subscribersList(supabase: SupabaseClient, q: Record<string, any>) {
  const page = Math.max(0, Number(q.page) || 0);
  const size = Math.min(100, Math.max(1, Number(q.pageSize) || 50));
  let query = supabase.from('newsletter_subscribers').select('id, email, source, created_at, consent_at, consent_source, consent_text, unsubscribed_at', { count: 'exact' })
    .order('created_at', { ascending: false }).range(page * size, page * size + size - 1);
  if (q.filter === 'consented') query = query.not('consent_at', 'is', null).is('unsubscribed_at', null);
  if (q.filter === 'no_consent') query = query.is('consent_at', null);
  if (q.filter === 'unsubscribed') query = query.not('unsubscribed_at', 'is', null);
  const { data, count, error } = await query;
  if (error) throw new Error(error.message);
  const head = { count: 'exact' as const, head: true };
  const n = async (p: PromiseLike<{ count: number | null }>) => (await p).count || 0;
  const [all, sendable, noConsent, unsub] = await Promise.all([
    n(supabase.from('newsletter_subscribers').select('id', head)),
    n(supabase.from('newsletter_subscribers').select('id', head).not('consent_at', 'is', null).is('unsubscribed_at', null)),
    n(supabase.from('newsletter_subscribers').select('id', head).is('consent_at', null)),
    n(supabase.from('newsletter_subscribers').select('id', head).not('unsubscribed_at', 'is', null)),
  ]);
  return { rows: data || [], total: count || 0, page, pageSize: size, counts: { all, sendable, noConsent, unsubscribed: unsub }, mailingAddressSet: !!mailingAddress() };
}

// ---- Campaigns ------------------------------------------------------------------------------------

export async function campaignsList(supabase: SupabaseClient) {
  const { data, error } = await supabase.from('newsletter_campaigns').select('*').order('created_at', { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  const rows = (data || []) as any[];
  const stats = new Map<string, { sent: number; failed: number }>();
  if (rows.length) {
    const { data: sends } = await supabase.from('newsletter_sends').select('campaign_id, status').in('campaign_id', rows.map(r => r.id)).limit(20000);
    for (const s of (sends || []) as any[]) { const t = stats.get(s.campaign_id) || { sent: 0, failed: 0 }; if (s.status === 'sent') t.sent++; else t.failed++; stats.set(s.campaign_id, t); }
  }
  return { rows: rows.map(r => ({ ...r, ...(stats.get(r.id) || { sent: 0, failed: 0 }) })), mailingAddressSet: !!mailingAddress() };
}

export async function campaignSave(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const subject = cleanPostText(String(q.subject || '')).trim().slice(0, 150);
  const body = cleanPostText(String(q.body || '')).trim().slice(0, 20000);
  if (!subject || !body) throw reject(400, 'A subject and a message are required');
  if (q.id) {
    if (!UUID.test(String(q.id))) throw reject(400, 'Bad campaign id');
    const { data: c } = await supabase.from('newsletter_campaigns').select('status').eq('id', q.id).maybeSingle();
    if (!c) throw reject(404, 'Campaign not found');
    if ((c as any).status !== 'draft') throw reject(409, 'Only drafts can be edited');
    await logAdminAction(supabase, ctx, 'newsletter.save', { type: 'campaign', id: String(q.id) });
    const { error } = await supabase.from('newsletter_campaigns').update({ subject, body }).eq('id', q.id);
    if (error) throw new Error(error.message);
    return { ok: true, id: q.id, subject, body };
  }
  const { data, error } = await supabase.from('newsletter_campaigns').insert({ subject, body, created_by: ctx.userId }).select('id').single();
  if (error) throw new Error(error.message);
  await logAdminAction(supabase, ctx, 'newsletter.create', { type: 'campaign', id: (data as any).id });
  return { ok: true, id: (data as any).id, subject, body };
}

export function campaignPreview(q: Record<string, any>) {
  const subject = cleanPostText(String(q.subject || 'Subject')).slice(0, 150);
  return { html: renderCampaign(subject, cleanPostText(String(q.body || '')), '00000000-0000-4000-8000-000000000000').html };
}

export async function campaignTest(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  if (!UUID.test(String(q.id))) throw reject(400, 'Bad campaign id');
  const { data: c } = await supabase.from('newsletter_campaigns').select('subject, body').eq('id', q.id).maybeSingle();
  if (!c) throw reject(404, 'Campaign not found');
  const { data: au } = await supabase.auth.admin.getUserById(ctx.userId);
  const to = au?.user?.email;
  if (!to) throw reject(404, 'No email on your account');
  await logAdminAction(supabase, ctx, 'newsletter.test', { type: 'campaign', id: String(q.id) });
  const r = renderCampaign(`[Test] ${(c as any).subject}`, (c as any).body, '00000000-0000-4000-8000-000000000000');
  try { await sendRawEmail({ to, subject: `[Test] ${(c as any).subject}`, html: r.html, text: r.text }); }
  catch (e: any) { throw reject(502, `Test not sent: ${String(e?.message || e).slice(0, 120)}`); }
  return { ok: true };
}

async function sendableCount(supabase: SupabaseClient) {
  return (await supabase.from('newsletter_subscribers').select('id', { count: 'exact', head: true }).not('consent_at', 'is', null).is('unsubscribed_at', null)).count || 0;
}

export async function campaignSchedule(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  if (!UUID.test(String(q.id))) throw reject(400, 'Bad campaign id');
  const { data: c } = await supabase.from('newsletter_campaigns').select('status').eq('id', q.id).maybeSingle();
  if (!c) throw reject(404, 'Campaign not found');
  if ((c as any).status !== 'draft') throw reject(409, 'This campaign was already scheduled or sent');
  // Canadian anti spam law needs the sender's mailing address in every commercial email.
  if (!mailingAddress()) throw reject(409, 'Set a mailing address (BRIEF_MAILING_ADDRESS) before sending. A PO box or virtual mailbox works. Test sends are still allowed.');
  const recipients = await sendableCount(supabase);
  if (recipients === 0) throw reject(409, 'No subscribers have consented to receive this');
  const when = q.scheduledFor ? new Date(String(q.scheduledFor)) : new Date();
  if (isNaN(when.getTime())) throw reject(400, 'Bad schedule time');
  if (!q.scheduledFor) when.setTime(Date.now());
  await logAdminAction(supabase, ctx, 'newsletter.schedule', { type: 'campaign', id: String(q.id) }, { recipients, scheduledFor: when.toISOString() });
  const { error } = await supabase.from('newsletter_campaigns').update({ status: 'scheduled', scheduled_for: when.toISOString() }).eq('id', q.id);
  if (error) throw new Error(error.message);
  return { ok: true, recipients };
}

export async function campaignCancel(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  if (!UUID.test(String(q.id))) throw reject(400, 'Bad campaign id');
  await logAdminAction(supabase, ctx, 'newsletter.cancel', { type: 'campaign', id: String(q.id) });
  const { data, error } = await supabase.from('newsletter_campaigns').update({ status: 'cancelled' }).eq('id', q.id).in('status', ['scheduled', 'sending']).select('id');
  if (error) throw new Error(error.message);
  if (!(data || []).length) throw reject(409, 'Only scheduled or sending campaigns can be cancelled');
  return { ok: true };
}

/**
 * Runs from the scheduler every few minutes. Sends to consenting, still subscribed people who have not had
 * this campaign yet, re-checking each person just before sending, and stops at the time budget.
 */
export async function processCampaigns(supabase: SupabaseClient, budgetMs = 45_000) {
  const started = Date.now();
  if (!mailingAddress()) return { processed: 0, note: 'No mailing address set, nothing sent' };
  const { data: due } = await supabase.from('newsletter_campaigns').select('id, subject, body, status')
    .or(`status.eq.sending,and(status.eq.scheduled,scheduled_for.lte.${new Date().toISOString()})`).order('scheduled_for', { ascending: true }).limit(3);
  let sent = 0; let failed = 0;
  for (const c of (due || []) as any[]) {
    await supabase.from('newsletter_campaigns').update({ status: 'sending', started_at: new Date().toISOString() }).eq('id', c.id).eq('status', 'scheduled');
    const { data: already } = await supabase.from('newsletter_sends').select('subscriber_id').eq('campaign_id', c.id).limit(50000);
    const done = new Set(((already || []) as any[]).map(a => a.subscriber_id));
    const { data: subs } = await supabase.from('newsletter_subscribers').select('id, email, unsubscribe_token').not('consent_at', 'is', null).is('unsubscribed_at', null).limit(5000);
    let outOfTime = false;
    for (const s of (subs || []) as any[]) {
      if (done.has(s.id)) continue;
      if (Date.now() - started > budgetMs) { outOfTime = true; break; }
      const { data: fresh } = await supabase.from('newsletter_subscribers').select('unsubscribed_at').eq('id', s.id).maybeSingle();
      if ((fresh as any)?.unsubscribed_at) continue;
      const { data: still } = await supabase.from('newsletter_campaigns').select('status').eq('id', c.id).maybeSingle();
      if ((still as any)?.status === 'cancelled') { outOfTime = true; break; }
      const r = renderCampaign(c.subject, c.body, s.unsubscribe_token);
      try {
        await sendRawEmail({ to: s.email, subject: c.subject, html: r.html, text: r.text, unsubscribeUrl: unsubscribeUrl(s.unsubscribe_token) });
        await supabase.from('newsletter_sends').insert({ campaign_id: c.id, subscriber_id: s.id, status: 'sent' }); sent++;
      } catch (e: any) {
        await supabase.from('newsletter_sends').insert({ campaign_id: c.id, subscriber_id: s.id, status: 'failed', error: String(e?.message || e).slice(0, 200) }); failed++;
      }
    }
    if (!outOfTime) await supabase.from('newsletter_campaigns').update({ status: 'sent', finished_at: new Date().toISOString() }).eq('id', c.id).eq('status', 'sending');
    if (Date.now() - started > budgetMs) break;
  }
  return { processed: (due || []).length, sent, failed };
}

/** Public: someone ticked the box and subscribed. Consent is only recorded when the form says they agreed. */
export async function subscribeWithConsent(supabase: SupabaseClient, body: Record<string, any>, ip: string) {
  const email = String(body.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw reject(400, 'Valid email required');
  const source = String(body.source || '').trim().slice(0, 80);
  if (body.consent === true) {
    const { error } = await supabase.from('newsletter_subscribers').upsert({
      email, ...(source ? { source } : {}), consent_at: new Date().toISOString(), consent_text: String(body.consentText || '').slice(0, 300) || null,
      consent_source: source || 'website', consent_ip: ip.slice(0, 64), unsubscribed_at: null,
    }, { onConflict: 'email' });
    if (error) throw new Error('Subscribe failed');
  } else {
    // No agreement recorded: keep the address if it is new, but it can never be emailed.
    const { data: existing } = await supabase.from('newsletter_subscribers').select('id').eq('email', email).maybeSingle();
    if (!existing) await supabase.from('newsletter_subscribers').insert({ email, ...(source ? { source } : {}) });
  }
  return { ok: true };
}

export async function unsubscribeNewsletter(supabase: SupabaseClient, token: string) {
  if (!UUID.test(token)) return { ok: false, error: 'Invalid or expired unsubscribe link' };
  const { data } = await supabase.from('newsletter_subscribers').update({ unsubscribed_at: new Date().toISOString() }).eq('unsubscribe_token', token).select('id');
  return (data || []).length ? { ok: true, unsubscribedFrom: 'newsletter' } : { ok: false, error: 'Invalid or expired unsubscribe link' };
}
