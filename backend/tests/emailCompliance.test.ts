import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_EMAIL_TYPES, PREFERENCE_COLUMN, NO_UNSUBSCRIBE_TYPES, TRANSACTIONAL_TYPES, KNOWN_UNSUBSCRIBE_TYPES,
  unsubscribeTypeFor, unsubscribeColumns, mailingAddress, addressLineHtml, addressLineText,
  demoUnsubscribeToken, verifyDemoUnsubscribeToken,
} from '../lib/emailPolicy';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('every email that carries an unsubscribe link carries one the handler accepts (welcome and free_limit used to fail)', () => {
  for (const t of ALL_EMAIL_TYPES) {
    const link = unsubscribeTypeFor(t);
    if (NO_UNSUBSCRIBE_TYPES.has(t)) { assert.equal(link, null, `${t} is an account email and carries no link`); continue; }
    assert.ok(link, `${t} is not an account email, so it needs an unsubscribe link and a switch behind it`);
    assert.ok(unsubscribeColumns(link!), `the link for ${t} (type=${link}) is refused by the unsubscribe handler`);
  }
});

test('every preference switch can be reached from an unsubscribe link', () => {
  const reachable = new Set(KNOWN_UNSUBSCRIBE_TYPES.flatMap(t => unsubscribeColumns(t)!));
  for (const col of Object.values(PREFERENCE_COLUMN)) assert.ok(reachable.has(col!), `${col} cannot be switched off by any link`);
});

test('re-engagement has its own switch, separate from post reminders', () => {
  assert.equal(PREFERENCE_COLUMN.reengagement, 'notif_reengagement');
  assert.deepEqual(unsubscribeColumns('notif_reengagement'), ['notif_reengagement']);
  assert.deepEqual(unsubscribeColumns('reengagement'), ['notif_reengagement']);
});

test('an old re-engagement link (type notif_post_reminders) also stops re-engagement, so nobody keeps getting emailed', () => {
  assert.deepEqual(unsubscribeColumns('notif_post_reminders'), ['notif_post_reminders', 'notif_reengagement']);
});

test('unknown types and inherited object keys are refused', () => {
  for (const bad of ['', 'nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(unsubscribeColumns(bad), null);
});

test('emails with no unsubscribe link are the account emails plus the billing notice, and nothing else', () => {
  assert.deepEqual([...NO_UNSUBSCRIBE_TYPES].sort(), ['confirmation', 'password_reset', 'payment_failed', 'welcome']);
  assert.deepEqual([...TRANSACTIONAL_TYPES].sort(), ['confirmation', 'password_reset']);
});

test('the footer names the sender and the mailing address, escaped, and says nothing when no address is set', () => {
  const prev = process.env.BRIEF_MAILING_ADDRESS;
  delete process.env.BRIEF_MAILING_ADDRESS;
  assert.equal(mailingAddress(), ''); assert.equal(addressLineHtml(), ''); assert.equal(addressLineText(), '');
  process.env.BRIEF_MAILING_ADDRESS = '  PO Box 123 <Main>, Toronto ON  ';
  assert.equal(mailingAddress(), 'PO Box 123 <Main>, Toronto ON');
  assert.ok(addressLineHtml().includes('Eclatale, PO Box 123 &lt;Main&gt;, Toronto ON'));
  assert.equal(addressLineText(), 'Eclatale, PO Box 123 <Main>, Toronto ON');
  if (prev === undefined) delete process.env.BRIEF_MAILING_ADDRESS; else process.env.BRIEF_MAILING_ADDRESS = prev;
});

test('the standard email shell has a slot for the address and for the unsubscribe link', () => {
  const shell = read('templates/emails/_shell.html');
  const footer = shell.slice(shell.indexOf('<!-- DEFAULT_FOOTER -->'), shell.indexOf('<!-- /DEFAULT_FOOTER -->'));
  assert.ok(footer.includes('{{UNSUB_LINE}}'));
  assert.ok(footer.includes('{{ADDRESS_LINE}}'));
  assert.ok(footer.includes('info@eclatale.com'));
});

test('every sender that builds its own footer reads the same mailing address variable and has an unsubscribe link', () => {
  const brief = read('lib/mondayBrief.ts');
  assert.ok(brief.includes('BRIEF_MAILING_ADDRESS') && /nsubscribe/.test(brief));
  const story = read('lib/briefActions.ts');
  assert.ok(story.includes('BRIEF_MAILING_ADDRESS') && story.includes('type=notif_reengagement'));
  assert.ok(!story.includes('type=notif_post_reminders'), 're-engagement links must not point at the post reminders switch');
  const news = read('lib/adminNewsletter.ts');
  assert.ok(news.includes('mailingAddress') && news.includes('unsubscribeUrl'));
});

test('the re-engagement job respects the switch on every path', () => {
  const api = read('api/intelligence.ts');
  assert.ok(/notif_reengagement === false\) continue/.test(api), 'the cron skips opted out people');
  assert.ok(/notif_reengagement === false\) return \{ ok: true, sent: false, reason: 'preference_off' \}/.test(api), 'the send function checks too');
  assert.ok(read('lib/briefActions.ts').includes("reason: 'preference_off'"), 'the story variant checks too');
  assert.equal(PREFERENCE_COLUMN.reengagement, 'notif_reengagement', 'the standard variant is gated by the same column');
});

test('demo lead unsubscribe: a signed token for one address, and nothing without a server secret', () => {
  const prev = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-secret';
  const t = demoUnsubscribeToken('Person@Example.com');
  assert.ok(t.length >= 32);
  assert.equal(verifyDemoUnsubscribeToken('person@example.com', t), true, 'case does not matter');
  assert.equal(verifyDemoUnsubscribeToken('other@example.com', t), false, 'a token is for one address only');
  assert.equal(verifyDemoUnsubscribeToken('person@example.com', t.slice(0, -1) + (t.endsWith('0') ? '1' : '0')), false);
  assert.equal(verifyDemoUnsubscribeToken('person@example.com', ''), false);
  delete process.env.CRON_SECRET;
  assert.equal(demoUnsubscribeToken('person@example.com'), '', 'no secret means no token, so no unusable link is sent');
  assert.equal(verifyDemoUnsubscribeToken('person@example.com', t), false);
  if (prev !== undefined) process.env.CRON_SECRET = prev;
});
