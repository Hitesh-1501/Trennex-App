'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const validation = require('./order-validation');
const repository = require('./order-repository');
const cursor = require('./order-cursor');
const recovery = require('./order-recovery');
const resolution = require('./order-resolution');

const MESSAGES = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid order request.',
  'not-found': 'Order was not found.',
  'failed-precondition': 'Order data is unavailable for this request.',
  aborted: 'Order changed. Reload it before retrying.',
  'already-exists': 'Operation identity is already in use.',
  'resource-exhausted': 'Order service is busy. Try again later.',
  unavailable: 'Order service is temporarily unavailable.',
});
function sanitize(error) {
  const known = (error instanceof validation.OrderError
    || error instanceof AdminAuthorizationError) && MESSAGES[error.code]
    ? error.code : null;
  const code = known || (error?.code === 10 ? 'aborted'
    : error?.code === 8 ? 'resource-exhausted' : 'unavailable');
  return new HttpsError(code, MESSAGES[code]);
}
async function trusted(request, services) {
  const session = await requireAdminSession(request, services);
  if (!session.scopes.includes('orders')) throw new validation.OrderError('permission-denied');
  return session;
}
function same(a, b) {
  return a.uid === b.uid && a.grantVersion === b.grantVersion
    && JSON.stringify(a.scopes) === JSON.stringify(b.scopes);
}
async function read(request, services, parse, perform, needsCursor = true) {
  try {
    const input = parse(request?.data);
    const first = await trusted(request, services);
    const secret = needsCursor ? cursor.key(typeof services.cursorSecret === 'function'
      ? services.cursorSecret() : services.cursorSecret) : null;
    const result = await perform(services.db, input, first, secret,
      typeof services.now === 'function' ? services.now() : Date.now());
    if (!same(first, await trusted(request, services))) {
      throw new validation.OrderError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    throw sanitize(error);
  }
}
const listAdminOrders = (request, services) => read(request, services,
  (data) => validation.page(data, 'orders'),
  (db, input, session, secret, now) => (services.repository ?? repository)
    .list(db, input, session, secret, now));
const getAdminOrder = (request, services) => read(request, services,
  validation.detail, (db, input) => (services.repository ?? repository).get(db, input.orderId), false);
const listAdminOrderEvents = (request, services) => read(request, services,
  (data) => validation.page(data, 'events'),
  (db, input, session, secret, now) => (services.repository ?? repository)
    .events(db, input, session, secret, now));

async function operate(request, services, parse, perform) {
  try {
    const input = parse(request?.data);
    const first = await trusted(request, services);
    const result = await perform(services.db, first, input);
    if (!same(first, await trusted(request, services))) {
      throw new validation.OrderError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    throw sanitize(error);
  }
}
const transitionAdminOrder = (request, services) => operate(request, services,
  validation.mutation, (db, session, input) => (services.recovery ?? recovery)
    .transitionOrder(db, session, input));
const reconcileAdminOrderOperation = (request, services) => operate(request, services,
  validation.reconciliation, (db, session, input) => (services.recovery ?? recovery)
    .reconcile(db, session, input.operationId));

const resolveAdminOrder = (request, services) => operate(request, services,
  (data) => resolution.request(data, 'ADMIN'),
  (db, session, input) => resolution.mutate(db,
    { type: 'ADMIN', uid: session.uid, grantVersion: session.grantVersion }, input));
const reconcileAdminOrderResolution = (request, services) => operate(request, services,
  validation.reconciliation, (db, session, input) => resolution.reconcile(db,
    { type: 'ADMIN', uid: session.uid, grantVersion: session.grantVersion }, input.operationId));

async function customer(request, services) {
  const uid = request?.auth?.uid;
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))
    throw new validation.OrderError('unauthenticated');
  const token = /^Bearer (\S+)$/i.exec(
    request?.rawRequest?.headers?.authorization ?? '')?.[1];
  if (!token) throw new validation.OrderError('unauthenticated');
  const verified = await services.auth.verifyIdToken(token, true);
  if (verified.uid !== uid) throw new validation.OrderError('permission-denied');
  const user = await services.auth.getUser(uid);
  if (user.disabled) throw new validation.OrderError('permission-denied');
  return uid;
}
async function customerCall(request, services, parse, perform) {
  try {
    const input = parse(request?.data);
    const uid = await customer(request, services);
    const result = await perform(uid, input);
    if (uid !== await customer(request, services))
      throw new validation.OrderError('permission-denied');
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
const resolveCustomerOrder = (request, services) => customerCall(request, services,
  (data) => resolution.request(data, 'CUSTOMER'),
  (uid, input) => resolution.mutate(services.db, { type: 'CUSTOMER', uid }, input));
const reconcileCustomerOrderResolution = (request, services) => customerCall(request, services,
  validation.reconciliation,
  (uid, input) => resolution.reconcile(services.db,
    { type: 'CUSTOMER', uid }, input.operationId));
const getCustomerOrderResolution = (request, services) => customerCall(request, services,
  validation.detail, async (uid, input) => {
    const ref = services.db.doc(`orders/${input.orderId}`);
    const order = await ref.get();
    if (!order.exists || order.get('userId') !== uid)
      throw new validation.OrderError('not-found');
    const items = await ref.collection('items').orderBy(FieldPath.documentId()).limit(51).get();
    const detail = validation.detailProjection(order, items.docs);
    const at = Timestamp.now();
    const base = { orderId: input.orderId, status: detail.order.status,
      revision: detail.order.revision,
      returnState: order.get('returnState') ?? null,
      allowedActions: detail.validForMutation
        ? ['CANCEL_ORDER', 'REQUEST_RETURN'].filter((action) =>
          resolution.eligibility(order, items.docs, { action }, at)) : [],
      simulatedRefund: detail.order.simulatedRefund ?? null };
    const latest = await ref.get();
    if (!latest.exists || latest.updateTime.toMillis() !== order.updateTime.toMillis())
      throw new validation.OrderError('aborted');
    return base;
  });

module.exports = { listAdminOrders, getAdminOrder, listAdminOrderEvents,
  transitionAdminOrder, reconcileAdminOrderOperation, resolveAdminOrder,
  reconcileAdminOrderResolution, resolveCustomerOrder,
  reconcileCustomerOrderResolution, getCustomerOrderResolution, sanitize };
