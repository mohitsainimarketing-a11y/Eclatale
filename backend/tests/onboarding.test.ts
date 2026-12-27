import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps, summarize } from '../lib/onboarding';

const none = { hasName: false, hasVoice: false, hasDraft: false, liConnected: false, hasPublished: false };

test('a brand new person has five steps, none done, and starts with their profile', () => {
  const s = summarize(none);
  assert.equal(s.total, 5); assert.equal(s.doneCount, 0); assert.equal(s.complete, false); assert.equal(s.next, 'profile');
});
test('the next step is the first one not done, even when later ones are', () => {
  const s = summarize({ ...none, hasName: true, hasDraft: true });
  assert.equal(s.doneCount, 2); assert.equal(s.next, 'voice');
});
test('all done means complete with nothing next', () => {
  const s = summarize({ hasName: true, hasVoice: true, hasDraft: true, liConnected: true, hasPublished: true });
  assert.equal(s.complete, true); assert.equal(s.next, null); assert.equal(s.doneCount, 5);
});
test('each step links to a real app page and the copy has no dashes', () => {
  for (const st of buildSteps(none)) {
    assert.match(st.href, /^\/[a-z-]+$/);
    assert.doesNotMatch(st.label + st.hint, /[\u2013\u2014]/);
  }
});
