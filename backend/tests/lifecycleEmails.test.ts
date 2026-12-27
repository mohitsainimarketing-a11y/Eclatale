import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
process.env.SUPABASE_URL ||= 'http://localhost.test'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'k';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runLifecycleEmails, formatEndDate } = require('../lib/lifecycleEmails');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ALL_EMAIL_TYPES, NO_UNSUBSCRIBE_TYPES, SERVICE_NOTICE_TYPES, unsubscribeTypeFor, unsubscribeColumns, lifecycleEmailsEnabled } = require('../lib/emailPolicy');

const NOW = new Date('2026-12-26T12:00:00Z');
const hrs = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();
const rows = [
  { id: 'a', first_name: 'Ana', status: 'trialing', trial_ends_at: hrs(48), stripe_subscription_id: 'sub_a', deleted_at: null, suspended_at: null },
  { id: 'b', first_name: null, status: 'trialing', trial_ends_at: hrs(71), stripe_subscription_id: 'sub_b', deleted_at: null, suspended_at: null },
  { id: 'c', first_name: 'Cy', status: 'trialing', trial_ends_at: hrs(100), stripe_subscription_id: 'sub_c', deleted_at: null, suspended_at: null },   // too far off
  { id: 'd', first_name: 'Di', status: 'trialing', trial_ends_at: hrs(-2), stripe_subscription_id: 'sub_d', deleted_at: null, suspended_at: null },   // already over
  { id: 'e', first_name: 'Ed', status: 'active', trial_ends_at: hrs(30), stripe_subscription_id: 'sub_e', deleted_at: null, suspended_at: null },    // paying
  { id: 'f', first_name: 'Flo', status: 'trialing', trial_ends_at: hrs(30), stripe_subscription_id: 'sub_f', deleted_at: '2026-12-01', suspended_at: null }, // deleted
  { id: 'g', first_name: 'Gus', status: 'trialing', trial_ends_at: hrs(30), stripe_subscription_id: 'sub_g', deleted_at: null, suspended_at: '2026-12-01' }, // suspended
];
function fakeDb(emails: Record<string, string | null> = {}) {
  const filters: ((r: any) => boolean)[] = [];
  const q: any = { select: () => q, limit: () => q,
    eq: (c: string, v: any) => { filters.push(r => (c === 'subscription_status' ? r.status : r[c]) === v); return q; },
    is: (c: string, v: any) => { filters.push(r => r[c] === v); return q; },
    gt: (c: string, v: any) => { filters.push(r => r[c] > v); return q; },
    lte: (c: string, v: any) => { filters.push(r => r[c] <= v); return q; },
    then: (ok: any, bad: any) => Promise.resolve({ data: rows.filter(r => filters.every(f => f(r))) }).then(ok, bad) };
  return { from: () => q, auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: id in emails ? emails[id] : `${id}@x.test` } } }) } } } as any;
}

test('with no mailing address nothing is sent and nothing is even queried', async () => {
  const calls: string[] = [];
  const r = await runLifecycleEmails(fakeDb(), NOW, async (id: string) => { calls.push(id); return { sent: true }; }, () => false);
  assert.deepEqual(calls, []); assert.equal(r.enabled, false); assert.equal(r.sent, 0);
});
test('only people still trialing, not deleted or suspended, whose trial ends within 72 hours are told', async () => {
  const calls: string[] = [];
  const r = await runLifecycleEmails(fakeDb(), NOW, async (id: string) => { calls.push(id); return { sent: true }; }, () => true);
  assert.deepEqual(calls.sort(), ['a', 'b']); assert.equal(r.sent, 2); assert.equal(r.considered, 2);
});
test('the send is keyed on the subscription, so a second run cannot tell them twice', async () => {
  const keys: string[] = [];
  await runLifecycleEmails(fakeDb(), NOW, async (_i: string, _e: string, _n: string, _d: string, key: string) => { keys.push(key); return { sent: true }; }, () => true);
  assert.deepEqual(keys.sort(), ['trial:sub_a', 'trial:sub_b']);
});
test('an already sent reply counts as skipped, a missing address is skipped, a throw does not stop the rest', async () => {
  const r = await runLifecycleEmails(fakeDb({ a: null }), NOW, async (id: string) => { if (id === 'b') throw new Error('smtp down'); return { sent: false, reason: 'already_sent' }; }, () => true);
  assert.equal(r.sent, 0); assert.equal(r.skipped, 1); assert.equal(r.failed, 1);
});
test('the first name falls back to there, and the end date reads as a weekday and day in UTC', async () => {
  const names: string[] = [];
  await runLifecycleEmails(fakeDb(), NOW, async (_i: string, _e: string, n: string) => { names.push(n); return { sent: true }; }, () => true);
  assert.deepEqual(names.sort(), ['Ana', 'there']);
  assert.equal(formatEndDate('2026-12-28T23:30:00Z'), 'Monday, Dec 28');
});
test('the gate follows the mailing address variable', () => {
  const was = process.env.BRIEF_MAILING_ADDRESS;
  process.env.BRIEF_MAILING_ADDRESS = ''; assert.equal(lifecycleEmailsEnabled(), false);
  process.env.BRIEF_MAILING_ADDRESS = '   '; assert.equal(lifecycleEmailsEnabled(), false);
  process.env.BRIEF_MAILING_ADDRESS = 'PO Box 1, Toronto ON'; assert.equal(lifecycleEmailsEnabled(), true);
  if (was === undefined) delete process.env.BRIEF_MAILING_ADDRESS; else process.env.BRIEF_MAILING_ADDRESS = was;
});
test('payment failed has no switch or unsubscribe link, trial ending has the plan notices switch', () => {
  assert.ok(ALL_EMAIL_TYPES.includes('payment_failed') && ALL_EMAIL_TYPES.includes('trial_ending'));
  assert.equal(unsubscribeTypeFor('payment_failed'), null); assert.ok(SERVICE_NOTICE_TYPES.has('payment_failed')); assert.ok(NO_UNSUBSCRIBE_TYPES.has('payment_failed'));
  assert.equal(unsubscribeTypeFor('trial_ending'), 'notif_plan_notices'); assert.ok(unsubscribeColumns('trial_ending'));
});
test('both senders check the gate before sending, and the new templates have no dashes, emoji, arrows or entities', () => {
  const svc = fs.readFileSync(path.join(__dirname, '../lib/emailService.ts'), 'utf8');
  for (const fn of ['sendPaymentFailed', 'sendTrialEnding']) assert.match(svc, new RegExp(`function ${fn}[\\s\\S]{0,400}lifecycleEmailsEnabled\\(\\)`), fn);
  for (const f of ['payment-failed.html', 'trial-ending.html']) {
    const html = fs.readFileSync(path.join(__dirname, '../templates/emails', f), 'utf8');
    const text = html.replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(html, /[\u2013\u2014\u2192\u2022]|&mdash;|&ndash;|&rarr;|&bull;|[\u{1F300}-\u{1FAFF}]/u, f);
    assert.doesNotMatch(text, /;/, `${f} prose has no semicolons`);
    assert.match(html, /\{\{ctaUrl\}\}/);
  }
});
