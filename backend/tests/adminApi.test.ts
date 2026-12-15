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
