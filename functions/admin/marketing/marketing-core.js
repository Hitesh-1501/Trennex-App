'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { BannerError } = require('./banner-validation');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) throw new BannerError();
  return value;
}
function id(value) { if (typeof value !== 'string' || !ID.test(value)) throw new BannerError(); return value; }
function operation(value) { if (typeof value !== 'string' || !OPERATION.test(value)) throw new BannerError(); return value; }
function revision(value, creating = false) {
  if (!Number.isSafeInteger(value) || value < (creating ? 0 : 1)
      || (creating && value !== 0)) throw new BannerError();
  return value;
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new BannerError();
  return value;
}
function text(value, min, max) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) throw new BannerError();
  return value.trim();
}
function instant(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
      || !Number.isFinite(Date.parse(value))
      || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)) throw new BannerError();
  return value;
}
function schedule(startAt, endAt) {
  const start = instant(startAt ?? null);
  const end = instant(endAt ?? null);
  if (start && end && Date.parse(start) >= Date.parse(end)) throw new BannerError();
  return { startAt: start, endAt: end };
}
const date = (value) => value?.toDate ? value.toDate().toISOString() : value ?? null;
const inSchedule = (data, now) => (!data.startAt || data.startAt.toMillis() <= now)
  && (!data.endAt || data.endAt.toMillis() > now);
function list(value, allowed = []) {
  const data = object(value ?? {}, ['status', 'active', 'limit', 'cursor', ...allowed]);
  const limit = integer(data.limit ?? 20, 1, 20);
  if (data.cursor !== undefined && (typeof data.cursor !== 'string' || data.cursor.length > 2048)) throw new BannerError();
  return { ...data, limit };
}
function cursor(session, filters, last) {
  return Buffer.from(JSON.stringify({ last, scope: hash({ uid: session.uid,
    version: session.grantVersion, filters, last }) })).toString('base64url');
}
function parseCursor(session, filters, value) {
  if (!value) return null;
  try {
    const data = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    id(data.last);
    if (data.scope !== hash({ uid: session.uid, version: session.grantVersion,
      filters, last: data.last })) throw new Error();
    return data.last;
  } catch { throw new BannerError(); }
}
async function page(db, collection, session, input, project) {
  const { cursor: token, ...filters } = input;
  const last = parseCursor(session, filters, token);
  let query = db.collection(collection).orderBy(FieldPath.documentId()).limit(input.limit + 1);
  if (last) query = query.startAfter(last);
  const snap = await query.get();
  const items = snap.docs.slice(0, input.limit).filter((doc) =>
    (input.status === undefined || doc.data().status === input.status)
    && (input.active === undefined || doc.data().active === input.active)).map((doc) => project(doc.id, doc.data()));
  return { items, ...(snap.size > input.limit
    ? { nextCursor: cursor(session, filters, snap.docs[input.limit - 1].id) } : {}) };
}
async function grant(tx, db, session) {
  const snap = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!snap.exists || !validGrant(snap.data(), session.uid, 'promotions')
      || snap.data().version !== session.grantVersion) throw new BannerError('permission-denied');
}
async function open(tx, db, session, kind, action, input) {
  await grant(tx, db, session);
  const requestHash = hash({ kind, action, input });
  const audit = await tx.get(db.doc(`adminAuditLogs/${input.operationId}`));
  if (!audit.exists) return { requestHash };
  const previous = audit.data();
  if (previous.kind !== kind || previous.actorUid !== session.uid
      || previous.grantVersion !== session.grantVersion || previous.action !== action
      || previous.requestHash !== requestHash) throw new BannerError('already-exists');
  const result = await tx.get(db.doc(`marketingOperationResults/${input.operationId}`));
  if (!result.exists || result.data().actorUid !== session.uid
      || result.data().grantVersion !== session.grantVersion
      || result.data().requestHash !== requestHash || !result.data().response) {
    throw new BannerError('failed-precondition');
  }
  if (kind === 'MARKETING_COUPON_MUTATION' && action === 'CREATE') {
    const recovery = await tx.get(db.doc(`marketingCouponRecoveryCodes/${input.operationId}`));
    const code = couponRecoveryCode(recovery, session, requestHash);
    if (!code) throw new BannerError('coupon-recovery-expired');
    return { requestHash, replay: { ...couponResponse(result.data().response), code } };
  }
  return { requestHash, replay: result.data().response };
}
function couponResponse(response) {
  if (!response?.coupon || typeof response.coupon !== 'object') {
    throw new BannerError('failed-precondition');
  }
  return { coupon: response.coupon };
}
function couponRecoveryCode(snap, session, requestHash, nowMs = Date.now()) {
  if (!snap.exists) return null;
  const data = snap.data();
  if (data.actorUid !== session.uid || data.grantVersion !== session.grantVersion
      || data.requestHash !== requestHash) throw new BannerError('permission-denied');
  const expiresAt = data.couponCodeExpiresAt?.toMillis?.();
  if (!Number.isSafeInteger(expiresAt) || nowMs >= expiresAt) return null;
  if (typeof data.code !== 'string' || !/^TN[A-F0-9]{32}$/.test(data.code)) {
    throw new BannerError('failed-precondition');
  }
  return data.code;
}
function record(tx, db, session, kind, action, input, requestHash, targetType,
  targetId, before, after, response, safeResponse = response) {
  const now = FieldValue.serverTimestamp();
  tx.create(db.doc(`adminAuditLogs/${input.operationId}`), {
    schemaVersion: 1, kind, operationId: input.operationId, actorUid: session.uid,
    grantVersion: session.grantVersion, action, targetType, targetId, requestHash,
    createdAt: now,
    before: before ? { revision: before.revision, status: before.status } : null,
    after: { revision: after.revision, status: after.status },
    result: { id: targetId, revision: after.revision, ...safeResponse },
  });
  tx.create(db.doc(`marketingOperationResults/${input.operationId}`), {
    schemaVersion: 1, kind, actorUid: session.uid, grantVersion: session.grantVersion,
    requestHash, response, createdAt: now,
  });
}
const deterministicId = (prefix, session, operationId) => `${prefix}_${createHash('sha256')
  .update(`${session.uid}:${operationId}`).digest('hex').slice(0, 24)}`;
async function reconcile(db, session, operationId) {
  operation(operationId);
  const [audit, result] = await Promise.all([
    db.doc(`adminAuditLogs/${operationId}`).get(),
    db.doc(`marketingOperationResults/${operationId}`).get(),
  ]);
  if (!audit.exists && !result.exists) return { state: 'UNCONFIRMED', operationId };
  const first = audit.data();
  const second = result.data();
  const kinds = ['MARKETING_BANNER_MUTATION', 'MARKETING_CAMPAIGN_MUTATION',
    'MARKETING_COUPON_MUTATION', 'MARKETING_HOME_SECTION_MUTATION'];
  if (!audit.exists || !result.exists || !kinds.includes(first.kind)
      || first.actorUid !== session.uid || second.actorUid !== session.uid
      || first.grantVersion !== session.grantVersion
      || second.grantVersion !== session.grantVersion
      || first.requestHash !== second.requestHash || !second.response) {
    throw new BannerError('permission-denied');
  }
  if (first.kind === 'MARKETING_COUPON_MUTATION' && first.action === 'CREATE') {
    const recovery = await db.doc(`marketingCouponRecoveryCodes/${operationId}`).get();
    const code = couponRecoveryCode(recovery, session, first.requestHash);
    const result = couponResponse(second.response);
    return code ? { state: 'COMMITTED', operationId, result: { ...result, code } }
      : { state: 'RECOVERY_EXPIRED', operationId, result };
  }
  return { state: 'COMMITTED', operationId, result: second.response };
}
module.exports = { ID, object, id, operation, revision, integer, text, instant, schedule,
  date, inSchedule, list, page, cursor, parseCursor, grant, open, record,
  deterministicId, hash, reconcile, couponRecoveryCode };
