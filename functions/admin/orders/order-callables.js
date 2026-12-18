'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const validation = require('./order-validation');
const repository = require('./order-repository');
const cursor = require('./order-cursor');

const MESSAGES = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid order request.',
  'not-found': 'Order was not found.',
  'failed-precondition': 'Order data is unavailable for this request.',
  aborted: 'Order changed. Reload it before retrying.',
  unavailable: 'Order service is temporarily unavailable.',
});
function sanitize(error) {
  const code = (error instanceof validation.OrderError
    || error instanceof AdminAuthorizationError) && MESSAGES[error.code]
    ? error.code : 'unavailable';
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
async function read(request, services, parse, perform) {
  try {
    const input = parse(request?.data);
    const first = await trusted(request, services);
    const secret = cursor.key(typeof services.cursorSecret === 'function'
      ? services.cursorSecret() : services.cursorSecret);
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
  validation.detail, (db, input) => (services.repository ?? repository).get(db, input.orderId));
const listAdminOrderEvents = (request, services) => read(request, services,
  (data) => validation.page(data, 'events'),
  (db, input, session, secret, now) => (services.repository ?? repository)
    .events(db, input, session, secret, now));

module.exports = { listAdminOrders, getAdminOrder, listAdminOrderEvents, sanitize };
