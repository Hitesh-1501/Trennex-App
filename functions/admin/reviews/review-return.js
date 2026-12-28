'use strict';

const { reviewId } = require('../../customer/reviews/review-service');
const { aggregate } = require('./review-policy');
const reviewFence = require('./review-fence');

// Called inside the order return transaction before any writes. At most fifty
// purchased items exist under the validated C7 order contract.
async function readReturnSuspensions(tx, db, order, items, at) {
  const uid = order.get('userId');
  if (typeof uid !== 'string') throw new TypeError('Invalid return owner');
  const records = [];
  for (const item of items) {
    const id = reviewId(uid, order.id, item.id);
    const ref = db.doc(`trustedCustomerReviews/${id}`);
    const snap = await tx.get(ref);
    if (!snap.exists) continue;
    const value = snap.data();
    if (value.actorUid !== uid || value.orderId !== order.id || value.itemId !== item.id)
      throw new TypeError('Review purchase evidence mismatch');
    if (value.moderationStatus !== 'APPROVED') continue;
    const product = db.doc(`products/${value.productId}`);
    const projection = db.doc(`products/${value.productId}/reviews/${id}`);
    const contribution = db.doc(`verifiedReviewContributions/${id}`);
    const [publicSnap, contributionSnap] = await Promise.all([
      tx.get(projection), tx.get(contribution)]);
    if (!publicSnap.exists || publicSnap.get('status') !== 'PUBLISHED'
        || publicSnap.get('reviewId') !== id
        || publicSnap.get('rating') !== value.rating
        || publicSnap.get('verifiedPurchase') !== true
        || !contributionSnap.exists || contributionSnap.get('state') !== 'ACTIVE'
        || contributionSnap.get('rating') !== value.rating
        || contributionSnap.get('productId') !== value.productId)
      throw new TypeError('Review accounting mismatch');
    records.push({ ref, product, projection, contribution, rating: value.rating,
      revision: value.revision, id });
  }
  const products = new Map();
  for (const record of records) if (!products.has(record.product.path)) {
    const snap = await tx.get(record.product);
    if (!snap.exists || snap.get('verifiedReviewRatingInitialized') !== true)
      throw new TypeError('Review product unavailable');
    const fence = await reviewFence.read(tx, db, record.product.id);
    products.set(record.product.path, { ref: record.product,
      rating: snap.get('verifiedReviewRating'), fence });
  }
  for (const record of records) {
    const product = products.get(record.product.path);
    product.rating = aggregate(product.rating, record.rating, -1);
  }
  return () => {
    for (const record of records) {
      tx.update(record.ref, { moderationStatus: 'HIDDEN', publicVisibility: false,
        revision: record.revision + 1, moderatedAt: at, updatedAt: at,
        moderationReasonCode: 'RETURN_STARTED' });
      tx.delete(record.projection);
      tx.update(record.contribution, { state: 'REMOVED', removedAt: at });
      tx.create(db.doc(`reviewModerationEvents/${record.id}_${order.id}`), {
        schemaVersion: 1, reviewId: record.id, action: 'HIDE_REVIEW',
        reasonCode: 'RETURN_STARTED', occurredAt: at });
    }
    for (const product of products.values()) {
      tx.update(product.ref, { verifiedReviewRating: product.rating });
      reviewFence.bump(tx, product.fence);
    }
  };
}

module.exports = { readReturnSuspensions };
