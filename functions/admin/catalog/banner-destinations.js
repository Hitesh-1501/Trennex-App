'use strict';

const { FieldPath } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v2/https');
const { requireAdminSession, AdminAuthorizationError } = require('../../admin-authorization');

const TYPES = Object.freeze({ PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands' });
const MAX_PAGE = 25;
class DestinationError extends Error {
  constructor(code = 'invalid-argument') { super(code); this.code = code; }
}
function validate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !['type', 'limit', 'cursor'].includes(key))
      || !Object.hasOwn(TYPES, value.type)) throw new DestinationError();
  const limit = value.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new DestinationError();
  if (value.cursor !== undefined && (typeof value.cursor !== 'string'
      || value.cursor.length < 1 || value.cursor.length > 512)) throw new DestinationError();
  return { type: value.type, limit, cursor: value.cursor };
}
const owner = (session, type, purpose = 'BANNER') => `${session.uid}:${session.grantVersion}:${purpose}:${type}`;
function decode(cursor, session, type, purpose = 'BANNER') {
  if (!cursor) return null;
  try {
    const data = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (data.owner !== owner(session, type, purpose) || typeof data.id !== 'string'
        || !/^[A-Za-z0-9_-]{1,128}$/.test(data.id)) throw new Error();
    return data.id;
  } catch { throw new DestinationError(); }
}
function encode(id, session, type, purpose = 'BANNER') {
  return Buffer.from(JSON.stringify({ id, owner: owner(session, type, purpose) })).toString('base64url');
}
function eligible(type, data, purpose = 'BANNER') {
  return type === 'PRODUCT'
    ? data.status === 'ACTIVE' && (purpose === 'CAMPAIGN'
      || ['IN_STOCK', 'LOW_STOCK'].includes(data.availability))
    : data.active === true;
}
async function list(db, session, input, purpose = 'BANNER') {
  let query = db.collection(TYPES[input.type]).orderBy(FieldPath.documentId());
  const after = decode(input.cursor, session, input.type, purpose);
  if (after) query = query.startAfter(after);
  const snapshot = await query.limit(input.limit + 1).get();
  const items = snapshot.docs.slice(0, input.limit).filter((doc) =>
    eligible(input.type, doc.data(), purpose) && typeof doc.data().name === 'string'
      && doc.data().name.length > 0 && doc.data().name.length <= 120)
    .map((doc) => ({ id: doc.id, name: doc.data().name,
      ...(input.type === 'PRODUCT' && ['IN_STOCK', 'LOW_STOCK', 'OUT_OF_STOCK'].includes(doc.data().availability)
        ? { availability: doc.data().availability } : {}) }));
  return { items, ...(snapshot.size > input.limit
    ? { nextCursor: encode(snapshot.docs[input.limit - 1].id, session, input.type, purpose) } : {}) };
}
async function listAdminBannerDestinations(request, services) {
  try {
    const input = validate(request?.data);
    const first = await requireAdminSession(request, services);
    if (!first.scopes.includes('promotions')) throw new DestinationError('permission-denied');
    const result = await list(services.db, first, input);
    const last = await requireAdminSession(request, services);
    if (first.uid !== last.uid || first.grantVersion !== last.grantVersion
        || !last.scopes.includes('promotions')
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new DestinationError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    const code = (error instanceof DestinationError || error instanceof AdminAuthorizationError)
      ? error.code : 'unavailable';
    const safe = ['unauthenticated', 'permission-denied', 'invalid-argument', 'unavailable'].includes(code)
      ? code : 'unavailable';
    throw new HttpsError(safe, safe === 'invalid-argument'
      ? 'Invalid banner destination request.' : 'Banner destinations are unavailable.');
  }
}
async function listAdminMarketingTargets(request, services) {
  try {
    const input = validate(request?.data);
    const first = await requireAdminSession(request, services);
    if (!first.scopes.includes('promotions')) throw new DestinationError('permission-denied');
    const result = await list(services.db, first, input, 'CAMPAIGN');
    const last = await requireAdminSession(request, services);
    if (first.uid !== last.uid || first.grantVersion !== last.grantVersion
        || !last.scopes.includes('promotions')
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new DestinationError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    const code = (error instanceof DestinationError || error instanceof AdminAuthorizationError)
      ? error.code : 'unavailable';
    const safe = ['unauthenticated', 'permission-denied', 'invalid-argument', 'unavailable'].includes(code)
      ? code : 'unavailable';
    throw new HttpsError(safe, 'Marketing targets are unavailable.');
  }
}

module.exports = { validate, eligible, list, listAdminBannerDestinations, listAdminMarketingTargets };
