import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { submitContact, savedReplyUpdate, savedReplyDelete, CONTACT_PER_EMAIL_PER_DAY } from '../lib/adminInbox';

const ctx: any = { userId: 'admin1', role: 'admin', ip: '1.1.1.1', userAgent: 'x', token: 't' };

function fake(opts: { recent?: number; reply?: any; auditError?: boolean } = {}) {
  const calls: string[] = []; const inserts: any[] = [];
  const from = (table: string) => {
    const c: any = {
      select: (_cols?: string, o?: any) => { if (o?.head) return { ilike: () => ({ gte: async () => ({ count: opts.recent ?? 0 }) }) }; return c; },
      eq: () => c, ilike: () => c, maybeSingle: async () => ({ data: table === 'saved_replies' ? (opts.reply ?? null) : null }),
      insert: async (r: any) => { calls.push(`insert:${table}`); inserts.push([table, r]); return { error: table === 'admin_audit_log' && opts.auditError ? { message: 'audit down' } : null }; },
      update: () => ({ eq: async () => { calls.push(`update:${table}`); return { error: null }; } }),
      delete: () => ({ eq: async () => { calls.push(`delete:${table}`); return { error: null }; } }),
    };
    return c;
  };
  return { client: { from } as any, calls, inserts };
}
const good = { name: 'Sam', email: 'sam@example.com', message: 'Hello there' };

test('the contact form: a filled honeypot is accepted silently and nothing is stored', async () => {
  const f = fake();
  assert.deepEqual(await submitContact(f.client, { ...good, website: 'http://spam.example' }), { ok: true });
  assert.equal(f.calls.length, 0);
});

test('the contact form stops one address after the daily limit, whatever the IP', async () => {
  const f = fake({ recent: CONTACT_PER_EMAIL_PER_DAY });
  await assert.rejects(() => submitContact(f.client, good), (e: any) => e.status === 429);
  assert.equal(f.calls.includes('insert:contact_messages'), false);
  const ok = fake({ recent: CONTACT_PER_EMAIL_PER_DAY - 1 });
  assert.deepEqual(await submitContact(ok.client, good), { ok: true });
  assert.ok(ok.calls.includes('insert:contact_messages'));
});

test('the contact form still validates the name, message and address', async () => {
  await assert.rejects(() => submitContact(fake().client, { ...good, name: '' }), (e: any) => e.status === 400);
  await assert.rejects(() => submitContact(fake().client, { ...good, message: '  ' }), (e: any) => e.status === 400);
  await assert.rejects(() => submitContact(fake().client, { ...good, email: 'nope' }), (e: any) => e.status === 400);
});

test('editing a saved reply is audited before it is written, and validates the id and text', async () => {
  for (const bad of [{ id: 'x', title: 'a', body: 'b' }, { id: 0, title: 'a', body: 'b' }, { id: 1, title: '', body: 'b' }, { id: 1, title: 'a', body: '' }]) {
    await assert.rejects(() => savedReplyUpdate(fake({ reply: { id: 1, title: 'old' } }).client, ctx, bad), (e: any) => e.status === 400);
  }
  await assert.rejects(() => savedReplyUpdate(fake().client, ctx, { id: 9, title: 'a', body: 'b' }), (e: any) => e.status === 404);
  const f = fake({ reply: { id: 1, title: 'old' } });
  await savedReplyUpdate(f.client, ctx, { id: 1, title: 'New title', body: 'New body text' });
  assert.deepEqual(f.calls, ['insert:admin_audit_log', 'update:saved_replies']);
  const bad = fake({ reply: { id: 1, title: 'old' }, auditError: true });
  await assert.rejects(() => savedReplyUpdate(bad.client, ctx, { id: 1, title: 'a', body: 'b' }));
  assert.equal(bad.calls.includes('update:saved_replies'), false, 'no audit entry, no change');
});

test('deleting a saved reply is audited first and refuses a missing one', async () => {
  const f = fake({ reply: { id: 2, title: 'Billing question' } });
  await savedReplyDelete(f.client, ctx, { id: 2 });
  assert.deepEqual(f.calls, ['insert:admin_audit_log', 'delete:saved_replies']);
  await assert.rejects(() => savedReplyDelete(fake().client, ctx, { id: 2 }), (e: any) => e.status === 404);
  await assert.rejects(() => savedReplyDelete(fake().client, ctx, { id: 'abc' }), (e: any) => e.status === 400);
});
