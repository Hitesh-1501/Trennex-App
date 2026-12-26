'use strict';

const { createHash } = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { detailProjection, validateEventHistory } = require('../../admin/orders/order-validation');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION = /^[A-Za-z0-9_-]{10,128}$/;
const MESSAGES = Object.freeze({
  'unauthenticated': 'Sign in to continue.',
  'permission-denied': 'Review access is unavailable.',
  'invalid-argument': 'Invalid review request.',
  'not-found': 'Purchased item is unavailable.',
  'failed-precondition': 'This purchase is not eligible for a review.',
  'already-exists': 'This purchased item already has a review or operation identity is in use.',
  aborted: 'The order changed. Refresh review eligibility.',
  unavailable: 'Review service is temporarily unavailable.',
});
class ReviewError extends Error {
  constructor(code) { super(MESSAGES[code] ?? MESSAGES.unavailable); this.code = code; }
}
function exact(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((field) => !fields.includes(field))) throw new ReviewError('invalid-argument');
  return value;
}
function id(value, pattern = ID) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ReviewError('invalid-argument');
  return value;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
const digest = (value) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function normalize(value, max, required) {
  if (typeof value !== 'string') throw new ReviewError('invalid-argument');
  const result = value.replace(/\s+/gu, ' ').trim();
  if ((required && !result) || result.length > max || /[<>\u0000-\u001f\u007f]/u.test(result))
    throw new ReviewError('invalid-argument');
  return result;
}
function target(value) {
  const input = exact(value, ['orderId', 'itemId']);
  return { orderId: id(input.orderId), itemId: id(input.itemId) };
}
function submission(value) {
  const input = exact(value, ['orderId', 'itemId', 'operationId', 'rating', 'title', 'text']);
  const result = { orderId: id(input.orderId), itemId: id(input.itemId) };
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)
    throw new ReviewError('invalid-argument');
  return { ...result, operationId: id(input.operationId, OPERATION), rating: input.rating,
    title: normalize(input.title ?? '', 120, false), text: normalize(input.text, 2000, true) };
}
function recovery(value) {
  return { operationId: id(exact(value, ['operationId']).operationId, OPERATION) };
}
function reviewId(uid, orderId, itemId) {
  return `vr_${digest({ uid, orderId, itemId }).slice(0, 40)}`;
}
function reviewRef(db, uid, targetValue) {
  return db.doc(`trustedCustomerReviews/${reviewId(uid, targetValue.orderId, targetValue.itemId)}`);
}
function operationRef(db, operationId) { return db.doc(`customerReviewOperations/${operationId}`); }
async function customer(request, services) {
  const uid = request?.auth?.uid;
  if (typeof uid !== 'string' || !ID.test(uid)) throw new ReviewError('unauthenticated');
  const token = /^Bearer (\S+)$/i.exec(request?.rawRequest?.headers?.authorization ?? '')?.[1];
  if (!token) throw new ReviewError('unauthenticated');
  const verified = await services.auth.verifyIdToken(token, true);
  if (verified.uid !== uid || (await services.auth.getUser(uid)).disabled)
    throw new ReviewError('permission-denied');
  return uid;
}
function safe(error) {
  const code = error instanceof ReviewError ? error.code
    : error?.code === 10 ? 'aborted' : 'unavailable';
  return new HttpsError(code, MESSAGES[code]);
}
async function call(request, services, parse, work) {
  try {
    const input = parse(request?.data);
    const uid = await customer(request, services);
    const result = await work(services.db, uid, input);
    if (uid !== await customer(request, services)) throw new ReviewError('permission-denied');
    return { schemaVersion: 1, result };
  } catch (error) { throw safe(error); }
}
async function evidence(tx, db, uid, input) {
  const orderRef = db.doc(`orders/${input.orderId}`);
  const order = await tx.get(orderRef);
  if (!order.exists || order.get('userId') !== uid) throw new ReviewError('not-found');
  const itemRef = orderRef.collection('items').doc(input.itemId);
  const item = await tx.get(itemRef);
  if (!item.exists) throw new ReviewError('not-found');
  const items = await tx.get(orderRef.collection('items').orderBy(FieldPath.documentId()).limit(51));
  const events = await tx.get(orderRef.collection('events').orderBy(FieldPath.documentId()).limit(9));
  if (items.size > 50) throw new ReviewError('failed-precondition');
  let projection;
  try {
    projection = detailProjection(order, items.docs);
    validateEventHistory({ status: order.get('status'), returnState: order.get('returnState'),
      revision: projection.order.revision, lastEventId: order.get('lastEventId') },
    events.docs, input.orderId);
  } catch { throw new ReviewError('failed-precondition'); }
  if (!projection.validForMutation || order.get('status') !== 'DELIVERED'
    || !(order.get('deliveredAt') instanceof Timestamp)
    || !['REJECTED', null, undefined].includes(order.get('returnState'))
    || order.get('cancelledAt') != null) throw new ReviewError('failed-precondition');
  const selected = projection.items.find((value) => value.id === input.itemId);
  if (!selected || selected.productId !== item.get('productId')
    || selected.variantId !== item.get('variantId')) throw new ReviewError('failed-precondition');
  return { productId: selected.productId, variantId: selected.variantId,
    deliveredAt: order.get('deliveredAt'), orderRevision: projection.order.revision };
}
function publicResult(snapshot) {
  const data = snapshot.data();
  if (!data || data.schemaVersion !== 1 || !['PENDING', 'APPROVED', 'REJECTED', 'HIDDEN'].includes(data.moderationStatus)
    || !Number.isInteger(data.rating) || data.rating < 1 || data.rating > 5)
    throw new ReviewError('failed-precondition');
  return { reviewId: snapshot.id, orderId: data.orderId, itemId: data.itemId,
    rating: data.rating, title: data.title, text: data.text,
    moderationStatus: data.moderationStatus, revision: data.revision,
    createdAt: data.createdAt.toDate().toISOString() };
}
function verifiedOperation(snapshot, uid, input, expectedHash) {
  const data = snapshot.data();
  if (data.actorUid !== uid) throw new ReviewError('permission-denied');
  if (expectedHash && data.requestHash !== expectedHash) throw new ReviewError('already-exists');
  if (input && (data.orderId !== input.orderId || data.itemId !== input.itemId))
    throw new ReviewError('already-exists');
  if (data.schemaVersion !== 1 || data.operationId !== snapshot.id
    || data.result?.reviewId !== reviewId(uid, data.orderId, data.itemId))
    throw new ReviewError('failed-precondition');
  return data.result;
}
function eligibility(request, services) { return call(request, services, target, async (db, uid, input) => {
  const existing = await reviewRef(db, uid, input).get();
  if (existing.exists) return { eligible: false, reason: 'ALREADY_REVIEWED',
    review: publicResult(existing) };
  try {
    return await db.runTransaction(async (tx) => {
      const proof = await evidence(tx, db, uid, input);
      return { eligible: true, reason: null, productId: proof.productId,
        variantId: proof.variantId, review: null };
    }, { maxAttempts: 3 });
  } catch (error) {
    if (error instanceof ReviewError && ['not-found', 'failed-precondition'].includes(error.code))
      return { eligible: false, reason: 'NOT_ELIGIBLE', review: null };
    throw error;
  }
}); }
function own(request, services) { return call(request, services, target, async (db, uid, input) => {
  const order = await db.doc(`orders/${input.orderId}`).get();
  if (!order.exists || order.get('userId') !== uid) throw new ReviewError('not-found');
  const snapshot = await reviewRef(db, uid, input).get();
  return { review: snapshot.exists ? publicResult(snapshot) : null };
}); }
function submit(request, services) { return call(request, services, submission, async (db, uid, input) => {
  const ref = reviewRef(db, uid, input); const op = operationRef(db, input.operationId);
  const hash = digest({ actorUid: uid, feature: 'VERIFIED_REVIEW', ...input });
  return db.runTransaction(async (tx) => {
    const previous = await tx.get(op);
    if (previous.exists) {
      const result = verifiedOperation(previous, uid, input, hash);
      const stored = await tx.get(ref);
      if (!stored.exists || stored.get('actorUid') !== uid
        || stored.get('orderId') !== input.orderId || stored.get('itemId') !== input.itemId
        || publicResult(stored).reviewId !== result.reviewId)
        throw new ReviewError('failed-precondition');
      return result;
    }
    const existing = await tx.get(ref);
    if (existing.exists) throw new ReviewError('already-exists');
    const proof = await evidence(tx, db, uid, input);
    const now = FieldValue.serverTimestamp();
    const result = { reviewId: ref.id, orderId: input.orderId, itemId: input.itemId,
      moderationStatus: 'PENDING', revision: 1 };
    tx.create(ref, { schemaVersion: 1, actorUid: uid, orderId: input.orderId,
      itemId: input.itemId, productId: proof.productId, variantId: proof.variantId,
      deliveredAt: proof.deliveredAt, orderRevision: proof.orderRevision,
      verifiedPurchase: true, rating: input.rating, title: input.title, text: input.text,
      moderationStatus: 'PENDING', publicVisibility: false, revision: 1,
      createdAt: now, updatedAt: now });
    tx.create(op, { schemaVersion: 1, operationId: input.operationId, actorUid: uid,
      orderId: input.orderId, itemId: input.itemId, requestHash: hash,
      result, createdAt: now });
    return result;
  }, { maxAttempts: 5 });
}); }
function reconcile(request, services) { return call(request, services, recovery, async (db, uid, input) => {
  const snapshot = await operationRef(db, input.operationId).get();
  if (!snapshot.exists) return { outcome: 'UNCONFIRMED', result: null };
  const result = verifiedOperation(snapshot, uid);
  const order = await db.doc(`orders/${result.orderId}`).get();
  const review = await db.doc(`trustedCustomerReviews/${result.reviewId}`).get();
  if (!order.exists || order.get('userId') !== uid || !review.exists
    || review.get('actorUid') !== uid || review.get('itemId') !== result.itemId)
    throw new ReviewError('failed-precondition');
  return { outcome: 'COMMITTED', result };
}); }

module.exports = { ReviewError, target, submission, recovery, reviewId, evidence,
  eligibility, own, submit, reconcile };
