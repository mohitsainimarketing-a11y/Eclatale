import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * One place that decides, for every email Eclatale sends: which preference switches it off, whether it carries an
 * unsubscribe link, and what the footer must say. Pure functions only, so tests can check every email type
 * against the unsubscribe handler. A link that cannot unsubscribe anyone is worse than no link.
 */

export type EmailType = 'confirmation' | 'password_reset' | 'welcome' | 'digest' | 'free_limit' | 'reengagement' | 'industry_briefing' | 'payment_failed' | 'trial_ending';
export const ALL_EMAIL_TYPES: EmailType[] = ['confirmation', 'password_reset', 'welcome', 'digest', 'free_limit', 'reengagement', 'industry_briefing', 'payment_failed', 'trial_ending'];

export type PrefColumn = 'notif_weekly_digest' | 'notif_post_reminders' | 'notif_industry_briefing' | 'notif_reengagement' | 'notif_plan_notices';

/** The profile column that switches each optional email off. No entry means there is no switch. */
export const PREFERENCE_COLUMN: Partial<Record<EmailType, PrefColumn>> = {
  digest: 'notif_weekly_digest',
  reengagement: 'notif_reengagement',
  industry_briefing: 'notif_industry_briefing',
  free_limit: 'notif_plan_notices',
  trial_ending: 'notif_plan_notices',
};

/** Account emails sent from the no reply address. */
export const TRANSACTIONAL_TYPES = new Set<EmailType>(['confirmation', 'password_reset']);
/** Emails that carry no unsubscribe link: the account emails, and the one time welcome at signup. */
export const NO_UNSUBSCRIBE_TYPES = new Set<EmailType>(['confirmation', 'password_reset', 'welcome', 'payment_failed']);
/** Billing service notices about a paid plan. No switch and no unsubscribe link, because losing one costs the customer their plan. */
export const SERVICE_NOTICE_TYPES = new Set<EmailType>(['payment_failed']);

/** The `type` value an email's unsubscribe link carries, or null when the email has no link. */
export function unsubscribeTypeFor(t: EmailType): string | null {
  if (NO_UNSUBSCRIBE_TYPES.has(t)) return null;
  return PREFERENCE_COLUMN[t] || null;
}

/**
 * Which profile columns a link of this type switches off. Null means unknown, so the handler refuses it.
 * Links in emails sent before re-engagement got its own switch carry notif_post_reminders. Honouring that
 * link must also stop re-engagement, or someone who clicked Unsubscribe would keep getting the email.
 */
const COLUMNS: Record<string, string[]> = {
  notif_weekly_digest: ['notif_weekly_digest'], digest: ['notif_weekly_digest'],
  notif_weekly_brief: ['notif_weekly_brief'], weekly_brief: ['notif_weekly_brief'],
  notif_industry_briefing: ['notif_industry_briefing'], industry_briefing: ['notif_industry_briefing'],
  notif_reengagement: ['notif_reengagement'], reengagement: ['notif_reengagement'],
  notif_post_reminders: ['notif_post_reminders', 'notif_reengagement'],
  notif_plan_notices: ['notif_plan_notices'], free_limit: ['notif_plan_notices'], trial_ending: ['notif_plan_notices'],
};
export function unsubscribeColumns(type: string): string[] | null {
  return Object.prototype.hasOwnProperty.call(COLUMNS, type) ? COLUMNS[type] : null;
}
export const KNOWN_UNSUBSCRIBE_TYPES = Object.keys(COLUMNS);

// ---- Sender identity and mailing address (CASL) ----------------------------------------------------------

/** A PO box or virtual mailbox. Never a street address. Empty until BRIEF_MAILING_ADDRESS is set. */
export const mailingAddress = (): string => (process.env.BRIEF_MAILING_ADDRESS || '').trim();
/** Lifecycle emails (payment failed, trial ending) stay off until a mailing address exists. */
export const lifecycleEmailsEnabled = (): boolean => mailingAddress() !== '';

export function escapeHtml(s: string): string {
  return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

/** The footer line that names the sender and where to reach them by post. Empty when no address is set. */
export function addressLineHtml(): string {
  const a = mailingAddress();
  return a ? `<p style="margin:8px 0 0;font-family:'Plus Jakarta Sans',Arial,Helvetica,sans-serif;font-size:11px;line-height:1.5;color:#b8b2c9;">Eclatale, ${escapeHtml(a)}</p>` : '';
}
export function addressLineText(): string {
  const a = mailingAddress();
  return a ? `Eclatale, ${a}` : '';
}

// ---- Unsubscribe for people who are not users (demo leads) ------------------------------------------------

function demoSecret(): string { return process.env.CRON_SECRET || ''; }

/** A signed token for one address. Empty when the server secret is missing, so no unusable link is ever sent. */
export function demoUnsubscribeToken(email: string): string {
  const key = demoSecret();
  if (!key) return '';
  return createHmac('sha256', key).update(`unsubscribe:demo:${email.trim().toLowerCase()}`).digest('hex').slice(0, 40);
}

export function verifyDemoUnsubscribeToken(email: string, token: string): boolean {
  const expected = demoUnsubscribeToken(email);
  if (!expected || !token || token.length !== expected.length) return false;
  try { return timingSafeEqual(Buffer.from(expected), Buffer.from(token)); } catch { return false; }
}
