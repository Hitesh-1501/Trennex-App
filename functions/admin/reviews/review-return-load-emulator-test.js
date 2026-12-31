'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { reviewId } = require('../../customer/reviews/review-service');
const { readReturnSuspensions } = require('./review-return');

async function fixture(db, suffix, poison) {
  const order = db.doc(`orders/returnload_${suffix}`);
  const productId = `returnload_product_${suffix}`;
  const product = db.doc(`products/${productId}`);
  const now = Timestamp.now();
  const batch = db.batch();
  batch.set(order, { userId: 'returnloadbuyer', returnState: null });
  batch.set(product, { verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 250, count: 50, average: 5 } });
  for (let index = 0; index < 50; index += 1) {
    const itemId = `item${index}`;
    const id = reviewId('returnloadbuyer', order.id, itemId);
    batch.set(order.collection('items').doc(itemId), { productId });
    batch.set(db.doc(`trustedCustomerReviews/${id}`), {
      schemaVersion: 1, actorUid: 'returnloadbuyer', orderId: order.id,
      itemId, productId, rating: 5, moderationStatus: 'APPROVED',
      publicVisibility: true, revision: 2 });
    batch.set(product.collection('reviews').doc(id), {
      schemaVersion: 1, reviewId: id, status: 'PUBLISHED', rating: 5,
      verifiedPurchase: true });
    batch.set(db.doc(`verifiedReviewContributions/${id}`), {
      schemaVersion: 1, reviewId: id, productId,
      rating: 5, state: poison && index === 49 ? 'REMOVED' : 'ACTIVE' });
  }
  await batch.commit();
  return { order, product, productId };
}

async function run(db, fixtureValue) {
  const { order } = fixtureValue;
  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(order);
    const items = await tx.get(order.collection('items').limit(51));
    assert.equal(items.size, 50);
    const apply = await readReturnSuspensions(tx, db, orderSnap, items.docs, Timestamp.now());
    apply();
    tx.update(order, { returnState: 'REQUESTED' });
  }, { maxAttempts: 5 });
}

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(127\.0\.0\.1|localhost):8080$/);
  assert.equal(process.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const good = await fixture(db, `good_${suffix}`, false);
  const started = performance.now();
  await run(db, good);
  const elapsedMs = Math.round(performance.now() - started);
  assert.equal((await good.order.get()).get('returnState'), 'REQUESTED');
  assert.deepEqual((await good.product.get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 0, count: 0, average: 0 });
  assert.equal((await db.doc(`reviewEvidenceFences/${good.productId}`).get()).get('revision'), 1);
  const reviews = await db.collection('trustedCustomerReviews')
    .where('productId', '==', good.productId).get();
  assert.equal(reviews.size, 50);
  assert.ok(reviews.docs.every((row) => row.get('moderationStatus') === 'HIDDEN'));
  const publicRows = await good.product.collection('reviews').get();
  assert.equal(publicRows.size, 0);
  const bad = await fixture(db, `bad_${suffix}`, true);
  await assert.rejects(run(db, bad), /Review accounting mismatch/);
  assert.equal((await bad.order.get()).get('returnState'), null);
  assert.equal((await bad.product.get()).get('verifiedReviewRating').count, 50);
  assert.equal((await db.doc(`reviewEvidenceFences/${bad.productId}`).get()).exists, false);
  console.log(`C7.8 return review load passed on demo-trennex: 50 repeated-product items, ${elapsedMs} ms transaction, source-estimated 203 document reads and 203 writes (not billing telemetry).`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
