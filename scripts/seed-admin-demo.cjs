#!/usr/bin/env node
/**
 * Fills a NON PRODUCTION Supabase project with realistic fake data for the admin dashboard:
 * fake users (example.test addresses), posts, emails, page views, inbox messages and data requests.
 *
 *   node scripts/seed-admin-demo.cjs                       show the plan, change nothing (dry run)
 *   node scripts/seed-admin-demo.cjs --apply --users=2000  create the data
 *   node scripts/seed-admin-demo.cjs --cleanup             remove everything this script created
 *
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the TEST project in the environment.
 * It refuses to run against the production project, with or without flags.
 */
const path = require('path');
const { createClient } = require(path.join(__dirname, '..', 'backend', 'node_modules', '@supabase', 'supabase-js'));

const PRODUCTION_REF = 'suacpplgbqhupktlmhrt';
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const num = (n, d) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? Math.max(1, parseInt(a.split('=')[1], 10) || d) : d; };

const url = process.env.SUPABASE_URL || '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const USERS = Math.min(num('users', 200), 10000);
const apply = flag('apply');
const cleanup = flag('cleanup');

if (url.includes(PRODUCTION_REF)) { console.error('Refusing to run: SUPABASE_URL is the production project. Point it at a test project or a Supabase branch.'); process.exit(1); }
if (!url || !key) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for a test project first.'); process.exit(1); }

// Same numbers every run, so screenshots and tests are repeatable.
let seed = 20261219;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

const FIRST = ['Ava', 'Noah', 'Mia', 'Liam', 'Zoe', 'Ethan', 'Isla', 'Lucas', 'Nora', 'Owen', 'Ruby', 'Leo', 'Maya', 'Jack', 'Priya', 'Arjun', 'Sofia', 'Marco', 'Aisha', 'Hiro'];
const LAST = ['Brooks', 'Chen', 'Patel', 'Nguyen', 'Smith', 'Garcia', 'Kim', 'Singh', 'Lopez', 'Tremblay', 'Okafor', 'Rossi', 'Weber', 'Silva', 'Khan'];
const TOPICS = ['Hiring lessons', 'Product launch notes', 'Remote team habits', 'Pricing experiment', 'Customer story', 'Lessons from a failed campaign', 'Founder routine'];
const SOURCES = ['linkedin.com', 'google.com', 'news.ycombinator.com', 'producthunt.com', 'x.com', null, null, null];
const PATHS = ['/', '/pricing', '/tools', '/blog', '/tools/hook-generator', '/blog/linkedin-hooks', '/contact'];

async function main() {
  const db = createClient(url, key, { auth: { persistSession: false } });
  if (cleanup) {
    let page = 1, removed = 0;
    for (;;) {
      const { data } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      const users = (data?.users || []).filter(u => (u.email || '').endsWith('@example.test') && (u.email || '').startsWith('seed-user-'));
      for (const u of users) { await db.auth.admin.deleteUser(u.id); removed++; }
      if (!data?.users?.length || data.users.length < 1000) break;
      page++;
    }
    await db.from('contact_messages').delete().like('email', 'seed-user-%@example.test');
    await db.from('data_requests').delete().like('email', 'seed-user-%@example.test');
    await db.from('site_visits').delete().like('visitor_hash', 'seed%');
    console.log(`Removed ${removed} fake users and their seeded rows.`);
    return;
  }

  console.log(`Plan: ${USERS} fake users, about ${USERS * 6} posts, ${USERS * 4} emails, ${USERS * 30} page views, 25 inbox messages, 6 data requests.`);
  if (!apply) { console.log('Dry run. Nothing was changed. Add --apply to create the data.'); return; }

  const ids = [];
  for (let i = 1; i <= USERS; i++) {
    const email = `seed-user-${i}@example.test`;
    const { data, error } = await db.auth.admin.createUser({ email, password: `Seed-${Math.floor(rnd() * 1e9)}-Aa1!`, email_confirm: true });
    if (error) { console.error(`User ${i}: ${error.message}`); continue; }
    const created = daysAgo(Math.floor(rnd() * 120));
    const paid = rnd() < 0.18;
    const { error: pe } = await db.from('profiles').upsert({
      id: data.user.id, first_name: pick(FIRST), last_name: pick(LAST), company_name: `Seed Company ${i}`,
      created_at: created, last_active_at: rnd() < 0.7 ? daysAgo(Math.floor(rnd() * 40)) : null,
      subscription_tier: paid ? 'individual' : 'free', subscription_status: paid ? 'active' : 'free',
    });
    if (pe) { console.error(`Profile ${i}: ${pe.message}`); continue; }
    ids.push({ id: data.user.id, email });
    if (i % 100 === 0) console.log(`  users ${i}/${USERS}`);
  }

  const chunk = async (table, rows, size = 500) => { for (let i = 0; i < rows.length; i += size) { const { error } = await db.from(table).insert(rows.slice(i, i + size)); if (error) { console.error(`${table}: ${error.message}`); return; } } };

  const posts = [], emails = [];
  for (const u of ids) {
    const n = Math.floor(rnd() * 12);
    for (let k = 0; k < n; k++) {
      const r = rnd();
      posts.push({ user_id: u.id, content: `Demo post about ${pick(TOPICS)}. Seeded for screenshots.`, topic: pick(TOPICS), status: r < 0.35 ? 'published' : 'draft',
        published_at: r < 0.35 ? daysAgo(Math.floor(rnd() * 60)) : null, ...(r > 0.9 ? { schedule_status: pick(['scheduled', 'needs_approval', 'cancelled']), scheduled_for: new Date(Date.now() + 86400000 * Math.floor(rnd() * 7)).toISOString() } : {}) });
    }
    for (let k = 0; k < 4; k++) emails.push({ user_id: u.id, email_type: pick(['welcome', 'monday_brief', 'reengagement', 'weekly_digest']), sent_to: u.email, status: rnd() < 0.96 ? 'sent' : 'failed', sent_at: daysAgo(Math.floor(rnd() * 45)), metadata: {} });
  }
  await chunk('posts', posts); await chunk('email_log', emails);

  const visits = [];
  for (let i = 0; i < USERS * 30; i++) {
    visits.push({ created_at: daysAgo(rnd() * 60), path: pick(PATHS), referrer_host: pick(SOURCES), device: pick(['mobile', 'mobile', 'desktop', 'tablet']),
      utm_source: rnd() < 0.15 ? 'linkedin' : null, utm_medium: rnd() < 0.15 ? 'social' : null, utm_campaign: rnd() < 0.15 ? 'launch' : null, visitor_hash: `seed${Math.floor(rnd() * USERS * 4)}` });
  }
  await chunk('site_visits', visits, 1000);

  const msgs = [];
  for (let i = 0; i < 25 && ids[i]; i++) msgs.push({ name: `Seed Person ${i + 1}`, email: ids[i].email, subject: pick(['Billing question', 'Cannot connect LinkedIn', 'Feature idea', 'Hello']), message: 'This is a seeded demo message for screenshots.', status: rnd() < 0.6 ? 'new' : 'handled', user_id: ids[i].id, created_at: daysAgo(Math.floor(rnd() * 20)) });
  await chunk('contact_messages', msgs);
  const reqs = [];
  for (let i = 0; i < 6 && ids[i]; i++) { const at = daysAgo(Math.floor(rnd() * 35)); reqs.push({ kind: pick(['export', 'delete']), email: ids[i].email, user_id: ids[i].id, requested_at: at, due_at: new Date(new Date(at).getTime() + 30 * 86400000).toISOString() }); }
  await chunk('data_requests', reqs);
  console.log(`Done: ${ids.length} users created. Remove them any time with --cleanup.`);
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
