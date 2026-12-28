'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, page } = require('./review-legacy-inventory');

const snap = (id, data) => ({ id, data: () => data });

test('legacy review fields remain separate from verified evidence', () => {
  assert.deepEqual(classify('products', snap('p1', { ratingAverage: 4,
    ratingCount: 9, reviewCount: 9 })), { id: 'p1', legacy: true,
    verified: false, issue: null });
  assert.equal(classify('products', snap('p2', {
    verifiedReviewRatingInitialized: true })).issue, 'INCOMPLETE_VERIFIED_AGGREGATE');
  assert.equal(classify('trustedCustomerReviews', snap('r1', {})).issue,
    'INVALID_PRODUCT_ID');
});

test('legacy inventory rejects unknown collections and invalid cursors before reads', async () => {
  const db = { collection: () => { throw Error('READ_PERFORMED'); } };
  await assert.rejects(page(db, 'orders'), /INVALID_REVIEW_INVENTORY_REQUEST/);
  await assert.rejects(page(db, 'products', '../other'), /INVALID_REVIEW_INVENTORY_REQUEST/);
});
