'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('./review-policy');
const service = require('./review-service');

test('moderation transitions are exact and terminal', () => {
  assert.equal(policy.next('PENDING', 'APPROVE_REVIEW'), 'APPROVED');
  assert.equal(policy.next('PENDING', 'REJECT_REVIEW'), 'REJECTED');
  assert.equal(policy.next('APPROVED', 'HIDE_REVIEW'), 'HIDDEN');
  for (const state of ['REJECTED', 'HIDDEN']) for (const action of Object.keys(policy.ACTION_STATE))
    assert.throws(() => policy.next(state, action));
  assert.throws(() => policy.next('APPROVED', 'APPROVE_REVIEW'));
});
test('exact action reasons and operation coordinates reject extra authority', () => {
  const request = { action: 'APPROVE_REVIEW', reviewId: 'vr_abc',
    expectedRevision: 1, operationId: 'op_1234567890', reasonCode: 'MEETS_POLICY' };
  assert.deepEqual(policy.parseMutation(request), request);
  assert.throws(() => policy.parseMutation({ ...request, verifiedPurchase: true }));
  assert.throws(() => policy.parseMutation({ ...request, reasonCode: 'SPAM' }));
  assert.throws(() => policy.parseMutation({ ...request, expectedRevision: 0 }));
});
test('integer contribution accounting validates exact count and removal', () => {
  const first = policy.aggregate(null, 5, 1);
  assert.deepEqual(first, { schemaVersion: 1, sum: 5, count: 1, average: 5 });
  const second = policy.aggregate(first, 3, 1);
  assert.deepEqual(second, { schemaVersion: 1, sum: 8, count: 2, average: 4 });
  assert.deepEqual(policy.aggregate(second, 5, -1),
    { schemaVersion: 1, sum: 3, count: 1, average: 3 });
  assert.throws(() => policy.aggregate(null, 5, -1));
  assert.throws(() => policy.aggregate({ ...second, sum: 9 }, 5, 1));
  assert.throws(() => policy.aggregate({ schemaVersion: 1,
    sum: Number.MAX_SAFE_INTEGER, count: Number.MAX_SAFE_INTEGER }, 5, 1));
});
test('projection exposes no customer or purchase identifiers', () => {
  const result = policy.projection({ rating: 4, title: '', text: 'Good',
    verifiedPurchase: true, createdAt: {} }, 'vr_abc');
  assert.deepEqual(Object.keys(result).sort(), ['comment', 'createdAt', 'rating',
    'reviewId', 'reviewerName', 'schemaVersion', 'status', 'title', 'verifiedPurchase'].sort());
});
test('signed review cursor binds actor, grant, filters, page size and expiry', () => {
  const input = { status: 'PENDING', limit: 25 }; const actor = { uid: 'admin', grantVersion: 1 };
  const last = { id: 'vr_abc', seconds: 100, nanoseconds: 0 };
  const key = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const token = service.encode(input, actor, last, key, 1000);
  assert.deepEqual(service.decode({ ...input, cursor: token }, actor, key, 1001), last);
  assert.throws(() => service.decode({ ...input, limit: 10, cursor: token }, actor, key, 1001));
  assert.throws(() => service.decode({ ...input, cursor: token },
    { ...actor, grantVersion: 2 }, key, 1001));
  assert.throws(() => service.decode({ ...input, cursor: `${token}x` }, actor, key, 1001));
  assert.throws(() => service.decode({ ...input, cursor: token }, actor, key, 901000));
});
