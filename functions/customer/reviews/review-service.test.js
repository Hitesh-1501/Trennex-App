'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { submission, target, recovery, reviewId } = require('./review-service');

test('review requests reject untrusted fields, invalid ratings and media', () => {
  const valid = { orderId: 'order_1', itemId: '1', operationId: 'op_abcdefghijk',
    rating: 5, title: ' Good ', text: '  Great\n item  ' };
  assert.deepEqual(submission(valid), { ...valid, title: 'Good', text: 'Great item' });
  for (const payload of [
    { ...valid, rating: 0 }, { ...valid, rating: 5.5 },
    { ...valid, verifiedPurchase: true }, { ...valid, moderationStatus: 'APPROVED' },
    { ...valid, media: ['https://example.test/photo.jpg'] },
    { ...valid, text: '<script>alert(1)</script>' },
    { ...valid, text: 'x'.repeat(2001) }, { ...valid, title: 'x'.repeat(121) },
  ]) assert.throws(() => submission(payload), { code: 'invalid-argument' });
  assert.throws(() => target({ orderId: 'o', itemId: '1', productId: 'p' }));
  assert.throws(() => recovery({ operationId: 'short' }));
});

test('review identity is deterministic per actor and purchased item', () => {
  assert.equal(reviewId('buyer', 'order', '1'), reviewId('buyer', 'order', '1'));
  assert.notEqual(reviewId('buyer', 'order', '1'), reviewId('buyer', 'order', '2'));
  assert.notEqual(reviewId('buyer', 'order', '1'), reviewId('other', 'order', '1'));
});
