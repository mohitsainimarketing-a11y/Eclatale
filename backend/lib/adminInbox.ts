import type { SupabaseClient } from '@supabase/supabase-js';
import type Anthropic from '@anthropic-ai/sdk';
import { logAdminAction, type AdminContext } from './adminAuth';
import { sendRawEmail } from './emailService';
import { MODELS } from './models';
import { getDateContext } from './dateContext';
import { NO_DASH_RULE, UNIVERSAL_HUMAN_WRITING_RULES } from './writingStyles';
import { cleanPostText } from './weekPlanner';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reject = (status: number, message: string) => Object.assign(new Error(message), { status });
export const CONTACT_PER_EMAIL_PER_DAY = 5;

// ---- Public: the contact form -------------------------------------------------------------------

export async function submitContact(supabase: SupabaseClient, body: Record<string, any>) {
  if (String(body.website || '').trim()) return { ok: true }; // honeypot: bots fill this, people never see it
  const name = String(body.name || '').trim().slice(0, 120);
  const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
  const subject = String(body.subject || '').trim().slice(0, 200);
  const message = String(body.message || '').trim().slice(0, 5000);
  if (!name || !message) throw reject(400, 'Please add your name and a message.');
  if (!EMAIL.test(email)) throw reject(400, 'Please enter a valid email address.');
  // At most 5 messages from one address in 24 hours, whatever the IP, so a script cannot flood the inbox.
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count: recent } = await supabase.from('contact_messages').select('id', { count: 'exact', head: true }).ilike('email', email).gte('created_at', dayAgo);
  if ((recent || 0) >= CONTACT_PER_EMAIL_PER_DAY) throw reject(429, 'You have sent several messages already today. We will reply soon.');
  const { data: user } = await supabase.from('admin_user_directory').select('id').eq('email', email).maybeSingle();
  const { error } = await supabase.from('contact_messages').insert({ name, email, subject: subject || null, message, source: 'contact_form', user_id: (user as any)?.id || null });
  if (error) throw new Error('Could not save your message');
  return { ok: true };
}

// ---- Inbox ----------------------------------------------------------------------------------------

export async function inboxList(supabase: SupabaseClient, q: Record<string, any>) {
  const page = Math.max(0, Number(q.page) || 0);
  const size = Math.min(50, Math.max(1, Number(q.pageSize) || 25));
  let query = supabase.from('contact_messages').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(page * size, page * size + size - 1);
  if (q.status === 'new' || q.status === 'handled') query = query.eq('status', q.status);
  const { data, count, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data || []) as any[];
  // User context beside each message: who they are in the product, if they have an account.
  const emails = Array.from(new Set(rows.map(r => String(r.email).toLowerCase())));
  const ctx = new Map<string, any>();
  if (emails.length) {
    const { data: users } = await supabase.from('admin_user_directory')
      .select('id, email, first_name, subscription_tier, posts_published, created_at, last_active_at, suspended_at').in('email', emails);
    for (const u of (users || []) as any[]) ctx.set(String(u.email).toLowerCase(), u);
  }
  const { data: replies } = await supabase.from('saved_replies').select('id, title, body').order('id');
  const { count: newCount } = await supabase.from('contact_messages').select('id', { count: 'exact', head: true }).eq('status', 'new');
  return { rows: rows.map(r => ({ ...r, userContext: ctx.get(String(r.email).toLowerCase()) || null })), total: count || 0, page, pageSize: size, savedReplies: replies || [], newCount: newCount || 0 };
}

async function loadMessage(supabase: SupabaseClient, id: string) {
  if (!UUID.test(id)) throw reject(400, 'Bad message id');
  const { data } = await supabase.from('contact_messages').select('*').eq('id', id).maybeSingle();
  if (!data) throw reject(404, 'Message not found');
  return data as any;
}

export async function inboxSetStatus(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const m = await loadMessage(supabase, String(q.id));
  const status = q.status === 'handled' ? 'handled' : 'new';
  await logAdminAction(supabase, ctx, `inbox.${status}`, { type: 'message', id: m.id });
  const { error } = await supabase.from('contact_messages').update(status === 'handled' ? { status, handled_by: ctx.userId, handled_at: new Date().toISOString() } : { status, handled_by: null, handled_at: null }).eq('id', m.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** A draft only. Nothing is sent until an admin reads it, edits it, and chooses to send. */
export async function inboxDraft(anthropic: Anthropic, supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const m = await loadMessage(supabase, String(q.id));
  const { data: u } = await supabase.from('admin_user_directory').select('first_name, subscription_tier, posts_published, created_at').eq('email', m.email).maybeSingle();
  const msg = await anthropic.messages.create({
    model: MODELS.haiku, max_tokens: 500, system: `${getDateContext()}\n\n${UNIVERSAL_HUMAN_WRITING_RULES}`,
    messages: [{ role: 'user', content: `Write a short, warm, plain reply from the founder of Eclatale (an AI tool for LinkedIn posting) to this customer message. Under 90 words. Answer what they asked. If you do not know a fact, say you will check and follow up. Never promise refunds, dates or features. Do not invent account details. Sign off with just "Mohit".

Customer name: ${m.name}
${u ? `Account: ${(u as any).subscription_tier} plan, ${(u as any).posts_published} published posts.` : 'No account found for this email.'}
Subject: ${m.subject || '(none)'}
Message:
${m.message}

Reply with the email body only.
${NO_DASH_RULE}` }],
  });
  const text = (msg.content.find(b => b.type === 'text') as any)?.text || '';
  await logAdminAction(supabase, ctx, 'inbox.draft', { type: 'message', id: m.id });
  return { draft: cleanPostText(String(text)).trim() };
}

export async function inboxReply(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const m = await loadMessage(supabase, String(q.id));
  const text = cleanPostText(String(q.text || '')).trim().slice(0, 3000);
  if (text.length < 5) throw reject(400, 'The reply is empty');
  const subject = `Re: ${m.subject || 'Your message to Eclatale'}`.slice(0, 200);
  await logAdminAction(supabase, ctx, 'inbox.reply', { type: 'message', id: m.id }, { length: text.length });
  try { await sendRawEmail({ to: m.email, subject, text, replyTo: 'info@eclatale.com' }); }
  catch (e: any) { throw reject(502, `Not sent: ${String(e?.message || e).slice(0, 120)}`); }
  await supabase.from('contact_messages').update({ reply_text: text, replied_at: new Date().toISOString(), status: 'handled', handled_by: ctx.userId, handled_at: new Date().toISOString() }).eq('id', m.id);
  return { ok: true };
}

export async function savedReplyAdd(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const title = String(q.title || '').trim().slice(0, 80); const body = cleanPostText(String(q.body || '')).trim().slice(0, 3000);
  if (!title || !body) throw reject(400, 'A title and text are required');
  await logAdminAction(supabase, ctx, 'saved_reply.add', { type: 'saved_reply' }, { title });
  const { error } = await supabase.from('saved_replies').insert({ title, body });
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function savedReplyUpdate(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const id = Number(q.id);
  if (!Number.isInteger(id) || id < 1) throw reject(400, 'Bad saved reply id');
  const title = String(q.title || '').trim().slice(0, 80); const body = cleanPostText(String(q.body || '')).trim().slice(0, 3000);
  if (!title || !body) throw reject(400, 'A title and text are required');
  const { data: before } = await supabase.from('saved_replies').select('id, title').eq('id', id).maybeSingle();
  if (!before) throw reject(404, 'Saved reply not found');
  await logAdminAction(supabase, ctx, 'saved_reply.update', { type: 'saved_reply', id: String(id) }, { from: (before as any).title, to: title });
  const { error } = await supabase.from('saved_replies').update({ title, body }).eq('id', id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function savedReplyDelete(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const id = Number(q.id);
  if (!Number.isInteger(id) || id < 1) throw reject(400, 'Bad saved reply id');
  const { data: before } = await supabase.from('saved_replies').select('id, title').eq('id', id).maybeSingle();
  if (!before) throw reject(404, 'Saved reply not found');
  await logAdminAction(supabase, ctx, 'saved_reply.delete', { type: 'saved_reply', id: String(id) }, { title: (before as any).title });
  const { error } = await supabase.from('saved_replies').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

// ---- Data requests ----------------------------------------------------------------------------------

export async function requestsList(supabase: SupabaseClient, q: Record<string, any>) {
  let query = supabase.from('data_requests').select('*').order('due_at', { ascending: true }).limit(200);
  if (q.status === 'open') query = query.in('status', ['open', 'in_progress']);
  else if (q.status) query = query.eq('status', String(q.status));
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const now = Date.now();
  return { rows: ((data || []) as any[]).map(r => ({ ...r, daysLeft: Math.ceil((new Date(r.due_at).getTime() - now) / 86_400_000) })) };
}

export async function requestCreate(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  const email = String(q.email || '').trim().toLowerCase();
  const kind = q.kind === 'delete' ? 'delete' : 'export';
  if (!EMAIL.test(email)) throw reject(400, 'A valid email is required');
  const { data: u } = await supabase.from('admin_user_directory').select('id').eq('email', email).maybeSingle();
  const when = q.receivedAt ? new Date(String(q.receivedAt)) : new Date();
  if (isNaN(when.getTime()) || when.getTime() > Date.now() + 86_400_000) throw reject(400, 'Bad received date');
  await logAdminAction(supabase, ctx, 'data_request.create', { type: 'data_request' }, { kind, userFound: !!u });
  // The 30 day clock starts when the person asked, not when we logged it.
  const { error } = await supabase.from('data_requests').insert({ kind, email, user_id: (u as any)?.id || null, note: String(q.note || '').slice(0, 2000) || null, requested_at: when.toISOString(), due_at: new Date(when.getTime() + 30 * 86_400_000).toISOString() });
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function requestSetStatus(supabase: SupabaseClient, ctx: AdminContext, q: Record<string, any>) {
  if (!UUID.test(String(q.id))) throw reject(400, 'Bad request id');
  const status = String(q.status);
  if (!['open', 'in_progress', 'done', 'rejected'].includes(status)) throw reject(400, 'Unknown status');
  await logAdminAction(supabase, ctx, 'data_request.status', { type: 'data_request', id: String(q.id) }, { status });
  const done = status === 'done' || status === 'rejected';
  const { error } = await supabase.from('data_requests').update({ status, handled_by: ctx.userId, completed_at: done ? new Date().toISOString() : null }).eq('id', q.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** One person's data as JSON. Secrets (LinkedIn tokens, unsubscribe token) are never included. */
export async function exportUserData(supabase: SupabaseClient, ctx: AdminContext, userId: string) {
  if (!UUID.test(userId)) throw reject(400, 'Bad user id');
  const { data: profile } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (!profile) throw reject(404, 'User not found');
  const { unsubscribe_token: _t, ...safeProfile } = profile as any;
  const { data: au } = await supabase.auth.admin.getUserById(userId);
  const take = async (table: string, cols = '*') => ((await supabase.from(table).select(cols).eq('user_id', userId).limit(5000)).data || []);
  const [posts, emails, notifications, persona, linkedin, publishLog, analytics, draftFeedback, npsResponses, activityDays] = await Promise.all([
    take('posts'), take('email_log', 'email_type, sent_at, status'), take('notifications'), take('persona_profiles'),
    take('linkedin_connections', 'linkedin_name, linkedin_headline, linkedin_location, connected_at, token_expires_at, follower_count, connection_count'),
    take('publish_log'), take('post_analytics'),
    take('draft_feedback', 'post_id, rating, reason_tag, reason_text, surface, created_at, updated_at'),
    take('nps_prompts', 'shown_at, outcome, score, comment, responded_at'),
    take('user_activity_days', 'day, source'),
  ]);
  await logAdminAction(supabase, ctx, 'data_request.export', { type: 'user', id: userId });
  return { exportedAt: new Date().toISOString(), email: au?.user?.email || null, profile: safeProfile, posts, emailsReceived: emails, notifications, brandProfile: persona, linkedinConnection: linkedin, publishLog, postAnalytics: analytics, draftFeedback, npsResponses, appOpenDays: activityDays };
}
