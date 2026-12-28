'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { requireAdminSession, validGrant, AdminAuthorizationError } = require('../../admin-authorization');
const customerReviews = require('../../customer/reviews/review-service');
const policy = require('./review-policy');
const reviewFence = require('./review-fence');

const MESSAGES = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Review moderation is unavailable.',
  'invalid-argument': 'Invalid review moderation request.',
  'not-found': 'Review was not found.',
  'failed-precondition': 'Review cannot be moderated in its current state.',
  aborted: 'Review changed. Refresh it before trying again.',
  'already-exists': 'Operation identity is already in use.',
  unavailable: 'Review moderation service is temporarily unavailable.',
});
class ModerationError extends Error {
  constructor(code = 'failed-precondition') { super(MESSAGES[code]); this.code = code; }
}
const date = (value) => value instanceof Timestamp ? value.toDate().toISOString() : null;
function exact(data, fields) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).some((key) => !fields.includes(key))) throw new ModerationError('invalid-argument');
  return data;
}
function parseId(data) {
  const input = exact(data, ['reviewId']);
  if (!policy.ID.test(input.reviewId ?? '')) throw new ModerationError('invalid-argument');
  return input;
}
function parseList(data) {
  const input = exact(data, ['status', 'productId', 'rating', 'limit', 'cursor']);
  if (input.status !== undefined && !['PENDING', 'APPROVED', 'REJECTED', 'HIDDEN'].includes(input.status))
    throw new ModerationError('invalid-argument');
  if (input.productId !== undefined && !policy.ID.test(input.productId))
    throw new ModerationError('invalid-argument');
  if (input.rating !== undefined && (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5))
    throw new ModerationError('invalid-argument');
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 25
      || (input.cursor !== undefined && (typeof input.cursor !== 'string' || input.cursor.length > 2048)))
    throw new ModerationError('invalid-argument');
  return input;
}
function parseRecovery(data) {
  const input = exact(data, ['operationId']);
  if (!policy.OPERATION.test(input.operationId ?? '')) throw new ModerationError('invalid-argument');
  return input;
}
function parseAction(data) {
  try { return policy.parseMutation(data); }
  catch { throw new ModerationError('invalid-argument'); }
}
function cursorKey(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) < 32) throw new ModerationError('unavailable');
  return value;
}
function cursorBind(input, session) {
  return { uid: session.uid, grantVersion: session.grantVersion,
    status: input.status ?? null, productId: input.productId ?? null,
    rating: input.rating ?? null, limit: input.limit, kind: 'admin-reviews-v1' };
}
function signature(body, secret) {
  return createHmac('sha256', cursorKey(secret)).update(body).digest('base64url');
}
function encode(input, session, last, secret, now) {
  const body = Buffer.from(JSON.stringify({ v: 1, bind: cursorBind(input, session),
    last, exp: now + 900000 })).toString('base64url');
  return `${body}.${signature(body, secret)}`;
}
function decode(input, session, secret, now) {
  if (!input.cursor) return null;
  try {
    const [body, mac, extra] = input.cursor.split('.');
    if (!body || !mac || extra !== undefined || body.length > 1800) throw Error();
    const expected = Buffer.from(signature(body, secret), 'base64url');
    const actual = Buffer.from(mac, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error();
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (data.v !== 1 || JSON.stringify(data.bind) !== JSON.stringify(cursorBind(input, session))
        || !Number.isSafeInteger(data.exp) || data.exp <= now || data.exp > now + 900000
        || !policy.ID.test(data.last?.id ?? '') || !Number.isSafeInteger(data.last?.seconds)
        || !Number.isSafeInteger(data.last?.nanoseconds)
        || data.last.nanoseconds < 0 || data.last.nanoseconds >= 1e9) throw Error();
    return data.last;
  } catch { throw new ModerationError('invalid-argument'); }
}
function summary(snap) {
  const value = snap.data();
  if (!value || value.schemaVersion !== 1 || !policy.ID.test(value.productId ?? '')
      || snap.id !== customerReviews.reviewId(value.actorUid, value.orderId, value.itemId)
      || value.verifiedPurchase !== true
      || !['PENDING', 'APPROVED', 'REJECTED', 'HIDDEN'].includes(value.moderationStatus)
      || !Number.isInteger(value.rating) || value.rating < 1 || value.rating > 5
      || !Number.isSafeInteger(value.revision) || value.revision < 1 || !date(value.createdAt)
      || typeof value.title !== 'string' || value.title.length > 120
      || typeof value.text !== 'string' || value.text.length < 1 || value.text.length > 2000)
    throw new ModerationError();
  return { reviewId: snap.id, productId: value.productId, variantId: value.variantId,
    rating: value.rating, title: value.title, preview: value.text.slice(0, 160),
    verifiedPurchase: value.verifiedPurchase === true,
    moderationStatus: value.moderationStatus, revision: value.revision,
    createdAt: date(value.createdAt), updatedAt: date(value.updatedAt) };
}
function same(a, b) { return a.uid === b.uid && a.grantVersion === b.grantVersion
  && JSON.stringify(a.scopes) === JSON.stringify(b.scopes); }
async function session(request, services) {
  const result = await requireAdminSession(request, services);
  if (!result.scopes.includes('reviews')) throw new ModerationError('permission-denied');
  return result;
}
function safe(error) {
  const code = (error instanceof ModerationError || error instanceof AdminAuthorizationError)
    && MESSAGES[error.code] ? error.code : error?.code === 10 ? 'aborted' : 'unavailable';
  return new HttpsError(code, MESSAGES[code]);
}
async function call(request, services, parse, work) {
  try {
    const input = parse(request?.data);
    const actor = await session(request, services);
    const result = await work(input, actor);
    if (!same(actor, await session(request, services))) throw new ModerationError('permission-denied');
    return { schemaVersion: 1, result };
  } catch (error) { throw safe(error); }
}
function list(request, services) { return call(request, services, parseList, async (input, actor) => {
  const secret = cursorKey(services.cursorSecret());
  const now = services.now?.() ?? Date.now();
  const last = decode(input, actor, secret, now);
  let query = services.db.collection('trustedCustomerReviews');
  if (input.status) query = query.where('moderationStatus', '==', input.status);
  if (input.productId) query = query.where('productId', '==', input.productId);
  if (input.rating) query = query.where('rating', '==', input.rating);
  query = query.orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
  if (last) query = query.startAfter(new Timestamp(last.seconds, last.nanoseconds), last.id);
  const rows = await query.limit(input.limit + 1).get();
  const selected = rows.docs.slice(0, input.limit);
  const tail = selected.at(-1);
  return { reviews: selected.map(summary), nextCursor: rows.size > input.limit && tail
    ? encode(input, actor, { id: tail.id, seconds: tail.get('createdAt').seconds,
      nanoseconds: tail.get('createdAt').nanoseconds }, secret, now) : null };
}); }
function get(request, services) { return call(request, services, parseId, async (input) => {
  const snap = await services.db.doc(`trustedCustomerReviews/${input.reviewId}`).get();
  if (!snap.exists) throw new ModerationError('not-found');
  const value = snap.data(); const base = summary(snap);
  const purchase = await services.db.doc(`orders/${value.orderId}/items/${value.itemId}`).get();
  if (!purchase.exists || purchase.get('productId') !== value.productId
      || purchase.get('variantId') !== value.variantId
      || typeof purchase.get('name') !== 'string'
      || purchase.get('name').length > 200
      || (purchase.get('variantName') != null
        && (typeof purchase.get('variantName') !== 'string'
          || purchase.get('variantName').length > 200))) throw new ModerationError();
  let eligible = false;
  if (value.moderationStatus === 'PENDING') {
    try { await services.db.runTransaction((tx) => customerReviews.evidence(tx, services.db,
      value.actorUid, { orderId: value.orderId, itemId: value.itemId }));
      eligible = true; } catch { /* fixed eligibility state; no private evidence in response */ }
  }
  return { ...base, text: value.text, productName: purchase.get('name'),
    variantName: purchase.get('variantName') ?? null,
    deliveredAt: date(value.deliveredAt),
    returnEligible: eligible, allowedActions: value.moderationStatus === 'PENDING'
      ? eligible ? ['APPROVE_REVIEW', 'REJECT_REVIEW'] : ['REJECT_REVIEW']
      : value.moderationStatus === 'APPROVED' ? ['HIDE_REVIEW'] : [],
    readOnlyReason: value.moderationStatus === 'PENDING' && !eligible
      ? 'PURCHASE_INELIGIBLE' : null };
}); }
async function transactionalGrant(tx, db, actor) {
  const snap = await tx.get(db.doc(`adminRoleGrants/${actor.uid}`));
  if (!snap.exists || !validGrant(snap.data(), actor.uid, 'reviews')
      || snap.get('version') !== actor.grantVersion) throw new ModerationError('permission-denied');
}
function pair(result, audit, actor, operationId) {
  if (!result.exists && !audit.exists) return null;
  if (!result.exists || !audit.exists) throw new ModerationError();
  const r = result.data(), a = audit.data();
  if (r.actorUid !== actor.uid || a.actorUid !== actor.uid) throw new ModerationError('permission-denied');
  if (r.schemaVersion !== 1 || a.schemaVersion !== 1 || r.operationId !== operationId
      || a.operationId !== operationId || a.feature !== 'REVIEW_MODERATION'
      || a.kind !== 'REVIEW_MODERATION' || a.requestHash !== r.requestHash
      || r.grantVersion !== a.grantVersion || r.grantVersion !== actor.grantVersion
      || JSON.stringify(a.result) !== JSON.stringify(r.result)) throw new ModerationError();
  return r;
}
function mutate(request, services) { return call(request, services, parseAction, async (input, actor) => {
  const db = services.db;
  const resultRef = db.doc(`adminReviewOperations/${input.operationId}`);
  const auditRef = db.doc(`adminAuditLogs/${input.operationId}`);
  const reviewRef = db.doc(`trustedCustomerReviews/${input.reviewId}`);
  const requestHash = policy.hash({ actorUid: actor.uid, grantVersion: actor.grantVersion,
    feature: 'REVIEW_MODERATION', ...input });
  return db.runTransaction(async (tx) => {
    await transactionalGrant(tx, db, actor);
    const [prior, audit] = await Promise.all([tx.get(resultRef), tx.get(auditRef)]);
    const existing = pair(prior, audit, actor, input.operationId);
    if (existing) {
      if (existing.requestHash !== requestHash || existing.reviewId !== input.reviewId)
        throw new ModerationError('already-exists');
      return existing.result;
    }
    const review = await tx.get(reviewRef);
    if (!review.exists) throw new ModerationError('not-found');
    const value = review.data(); summary(review);
    if (value.revision !== input.expectedRevision) throw new ModerationError('aborted');
    let state;
    try { state = policy.next(value.moderationStatus, input.action); }
    catch { throw new ModerationError(); }
    if (input.action === 'APPROVE_REVIEW') {
      let proof;
      try { proof = await customerReviews.evidence(tx, db, value.actorUid,
        { orderId: value.orderId, itemId: value.itemId }); }
      catch { throw new ModerationError(); }
      if (proof.productId !== value.productId || proof.variantId !== value.variantId
          || value.verifiedPurchase !== true || !date(value.deliveredAt)
          || proof.deliveredAt.toMillis() !== value.deliveredAt.toMillis())
        throw new ModerationError();
    }
    const publicRef = db.doc(`products/${value.productId}/reviews/${input.reviewId}`);
    const contributionRef = db.doc(`verifiedReviewContributions/${input.reviewId}`);
    const productRef = db.doc(`products/${value.productId}`);
    const [publicSnap, contribution, product] = await Promise.all([
      tx.get(publicRef), tx.get(contributionRef), tx.get(productRef)]);
    if (!product.exists) throw new ModerationError();
    let fence;
    try { fence = await reviewFence.read(tx, db, value.productId); }
    catch { throw new ModerationError(); }
    const initialized = product.get('verifiedReviewRatingInitialized');
    if (initialized !== undefined && initialized !== true) throw new ModerationError();
    if (initialized === true && product.get('verifiedReviewRating') === undefined)
      throw new ModerationError();
    if (initialized === undefined && product.get('verifiedReviewRating') !== undefined)
      throw new ModerationError();
    let nextRating = null;
    if (input.action === 'APPROVE_REVIEW') {
      if (publicSnap.exists || contribution.exists) throw new ModerationError();
      try { nextRating = policy.aggregate(product.get('verifiedReviewRating'), value.rating, 1); }
      catch { throw new ModerationError(); }
    } else if (input.action === 'HIDE_REVIEW') {
      if (!publicSnap.exists || publicSnap.get('status') !== 'PUBLISHED'
          || publicSnap.get('reviewId') !== input.reviewId
          || publicSnap.get('rating') !== value.rating
          || publicSnap.get('verifiedPurchase') !== true
          || !contribution.exists || contribution.get('state') !== 'ACTIVE'
          || contribution.get('rating') !== value.rating
          || contribution.get('productId') !== value.productId) throw new ModerationError();
      try { nextRating = policy.aggregate(product.get('verifiedReviewRating'), value.rating, -1); }
      catch { throw new ModerationError(); }
    } else if (publicSnap.exists || contribution.exists) throw new ModerationError();
    const at = Timestamp.now();
    const result = { reviewId: input.reviewId, moderationStatus: state,
      revision: value.revision + 1 };
    tx.update(reviewRef, { moderationStatus: state, publicVisibility: state === 'APPROVED',
      revision: result.revision, updatedAt: at, moderatedAt: at,
      moderationReasonCode: input.reasonCode, moderatedBy: actor.uid });
    if (input.action === 'APPROVE_REVIEW') {
      tx.create(publicRef, policy.projection(value, input.reviewId));
      tx.create(contributionRef, { schemaVersion: 1, reviewId: input.reviewId,
        productId: value.productId, rating: value.rating, state: 'ACTIVE', createdAt: at });
    } else if (input.action === 'HIDE_REVIEW') {
      tx.delete(publicRef); tx.update(contributionRef, { state: 'REMOVED', removedAt: at });
    }
    if (nextRating) tx.update(productRef, { verifiedReviewRating: nextRating,
      verifiedReviewRatingInitialized: true });
    reviewFence.bump(tx, fence);
    tx.create(resultRef, { schemaVersion: 1, operationId: input.operationId,
      actorUid: actor.uid, grantVersion: actor.grantVersion, reviewId: input.reviewId,
      requestHash, result, createdAt: at });
    tx.create(auditRef, { schemaVersion: 1, kind: 'REVIEW_MODERATION',
      feature: 'REVIEW_MODERATION', operationId: input.operationId,
      actorUid: actor.uid, grantVersion: actor.grantVersion, reviewId: input.reviewId,
      targetType: 'review', targetId: input.reviewId, action: input.action,
      reasonCode: input.reasonCode, requestHash,
      before: { status: value.moderationStatus, revision: value.revision },
      after: { status: state, revision: result.revision }, result, createdAt: at });
    return result;
  }, { maxAttempts: 5 });
}); }
function reconcile(request, services) { return call(request, services, parseRecovery, async (input, actor) => {
  return services.db.runTransaction(async (tx) => {
    await transactionalGrant(tx, services.db, actor);
    const [result, audit] = await Promise.all([
      tx.get(services.db.doc(`adminReviewOperations/${input.operationId}`)),
      tx.get(services.db.doc(`adminAuditLogs/${input.operationId}`))]);
    const value = pair(result, audit, actor, input.operationId);
    return value ? { outcome: 'COMMITTED', result: value.result }
      : { outcome: 'UNCONFIRMED', result: null };
  });
}); }

module.exports = { ModerationError, parseList, parseAction, encode, decode, summary,
  list, get, mutate, reconcile, transactionalGrant };
