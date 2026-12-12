import test from 'node:test';
import assert from 'node:assert/strict';
import { canModify, isPublicLink } from '../api/_lib/permissions.js';

test('isPublicLink returns true only when is_personalized is explicitly false', () => {
  assert.equal(isPublicLink({ is_personalized: false }), true);
  assert.equal(isPublicLink({ is_personalized: true }), false);
  assert.equal(isPublicLink({ is_personalized: null }), false);
  assert.equal(isPublicLink({ is_personalized: undefined }), false);
  assert.equal(isPublicLink({}), false);
});

test('canModify allows anonymous and signed-in users on public links', () => {
  const publicLink = { is_personalized: false, user_id: null };
  assert.equal(canModify(publicLink, null), true);
  assert.equal(canModify(publicLink, 'user_123'), true);
});

test('canModify restricts personalized links to the authenticated owner', () => {
  const personalizedLink = { is_personalized: true, user_id: 'user_owner' };
  assert.equal(canModify(personalizedLink, 'user_owner'), true);
  assert.equal(canModify(personalizedLink, 'user_other'), false);
  assert.equal(canModify(personalizedLink, null), false);
  assert.equal(canModify(personalizedLink, ''), false);
});

test('canModify fails closed on malformed rows with null user_id or null is_personalized', () => {
  assert.equal(canModify({ is_personalized: true, user_id: null }, null), false);
  assert.equal(canModify({ is_personalized: true, user_id: null }, ''), false);
  assert.equal(canModify({ is_personalized: null, user_id: null }, null), false);
  assert.equal(canModify({ is_personalized: null, user_id: 'user_1' }, 'user_1'), true);
  assert.equal(canModify({ is_personalized: undefined, user_id: 'user_1' }, null), false);
});
