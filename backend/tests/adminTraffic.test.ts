import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPath, refHost, deviceFrom, visitorHash, recordVisit } from '../lib/adminTraffic';

const req = (over: any = {}) => ({ headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Safari', 'x-forwarded-for': '7.7.7.7', ...(over.headers || {}) }, body: over.body ?? { path: '/pricing' } }) as any;
function fake() { const rows: any[] = []; return { rows, client: { from: () => ({ insert: async (r: any) => { rows.push(r); return { error: null }; } }) } as any }; }

test('private and non public paths are never recorded, and query strings are dropped', () => {
  assert.equal(cleanPath('/unsubscribe?token=abc'), null);
  assert.equal(cleanPath('/auth/callback#access_token=x'), null);
  assert.equal(cleanPath('/admin'), null);
  assert.equal(cleanPath('/pricing?utm_source=x&email=a@b.co'), '/pricing');
  assert.equal(cleanPath('pricing'), null);
});

test('own site referrers are ignored and external ones reduce to a host', () => {
  assert.equal(refHost('https://eclatale.com/blog'), null);
  assert.equal(refHost('https://www.linkedin.com/feed/?x=secret'), 'linkedin.com');
  assert.equal(refHost('not a url'), null);
});

test('devices are told apart', () => {
  assert.equal(deviceFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 17) Mobile'), 'mobile');
  assert.equal(deviceFrom('Mozilla/5.0 (iPad; CPU OS 17)'), 'tablet');
  assert.equal(deviceFrom('Mozilla/5.0 (Windows NT 10.0) Chrome'), 'desktop');
});

test('the visitor id changes every day and never contains the ip address', () => {
  const a = visitorHash('1.2.3.4', 'ua', new Date('2026-12-14T10:00:00Z'));
  assert.equal(a, visitorHash('1.2.3.4', 'ua', new Date('2026-12-14T23:00:00Z')));
  assert.notEqual(a, visitorHash('1.2.3.4', 'ua', new Date('2026-12-15T10:00:00Z')));
  assert.ok(!a.includes('1.2.3.4'));
});

test('a normal visit is stored with no ip, and the stored row has no extra fields', async () => {
  const f = fake();
  await recordVisit(f.client, req({ body: { path: '/blog/post', referrer: 'https://news.ycombinator.com/item?id=1', utm_campaign: 'launch', ip: '9.9.9.9' } }));
  assert.equal(f.rows.length, 1);
  assert.deepEqual(Object.keys(f.rows[0]).sort(), ['device', 'path', 'referrer_host', 'utm_campaign', 'utm_medium', 'utm_source', 'visitor_hash']);
  assert.equal(f.rows[0].referrer_host, 'news.ycombinator.com');
  assert.ok(!JSON.stringify(f.rows[0]).includes('7.7.7.7') && !JSON.stringify(f.rows[0]).includes('9.9.9.9'));
});

test('Do Not Track, Global Privacy Control, bots and missing agents are all skipped', async () => {
  const f = fake();
  await recordVisit(f.client, req({ headers: { dnt: '1' } }));
  await recordVisit(f.client, req({ headers: { 'sec-gpc': '1' } }));
  await recordVisit(f.client, req({ headers: { 'user-agent': 'Googlebot/2.1' } }));
  await recordVisit(f.client, req({ headers: { 'user-agent': 'Mozilla HeadlessChrome/120' } }));
  await recordVisit(f.client, req({ headers: { 'user-agent': '' } }));
  assert.equal(f.rows.length, 0);
});

test('a text body (sent without a preflight) is parsed', async () => {
  const f = fake();
  await recordVisit(f.client, req({ body: JSON.stringify({ path: '/tools' }), headers: { 'x-forwarded-for': '8.8.4.4' } }));
  assert.equal(f.rows.length, 1);
});
