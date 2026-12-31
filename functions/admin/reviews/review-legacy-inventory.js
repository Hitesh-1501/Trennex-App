'use strict';

const { FieldPath } = require('firebase-admin/firestore');
const { ID } = require('./review-policy');

const PAGE = 25;
const COLLECTIONS = new Set(['products', 'trustedCustomerReviews',
  'verifiedReviewContributions']);

function classify(collection, snap) {
  const value = snap.data();
  if (collection === 'products') {
    const legacy = ['ratingAverage', 'ratingCount', 'reviewCount']
      .some((field) => value[field] !== undefined);
    const verified = value.verifiedReviewRatingInitialized === true
      && value.verifiedReviewRating !== undefined;
    return { id: snap.id, legacy, verified,
      issue: value.verifiedReviewRatingInitialized === true && !verified
        ? 'INCOMPLETE_VERIFIED_AGGREGATE' : null };
  }
  return { id: snap.id, productId: value.productId ?? null,
    issue: !ID.test(value.productId ?? '') ? 'INVALID_PRODUCT_ID' : null };
}

async function page(db, collection, after = null) {
  if (!COLLECTIONS.has(collection) || after !== null && !ID.test(after))
    throw Error('INVALID_REVIEW_INVENTORY_REQUEST');
  let query = db.collection(collection).orderBy(FieldPath.documentId());
  if (after) query = query.startAfter(after);
  const rows = (await query.limit(PAGE + 1).get()).docs;
  return { entries: rows.slice(0, PAGE).map((snap) => classify(collection, snap)),
    nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null,
    complete: rows.length <= PAGE };
}

module.exports = { PAGE, page, classify };
