'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { reviewId } = require('../../customer/reviews/review-service');
const { start, step } = require('./review-reconciliation');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(127\.0\.0\.1|localhost):8080$/);
  assert.equal(process.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const productId = `recon_${suffix}`;
  const product = db.doc(`products/${productId}`);
  await product.set({ status: 'ACTIVE', verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 130, count: 26, average: 5 } });
  const now = Timestamp.now();
  const batch = db.batch();
  for (let index = 0; index < 26; index += 1) {
    const id = reviewId('reconbuyer', `order${suffix}`, `item${index}`);
    const value = { schemaVersion: 1, actorUid: 'reconbuyer', orderId: `order${suffix}`,
      itemId: `item${index}`, productId, variantId: 'variant1',
      verifiedPurchase: true, rating: 5, title: 'Test', text: 'Local',
      moderationStatus: 'APPROVED', publicVisibility: true, revision: 2,
      createdAt: now, updatedAt: now };
    batch.set(db.doc(`trustedCustomerReviews/${id}`), value);
    batch.set(db.doc(`products/${productId}/reviews/${id}`), {
      schemaVersion: 1, reviewId: id, status: 'PUBLISHED', verifiedPurchase: true,
      rating: 5, title: 'Test', comment: 'Local', createdAt: now });
    batch.set(db.doc(`verifiedReviewContributions/${id}`), {
      schemaVersion: 1, reviewId: id, productId, rating: 5, state: 'ACTIVE' });
  }
  await batch.commit();
  const runId = `run_${suffix}`;
  await start(db, productId, runId);
  await step(db, productId, runId);
  assert.equal((await start(db, productId, runId)).phase, 'PRIVATE');
  await assert.rejects(start(db, productId, `other_${suffix}`),
    /RECONCILIATION_CHECKPOINT_UNAVAILABLE/);
  let result;
  for (let i = 0; i < 12; i += 1) {
    result = await step(db, productId, runId);
    if (result.state === 'VERIFIED_AS_OF') break;
  }
  assert.equal(result.state, 'VERIFIED_AS_OF');
  assert.equal(result.count, 26);
  assert.equal(result.sum, 130);
  assert.equal(result.scanned, 78);
  const orphanProductId = `orphan_${suffix}`;
  await db.doc(`products/${orphanProductId}`).set({ verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 0, count: 0, average: 0 } });
  await db.doc(`products/${orphanProductId}/reviews/orphan`).set({
    schemaVersion: 1, reviewId: 'orphan', status: 'PUBLISHED', rating: 5 });
  const orphanRun = `orphanrun_${suffix}`;
  await start(db, orphanProductId, orphanRun);
  await step(db, orphanProductId, orphanRun);
  await assert.rejects(step(db, orphanProductId, orphanRun),
    /RECONCILIATION_PRIVATE_MISSING/);
  assert.equal((await db.doc(`reviewReconciliationCheckpoints/${orphanProductId}`).get())
    .get('state'), 'RECONCILIATION_REQUIRED');
  const staleRun = `stalerun_${suffix}`;
  await start(db, productId, staleRun);
  await db.doc(`reviewEvidenceFences/${productId}`).set({ schemaVersion: 1, revision: 1 });
  await assert.rejects(step(db, productId, staleRun), /RECONCILIATION_BOUNDARY_CHANGED/);
  assert.equal((await db.doc(`reviewReconciliationCheckpoints/${productId}`).get())
    .get('state'), 'RECONCILIATION_REQUIRED');
  const invalidId = `invalid_${suffix}`;
  await db.doc(`products/${invalidId}`).set({ verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 5, count: 1, average: 5 } });
  const invalidRun = `invalidrun_${suffix}`;
  await start(db, invalidId, invalidRun);
  for (let i = 0; i < 3; i += 1) await step(db, invalidId, invalidRun);
  await assert.rejects(step(db, invalidId, invalidRun),
    /RECONCILIATION_AGGREGATE_MISMATCH/);
  assert.equal((await db.doc(`reviewReconciliationCheckpoints/${invalidId}`).get())
    .get('state'), 'RECONCILIATION_REQUIRED');
  console.log('C7.8 verified review reconciliation passed on demo-trennex.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
