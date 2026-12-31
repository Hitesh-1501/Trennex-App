'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const fence = require('./review-fence');
const reconciliation = require('./review-reconciliation');
const { reviewId } = require('../../customer/reviews/review-service');

const snapshot = (id, data, exists = true) => ({ id, exists,
  data: () => data, get: (key) => data?.[key] });

test('review evidence fence rejects corruption and overflow', () => {
  assert.equal(fence.nextRevision(snapshot('fence', null, false)), 1);
  assert.equal(fence.nextRevision(snapshot('fence', { schemaVersion: 1, revision: 8 })), 9);
  for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER, '8'])
    assert.throws(() => fence.nextRevision(snapshot('fence', { schemaVersion: 1, revision })));
});

test('private review identity, visibility and rating fields are validated', () => {
  const id = reviewId('buyer', 'order', 'item');
  const value = { schemaVersion: 1, actorUid: 'buyer', orderId: 'order',
    itemId: 'item', productId: 'product', verifiedPurchase: true,
    moderationStatus: 'APPROVED', rating: 5, revision: 2,
    createdAt: Timestamp.now() };
  assert.equal(reconciliation.validPrivate(snapshot(id, value), 'product').rating, 5);
  assert.throws(() => reconciliation.validPrivate(snapshot(id, { ...value,
    rating: 6 }), 'product'));
  assert.throws(() => reconciliation.validPrivate(snapshot('different', value), 'product'));
});

test('public and contribution evidence reject mismatched ratings and states', () => {
  const at = Timestamp.now();
  const value = { productId: 'product', rating: 5, title: 'Review',
    text: 'Text', createdAt: at };
  const publicValue = { schemaVersion: 1, reviewId: 'id', status: 'PUBLISHED',
    verifiedPurchase: true, rating: 5, title: 'Review', comment: 'Text',
    createdAt: at };
  reconciliation.validPublic(snapshot('id', publicValue), value);
  assert.throws(() => reconciliation.validPublic(snapshot('id', {
    ...publicValue, rating: 4 }), value));
  const contribution = { schemaVersion: 1, reviewId: 'id', productId: 'product',
    rating: 5, state: 'ACTIVE' };
  reconciliation.validContribution(snapshot('id', contribution), value, 'ACTIVE');
  assert.throws(() => reconciliation.validContribution(snapshot('id', {
    ...contribution, state: 'REMOVED' }), value, 'ACTIVE'));
});
