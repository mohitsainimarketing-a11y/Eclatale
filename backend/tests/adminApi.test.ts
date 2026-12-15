import './_env';
import test from 'node:test';
import assert from 'node:assert/strict';
import { safeSearch } from '../lib/adminApi';
import { OP_ROLES } from '../lib/adminAuth';

test('search text cannot change the shape of a filter', () => {
  assert.equal(safeSearch('a,b.eq.c)(%*'), 'a b.eq.c');
  assert.equal(safeSearch(null), '');
  assert.ok(safeSearch('x'.repeat(500)).length <= 80);
});

test('support cannot delete, cancel queue items or read the audit log', () => {
  for (const op of ['queue-cancel', 'audit-list']) assert.deepEqual(OP_ROLES[op], ['admin']);
  for (const op of ['users-list', 'user-detail', 'note-add', 'emails-list']) assert.ok(OP_ROLES[op].includes('support'));
});

import { recentMfa } from '../lib/adminAuth';
const tok = (p: object) => `h.${Buffer.from(JSON.stringify(p)).toString('base64url')}.s`;

test('role changes need a second factor entered in the last 5 minutes', () => {
  const now = 2_000_000_000_000;
  assert.equal(recentMfa(tok({ amr: [{ method: 'totp', timestamp: now / 1000 - 60 }] }), 300, now), true);
  assert.equal(recentMfa(tok({ amr: [{ method: 'totp', timestamp: now / 1000 - 3600 }] }), 300, now), false);
  assert.equal(recentMfa(tok({ amr: [{ method: 'password', timestamp: now / 1000 }] }), 300, now), false);
  assert.equal(recentMfa('garbage', 300, now), false);
});

test('destructive user actions are admin only', () => {
  for (const op of ['user-plan', 'user-suspend', 'user-unsuspend', 'user-set-role', 'user-delete', 'user-delete-preview', 'user-trial-extend'])
    assert.deepEqual(OP_ROLES[op], ['admin']);
  assert.ok(OP_ROLES['user-resend-welcome'].includes('support'));
});
