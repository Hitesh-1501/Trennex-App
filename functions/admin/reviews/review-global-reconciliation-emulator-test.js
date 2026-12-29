'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { reviewId } = require('../../customer/reviews/review-service');
const global = require('./review-global-reconciliation');
const fence = require('./review-fence');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !/^(127\.0\.0\.1|localhost):8080$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('DEMO_EMULATOR_ONLY');

async function until(db, runId, terminal) {
  for (let i = 0; i < 45; i += 1) {
    const result = await global.step(db, runId);
    if (result.state === terminal) return result;
  }
  throw Error('GLOBAL_RECONCILIATION_NOT_BOUNDED');
}
async function expectIssue(db, runId, pattern) {
  await assert.rejects(until(db, runId, 'VERIFIED_AS_OF'), pattern);
  assert.equal((await db.doc('reviewGlobalReconciliation/current').get())
    .get('state'), 'RECONCILIATION_REQUIRED');
}

async function main() {
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const productId = `globalproduct_${suffix}`;
  const otherProduct = `globalother_${suffix}`;
  const zero = { schemaVersion: 1, sum: 0, count: 0, average: 0 };
  await db.doc(`products/${productId}`).set({ status: 'ACTIVE',
    verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 5, count: 1, average: 5 } });
  await db.doc(`products/${otherProduct}`).set({ status: 'ACTIVE',
    verifiedReviewRatingInitialized: true, verifiedReviewRating: zero });
  const id = reviewId('globalbuyer', `order${suffix}`, 'item1');
  const now = Timestamp.now();
  await db.doc(`trustedCustomerReviews/${id}`).set({ schemaVersion: 1,
    actorUid: 'globalbuyer', orderId: `order${suffix}`, itemId: 'item1',
    productId, variantId: 'variant1', verifiedPurchase: true, rating: 5,
    title: 'Test', text: 'Local', moderationStatus: 'APPROVED',
    publicVisibility: true, revision: 2, createdAt: now, updatedAt: now });
  await db.doc(`products/${productId}/reviews/${id}`).set({ schemaVersion: 1,
    reviewId: id, status: 'PUBLISHED', verifiedPurchase: true,
    rating: 5, title: 'Test', comment: 'Local', createdAt: now });
  await db.doc(`verifiedReviewContributions/${id}`).set({ schemaVersion: 1,
    reviewId: id, productId, rating: 5, state: 'ACTIVE' });

  const run = `globalrun_${suffix}`;
  await global.start(db, run);
  await global.step(db, run);
  const checkpoint = (await db.doc('reviewGlobalReconciliation/current').get()).data();
  assert.equal((await global.start(db, run)).version, checkpoint.version);
  await assert.rejects(global.start(db, `other_${suffix}`),
    /GLOBAL_RECONCILIATION_CHECKPOINT_INVALID/);
  const verified = await until(db, run, 'VERIFIED_AS_OF');
  assert.equal(verified.products, 2);
  assert.equal(verified.scanned, 3);

  const changedRun = `changed_${suffix}`;
  await global.start(db, changedRun);
  await db.runTransaction(async (tx) => {
    const current = await fence.read(tx, db, productId);
    fence.bump(tx, current);
  });
  await expectIssue(db, changedRun, /GLOBAL_RECONCILIATION_BOUNDARY_CHANGED/);

  const malformed = db.doc(`trustedCustomerReviews/malformed_${suffix}`);
  await malformed.set({ schemaVersion: 1, rating: 5 });
  const badRun = `malformed_${suffix}`;
  await global.start(db, badRun);
  await expectIssue(db, badRun, /GLOBAL_RECONCILIATION_PRODUCT_ID_INVALID/);
  await malformed.delete();

  const orphan = db.doc(`products/missing_${suffix}/reviews/orphan_${suffix}`);
  await orphan.set({ schemaVersion: 1, reviewId: `orphan_${suffix}` });
  const orphanRun = `orphan_${suffix}`;
  await global.start(db, orphanRun);
  await expectIssue(db, orphanRun, /GLOBAL_RECONCILIATION_ORPHAN_PRODUCT/);
  await orphan.delete();

  const contribution = db.doc(`verifiedReviewContributions/unknown_${suffix}`);
  await contribution.set({ schemaVersion: 1,
    reviewId: `unknown_${suffix}`, productId: `missing_${suffix}`, rating: 5,
    state: 'ACTIVE' });
  const contributionRun = `contribution_${suffix}`;
  await global.start(db, contributionRun);
  await expectIssue(db, contributionRun, /GLOBAL_RECONCILIATION_ORPHAN_PRODUCT/);
  await contribution.delete();

  const legacy = db.doc(`products/${otherProduct}/reviews/legacy_${suffix}`);
  await legacy.set({
    rating: 4, comment: 'Old format' });
  const legacyRun = `legacy_${suffix}`;
  await global.start(db, legacyRun);
  await expectIssue(db, legacyRun,
    /RECONCILIATION_PRIVATE_MISSING|GLOBAL_RECONCILIATION_LEGACY_REVIEW_EVIDENCE/);
  await legacy.delete();

  const batch = db.batch();
  batch.update(db.doc(`products/${otherProduct}`), {
    verifiedReviewRating: { schemaVersion: 1, sum: 130, count: 26, average: 5 } });
  for (let i = 0; i < 26; i += 1) {
    const itemId = `page_item_${i}`;
    const pageId = reviewId('globalbuyer', `order${suffix}`, itemId);
    batch.set(db.doc(`trustedCustomerReviews/${pageId}`), { schemaVersion: 1,
      actorUid: 'globalbuyer', orderId: `order${suffix}`, itemId,
      productId: otherProduct, variantId: 'variant1', verifiedPurchase: true,
      rating: 5, title: 'Page', text: 'Local', moderationStatus: 'APPROVED',
      publicVisibility: true, revision: 2, createdAt: now, updatedAt: now });
    batch.set(db.doc(`products/${otherProduct}/reviews/${pageId}`), {
      schemaVersion: 1, reviewId: pageId, status: 'PUBLISHED',
      verifiedPurchase: true, rating: 5, title: 'Page', comment: 'Local',
      createdAt: now });
    batch.set(db.doc(`verifiedReviewContributions/${pageId}`), {
      schemaVersion: 1, reviewId: pageId, productId: otherProduct,
      rating: 5, state: 'ACTIVE' });
  }
  await batch.commit();
  const pagedRun = `paged_${suffix}`;
  await global.start(db, pagedRun);
  const paged = await until(db, pagedRun, 'VERIFIED_AS_OF');
  assert.equal(paged.scanned, 81);
  assert.equal(paged.products, 2);
  console.log('C7.8 global review reconciliation passed on demo-trennex.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
