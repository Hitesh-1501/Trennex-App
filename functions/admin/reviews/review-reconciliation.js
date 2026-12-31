'use strict';

const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { ID } = require('./review-policy');
const { reviewId } = require('../../customer/reviews/review-service');
const reviewFence = require('./review-fence');

const PAGE = 25;
const PHASES = ['PRIVATE', 'PUBLIC', 'CONTRIBUTIONS', 'COMPLETE'];
const safeCount = (value) => Number.isSafeInteger(value) && value >= 0;
function checkpoint(db, productId) {
  if (!ID.test(productId || '')) throw Error('INVALID_RECONCILIATION_PRODUCT');
  return db.doc(`reviewReconciliationCheckpoints/${productId}`);
}
function assertRun(runId) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(runId || '')) throw Error('INVALID_RECONCILIATION_RUN');
}
function boundary(product, fence, state) {
  if (!product.exists || !product.updateTime
      || product.updateTime.toMillis() !== state.productUpdateMillis
      || reviewFence.revision(fence) !== state.evidenceRevision)
    throw Error('RECONCILIATION_BOUNDARY_CHANGED');
}
function owned(state, runId) {
  if (!state || state.schemaVersion !== 1 || state.runId !== runId
      || !Number.isSafeInteger(state.version) || state.version < 1
      || !PHASES.includes(state.phase) || !safeCount(state.sum)
      || !safeCount(state.count) || !safeCount(state.scanned)
      || (state.cursor !== null && !ID.test(state.cursor || ''))
      || !safeCount(state.evidenceRevision)
      || !safeCount(state.productUpdateMillis))
    throw Error('RECONCILIATION_CHECKPOINT_UNAVAILABLE');
}
async function start(db, productId, runId) {
  assertRun(runId);
  const ref = checkpoint(db, productId);
  return db.runTransaction(async (tx) => {
    const [current, product, fence] = await Promise.all([
      tx.get(ref), tx.get(db.doc(`products/${productId}`)),
      tx.get(reviewFence.ref(db, productId))]);
    if (current.exists && current.get('state') === 'SCANNING') {
      owned(current.data(), runId);
      boundary(product, fence, current.data());
      return current.data();
    }
    if (!product.exists || !product.updateTime) throw Error('RECONCILIATION_PRODUCT_MISSING');
    const revision = reviewFence.revision(fence);
    if (!safeCount(revision)) throw Error('RECONCILIATION_FENCE_INVALID');
    const state = { schemaVersion: 1, productId, runId, state: 'SCANNING',
      phase: 'PRIVATE', cursor: null, sum: 0, count: 0, scanned: 0,
      version: (current.exists && safeCount(current.get('version'))
        ? current.get('version') : 0) + 1,
      productUpdateMillis: product.updateTime.toMillis(), evidenceRevision: revision,
      startedAt: FieldValue.serverTimestamp() };
    tx.set(ref, state);
    return state;
  });
}
function query(db, productId, phase) {
  if (phase === 'PRIVATE') return db.collection('trustedCustomerReviews')
    .where('productId', '==', productId).orderBy(FieldPath.documentId());
  if (phase === 'PUBLIC') return db.collection(`products/${productId}/reviews`)
    .orderBy(FieldPath.documentId());
  if (phase === 'CONTRIBUTIONS') return db.collection('verifiedReviewContributions')
    .where('productId', '==', productId).orderBy(FieldPath.documentId());
  throw Error('RECONCILIATION_PHASE_INVALID');
}
function validPrivate(snap, productId) {
  if (!snap.exists) throw Error('RECONCILIATION_PRIVATE_MISSING');
  const v = snap.data();
  if (v.schemaVersion !== 1 || v.productId !== productId
      || v.verifiedPurchase !== true || !ID.test(v.actorUid || '')
      || !ID.test(v.orderId || '') || !ID.test(v.itemId || '')
      || snap.id !== reviewId(v.actorUid, v.orderId, v.itemId)
      || !['PENDING', 'APPROVED', 'REJECTED', 'HIDDEN'].includes(v.moderationStatus)
      || !Number.isInteger(v.rating) || v.rating < 1 || v.rating > 5
      || !safeCount(v.revision) || v.revision < 1
      || !(v.createdAt instanceof Timestamp))
    throw Error('RECONCILIATION_PRIVATE_MALFORMED');
  return v;
}
function validPublic(snap, privateValue) {
  if (!snap.exists || snap.get('schemaVersion') !== 1
      || snap.get('reviewId') !== snap.id || snap.get('status') !== 'PUBLISHED'
      || snap.get('verifiedPurchase') !== true
      || snap.get('rating') !== privateValue.rating
      || snap.get('title') !== privateValue.title
      || snap.get('comment') !== privateValue.text
      || snap.get('createdAt')?.toMillis() !== privateValue.createdAt.toMillis())
    throw Error('RECONCILIATION_PUBLIC_MISMATCH');
}
function validContribution(snap, privateValue, expected) {
  if (!snap.exists || snap.get('schemaVersion') !== 1
      || snap.get('reviewId') !== snap.id
      || snap.get('productId') !== privateValue.productId
      || snap.get('rating') !== privateValue.rating
      || snap.get('state') !== expected)
    throw Error('RECONCILIATION_CONTRIBUTION_MISMATCH');
}
async function inspectRow(db, productId, phase, row) {
  const privateRef = db.doc(`trustedCustomerReviews/${row.id}`);
  const publicRef = db.doc(`products/${productId}/reviews/${row.id}`);
  const contributionRef = db.doc(`verifiedReviewContributions/${row.id}`);
  const [privateSnap, publicSnap, contribution] = await db.getAll(
    privateRef, publicRef, contributionRef);
  const value = validPrivate(privateSnap, productId);
  if (phase === 'PUBLIC' && !publicSnap.exists)
    throw Error('RECONCILIATION_PUBLIC_MISSING');
  if (phase === 'CONTRIBUTIONS' && !contribution.exists)
    throw Error('RECONCILIATION_CONTRIBUTION_MISSING');
  if (value.moderationStatus === 'APPROVED') {
    if (value.publicVisibility !== true) throw Error('RECONCILIATION_VISIBILITY_MISMATCH');
    validPublic(publicSnap, value);
    validContribution(contribution, value, 'ACTIVE');
    return phase === 'PRIVATE' ? value.rating : 0;
  }
  if (publicSnap.exists || value.publicVisibility === true)
    throw Error('RECONCILIATION_UNEXPECTED_PUBLIC_REVIEW');
  if (value.moderationStatus === 'HIDDEN')
    validContribution(contribution, value, 'REMOVED');
  else if (contribution.exists)
    throw Error('RECONCILIATION_UNEXPECTED_CONTRIBUTION');
  return 0;
}
async function fail(db, ref, state, reason) {
  const code = /^RECONCILIATION_[A-Z_]+$/.test(reason)
    ? reason : 'RECONCILIATION_OPERATION_UNAVAILABLE';
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (!current.exists || current.get('runId') !== state.runId
        || current.get('version') !== state.version) return;
    tx.update(ref, { state: 'RECONCILIATION_REQUIRED', reason: code,
      version: state.version + 1, failedAt: FieldValue.serverTimestamp() });
  });
}
async function step(db, productId, runId) {
  assertRun(runId);
  const ref = checkpoint(db, productId);
  const current = await ref.get();
  if (!current.exists) throw Error('RECONCILIATION_CHECKPOINT_UNAVAILABLE');
  const state = current.data();
  owned(state, runId);
  if (state.state !== 'SCANNING') throw Error('RECONCILIATION_NOT_SCANNING');
  try {
    let rows = [];
    if (state.phase !== 'COMPLETE') {
      let page = query(db, productId, state.phase);
      if (state.cursor) page = page.startAfter(state.cursor);
      rows = (await page.limit(PAGE).get()).docs;
    }
    let addedSum = 0, addedCount = 0;
    for (const row of rows) {
      const rating = await inspectRow(db, productId, state.phase, row);
      if (rating) { addedSum += rating; addedCount += 1; }
    }
    const next = { cursor: rows.length ? rows.at(-1).id : null,
      phase: rows.length ? state.phase : PHASES[PHASES.indexOf(state.phase) + 1],
      sum: state.sum + addedSum, count: state.count + addedCount,
      scanned: state.scanned + rows.length, version: state.version + 1 };
    if (!safeCount(next.sum) || !safeCount(next.count) || !safeCount(next.scanned))
      throw Error('RECONCILIATION_OVERFLOW');
    return await db.runTransaction(async (tx) => {
      const [latest, product, fence] = await Promise.all([
        tx.get(ref), tx.get(db.doc(`products/${productId}`)),
        tx.get(reviewFence.ref(db, productId))]);
      if (!latest.exists || latest.get('version') !== state.version
          || latest.get('runId') !== runId || latest.get('state') !== 'SCANNING')
        throw Error('RECONCILIATION_STALE_CHECKPOINT');
      boundary(product, fence, state);
      if (state.phase === 'COMPLETE') {
        const observed = product.get('verifiedReviewRating');
        const expected = { schemaVersion: 1, sum: state.sum, count: state.count,
          average: state.count ? state.sum / state.count : 0 };
        if (product.get('verifiedReviewRatingInitialized') !== true
            || JSON.stringify(observed) !== JSON.stringify(expected))
          throw Error('RECONCILIATION_AGGREGATE_MISMATCH');
        tx.update(ref, { state: 'VERIFIED_AS_OF', version: next.version,
          verifiedAt: FieldValue.serverTimestamp() });
        return { state: 'VERIFIED_AS_OF', ...expected, scanned: state.scanned,
          productUpdateMillis: state.productUpdateMillis };
      }
      tx.update(ref, next);
      return { state: 'SCANNING', ...next };
    });
  } catch (error) {
    await fail(db, ref, state, error.message);
    throw error;
  }
}

module.exports = { PAGE, start, step, boundary, validPrivate, validPublic,
  validContribution, inspectRow };
