import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyToHtml, subscribeWithConsent, campaignSchedule, processCampaigns, renderCampaign } from '../lib/adminNewsletter';
import { submitContact } from '../lib/adminInbox';

const ctx = { userId: '00000000-0000-4000-8000-000000000001', role: 'admin' as const, ip: '1.1.1.1', userAgent: 't', token: 'x' };
const CID = '00000000-0000-4000-8000-0000000000c1';

/** Records inserts/upserts/updates so tests can see exactly what would be written or sent. */
function fake(opts: { existing?: any; campaign?: any; sendable?: number; subs?: any[] } = {}) {
  const log: { table: string; op: string; row?: any }[] = [];
  const from = (table: string) => {
    const c: any = {
      select: (_c?: string, o?: any) => { c._head = o?.head; return c; }, eq: () => c, in: () => c, not: () => c, is: () => c, or: () => c, order: () => c, limit: () => c,
      maybeSingle: async () => ({ data: table === 'newsletter_subscribers' ? (opts.existing ?? null) : table === 'newsletter_campaigns' ? opts.campaign ?? null : null }),
      single: async () => ({ data: { id: 'x' } }),
      upsert: async (row: any) => { log.push({ table, op: 'upsert', row }); return { error: null }; },
      insert: async (row: any) => { log.push({ table, op: 'insert', row }); return { error: null }; },
      update: (row: any) => { log.push({ table, op: 'update', row }); return c; },
      then: (r: any) => r({ data: table === 'newsletter_subscribers' ? (opts.subs || []) : (opts.campaign ? [opts.campaign] : []), count: opts.sendable ?? 0, error: null }),
    };
    return c;
  };
  return { log, client: { from, auth: { admin: { getUserById: async () => ({ data: { user: { email: 'admin@example.com' } } }) } } } as any };
}

test('newsletter text is escaped, so pasted markup cannot become live HTML', () => {
  const html = bodyToHtml('Hello <script>alert(1)</script>\n\nSee https://eclatale.com/blog now');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<a href="https://eclatale.com/blog"'));
});

test('consent is recorded only when the person agreed', async () => {
  const yes = fake(); await subscribeWithConsent(yes.client, { email: 'A@Example.com', consent: true, consentText: 'I agree', source: 'footer' }, '9.9.9.9');
  const up = yes.log.find(l => l.op === 'upsert')!;
  assert.equal(up.row.email, 'a@example.com'); assert.ok(up.row.consent_at); assert.equal(up.row.consent_ip, '9.9.9.9'); assert.equal(up.row.unsubscribed_at, null);

  const no = fake(); await subscribeWithConsent(no.client, { email: 'b@example.com' }, '9.9.9.9');
  const ins = no.log.find(l => l.op === 'insert')!;
  assert.equal(ins.row.consent_at, undefined);
  assert.equal(no.log.some(l => l.op === 'upsert'), false);
});

test('an address without consent never overwrites an existing consent record', async () => {
  const f = fake({ existing: { id: 'e1' } });
  await subscribeWithConsent(f.client, { email: 'c@example.com' }, '1.1.1.1');
  assert.equal(f.log.length, 0);
});

test('sending is blocked until a mailing address is set', async () => {
  delete process.env.BRIEF_MAILING_ADDRESS;
  const f = fake({ campaign: { status: 'draft' }, sendable: 5 });
  await assert.rejects(campaignSchedule(f.client, ctx, { id: CID }), /mailing address/);
  assert.equal(f.log.some(l => l.table === 'newsletter_campaigns' && l.op === 'update'), false);
});

test('sending is blocked when nobody has consented, and only drafts can be scheduled', async () => {
  process.env.BRIEF_MAILING_ADDRESS = 'PO Box 1, Toronto';
  await assert.rejects(campaignSchedule(fake({ campaign: { status: 'draft' }, sendable: 0 }).client, ctx, { id: CID }), /consented/);
  await assert.rejects(campaignSchedule(fake({ campaign: { status: 'sent' }, sendable: 5 }).client, ctx, { id: CID }), /already/);
  const ok = fake({ campaign: { status: 'draft' }, sendable: 3 });
  assert.equal((await campaignSchedule(ok.client, ctx, { id: CID })).recipients, 3);
  delete process.env.BRIEF_MAILING_ADDRESS;
});

test('the processor sends nothing without a mailing address', async () => {
  delete process.env.BRIEF_MAILING_ADDRESS;
  const f = fake({ campaign: { id: CID, subject: 's', body: 'b', status: 'scheduled' }, subs: [{ id: 's1', email: 'x@example.com', unsubscribe_token: CID }] });
  const r: any = await processCampaigns(f.client);
  assert.equal(r.processed, 0);
  assert.equal(f.log.some(l => l.table === 'newsletter_sends'), false);
});

test('every campaign carries an unsubscribe link and the sender address', () => {
  process.env.BRIEF_MAILING_ADDRESS = 'PO Box 1, Toronto';
  const r = renderCampaign('Hi', 'Hello there', CID);
  assert.ok(r.html.includes(`token=${CID}&type=newsletter`) || r.html.includes(`token=${CID}&amp;type=newsletter`));
  assert.ok(r.text.includes('Unsubscribe:') && r.text.includes('PO Box 1'));
  delete process.env.BRIEF_MAILING_ADDRESS;
});

test('contact form: bots (honeypot) are dropped quietly, bad input is refused', async () => {
  const f = fake();
  assert.deepEqual(await submitContact(f.client, { website: 'http://spam', name: 'x', email: 'a@b.co', message: 'hi' }), { ok: true });
  assert.equal(f.log.length, 0);
  await assert.rejects(submitContact(f.client, { name: 'A', email: 'not-an-email', message: 'hi' }), /valid email/);
  await assert.rejects(submitContact(f.client, { name: '', email: 'a@b.co', message: 'hi' }), /name and a message/);
});
