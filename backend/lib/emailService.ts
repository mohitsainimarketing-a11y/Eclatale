import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

import { type EmailType, PREFERENCE_COLUMN, TRANSACTIONAL_TYPES, NO_UNSUBSCRIBE_TYPES, unsubscribeTypeFor, addressLineHtml, demoUnsubscribeToken, lifecycleEmailsEnabled } from './emailPolicy';

const API_BASE = 'https://api.eclatale.com';

const TEMPLATE_FILE: Record<EmailType, string> = {
  confirmation: 'confirmation.html',
  password_reset: 'password-reset.html',
  welcome: 'welcome.html',
  digest: 'weekly-digest.html',
  free_limit: 'free-limit.html',
  reengagement: 'reengagement.html',
  industry_briefing: 'industry-briefing.html',
  payment_failed: 'payment-failed.html',
  trial_ending: 'trial-ending.html',
};

const SUBJECTS: Record<EmailType, string> = {
  confirmation: "Confirm your Eclatale account ✉️",
  password_reset: "Reset your Eclatale password 🔑",
  welcome: "Welcome to Eclatale! Here's how to get started 🚀",
  digest: 'Your Eclatale brand update this week 📊',
  free_limit: "You've used all your free posts this week ⚡",
  reengagement: 'Your personal brand is waiting 👋',
  industry_briefing: "What's working this week",
  payment_failed: 'Your Eclatale payment did not go through',
  trial_ending: 'Your Eclatale trial ends soon',
};

// Which switch controls which email, and which emails carry an unsubscribe link, lives in emailPolicy.ts.

const FROM_NOREPLY = process.env.GMAIL_FROM_NOREPLY || 'hello@eclatale.com';
const FROM_HELLO = process.env.GMAIL_FROM_HELLO || 'hello@eclatale.com';

let transactionalTransport: nodemailer.Transporter | null = null;
let marketingTransport: nodemailer.Transporter | null = null;

function getTransport(emailType: EmailType): { transport: nodemailer.Transporter; from: string } {
  const host = process.env.GMAIL_SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.GMAIL_SMTP_PORT || 587);

  if (TRANSACTIONAL_TYPES.has(emailType)) {
    if (!transactionalTransport) {
      transactionalTransport = nodemailer.createTransport({
        host, port, secure: false,
        auth: { user: FROM_NOREPLY, pass: process.env.GMAIL_NOREPLY_PASSWORD },
      });
    }
    return { transport: transactionalTransport, from: FROM_NOREPLY };
  }

  if (!marketingTransport) {
    marketingTransport = nodemailer.createTransport({
      host, port, secure: false,
      auth: { user: FROM_HELLO, pass: process.env.GMAIL_HELLO_PASSWORD },
    });
  }
  return { transport: marketingTransport, from: FROM_HELLO };
}

const templateCache = new Map<string, string>();

function loadFile(relPath: string): string {
  const cached = templateCache.get(relPath);
  if (cached) return cached;
  const full = path.join(__dirname, '../templates/emails', relPath);
  const content = fs.readFileSync(full, 'utf-8');
  templateCache.set(relPath, content);
  return content;
}

function fillTemplate(html: string, vars: Record<string, string>): string {
  return html.replace(/\{\{(\w+)\}\}/g, (_, key) => (key in vars ? vars[key] : ''));
}

function renderEmail(emailType: EmailType, bodyVars: Record<string, string>, shellVars: Record<string, string>): string {
  const bodyTemplate = loadFile(TEMPLATE_FILE[emailType]);
  const body = fillTemplate(bodyTemplate, bodyVars);
  const shellTemplate = loadFile('_shell.html');
  return fillTemplate(shellTemplate, { ...shellVars, BODY: body });
}

async function getUnsubscribeToken(userId: string): Promise<string> {
  const { data } = await supabase.from('profiles').select('unsubscribe_token').eq('id', userId).maybeSingle();
  return data?.unsubscribe_token || '';
}

/** Suspended and deleted accounts get no email at all. */
async function accountPaused(userId: string): Promise<boolean> {
  const { data } = await supabase.from('profiles').select('suspended_at, deleted_at').eq('id', userId).maybeSingle();
  return !!((data as any)?.suspended_at || (data as any)?.deleted_at);
}

async function shouldSend(userId: string, emailType: EmailType): Promise<boolean> {
  if (await accountPaused(userId)) return false;
  const column = PREFERENCE_COLUMN[emailType];
  if (!column) return true; // transactional / no dedicated toggle yet
  const { data } = await supabase.from('profiles').select(column).eq('id', userId).maybeSingle();
  const value = (data as any)?.[column];
  return value !== false; // default opted-in when null/absent
}

async function logEmail(userId: string, emailType: EmailType, sentTo: string, status: 'sent' | 'failed' | 'skipped', metadata: Record<string, unknown> = {}) {
  await supabase.from('email_log').insert({ user_id: userId, email_type: emailType, sent_to: sentTo, status, metadata });
}

async function send(
  userId: string,
  emailType: EmailType,
  to: string,
  subject: string,
  bodyVars: Record<string, string>,
  dedupeKey?: string
): Promise<{ sent: boolean; reason?: string }> {
  if (!(await shouldSend(userId, emailType))) {
    await logEmail(userId, emailType, to, 'skipped', { reason: 'preference_off' });
    return { sent: false, reason: 'preference_off' };
  }
  if (dedupeKey) {
    const { data: done } = await supabase.from('email_log').select('id').eq('user_id', userId).eq('email_type', emailType).eq('status', 'sent').eq('metadata->>key', dedupeKey).limit(1);
    if (done && done.length) return { sent: false, reason: 'already_sent' };
  }

  let unsubLine = '';
  let headers: Record<string, string> | undefined;
  const unsubType = unsubscribeTypeFor(emailType);
  if (unsubType && !NO_UNSUBSCRIBE_TYPES.has(emailType)) {
    const token = await getUnsubscribeToken(userId);
    const unsubscribeUrl = `https://eclatale.com/unsubscribe?token=${token}&type=${unsubType}`;
    unsubLine = ` &middot; <a href="${unsubscribeUrl}" style="color:#9a92ad;">Unsubscribe</a>`;
    // One click unsubscribe (RFC 8058), the same header the Monday Brief sends.
    headers = { 'List-Unsubscribe': `<${API_BASE}/api/email/unsubscribe?token=${token}&type=${unsubType}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
  }
  const html = renderEmail(emailType, bodyVars, { subject, UNSUB_LINE: unsubLine, ADDRESS_LINE: addressLineHtml() });

  const { transport, from } = getTransport(emailType);
  try {
    await transport.sendMail({ from: `"Eclatale" <${from}>`, to, subject, html, ...(headers ? { headers } : {}) });
    await logEmail(userId, emailType, to, 'sent', dedupeKey ? { key: dedupeKey } : {});
    return { sent: true };
  } catch (error: any) {
    await logEmail(userId, emailType, to, 'failed', { error: String(error?.message || error) });
    return { sent: false, reason: String(error?.message || error) };
  }
}

export async function sendConfirmationEmail(userId: string, email: string, firstName: string, confirmationUrl: string) {
  return send(userId, 'confirmation', email, SUBJECTS.confirmation, { firstName, ctaUrl: confirmationUrl });
}

export async function sendPasswordResetEmail(userId: string, email: string, firstName: string, resetUrl: string) {
  return send(userId, 'password_reset', email, SUBJECTS.password_reset, { firstName, ctaUrl: resetUrl });
}

export async function sendWelcomeEmail(userId: string, email: string, firstName: string) {
  return send(userId, 'welcome', email, `Welcome to Eclatale, ${firstName}! Here's how to get started 🚀`, {
    firstName,
    ctaUrl: 'https://eclatale.com/dashboard',
  });
}

export interface DigestStats {
  postsCount: number;
  streak: number;
  growthScore: number;
}

export async function sendWeeklyDigest(
  userId: string,
  email: string,
  firstName: string,
  stats: DigestStats,
  topicSuggestions: string[],
  tip: string
) {
  const topicsHtml = topicSuggestions.map(t => `
    <tr><td style="padding:0 0 10px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #efeafc;border-radius:12px;">
        <tr><td style="padding:14px 16px;">
          <p style="margin:0 0 8px 0;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1A1A2E;font-weight:600;">${escapeHtml(t)}</p>
          <a href="https://eclatale.com/create?topic=${encodeURIComponent(t)}" style="font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:12px;color:#7C5CFC;text-decoration:none;font-weight:700;">Write about this &rarr;</a>
        </td></tr>
      </table>
    </td></tr>`).join('');

  return send(userId, 'digest', email, `${firstName}, your Eclatale brand update this week 📊`, {
    postsCount: String(stats.postsCount),
    streak: String(stats.streak),
    growthScore: String(stats.growthScore),
    topicsHtml,
    tipOfWeek: tip,
    ctaUrl: 'https://eclatale.com/create',
  });
}

export interface IndustryBriefingAngle { style: string; hook: string; }

export async function sendIndustryBriefing(
  userId: string,
  email: string,
  firstName: string,
  data: {
    domain: string;
    postsThisWeek: number;
    postsLastWeek: number;
    currentStreak: number;
    trendingTopics: { topic: string }[];
    formatInsight: string;
    opportunityText: string;
    opportunityStyleSlug: string;
    angles: IndustryBriefingAngle[];
    postingFrequency: number;
  }
) {
  const trendingTopicsHtml = data.trendingTopics.map(t => `
    <tr><td style="padding:0 0 8px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #efeafc;border-radius:12px;">
        <tr><td style="padding:12px 16px;">
          <p style="margin:0;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#1A1A2E;font-weight:600;">${escapeHtml(t.topic)}</p>
        </td></tr>
      </table>
    </td></tr>`).join('');

  const anglesHtml = data.angles.map(a => `
    <tr><td style="padding:0 0 10px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #efeafc;border-radius:12px;">
        <tr><td style="padding:14px 16px;">
          <p style="margin:0 0 6px 0;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:10px;color:#7C5CFC;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;">${escapeHtml(a.style)}</p>
          <p style="margin:0 0 8px 0;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1A1A2E;">${escapeHtml(a.hook)}</p>
          <a href="https://eclatale.com/create" style="font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:12px;color:#7C5CFC;text-decoration:none;font-weight:700;">Write this &rarr;</a>
        </td></tr>
      </table>
    </td></tr>`).join('');

  const streakDisplay = data.currentStreak > 0 ? `${data.currentStreak}d 🔥` : '0d';
  const streakLabel = data.currentStreak > 0 ? 'current streak' : 'streak reset, restart this week?';

  return send(userId, 'industry_briefing', email, `What's working in ${data.domain} this week, ${firstName}`, {
    domain: data.domain,
    postsThisWeek: String(data.postsThisWeek),
    postsLastWeek: String(data.postsLastWeek),
    streakDisplay,
    streakLabel,
    trendingTopicsHtml,
    formatInsight: data.formatInsight,
    opportunityText: data.opportunityText,
    opportunityCtaUrl: `https://eclatale.com/create/talk?style=${encodeURIComponent(data.opportunityStyleSlug)}`,
    anglesHtml,
    postingFrequency: String(data.postingFrequency),
    ctaUrl: 'https://eclatale.com/create',
  });
}

export async function sendFreeLimit(userId: string, email: string, firstName: string) {
  return send(userId, 'free_limit', email, `${firstName}, you've used all your free posts this week ⚡`, {
    firstName,
    ctaUrl: 'https://eclatale.com/#pricing',
  });
}

/** Billing notice. Sent once per failed invoice, and only when a mailing address is set. */
export async function sendPaymentFailed(userId: string, email: string, firstName: string, key: string) {
  if (!lifecycleEmailsEnabled()) { await logEmail(userId, 'payment_failed', email, 'skipped', { reason: 'no_mailing_address' }); return { sent: false, reason: 'no_mailing_address' }; }
  return send(userId, 'payment_failed', email, SUBJECTS.payment_failed, { firstName, ctaUrl: 'https://eclatale.com/settings' }, key);
}

/** Trial reminder. Sent once per subscription, and only when a mailing address is set. */
export async function sendTrialEnding(userId: string, email: string, firstName: string, endDate: string, key: string) {
  if (!lifecycleEmailsEnabled()) { await logEmail(userId, 'trial_ending', email, 'skipped', { reason: 'no_mailing_address' }); return { sent: false, reason: 'no_mailing_address' }; }
  return send(userId, 'trial_ending', email, SUBJECTS.trial_ending, { firstName, endDate, ctaUrl: 'https://eclatale.com/settings' }, key);
}

export async function sendReengagement(
  userId: string,
  email: string,
  firstName: string,
  stats: { lastPostDate: string; streak: number; growthScore: number }
) {
  return send(userId, 'reengagement', email, `${firstName}, your personal brand is waiting 👋`, {
    firstName,
    lastPostDate: stats.lastPostDate,
    streak: String(stats.streak),
    growthScore: String(stats.growthScore),
    ctaUrl: 'https://eclatale.com/create',
  });
}

/**
 * Sends an already-rendered marketing email (HTML plus plain text) through the
 * hello@ transport and logs it. Used by the Monday Brief, which builds its own
 * body. The caller handles preference checks.
 */
export async function sendRenderedEmail(opts: {
  userId: string; emailType: string; to: string; subject: string; html: string; text: string;
  unsubscribeUrl: string;
}): Promise<{ sent: boolean; reason?: string }> {
  if (await accountPaused(opts.userId)) return { sent: false, reason: 'account_paused' };
  const { transport, from } = getTransport('digest');
  try {
    await transport.sendMail({
      from: `"Eclatale" <${from}>`, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text,
      headers: {
        // One-click unsubscribe (RFC 8058), expected by Gmail and Yahoo for bulk senders.
        'List-Unsubscribe': `<${opts.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
    await supabase.from('email_log').insert({ user_id: opts.userId, email_type: opts.emailType, sent_to: opts.to, status: 'sent', metadata: {} });
    return { sent: true };
  } catch (error: any) {
    const reason = String(error?.message || error);
    await supabase.from('email_log').insert({ user_id: opts.userId, email_type: opts.emailType, sent_to: opts.to, status: 'failed', metadata: { error: reason } });
    return { sent: false, reason };
  }
}


/**
 * Sends one email from hello@ with no email_log row (used for the newsletter and inbox replies, which keep
 * their own records). Throws on failure so the caller can record it.
 */
export async function sendRawEmail(opts: { to: string; subject: string; html?: string; text: string; replyTo?: string; unsubscribeUrl?: string }): Promise<void> {
  const { transport, from } = getTransport('digest');
  await transport.sendMail({
    from: `"Eclatale" <${from}>`, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text,
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(opts.unsubscribeUrl ? { headers: { 'List-Unsubscribe': `<${opts.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
  });
}

/** Wraps a body in the branded shell. footerHtml replaces the default footer lines. */
export function renderInShell(subject: string, bodyHtml: string, footerHtml: string): string {
  return fillTemplate(loadFile('_shell.html'), { subject, BODY: bodyHtml, UNSUB_LINE: '', FOOTER_OVERRIDE: footerHtml })
    .replace(/<!-- DEFAULT_FOOTER -->[\s\S]*?<!-- \/DEFAULT_FOOTER -->/, () => '');
}

function escapeHtml(s: string): string {
  return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

// Standalone mailer for anonymous demo leads. No userId, no template system.
export async function sendDemoLeadEmail(email: string, firstName: string, topic: string, postContent: string): Promise<void> {
  // Honour an earlier unsubscribe, and never send a link that cannot work (no server secret means no valid token).
  const { data: suppressed } = await supabase.from('email_suppressions').select('email').eq('email', email.trim().toLowerCase()).maybeSingle();
  if (suppressed) return;
  const unsubToken = demoUnsubscribeToken(email);
  if (!unsubToken) return;
  const unsubUrl = `https://eclatale.com/unsubscribe?token=${unsubToken}&type=demo&email=${encodeURIComponent(email.trim().toLowerCase())}`;
  const oneClickUrl = `${API_BASE}/api/email/unsubscribe?token=${unsubToken}&type=demo&email=${encodeURIComponent(email.trim().toLowerCase())}`;
  const host = process.env.GMAIL_SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.GMAIL_SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host, port, secure: false,
    auth: { user: FROM_HELLO, pass: process.env.GMAIL_HELLO_PASSWORD },
  });

  const greeting = firstName ? `Hi ${escapeHtml(firstName)},` : 'Hi there,';
  const postHtml = escapeHtml(postContent).replace(/\n/g, '<br>');
  const subject = `Your LinkedIn post is ready, plus 3 free posts/week on Eclatale`;

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9f5ff;font-family:'Helvetica Neue',Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9f5ff;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:560px;" cellpadding="0" cellspacing="0">
        <!-- Logo -->
        <tr><td style="padding-bottom:24px;text-align:center;">
          <span style="font-size:24px;font-weight:900;background:linear-gradient(135deg,#7C5CFC,#c084fc);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text;">Eclatale</span>
        </td></tr>
        <!-- Card -->
        <tr><td style="background:#ffffff;border-radius:16px;padding:32px;border:1px solid #efeafc;">
          <p style="margin:0 0 16px;font-size:16px;color:#1A1A2E;">${greeting}</p>
          <p style="margin:0 0 24px;font-size:15px;color:#5a5280;line-height:1.6;">Here's the LinkedIn post you generated about <strong style="color:#1A1A2E;">"${escapeHtml(topic)}"</strong>:</p>
          <!-- Post preview -->
          <div style="background:#f9f5ff;border-left:3px solid #7C5CFC;border-radius:0 12px 12px 0;padding:20px 20px 20px 24px;margin-bottom:28px;">
            <p style="margin:0;font-size:14px;color:#1A1A2E;line-height:1.7;white-space:pre-wrap;">${postHtml}</p>
          </div>
          <p style="margin:0 0 8px;font-size:15px;color:#5a5280;line-height:1.6;">This is a generic demo post. On Eclatale, every post is generated in <em>your</em> authentic voice, learned from your own writing samples.</p>
          <p style="margin:0 0 28px;font-size:15px;color:#5a5280;line-height:1.6;"><strong style="color:#1A1A2E;">Free plan: 3 AI posts per week. No credit card. Takes 3 minutes to set up.</strong></p>
          <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:50px;background:linear-gradient(135deg,#7C5CFC,#c084fc);">
            <a href="https://eclatale.com/signup" style="display:inline-block;padding:14px 32px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:50px;">Start Free on Eclatale &rarr;</a>
          </td></tr></table>
        </td></tr>
        <!-- Footer -->
        <tr><td style="padding:20px 0 0;text-align:center;">
          <p style="margin:0;font-size:12px;color:#9a92ad;">You received this because you tried the Eclatale LinkedIn demo.
          &middot; <a href="${unsubUrl}" style="color:#9a92ad;">Unsubscribe</a></p>
          ${addressLineHtml()}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  try {
    await transport.sendMail({ from: `"Eclatale" <${FROM_HELLO}>`, to: email, subject, html,
      headers: { 'List-Unsubscribe': `<${oneClickUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
  } catch {
    // Fire-and-forget, so do not throw
  }
}
